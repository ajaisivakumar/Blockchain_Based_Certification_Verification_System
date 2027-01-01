import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../config/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { verifyMerkleProof } from '../services/merkle/merkleService.js';
import { paramStr } from '../utils/params.js';

export const batchRouter = Router();

batchRouter.get('/', authenticate, async (req, res, next) => {
  try {
    const batches = await prisma.batch.findMany({
      where: { job: { createdById: req.user!.id } },
      orderBy: { createdAt: 'desc' },
      include: {
        institution: { select: { name: true, code: true, issuerWallet: true } },
        phdagNode: true,
        _count: { select: { certificates: true } },
      },
      take: 100,
    });

    const safeBatches = batches.map((b) => ({
      ...b,
      phdagNode: b.phdagNode ? { ...b.phdagNode, timestamp: b.phdagNode.timestamp.toString() } : null,
    }));

    res.json({ batches: safeBatches });
  } catch (err) {
    next(err);
  }
});

batchRouter.get('/:id', authenticate, async (req, res, next) => {
  try {
    const batch = await prisma.batch.findUnique({
      where: { id: paramStr(req.params.id) },
      include: {
        institution: true,
        phdagNode: true,
        certificates: { orderBy: { leafIndex: 'asc' } },
        job: { include: { optimizationResult: true } },
      },
    });
    if (!batch || batch.job.createdById !== req.user!.id) {
      throw new AppError('Batch not found', 404, 'NOT_FOUND');
    }

    const safeBatch = {
      ...batch,
      phdagNode: batch.phdagNode
        ? { ...batch.phdagNode, timestamp: batch.phdagNode.timestamp.toString() }
        : null,
    };
    res.json({ batch: safeBatch });
  } catch (err) {
    next(err);
  }
});

batchRouter.get('/:id/merkle-tree', authenticate, async (req, res, next) => {
  try {
    const batch = await prisma.batch.findUnique({
      where: { id: paramStr(req.params.id) },
      include: {
        job: { select: { createdById: true } },
        certificates: {
          orderBy: { leafIndex: 'asc' },
          select: {
            id: true,
            originalFilename: true,
            certificateNumber: true,
            studentName: true,
            originalHash: true,
            leafIndex: true,
            merkleLeaf: true,
            merkleProof: true,
          },
        },
      },
    });
    if (!batch || batch.job.createdById !== req.user!.id) {
      throw new AppError('Batch not found', 404, 'NOT_FOUND');
    }

    res.json({
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      onChainBatchId: batch.onChainBatchId,
      merkleRoot: batch.merkleRoot,
      processedMerkleRoot: batch.processedMerkleRoot,
      merkleTreeData: batch.merkleTreeData,
      certificates: batch.certificates,
    });
  } catch (err) {
    next(err);
  }
});

batchRouter.get('/:id/proofs', authenticate, async (req, res, next) => {
  try {
    const batch = await prisma.batch.findUnique({
      where: { id: paramStr(req.params.id) },
      include: {
        job: { select: { createdById: true } },
        certificates: {
          orderBy: { leafIndex: 'asc' },
          select: {
            id: true,
            originalFilename: true,
            originalHash: true,
            processedHash: true,
            leafIndex: true,
            merkleLeaf: true,
            merkleProof: true,
            processedMerkleLeaf: true,
            processedMerkleProof: true,
          },
        },
      },
    });
    if (!batch || batch.job.createdById !== req.user!.id) {
      throw new AppError('Batch not found', 404, 'NOT_FOUND');
    }

    res.json({
      batchId: batch.id,
      merkleRoot: batch.merkleRoot,
      processedMerkleRoot: batch.processedMerkleRoot,
      proofs: batch.certificates,
    });
  } catch (err) {
    next(err);
  }
});

batchRouter.post('/:id/verify-proof', authenticate, async (req, res, next) => {
  try {
    const body = z
      .object({
        certificateId: z.string().min(1),
      })
      .parse(req.body);

    const batch = await prisma.batch.findUnique({
      where: { id: paramStr(req.params.id) },
      include: { job: { select: { createdById: true } } },
    });
    const cert = await prisma.certificate.findUnique({ where: { id: body.certificateId } });
    if (!batch || batch.job.createdById !== req.user!.id || !cert || cert.batchId !== batch.id || !cert.merkleLeaf) {
      throw new AppError('Certificate or Merkle leaf not found in batch', 404, 'NOT_FOUND');
    }

    const proof = Array.isArray(cert.merkleProof) ? (cert.merkleProof as string[]) : [];
    const result = verifyMerkleProof(cert.merkleLeaf, proof, batch.merkleRoot);

    res.json({
      certificateId: cert.id,
      batchId: batch.id,
      merkleLeaf: cert.merkleLeaf,
      proofHashes: proof,
      expectedRoot: batch.merkleRoot,
      computedRoot: result.computedRoot,
      valid: result.valid,
    });
  } catch (err) {
    next(err);
  }
});
