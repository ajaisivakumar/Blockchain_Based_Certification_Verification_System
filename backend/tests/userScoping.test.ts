import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('../src/services/googleDrive/googleDriveService.js', () => ({
  uploadPdfToDrive: vi.fn(),
  downloadPdfFromDrive: vi.fn(),
  verifyGoogleDriveAccess: vi.fn(),
}));

vi.mock('../src/services/pdf/pdfService.js', () => ({
  validatePdfBuffer: vi.fn(),
  embedQrCodeIntoPdf: vi.fn(),
  extractQrFromPdfBuffer: vi.fn(),
}));

const users = {
  'user-a': {
    id: 'user-a',
    email: 'issuer-a@univ.edu',
    name: 'Issuer A',
    role: 'ISSUER' as const,
    walletAddress: '0x1111111111111111111111111111111111111111',
    institutionId: 'inst-1',
  },
  'user-b': {
    id: 'user-b',
    email: 'verifier-b@employer.com',
    name: 'Verifier B',
    role: 'VERIFIER' as const,
    walletAddress: null,
    institutionId: null,
  },
};

const sampleLogs = [
  {
    id: 'log-anon',
    certificateId: 'CERT-1',
    uploadedFilename: 'Student_001.pdf',
    uploadedHash: 'abc',
    result: 'VALID',
    checks: {},
    verificationDuration: 120,
    verifiedByUserId: null,
    timestamp: new Date('2026-12-29T01:00:00Z'),
    certificate: { id: 'CERT-1', studentName: 'Alice', certificateNumber: 'C-1', course: 'CSE', institution: { name: 'Univ' }, originalFilename: 'Student_001.pdf' },
  },
  {
    id: 'log-a',
    certificateId: 'CERT-1',
    uploadedFilename: 'A_Checked.pdf',
    uploadedHash: 'def',
    result: 'VALID',
    checks: {},
    verificationDuration: 100,
    verifiedByUserId: 'user-a',
    timestamp: new Date('2026-12-29T02:00:00Z'),
    certificate: { id: 'CERT-1', studentName: 'Alice', certificateNumber: 'C-1', course: 'CSE', institution: { name: 'Univ' }, originalFilename: 'A_Checked.pdf' },
  },
  {
    id: 'log-b',
    certificateId: 'CERT-1',
    uploadedFilename: 'B_Checked.pdf',
    uploadedHash: 'ghi',
    result: 'DOCUMENT_MODIFIED',
    checks: {},
    verificationDuration: 90,
    verifiedByUserId: 'user-b',
    timestamp: new Date('2026-12-29T03:00:00Z'),
    certificate: { id: 'CERT-1', studentName: 'Alice', certificateNumber: 'C-1', course: 'CSE', institution: { name: 'Univ' }, originalFilename: 'B_Checked.pdf' },
  },
];

const sampleJobA = {
  id: 'job-a',
  institutionId: 'inst-1',
  createdById: 'user-a',
  uploadedFolderName: 'Folder_A',
  totalFiles: 1,
  validFiles: 1,
  invalidFiles: 0,
  duplicateFiles: 0,
  processedFiles: 1,
  failedFiles: 0,
  status: 'COMPLETED',
  currentStage: 'COMPLETED',
  createdAt: new Date('2026-12-29T01:00:00Z'),
  institution: { name: 'Univ', code: 'UNIV_1', issuerWallet: '0x1111111111111111111111111111111111111111' },
  batches: [],
  certificates: [],
  rejectedFiles: [],
  events: [],
  optimizationResult: null,
};

const sampleBatchA = {
  id: 'batch-a',
  batchNumber: 1,
  onChainBatchId: '0x' + 'aa'.repeat(32),
  jobId: 'job-a',
  institutionId: 'inst-1',
  certificateCount: 1,
  merkleRoot: '0x' + 'bb'.repeat(32),
  processedMerkleRoot: '0x' + 'cc'.repeat(32),
  merkleTreeData: null,
  registrationStatus: 'CONFIRMED',
  job: { createdById: 'user-a' },
  institution: { name: 'Univ', code: 'UNIV_1', issuerWallet: '0x1111111111111111111111111111111111111111' },
  phdagNode: null,
  certificates: [],
};

const sampleCertA = {
  id: 'CERT-1',
  jobId: 'job-a',
  job: { createdById: 'user-a' },
  institution: { name: 'Univ', code: 'UNIV_1' },
  batch: { batchNumber: 1, merkleRoot: '0x1', phdagNodeHash: '0x2' },
};

const sampleExpA = {
  id: 'exp-a',
  certificateCount: 10,
  executionMode: 'SIMULATED',
  fixedBatchSize: 5,
  results: {},
  createdById: 'user-a',
  createdAt: new Date(),
};

vi.mock('../src/config/prisma.js', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => users[where.id as keyof typeof users] ?? null),
    },
    processingJob: {
      findMany: vi.fn(async ({ where }: { where?: { createdById?: string } }) =>
        where?.createdById === 'user-a' ? [sampleJobA] : []
      ),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === 'job-a' ? sampleJobA : null
      ),
      count: vi.fn(async ({ where }: { where?: { createdById?: string } }) =>
        where?.createdById === 'user-a' ? 1 : 0
      ),
    },
    certificate: {
      findMany: vi.fn(async ({ where }: { where?: { job?: { createdById?: string } } }) =>
        where?.job?.createdById === 'user-a' ? [sampleCertA] : []
      ),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === 'CERT-1' ? sampleCertA : null
      ),
      count: vi.fn(async ({ where }: { where?: { job?: { createdById?: string }; revoked?: boolean } }) => {
        if (where?.revoked) return 0;
        return where?.job?.createdById === 'user-a' ? 1 : 0;
      }),
    },
    batch: {
      findMany: vi.fn(async ({ where }: { where?: { job?: { createdById?: string } } }) =>
        where?.job?.createdById === 'user-a' ? [sampleBatchA] : []
      ),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === 'batch-a' ? sampleBatchA : null
      ),
      count: vi.fn(async ({ where }: { where?: { job?: { createdById?: string } } }) =>
        where?.job?.createdById === 'user-a' ? 1 : 0
      ),
    },
    pHDAGNode: {
      findMany: vi.fn(async ({ where }: { where?: { batch?: { job?: { createdById?: string } } } }) =>
        where?.batch?.job?.createdById === 'user-a'
          ? [
              {
                id: 'node-a',
                nodeHash: '0x' + 'dd'.repeat(32),
                timestamp: BigInt(1700000000),
                blockchainTransactionHash: '0x' + 'ee'.repeat(32),
                institution: { id: 'inst-1', name: 'Univ', code: 'UNIV_1', issuerWallet: '0x1111111111111111111111111111111111111111' },
                batch: { id: 'batch-a', batchNumber: 1, onChainBatchId: '0x1', merkleRoot: '0x2', processedMerkleRoot: '0x3', registrationStatus: 'CONFIRMED', blockchainTransactionHash: null, finalAnchorTransactionHash: null, blockNumber: 1, gasUsed: '21000' },
              },
            ]
          : []
      ),
    },
    verificationLog: {
      findMany: vi.fn(async ({ where }: { where?: { verifiedByUserId?: string } }) =>
        sampleLogs.filter((l) => where?.verifiedByUserId && l.verifiedByUserId === where.verifiedByUserId)
      ),
      count: vi.fn(async ({ where }: { where?: { verifiedByUserId?: string; result?: string } }) =>
        sampleLogs.filter(
          (l) =>
            where?.verifiedByUserId &&
            l.verifiedByUserId === where.verifiedByUserId &&
            (!where.result || l.result === where.result)
        ).length
      ),
    },
    blockchainTransaction: {
      findMany: vi.fn(async ({ where }: { where?: { OR?: Array<{ createdById?: string; jobId?: { in: string[] } }> } }) => {
        const orList = where?.OR ?? [];
        const matchesA = orList.some(
          (c) => c.createdById === 'user-a' || c.jobId?.in?.includes('job-a')
        );
        return matchesA ? [{ id: 'tx-a', txHash: '0x' + '11'.repeat(32), txType: 'BATCH_REGISTRATION', status: 'CONFIRMED', chainId: 11155111, fromAddress: '0x1', toAddress: '0x2', network: 'sepolia' }] : [];
      }),
      count: vi.fn(async ({ where }: { where?: { OR?: Array<{ createdById?: string; jobId?: { in: string[] } }> } }) => {
        const orList = where?.OR ?? [];
        const matchesA = orList.some(
          (c) => c.createdById === 'user-a' || c.jobId?.in?.includes('job-a')
        );
        return matchesA ? 1 : 0;
      }),
    },
    benchmarkExperiment: {
      findMany: vi.fn(async ({ where }: { where?: { createdById?: string } }) =>
        where?.createdById === 'user-a' ? [sampleExpA] : []
      ),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === 'exp-a' ? sampleExpA : null
      ),
    },
  },
}));

describe('Per-User Data Isolation Across API Routes', () => {
  let tokenA: string;
  let tokenB: string;
  let app: ReturnType<typeof import('../src/app.js').createApp>;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'test-secret-key-for-vitest-only-123456';
    const { env } = await import('../src/config/env.js');
    env.JWT_SECRET = 'test-secret-key-for-vitest-only-123456';
    const { signAuthToken } = await import('../src/middleware/auth.js');
    const { createApp } = await import('../src/app.js');
    app = createApp();
    tokenA = signAuthToken(users['user-a']);
    tokenB = signAuthToken(users['user-b']);
  }, 60_000);

  it('isolates verification history and dashboard stats strictly per user and excludes anonymous verifications', async () => {
    const resLogsA = await request(app)
      .get('/api/verify/history/logs')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(resLogsA.status).toBe(200);
    expect(resLogsA.body.logs.map((l: { id: string }) => l.id)).toEqual(['log-a']);

    const resLogsB = await request(app)
      .get('/api/verify/history/logs')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(resLogsB.status).toBe(200);
    expect(resLogsB.body.logs.map((l: { id: string }) => l.id)).toEqual(['log-b']);

    const dashA = await request(app)
      .get('/api/dashboard/stats')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(dashA.status).toBe(200);
    expect(dashA.body.stats.totalVerifications).toBe(1);
    expect(dashA.body.stats.validVerifications).toBe(1);
    expect(dashA.body.stats.totalCertificates).toBe(1);
    expect(dashA.body.recentVerifications.map((l: { id: string }) => l.id)).toEqual(['log-a']);

    const dashB = await request(app)
      .get('/api/dashboard/stats')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(dashB.status).toBe(200);
    expect(dashB.body.stats.totalVerifications).toBe(1);
    expect(dashB.body.stats.validVerifications).toBe(0);
    expect(dashB.body.stats.totalCertificates).toBe(0);
    expect(dashB.body.stats.totalBatches).toBe(0);
    expect(dashB.body.stats.totalTransactions).toBe(0);
    expect(dashB.body.recentJobs).toEqual([]);
    expect(dashB.body.recentVerifications.map((l: { id: string }) => l.id)).toEqual(['log-b']);
  });

  it('blocks cross-user access to jobs, batches, certificates, phdag, transactions, and experiments', async () => {
    const [jobsB, jobDetailB, certsB, certDetailB, batchesB, batchTreeB, phdagB, txsB, expsB, expDetailB] =
      await Promise.all([
        request(app).get('/api/jobs').set('Authorization', `Bearer ${tokenB}`),
        request(app).get('/api/jobs/job-a').set('Authorization', `Bearer ${tokenB}`),
        request(app).get('/api/certificates').set('Authorization', `Bearer ${tokenB}`),
        request(app).get('/api/certificates/CERT-1').set('Authorization', `Bearer ${tokenB}`),
        request(app).get('/api/batches').set('Authorization', `Bearer ${tokenB}`),
        request(app).get('/api/batches/batch-a/merkle-tree').set('Authorization', `Bearer ${tokenB}`),
        request(app).get('/api/phdag').set('Authorization', `Bearer ${tokenB}`),
        request(app).get('/api/blockchain/transactions').set('Authorization', `Bearer ${tokenB}`),
        request(app).get('/api/experiments').set('Authorization', `Bearer ${tokenB}`),
        request(app).get('/api/experiments/exp-a').set('Authorization', `Bearer ${tokenB}`),
      ]);

    expect(jobsB.body.jobs).toEqual([]);
    expect(jobDetailB.status).toBe(404);
    expect(certsB.body.certificates).toEqual([]);
    expect(certDetailB.status).toBe(404);
    expect(batchesB.body.batches).toEqual([]);
    expect(batchTreeB.status).toBe(404);
    expect(phdagB.body.nodes).toEqual([]);
    expect(txsB.body.transactions).toEqual([]);
    expect(expsB.body.experiments).toEqual([]);
    expect(expDetailB.status).toBe(404);
  });
});
