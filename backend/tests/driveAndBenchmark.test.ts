import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockDriveOps = vi.hoisted(() => ({
  filesListCalls: 0,
  filesCreateCalls: 0,
  failFirstUploadAttempts: 0,
  experimentsSaved: [] as Array<Record<string, unknown>>,
}));

vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: vi.fn().mockImplementation(() => ({
        setCredentials: vi.fn(),
      })),
      JWT: vi.fn(),
    },
    drive: vi.fn(() => ({
      files: {
        list: vi.fn(async () => {
          mockDriveOps.filesListCalls += 1;
          return { data: { files: [] } };
        }),
        create: vi.fn(async () => {
          mockDriveOps.filesCreateCalls += 1;
          if (mockDriveOps.filesCreateCalls <= mockDriveOps.failFirstUploadAttempts) {
            const err = new Error('Temporary 503 Drive API failure') as Error & { code?: number };
            err.code = 503;
            throw err;
          }
          return { data: { id: `drive-file-${mockDriveOps.filesCreateCalls}` } };
        }),
        get: vi.fn(async () => ({ data: Buffer.from('%PDF-1.7') })),
      },
    })),
  },
}));

vi.mock('../src/config/prisma.js', () => ({
  prisma: {
    benchmarkExperiment: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const saved = { id: `exp-${mockDriveOps.experimentsSaved.length + 1}`, createdAt: new Date(), ...data };
        mockDriveOps.experimentsSaved.push(saved);
        return saved;
      }),
    },
  },
}));

describe('Google Drive Retry Recovery & Multi-Scale Research Benchmarks', () => {
  beforeEach(async () => {
    mockDriveOps.filesListCalls = 0;
    mockDriveOps.filesCreateCalls = 0;
    mockDriveOps.failFirstUploadAttempts = 0;
    const { env } = await import('../src/config/env.js');
    env.GOOGLE_CLIENT_ID = 'test-client-id';
    env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
    env.GOOGLE_REFRESH_TOKEN = 'test-refresh-token';
    env.GOOGLE_DRIVE_FOLDER_ID = 'root-folder-123';
  });

  it('retries transient Google Drive 503 errors and recovers cleanly', async () => {
    const { uploadProcessedPdfToDrive } = await import(
      '../src/services/googleDrive/googleDriveService.js'
    );
    mockDriveOps.failFirstUploadAttempts = 2;

    const uploaded = await uploadProcessedPdfToDrive({
      folderId: 'batch-folder-1',
      filename: 'Student_001_Verified.pdf',
      pdfBuffer: Buffer.from('%PDF-1.7 synthetic'),
      certificateId: 'CERT-RETRY001',
    });

    expect(mockDriveOps.filesCreateCalls).toBe(3);
    expect(uploaded.fileId).toBe('drive-file-3');
    expect(uploaded.folderId).toBe('batch-folder-1');
  });

  it('surfaces clear error after exhausting permanent/repeated Drive failures without losing state', async () => {
    const { uploadProcessedPdfToDrive } = await import(
      '../src/services/googleDrive/googleDriveService.js'
    );
    mockDriveOps.failFirstUploadAttempts = 5;

    await expect(
      uploadProcessedPdfToDrive({
        folderId: 'batch-folder-1',
        filename: 'Student_002_Verified.pdf',
        pdfBuffer: Buffer.from('%PDF-1.7 synthetic'),
        certificateId: 'CERT-FAIL002',
      })
    ).rejects.toThrow('Temporary 503 Drive API failure');
  });

  it('executes synthetic research benchmarks (10, 50, 100, 1000) and exports valid CSV', async () => {
    const { runResearchBenchmark, experimentToCsv } = await import(
      '../src/services/research/benchmarkService.js'
    );

    for (const n of [10, 50, 100, 1000]) {
      const exp = await runResearchBenchmark({ certificateCount: n, fixedBatchSize: 25 });
      const res = exp.results as {
        syntheticBenchmark: boolean;
        approaches: Array<{
          approach: string;
          totalGasUsed: number;
          merkleProofSizeBytes: number;
          phdagGasOverhead: number;
        }>;
      };
      expect(res.syntheticBenchmark).toBe(true);
      expect(res.approaches).toHaveLength(3);

      const ind = res.approaches[0];
      const adaptive = res.approaches[2];
      expect(adaptive.totalGasUsed).toBeLessThan(ind.totalGasUsed);
      expect(adaptive.phdagGasOverhead).toBeGreaterThan(0);

      const csv = experimentToCsv(exp);
      expect(csv).toContain('A_INDIVIDUAL');
      expect(csv).toContain('B_FIXED_MERKLE');
      expect(csv).toContain('C_ADAPTIVE_MERKLE_PHDAG');
    }
  });
});
