import { AbiCoder, getAddress, keccak256 } from 'ethers';

const abiCoder = AbiCoder.defaultAbiCoder();

export interface PhdagNodeInput {
  onChainBatchId: string;
  merkleRoot: string;
  parentHashes: string[];
  certificateCount: number;
  issuerWallet: string;
  timestamp: bigint | number;
  algorithmVersion: number;
}

export interface PhdagStoredNode {
  nodeHash: string;
  batchId: string;
  onChainBatchId: string;
  merkleRoot: string;
  batchMerkleRoot?: string;
  parentHashes: string[];
  certificateCount: number;
  issuerWallet: string;
  timestamp: bigint | number | string;
  algorithmVersion: number;
  blockchainTransactionHash?: string | null;
  isHead?: boolean;
}

export interface PhdagValidationIssue {
  nodeHash: string;
  batchId: string;
  code:
    | 'MISSING_PARENT'
    | 'CIRCULAR_DEPENDENCY'
    | 'HASH_MISMATCH'
    | 'MERKLE_ROOT_MISMATCH'
    | 'UNSORTED_PARENTS'
    | 'MULTIPLE_GENESIS'
    | 'ONCHAIN_MISMATCH';
  message: string;
}

export interface PhdagValidationReport {
  valid: boolean;
  topologyType: 'empty' | 'chain-shaped-dag' | 'multi-parent-dag';
  validatedNodeCount: number;
  headHashes: string[];
  genesisHashes: string[];
  issues: PhdagValidationIssue[];
  summary: string;
}

export function normalizeBytes32(hex: string): string {
  const clean = hex.toLowerCase();
  if (!/^0x[a-f0-9]{64}$/.test(clean)) {
    throw new Error(`Invalid bytes32 hash: ${hex}`);
  }
  return clean;
}

/**
 * Canonically deduplicates and lexicographically sorts parent hashes
 * so multi-parent PHDAG merges yield deterministic node hashes.
 */
export function canonicalizeParentHashes(parentHashes: string[]): string[] {
  const unique = new Set(parentHashes.map(normalizeBytes32));
  return Array.from(unique).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Deterministically computes the PHDAG node hash identically to Solidity's computePhdagNodeHash.
 */
export function computePhdagNodeHash(input: PhdagNodeInput): string {
  const onChainBatchId = normalizeBytes32(input.onChainBatchId);
  const merkleRoot = normalizeBytes32(input.merkleRoot);
  const sortedParents = canonicalizeParentHashes(input.parentHashes);
  const checksumWallet = getAddress(input.issuerWallet);
  const ts = BigInt(input.timestamp);

  return keccak256(
    abiCoder.encode(
      ['bytes32', 'bytes32', 'bytes32[]', 'uint256', 'address', 'uint256', 'uint256'],
      [
        onChainBatchId,
        merkleRoot,
        sortedParents,
        BigInt(input.certificateCount),
        checksumWallet,
        ts,
        BigInt(input.algorithmVersion),
      ]
    )
  ).toLowerCase();
}

/**
 * Validates the complete PHDAG graph structure:
 * - Genesis presence
 * - Missing parent detection
 * - Cycle detection via 3-color DFS
 * - Node hash integrity recomputation
 * - Batch Merkle root consistency
 */
export function validatePhdagGraph(
  nodes: PhdagStoredNode[],
  onChainAnchoredHashes?: Set<string>
): PhdagValidationReport {
  if (nodes.length === 0) {
    return {
      valid: true,
      topologyType: 'empty',
      validatedNodeCount: 0,
      headHashes: [],
      genesisHashes: [],
      issues: [],
      summary: 'No PHDAG nodes have been registered yet.',
    };
  }

  const issues: PhdagValidationIssue[] = [];
  const nodeMap = new Map<string, PhdagStoredNode>();
  const childrenCount = new Map<string, number>();

  for (const n of nodes) {
    const normalizedHash = n.nodeHash.toLowerCase();
    nodeMap.set(normalizedHash, n);
    childrenCount.set(normalizedHash, 0);
  }

  const genesisHashes: string[] = [];
  let hasMultiParent = false;

  for (const node of nodes) {
    const nHash = node.nodeHash.toLowerCase();
    const sortedParents = canonicalizeParentHashes(node.parentHashes);

    if (sortedParents.length === 0) {
      genesisHashes.push(nHash);
    } else if (sortedParents.length > 1) {
      hasMultiParent = true;
    }

    // Verify canonical parent sorting
    if (
      node.parentHashes.length !== sortedParents.length ||
      node.parentHashes.some((p, i) => p.toLowerCase() !== sortedParents[i])
    ) {
      issues.push({
        nodeHash: nHash,
        batchId: node.batchId,
        code: 'UNSORTED_PARENTS',
        message: 'Parent hash list is not canonically sorted and deduplicated.',
      });
    }

    // Missing parent detection
    for (const parentHash of sortedParents) {
      if (!nodeMap.has(parentHash)) {
        issues.push({
          nodeHash: nHash,
          batchId: node.batchId,
          code: 'MISSING_PARENT',
          message: `Parent node ${parentHash} is missing from PHDAG history.`,
        });
      } else {
        childrenCount.set(parentHash, (childrenCount.get(parentHash) ?? 0) + 1);
      }
    }

    // Deterministic node hash recomputation
    try {
      const expectedHash = computePhdagNodeHash({
        onChainBatchId: node.onChainBatchId,
        merkleRoot: node.merkleRoot,
        parentHashes: sortedParents,
        certificateCount: node.certificateCount,
        issuerWallet: node.issuerWallet,
        timestamp: BigInt(node.timestamp),
        algorithmVersion: node.algorithmVersion,
      });

      if (expectedHash !== nHash) {
        issues.push({
          nodeHash: nHash,
          batchId: node.batchId,
          code: 'HASH_MISMATCH',
          message: `Computed PHDAG node hash ${expectedHash} does not match stored hash ${nHash}.`,
        });
      }
    } catch (err) {
      issues.push({
        nodeHash: nHash,
        batchId: node.batchId,
        code: 'HASH_MISMATCH',
        message: `Failed to recompute PHDAG node hash: ${(err as Error).message}`,
      });
    }

    // Merkle root consistency with linked Batch
    if (
      node.batchMerkleRoot &&
      node.batchMerkleRoot.toLowerCase() !== node.merkleRoot.toLowerCase()
    ) {
      issues.push({
        nodeHash: nHash,
        batchId: node.batchId,
        code: 'MERKLE_ROOT_MISMATCH',
        message: `PHDAG Merkle root ${node.merkleRoot} does not match Batch Merkle root ${node.batchMerkleRoot}.`,
      });
    }

    // Optional check against blockchain-anchored set
    if (onChainAnchoredHashes && !onChainAnchoredHashes.has(nHash)) {
      issues.push({
        nodeHash: nHash,
        batchId: node.batchId,
        code: 'ONCHAIN_MISMATCH',
        message: `PHDAG node ${nHash} was not found in verified Ethereum BatchRegistered events.`,
      });
    }
  }

  // Cycle detection via 3-color DFS (0=unvisited, 1=visiting, 2=visited)
  const color = new Map<string, 0 | 1 | 2>();
  for (const h of nodeMap.keys()) color.set(h, 0);

  const dfs = (current: string) => {
    color.set(current, 1);
    const node = nodeMap.get(current);
    if (node) {
      for (const p of node.parentHashes) {
        const pNorm = p.toLowerCase();
        if (!nodeMap.has(pNorm)) continue;
        const pColor = color.get(pNorm);
        if (pColor === 1) {
          issues.push({
            nodeHash: current,
            batchId: node.batchId,
            code: 'CIRCULAR_DEPENDENCY',
            message: `Circular parent reference detected involving ${current} -> ${pNorm}.`,
          });
        } else if (pColor === 0) {
          dfs(pNorm);
        }
      }
    }
    color.set(current, 2);
  };

  for (const h of nodeMap.keys()) {
    if (color.get(h) === 0) dfs(h);
  }

  const headHashes = Array.from(nodeMap.keys()).filter((h) => (childrenCount.get(h) ?? 0) === 0);
  const topologyType: PhdagValidationReport['topologyType'] = hasMultiParent
    ? 'multi-parent-dag'
    : 'chain-shaped-dag';

  const valid = issues.length === 0;
  const summary = valid
    ? `Validated ${nodes.length} PHDAG node(s) (${topologyType === 'chain-shaped-dag' ? 'single-parent chain-shaped DAG' : 'multi-parent merge DAG'}). Active head(s): ${headHashes.length}.`
    : `PHDAG validation detected ${issues.length} integrity issue(s) across ${nodes.length} node(s).`;

  return {
    valid,
    topologyType,
    validatedNodeCount: nodes.length,
    headHashes,
    genesisHashes,
    issues,
    summary,
  };
}
