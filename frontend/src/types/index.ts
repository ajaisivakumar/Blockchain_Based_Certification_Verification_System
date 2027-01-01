export type UserRole = 'ADMIN' | 'ISSUER' | 'VERIFIER';

export interface Institution {
  id: string;
  name: string;
  code: string;
  issuerWallet: string;
  authorizationStatus: 'PENDING' | 'AUTHORIZED' | 'REVOKED';
  authorizedTxHash?: string | null;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  walletAddress: string | null;
  institutionId: string | null;
  institution?: Institution | null;
}

export interface StageTiming {
  status: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  message?: string;
}

export interface ProcessingEvent {
  id: string;
  jobId: string;
  certificateId: string | null;
  batchId: string | null;
  stage: string;
  status: string;
  message: string;
  details: Record<string, unknown> | null;
  timestamp: string;
}

export interface CertificateRecord {
  id: string;
  certificateNumber: string | null;
  studentName: string | null;
  course: string | null;
  issueDate: string | null;
  originalFilename: string;
  processedFilename: string | null;
  fileSizeBytes: number;
  originalHash: string;
  processedHash: string | null;
  institutionId: string;
  jobId: string;
  batchId: string | null;
  leafIndex: number | null;
  merkleLeaf: string | null;
  merkleProof: string[] | null;
  processedMerkleLeaf: string | null;
  processedMerkleProof: string[] | null;
  qrPayload: string | null;
  qrOverlapWarning: boolean;
  qrOverlapDetails: string | null;
  driveFileId: string | null;
  driveFolderId: string | null;
  driveUploadStatus: 'PENDING' | 'UPLOADED' | 'FAILED' | 'SKIPPED';
  driveError: string | null;
  blockchainTransactionHash: string | null;
  finalAnchorTransactionHash: string | null;
  chainId: number | null;
  network: string | null;
  contractAddress: string | null;
  status: string;
  revoked: boolean;
  revokedAt: string | null;
  revocationTxHash: string | null;
  revocationReason: string | null;
  createdAt: string;
  institution?: { name: string; code: string; issuerWallet?: string };
  batch?: {
    id?: string;
    batchNumber: number;
    onChainBatchId?: string;
    merkleRoot: string;
    processedMerkleRoot?: string | null;
    phdagNodeHash: string | null;
  };
}

export interface PHDAGNodeRecord {
  id: string;
  nodeHash: string;
  batchId: string;
  institutionId: string;
  parentHashes: string[];
  merkleRoot: string;
  certificateCount: number;
  algorithmVersion: number;
  timestamp: string;
  blockchainTransactionHash: string | null;
  blockNumber: number | null;
  validationStatus: 'PENDING' | 'VALID' | 'INVALID';
  isHead: boolean;
  blockExplorerUrl?: string | null;
  institution?: { id: string; name: string; code: string; issuerWallet: string };
  batch?: {
    id: string;
    batchNumber: number;
    onChainBatchId: string;
    merkleRoot: string;
    processedMerkleRoot: string | null;
    registrationStatus: string;
    blockchainTransactionHash: string | null;
    finalAnchorTransactionHash: string | null;
    blockNumber: number | null;
    gasUsed: string | null;
  };
}

export interface BatchRecord {
  id: string;
  batchNumber: number;
  onChainBatchId: string;
  jobId: string;
  certificateCount: number;
  merkleRoot: string;
  processedMerkleRoot: string | null;
  phdagNodeHash: string | null;
  blockchainTransactionHash: string | null;
  finalAnchorTransactionHash: string | null;
  blockNumber: number | null;
  finalBlockNumber: number | null;
  gasUsed: string | null;
  finalGasUsed: string | null;
  registrationStatus: string;
  phdagNode?: PHDAGNodeRecord | null;
}

export interface ProcessingJob {
  id: string;
  uploadedFolderName: string;
  totalFiles: number;
  validFiles: number;
  invalidFiles: number;
  duplicateFiles: number;
  processedFiles: number;
  failedFiles: number;
  currentStage: string;
  status: string;
  stageTimings: Record<string, StageTiming> | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  institution?: Institution;
  batches?: BatchRecord[];
  certificates?: CertificateRecord[];
  rejectedFiles?: Array<{
    id: string;
    originalFilename: string;
    fileSizeBytes: number;
    reason: string;
    category: string;
  }>;
  optimizationResult?: BatchOptimizationResult | null;
}

export interface BatchOptimizationResult {
  id: string;
  jobId: string;
  algorithmVersion: number;
  inputParameters: {
    minBatchSize: number;
    maxBatchSize: number;
    defaultBatchSize: number;
    costWeight: number;
    timeWeight: number;
    proofWeight: number;
  };
  constraints: {
    minBatchSize: number;
    maxBatchSize: number;
    maxBatchProcessingMs: number;
    maxProofDepth: number;
  };
  candidateEvaluations: Array<{
    label: string;
    strategy: string;
    batchSizes: number[];
    batchCount: number;
    estimatedTotalGas: number;
    estimatedGasPerCert: number;
    estimatedMerkleTimeMs: number;
    estimatedProcessingTimeMs: number;
    averageProofBytes: number;
    feasible: boolean;
    objectiveScore: number;
  }>;
  selectedBatchSizes: number[];
  fixedBatchSizes: number[];
  estimatedCost: {
    adaptiveTotalGas: number;
    fixedTotalGas: number;
    individualTotalGas: number;
    gasSavingsVsIndividualPct: number;
    gasSavingsVsFixedPct: number;
    adaptiveAvgProofBytes: number;
    fixedAvgProofBytes: number;
  };
  actualGasUsed: string | null;
  merkleConstructionMs: number;
  processingTime: number;
  decisionReason: string;
}

export interface VerificationResponse {
  status: string;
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
  checks: Record<string, string | boolean>;
  technicalReport: Record<string, unknown>;
  verificationDurationMs: number;
}
