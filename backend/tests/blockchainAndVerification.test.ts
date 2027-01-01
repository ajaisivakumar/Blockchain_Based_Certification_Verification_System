import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync, spawn, ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ContractFactory, JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

// Configure test env BEFORE importing services
const TEST_PORT = 18545;
const TEST_RPC_URL = `http://127.0.0.1:${TEST_PORT}`;

async function waitForRpc(url: string, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
      });
      if (resp.ok) {
        return new JsonRpcProvider(url, 31337, { staticNetwork: true });
      }
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error('Timed out waiting for Hardhat JSON-RPC node');
}

async function makeSyntheticPdf(studentLabel: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595, 842]);
  page.drawText('SYNTHETIC RESEARCH CERTIFICATE', { x: 60, y: 740, size: 18, font, color: rgb(0.1, 0.2, 0.4) });
  page.drawText(studentLabel, { x: 60, y: 690, size: 14, font });
  return Buffer.from(await doc.save());
}

describe('Real Hardhat EVM Integration (Batching, Merkle, PHDAG, Two-Hash Anchoring & Revocation)', () => {
  let hardhatProc: ChildProcess | null = null;
  let provider: JsonRpcProvider;
  let contractAddress = '';

  beforeAll(async () => {
    const localBc = path.resolve(process.cwd(), 'blockchain');
    const blockchainDir = fs.existsSync(localBc)
      ? localBc
      : path.resolve(process.cwd(), '../blockchain');
    const hardhatBin = path.join(blockchainDir, 'node_modules/hardhat/internal/cli/cli.js');
    hardhatProc = spawn(
      process.execPath,
      [hardhatBin, 'node', '--port', String(TEST_PORT)],
      { cwd: blockchainDir, stdio: 'pipe' }
    );

    provider = await waitForRpc(TEST_RPC_URL, 25_000);

    // Hardhat account #0 private key (publicly known deterministic test key for local chainId 31337)
    const deployer = new Wallet(
      '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
      provider
    );

    const artifactPath = path.resolve(
      blockchainDir,
      'artifacts/contracts/CertificateRegistryPHDAG.sol/CertificateRegistryPHDAG.json'
    );
    const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
    const factory = new ContractFactory(artifact.abi, artifact.bytecode, deployer);
    const deployed = await factory.deploy(deployer.address, deployer.address, 'SYNTH_UNIV');
    await deployed.waitForDeployment();
    contractAddress = await deployed.getAddress();

    process.env.ETHEREUM_RPC_URL = TEST_RPC_URL;
    process.env.CHAIN_ID = '31337';
    process.env.CONTRACT_ADDRESS = contractAddress;
    process.env.ETHEREUM_NETWORK = 'localhost';
  }, 40_000);

  afterAll(() => {
    if (hardhatProc?.pid) {
      if (process.platform === 'win32') {
        try {
          execSync(`taskkill /pid ${hardhatProc.pid} /T /F`, { stdio: 'ignore' });
        } catch {
          hardhatProc.kill();
        }
      } else {
        hardhatProc.kill('SIGTERM');
      }
    }
  });

  it('executes full cryptographic pipeline on real local Ethereum EVM including revocation and RPC-down detection', async () => {
    const { env } = await import('../src/config/env.js');
    env.ETHEREUM_RPC_URL = TEST_RPC_URL;
    env.CHAIN_ID = 31337;
    env.CONTRACT_ADDRESS = contractAddress;

    const {
      computeCertificateMerkleLeaf,
      computeOnChainBatchId,
      computeProcessedDocumentLeaf,
      computeSha256Hex,
      generateCertificateId,
    } = await import('../src/services/hashing/hashService.js');
    const { selectAdaptiveBatches } = await import('../src/services/batching/adaptiveBatchingService.js');
    const { buildMerkleTree } = await import('../src/services/merkle/merkleService.js');
    const { computePhdagNodeHash } = await import('../src/services/phdag/phdagService.js');
    const { generateCertificateQrPng } = await import('../src/services/qrcode/qrService.js');
    const { embedQrCodeIntoPdf, extractQrFromPdfBuffer } = await import('../src/services/pdf/pdfService.js');
    const {
      BlockchainUnavailableError,
      fetchOnChainPhdagBatchNodes,
      loadContractAbi,
      verifyCertificateOnChain,
      waitAndVerifyTransaction,
    } = await import('../src/services/blockchain/blockchainService.js');
    const { Contract } = await import('ethers');

    const baseWallet = new Wallet(
      '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
      provider
    );
    const issuerSigner = new NonceManager(baseWallet);
    const issuerAddress = await issuerSigner.getAddress();
    const writeContract = new Contract(contractAddress, loadContractAbi() as never, issuerSigner);

    // 1. Generate 7 synthetic PDFs -> Hash -> Adaptive Batching
    const certs = await Promise.all(
      Array.from({ length: 7 }, async (_, idx) => {
        const buf = await makeSyntheticPdf(`Synthetic Student ${idx + 1}`);
        const originalHash = computeSha256Hex(buf);
        const certId = generateCertificateId('SYNTH_UNIV', originalHash);
        const { leaf } = computeCertificateMerkleLeaf({
          certificateId: certId,
          originalHashHex: originalHash,
          institutionId: 'SYNTH_UNIV',
          certificateNumber: `SYN-${idx + 1}`,
        });
        return { certId, buf, originalHash, leaf };
      })
    );

    const adaptive = selectAdaptiveBatches(certs.length, {
      minBatchSize: 3,
      maxBatchSize: 5,
      defaultBatchSize: 4,
    });
    expect(adaptive.selectedBatchSizes.reduce((a, b) => a + b, 0)).toBe(7);

    // Process first batch cleanly on-chain
    const batch1Certs = certs.slice(0, adaptive.selectedBatchSizes[0]);
    const tree1 = buildMerkleTree(batch1Certs.map((c) => ({ id: c.certId, leaf: c.leaf })));
    const onChainBatchId1 = computeOnChainBatchId('e2e-job-1', 1);
    const ts1 = Math.floor(Date.now() / 1000);
    const phdagNode1 = computePhdagNodeHash({
      onChainBatchId: onChainBatchId1,
      merkleRoot: tree1.root,
      parentHashes: [],
      certificateCount: batch1Certs.length,
      issuerWallet: issuerAddress,
      timestamp: ts1,
      algorithmVersion: 1,
    });

    // 2. Phase A on-chain batch registration & backend receipt verification
    const regTx = await writeContract.registerBatch(
      onChainBatchId1,
      tree1.root,
      [],
      phdagNode1,
      batch1Certs.length,
      ts1,
      1
    );
    await regTx.wait();
    const regVerified = await waitAndVerifyTransaction(regTx.hash, 'BatchRegistered');
    expect(regVerified.blockNumber).toBeGreaterThan(0);

    // 3. Generate QR, embed in PDFs, compute processedHash & processedMerkleRoot
    const processedLeaves: Array<{ id: string; leaf: string; processedPdf: Buffer; processedHash: string }> = [];
    for (const c of batch1Certs) {
      const { pngBuffer } = await generateCertificateQrPng(c.certId);
      const embedded = await embedQrCodeIntoPdf({
        originalBuffer: c.buf,
        originalFilename: `${c.certId}.pdf`,
        qrPngBuffer: pngBuffer,
      });
      const extracted = await extractQrFromPdfBuffer(embedded.processedBuffer);
      expect(extracted.certificateId).toBe(c.certId);

      const processedHash = computeSha256Hex(embedded.processedBuffer);
      const { leaf: pLeaf } = computeProcessedDocumentLeaf({
        certificateId: c.certId,
        originalHashHex: c.originalHash,
        processedHashHex: processedHash,
      });
      processedLeaves.push({ id: c.certId, leaf: pLeaf, processedPdf: embedded.processedBuffer, processedHash });
    }

    const processedTree = buildMerkleTree(processedLeaves.map((p) => ({ id: p.id, leaf: p.leaf })));

    // 4. Phase B on-chain final processed-document commitment
    const finalTx = await writeContract.commitBatchFinalHashes(onChainBatchId1, processedTree.root);
    await finalTx.wait();
    const finalVerified = await waitAndVerifyTransaction(finalTx.hash, 'BatchFinalDocumentsCommitted');
    expect(finalVerified.blockNumber).toBeGreaterThan(0);

    // 5. Verify on-chain proofs + PHDAG event lookup
    const targetCert = batch1Certs[0];
    const targetProc = processedLeaves[0];
    const onChainCheck = await verifyCertificateOnChain({
      onChainBatchId: onChainBatchId1,
      merkleLeaf: targetCert.leaf,
      merkleProof: tree1.proofsById[targetCert.certId].proofHashes,
      processedMerkleLeaf: targetProc.leaf,
      processedMerkleProof: processedTree.proofsById[targetCert.certId].proofHashes,
      expectedMerkleRoot: tree1.root,
      expectedPhdagNodeHash: phdagNode1,
      expectedIssuerWallet: issuerAddress,
    });

    expect(onChainCheck.batchAnchored).toBe(true);
    expect(onChainCheck.merkleProofValid).toBe(true);
    expect(onChainCheck.processedProofValid).toBe(true);
    expect(onChainCheck.issuerAuthorized).toBe(true);
    expect(onChainCheck.isRevoked).toBe(false);

    const indexedNodes = await fetchOnChainPhdagBatchNodes();
    expect(indexedNodes.has(phdagNode1)).toBe(true);

    // 6. Revoke on-chain and verify revocation status updates
    const revTx = await writeContract.revokeCertificate(onChainBatchId1, targetCert.leaf, 'E2E test revocation');
    await revTx.wait();
    await waitAndVerifyTransaction(revTx.hash, 'CertificateRevoked');

    const afterRevoke = await verifyCertificateOnChain({
      onChainBatchId: onChainBatchId1,
      merkleLeaf: targetCert.leaf,
      merkleProof: tree1.proofsById[targetCert.certId].proofHashes,
      processedMerkleLeaf: targetProc.leaf,
      processedMerkleProof: processedTree.proofsById[targetCert.certId].proofHashes,
      expectedMerkleRoot: tree1.root,
      expectedPhdagNodeHash: phdagNode1,
      expectedIssuerWallet: issuerAddress,
    });
    expect(afterRevoke.isRevoked).toBe(true);

    // 7. Test BlockchainUnavailableError when RPC endpoint is unreachable
    env.ETHEREUM_RPC_URL = 'http://127.0.0.1:19999';
    await expect(
      verifyCertificateOnChain({
        onChainBatchId: onChainBatchId1,
        merkleLeaf: targetCert.leaf,
        merkleProof: tree1.proofsById[targetCert.certId].proofHashes,
        processedMerkleLeaf: targetProc.leaf,
        processedMerkleProof: processedTree.proofsById[targetCert.certId].proofHashes,
        expectedMerkleRoot: tree1.root,
        expectedPhdagNodeHash: phdagNode1,
        expectedIssuerWallet: issuerAddress,
      })
    ).rejects.toThrow(BlockchainUnavailableError);
  }, 60_000);
});
