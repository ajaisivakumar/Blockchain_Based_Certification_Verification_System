import { Router } from 'express';
import multer from 'multer';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { authenticate, optionalAuthenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  getPublicCertificateVerificationRecord,
  verifyUploadedPdfCertificate,
} from '../services/verification/verificationService.js';
import { paramStr } from '../utils/params.js';

export const verificationRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_FILE_SIZE, files: 1 },
});

verificationRouter.post(
  '/upload',
  optionalAuthenticate,
  upload.single('certificate'),
  async (req, res, next) => {
    try {
      if (!req.file) {
        throw new AppError('Please upload a PDF certificate file', 400, 'NO_FILE');
      }

      const result = await verifyUploadedPdfCertificate({
        buffer: req.file.buffer,
        filename: req.file.originalname,
        userId: req.user?.id ?? null,
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

verificationRouter.get('/history/logs', authenticate, async (req, res, next) => {
  try {
    const logs = await prisma.verificationLog.findMany({
      where: { verifiedByUserId: req.user!.id },
      orderBy: { timestamp: 'desc' },
      include: {
        certificate: {
          select: {
            id: true,
            studentName: true,
            certificateNumber: true,
            course: true,
            institution: { select: { name: true } },
          },
        },
      },
      take: 100,
    });
    res.json({ logs });
  } catch (err) {
    next(err);
  }
});

verificationRouter.get('/:certificateId', async (req, res, next) => {
  try {
    const record = await getPublicCertificateVerificationRecord(paramStr(req.params.certificateId));
    if (!record) {
      throw new AppError('No registered certificate found for this ID', 404, 'NOT_REGISTERED');
    }
    res.json(record);
  } catch (err) {
    next(err);
  }
});
