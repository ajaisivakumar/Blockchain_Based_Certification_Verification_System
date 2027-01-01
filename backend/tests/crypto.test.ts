import { describe, expect, it } from 'vitest';
import {
  computeCertificateMerkleLeaf,
  computeProcessedDocumentLeaf,
  computeSha256Hex,
  generateCertificateId,
} from '../src/services/hashing/hashService.js';
import { buildMerkleTree, verifyMerkleProof } from '../src/services/merkle/merkleService.js';
import { selectAdaptiveBatches } from '../src/services/batching/adaptiveBatchingService.js';
import {
  canonicalizeParentHashes,
  computePhdagNodeHash,
  validatePhdagGraph,
} from '../src/services/phdag/phdagService.js';

describe('Core Cryptographic Algorithms', () => {
  it('computes deterministic SHA-256 hashes and unique certificate IDs', () => {
    const bufA = Buffer.from('synthetic-pdf-content-A');
    const bufB = Buffer.from('synthetic-pdf-content-B');
    const hA1 = computeSha256Hex(bufA);
    const hA2 = computeSha256Hex(bufA);
    const hB = computeSha256Hex(bufB);

    expect(hA1).toMatch(/^[a-f0-9]{64}$/);
    expect(hA1).toBe(hA2);
    expect(hA1).not.toBe(hB);

    const id1 = generateCertificateId('inst-1', hA1);
    const id2 = generateCertificateId('inst-1', hB);
    expect(id1).toMatch(/^CERT-[A-F0-9]{12}$/);
    expect(id1).not.toBe(id2);
  });

  it('builds and verifies Merkle trees for single, even, and odd leaf counts', () => {
    for (const count of [1, 2, 3, 5, 7, 16, 50]) {
      const inputs = Array.from({ length: count }, (_, idx) => {
        const hashHex = computeSha256Hex(Buffer.from(`cert-${count}-${idx}`));
        const certId = `CERT-${count}-${idx}`;
        const { leaf } = computeCertificateMerkleLeaf({
          certificateId: certId,
          originalHashHex: hashHex,
          institutionId: 'inst-test',
          certificateNumber: `CN-${idx}`,
        });
        return { id: certId, leaf };
      });

      const tree = buildMerkleTree(inputs);
      expect(tree.leafCount).toBe(count);

      for (const item of inputs) {
        const proofData = tree.proofsById[item.id];
        expect(proofData).toBeDefined();
        const result = verifyMerkleProof(proofData.leaf, proofData.proofHashes, tree.root);
        expect(result.valid).toBe(true);

        // Tampering with leaf must fail verification
        const tamperedLeaf = computeProcessedDocumentLeaf({
          certificateId: item.id,
          originalHashHex: computeSha256Hex(Buffer.from('tampered')),
          processedHashHex: computeSha256Hex(Buffer.from('tampered-2')),
        }).leaf;
        const badResult = verifyMerkleProof(tamperedLeaf, proofData.proofHashes, tree.root);
        expect(badResult.valid).toBe(false);
      }
    }
  });

  it('selects adaptive batches covering all certificates including single-cert edge case', () => {
    const single = selectAdaptiveBatches(1);
    expect(single.selectedBatchSizes).toEqual([1]);

    const fifty = selectAdaptiveBatches(50, {
      minBatchSize: 5,
      maxBatchSize: 100,
      defaultBatchSize: 10,
      costWeight: 0.5,
      timeWeight: 0.3,
      proofWeight: 0.2,
    });
    const sum = fifty.selectedBatchSizes.reduce((a, b) => a + b, 0);
    expect(sum).toBe(50);
    expect(fifty.selectedBatchSizes.every((s) => s >= 5 && s <= 100)).toBe(true);
    expect(fifty.candidateEvaluations.length).toBeGreaterThan(1);
    expect(fifty.decisionReason.length).toBeGreaterThan(20);
  });

  it('creates valid PHDAG graphs and detects missing parents, tampered hashes, and cycles', () => {
    const wallet = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
    const b1 = '0x' + '11'.repeat(32);
    const r1 = '0x' + 'aa'.repeat(32);
    const h1 = computePhdagNodeHash({
      onChainBatchId: b1,
      merkleRoot: r1,
      parentHashes: [],
      certificateCount: 20,
      issuerWallet: wallet,
      timestamp: 1760000000,
      algorithmVersion: 1,
    });

    const b2 = '0x' + '22'.repeat(32);
    const r2 = '0x' + 'bb'.repeat(32);
    const parents2 = canonicalizeParentHashes([h1]);
    const h2 = computePhdagNodeHash({
      onChainBatchId: b2,
      merkleRoot: r2,
      parentHashes: parents2,
      certificateCount: 18,
      issuerWallet: wallet,
      timestamp: 1760000060,
      algorithmVersion: 1,
    });

    const validNodes = [
      {
        nodeHash: h1,
        batchId: 'batch-1',
        onChainBatchId: b1,
        merkleRoot: r1,
        batchMerkleRoot: r1,
        parentHashes: [],
        certificateCount: 20,
        issuerWallet: wallet,
        timestamp: 1760000000,
        algorithmVersion: 1,
      },
      {
        nodeHash: h2,
        batchId: 'batch-2',
        onChainBatchId: b2,
        merkleRoot: r2,
        batchMerkleRoot: r2,
        parentHashes: parents2,
        certificateCount: 18,
        issuerWallet: wallet,
        timestamp: 1760000060,
        algorithmVersion: 1,
      },
    ];

    const validReport = validatePhdagGraph(validNodes);
    expect(validReport.valid).toBe(true);
    expect(validReport.topologyType).toBe('chain-shaped-dag');
    expect(validReport.headHashes).toEqual([h2]);

    // Missing parent test
    const missingParentReport = validatePhdagGraph([validNodes[1]]);
    expect(missingParentReport.valid).toBe(false);
    expect(missingParentReport.issues.some((i) => i.code === 'MISSING_PARENT')).toBe(true);

    // Tampered node hash test
    const tamperedNodes = [
      validNodes[0],
      { ...validNodes[1], nodeHash: '0x' + 'ff'.repeat(32) },
    ];
    const hashMismatchReport = validatePhdagGraph(tamperedNodes);
    expect(hashMismatchReport.valid).toBe(false);
    expect(hashMismatchReport.issues.some((i) => i.code === 'HASH_MISMATCH')).toBe(true);

    // Cycle test
    const cyclicNodes = [
      { ...validNodes[0], parentHashes: [h2] },
      validNodes[1],
    ];
    const cycleReport = validatePhdagGraph(cyclicNodes);
    expect(cycleReport.valid).toBe(false);
    expect(cycleReport.issues.some((i) => i.code === 'CIRCULAR_DEPENDENCY')).toBe(true);
  });
});
