import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../config/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { selectAdaptiveBatches } from '../services/batching/adaptiveBatchingService.js';
import {
  experimentToCsv,
  runResearchBenchmark,
  SUPPORTED_EXPERIMENT_COUNTS,
} from '../services/research/benchmarkService.js';
import { paramStr } from '../utils/params.js';

export const experimentRouter = Router();

experimentRouter.post('/run', authenticate, async (req, res, next) => {
  try {
    const body = z
      .object({
        certificateCount: z.number().int().min(1).max(10_000),
        fixedBatchSize: z.number().int().min(1).max(500).optional(),
      })
      .parse(req.body);

    const experiment = await runResearchBenchmark({
      certificateCount: body.certificateCount,
      fixedBatchSize: body.fixedBatchSize,
      userId: req.user?.id,
    });

    res.status(201).json({ experiment, supportedCounts: SUPPORTED_EXPERIMENT_COUNTS });
  } catch (err) {
    next(err);
  }
});

experimentRouter.post('/simulate-adaptive', authenticate, async (req, res, next) => {
  try {
    const body = z
      .object({
        certificateCount: z.number().int().min(1).max(10_000),
        minBatchSize: z.number().int().min(1).max(500).optional(),
        maxBatchSize: z.number().int().min(1).max(1000).optional(),
        defaultBatchSize: z.number().int().min(1).max(500).optional(),
        costWeight: z.number().min(0).max(1).optional(),
        timeWeight: z.number().min(0).max(1).optional(),
        proofWeight: z.number().min(0).max(1).optional(),
      })
      .parse(req.body);

    const optimization = selectAdaptiveBatches(body.certificateCount, body);
    res.json({ optimization });
  } catch (err) {
    next(err);
  }
});

experimentRouter.get('/', authenticate, async (req, res, next) => {
  try {
    const experiments = await prisma.benchmarkExperiment.findMany({
      where: { createdById: req.user!.id },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    res.json({ experiments, supportedCounts: SUPPORTED_EXPERIMENT_COUNTS });
  } catch (err) {
    next(err);
  }
});

experimentRouter.get('/:id', authenticate, async (req, res, next) => {
  try {
    const experiment = await prisma.benchmarkExperiment.findUnique({
      where: { id: paramStr(req.params.id) },
    });
    if (!experiment || experiment.createdById !== req.user!.id) {
      throw new AppError('Experiment not found', 404, 'NOT_FOUND');
    }
    res.json({ experiment });
  } catch (err) {
    next(err);
  }
});

experimentRouter.get('/:id/export', authenticate, async (req, res, next) => {
  try {
    const experiment = await prisma.benchmarkExperiment.findUnique({
      where: { id: paramStr(req.params.id) },
    });
    if (!experiment || experiment.createdById !== req.user!.id) {
      throw new AppError('Experiment not found', 404, 'NOT_FOUND');
    }

    const csv = experimentToCsv(experiment);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="benchmark-${experiment.certificateCount}-certs-${experiment.id}.csv"`
    );
    res.send(csv);
  } catch (err) {
    next(err);
  }
});
