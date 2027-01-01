import { parse as parseCsv } from 'csv-parse/sync';
import { BatchRegistrationStatus, JobStatus, Prisma, ProcessingStage } from '@prisma/client';
import { env, getIntegrationStatus } from '../../config/env.js';
import { prisma } from '../../config/prisma.js';
import {
  computeCertificateMerkleLeaf,
  computeOnChainBatchId,
  computeProcessedDocumentLeaf,
  computeSha256Hex,
  generateCertificateId,
} from '../hashing/hashService.js';
import { selectAdaptiveBatches } from '../batching/adaptiveBatchingService.js';
import { buildMerkleTree } from '../merkle/merkleService.js';
import { canonicalizeParentHashes, computePhdagNodeHash } from '../phdag/phdagService.js';
import { generateCertificateQrPng } from '../qrcode/qrService.js';
import { embedQrCodeIntoPdf, validatePdfBuffer } from '../pdf/pdfService.js';
import { ensureBatchDriveFolder, uploadProcessedPdfToDrive } from '../googleDrive/googleDriveService.js';
import { pinCertificateToIpfs } from '../ipfs/pinataService.js';
import { waitAndVerifyTransaction } from '../blockchain/blockchainService.js';
import { jobEventBus } from './jobEventBus.js';

export interface UploadedCertificateMetadata {
  studentName?: string;
  certificateNumber?: string;
  course?: string;
  issueDate?: string;
}

interface StageTimingRecord {
  status: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  message?: string;
}

const activeWorkers = new Set<string>();

function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() || 'certificate.pdf';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function parseMetadataCsv(csvBuffer: Buffer): {
  byFilename: Map<string, UploadedCertificateMetadata>;
  errors: string[];
} {
  const byFilename = new Map<string, UploadedCertificateMetadata>();
  const errors: string[] = [];

  const rows = parseCsv(csvBuffer.toString('utf8'), {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  }) as Array<Record<string, string>>;

  rows.forEach((row, index) => {
    const rawFilename = row.filename || row.file_name || row.Filename;
    if (!rawFilename) {
      errors.push(`CSV row ${index + 2} is missing required 'filename' column value.`);
      return;
    }
    const key = sanitizeFilename(rawFilename).toLowerCase();
    if (byFilename.has(key)) {
      errors.push(`Duplicate filename entry in CSV: ${rawFilename}`);
      return;
    }
    byFilename.set(key, {
      studentName: (row.student_name || row.studentName || '').trim() || undefined,
      certificateNumber:
        (row.certificate_number || row.certificateNumber || '').trim() || undefined,
      course: (row.course || '').trim() || undefined,
      issueDate: (row.issue_date || row.issueDate || '').trim() || undefined,
    });
  });

  return { byFilename, errors };
}

async function updateStageTiming(
  jobId: string,
  stage: ProcessingStage,
  status: string,
  message?: string
) {
  const job = await prisma.processingJob.findUnique({
    where: { id: jobId },
    select: { stageTimings: true },
  });
  const timings = (job?.stageTimings as unknown as Record<string, StageTimingRecord>) ?? {};
  const now = new Date().toISOString();
  const existing = timings[stage] ?? {};

  const startedAt = existing.startedAt ?? now;
  const completedAt =
    status === 'COMPLETED' || status === 'FAILED' || status === 'SKIPPED' ? now : undefined;
  const durationMs =
    completedAt && startedAt
      ? Math.max(0, new Date(completedAt).getTime() - new Date(startedAt).getTime())
      : existing.durationMs;

  timings[stage] = {
    status,
    startedAt,
    ...(completedAt ? { completedAt } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(message ? { message } : {}),
  };

  await prisma.processingJob.update({
    where: { id: jobId },
    data: {
      currentStage: stage,
      stageTimings: timings as unknown as Prisma.InputJsonValue,
    },
  });
}

async function checkCancelled(jobId: string): Promise<boolean> {
  const job = await prisma.processingJob.findUnique({
    where: { id: jobId },
    select: { cancelledRequested: true },
  });
  return Boolean(job?.cancelledRequested);
}

/**
 * Creates a persistent ProcessingJob from uploaded folder files + optional metadata CSV/manual entries.
 * Processing does NOT start until user explicitly triggers Start Processing.
 */
export async function createProcessingJob(params: {
  userId: string;
  institutionId: string;
  folderName: string;
  files: Array<{ originalname: string; buffer: Buffer; mimetype: string; size: number }>;
  metadataMap: Map<string, UploadedCertificateMetadata>;
  csvErrors?: string[];
}) {
  if (params.files.length === 0) {
    throw new Error('No certificate files uploaded.');
  }
  if (params.files.length > env.MAX_FILES_PER_JOB) {
    throw new Error(`Maximum ${env.MAX_FILES_PER_JOB} files allowed per processing job.`);
  }

  const validEntries: Array<{
    certificateId: string;
    originalFilename: string;
    fileSizeBytes: number;
    originalHash: string;
    buffer: Buffer;
    meta: UploadedCertificateMetadata;
  }> = [];

  const rejectedEntries: Array<{
    originalFilename: string;
    fileSizeBytes: number;
    reason: string;
    category: 'INVALID_PDF' | 'DUPLICATE' | 'OVERSIZE';
  }> = [];

  const seenHashesInUpload = new Set<string>();

  for (const file of params.files) {
    const cleanName = sanitizeFilename(file.originalname);

    if (file.size > env.MAX_FILE_SIZE) {
      rejectedEntries.push({
        originalFilename: cleanName,
        fileSizeBytes: file.size,
        reason: `File exceeds limit (${env.MAX_FILE_SIZE} bytes)`,
        category: 'OVERSIZE',
      });
      continue;
    }

    const pdfCheck = await validatePdfBuffer(file.buffer, cleanName);
    if (!pdfCheck.valid) {
      rejectedEntries.push({
        originalFilename: cleanName,
        fileSizeBytes: file.size,
        reason: pdfCheck.error || 'Invalid or corrupted PDF',
        category: 'INVALID_PDF',
      });
      continue;
    }

    const originalHash = computeSha256Hex(file.buffer);
    if (seenHashesInUpload.has(originalHash)) {
      rejectedEntries.push({
        originalFilename: cleanName,
        fileSizeBytes: file.size,
        reason: `Duplicate PDF content detected within uploaded folder (SHA-256 ${originalHash.slice(0, 12)}...)`,
        category: 'DUPLICATE',
      });
      continue;
    }

    const existingCert = await prisma.certificate.findUnique({
      where: {
        institutionId_originalHash: {
          institutionId: params.institutionId,
          originalHash,
        },
      },
      select: { id: true, originalFilename: true },
    });

    if (existingCert) {
      rejectedEntries.push({
        originalFilename: cleanName,
        fileSizeBytes: file.size,
        reason: `Duplicate certificate already registered as ${existingCert.id} (${existingCert.originalFilename})`,
        category: 'DUPLICATE',
      });
      continue;
    }

    seenHashesInUpload.add(originalHash);
    const meta = params.metadataMap.get(cleanName.toLowerCase()) ?? {};
    const certificateId = generateCertificateId(params.institutionId, originalHash);

    validEntries.push({
      certificateId,
      originalFilename: cleanName,
      fileSizeBytes: file.size,
      originalHash,
      buffer: file.buffer,
      meta,
    });
  }

  const totalUploadBytes = params.files.reduce((acc, f) => acc + f.size, 0);
  const nowIso = new Date().toISOString();

  const job = await prisma.$transaction(async (tx) => {
    const createdJob = await tx.processingJob.create({
      data: {
        institutionId: params.institutionId,
        createdById: params.userId,
        uploadedFolderName: params.folderName || 'Uploaded_Certificates',
        totalFiles: params.files.length,
        validFiles: validEntries.length,
        invalidFiles: rejectedEntries.filter((r) => r.category !== 'DUPLICATE').length,
        duplicateFiles: rejectedEntries.filter((r) => r.category === 'DUPLICATE').length,
        status: 'CREATED',
        currentStage: 'FOLDER_RECEIVED',
        stageTimings: {
          FOLDER_RECEIVED: {
            status: 'COMPLETED',
            startedAt: nowIso,
            completedAt: nowIso,
            durationMs: 0,
            message: `Received ${params.files.length} file(s)`,
          },
          PDF_VALIDATION: {
            status: 'COMPLETED',
            startedAt: nowIso,
            completedAt: nowIso,
            durationMs: 0,
            message: `${validEntries.length} valid, ${rejectedEntries.length} rejected/duplicate`,
          },
        } as Prisma.InputJsonValue,
      },
    });

    if (rejectedEntries.length > 0) {
      await tx.jobRejectedFile.createMany({
        data: rejectedEntries.map((r) => ({
          jobId: createdJob.id,
          originalFilename: r.originalFilename,
          fileSizeBytes: r.fileSizeBytes,
          reason: r.reason,
          category: r.category,
        })),
      });
    }

    for (const entry of validEntries) {
      await tx.certificate.create({
        data: {
          id: entry.certificateId,
          certificateNumber: entry.meta.certificateNumber ?? null,
          studentName: entry.meta.studentName ?? null,
          course: entry.meta.course ?? null,
          issueDate: entry.meta.issueDate ?? null,
          originalFilename: entry.originalFilename,
          fileSizeBytes: entry.fileSizeBytes,
          originalHash: entry.originalHash,
          institutionId: params.institutionId,
          jobId: createdJob.id,
          status: 'VALIDATED',
        },
      });

      await tx.jobArtifact.create({
        data: {
          jobId: createdJob.id,
          certificateId: entry.certificateId,
          originalFilename: entry.originalFilename,
          originalBytes: new Uint8Array(entry.buffer),
          sizeBytes: entry.fileSizeBytes,
          cleanedUp: false,
        },
      });
    }

    return createdJob;
  });

  await jobEventBus.emitJobEvent({
    jobId: job.id,
    stage: 'FOLDER_RECEIVED',
    status: 'COMPLETED',
    message: `Processing job created for "${job.uploadedFolderName}" (${params.files.length} files, ${(totalUploadBytes / 1024).toFixed(1)} KB).`,
    details: { csvErrors: params.csvErrors ?? [] },
  });

  await jobEventBus.emitJobEvent({
    jobId: job.id,
    stage: 'PDF_VALIDATION',
    status: 'COMPLETED',
    message: `PDF validation completed: ${validEntries.length} valid PDF(s), ${rejectedEntries.length} invalid or duplicate file(s).`,
  });

  return job.id;
}

/**
 * Updates editable certificate metadata before processing starts.
 */
export async function updateJobCertificatesMetadata(
  jobId: string,
  updates: Array<{
    certificateId: string;
    studentName?: string | null;
    certificateNumber?: string | null;
    course?: string | null;
    issueDate?: string | null;
  }>
) {
  const job = await prisma.processingJob.findUnique({ where: { id: jobId } });
  if (!job) throw new Error('Processing job not found');
  if (job.status !== 'CREATED') {
    throw new Error('Metadata can only be edited before processing starts');
  }

  await prisma.$transaction(
    updates.map((u) =>
      prisma.certificate.update({
        where: { id: u.certificateId, jobId },
        data: {
          studentName: u.studentName?.trim() || null,
          certificateNumber: u.certificateNumber?.trim() || null,
          course: u.course?.trim() || null,
          issueDate: u.issueDate?.trim() || null,
        },
      })
    )
  );
}

/**
 * Launches or resumes the asynchronous backend pipeline for a ProcessingJob.
 * Safe against duplicate invocation and Render process restarts.
 */
export function triggerJobPipeline(jobId: string): void {
  if (activeWorkers.has(jobId)) return;
  activeWorkers.add(jobId);

  runJobPipeline(jobId)
    .catch(async (err) => {
      console.error(`[Pipeline] Job ${jobId} failed:`, err);
      const message = err instanceof Error ? err.message : 'Unexpected processing error';
      await prisma.processingJob
        .update({
          where: { id: jobId },
          data: { status: 'FAILED', errorMessage: message },
        })
        .catch(() => {});
      await jobEventBus
        .emitJobEvent({
          jobId,
          stage: 'FAILED',
          status: 'FAILED',
          message,
        })
        .catch(() => {});
    })
    .finally(() => {
      activeWorkers.delete(jobId);
    });
}

async function runJobPipeline(jobId: string): Promise<void> {
  const job = await prisma.processingJob.findUnique({
    where: { id: jobId },
    include: {
      institution: true,
      certificates: { orderBy: { originalHash: 'asc' } },
      batches: { orderBy: { batchNumber: 'asc' }, include: { phdagNode: true } },
      optimizationResult: true,
    },
  });

  if (!job) throw new Error(`Processing job ${jobId} not found`);
  if (job.status === 'COMPLETED' || job.status === 'CANCELLED') return;
  if (job.certificates.length === 0) {
    throw new Error('Cannot process job with zero valid PDF certificates.');
  }

  await prisma.processingJob.update({
    where: { id: jobId },
    data: {
      status: 'RUNNING',
      startedAt: job.startedAt ?? new Date(),
      errorMessage: null,
    },
  });

  // -------------------------------------------------------------------------
  // STEP 1: Sequential SHA-256 Hashing
  // -------------------------------------------------------------------------
  if (await checkCancelled(jobId)) return handleCancellation(jobId);

  const needsHashing = job.certificates.some((c) => c.status === 'VALIDATED');
  if (needsHashing) {
    await updateStageTiming(jobId, 'HASH_GENERATION', 'RUNNING', 'Calculating SHA-256 fingerprints');
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'HASH_GENERATION',
      status: 'RUNNING',
      message: `Generating SHA-256 hashes for ${job.certificates.length} certificate(s)...`,
    });

    for (const cert of job.certificates) {
      if (await checkCancelled(jobId)) return handleCancellation(jobId);
      if (cert.status !== 'VALIDATED') continue;

      const artifact = await prisma.jobArtifact.findUnique({
        where: { certificateId: cert.id },
        select: { originalBytes: true },
      });
      if (!artifact?.originalBytes) {
        throw new Error(`Missing persisted PDF bytes for ${cert.originalFilename}`);
      }

      const verifiedSha = computeSha256Hex(Buffer.from(artifact.originalBytes));
      await prisma.certificate.update({
        where: { id: cert.id },
        data: { originalHash: verifiedSha, status: 'HASHED' },
      });

      await jobEventBus.emitJobEvent({
        jobId,
        certificateId: cert.id,
        stage: 'HASH_GENERATION',
        status: 'COMPLETED',
        message: `SHA-256 generated for ${cert.originalFilename}: ${verifiedSha.slice(0, 16)}...`,
        details: { sha256: verifiedSha },
      });
    }

    await updateStageTiming(jobId, 'HASH_GENERATION', 'COMPLETED', 'All certificate hashes generated');
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'HASH_GENERATION',
      status: 'COMPLETED',
      message: `All ${job.certificates.length} certificate SHA-256 hashes generated.`,
    });
  }

  // -------------------------------------------------------------------------
  // STEP 2: Adaptive Batch Selection
  // -------------------------------------------------------------------------
  if (await checkCancelled(jobId)) return handleCancellation(jobId);

  let batches = await prisma.batch.findMany({
    where: { jobId },
    orderBy: { batchNumber: 'asc' },
  });

  if (batches.length === 0) {
    await updateStageTiming(jobId, 'ADAPTIVE_BATCHING', 'RUNNING', 'Evaluating adaptive batch partitions');
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'ADAPTIVE_BATCHING',
      status: 'RUNNING',
      message: 'Adaptive batch selection started...',
    });

    const certs = await prisma.certificate.findMany({
      where: { jobId },
      orderBy: { originalHash: 'asc' },
    });

    const adaptiveStart = Date.now();
    const optimization = selectAdaptiveBatches(certs.length, {
      minBatchSize: env.MIN_BATCH_SIZE,
      maxBatchSize: env.MAX_BATCH_SIZE,
      defaultBatchSize: env.DEFAULT_BATCH_SIZE,
      costWeight: env.BATCH_COST_WEIGHT,
      timeWeight: env.BATCH_TIME_WEIGHT,
      proofWeight: env.BATCH_PROOF_WEIGHT,
      networkLatencyMs: env.CHAIN_ID === 31337 ? 150 : 12_000,
    });

    await prisma.$transaction(async (tx) => {
      let cursor = 0;
      for (let idx = 0; idx < optimization.selectedBatchSizes.length; idx++) {
        const size = optimization.selectedBatchSizes[idx];
        const batchCerts = certs.slice(cursor, cursor + size);
        cursor += size;
        const batchNumber = idx + 1;
        const onChainBatchId = computeOnChainBatchId(jobId, batchNumber);

        const createdBatch = await tx.batch.create({
          data: {
            batchNumber,
            onChainBatchId,
            jobId,
            institutionId: job.institutionId,
            certificateCount: batchCerts.length,
            merkleRoot: '0x' + '0'.repeat(64),
            network: env.ETHEREUM_NETWORK,
            chainId: env.CHAIN_ID,
            contractAddress: env.CONTRACT_ADDRESS || null,
            registrationStatus: 'PENDING',
          },
        });

        for (let leafIdx = 0; leafIdx < batchCerts.length; leafIdx++) {
          await tx.certificate.update({
            where: { id: batchCerts[leafIdx].id },
            data: { batchId: createdBatch.id, leafIndex: leafIdx },
          });
        }
      }

      await tx.batchOptimizationResult.create({
        data: {
          jobId,
          algorithmVersion: optimization.algorithmVersion,
          inputParameters: optimization.inputParameters as unknown as Prisma.InputJsonValue,
          constraints: optimization.constraints as unknown as Prisma.InputJsonValue,
          candidateEvaluations: optimization.candidateEvaluations as unknown as Prisma.InputJsonValue,
          selectedBatchSizes: optimization.selectedBatchSizes,
          fixedBatchSizes: optimization.fixedBatchSizes,
          estimatedCost: optimization.estimatedCost as unknown as Prisma.InputJsonValue,
          merkleConstructionMs: 0,
          processingTime: Date.now() - adaptiveStart,
          decisionReason: optimization.decisionReason,
        },
      });
    });

    batches = await prisma.batch.findMany({
      where: { jobId },
      orderBy: { batchNumber: 'asc' },
    });

    await updateStageTiming(
      jobId,
      'ADAPTIVE_BATCHING',
      'COMPLETED',
      `${batches.length} batch(es) selected: [${optimization.selectedBatchSizes.join(', ')}]`
    );
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'ADAPTIVE_BATCHING',
      status: 'COMPLETED',
      message: `${batches.length} adaptive batch(es) selected: [${optimization.selectedBatchSizes.join(', ')}].`,
      details: {
        selectedBatchSizes: optimization.selectedBatchSizes,
        estimatedTotalGas: optimization.estimatedCost.adaptiveTotalGas,
        decisionReason: optimization.decisionReason,
      },
    });
  }

  // -------------------------------------------------------------------------
  // STEP 3: Merkle Trees & Individual Proofs
  // -------------------------------------------------------------------------
  if (await checkCancelled(jobId)) return handleCancellation(jobId);

  const zeroRoot = '0x' + '0'.repeat(64);
  if (batches.some((b) => b.merkleRoot === zeroRoot)) {
    await updateStageTiming(jobId, 'MERKLE_GENERATION', 'RUNNING', 'Building Merkle trees');
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'MERKLE_GENERATION',
      status: 'RUNNING',
      message: `Building Merkle Trees for ${batches.length} batch(es)...`,
    });

    let totalMerkleMs = 0;

    for (const batch of batches) {
      if (batch.merkleRoot !== zeroRoot) continue;
      const batchCerts = await prisma.certificate.findMany({
        where: { batchId: batch.id },
        orderBy: { leafIndex: 'asc' },
      });

      const leaves = batchCerts.map((cert) => {
        const { leaf } = computeCertificateMerkleLeaf({
          certificateId: cert.id,
          originalHashHex: cert.originalHash,
          institutionId: cert.institutionId,
          certificateNumber: cert.certificateNumber,
        });
        return { id: cert.id, label: cert.originalFilename, leaf };
      });

      const tree = buildMerkleTree(leaves);
      totalMerkleMs += tree.constructionTimeMs;

      await prisma.$transaction(async (tx) => {
        await tx.batch.update({
          where: { id: batch.id },
          data: {
            merkleRoot: tree.root,
            merkleTreeData: {
              root: tree.root,
              depth: tree.depth,
              leafCount: tree.leafCount,
              constructionTimeMs: tree.constructionTimeMs,
              nodes: tree.nodes,
            } as unknown as Prisma.InputJsonValue,
          },
        });

        for (const cert of batchCerts) {
          const proofObj = tree.proofsById[cert.id];
          await tx.certificate.update({
            where: { id: cert.id },
            data: {
              merkleLeaf: proofObj.leaf,
              merkleProof: proofObj.proofHashes as Prisma.InputJsonValue,
              status: 'BATCHED',
            },
          });
        }
      });

      await jobEventBus.emitJobEvent({
        jobId,
        batchId: batch.id,
        stage: 'MERKLE_GENERATION',
        status: 'COMPLETED',
        message: `Batch ${batch.batchNumber} Merkle Root generated: ${tree.root.slice(0, 18)}... (${tree.constructionTimeMs.toFixed(2)} ms)`,
        details: { merkleRoot: tree.root, depth: tree.depth, leafCount: tree.leafCount },
      });
    }

    await prisma.batchOptimizationResult.updateMany({
      where: { jobId },
      data: { merkleConstructionMs: Number(totalMerkleMs.toFixed(4)) },
    });

    await updateStageTiming(jobId, 'MERKLE_GENERATION', 'COMPLETED', 'Merkle roots generated');
    await updateStageTiming(jobId, 'PROOF_GENERATION', 'COMPLETED', 'Individual Merkle proofs persisted');
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'PROOF_GENERATION',
      status: 'COMPLETED',
      message: `Generated and persisted individual Merkle proofs for all ${job.certificates.length} certificate(s).`,
    });
  }

  // -------------------------------------------------------------------------
  // STEP 4: PHDAG Node Creation
  // -------------------------------------------------------------------------
  if (await checkCancelled(jobId)) return handleCancellation(jobId);

  batches = await prisma.batch.findMany({
    where: { jobId },
    orderBy: { batchNumber: 'asc' },
    include: { phdagNode: true },
  });

  if (batches.some((b) => !b.phdagNodeHash)) {
    await updateStageTiming(jobId, 'PHDAG_GENERATION', 'RUNNING', 'Constructing PHDAG nodes');
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'PHDAG_GENERATION',
      status: 'RUNNING',
      message: 'Constructing cryptographically linked PHDAG nodes...',
    });

    // Determine initial global active heads from already-confirmed PHDAG nodes
    const existingHeads = await prisma.pHDAGNode.findMany({
      where: { isHead: true },
      select: { nodeHash: true },
    });
    let currentParentHashes = canonicalizeParentHashes(existingHeads.map((h) => h.nodeHash));

    for (const batch of batches) {
      if (batch.phdagNodeHash) {
        currentParentHashes = [batch.phdagNodeHash];
        continue;
      }

      const timestampSec = BigInt(Math.floor(Date.now() / 1000));
      const nodeHash = computePhdagNodeHash({
        onChainBatchId: batch.onChainBatchId,
        merkleRoot: batch.merkleRoot,
        parentHashes: currentParentHashes,
        certificateCount: batch.certificateCount,
        issuerWallet: job.institution.issuerWallet,
        timestamp: timestampSec,
        algorithmVersion: env.PHDAG_VERSION,
      });

      await prisma.$transaction(async (tx) => {
        await tx.pHDAGNode.create({
          data: {
            nodeHash,
            batchId: batch.id,
            institutionId: job.institutionId,
            parentHashes: currentParentHashes,
            merkleRoot: batch.merkleRoot,
            certificateCount: batch.certificateCount,
            algorithmVersion: env.PHDAG_VERSION,
            timestamp: timestampSec,
            validationStatus: 'PENDING',
            isHead: false,
          },
        });

        await tx.batch.update({
          where: { id: batch.id },
          data: { phdagNodeHash: nodeHash },
        });
      });

      await jobEventBus.emitJobEvent({
        jobId,
        batchId: batch.id,
        stage: 'PHDAG_GENERATION',
        status: 'COMPLETED',
        message: `PHDAG node created for Batch ${batch.batchNumber}: ${nodeHash.slice(0, 18)}... (parents: ${currentParentHashes.length === 0 ? 'GENESIS' : currentParentHashes.length})`,
        details: { nodeHash, parentHashes: currentParentHashes },
      });

      currentParentHashes = [nodeHash];
    }

    await updateStageTiming(jobId, 'PHDAG_GENERATION', 'COMPLETED', 'PHDAG nodes prepared');
  }

  // -------------------------------------------------------------------------
  // STEP 5: Ethereum Batch Registration (MetaMask Approval Gate)
  // -------------------------------------------------------------------------
  batches = await prisma.batch.findMany({
    where: { jobId },
    orderBy: { batchNumber: 'asc' },
  });

  const unregisteredBatches = batches.filter(
    (b) =>
      b.registrationStatus === 'PENDING' ||
      b.registrationStatus === 'WAITING_WALLET' ||
      b.registrationStatus === 'FAILED'
  );

  if (unregisteredBatches.length > 0) {
    await prisma.batch.updateMany({
      where: { id: { in: unregisteredBatches.map((b) => b.id) } },
      data: { registrationStatus: 'WAITING_WALLET' },
    });
    await updateStageTiming(
      jobId,
      'ETHEREUM_REGISTRATION',
      'WAITING_WALLET_APPROVAL',
      `Awaiting MetaMask approval for ${unregisteredBatches.length} batch(es)`
    );
    await prisma.processingJob.update({
      where: { id: jobId },
      data: { status: 'WAITING_WALLET_APPROVAL' },
    });
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'ETHEREUM_REGISTRATION',
      status: 'WAITING_WALLET_APPROVAL',
      message: `Waiting for issuer MetaMask approval to anchor ${unregisteredBatches.length} batch(es) on Ethereum.`,
      details: { pendingBatchNumbers: unregisteredBatches.map((b) => b.batchNumber) },
    });
    return; // Pauses safely until confirmBlockchainTransaction resumes pipeline
  }

  const submittedBatches = batches.filter((b) => b.registrationStatus === 'SUBMITTED');
  if (submittedBatches.length > 0) {
    await prisma.processingJob.update({
      where: { id: jobId },
      data: { status: 'WAITING_BLOCKCHAIN_CONFIRMATION', currentStage: 'BLOCKCHAIN_CONFIRMATION' },
    });
    return;
  }

  // -------------------------------------------------------------------------
  // STEP 6: QR Code Generation, PDF Embedding, & Hash 2 Computation
  // -------------------------------------------------------------------------
  if (await checkCancelled(jobId)) return handleCancellation(jobId);

  const certsToQr = await prisma.certificate.findMany({
    where: { jobId },
    orderBy: { leafIndex: 'asc' },
  });

  if (certsToQr.some((c) => !c.processedHash)) {
    await updateStageTiming(jobId, 'QR_GENERATION', 'RUNNING', 'Generating certificate QR codes');
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'QR_GENERATION',
      status: 'RUNNING',
      message: `Generating unique verification QR codes for ${certsToQr.length} certificate(s)...`,
    });

    await updateStageTiming(jobId, 'QR_EMBEDDING', 'RUNNING', 'Embedding QR codes into PDFs');

    for (const cert of certsToQr) {
      if (await checkCancelled(jobId)) return handleCancellation(jobId);
      if (cert.processedHash) continue;

      const artifact = await prisma.jobArtifact.findUnique({
        where: { certificateId: cert.id },
        select: { originalBytes: true },
      });
      if (!artifact?.originalBytes) {
        throw new Error(`Missing original PDF bytes for ${cert.originalFilename}`);
      }

      const { payload, pngBuffer } = await generateCertificateQrPng(cert.id);
      const embedded = await embedQrCodeIntoPdf({
        originalBuffer: Buffer.from(artifact.originalBytes),
        originalFilename: cert.originalFilename,
        qrPngBuffer: pngBuffer,
      });

      const processedHash = computeSha256Hex(embedded.processedBuffer);
      const { leaf: processedLeaf } = computeProcessedDocumentLeaf({
        certificateId: cert.id,
        originalHashHex: cert.originalHash,
        processedHashHex: processedHash,
      });

      await prisma.$transaction(async (tx) => {
        await tx.jobArtifact.update({
          where: { certificateId: cert.id },
          data: { processedBytes: new Uint8Array(embedded.processedBuffer) },
        });
        await tx.certificate.update({
          where: { id: cert.id },
          data: {
            processedFilename: embedded.processedFilename,
            processedHash,
            processedMerkleLeaf: processedLeaf,
            qrPayload: payload,
            qrOverlapWarning: embedded.overlapWarning,
            qrOverlapDetails: embedded.overlapDetails,
            status: 'QR_EMBEDDED',
          },
        });
      });

      await jobEventBus.emitJobEvent({
        jobId,
        certificateId: cert.id,
        batchId: cert.batchId,
        stage: 'QR_EMBEDDING',
        status: 'COMPLETED',
        message: `QR embedded into ${embedded.processedFilename} (processed SHA-256: ${processedHash.slice(0, 14)}...)${embedded.overlapWarning ? ' [Overlap Shield Applied]' : ''}`,
        details: {
          processedFilename: embedded.processedFilename,
          processedHash,
          overlapWarning: embedded.overlapWarning,
        },
      });
    }

    // Build Final Processed-Document Merkle Tree per batch
    const freshBatches = await prisma.batch.findMany({
      where: { jobId },
      orderBy: { batchNumber: 'asc' },
    });

    for (const batch of freshBatches) {
      if (batch.processedMerkleRoot) continue;
      const bCerts = await prisma.certificate.findMany({
        where: { batchId: batch.id },
        orderBy: { leafIndex: 'asc' },
      });

      const pTree = buildMerkleTree(
        bCerts.map((c) => ({
          id: c.id,
          label: c.processedFilename ?? c.originalFilename,
          leaf: c.processedMerkleLeaf!,
        }))
      );

      await prisma.$transaction(async (tx) => {
        await tx.batch.update({
          where: { id: batch.id },
          data: {
            processedMerkleRoot: pTree.root,
            registrationStatus:
              batch.registrationStatus === 'CONFIRMED' ? 'FINAL_PENDING' : batch.registrationStatus,
          },
        });
        for (const c of bCerts) {
          await tx.certificate.update({
            where: { id: c.id },
            data: {
              processedMerkleProof: pTree.proofsById[c.id].proofHashes as Prisma.InputJsonValue,
            },
          });
        }
      });
    }

    await updateStageTiming(jobId, 'QR_GENERATION', 'COMPLETED', 'All QR codes generated');
    await updateStageTiming(jobId, 'QR_EMBEDDING', 'COMPLETED', 'All processed PDFs generated');
  }

  // -------------------------------------------------------------------------
  // STEP 7: Final Document Hash Anchoring on Ethereum (Two-Hash Integrity Binding)
  // -------------------------------------------------------------------------
  batches = await prisma.batch.findMany({
    where: { jobId },
    orderBy: { batchNumber: 'asc' },
  });

  const pendingFinalAnchor = batches.filter(
    (b) => b.registrationStatus !== 'FINAL_CONFIRMED'
  );
  if (pendingFinalAnchor.length > 0) {
    await updateStageTiming(
      jobId,
      'FINAL_ANCHORING',
      'WAITING_WALLET_APPROVAL',
      `Awaiting MetaMask approval to commit processed PDF Merkle roots for ${pendingFinalAnchor.length} batch(es)`
    );
    await prisma.processingJob.update({
      where: { id: jobId },
      data: { status: 'WAITING_WALLET_APPROVAL' },
    });
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'FINAL_ANCHORING',
      status: 'WAITING_WALLET_APPROVAL',
      message: `Waiting for issuer wallet approval to anchor final QR-embedded PDF commitments on Ethereum (${pendingFinalAnchor.length} batch(es)).`,
      details: { pendingBatchNumbers: pendingFinalAnchor.map((b) => b.batchNumber) },
    });
    return; // Pauses until commitBatchFinalHashes confirmed
  }

  // -------------------------------------------------------------------------
  // STEP 8: Sequential Google Drive Upload + Optional IPFS + Cleanup
  // -------------------------------------------------------------------------
  if (await checkCancelled(jobId)) return handleCancellation(jobId);

  const driveStatus = getIntegrationStatus();
  const certsToUpload = await prisma.certificate.findMany({
    where: { jobId },
    include: { batch: true },
    orderBy: { leafIndex: 'asc' },
  });

  const remainingDrive = certsToUpload.filter((c) => c.driveUploadStatus !== 'UPLOADED');
  if (remainingDrive.length > 0) {
    if (!driveStatus.googleDriveConfigured) {
      const msg =
        'Google Drive credentials are not configured in backend/.env. Confirmed blockchain registrations are preserved; configure Google Drive credentials and retry upload.';
      await updateStageTiming(jobId, 'GOOGLE_DRIVE_UPLOAD', 'FAILED', msg);
      await prisma.processingJob.update({
        where: { id: jobId },
        data: { status: 'FAILED', errorMessage: msg },
      });
      await jobEventBus.emitJobEvent({
        jobId,
        stage: 'GOOGLE_DRIVE_UPLOAD',
        status: 'FAILED',
        message: msg,
      });
      return;
    }

    await updateStageTiming(jobId, 'GOOGLE_DRIVE_UPLOAD', 'RUNNING', 'Uploading verified PDFs to Google Drive');
    await jobEventBus.emitJobEvent({
      jobId,
      stage: 'GOOGLE_DRIVE_UPLOAD',
      status: 'RUNNING',
      message: `Uploading ${remainingDrive.length} verified certificate(s) to private Google Drive...`,
    });

    const folderCache = new Map<number, string>();
    let processedCount = certsToUpload.length - remainingDrive.length;
    let failedCount = 0;

    for (const cert of remainingDrive) {
      if (await checkCancelled(jobId)) return handleCancellation(jobId);

      const artifact = await prisma.jobArtifact.findUnique({
        where: { certificateId: cert.id },
        select: { processedBytes: true },
      });
      if (!artifact?.processedBytes) {
        throw new Error(`Missing processed PDF bytes for ${cert.processedFilename ?? cert.originalFilename}`);
      }

      const batchNum = cert.batch?.batchNumber ?? 1;
      let driveFolderId = folderCache.get(batchNum);
      if (!driveFolderId) {
        driveFolderId = await ensureBatchDriveFolder(batchNum);
        folderCache.set(batchNum, driveFolderId);
      }

      try {
        const uploaded = await uploadProcessedPdfToDrive({
          folderId: driveFolderId,
          filename: cert.processedFilename ?? `${cert.id}_Verified.pdf`,
          pdfBuffer: Buffer.from(artifact.processedBytes),
          certificateId: cert.id,
        });

        let ipfsCid: string | null = cert.ipfsCid;
        if (env.IPFS_ENABLED && !ipfsCid) {
          ipfsCid = await pinCertificateToIpfs({
            filename: cert.processedFilename ?? `${cert.id}_Verified.pdf`,
            buffer: Buffer.from(artifact.processedBytes),
            certificateId: cert.id,
          });
        }

        await prisma.certificate.update({
          where: { id: cert.id },
          data: {
            driveFileId: uploaded.fileId,
            driveFolderId: uploaded.folderId,
            driveUploadStatus: 'UPLOADED',
            driveError: null,
            ipfsCid,
            status: 'COMPLETED',
          },
        });

        processedCount += 1;
        await prisma.processingJob.update({
          where: { id: jobId },
          data: { processedFiles: processedCount },
        });

        await jobEventBus.emitJobEvent({
          jobId,
          certificateId: cert.id,
          batchId: cert.batchId,
          stage: 'GOOGLE_DRIVE_UPLOAD',
          status: 'COMPLETED',
          message: `Uploaded ${cert.processedFilename} to Google Drive (Batch_${String(batchNum).padStart(3, '0')}, fileId=${uploaded.fileId}).`,
          details: { driveFileId: uploaded.fileId, driveFolderId: uploaded.folderId, ipfsCid },
        });
      } catch (err) {
        failedCount += 1;
        const errMsg = (err as Error).message;
        await prisma.certificate.update({
          where: { id: cert.id },
          data: {
            driveUploadStatus: 'FAILED',
            driveError: errMsg,
          },
        });
        await prisma.processingJob.update({
          where: { id: jobId },
          data: { failedFiles: failedCount, errorMessage: errMsg, status: 'FAILED' },
        });
        await updateStageTiming(jobId, 'GOOGLE_DRIVE_UPLOAD', 'FAILED', errMsg);
        await jobEventBus.emitJobEvent({
          jobId,
          certificateId: cert.id,
          stage: 'GOOGLE_DRIVE_UPLOAD',
          status: 'FAILED',
          message: `Google Drive upload failed for ${cert.processedFilename}: ${errMsg}`,
        });
        return;
      }
    }

    await updateStageTiming(jobId, 'GOOGLE_DRIVE_UPLOAD', 'COMPLETED', 'All verified PDFs uploaded');
  }

  // -------------------------------------------------------------------------
  // STEP 9: Final DB Persistence & Transient Artifact Cleanup
  // -------------------------------------------------------------------------
  await updateStageTiming(jobId, 'DATABASE_PERSISTENCE', 'RUNNING', 'Cleaning temporary payloads and finalizing');

  await prisma.$transaction(async (tx) => {
    await tx.jobArtifact.updateMany({
      where: { jobId },
      data: { originalBytes: null, processedBytes: null, cleanedUp: true },
    });
    await tx.processingJob.update({
      where: { id: jobId },
      data: {
        processedFiles: certsToUpload.length,
        failedFiles: 0,
        status: 'COMPLETED',
        completedAt: new Date(),
      },
    });
  });

  await updateStageTiming(jobId, 'DATABASE_PERSISTENCE', 'COMPLETED', 'Metadata & proofs saved in PostgreSQL');
  await updateStageTiming(jobId, 'COMPLETED', 'COMPLETED', 'All certificates processed');
  await jobEventBus.emitJobEvent({
    jobId,
    stage: 'COMPLETED',
    status: 'COMPLETED',
    message: `Processing completed successfully for ${certsToUpload.length} certificate(s).`,
  });
}

async function handleCancellation(jobId: string) {
  await updateStageTiming(jobId, 'CANCELLED', 'COMPLETED', 'Processing cancelled by user');
  await prisma.processingJob.update({
    where: { id: jobId },
    data: { status: 'CANCELLED', completedAt: new Date() },
  });
  await jobEventBus.emitJobEvent({
    jobId,
    stage: 'CANCELLED',
    status: 'CANCELLED',
    message: 'Processing job cancelled cleanly.',
  });
}

/**
 * Prepares MetaMask transaction parameters for pending batch registration or final anchoring.
 */
export async function prepareBlockchainTransactionsForJob(jobId: string) {
  const job = await prisma.processingJob.findUnique({
    where: { id: jobId },
    include: {
      institution: true,
      batches: { orderBy: { batchNumber: 'asc' }, include: { phdagNode: true } },
    },
  });

  if (!job) throw new Error('Processing job not found');

  const pendingRegistrations = job.batches
    .filter((b) => b.registrationStatus === 'WAITING_WALLET' || b.registrationStatus === 'PENDING')
    .map((b) => ({
      phase: 'BATCH_REGISTRATION' as const,
      batchId: b.id,
      batchNumber: b.batchNumber,
      onChainBatchId: b.onChainBatchId,
      merkleRoot: b.merkleRoot,
      parentHashes: b.phdagNode?.parentHashes ?? [],
      phdagNodeHash: b.phdagNodeHash!,
      certificateCount: b.certificateCount,
      phdagTimestamp: b.phdagNode?.timestamp.toString() ?? '0',
      algorithmVersion: b.phdagNode?.algorithmVersion ?? env.PHDAG_VERSION,
      expectedIssuerWallet: job.institution.issuerWallet,
    }));

  const pendingFinalAnchors = job.batches
    .filter((b) => b.registrationStatus === 'FINAL_PENDING' && b.processedMerkleRoot)
    .map((b) => ({
      phase: 'FINAL_DOCUMENT_ANCHOR' as const,
      batchId: b.id,
      batchNumber: b.batchNumber,
      onChainBatchId: b.onChainBatchId,
      processedMerkleRoot: b.processedMerkleRoot!,
      expectedIssuerWallet: job.institution.issuerWallet,
    }));

  return {
    jobId: job.id,
    contractAddress: env.CONTRACT_ADDRESS,
    chainId: env.CHAIN_ID,
    network: env.ETHEREUM_NETWORK,
    pendingRegistrations,
    pendingFinalAnchors,
  };
}

/**
 * Verifies a MetaMask-submitted txHash directly against Ethereum RPC receipts and event logs,
 * then updates Batch, PHDAGNode, Certificate, and resumes the pipeline automatically.
 */
export async function confirmBlockchainTransactionForBatch(params: {
  jobId: string;
  batchId: string;
  txHash: string;
  phase: 'BATCH_REGISTRATION' | 'FINAL_DOCUMENT_ANCHOR';
  userId?: string;
}) {
  const batch = await prisma.batch.findUnique({
    where: { id: params.batchId },
    include: { institution: true, phdagNode: true },
  });
  if (!batch || batch.jobId !== params.jobId) {
    throw new Error('Batch not found for specified processing job');
  }

  // Idempotency guard: never re-register an already confirmed batch
  if (params.phase === 'BATCH_REGISTRATION' && batch.blockchainTransactionHash) {
    return { alreadyConfirmed: true, txHash: batch.blockchainTransactionHash };
  }
  if (params.phase === 'FINAL_DOCUMENT_ANCHOR' && batch.finalAnchorTransactionHash) {
    return { alreadyConfirmed: true, txHash: batch.finalAnchorTransactionHash };
  }

  if (params.phase === 'BATCH_REGISTRATION') {
    await prisma.batch.update({
      where: { id: batch.id },
      data: { registrationStatus: 'SUBMITTED' },
    });
    await updateStageTiming(
      params.jobId,
      'BLOCKCHAIN_CONFIRMATION',
      'WAITING_BLOCKCHAIN_CONFIRMATION',
      `Waiting confirmation for Batch ${batch.batchNumber} tx ${params.txHash}`
    );
    await prisma.processingJob.update({
      where: { id: params.jobId },
      data: { status: 'WAITING_BLOCKCHAIN_CONFIRMATION' },
    });
    await jobEventBus.emitJobEvent({
      jobId: params.jobId,
      batchId: batch.id,
      stage: 'ETHEREUM_REGISTRATION',
      status: 'COMPLETED',
      message: `Batch ${batch.batchNumber} transaction submitted: ${params.txHash}`,
      details: { txHash: params.txHash },
    });

    const verified = await waitAndVerifyTransaction(
      params.txHash,
      'BatchRegistered',
      (args) => {
        if (String(args.batchId).toLowerCase() !== batch.onChainBatchId.toLowerCase()) {
          throw new Error('On-chain BatchRegistered event batchId mismatch');
        }
        if (String(args.merkleRoot).toLowerCase() !== batch.merkleRoot.toLowerCase()) {
          throw new Error('On-chain BatchRegistered event merkleRoot mismatch');
        }
        if (String(args.phdagNodeHash).toLowerCase() !== (batch.phdagNodeHash ?? '').toLowerCase()) {
          throw new Error('On-chain BatchRegistered event phdagNodeHash mismatch');
        }
        if (String(args.issuer).toLowerCase() !== batch.institution.issuerWallet.toLowerCase()) {
          throw new Error('On-chain BatchRegistered issuer wallet mismatch');
        }
      }
    );

    await prisma.$transaction(async (tx) => {
      await tx.batch.update({
        where: { id: batch.id },
        data: {
          blockchainTransactionHash: verified.txHash,
          blockNumber: verified.blockNumber,
          gasUsed: verified.gasUsed,
          contractAddress: verified.toAddress,
          registrationStatus: 'CONFIRMED',
        },
      });

      if (batch.phdagNode) {
        if (batch.phdagNode.parentHashes.length > 0) {
          await tx.pHDAGNode.updateMany({
            where: { nodeHash: { in: batch.phdagNode.parentHashes } },
            data: { isHead: false },
          });
        }
        await tx.pHDAGNode.update({
          where: { id: batch.phdagNode.id },
          data: {
            blockchainTransactionHash: verified.txHash,
            blockNumber: verified.blockNumber,
            validationStatus: 'VALID',
            isHead: true,
          },
        });
      }

      await tx.certificate.updateMany({
        where: { batchId: batch.id },
        data: {
          blockchainTransactionHash: verified.txHash,
          chainId: env.CHAIN_ID,
          network: env.ETHEREUM_NETWORK,
          contractAddress: verified.toAddress,
          status: 'ANCHORED',
        },
      });

      await tx.blockchainTransaction.create({
        data: {
          txHash: verified.txHash,
          txType: 'BATCH_REGISTRATION',
          createdById: params.userId ?? null,
          jobId: params.jobId,
          batchId: batch.id,
          fromAddress: verified.fromAddress,
          toAddress: verified.toAddress,
          network: env.ETHEREUM_NETWORK,
          chainId: env.CHAIN_ID,
          blockNumber: verified.blockNumber,
          gasUsed: verified.gasUsed,
          effectiveGasPrice: verified.effectiveGasPrice,
          status: 'CONFIRMED',
          parsedEvents: verified.parsedEvents as unknown as Prisma.InputJsonValue,
          confirmedAt: new Date(),
        },
      });
    });

    await recalculateOptimizationActualGas(params.jobId);

    await jobEventBus.emitJobEvent({
      jobId: params.jobId,
      batchId: batch.id,
      stage: 'BLOCKCHAIN_CONFIRMATION',
      status: 'COMPLETED',
      message: `Batch ${batch.batchNumber} confirmed at block #${verified.blockNumber} (gasUsed=${verified.gasUsed}).`,
      details: { txHash: verified.txHash, blockNumber: verified.blockNumber, gasUsed: verified.gasUsed },
    });

    const remaining = await prisma.batch.count({
      where: {
        jobId: params.jobId,
        registrationStatus: { in: ['PENDING', 'WAITING_WALLET', 'SUBMITTED', 'FAILED'] },
      },
    });
    if (remaining === 0) {
      await updateStageTiming(jobIdOr(params.jobId), 'ETHEREUM_REGISTRATION', 'COMPLETED');
      await updateStageTiming(jobIdOr(params.jobId), 'BLOCKCHAIN_CONFIRMATION', 'COMPLETED');
      triggerJobPipeline(params.jobId);
    }

    return verified;
  }

  // FINAL_DOCUMENT_ANCHOR
  await updateStageTiming(
    params.jobId,
    'FINAL_CONFIRMATION',
    'WAITING_BLOCKCHAIN_CONFIRMATION',
    `Verifying final document anchor for Batch ${batch.batchNumber}`
  );

  const verified = await waitAndVerifyTransaction(
    params.txHash,
    'BatchFinalDocumentsCommitted',
    (args) => {
      if (String(args.batchId).toLowerCase() !== batch.onChainBatchId.toLowerCase()) {
        throw new Error('On-chain BatchFinalDocumentsCommitted batchId mismatch');
      }
      if (
        String(args.processedMerkleRoot).toLowerCase() !==
        (batch.processedMerkleRoot ?? '').toLowerCase()
      ) {
        throw new Error('On-chain processedMerkleRoot mismatch');
      }
    }
  );

  await prisma.$transaction(async (tx) => {
    await tx.batch.update({
      where: { id: batch.id },
      data: {
        finalAnchorTransactionHash: verified.txHash,
        finalBlockNumber: verified.blockNumber,
        finalGasUsed: verified.gasUsed,
        registrationStatus: 'FINAL_CONFIRMED',
      },
    });

    await tx.certificate.updateMany({
      where: { batchId: batch.id },
      data: {
        finalAnchorTransactionHash: verified.txHash,
        status: 'FINAL_ANCHORED',
      },
    });

    await tx.blockchainTransaction.create({
      data: {
        txHash: verified.txHash,
        txType: 'FINAL_DOCUMENT_ANCHOR',
        createdById: params.userId ?? null,
        jobId: params.jobId,
        batchId: batch.id,
        fromAddress: verified.fromAddress,
        toAddress: verified.toAddress,
        network: env.ETHEREUM_NETWORK,
        chainId: env.CHAIN_ID,
        blockNumber: verified.blockNumber,
        gasUsed: verified.gasUsed,
        effectiveGasPrice: verified.effectiveGasPrice,
        status: 'CONFIRMED',
        parsedEvents: verified.parsedEvents as unknown as Prisma.InputJsonValue,
        confirmedAt: new Date(),
      },
    });
  });

  await recalculateOptimizationActualGas(params.jobId);

  await jobEventBus.emitJobEvent({
    jobId: params.jobId,
    batchId: batch.id,
    stage: 'FINAL_CONFIRMATION',
    status: 'COMPLETED',
    message: `Final processed-document Merkle root anchored for Batch ${batch.batchNumber} at block #${verified.blockNumber} (gasUsed=${verified.gasUsed}).`,
    details: { txHash: verified.txHash, blockNumber: verified.blockNumber, gasUsed: verified.gasUsed },
  });

  const remainingFinal = await prisma.batch.count({
    where: { jobId: params.jobId, registrationStatus: { not: 'FINAL_CONFIRMED' } },
  });
  if (remainingFinal === 0) {
    await updateStageTiming(params.jobId, 'FINAL_ANCHORING', 'COMPLETED');
    await updateStageTiming(params.jobId, 'FINAL_CONFIRMATION', 'COMPLETED');
    triggerJobPipeline(params.jobId);
  }

  return verified;
}

function jobIdOr(id: string): string {
  return id;
}

async function recalculateOptimizationActualGas(jobId: string) {
  const batches = await prisma.batch.findMany({
    where: { jobId },
    select: { gasUsed: true, finalGasUsed: true },
  });
  let total = 0n;
  for (const b of batches) {
    if (b.gasUsed) total += BigInt(b.gasUsed);
    if (b.finalGasUsed) total += BigInt(b.finalGasUsed);
  }
  if (total > 0n) {
    await prisma.batchOptimizationResult.updateMany({
      where: { jobId },
      data: { actualGasUsed: total.toString() },
    });
  }
}

/**
 * Recovers jobs interrupted by server restarts (e.g. Render free-tier sleep/restart).
 */
export async function resumeInterruptedJobsOnStartup() {
  const interrupted = await prisma.processingJob.findMany({
    where: { status: 'RUNNING' },
    select: { id: true },
  });
  for (const job of interrupted) {
    triggerJobPipeline(job.id);
  }
}
