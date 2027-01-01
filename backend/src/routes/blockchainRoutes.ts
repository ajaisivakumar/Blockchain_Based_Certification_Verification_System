import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  getOnChainStatusSummary,
  loadContractAbi,
} from '../services/blockchain/blockchainService.js';
import {
  confirmBlockchainTransactionForBatch,
  prepareBlockchainTransactionsForJob,
} from '../services/processing/processingPipelineService.js';

export const blockchainRouter = Router();

blockchainRouter.get('/config', authenticate, async (_req, res, next) => {
  try {
    let onChainSummary: Record<string, unknown> | null = null;
    let rpcError: string | null = null;
    try {
      onChainSummary = await getOnChainStatusSummary();
    } catch (err) {
      rpcError = (err as Error).message;
    }

    res.json({
      network: env.ETHEREUM_NETWORK,
      chainId: env.CHAIN_ID,
      contractAddress: env.CONTRACT_ADDRESS,
      blockExplorerUrl: env.BLOCK_EXPLORER_URL,
      abi: loadContractAbi(),
      onChainSummary,
      rpcError,
    });
  } catch (err) {
    next(err);
  }
});

blockchainRouter.post(
  '/prepare',
  authenticate,
  requireRole('ISSUER', 'ADMIN'),
  async (req, res, next) => {
    try {
      const { jobId } = z.object({ jobId: z.string().min(1) }).parse(req.body);
      const job = await prisma.processingJob.findUnique({ where: { id: jobId } });
      if (!job || job.createdById !== req.user!.id) {
        throw new AppError('Processing job not found', 404, 'JOB_NOT_FOUND');
      }
      const payload = await prepareBlockchainTransactionsForJob(jobId);
      res.json({ ...payload, abi: loadContractAbi() });
    } catch (err) {
      next(err);
    }
  }
);

blockchainRouter.post(
  '/confirm',
  authenticate,
  requireRole('ISSUER', 'ADMIN'),
  async (req, res, next) => {
    try {
      const body = z
        .object({
          jobId: z.string().min(1),
          batchId: z.string().min(1),
          txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/),
          phase: z.enum(['BATCH_REGISTRATION', 'FINAL_DOCUMENT_ANCHOR']),
        })
        .parse(req.body);

      const job = await prisma.processingJob.findUnique({ where: { id: body.jobId } });
      if (!job || job.createdById !== req.user!.id) {
        throw new AppError('Processing job not found', 404, 'JOB_NOT_FOUND');
      }

      const verified = await confirmBlockchainTransactionForBatch({
        ...body,
        userId: req.user!.id,
      });
      res.json({ confirmed: true, result: verified });
    } catch (err) {
      next(err);
    }
  }
);

blockchainRouter.get('/transactions', authenticate, async (req, res, next) => {
  try {
    const userId = req.user!.id;
    const userJobs = await prisma.processingJob.findMany({
      where: { createdById: userId },
      select: { id: true },
    });
    const userJobIds = userJobs.map((j) => j.id);

    const transactions = await prisma.blockchainTransaction.findMany({
      where: {
        OR: [{ createdById: userId }, { jobId: { in: userJobIds } }],
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    res.json({
      transactions,
      blockExplorerUrl: env.BLOCK_EXPLORER_URL,
      chainId: env.CHAIN_ID,
      contractAddress: env.CONTRACT_ADDRESS,
    });
  } catch (err) {
    next(err);
  }
});
