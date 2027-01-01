import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { waitAndVerifyTransaction } from '../services/blockchain/blockchainService.js';
import { downloadPdfFromDrive } from '../services/googleDrive/googleDriveService.js';
import { paramStr } from '../utils/params.js';

export const certificateRouter = Router();

certificateRouter.get('/', authenticate, async (req, res, next) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const batchId = typeof req.query.batchId === 'string' ? req.query.batchId : undefined;

    const where = {
      job: { createdById: req.user!.id },
      ...(batchId ? { batchId } : {}),
      ...(search
        ? {
            OR: [
              { id: { contains: search, mode: 'insensitive' as const } },
              { certificateNumber: { contains: search, mode: 'insensitive' as const } },
              { studentName: { contains: search, mode: 'insensitive' as const } },
              { originalFilename: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const certificates = await prisma.certificate.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        institution: { select: { name: true, code: true } },
        batch: { select: { batchNumber: true, merkleRoot: true, phdagNodeHash: true } },
      },
      take: 100,
    });

    res.json({ certificates });
  } catch (err) {
    next(err);
  }
});

certificateRouter.get('/:id', authenticate, async (req, res, next) => {
  try {
    const certificate = await prisma.certificate.findUnique({
      where: { id: paramStr(req.params.id) },
      include: {
        institution: true,
        job: { select: { createdById: true } },
        batch: { include: { phdagNode: true } },
      },
    });
    if (!certificate || certificate.job.createdById !== req.user!.id) {
      throw new AppError('Certificate not found', 404, 'NOT_FOUND');
    }

    const { job: _jobOwner, ...publicCert } = certificate;
    const safeCert = JSON.parse(
      JSON.stringify(publicCert, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
    );
    res.json({ certificate: safeCert });
  } catch (err) {
    next(err);
  }
});

certificateRouter.get('/:id/download', authenticate, async (req, res, next) => {
  try {
    const certificate = await prisma.certificate.findUnique({
      where: { id: paramStr(req.params.id) },
      include: { job: { select: { createdById: true } } },
    });
    if (!certificate || certificate.job.createdById !== req.user!.id) {
      throw new AppError('Certificate not found', 404, 'NOT_FOUND');
    }

    let pdfBuffer: Buffer | null = null;
    if (certificate.driveFileId) {
      pdfBuffer = await downloadPdfFromDrive(certificate.driveFileId);
    } else {
      const artifact = await prisma.jobArtifact.findUnique({
        where: { certificateId: certificate.id },
        select: { processedBytes: true },
      });
      if (artifact?.processedBytes) {
        pdfBuffer = Buffer.from(artifact.processedBytes);
      }
    }

    if (!pdfBuffer) {
      throw new AppError(
        'Processed certificate file is not available in Google Drive or pending buffer yet.',
        404,
        'FILE_UNAVAILABLE'
      );
    }

    const filename = certificate.processedFilename ?? `${certificate.id}_Verified.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});

certificateRouter.post(
  '/:id/revoke',
  authenticate,
  requireRole('ISSUER', 'ADMIN'),
  async (req, res, next) => {
    try {
      const body = z
        .object({
          txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/),
          reason: z.string().min(3).max(300),
        })
        .parse(req.body);

      const cert = await prisma.certificate.findUnique({
        where: { id: paramStr(req.params.id) },
        include: { batch: true, job: { select: { createdById: true } } },
      });
      if (!cert || cert.job.createdById !== req.user!.id || !cert.batch || !cert.merkleLeaf) {
        throw new AppError('Anchored certificate not found', 404, 'NOT_FOUND');
      }
      if (cert.revoked) {
        throw new AppError('Certificate is already revoked', 400, 'ALREADY_REVOKED');
      }

      const verified = await waitAndVerifyTransaction(
        body.txHash,
        'CertificateRevoked',
        (args) => {
          if (String(args.batchId).toLowerCase() !== cert.batch!.onChainBatchId.toLowerCase()) {
            throw new AppError('On-chain revocation batchId mismatch', 400, 'BATCH_MISMATCH');
          }
          if (String(args.certificateLeaf).toLowerCase() !== cert.merkleLeaf!.toLowerCase()) {
            throw new AppError('On-chain revocation certificateLeaf mismatch', 400, 'LEAF_MISMATCH');
          }
        }
      );

      const updated = await prisma.$transaction(async (tx) => {
        const updatedCert = await tx.certificate.update({
          where: { id: cert.id },
          data: {
            revoked: true,
            revokedAt: new Date(),
            revocationTxHash: verified.txHash,
            revocationReason: body.reason.trim(),
          },
        });

        await tx.blockchainTransaction.create({
          data: {
            txHash: verified.txHash,
            txType: 'CERTIFICATE_REVOCATION',
            createdById: req.user!.id,
            jobId: cert.jobId,
            batchId: cert.batchId,
            certificateId: cert.id,
            fromAddress: verified.fromAddress,
            toAddress: verified.toAddress,
            network: env.ETHEREUM_NETWORK,
            chainId: env.CHAIN_ID,
            blockNumber: verified.blockNumber,
            gasUsed: verified.gasUsed,
            effectiveGasPrice: verified.effectiveGasPrice,
            status: 'CONFIRMED',
            parsedEvents: verified.parsedEvents as never,
            confirmedAt: new Date(),
          },
        });

        return updatedCert;
      });

      res.json({ certificate: updated, tx: verified });
    } catch (err) {
      next(err);
    }
  }
);
