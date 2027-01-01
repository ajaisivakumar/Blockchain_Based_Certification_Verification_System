import { Router } from 'express';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { validatePhdagGraph } from '../services/phdag/phdagService.js';
import { fetchOnChainPhdagBatchNodes } from '../services/blockchain/blockchainService.js';
import { paramStr } from '../utils/params.js';

export const phdagRouter = Router();

phdagRouter.get('/', authenticate, async (req, res, next) => {
  try {
    const nodes = await prisma.pHDAGNode.findMany({
      where: { batch: { job: { createdById: req.user!.id } } },
      orderBy: { createdAt: 'asc' },
      include: {
        institution: { select: { id: true, name: true, code: true, issuerWallet: true } },
        batch: {
          select: {
            id: true,
            batchNumber: true,
            onChainBatchId: true,
            merkleRoot: true,
            processedMerkleRoot: true,
            registrationStatus: true,
            blockchainTransactionHash: true,
            finalAnchorTransactionHash: true,
            blockNumber: true,
            gasUsed: true,
          },
        },
      },
    });

    const serialized = nodes.map((n) => ({
      ...n,
      timestamp: n.timestamp.toString(),
      blockExplorerUrl: n.blockchainTransactionHash
        ? `${env.BLOCK_EXPLORER_URL}/tx/${n.blockchainTransactionHash}`
        : null,
    }));

    res.json({
      nodes: serialized,
      blockExplorerUrl: env.BLOCK_EXPLORER_URL,
      contractAddress: env.CONTRACT_ADDRESS,
      chainId: env.CHAIN_ID,
    });
  } catch (err) {
    next(err);
  }
});

phdagRouter.get('/:nodeHash', authenticate, async (req, res, next) => {
  try {
    const node = await prisma.pHDAGNode.findUnique({
      where: { nodeHash: paramStr(req.params.nodeHash).toLowerCase() },
      include: {
        institution: true,
        batch: {
          include: {
            certificates: true,
            job: { select: { createdById: true } },
          },
        },
      },
    });
    if (!node || node.batch.job.createdById !== req.user!.id) {
      throw new AppError('PHDAG node not found', 404, 'NOT_FOUND');
    }

    res.json({
      node: {
        ...node,
        timestamp: node.timestamp.toString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

phdagRouter.post('/validate', authenticate, async (req, res, next) => {
  try {
    const nodes = await prisma.pHDAGNode.findMany({
      where: { batch: { job: { createdById: req.user!.id } } },
      orderBy: { createdAt: 'asc' },
      include: {
        institution: true,
        batch: true,
      },
    });

    let onChainAnchoredHashes: Set<string> | undefined;
    let blockchainChecked = false;
    let blockchainError: string | null = null;

    try {
      onChainAnchoredHashes = await fetchOnChainPhdagBatchNodes(
        nodes.map((n) => ({
          nodeHash: n.nodeHash,
          onChainBatchId: n.batch.onChainBatchId,
          merkleRoot: n.merkleRoot,
          parentHashes: n.parentHashes,
          blockNumber: n.blockNumber ?? n.batch.blockNumber,
        }))
      );
      blockchainChecked = true;
    } catch (err) {
      blockchainError = (err as Error).message;
    }

    const report = validatePhdagGraph(
      nodes.map((n) => ({
        nodeHash: n.nodeHash,
        batchId: n.batchId,
        onChainBatchId: n.batch.onChainBatchId,
        merkleRoot: n.merkleRoot,
        batchMerkleRoot: n.batch.merkleRoot,
        parentHashes: n.parentHashes,
        certificateCount: n.certificateCount,
        issuerWallet: n.institution.issuerWallet,
        timestamp: n.timestamp,
        algorithmVersion: n.algorithmVersion,
        blockchainTransactionHash: n.blockchainTransactionHash,
        isHead: n.isHead,
      })),
      blockchainChecked ? onChainAnchoredHashes : undefined
    );

    // Update persisted validation statuses only when blockchain verification actually ran
    if (blockchainChecked) {
      const invalidHashes = new Set(report.issues.map((i) => i.nodeHash));
      for (const n of nodes) {
        await prisma.pHDAGNode.update({
          where: { id: n.id },
          data: {
            validationStatus: invalidHashes.has(n.nodeHash.toLowerCase()) ? 'INVALID' : 'VALID',
          },
        });
      }
    }

    res.json({
      ...report,
      blockchainChecked,
      blockchainError,
      // Do not falsely claim full blockchain-verified validity if chain check could not run
      verifiedAgainstEthereum: blockchainChecked && report.valid,
    });
  } catch (err) {
    next(err);
  }
});
