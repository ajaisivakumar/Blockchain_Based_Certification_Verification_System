export interface AdaptiveBatchingConfig {
  minBatchSize: number;
  maxBatchSize: number;
  defaultBatchSize: number;
  costWeight: number;
  timeWeight: number;
  proofWeight: number;
  maxBatchProcessingMs?: number;
  maxProofDepth?: number;
  networkLatencyMs?: number;
}

export interface BatchCandidateEvaluation {
  label: string;
  strategy: 'balanced' | 'power_of_two_aligned' | 'single_batch' | 'fixed_baseline';
  batchSizes: number[];
  batchCount: number;
  estimatedRegistrationGas: number;
  estimatedFinalAnchorGas: number;
  estimatedTotalGas: number;
  estimatedGasPerCert: number;
  estimatedMerkleTimeMs: number;
  estimatedProcessingTimeMs: number;
  averageProofDepth: number;
  averageProofBytes: number;
  maxProofDepth: number;
  feasible: boolean;
  constraintViolation?: string;
  normalizedCost: number;
  normalizedTime: number;
  normalizedProof: number;
  objectiveScore: number;
}

export interface AdaptiveBatchingResult {
  algorithmVersion: number;
  totalCertificates: number;
  inputParameters: AdaptiveBatchingConfig;
  constraints: {
    minBatchSize: number;
    maxBatchSize: number;
    maxBatchProcessingMs: number;
    maxProofDepth: number;
  };
  selectedBatchSizes: number[];
  fixedBatchSizes: number[];
  selectedCandidate: BatchCandidateEvaluation;
  fixedBaseline: BatchCandidateEvaluation;
  individualBaselineGas: number;
  candidateEvaluations: BatchCandidateEvaluation[];
  estimatedCost: {
    adaptiveTotalGas: number;
    fixedTotalGas: number;
    individualTotalGas: number;
    gasSavingsVsIndividualPct: number;
    gasSavingsVsFixedPct: number;
    adaptiveAvgProofBytes: number;
    fixedAvgProofBytes: number;
  };
  decisionReason: string;
  batchRationales: Array<{
    batchNumber: number;
    size: number;
    proofDepth: number;
    proofSizeBytes: number;
    estimatedGas: number;
    rationale: string;
  }>;
}

/**
 * Calibrated gas constants aligned with CertificateRegistryPHDAG.sol on EVM:
 * - Individual tx base: 21,000 gas
 * - registerBatch base + PHDAG head storage + event log: ~72,000 gas + ~2,800 per parent link
 * - commitBatchFinalHashes base + event log: ~48,000 gas
 * - Individual single-cert registration (Approach A benchmark baseline): ~69,000 gas per cert
 */
export const GAS_MODEL_CONSTANTS = {
  TX_BASE_GAS: 21_000,
  REGISTER_BATCH_EXEC_GAS: 72_000,
  PER_PARENT_LINK_GAS: 2_800,
  FINAL_ANCHOR_EXEC_GAS: 48_000,
  INDIVIDUAL_CERT_TX_GAS: 69_000,
  MERKLE_HASH_MS: 0.045,
  PER_CERT_PREP_MS: 38,
  DEFAULT_NETWORK_CONFIRM_MS: 12_000,
};

function computeProofDepth(batchSize: number): number {
  if (batchSize <= 1) return 0;
  return Math.ceil(Math.log2(batchSize));
}

function evaluateCandidateMetrics(
  label: string,
  strategy: BatchCandidateEvaluation['strategy'],
  batchSizes: number[],
  totalCertificates: number,
  config: AdaptiveBatchingConfig
): Omit<BatchCandidateEvaluation, 'normalizedCost' | 'normalizedTime' | 'normalizedProof' | 'objectiveScore'> {
  const maxBatchMs = config.maxBatchProcessingMs ?? 30_000;
  const maxDepth = config.maxProofDepth ?? 10;
  const confirmLatencyMs = config.networkLatencyMs ?? GAS_MODEL_CONSTANTS.DEFAULT_NETWORK_CONFIRM_MS;

  let estimatedRegistrationGas = 0;
  let estimatedFinalAnchorGas = 0;
  let estimatedMerkleTimeMs = 0;
  let maxBatchTimeMs = 0;
  let weightedDepthSum = 0;
  let maxObservedDepth = 0;

  for (let i = 0; i < batchSizes.length; i++) {
    const size = batchSizes[i];
    const parentCount = 1;
    estimatedRegistrationGas +=
      GAS_MODEL_CONSTANTS.TX_BASE_GAS +
      GAS_MODEL_CONSTANTS.REGISTER_BATCH_EXEC_GAS +
      parentCount * GAS_MODEL_CONSTANTS.PER_PARENT_LINK_GAS;
    estimatedFinalAnchorGas +=
      GAS_MODEL_CONSTANTS.TX_BASE_GAS + GAS_MODEL_CONSTANTS.FINAL_ANCHOR_EXEC_GAS;

    const merkleOps = Math.max(1, 2 * size - 1);
    const batchMerkleMs = merkleOps * GAS_MODEL_CONSTANTS.MERKLE_HASH_MS;
    const batchPrepMs = size * GAS_MODEL_CONSTANTS.PER_CERT_PREP_MS + batchMerkleMs;
    estimatedMerkleTimeMs += batchMerkleMs;
    if (batchPrepMs > maxBatchTimeMs) maxBatchTimeMs = batchPrepMs;

    const depth = computeProofDepth(size);
    weightedDepthSum += size * depth;
    if (depth > maxObservedDepth) maxObservedDepth = depth;
  }

  const estimatedTotalGas = estimatedRegistrationGas + estimatedFinalAnchorGas;
  const averageProofDepth = totalCertificates > 0 ? weightedDepthSum / totalCertificates : 0;
  const averageProofBytes = averageProofDepth * 32;
  const estimatedProcessingTimeMs =
    totalCertificates * GAS_MODEL_CONSTANTS.PER_CERT_PREP_MS +
    estimatedMerkleTimeMs +
    batchSizes.length * confirmLatencyMs;

  let feasible = true;
  let constraintViolation: string | undefined;

  if (strategy !== 'fixed_baseline') {
    for (const size of batchSizes) {
      if (totalCertificates >= config.minBatchSize && size < config.minBatchSize) {
        feasible = false;
        constraintViolation = `Batch size ${size} below minBatchSize ${config.minBatchSize}`;
        break;
      }
      if (size > config.maxBatchSize) {
        feasible = false;
        constraintViolation = `Batch size ${size} exceeds maxBatchSize ${config.maxBatchSize}`;
        break;
      }
    }
    if (feasible && maxBatchTimeMs > maxBatchMs) {
      feasible = false;
      constraintViolation = `Batch prep time ${maxBatchTimeMs.toFixed(1)}ms exceeds ${maxBatchMs}ms`;
    }
    if (feasible && maxObservedDepth > maxDepth) {
      feasible = false;
      constraintViolation = `Proof depth ${maxObservedDepth} exceeds maxProofDepth ${maxDepth}`;
    }
  }

  return {
    label,
    strategy,
    batchSizes,
    batchCount: batchSizes.length,
    estimatedRegistrationGas,
    estimatedFinalAnchorGas,
    estimatedTotalGas,
    estimatedGasPerCert: Number((estimatedTotalGas / totalCertificates).toFixed(2)),
    estimatedMerkleTimeMs: Number(estimatedMerkleTimeMs.toFixed(4)),
    estimatedProcessingTimeMs: Number(estimatedProcessingTimeMs.toFixed(2)),
    averageProofDepth: Number(averageProofDepth.toFixed(3)),
    averageProofBytes: Number(averageProofBytes.toFixed(2)),
    maxProofDepth: maxObservedDepth,
    feasible,
    constraintViolation,
  };
}

function buildBalancedPartition(total: number, batchCount: number): number[] {
  const base = Math.floor(total / batchCount);
  const remainder = total % batchCount;
  const sizes: number[] = [];
  for (let i = 0; i < batchCount; i++) {
    sizes.push(i < remainder ? base + 1 : base);
  }
  return sizes;
}

function buildPowerOfTwoAlignedPartition(
  total: number,
  batchCount: number,
  minSize: number,
  maxSize: number
): number[] | null {
  if (batchCount <= 1) return null;
  const powers = [64, 32, 16, 8].filter((p) => p >= minSize && p <= maxSize);
  for (const p of powers) {
    if (p * (batchCount - 1) < total && total - p >= minSize) {
      const firstCount = Math.min(batchCount - 1, Math.floor((total - minSize) / p));
      if (firstCount >= 1) {
        const remainingCerts = total - firstCount * p;
        const remainingBatches = batchCount - firstCount;
        const tail = buildBalancedPartition(remainingCerts, remainingBatches);
        const combined = [...Array(firstCount).fill(p), ...tail];
        if (combined.every((s) => s >= minSize && s <= maxSize)) {
          return combined;
        }
      }
    }
  }
  return null;
}

export function buildFixedBatches(total: number, fixedSize: number): number[] {
  if (total <= 0) return [];
  const size = Math.max(1, fixedSize);
  const batches: number[] = [];
  let rem = total;
  while (rem > 0) {
    const take = Math.min(size, rem);
    batches.push(take);
    rem -= take;
  }
  return batches;
}

/**
 * Multi-objective Adaptive Batch Optimization algorithm.
 * Minimizes J(P) = w_cost * normGas + w_time * normTime + w_proof * normProof
 * subject to minBatchSize, maxBatchSize, maxBatchProcessingMs, and maxProofDepth.
 */
export function selectAdaptiveBatches(
  totalCertificates: number,
  partialConfig: Partial<AdaptiveBatchingConfig> = {}
): AdaptiveBatchingResult {
  if (totalCertificates <= 0) {
    throw new Error('Adaptive batching requires at least 1 certificate');
  }

  const minBatchSize = Math.max(1, partialConfig.minBatchSize ?? 5);
  const maxBatchSize = Math.max(minBatchSize, partialConfig.maxBatchSize ?? 100);
  const defaultBatchSize = Math.max(1, partialConfig.defaultBatchSize ?? 25);

  const rawWCost = partialConfig.costWeight ?? 0.5;
  const rawWTime = partialConfig.timeWeight ?? 0.3;
  const rawWProof = partialConfig.proofWeight ?? 0.2;
  const weightSum = rawWCost + rawWTime + rawWProof || 1;

  const config: AdaptiveBatchingConfig = {
    minBatchSize,
    maxBatchSize,
    defaultBatchSize,
    costWeight: Number((rawWCost / weightSum).toFixed(4)),
    timeWeight: Number((rawWTime / weightSum).toFixed(4)),
    proofWeight: Number((rawWProof / weightSum).toFixed(4)),
    maxBatchProcessingMs: partialConfig.maxBatchProcessingMs ?? 30_000,
    maxProofDepth: partialConfig.maxProofDepth ?? 10,
    networkLatencyMs: partialConfig.networkLatencyMs ?? GAS_MODEL_CONSTANTS.DEFAULT_NETWORK_CONFIRM_MS,
  };

  const fixedBatchSizes = buildFixedBatches(totalCertificates, defaultBatchSize);
  const fixedBaseRaw = evaluateCandidateMetrics(
    `Fixed (${defaultBatchSize}/batch)`,
    'fixed_baseline',
    fixedBatchSizes,
    totalCertificates,
    config
  );

  const rawCandidates: Array<ReturnType<typeof evaluateCandidateMetrics>> = [];
  const seenKeys = new Set<string>();

  const pushCandidate = (
    label: string,
    strategy: BatchCandidateEvaluation['strategy'],
    sizes: number[]
  ) => {
    const key = sizes.join(',');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    rawCandidates.push(evaluateCandidateMetrics(label, strategy, sizes, totalCertificates, config));
  };

  if (totalCertificates <= minBatchSize) {
    pushCandidate(`Single Batch (${totalCertificates})`, 'single_batch', [totalCertificates]);
  } else {
    const minBatches = Math.max(1, Math.ceil(totalCertificates / maxBatchSize));
    const maxBatches = Math.max(minBatches, Math.floor(totalCertificates / minBatchSize));

    // Sample candidate m values across feasible range (every integer up to 20 candidates, else strided)
    const countSpan = maxBatches - minBatches + 1;
    const step = countSpan > 20 ? Math.ceil(countSpan / 20) : 1;

    for (let m = minBatches; m <= maxBatches; m += step) {
      const balanced = buildBalancedPartition(totalCertificates, m);
      pushCandidate(`Balanced (${m} batches)`, 'balanced', balanced);

      const pow2 = buildPowerOfTwoAlignedPartition(totalCertificates, m, minBatchSize, maxBatchSize);
      if (pow2) {
        pushCandidate(`Power-of-2 Aligned (${m} batches)`, 'power_of_two_aligned', pow2);
      }
    }

    if ((maxBatches - minBatches) % step !== 0) {
      pushCandidate(
        `Balanced (${maxBatches} batches)`,
        'balanced',
        buildBalancedPartition(totalCertificates, maxBatches)
      );
    }
  }

  let feasibleCandidates = rawCandidates.filter((c) => c.feasible);
  if (feasibleCandidates.length === 0) {
    // Fallback if strict constraints excluded all partitions: pick balanced minimum batch count
    const minM = Math.max(1, Math.ceil(totalCertificates / maxBatchSize));
    const fallbackSizes = buildBalancedPartition(totalCertificates, minM);
    const fb = evaluateCandidateMetrics(
      `Fallback Balanced (${minM} batches)`,
      'balanced',
      fallbackSizes,
      totalCertificates,
      { ...config, maxBatchProcessingMs: Number.MAX_SAFE_INTEGER, maxProofDepth: 32 }
    );
    rawCandidates.push(fb);
    feasibleCandidates = [fb];
  }

  const allForNorm = [...feasibleCandidates, fixedBaseRaw];
  const minGas = Math.min(...allForNorm.map((c) => c.estimatedTotalGas));
  const maxGas = Math.max(...allForNorm.map((c) => c.estimatedTotalGas));
  const minTime = Math.min(...allForNorm.map((c) => c.estimatedProcessingTimeMs));
  const maxTime = Math.max(...allForNorm.map((c) => c.estimatedProcessingTimeMs));
  const minProof = Math.min(...allForNorm.map((c) => c.averageProofBytes));
  const maxProof = Math.max(...allForNorm.map((c) => c.averageProofBytes));

  const norm = (val: number, min: number, max: number) =>
    max === min ? 0 : (val - min) / (max - min);

  const scoreCandidate = (
    c: ReturnType<typeof evaluateCandidateMetrics>
  ): BatchCandidateEvaluation => {
    const normalizedCost = Number(norm(c.estimatedTotalGas, minGas, maxGas).toFixed(4));
    const normalizedTime = Number(norm(c.estimatedProcessingTimeMs, minTime, maxTime).toFixed(4));
    const normalizedProof = Number(norm(c.averageProofBytes, minProof, maxProof).toFixed(4));
    const objectiveScore = Number(
      (
        config.costWeight * normalizedCost +
        config.timeWeight * normalizedTime +
        config.proofWeight * normalizedProof
      ).toFixed(5)
    );
    return {
      ...c,
      normalizedCost,
      normalizedTime,
      normalizedProof,
      objectiveScore,
    };
  };

  const scoredCandidates = rawCandidates.map(scoreCandidate);
  const scoredFeasible = scoredCandidates.filter((c) => c.feasible);
  scoredFeasible.sort((a, b) => a.objectiveScore - b.objectiveScore);

  const selectedCandidate = scoredFeasible[0];
  const fixedBaseline = scoreCandidate(fixedBaseRaw);
  const individualBaselineGas = totalCertificates * GAS_MODEL_CONSTANTS.INDIVIDUAL_CERT_TX_GAS;

  const gasSavingsVsIndividualPct = Number(
    (((individualBaselineGas - selectedCandidate.estimatedTotalGas) / individualBaselineGas) * 100).toFixed(2)
  );
  const gasSavingsVsFixedPct = Number(
    (((fixedBaseline.estimatedTotalGas - selectedCandidate.estimatedTotalGas) / fixedBaseline.estimatedTotalGas) * 100).toFixed(2)
  );

  const equalBatchSizes = new Set(selectedCandidate.batchSizes).size === 1;
  const decisionReason =
    totalCertificates <= minBatchSize
      ? `Upload contains ${totalCertificates} certificate(s) (<= minBatchSize=${minBatchSize}); single-batch consolidation avoids unnecessary multi-tx overhead while keeping proof depth at ${selectedCandidate.maxProofDepth}.`
      : `Evaluated ${rawCandidates.length} feasible partition candidate(s) with weights (cost=${config.costWeight}, time=${config.timeWeight}, proof=${config.proofWeight}). Selected ${selectedCandidate.batchCount} batch(es) [${selectedCandidate.batchSizes.join(', ')}] achieving minimum objective score ${selectedCandidate.objectiveScore} (est. ${selectedCandidate.estimatedTotalGas.toLocaleString()} gas, avg proof ${selectedCandidate.averageProofBytes} bytes).${equalBatchSizes ? ' Equal-sized partitioning was naturally optimal under current constraints.' : ''}`;

  const batchRationales = selectedCandidate.batchSizes.map((size, idx) => {
    const depth = computeProofDepth(size);
    const proofSizeBytes = depth * 32;
    const estGas =
      GAS_MODEL_CONSTANTS.TX_BASE_GAS +
      GAS_MODEL_CONSTANTS.REGISTER_BATCH_EXEC_GAS +
      GAS_MODEL_CONSTANTS.PER_PARENT_LINK_GAS +
      GAS_MODEL_CONSTANTS.TX_BASE_GAS +
      GAS_MODEL_CONSTANTS.FINAL_ANCHOR_EXEC_GAS;

    return {
      batchNumber: idx + 1,
      size,
      proofDepth: depth,
      proofSizeBytes,
      estimatedGas: estGas,
      rationale: `Batch ${idx + 1} holds ${size} certificate(s) -> Merkle proof depth ${depth} (${proofSizeBytes} bytes/cert), balancing per-batch tx cost against verification size.`,
    };
  });

  return {
    algorithmVersion: 1,
    totalCertificates,
    inputParameters: config,
    constraints: {
      minBatchSize,
      maxBatchSize,
      maxBatchProcessingMs: config.maxBatchProcessingMs!,
      maxProofDepth: config.maxProofDepth!,
    },
    selectedBatchSizes: selectedCandidate.batchSizes,
    fixedBatchSizes,
    selectedCandidate,
    fixedBaseline,
    individualBaselineGas,
    candidateEvaluations: scoredCandidates,
    estimatedCost: {
      adaptiveTotalGas: selectedCandidate.estimatedTotalGas,
      fixedTotalGas: fixedBaseline.estimatedTotalGas,
      individualTotalGas: individualBaselineGas,
      gasSavingsVsIndividualPct,
      gasSavingsVsFixedPct,
      adaptiveAvgProofBytes: selectedCandidate.averageProofBytes,
      fixedAvgProofBytes: fixedBaseline.averageProofBytes,
    },
    decisionReason,
    batchRationales,
  };
}
