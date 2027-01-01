import { Router } from 'express';
import { prisma } from '../config/prisma.js';
import { authenticate } from '../middleware/auth.js';

export const dashboardRouter = Router();

dashboardRouter.get('/stats', authenticate, async (req, res, next) => {
  try {
    const userId = req.user!.id;
    const userJobFilter = { createdById: userId };
    const userJobRelationFilter = { job: { createdById: userId } };

    const userJobs = await prisma.processingJob.findMany({
      where: userJobFilter,
      select: { id: true },
    });
    const userJobIds = userJobs.map((j) => j.id);

    const [
      totalCertificates,
      completedCertificates,
      revokedCertificates,
      totalBatches,
      confirmedBatches,
      totalVerifications,
      validVerifications,
      totalTransactions,
      totalJobs,
      recentJobs,
      recentVerifications,
    ] = await Promise.all([
      prisma.certificate.count({ where: userJobRelationFilter }),
      prisma.certificate.count({ where: { ...userJobRelationFilter, status: 'COMPLETED' } }),
      prisma.certificate.count({ where: { ...userJobRelationFilter, revoked: true } }),
      prisma.batch.count({ where: userJobRelationFilter }),
      prisma.batch.count({
        where: {
          ...userJobRelationFilter,
          registrationStatus: { in: ['CONFIRMED', 'FINAL_PENDING', 'FINAL_CONFIRMED'] },
        },
      }),
      prisma.verificationLog.count({ where: { verifiedByUserId: userId } }),
      prisma.verificationLog.count({ where: { verifiedByUserId: userId, result: 'VALID' } }),
      prisma.blockchainTransaction.count({
        where: {
          status: 'CONFIRMED',
          OR: [{ createdById: userId }, { jobId: { in: userJobIds } }],
        },
      }),
      prisma.processingJob.count({ where: userJobFilter }),
      prisma.processingJob.findMany({
        where: userJobFilter,
        orderBy: { createdAt: 'desc' },
        take: 5,
        include: {
          institution: { select: { name: true, code: true } },
        },
      }),
      prisma.verificationLog.findMany({
        where: { verifiedByUserId: userId },
        orderBy: { timestamp: 'desc' },
        take: 6,
        include: {
          certificate: {
            select: { id: true, studentName: true, certificateNumber: true, originalFilename: true },
          },
        },
      }),
    ]);

    res.json({
      stats: {
        totalCertificates,
        completedCertificates,
        revokedCertificates,
        totalBatches,
        confirmedBatches,
        totalVerifications,
        validVerifications,
        totalTransactions,
        totalJobs,
      },
      recentJobs,
      recentVerifications,
    });
  } catch (err) {
    next(err);
  }
});
