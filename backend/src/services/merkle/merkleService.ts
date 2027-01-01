import { concat, keccak256 } from 'ethers';

export interface MerkleLeafInput {
  id: string;
  label?: string;
  leaf: string;
}

export interface MerkleTreeNodeData {
  nodeId: string;
  level: number;
  index: number;
  hash: string;
  isLeaf: boolean;
  isRoot: boolean;
  isPromoted: boolean;
  certificateId?: string;
  label?: string;
  leftChildId: string | null;
  rightChildId: string | null;
}

export interface MerkleProofItem {
  level: number;
  siblingHash: string;
  position: 'left' | 'right';
}

export interface MerkleTreeResult {
  root: string;
  leafCount: number;
  depth: number;
  constructionTimeMs: number;
  nodes: MerkleTreeNodeData[];
  proofsById: Record<
    string,
    {
      leafIndex: number;
      leaf: string;
      proofHashes: string[];
      proofSteps: MerkleProofItem[];
      proofSizeBytes: number;
    }
  >;
}

function normalizeBytes32(hex: string): string {
  const lower = hex.toLowerCase();
  if (!/^0x[a-f0-9]{64}$/.test(lower)) {
    throw new Error(`Invalid bytes32 hex value: ${hex}`);
  }
  return lower;
}

/**
 * Sorted-pair Keccak-256 hashing matching OpenZeppelin MerkleProof._hashPair exactly.
 * Comparing 0x-prefixed 64-hex lowercase strings lexicographically is identical to uint256 comparison.
 */
export function hashSortedPair(a: string, b: string): string {
  const left = normalizeBytes32(a);
  const right = normalizeBytes32(b);
  return left <= right
    ? keccak256(concat([left, right]))
    : keccak256(concat([right, left]));
}

/**
 * Builds an OpenZeppelin-compatible sorted-pair Merkle tree.
 * Supports single-leaf and odd-leaf counts via unpaired node promotion (no self-duplication).
 */
export function buildMerkleTree(leaves: MerkleLeafInput[]): MerkleTreeResult {
  if (leaves.length === 0) {
    throw new Error('Cannot build Merkle tree with zero leaves');
  }

  const startNs = process.hrtime.bigint();
  const allNodes: MerkleTreeNodeData[] = [];

  let currentLevel: MerkleTreeNodeData[] = leaves.map((item, index) => {
    const node: MerkleTreeNodeData = {
      nodeId: `L0-${index}`,
      level: 0,
      index,
      hash: normalizeBytes32(item.leaf),
      isLeaf: true,
      isRoot: leaves.length === 1,
      isPromoted: false,
      certificateId: item.id,
      label: item.label ?? item.id,
      leftChildId: null,
      rightChildId: null,
    };
    allNodes.push(node);
    return node;
  });

  const levels: MerkleTreeNodeData[][] = [currentLevel];
  let levelNum = 0;

  while (currentLevel.length > 1) {
    levelNum += 1;
    const nextLevel: MerkleTreeNodeData[] = [];

    for (let i = 0; i < currentLevel.length; i += 2) {
      const left = currentLevel[i];
      if (i + 1 < currentLevel.length) {
        const right = currentLevel[i + 1];
        const parentHash = hashSortedPair(left.hash, right.hash);
        const parentNode: MerkleTreeNodeData = {
          nodeId: `L${levelNum}-${nextLevel.length}`,
          level: levelNum,
          index: nextLevel.length,
          hash: parentHash,
          isLeaf: false,
          isRoot: false,
          isPromoted: false,
          leftChildId: left.nodeId,
          rightChildId: right.nodeId,
        };
        nextLevel.push(parentNode);
        allNodes.push(parentNode);
      } else {
        // Odd leaf/node promotion avoids CVE-style duplicate-leaf malleability
        const promotedNode: MerkleTreeNodeData = {
          nodeId: `L${levelNum}-${nextLevel.length}`,
          level: levelNum,
          index: nextLevel.length,
          hash: left.hash,
          isLeaf: false,
          isRoot: false,
          isPromoted: true,
          leftChildId: left.nodeId,
          rightChildId: null,
        };
        nextLevel.push(promotedNode);
        allNodes.push(promotedNode);
      }
    }

    levels.push(nextLevel);
    currentLevel = nextLevel;
  }

  const rootNode = currentLevel[0];
  rootNode.isRoot = true;
  const root = rootNode.hash;

  const proofsById: MerkleTreeResult['proofsById'] = {};

  for (let leafIdx = 0; leafIdx < leaves.length; leafIdx++) {
    const item = leaves[leafIdx];
    const proofSteps: MerkleProofItem[] = [];
    const proofHashes: string[] = [];
    let cursor = leafIdx;

    for (let lvl = 0; lvl < levels.length - 1; lvl++) {
      const layer = levels[lvl];
      const isRightNode = cursor % 2 === 1;
      const siblingIdx = isRightNode ? cursor - 1 : cursor + 1;

      if (siblingIdx < layer.length) {
        const sibling = layer[siblingIdx];
        proofSteps.push({
          level: lvl,
          siblingHash: sibling.hash,
          position: isRightNode ? 'left' : 'right',
        });
        proofHashes.push(sibling.hash);
      }
      cursor = Math.floor(cursor / 2);
    }

    proofsById[item.id] = {
      leafIndex: leafIdx,
      leaf: normalizeBytes32(item.leaf),
      proofHashes,
      proofSteps,
      proofSizeBytes: proofHashes.length * 32,
    };
  }

  const endNs = process.hrtime.bigint();
  const constructionTimeMs = Number(endNs - startNs) / 1_000_000;

  return {
    root,
    leafCount: leaves.length,
    depth: levels.length - 1,
    constructionTimeMs: Number(constructionTimeMs.toFixed(4)),
    nodes: allNodes,
    proofsById,
  };
}

/**
 * Verifies a Merkle proof using the exact same sorted-pair rule as Solidity OpenZeppelin MerkleProof.verify.
 */
export function verifyMerkleProof(
  leaf: string,
  proofHashes: string[],
  expectedRoot: string
): { valid: boolean; computedRoot: string } {
  let computed = normalizeBytes32(leaf);
  for (const sibling of proofHashes) {
    computed = hashSortedPair(computed, sibling);
  }
  const normalizedRoot = normalizeBytes32(expectedRoot);
  return {
    valid: computed === normalizedRoot,
    computedRoot: computed,
  };
}
