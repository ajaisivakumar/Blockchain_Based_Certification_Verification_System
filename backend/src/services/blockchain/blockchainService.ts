import fs from 'node:fs';
import path from 'node:path';
import { Contract, Interface, JsonRpcProvider, Log, TransactionReceipt } from 'ethers';
import { env } from '../../config/env.js';

// Fallback minimal ABI used before Hardhat export-abi runs; replaced automatically by exported ABI file
const FALLBACK_ABI = [
  'function latestPhdagHead() view returns (bytes32)',
  'function totalBatches() view returns (uint256)',
  'function batches(bytes32) view returns (bytes32 merkleRoot, bytes32 processedMerkleRoot, bytes32 phdagNodeHash, address issuer, uint64 registeredAt, bool exists, bool finalAnchored)',
  'function knownPhdagNodes(bytes32) view returns (bool)',
  'function revokedLeaves(bytes32) view returns (bool)',
  'function isAuthorizedIssuer(address account) view returns (bool)',
  'function isCertificateRevoked(bytes32 certificateLeaf) view returns (bool)',
  'function verifyCertificateProof(bytes32 batchId, bytes32 certificateLeaf, bytes32[] proof) view returns (bool proofValid, bool isRevoked, address issuer)',
  'function verifyProcessedDocumentProof(bytes32 batchId, bytes32 processedLeaf, bytes32[] proof) view returns (bool)',
  'function registerBatch(bytes32 batchId, bytes32 merkleRoot, bytes32[] parentHashes, bytes32 phdagNodeHash, uint256 certificateCount, uint256 phdagTimestamp, uint256 algorithmVersion)',
  'function commitBatchFinalHashes(bytes32 batchId, bytes32 processedMerkleRoot)',
  'function revokeCertificate(bytes32 batchId, bytes32 certificateLeaf, string reason)',
  'function authorizeIssuer(address issuer, string institutionCode)',
  'function revokeIssuer(address issuer)',
  'event IssuerAuthorized(address indexed issuer, string institutionCode, uint256 timestamp)',
  'event IssuerRevoked(address indexed issuer, uint256 timestamp)',
  'event BatchRegistered(bytes32 indexed batchId, address indexed issuer, bytes32 indexed merkleRoot, bytes32 phdagNodeHash, bytes32[] parentHashes, uint256 certificateCount, uint256 phdagTimestamp, uint256 algorithmVersion)',
  'event BatchFinalDocumentsCommitted(bytes32 indexed batchId, address indexed issuer, bytes32 processedMerkleRoot, uint256 timestamp)',
  'event CertificateRevoked(bytes32 indexed batchId, bytes32 indexed certificateLeaf, address indexed revokedBy, string reason, uint256 timestamp)',
];

export class BlockchainUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockchainUnavailableError';
  }
}

export function loadContractAbi(): unknown[] {
  const abiPath = path.resolve(process.cwd(), 'src/config/abi/CertificateRegistryPHDAG.json');
  if (fs.existsSync(abiPath)) {
    const parsed = JSON.parse(fs.readFileSync(abiPath, 'utf8')) as { abi: unknown[] };
    if (Array.isArray(parsed.abi)) return parsed.abi;
  }
  return FALLBACK_ABI;
}

export function getProvider(): JsonRpcProvider {
  if (!env.ETHEREUM_RPC_URL) {
    throw new BlockchainUnavailableError('ETHEREUM_RPC_URL is not configured');
  }
  return new JsonRpcProvider(env.ETHEREUM_RPC_URL, env.CHAIN_ID, {
    staticNetwork: true,
  });
}

export function getReadContract(): { contract: Contract; provider: JsonRpcProvider; address: string } {
  if (!env.CONTRACT_ADDRESS || !/^0x[a-fA-F0-9]{40}$/.test(env.CONTRACT_ADDRESS)) {
    throw new BlockchainUnavailableError('CONTRACT_ADDRESS is not configured');
  }
  const provider = getProvider();
  const abi = loadContractAbi();
  const contract = new Contract(env.CONTRACT_ADDRESS, abi as never, provider);
  return { contract, provider, address: env.CONTRACT_ADDRESS };
}

async function withRpcTimeout<T>(promise: Promise<T>, timeoutMs = 12000): Promise<T> {
  return await Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new BlockchainUnavailableError('Ethereum RPC request timed out')), timeoutMs)
    ),
  ]);
}

export interface VerifiedReceiptResult {
  txHash: string;
  blockNumber: number;
  gasUsed: string;
  effectiveGasPrice: string;
  fromAddress: string;
  toAddress: string;
  parsedEvents: Array<{ name: string; args: Record<string, unknown> }>;
}

function serializeBigInts(val: unknown): unknown {
  if (typeof val === 'bigint') return val.toString();
  if (Array.isArray(val)) return val.map(serializeBigInts);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (!/^\d+$/.test(k)) out[k] = serializeBigInts(v);
    }
    return out;
  }
  return val;
}

export async function waitAndVerifyTransaction(
  txHash: string,
  expectedEventName:
    | 'BatchRegistered'
    | 'BatchFinalDocumentsCommitted'
    | 'CertificateRevoked'
    | 'IssuerAuthorized'
    | 'IssuerRevoked',
  verifierFn?: (parsedArgs: Record<string, unknown>, receipt: TransactionReceipt) => void
): Promise<VerifiedReceiptResult> {
  const { provider, address } = getReadContract();
  const iface = new Interface(loadContractAbi() as never);

  let receipt: TransactionReceipt | null = null;
  try {
    receipt = await withRpcTimeout(provider.waitForTransaction(txHash, 1, 90_000), 95_000);
  } catch (err) {
    throw new BlockchainUnavailableError(
      `Failed waiting for Ethereum transaction ${txHash}: ${(err as Error).message}`
    );
  }

  if (!receipt) {
    throw new Error(`Transaction receipt not found for ${txHash}`);
  }
  if (receipt.status !== 1) {
    throw new Error(`Ethereum transaction ${txHash} reverted on-chain (status=${receipt.status})`);
  }

  // Note: MetaMask Smart Accounts (EIP-7702 / ERC-7710 DelegationManager) set outer receipt.to
  // to the delegator/smart-account router rather than the target contract directly.
  // Authenticity is strictly enforced below by filtering receipt.logs by log.address === address.
  const parsedEvents: Array<{ name: string; args: Record<string, unknown> }> = [];
  for (const log of receipt.logs as Log[]) {
    if (log.address.toLowerCase() !== address.toLowerCase()) continue;
    try {
      const parsed = iface.parseLog({ topics: log.topics as string[], data: log.data });
      if (parsed) {
        const serializedArgs = serializeBigInts(parsed.args.toObject()) as Record<string, unknown>;
        parsedEvents.push({ name: parsed.name, args: serializedArgs });
      }
    } catch {
      // Ignore unrecognized logs
    }
  }

  const matched = parsedEvents.find((e) => e.name === expectedEventName);
  if (!matched) {
    throw new Error(
      `Expected contract event ${expectedEventName} was not emitted in transaction ${txHash}`
    );
  }

  if (verifierFn) {
    verifierFn(matched.args, receipt);
  }

  return {
    txHash: receipt.hash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed.toString(),
    effectiveGasPrice: receipt.gasPrice ? receipt.gasPrice.toString() : '0',
    fromAddress: receipt.from.toLowerCase(),
    toAddress: address.toLowerCase(),
    parsedEvents,
  };
}

export async function verifyCertificateOnChain(params: {
  onChainBatchId: string;
  merkleLeaf: string;
  merkleProof: string[];
  processedMerkleLeaf: string | null;
  processedMerkleProof: string[] | null;
  expectedMerkleRoot: string;
  expectedPhdagNodeHash: string;
  expectedIssuerWallet: string;
}) {
  try {
    const { contract } = getReadContract();

    const batchData = await withRpcTimeout(contract.batches(params.onChainBatchId));
    const exists = Boolean(batchData.exists);
    if (!exists) {
      return {
        available: true,
        batchAnchored: false,
        merkleProofValid: false,
        processedProofValid: false,
        isRevoked: false,
        issuerAuthorized: false,
        phdagHeadMatched: false,
        onChainIssuer: null,
      };
    }

    const [proofResult, processedProofValid, issuerAuthorized, isKnownPhdag] = await Promise.all([
      withRpcTimeout(
        contract.verifyCertificateProof(
          params.onChainBatchId,
          params.merkleLeaf,
          params.merkleProof
        )
      ),
      params.processedMerkleLeaf && params.processedMerkleProof
        ? withRpcTimeout(
            contract.verifyProcessedDocumentProof(
              params.onChainBatchId,
              params.processedMerkleLeaf,
              params.processedMerkleProof
            )
          )
        : Promise.resolve(false),
      withRpcTimeout(contract.isAuthorizedIssuer(batchData.issuer)),
      withRpcTimeout(contract.knownPhdagNodes(params.expectedPhdagNodeHash)),
    ]);

    const onChainRoot = String(batchData.merkleRoot).toLowerCase();
    const onChainPhdag = String(batchData.phdagNodeHash).toLowerCase();
    const onChainIssuer = String(batchData.issuer).toLowerCase();

    return {
      available: true,
      batchAnchored:
        onChainRoot === params.expectedMerkleRoot.toLowerCase() &&
        onChainPhdag === params.expectedPhdagNodeHash.toLowerCase() &&
        onChainIssuer === params.expectedIssuerWallet.toLowerCase(),
      merkleProofValid: Boolean(proofResult.proofValid),
      processedProofValid: Boolean(processedProofValid),
      isRevoked: Boolean(proofResult.isRevoked),
      issuerAuthorized: Boolean(issuerAuthorized),
      phdagHeadMatched: Boolean(isKnownPhdag),
      onChainIssuer,
      onChainMerkleRoot: onChainRoot,
      onChainProcessedMerkleRoot: String(batchData.processedMerkleRoot).toLowerCase(),
      onChainPhdagNodeHash: onChainPhdag,
    };
  } catch (err) {
    throw new BlockchainUnavailableError(
      `Blockchain verification unavailable: ${(err as Error).message}`
    );
  }
}

export interface PhdagOnChainVerifyTarget {
  nodeHash: string;
  onChainBatchId: string;
  merkleRoot: string;
  parentHashes?: string[];
  blockNumber?: number | null;
}

/**
 * Authenticates PHDAG nodes directly against Ethereum smart contract state (`knownPhdagNodes` and
 * `batches`) plus optional 1-block `BatchRegistered` log inspection so it stays strictly within
 * free-tier RPC limits (e.g., Alchemy Free Tier's 10-block `eth_getLogs` window).
 */
export async function fetchOnChainPhdagBatchNodes(
  nodesToVerify?: PhdagOnChainVerifyTarget[]
): Promise<Set<string>> {
  try {
    const { contract, provider } = getReadContract();
    const nodeHashes = new Set<string>();

    if (nodesToVerify) {
      for (const target of nodesToVerify) {
        const expectedNode = target.nodeHash.toLowerCase();
        const [isKnown, batchData] = await Promise.all([
          withRpcTimeout(contract.knownPhdagNodes(expectedNode)),
          withRpcTimeout(contract.batches(target.onChainBatchId)),
        ]);

        if (
          !isKnown ||
          !batchData.exists ||
          String(batchData.phdagNodeHash).toLowerCase() !== expectedNode ||
          String(batchData.merkleRoot).toLowerCase() !== target.merkleRoot.toLowerCase()
        ) {
          continue;
        }

        // If blockNumber is recorded, verify BatchRegistered parentHashes via a 1-block eth_getLogs query (<= 10 blocks)
        if (target.blockNumber && target.blockNumber > 0) {
          const filter = contract.filters.BatchRegistered(target.onChainBatchId);
          const events = await withRpcTimeout(
            contract.queryFilter(filter, target.blockNumber, target.blockNumber),
            15_000
          );
          const matchedEvent = events.find(
            (ev) =>
              'args' in ev &&
              String(ev.args?.phdagNodeHash || '').toLowerCase() === expectedNode
          );
          if (!matchedEvent || !('args' in matchedEvent)) {
            continue;
          }
          if (target.parentHashes) {
            const onChainParents = Array.from(
              (matchedEvent.args?.parentHashes as string[]) ?? []
            ).map((p) => p.toLowerCase());
            const expectedParents = target.parentHashes.map((p) => p.toLowerCase());
            if (
              onChainParents.length !== expectedParents.length ||
              onChainParents.some((p, idx) => p !== expectedParents[idx])
            ) {
              continue;
            }
          }
        }

        nodeHashes.add(expectedNode);
      }
      return nodeHashes;
    }

    const latestBlock = await withRpcTimeout(provider.getBlockNumber());
    const filter = contract.filters.BatchRegistered();
    // Stay within Alchemy Free Tier 10-block max range [latestBlock - 9, latestBlock]
    const fromBlock = Math.max(0, latestBlock - 9);
    const events = await withRpcTimeout(contract.queryFilter(filter, fromBlock, latestBlock), 15_000);
    for (const ev of events) {
      if ('args' in ev && ev.args?.phdagNodeHash) {
        nodeHashes.add(String(ev.args.phdagNodeHash).toLowerCase());
      }
    }
    return nodeHashes;
  } catch (err) {
    if (err instanceof BlockchainUnavailableError) throw err;
    throw new BlockchainUnavailableError(
      `Blockchain PHDAG lookup unavailable: ${(err as Error).message}`
    );
  }
}

export async function getOnChainStatusSummary() {
  const { contract, provider, address } = getReadContract();
  const [blockNumber, totalBatches, latestHead, network] = await Promise.all([
    withRpcTimeout(provider.getBlockNumber()),
    withRpcTimeout(contract.totalBatches()),
    withRpcTimeout(contract.latestPhdagHead()),
    withRpcTimeout(provider.getNetwork()),
  ]);

  return {
    contractAddress: address,
    chainId: Number(network.chainId),
    blockNumber,
    totalBatches: Number(totalBatches),
    latestPhdagHead: String(latestHead),
  };
}
