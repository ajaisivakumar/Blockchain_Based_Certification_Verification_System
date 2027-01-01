import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  computeCertificateMerkleLeaf,
  computeOnChainBatchId,
  computeProcessedDocumentLeaf,
  computeSha256Hex,
} from '../src/services/hashing/hashService.js';
import { buildMerkleTree } from '../src/services/merkle/merkleService.js';
import { computePhdagNodeHash } from '../src/services/phdag/phdagService.js';
import { generateCertificateQrPng } from '../src/services/qrcode/qrService.js';
import { embedQrCodeIntoPdf } from '../src/services/pdf/pdfService.js';

const mockState = vi.hoisted(() => ({
  certRecord: null as Record<string, unknown> | null,
  phdagNodes: [] as Array<Record<string, unknown>>,
  onChainStatus: {
    available: true,
    batchAnchored: true,
    merkleProofValid: true,
    processedProofValid: true,
    isRevoked: false,
    issuerAuthorized: true,
    phdagHeadMatched: true,
  },
  rpcUnavailable: false,
}));

vi.mock('../src/config/prisma.js', () => ({
  prisma: {
    certificate: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        if (mockState.certRecord && mockState.certRecord.id === where.id) {
          return mockState.certRecord;
        }
        return null;
      }),
    },
    pHDAGNode: {
      findMany: vi.fn(async () => mockState.phdagNodes),
    },
    verificationLog: {
      create: vi.fn(async () => ({ id: 'log-1' })),
    },
  },
}));

vi.mock('../src/services/blockchain/blockchainService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/blockchain/blockchainService.js')>();
  return {
    ...actual,
    verifyCertificateOnChain: vi.fn(async () => {
      if (mockState.rpcUnavailable) {
        throw new actual.BlockchainUnavailableError('Simulated RPC outage');
      }
      return mockState.onChainStatus;
    }),
    fetchOnChainPhdagBatchNodes: vi.fn(async () => {
      if (mockState.rpcUnavailable) {
        throw new actual.BlockchainUnavailableError('Simulated RPC outage');
      }
      return new Set(mockState.phdagNodes.map((n) => String(n.nodeHash).toLowerCase()));
    }),
  };
});

async function createPdf(text: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText(text, { x: 50, y: 700, size: 16, font });
  return Buffer.from(await doc.save());
}

describe('Verification Engine Outcomes & Tampering / Copied QR / RPC Outage Handling', () => {
  let verifiedPdf: Buffer;
  let copiedQrFakePdf: Buffer;
  let noQrPdf: Buffer;

  beforeEach(async () => {
    mockState.rpcUnavailable = false;
    mockState.onChainStatus = {
      available: true,
      batchAnchored: true,
      merkleProofValid: true,
      processedProofValid: true,
      isRevoked: false,
      issuerAuthorized: true,
      phdagHeadMatched: true,
    };

    const certId = 'CERT-E2EVERIFY01';
    const instId = 'inst-verify-1';
    const issuerWallet = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

    const originalPdf = await createPdf('Official Academic Degree - Example Student');
    noQrPdf = originalPdf;
    const originalHash = computeSha256Hex(originalPdf);
    const { leaf: merkleLeaf } = computeCertificateMerkleLeaf({
      certificateId: certId,
      originalHashHex: originalHash,
      institutionId: instId,
      certificateNumber: 'DEG-2027-001',
    });

    const { pngBuffer } = await generateCertificateQrPng(certId);
    const embedded = await embedQrCodeIntoPdf({
      originalBuffer: originalPdf,
      originalFilename: 'Degree.pdf',
      qrPngBuffer: pngBuffer,
    });
    verifiedPdf = embedded.processedBuffer;
    const processedHash = computeSha256Hex(verifiedPdf);

    // Fake certificate containing the copied QR code from Degree.pdf
    const forgedBase = await createPdf('FORGED DEGREE CERTIFICATE - UNAUTHORIZED');
    const forgedEmbed = await embedQrCodeIntoPdf({
      originalBuffer: forgedBase,
      originalFilename: 'Forged.pdf',
      qrPngBuffer: pngBuffer,
    });
    copiedQrFakePdf = forgedEmbed.processedBuffer;

    const tree = buildMerkleTree([{ id: certId, leaf: merkleLeaf }]);
    const { leaf: processedMerkleLeaf } = computeProcessedDocumentLeaf({
      certificateId: certId,
      originalHashHex: originalHash,
      processedHashHex: processedHash,
    });
    const procTree = buildMerkleTree([{ id: certId, leaf: processedMerkleLeaf }]);

    const onChainBatchId = computeOnChainBatchId('job-v1', 1);
    const ts = 1760000100;
    const nodeHash = computePhdagNodeHash({
      onChainBatchId,
      merkleRoot: tree.root,
      parentHashes: [],
      certificateCount: 1,
      issuerWallet,
      timestamp: ts,
      algorithmVersion: 1,
    });

    mockState.phdagNodes = [
      {
        nodeHash,
        batchId: 'batch-v1',
        merkleRoot: tree.root,
        parentHashes: [],
        certificateCount: 1,
        timestamp: BigInt(ts),
        algorithmVersion: 1,
        blockchainTransactionHash: '0x' + '12'.repeat(32),
        isHead: true,
        batch: {
          onChainBatchId,
          merkleRoot: tree.root,
        },
      },
    ];

    mockState.certRecord = {
      id: certId,
      studentName: 'Example Student',
      certificateNumber: 'DEG-2027-001',
      course: 'B.E. Computer Science',
      issueDate: '2027-06-15',
      originalHash,
      processedHash,
      institutionId: instId,
      merkleLeaf,
      merkleProof: tree.proofsById[certId].proofHashes,
      processedMerkleLeaf,
      processedMerkleProof: procTree.proofsById[certId].proofHashes,
      revoked: false,
      blockchainTransactionHash: '0x' + '12'.repeat(32),
      finalAnchorTransactionHash: '0x' + '34'.repeat(32),
      institution: {
        id: instId,
        name: 'Example University',
        code: 'EX_UNIV',
        issuerWallet,
      },
      batch: {
        id: 'batch-v1',
        batchNumber: 1,
        onChainBatchId,
        merkleRoot: tree.root,
        processedMerkleRoot: procTree.root,
        phdagNodeHash: nodeHash,
        phdagNode: mockState.phdagNodes[0],
      },
    };
  });

  it('returns VALID for unmodified verified certificate', async () => {
    const { verifyUploadedPdfCertificate } = await import('../src/services/verification/verificationService.js');
    const res = await verifyUploadedPdfCertificate({ buffer: verifiedPdf, filename: 'Degree_Verified.pdf' });
    expect(res.verified).toBe(true);
    expect(res.status).toBe('VALID');
    expect(res.checks.documentIntegrity).toBe('Passed');
    expect(res.checks.merkleProof).toBe('Passed');
    expect(res.checks.phdagHistory).toBe('Passed');
    expect(res.checks.blockchainRegistration).toBe('Confirmed');
  });

  it('rejects modified PDF and copied QR pasted onto fake PDF with DOCUMENT_MODIFIED', async () => {
    const { verifyUploadedPdfCertificate } = await import('../src/services/verification/verificationService.js');

    const tampered = Buffer.concat([verifiedPdf, Buffer.from('\n% tampered byte')]);
    const modifiedRes = await verifyUploadedPdfCertificate({ buffer: tampered, filename: 'Tampered.pdf' });
    expect(modifiedRes.verified).toBe(false);
    expect(modifiedRes.status).toBe('DOCUMENT_MODIFIED');

    const copiedQrRes = await verifyUploadedPdfCertificate({ buffer: copiedQrFakePdf, filename: 'Forged.pdf' });
    expect(copiedQrRes.verified).toBe(false);
    expect(copiedQrRes.status).toBe('DOCUMENT_MODIFIED');
  });

  it('returns REVOKED when certificate is revoked', async () => {
    const { verifyUploadedPdfCertificate } = await import('../src/services/verification/verificationService.js');
    mockState.certRecord!.revoked = true;
    mockState.onChainStatus.isRevoked = true;
    const res = await verifyUploadedPdfCertificate({ buffer: verifiedPdf, filename: 'Degree_Verified.pdf' });
    expect(res.verified).toBe(false);
    expect(res.status).toBe('REVOKED');
  });

  it('returns NOT_REGISTERED when QR points to an unknown certificate ID', async () => {
    const { verifyUploadedPdfCertificate } = await import('../src/services/verification/verificationService.js');
    mockState.certRecord = null;
    const res = await verifyUploadedPdfCertificate({ buffer: verifiedPdf, filename: 'Unknown.pdf' });
    expect(res.verified).toBe(false);
    expect(res.status).toBe('NOT_REGISTERED');
  });

  it('returns QR_CODE_NOT_FOUND when PDF has no QR code', async () => {
    const { verifyUploadedPdfCertificate } = await import('../src/services/verification/verificationService.js');
    const res = await verifyUploadedPdfCertificate({ buffer: noQrPdf, filename: 'Plain.pdf' });
    expect(res.verified).toBe(false);
    expect(res.status).toBe('QR_CODE_NOT_FOUND');
  });

  it('returns BLOCKCHAIN_UNAVAILABLE instead of false fake label when RPC fails', async () => {
    const { verifyUploadedPdfCertificate } = await import('../src/services/verification/verificationService.js');
    mockState.rpcUnavailable = true;
    const res = await verifyUploadedPdfCertificate({ buffer: verifiedPdf, filename: 'Degree_Verified.pdf' });
    expect(res.verified).toBe(false);
    expect(res.status).toBe('BLOCKCHAIN_UNAVAILABLE');
    expect(res.headline).toBe('VERIFICATION INCOMPLETE');
  });
});
