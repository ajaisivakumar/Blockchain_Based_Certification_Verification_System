import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { jobEventBus } from '../services/processing/jobEventBus.js';
import {
  createProcessingJob,
  parseMetadataCsv,
  triggerJobPipeline,
  updateJobCertificatesMetadata,
  UploadedCertificateMetadata,
} from '../services/processing/processingPipelineService.js';
import { paramStr } from '../utils/params.js';

export const jobRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: env.MAX_FILE_SIZE,
    files: env.MAX_FILES_PER_JOB + 1,
  },
});

async function requireOwnedJob(jobId: string, userId: string) {
  const job = await prisma.processingJob.findUnique({ where: { id: jobId } });
  if (!job || job.createdById !== userId) {
    throw new AppError('Processing job not found', 404, 'JOB_NOT_FOUND');
  }
  return job;
}

jobRouter.post(
  '/',
  authenticate,
  requireRole('ISSUER', 'ADMIN'),
  upload.fields([
    { name: 'certificates', maxCount: env.MAX_FILES_PER_JOB },
    { name: 'metadataCsv', maxCount: 1 },
  ]),
  async (req, res, next) => {
    try {
      const filesObj = req.files as Record<string, Express.Multer.File[]> | undefined;
      const certFiles = filesObj?.certificates ?? [];
      const csvFiles = filesObj?.metadataCsv ?? [];

      if (certFiles.length === 0) {
        throw new AppError('Please select at least one PDF certificate file', 400, 'NO_FILES');
      }

      let institutionId = req.user!.institutionId;
      if (!institutionId && req.user!.role === 'ADMIN' && typeof req.body.institutionId === 'string') {
        institutionId = req.body.institutionId;
      }
      if (!institutionId) {
        throw new AppError(
          'Your account must be linked to an authorized institution before creating a job.',
          400,
          'NO_INSTITUTION'
        );
      }

      const institution = await prisma.institution.findUnique({ where: { id: institutionId } });
      if (!institution) {
        throw new AppError('Linked institution not found', 404, 'INSTITUTION_NOT_FOUND');
      }

      let metadataMap = new Map<string, UploadedCertificateMetadata>();
      let csvErrors: string[] = [];

      if (csvFiles[0]) {
        const parsedCsv = parseMetadataCsv(csvFiles[0].buffer);
        metadataMap = parsedCsv.byFilename;
        csvErrors = parsedCsv.errors;
      }

      if (typeof req.body.metadataJson === 'string' && req.body.metadataJson.trim()) {
        const parsedManual = JSON.parse(req.body.metadataJson) as Record<
          string,
          UploadedCertificateMetadata
        >;
        for (const [k, v] of Object.entries(parsedManual)) {
          metadataMap.set(k.toLowerCase(), v);
        }
      }

      const folderName =
        typeof req.body.folderName === 'string' && req.body.folderName.trim()
          ? req.body.folderName.trim().slice(0, 120)
          : 'Certificate_Batch';

      const jobId = await createProcessingJob({
        userId: req.user!.id,
        institutionId,
        folderName,
        files: certFiles,
        metadataMap,
        csvErrors,
      });

      const job = await prisma.processingJob.findUnique({
        where: { id: jobId },
        include: {
          certificates: { orderBy: { originalFilename: 'asc' } },
          rejectedFiles: true,
        },
      });

      res.status(201).json({ job, csvErrors });
    } catch (err) {
      next(err);
    }
  }
);

jobRouter.put('/:id/metadata', authenticate, requireRole('ISSUER', 'ADMIN'), async (req, res, next) => {
  try {
    const schema = z.object({
      updates: z.array(
        z.object({
          certificateId: z.string().min(1),
          studentName: z.string().max(160).nullable().optional(),
          certificateNumber: z.string().max(80).nullable().optional(),
          course: z.string().max(160).nullable().optional(),
          issueDate: z.string().max(40).nullable().optional(),
        })
      ),
    });
    const { updates } = schema.parse(req.body);
    const jobId = paramStr(req.params.id);
    await requireOwnedJob(jobId, req.user!.id);
    await updateJobCertificatesMetadata(jobId, updates);
    const certificates = await prisma.certificate.findMany({
      where: { jobId },
      orderBy: { originalFilename: 'asc' },
    });
    res.json({ certificates });
  } catch (err) {
    next(err);
  }
});

jobRouter.get('/', authenticate, async (req, res, next) => {
  try {
    const jobs = await prisma.processingJob.findMany({
      where: { createdById: req.user!.id },
      orderBy: { createdAt: 'desc' },
      include: {
        institution: { select: { name: true, code: true, issuerWallet: true } },
        optimizationResult: {
          select: { selectedBatchSizes: true, estimatedCost: true, actualGasUsed: true },
        },
      },
      take: 50,
    });
    res.json({ jobs });
  } catch (err) {
    next(err);
  }
});

jobRouter.get('/:id', authenticate, async (req, res, next) => {
  try {
    const job = await prisma.processingJob.findUnique({
      where: { id: paramStr(req.params.id) },
      include: {
        institution: true,
        rejectedFiles: true,
        batches: {
          orderBy: { batchNumber: 'asc' },
          include: { phdagNode: true },
        },
        certificates: {
          orderBy: [{ batchId: 'asc' }, { leafIndex: 'asc' }, { originalFilename: 'asc' }],
        },
        optimizationResult: true,
      },
    });
    if (!job || job.createdById !== req.user!.id) {
      throw new AppError('Processing job not found', 404, 'JOB_NOT_FOUND');
    }

    const serializedJob = {
      ...job,
      batches: job.batches.map((b) => ({
        ...b,
        phdagNode: b.phdagNode
          ? { ...b.phdagNode, timestamp: b.phdagNode.timestamp.toString() }
          : null,
      })),
    };
    res.json({ job: serializedJob });
  } catch (err) {
    next(err);
  }
});

jobRouter.get('/:id/events', authenticate, async (req, res, next) => {
  try {
    const jobId = paramStr(req.params.id);
    await requireOwnedJob(jobId, req.user!.id);
    const stage = typeof req.query.stage === 'string' ? req.query.stage : undefined;
    const certificateId =
      typeof req.query.certificateId === 'string' ? req.query.certificateId : undefined;

    const events = await prisma.processingEvent.findMany({
      where: {
        jobId,
        ...(stage ? { stage } : {}),
        ...(certificateId ? { certificateId } : {}),
      },
      orderBy: { timestamp: 'asc' },
    });
    res.json({ events });
  } catch (err) {
    next(err);
  }
});

jobRouter.get('/:id/stream', authenticate, async (req, res, next) => {
  try {
    const jobId = paramStr(req.params.id);
    const job = await requireOwnedJob(jobId, req.user!.id);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    // Send persisted backlog so client recovers full state on reconnect
    const pastEvents = await prisma.processingEvent.findMany({
      where: { jobId },
      orderBy: { timestamp: 'asc' },
    });

    res.write(
      `event: snapshot\ndata: ${JSON.stringify({
        jobId,
        status: job.status,
        currentStage: job.currentStage,
        events: pastEvents,
      })}\n\n`
    );

    const listener = (payload: unknown) => {
      res.write(`event: progress\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const channel = `job:${jobId}`;
    jobEventBus.on(channel, listener);

    const heartbeat = setInterval(() => {
      res.write(`event: heartbeat\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
    }, 15_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      jobEventBus.off(channel, listener);
    });
  } catch (err) {
    next(err);
  }
});

jobRouter.get('/:id/report', authenticate, async (req, res, next) => {
  try {
    const job = await prisma.processingJob.findUnique({
      where: { id: paramStr(req.params.id) },
      include: {
        institution: true,
        batches: { orderBy: { batchNumber: 'asc' }, include: { phdagNode: true } },
        certificates: { orderBy: { originalFilename: 'asc' } },
        optimizationResult: true,
        events: { orderBy: { timestamp: 'asc' } },
        rejectedFiles: true,
      },
    });
    if (!job || job.createdById !== req.user!.id) {
      throw new AppError('Processing job not found', 404, 'JOB_NOT_FOUND');
    }

    const safeReport = JSON.parse(
      JSON.stringify(job, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
    );
    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="processing-report-${job.id}.json"`
    );
    res.send(JSON.stringify(safeReport, null, 2));
  } catch (err) {
    next(err);
  }
});

jobRouter.post('/:id/start', authenticate, requireRole('ISSUER', 'ADMIN'), async (req, res, next) => {
  try {
    const job = await requireOwnedJob(paramStr(req.params.id), req.user!.id);
    if (job.validFiles === 0) {
      throw new AppError('No valid PDF files in job to process', 400, 'NO_VALID_FILES');
    }
    if (job.status === 'COMPLETED') {
      return res.json({ message: 'Job already completed', job });
    }

    triggerJobPipeline(job.id);
    res.json({ message: 'Processing started', jobId: job.id });
  } catch (err) {
    next(err);
  }
});

jobRouter.post('/:id/cancel', authenticate, requireRole('ISSUER', 'ADMIN'), async (req, res, next) => {
  try {
    const job = await requireOwnedJob(paramStr(req.params.id), req.user!.id);
    if (job.status === 'COMPLETED') {
      throw new AppError('Completed job cannot be cancelled', 400, 'ALREADY_COMPLETED');
    }

    await prisma.processingJob.update({
      where: { id: job.id },
      data: {
        cancelledRequested: true,
        ...(job.status !== 'RUNNING' ? { status: 'CANCELLED', completedAt: new Date() } : {}),
      },
    });
    res.json({ message: 'Cancellation requested', jobId: job.id });
  } catch (err) {
    next(err);
  }
});

jobRouter.post('/:id/retry', authenticate, requireRole('ISSUER', 'ADMIN'), async (req, res, next) => {
  try {
    const job = await requireOwnedJob(paramStr(req.params.id), req.user!.id);
    if (job.status === 'COMPLETED') {
      return res.json({ message: 'Job already completed', jobId: job.id });
    }

    await prisma.processingJob.update({
      where: { id: job.id },
      data: { cancelledRequested: false, errorMessage: null },
    });

    await jobEventBus.emitJobEvent({
      jobId: job.id,
      stage: job.currentStage,
      status: 'RUNNING',
      message: 'Retrying job from last persisted checkpoint without repeating confirmed blockchain registrations...',
    });

    triggerJobPipeline(job.id);
    res.json({ message: 'Job retry triggered', jobId: job.id });
  } catch (err) {
    next(err);
  }
});
