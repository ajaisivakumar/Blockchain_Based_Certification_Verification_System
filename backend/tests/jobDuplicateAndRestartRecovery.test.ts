import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { computeSha256Hex } from '../src/services/hashing/hashService.js';

const dbState = vi.hoisted(() => ({
  existingCertHash: '',
  createdJobId: 'job-test-1',
  jobStatus: 'CREATED',
  createdCerts: [] as Array<Record<string, unknown>>,
  rejectedFiles: [] as Array<Record<string, unknown>>,
  confirmedBatchRecord: null as Record<string, unknown> | null,
  interruptedJobs: [] as Array<{ id: string }>,
}));

vi.mock('../src/config/prisma.js', () => {
  const txMock = {
    processingJob: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: dbState.createdJobId,
        ...data,
      })),
    },
    jobRejectedFile: {
      createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        dbState.rejectedFiles.push(...data);
        return { count: data.length };
      }),
    },
    certificate: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        dbState.createdCerts.push(data);
        return data;
      }),
    },
    jobArtifact: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    },
  };

  return {
    prisma: {
      certificate: {
        findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          const compound = where.institutionId_originalHash as
            | { institutionId: string; originalHash: string }
            | undefined;
          if (compound && compound.originalHash === dbState.existingCertHash) {
            return { id: 'CERT-EXISTING01', originalFilename: 'Existing.pdf' };
          }
          return null;
        }),
      },
      processingJob: {
        findUnique: vi.fn(async () => ({ id: dbState.createdJobId, status: dbState.jobStatus })),
        findMany: vi.fn(async () => dbState.interruptedJobs),
      },
      processingEvent: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: `evt-${Date.now()}`,
          timestamp: new Date(),
          ...data,
        })),
      },
      batch: {
        findUnique: vi.fn(async () => dbState.confirmedBatchRecord),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
    },
  };
});

async function makePdf(label: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText(label, { x: 40, y: 720, size: 16, font });
  return Buffer.from(await doc.save());
}

describe('Duplicate Detection, CSV Metadata Validation & Idempotent Job Recovery', () => {
  beforeEach(() => {
    dbState.createdCerts = [];
    dbState.rejectedFiles = [];
    dbState.jobStatus = 'CREATED';
    dbState.confirmedBatchRecord = null;
    dbState.interruptedJobs = [];
  });

  it('parses metadata CSV and flags duplicate CSV filenames', async () => {
    const { parseMetadataCsv } = await import(
      '../src/services/processing/processingPipelineService.js'
    );
    const csv = Buffer.from(
      'filename,student_name,certificate_number,course,issue_date\n' +
        'Student_001.pdf,Example Student A,CERT001,B.E. CSE,2027-06-15\n' +
        'Student_001.pdf,Duplicate Row,CERT002,B.E. CSE,2027-06-15\n'
    );
    const parsed = parseMetadataCsv(csv);
    expect(parsed.byFilename.size).toBe(1);
    expect(parsed.byFilename.get('student_001.pdf')?.studentName).toBe('Example Student A');
    expect(parsed.errors.some((e) => e.includes('Duplicate filename'))).toBe(true);
  }, 30_000);

  it('rejects executables, intra-folder duplicates, and already-registered DB duplicates', async () => {
    const { createProcessingJob } = await import(
      '../src/services/processing/processingPipelineService.js'
    );

    const pdf1 = await makePdf('Unique Student 001');
    const pdfExisting = await makePdf('Already Registered Student');
    dbState.existingCertHash = computeSha256Hex(pdfExisting);

    const metadataMap = new Map([
      [
        'student_001.pdf',
        { studentName: 'Student One', certificateNumber: 'CN-001', course: 'CSE', issueDate: '2027-06-15' },
      ],
    ]);

    const jobId = await createProcessingJob({
      userId: 'user-1',
      institutionId: 'inst-1',
      folderName: 'University_Certificates',
      files: [
        { originalname: 'Student_001.pdf', buffer: pdf1, mimetype: 'application/pdf', size: pdf1.length },
        { originalname: 'Student_001_copy.pdf', buffer: pdf1, mimetype: 'application/pdf', size: pdf1.length },
        { originalname: 'Existing.pdf', buffer: pdfExisting, mimetype: 'application/pdf', size: pdfExisting.length },
        { originalname: 'bad.exe', buffer: Buffer.from('MZ\x90\x00exe'), mimetype: 'application/octet-stream', size: 12 },
      ],
      metadataMap,
    });

    expect(jobId).toBe(dbState.createdJobId);
    expect(dbState.createdCerts).toHaveLength(1);
    expect(dbState.createdCerts[0].studentName).toBe('Student One');
    expect(dbState.rejectedFiles).toHaveLength(3);
    expect(dbState.rejectedFiles.filter((r) => r.category === 'DUPLICATE')).toHaveLength(2);
    expect(dbState.rejectedFiles.filter((r) => r.category === 'INVALID_PDF')).toHaveLength(1);
  });

  it('prevents duplicate batch registration when confirmBlockchainTransactionForBatch is retried', async () => {
    const { confirmBlockchainTransactionForBatch } = await import(
      '../src/services/processing/processingPipelineService.js'
    );
    dbState.confirmedBatchRecord = {
      id: 'batch-1',
      jobId: dbState.createdJobId,
      batchNumber: 1,
      blockchainTransactionHash: '0x' + 'ab'.repeat(32),
      finalAnchorTransactionHash: null,
      institution: { issuerWallet: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' },
      phdagNode: null,
    };

    const res = await confirmBlockchainTransactionForBatch({
      jobId: dbState.createdJobId,
      batchId: 'batch-1',
      txHash: '0x' + 'cd'.repeat(32),
      phase: 'BATCH_REGISTRATION',
    });

    expect(res).toEqual({
      alreadyConfirmed: true,
      txHash: '0x' + 'ab'.repeat(32),
    });
  });

  it('blocks metadata updates once job has started processing', async () => {
    const { updateJobCertificatesMetadata } = await import(
      '../src/services/processing/processingPipelineService.js'
    );
    dbState.jobStatus = 'RUNNING';
    await expect(
      updateJobCertificatesMetadata(dbState.createdJobId, [{ certificateId: 'CERT-1', studentName: 'X' }])
    ).rejects.toThrow('before processing starts');
  });
});
