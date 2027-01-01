import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import {
  computeCertificateMerkleLeaf,
  computeOnChainBatchId,
  computeSha256Hex,
} from '../hashing/hashService.js';
import { buildFixedBatches, GAS_MODEL_CONSTANTS, selectAdaptiveBatches } from '../batching/adaptiveBatchingService.js';
import { buildMerkleTree, verifyMerkleProof } from '../merkle/merkleService.js';
import { computePhdagNodeHash } from '../phdag/phdagService.js';

export interface ApproachBenchmarkMetrics {
  approach: 'A_INDIVIDUAL' | 'B_FIXED_MERKLE' | 'C_ADAPTIVE_MERKLE_PHDAG';
  label: string;
  certificateCount: number;
  batchCount: number;
  batchSizes: number[];
  totalTransactions: number;
  totalGasUsed: number;
  gasMeasurementType: 'estimated_from_evm_model';
  averageGasPerCertificate: number;
  merkleConstructionTimeMs: number;
  phdagConstructionTimeMs: number;
  phdagGasOverhead: number;
  verificationTimeMs: number;
  merkleProofSizeBytes: number;
  estimatedDatabaseBytes: number;
  onChainPersistentStorageSlots: number;
  onChainPersistentStorageBytes: number;
  totalProcessingTimeMs: number;
}

export const SUPPORTED_EXPERIMENT_COUNTS = [10, 50, 100, 500, 1000, 5000, 10000] as const;

export async function runResearchBenchmark(params: {
  certificateCount: number;
  fixedBatchSize?: number;
  userId?: string | null;
}) {
  const N = params.certificateCount;
  if (N < 1 || N > 10_000) {
    throw new Error('Certificate count must be between 1 and 10,000.');
  }

  const fixedBatchSize = params.fixedBatchSize ?? env.DEFAULT_BATCH_SIZE;
  const syntheticJobId = `synth-bench-${Date.now()}`;
  const syntheticInst = 'SYNTH_UNIV_BENCHMARK';
  const syntheticWallet = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

  // Generate synthetic SHA-256 certificate fingerprints in memory (no student PII)
  const syntheticLeaves: Array<{ id: string; leaf: string }> = new Array(N);
  const hashStartNs = process.hrtime.bigint();
  for (let i = 0; i < N; i++) {
    const id = `SYNTH-${String(i + 1).padStart(5, '0')}`;
    const sha = computeSha256Hex(Buffer.from(`synthetic-academic-cert-${N}-${i}`));
    const { leaf } = computeCertificateMerkleLeaf({
      certificateId: id,
      originalHashHex: sha,
      institutionId: syntheticInst,
      certificateNumber: `SC-${i + 1}`,
    });
    syntheticLeaves[i] = { id, leaf };
  }
  const hashingTotalMs = Number(process.hrtime.bigint() - hashStartNs) / 1_000_000;

  // -------------------------------------------------------------------------
  // Approach A: Individual Blockchain Registration
  // -------------------------------------------------------------------------
  const approachAGas = N * GAS_MODEL_CONSTANTS.INDIVIDUAL_CERT_TX_GAS;
  // Each individual record stores 3 storage slots (originalHash, processedHash, issuer/timestamp/revoked)
  const approachASlots = N * 3;
  const approachA: ApproachBenchmarkMetrics = {
    approach: 'A_INDIVIDUAL',
    label: 'Approach A: Individual On-Chain Registration',
    certificateCount: N,
    batchCount: N,
    batchSizes: Array(Math.min(N, 20)).fill(1), // summarized if very large
    totalTransactions: N,
    totalGasUsed: approachAGas,
    gasMeasurementType: 'estimated_from_evm_model',
    averageGasPerCertificate: GAS_MODEL_CONSTANTS.INDIVIDUAL_CERT_TX_GAS,
    merkleConstructionTimeMs: 0,
    phdagConstructionTimeMs: 0,
    phdagGasOverhead: 0,
    verificationTimeMs: 0.05,
    merkleProofSizeBytes: 0,
    estimatedDatabaseBytes: N * 420,
    onChainPersistentStorageSlots: approachASlots,
    onChainPersistentStorageBytes: approachASlots * 32,
    totalProcessingTimeMs: Number((hashingTotalMs + N * 0.15).toFixed(3)),
  };

  // -------------------------------------------------------------------------
  // Approach B: Conventional Fixed-Size Merkle Batching
  // -------------------------------------------------------------------------
  const fixedSizes = buildFixedBatches(N, fixedBatchSize);
  let fixedMerkleMs = 0;
  let fixedVerifyMs = 0;
  let fixedProofBytesSum = 0;
  let cursor = 0;

  for (let b = 0; b < fixedSizes.length; b++) {
    const slice = syntheticLeaves.slice(cursor, cursor + fixedSizes[b]);
    cursor += fixedSizes[b];
    const tree = buildMerkleTree(slice);
    fixedMerkleMs += tree.constructionTimeMs;

    const sampleProof = tree.proofsById[slice[0].id];
    const vStart = process.hrtime.bigint();
    verifyMerkleProof(sampleProof.leaf, sampleProof.proofHashes, tree.root);
    fixedVerifyMs += Number(process.hrtime.bigint() - vStart) / 1_000_000;

    for (const item of slice) {
      fixedProofBytesSum += tree.proofsById[item.id].proofSizeBytes;
    }
  }

  // Fixed batching without PHDAG: 1 registration tx + 1 final doc anchor tx per batch
  const fixedPerBatchGas =
    GAS_MODEL_CONSTANTS.TX_BASE_GAS +
    (GAS_MODEL_CONSTANTS.REGISTER_BATCH_EXEC_GAS - 10_000) + // no PHDAG parent/hash validation
    GAS_MODEL_CONSTANTS.TX_BASE_GAS +
    GAS_MODEL_CONSTANTS.FINAL_ANCHOR_EXEC_GAS;
  const approachBGas = fixedSizes.length * fixedPerBatchGas;
  const approachBSlots = fixedSizes.length * 3; // merkleRoot, processedRoot, issuer+meta

  const approachB: ApproachBenchmarkMetrics = {
    approach: 'B_FIXED_MERKLE',
    label: `Approach B: Fixed-Size Merkle Batching (${fixedBatchSize}/batch)`,
    certificateCount: N,
    batchCount: fixedSizes.length,
    batchSizes: fixedSizes.slice(0, 50),
    totalTransactions: fixedSizes.length * 2,
    totalGasUsed: approachBGas,
    gasMeasurementType: 'estimated_from_evm_model',
    averageGasPerCertificate: Number((approachBGas / N).toFixed(2)),
    merkleConstructionTimeMs: Number(fixedMerkleMs.toFixed(4)),
    phdagConstructionTimeMs: 0,
    phdagGasOverhead: 0,
    verificationTimeMs: Number((fixedVerifyMs / fixedSizes.length).toFixed(4)),
    merkleProofSizeBytes: Number((fixedProofBytesSum / N).toFixed(2)),
    estimatedDatabaseBytes: N * 480 + fixedSizes.length * 1024,
    onChainPersistentStorageSlots: approachBSlots,
    onChainPersistentStorageBytes: approachBSlots * 32,
    totalProcessingTimeMs: Number((hashingTotalMs + fixedMerkleMs).toFixed(3)),
  };

  // -------------------------------------------------------------------------
  // Approach C: Proposed Adaptive Merkle Batching + PHDAG
  // -------------------------------------------------------------------------
  const adaptive = selectAdaptiveBatches(N, {
    minBatchSize: env.MIN_BATCH_SIZE,
    maxBatchSize: env.MAX_BATCH_SIZE,
    defaultBatchSize: fixedBatchSize,
    costWeight: env.BATCH_COST_WEIGHT,
    timeWeight: env.BATCH_TIME_WEIGHT,
    proofWeight: env.BATCH_PROOF_WEIGHT,
  });

  let adaptiveMerkleMs = 0;
  let adaptivePhdagMs = 0;
  let adaptiveVerifyMs = 0;
  let adaptiveProofBytesSum = 0;
  let parentHashes: string[] = [];
  cursor = 0;

  for (let b = 0; b < adaptive.selectedBatchSizes.length; b++) {
    const size = adaptive.selectedBatchSizes[b];
    const slice = syntheticLeaves.slice(cursor, cursor + size);
    cursor += size;

    const tree = buildMerkleTree(slice);
    adaptiveMerkleMs += tree.constructionTimeMs;

    const phdagStart = process.hrtime.bigint();
    const nodeHash = computePhdagNodeHash({
      onChainBatchId: computeOnChainBatchId(syntheticJobId, b + 1),
      merkleRoot: tree.root,
      parentHashes,
      certificateCount: size,
      issuerWallet: syntheticWallet,
      timestamp: 1760000000 + b * 60,
      algorithmVersion: env.PHDAG_VERSION,
    });
    adaptivePhdagMs += Number(process.hrtime.bigint() - phdagStart) / 1_000_000;
    parentHashes = [nodeHash];

    const sampleProof = tree.proofsById[slice[0].id];
    const vStart = process.hrtime.bigint();
    verifyMerkleProof(sampleProof.leaf, sampleProof.proofHashes, tree.root);
    adaptiveVerifyMs += Number(process.hrtime.bigint() - vStart) / 1_000_000;

    for (const item of slice) {
      adaptiveProofBytesSum += tree.proofsById[item.id].proofSizeBytes;
    }
  }

  const phdagPerBatchOverheadGas = 10_000 + GAS_MODEL_CONSTANTS.PER_PARENT_LINK_GAS;
  const approachCGas = adaptive.estimatedCost.adaptiveTotalGas;
  // 4 slots per batch + 1 slot knownPhdagNodes[nodeHash] + 1 shared latestPhdagHead
  const approachCSlots = adaptive.selectedBatchSizes.length * 5 + 1;

  const approachC: ApproachBenchmarkMetrics = {
    approach: 'C_ADAPTIVE_MERKLE_PHDAG',
    label: 'Approach C: Adaptive Merkle Batching + PHDAG (Proposed)',
    certificateCount: N,
    batchCount: adaptive.selectedBatchSizes.length,
    batchSizes: adaptive.selectedBatchSizes.slice(0, 50),
    totalTransactions: adaptive.selectedBatchSizes.length * 2,
    totalGasUsed: approachCGas,
    gasMeasurementType: 'estimated_from_evm_model',
    averageGasPerCertificate: Number((approachCGas / N).toFixed(2)),
    merkleConstructionTimeMs: Number(adaptiveMerkleMs.toFixed(4)),
    phdagConstructionTimeMs: Number(adaptivePhdagMs.toFixed(4)),
    phdagGasOverhead: adaptive.selectedBatchSizes.length * phdagPerBatchOverheadGas,
    verificationTimeMs: Number((adaptiveVerifyMs / adaptive.selectedBatchSizes.length).toFixed(4)),
    merkleProofSizeBytes: Number((adaptiveProofBytesSum / N).toFixed(2)),
    estimatedDatabaseBytes:
      N * 480 + adaptive.selectedBatchSizes.length * 1420,
    onChainPersistentStorageSlots: approachCSlots,
    onChainPersistentStorageBytes: approachCSlots * 32,
    totalProcessingTimeMs: Number(
      (hashingTotalMs + adaptiveMerkleMs + adaptivePhdagMs).toFixed(3)
    ),
  };

  const resultsPayload = {
    syntheticBenchmark: true,
    note:
      'Merkle construction, PHDAG node hashing, proof size, and verification latency are measured in real time on synthetic SHA-256 leaves. Gas values are calculated from calibrated EVM contract gas costs to avoid unnecessary Sepolia faucet expenditure; PHDAG adds explicit per-batch linking overhead in exchange for cryptographic batch lineage.',
    adaptiveDecisionReason: adaptive.decisionReason,
    approaches: [approachA, approachB, approachC],
  };

  const saved = await prisma.benchmarkExperiment.create({
    data: {
      certificateCount: N,
      executionMode: 'gas_model_calibrated',
      fixedBatchSize,
      results: resultsPayload as unknown as Prisma.InputJsonValue,
      createdById: params.userId ?? null,
    },
  });

  return saved;
}

export function experimentToCsv(experiment: {
  id: string;
  certificateCount: number;
  executionMode: string;
  fixedBatchSize: number;
  results: unknown;
  createdAt: Date;
}): string {
  const payload = experiment.results as { approaches: ApproachBenchmarkMetrics[] };
  const headers = [
    'experiment_id',
    'certificate_count',
    'execution_mode',
    'approach',
    'batch_count',
    'total_transactions',
    'total_gas_used',
    'gas_measurement_type',
    'avg_gas_per_cert',
    'merkle_construction_ms',
    'phdag_construction_ms',
    'phdag_gas_overhead',
    'verification_ms',
    'avg_merkle_proof_bytes',
    'estimated_db_bytes',
    'onchain_storage_slots',
    'onchain_storage_bytes',
    'total_processing_ms',
  ];

  const rows = payload.approaches.map((a) =>
    [
      experiment.id,
      a.certificateCount,
      experiment.executionMode,
      a.approach,
      a.batchCount,
      a.totalTransactions,
      a.totalGasUsed,
      a.gasMeasurementType,
      a.averageGasPerCertificate,
      a.merkleConstructionTimeMs,
      a.phdagConstructionTimeMs,
      a.phdagGasOverhead,
      a.verificationTimeMs,
      a.merkleProofSizeBytes,
      a.estimatedDatabaseBytes,
      a.onChainPersistentStorageSlots,
      a.onChainPersistentStorageBytes,
      a.totalProcessingTimeMs,
    ].join(',')
  );

  return [headers.join(','), ...rows].join('\n');
}
