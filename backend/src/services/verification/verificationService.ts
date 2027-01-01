import { VerificationResult } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { computeProcessedDocumentLeaf, computeSha256Hex } from '../hashing/hashService.js';
import { verifyMerkleProof } from '../merkle/merkleService.js';
import { validatePhdagGraph } from '../phdag/phdagService.js';
import { extractQrFromPdfBuffer, validatePdfBuffer } from '../pdf/pdfService.js';
import {
  BlockchainUnavailableError,
  fetchOnChainPhdagBatchNodes,
  verifyCertificateOnChain,
} from '../blockchain/blockchainService.js';

export interface VerificationResponse {
  status: VerificationResult | 'INVALID_FILE';
  verified: boolean;
  headline: string;
  message: string;
  certificate: {
    id: string;
    studentName: string | null;
    certificateNumber: string | null;
    course: string | null;
    issueDate: string | null;
    institutionName: string;
    institutionCode: string;
    issuerWallet: string;
  } | null;
  checks: {
    pdfValid: boolean;
    qrFound: boolean;
    recordFound: boolean;
    documentIntegrity: 'Passed' | 'Failed' | 'Skipped';
    merkleProof: 'Passed' | 'Failed' | 'Skipped';
    processedDocumentAnchor: 'Passed' | 'Failed' | 'Skipped';
    phdagHistory: 'Passed' | 'Failed' | 'Skipped';
    blockchainRegistration: 'Confirmed' | 'Unavailable' | 'Failed' | 'Skipped';
    authorizedIssuer: 'Verified' | 'Failed' | 'Unavailable' | 'Skipped';
    revocationStatus: 'Not Revoked' | 'Revoked' | 'Unavailable' | 'Skipped';
  };
  technicalReport: Record<string, unknown>;
  verificationDurationMs: number;
}

async function logVerification(params: {
  certificateId?: string | null;
  uploadedFilename?: string | null;
  uploadedHash?: string | null;
  result: VerificationResult;
  checks: Record<string, unknown>;
  durationMs: number;
  userId?: string | null;
}) {
  try {
    await prisma.verificationLog.create({
      data: {
        certificateId: params.certificateId ?? null,
        uploadedFilename: params.uploadedFilename ?? null,
        uploadedHash: params.uploadedHash ?? null,
        result: params.result,
        checks: params.checks as never,
        verificationDuration: params.durationMs,
        verifiedByUserId: params.userId ?? null,
      },
    });
  } catch (err) {
    console.warn('[VerificationLog] Failed to persist log:', (err as Error).message);
  }
}

export async function verifyUploadedPdfCertificate(params: {
  buffer: Buffer;
  filename: string;
  userId?: string | null;
}): Promise<VerificationResponse> {
  const startedAt = Date.now();
  const pdfCheck = await validatePdfBuffer(params.buffer, params.filename);

  if (!pdfCheck.valid) {
    const duration = Date.now() - startedAt;
    return {
      status: 'INVALID_FILE',
      verified: false,
      headline: 'VERIFICATION FAILED',
      message: `Invalid PDF document: ${pdfCheck.error}`,
      certificate: null,
      checks: {
        pdfValid: false,
        qrFound: false,
        recordFound: false,
        documentIntegrity: 'Skipped',
        merkleProof: 'Skipped',
        processedDocumentAnchor: 'Skipped',
        phdagHistory: 'Skipped',
        blockchainRegistration: 'Skipped',
        authorizedIssuer: 'Skipped',
        revocationStatus: 'Skipped',
      },
      technicalReport: { filename: params.filename, error: pdfCheck.error },
      verificationDurationMs: duration,
    };
  }

  const uploadedHash = computeSha256Hex(params.buffer);
  const qr = await extractQrFromPdfBuffer(params.buffer);

  if (!qr.found || !qr.certificateId) {
    const duration = Date.now() - startedAt;
    const checks = {
      pdfValid: true,
      qrFound: false,
      recordFound: false,
      documentIntegrity: 'Skipped' as const,
      merkleProof: 'Skipped' as const,
      processedDocumentAnchor: 'Skipped' as const,
      phdagHistory: 'Skipped' as const,
      blockchainRegistration: 'Skipped' as const,
      authorizedIssuer: 'Skipped' as const,
      revocationStatus: 'Skipped' as const,
    };
    await logVerification({
      uploadedFilename: params.filename,
      uploadedHash,
      result: 'QR_CODE_NOT_FOUND',
      checks,
      durationMs: duration,
      userId: params.userId,
    });
    return {
      status: 'QR_CODE_NOT_FOUND',
      verified: false,
      headline: 'VERIFICATION FAILED',
      message: 'QR CODE NOT FOUND: No valid certificate verification QR code was detected in this PDF.',
      certificate: null,
      checks,
      technicalReport: { uploadedHash, qrRawPayload: qr.rawPayload },
      verificationDurationMs: duration,
    };
  }

  const cert = await prisma.certificate.findUnique({
    where: { id: qr.certificateId },
    include: {
      institution: true,
      batch: {
        include: {
          phdagNode: true,
        },
      },
    },
  });

  if (!cert || !cert.batch || !cert.merkleLeaf || !cert.processedHash) {
    const duration = Date.now() - startedAt;
    const checks = {
      pdfValid: true,
      qrFound: true,
      recordFound: false,
      documentIntegrity: 'Failed' as const,
      merkleProof: 'Skipped' as const,
      processedDocumentAnchor: 'Skipped' as const,
      phdagHistory: 'Skipped' as const,
      blockchainRegistration: 'Skipped' as const,
      authorizedIssuer: 'Skipped' as const,
      revocationStatus: 'Skipped' as const,
    };
    await logVerification({
      uploadedFilename: params.filename,
      uploadedHash,
      result: 'NOT_REGISTERED',
      checks,
      durationMs: duration,
      userId: params.userId,
    });
    return {
      status: 'NOT_REGISTERED',
      verified: false,
      headline: 'VERIFICATION FAILED',
      message: 'No authenticated certificate record was found for this document.',
      certificate: null,
      checks,
      technicalReport: {
        extractedCertificateId: qr.certificateId,
        qrPayload: qr.rawPayload,
        uploadedHash,
      },
      verificationDurationMs: duration,
    };
  }

  // 1. Document Integrity Check: uploaded PDF SHA-256 MUST equal registered processedHash!
  //    Copied QR code pasted onto a fake PDF fails immediately right here.
  const documentIntegrityPassed =
    uploadedHash.toLowerCase() === cert.processedHash.toLowerCase();

  if (!documentIntegrityPassed) {
    const duration = Date.now() - startedAt;
    const checks = {
      pdfValid: true,
      qrFound: true,
      recordFound: true,
      documentIntegrity: 'Failed' as const,
      merkleProof: 'Skipped' as const,
      processedDocumentAnchor: 'Failed' as const,
      phdagHistory: 'Skipped' as const,
      blockchainRegistration: 'Skipped' as const,
      authorizedIssuer: 'Skipped' as const,
      revocationStatus: 'Skipped' as const,
    };
    await logVerification({
      certificateId: cert.id,
      uploadedFilename: params.filename,
      uploadedHash,
      result: 'DOCUMENT_MODIFIED',
      checks,
      durationMs: duration,
      userId: params.userId,
    });
    return {
      status: 'DOCUMENT_MODIFIED',
      verified: false,
      headline: 'VERIFICATION FAILED',
      message:
        'DOCUMENT MODIFIED: The uploaded certificate does not match the registered final certificate hash (possible tampering or copied QR code).',
      certificate: {
        id: cert.id,
        studentName: cert.studentName,
        certificateNumber: cert.certificateNumber,
        course: cert.course,
        issueDate: cert.issueDate,
        institutionName: cert.institution.name,
        institutionCode: cert.institution.code,
        issuerWallet: cert.institution.issuerWallet,
      },
      checks,
      technicalReport: {
        certificateId: cert.id,
        uploadedHash,
        expectedProcessedHash: cert.processedHash,
        qrRegionDetected: qr.regionFound,
        qrPageDetected: qr.pageFound,
      },
      verificationDurationMs: duration,
    };
  }

  // 2. Off-chain Merkle Proof verification (original leaf + processed document leaf)
  const proofHashes = Array.isArray(cert.merkleProof)
    ? (cert.merkleProof as string[])
    : [];
  const processedProofHashes = Array.isArray(cert.processedMerkleProof)
    ? (cert.processedMerkleProof as string[])
    : [];

  const merkleCheck = verifyMerkleProof(cert.merkleLeaf, proofHashes, cert.batch.merkleRoot);
  const recomputedProcessedLeaf = computeProcessedDocumentLeaf({
    certificateId: cert.id,
    originalHashHex: cert.originalHash,
    processedHashHex: uploadedHash,
  }).leaf;

  const processedMerkleCheck =
    cert.batch.processedMerkleRoot && cert.processedMerkleLeaf
      ? verifyMerkleProof(
          recomputedProcessedLeaf,
          processedProofHashes,
          cert.batch.processedMerkleRoot
        )
      : { valid: false, computedRoot: '' };

  if (!merkleCheck.valid) {
    const duration = Date.now() - startedAt;
    const checks = {
      pdfValid: true,
      qrFound: true,
      recordFound: true,
      documentIntegrity: 'Passed' as const,
      merkleProof: 'Failed' as const,
      processedDocumentAnchor: processedMerkleCheck.valid ? ('Passed' as const) : ('Failed' as const),
      phdagHistory: 'Skipped' as const,
      blockchainRegistration: 'Skipped' as const,
      authorizedIssuer: 'Skipped' as const,
      revocationStatus: 'Skipped' as const,
    };
    await logVerification({
      certificateId: cert.id,
      uploadedFilename: params.filename,
      uploadedHash,
      result: 'INVALID_PROOF',
      checks,
      durationMs: duration,
      userId: params.userId,
    });
    return {
      status: 'INVALID_PROOF',
      verified: false,
      headline: 'VERIFICATION FAILED',
      message: 'Merkle proof verification failed against batch Merkle root.',
      certificate: null,
      checks,
      technicalReport: {
        certificateId: cert.id,
        merkleRoot: cert.batch.merkleRoot,
        computedRoot: merkleCheck.computedRoot,
      },
      verificationDurationMs: duration,
    };
  }

  // 3. PHDAG History Validation (confirmed institution lineage)
  const phdagNodes = await prisma.pHDAGNode.findMany({
    where: {
      institutionId: cert.institutionId,
      blockchainTransactionHash: { not: null },
    },
    include: { batch: true },
    orderBy: { createdAt: 'asc' },
  });

  // 4. Blockchain Verification (must handle RPC downtime gracefully!)
  let onChainResult: Awaited<ReturnType<typeof verifyCertificateOnChain>>;
  let onChainNodeHashes: Set<string> | undefined;
  try {
    [onChainResult, onChainNodeHashes] = await Promise.all([
      verifyCertificateOnChain({
        onChainBatchId: cert.batch.onChainBatchId,
        merkleLeaf: cert.merkleLeaf,
        merkleProof: proofHashes,
        processedMerkleLeaf: recomputedProcessedLeaf,
        processedMerkleProof: processedProofHashes,
        expectedMerkleRoot: cert.batch.merkleRoot,
        expectedPhdagNodeHash: cert.batch.phdagNodeHash ?? '',
        expectedIssuerWallet: cert.institution.issuerWallet,
      }),
      fetchOnChainPhdagBatchNodes(
        phdagNodes.map((n) => ({
          nodeHash: n.nodeHash,
          onChainBatchId: n.batch.onChainBatchId,
          merkleRoot: n.merkleRoot,
          parentHashes: n.parentHashes,
          blockNumber: n.blockNumber ?? n.batch.blockNumber,
        }))
      ),
    ]);
  } catch (err) {
    const duration = Date.now() - startedAt;
    const isUnavailable = err instanceof BlockchainUnavailableError;
    const checks = {
      pdfValid: true,
      qrFound: true,
      recordFound: true,
      documentIntegrity: 'Passed' as const,
      merkleProof: 'Passed' as const,
      processedDocumentAnchor: processedMerkleCheck.valid ? ('Passed' as const) : ('Failed' as const),
      phdagHistory: 'Skipped' as const,
      blockchainRegistration: 'Unavailable' as const,
      authorizedIssuer: 'Unavailable' as const,
      revocationStatus: 'Unavailable' as const,
    };
    await logVerification({
      certificateId: cert.id,
      uploadedFilename: params.filename,
      uploadedHash,
      result: 'BLOCKCHAIN_UNAVAILABLE',
      checks,
      durationMs: duration,
      userId: params.userId,
    });
    return {
      status: 'BLOCKCHAIN_UNAVAILABLE',
      verified: false,
      headline: 'VERIFICATION INCOMPLETE',
      message: isUnavailable
        ? 'Blockchain verification is temporarily unavailable. Please try again later.'
        : `Blockchain verification error: ${(err as Error).message}`,
      certificate: {
        id: cert.id,
        studentName: cert.studentName,
        certificateNumber: cert.certificateNumber,
        course: cert.course,
        issueDate: cert.issueDate,
        institutionName: cert.institution.name,
        institutionCode: cert.institution.code,
        issuerWallet: cert.institution.issuerWallet,
      },
      checks,
      technicalReport: {
        certificateId: cert.id,
        uploadedHash,
        error: (err as Error).message,
      },
      verificationDurationMs: duration,
    };
  }

  const phdagReport = validatePhdagGraph(
    phdagNodes.map((n) => ({
      nodeHash: n.nodeHash,
      batchId: n.batchId,
      onChainBatchId: n.batch.onChainBatchId,
      merkleRoot: n.merkleRoot,
      batchMerkleRoot: n.batch.merkleRoot,
      parentHashes: n.parentHashes,
      certificateCount: n.certificateCount,
      issuerWallet: cert.institution.issuerWallet,
      timestamp: n.timestamp,
      algorithmVersion: n.algorithmVersion,
      blockchainTransactionHash: n.blockchainTransactionHash,
      isHead: n.isHead,
    })),
    onChainNodeHashes
  );

  const isRevoked = cert.revoked || onChainResult.isRevoked;
  const allCryptoValid =
    documentIntegrityPassed &&
    merkleCheck.valid &&
    processedMerkleCheck.valid &&
    phdagReport.valid &&
    onChainResult.batchAnchored &&
    onChainResult.merkleProofValid &&
    onChainResult.processedProofValid &&
    onChainResult.issuerAuthorized;

  let finalResult: VerificationResult = 'VALID';
  let headline = 'CERTIFICATE VERIFIED';
  let message = 'All cryptographic, PHDAG history, and Ethereum smart contract checks passed.';

  if (isRevoked) {
    finalResult = 'REVOKED';
    headline = 'VERIFICATION FAILED';
    message = 'REVOKED: This certificate has been revoked by the issuing institution.';
  } else if (!phdagReport.valid) {
    finalResult = 'PHDAG_INVALID';
    headline = 'VERIFICATION FAILED';
    message = `PHDAG history validation failed: ${phdagReport.summary}`;
  } else if (!onChainResult.batchAnchored || !onChainResult.merkleProofValid || !onChainResult.processedProofValid) {
    finalResult = 'NOT_REGISTERED';
    headline = 'VERIFICATION FAILED';
    message = 'On-chain Ethereum batch or final document commitment verification failed.';
  } else if (!onChainResult.issuerAuthorized) {
    finalResult = 'NOT_REGISTERED';
    headline = 'VERIFICATION FAILED';
    message = 'The issuing institution wallet is not currently authorized on the smart contract.';
  }

  const checks = {
    pdfValid: true,
    qrFound: true,
    recordFound: true,
    documentIntegrity: documentIntegrityPassed ? ('Passed' as const) : ('Failed' as const),
    merkleProof: merkleCheck.valid && onChainResult.merkleProofValid ? ('Passed' as const) : ('Failed' as const),
    processedDocumentAnchor:
      processedMerkleCheck.valid && onChainResult.processedProofValid
        ? ('Passed' as const)
        : ('Failed' as const),
    phdagHistory: phdagReport.valid ? ('Passed' as const) : ('Failed' as const),
    blockchainRegistration: onChainResult.batchAnchored ? ('Confirmed' as const) : ('Failed' as const),
    authorizedIssuer: onChainResult.issuerAuthorized ? ('Verified' as const) : ('Failed' as const),
    revocationStatus: isRevoked ? ('Revoked' as const) : ('Not Revoked' as const),
  };

  const duration = Date.now() - startedAt;
  await logVerification({
    certificateId: cert.id,
    uploadedFilename: params.filename,
    uploadedHash,
    result: finalResult,
    checks,
    durationMs: duration,
    userId: params.userId,
  });

  return {
    status: finalResult,
    verified: finalResult === 'VALID' && allCryptoValid,
    headline,
    message,
    certificate: {
      id: cert.id,
      studentName: cert.studentName,
      certificateNumber: cert.certificateNumber,
      course: cert.course,
      issueDate: cert.issueDate,
      institutionName: cert.institution.name,
      institutionCode: cert.institution.code,
      issuerWallet: cert.institution.issuerWallet,
    },
    checks,
    technicalReport: {
      certificateId: cert.id,
      batchId: cert.batch.id,
      batchNumber: cert.batch.batchNumber,
      onChainBatchId: cert.batch.onChainBatchId,
      originalHash: cert.originalHash,
      processedHash: cert.processedHash,
      uploadedHash,
      merkleLeaf: cert.merkleLeaf,
      merkleRoot: cert.batch.merkleRoot,
      merkleProof: proofHashes,
      processedMerkleLeaf: recomputedProcessedLeaf,
      processedMerkleRoot: cert.batch.processedMerkleRoot,
      processedMerkleProof: processedProofHashes,
      phdagNodeHash: cert.batch.phdagNodeHash,
      phdagTopology: phdagReport.topologyType,
      blockchainTransactionHash: cert.blockchainTransactionHash,
      finalAnchorTransactionHash: cert.finalAnchorTransactionHash,
      revocationTxHash: cert.revocationTxHash,
      chainId: cert.chainId ?? env.CHAIN_ID,
      contractAddress: cert.contractAddress ?? env.CONTRACT_ADDRESS,
      blockExplorerUrl: env.BLOCK_EXPLORER_URL,
      qrLocation: { page: qr.pageFound, region: qr.regionFound },
    },
    verificationDurationMs: duration,
  };
}

/**
 * Public QR Lookup endpoint (for scanning QR URL /verify/:certificateId directly).
 * Checks DB + live Ethereum revocation & batch state without exposing private PDFs or secrets.
 */
export async function getPublicCertificateVerificationRecord(certificateId: string) {
  const cert = await prisma.certificate.findUnique({
    where: { id: certificateId },
    include: {
      institution: true,
      batch: {
        include: { phdagNode: true },
      },
    },
  });

  if (!cert || !cert.batch) {
    return null;
  }

  let onChainStatus: Record<string, unknown> = { available: false };
  try {
    if (cert.merkleLeaf) {
      const proofHashes = Array.isArray(cert.merkleProof) ? (cert.merkleProof as string[]) : [];
      const processedProofHashes = Array.isArray(cert.processedMerkleProof)
        ? (cert.processedMerkleProof as string[])
        : [];
      const res = await verifyCertificateOnChain({
        onChainBatchId: cert.batch.onChainBatchId,
        merkleLeaf: cert.merkleLeaf,
        merkleProof: proofHashes,
        processedMerkleLeaf: cert.processedMerkleLeaf,
        processedMerkleProof: processedProofHashes,
        expectedMerkleRoot: cert.batch.merkleRoot,
        expectedPhdagNodeHash: cert.batch.phdagNodeHash ?? '',
        expectedIssuerWallet: cert.institution.issuerWallet,
      });
      onChainStatus = res;
    }
  } catch (err) {
    onChainStatus = { available: false, error: (err as Error).message };
  }

  return {
    certificateId: cert.id,
    certificateNumber: cert.certificateNumber,
    studentName: cert.studentName,
    course: cert.course,
    issueDate: cert.issueDate,
    institution: {
      name: cert.institution.name,
      code: cert.institution.code,
      issuerWallet: cert.institution.issuerWallet,
      authorizationStatus: cert.institution.authorizationStatus,
    },
    originalHash: cert.originalHash,
    processedHash: cert.processedHash,
    status: cert.status,
    revoked: cert.revoked,
    revokedAt: cert.revokedAt,
    revocationTxHash: cert.revocationTxHash,
    batch: {
      id: cert.batch.id,
      batchNumber: cert.batch.batchNumber,
      onChainBatchId: cert.batch.onChainBatchId,
      merkleRoot: cert.batch.merkleRoot,
      processedMerkleRoot: cert.batch.processedMerkleRoot,
      phdagNodeHash: cert.batch.phdagNodeHash,
      blockchainTransactionHash: cert.batch.blockchainTransactionHash,
      finalAnchorTransactionHash: cert.batch.finalAnchorTransactionHash,
      blockNumber: cert.batch.blockNumber,
    },
    merkleLeaf: cert.merkleLeaf,
    merkleProof: cert.merkleProof,
    processedMerkleLeaf: cert.processedMerkleLeaf,
    processedMerkleProof: cert.processedMerkleProof,
    chainId: cert.chainId ?? env.CHAIN_ID,
    contractAddress: cert.contractAddress ?? env.CONTRACT_ADDRESS,
    blockExplorerUrl: env.BLOCK_EXPLORER_URL,
    onChainStatus,
  };
}
