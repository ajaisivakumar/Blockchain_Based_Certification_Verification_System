import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  FileSpreadsheet,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  Wallet,
  XCircle,
} from 'lucide-react';
import { apiRequest, downloadAuthorizedFile, getApiBaseUrl, getAuthToken } from '../services/api';
import { getContractWithSigner } from '../services/web3';
import { StatusBadge } from '../components/StatusBadge';
import { ProcessingEvent, ProcessingJob } from '../types';

const PIPELINE_STAGES: Array<{ key: string; label: string }> = [
  { key: 'FOLDER_RECEIVED', label: 'Folder Received' },
  { key: 'PDF_VALIDATION', label: 'PDF Validation' },
  { key: 'HASH_GENERATION', label: 'SHA-256 Hash Generation' },
  { key: 'ADAPTIVE_BATCHING', label: 'Adaptive Batch Selection' },
  { key: 'MERKLE_GENERATION', label: 'Merkle Tree Generation' },
  { key: 'PROOF_GENERATION', label: 'Merkle Proof Generation' },
  { key: 'PHDAG_GENERATION', label: 'PHDAG Node Generation' },
  { key: 'ETHEREUM_REGISTRATION', label: 'Ethereum Registration' },
  { key: 'BLOCKCHAIN_CONFIRMATION', label: 'Blockchain Confirmation' },
  { key: 'QR_GENERATION', label: 'QR Code Generation' },
  { key: 'QR_EMBEDDING', label: 'Embedding QR Codes' },
  { key: 'FINAL_ANCHORING', label: 'Final Document Anchoring' },
  { key: 'FINAL_CONFIRMATION', label: 'Final Anchor Confirmation' },
  { key: 'GOOGLE_DRIVE_UPLOAD', label: 'Uploading to Google Drive' },
  { key: 'DATABASE_PERSISTENCE', label: 'Saving Database Records' },
];

interface PreparedTxPayload {
  jobId: string;
  contractAddress: string;
  chainId: number;
  network: string;
  abi: unknown[];
  pendingRegistrations: Array<{
    phase: 'BATCH_REGISTRATION';
    batchId: string;
    batchNumber: number;
    onChainBatchId: string;
    merkleRoot: string;
    parentHashes: string[];
    phdagNodeHash: string;
    certificateCount: number;
    phdagTimestamp: string;
    algorithmVersion: number;
    expectedIssuerWallet: string;
  }>;
  pendingFinalAnchors: Array<{
    phase: 'FINAL_DOCUMENT_ANCHOR';
    batchId: string;
    batchNumber: number;
    onChainBatchId: string;
    processedMerkleRoot: string;
    expectedIssuerWallet: string;
  }>;
}

export const RegisterCertificatesPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialJobId = searchParams.get('jobId');

  const folderInputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const consoleBodyRef = useRef<HTMLDivElement>(null);

  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [folderName, setFolderName] = useState<string>('');
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [manualMeta, setManualMeta] = useState<
    Record<
      string,
      { studentName: string; certificateNumber: string; course: string; issueDate: string }
    >
  >({});

  const [uploading, setUploading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [signingBatchId, setSigningBatchId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [job, setJob] = useState<ProcessingJob | null>(null);
  const [events, setEvents] = useState<ProcessingEvent[]>([]);
  const [preparedTx, setPreparedTx] = useState<PreparedTxPayload | null>(null);

  // Console state
  const [autoScroll, setAutoScroll] = useState(true);
  const [stageFilter, setStageFilter] = useState<string>('ALL');
  const [certFilter, setCertFilter] = useState<string>('');
  const [expandedEventIds, setExpandedEventIds] = useState<Record<string, boolean>>({});

  const loadJob = useCallback(async (jobId: string) => {
    const data = await apiRequest<{ job: ProcessingJob }>(`/api/jobs/${jobId}`);
    setJob(data.job);
    if (data.job.status === 'WAITING_WALLET_APPROVAL') {
      const prep = await apiRequest<PreparedTxPayload>('/api/blockchain/prepare', {
        method: 'POST',
        body: JSON.stringify({ jobId }),
      });
      setPreparedTx(prep);
    } else {
      setPreparedTx(null);
    }
  }, []);

  useEffect(() => {
    if (!initialJobId) return;
    loadJob(initialJobId).catch((err) => setError((err as Error).message));
  }, [initialJobId, loadJob]);

  // Subscribe to SSE stream whenever a job is loaded
  useEffect(() => {
    if (!job?.id) return;
    const token = getAuthToken();
    const url = `${getApiBaseUrl()}/api/jobs/${job.id}/stream?token=${encodeURIComponent(token || '')}`;
    const es = new EventSource(url);

    es.addEventListener('snapshot', (e) => {
      const payload = JSON.parse((e as MessageEvent).data) as { events: ProcessingEvent[] };
      setEvents(payload.events || []);
    });

    es.addEventListener('progress', (e) => {
      const evt = JSON.parse((e as MessageEvent).data) as ProcessingEvent;
      setEvents((prev) => (prev.some((x) => x.id === evt.id) ? prev : [...prev, evt]));
      loadJob(job.id).catch(() => {});
    });

    return () => {
      es.close();
    };
  }, [job?.id, loadJob]);

  useEffect(() => {
    if (autoScroll && consoleBodyRef.current) {
      consoleBodyRef.current.scrollTo({
        top: consoleBodyRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, [events, autoScroll]);

  const handleFilesSelected = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const arr = Array.from(fileList);
    const firstRel = (arr[0] as File & { webkitRelativePath?: string }).webkitRelativePath;
    if (firstRel && firstRel.includes('/')) {
      setFolderName(firstRel.split('/')[0]);
    } else if (!folderName) {
      setFolderName('Selected_Certificates');
    }

    // Separate CSV if included inside folder
    const detectedCsv = arr.find((f) => f.name.toLowerCase().endsWith('.csv'));
    if (detectedCsv && !csvFile) {
      setCsvFile(detectedCsv);
    }

    const nonCsv = arr.filter((f) => !f.name.toLowerCase().endsWith('.csv'));
    setSelectedFiles((prev) => {
      const existingNames = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const uniqueNew = nonCsv.filter((f) => !existingNames.has(`${f.name}:${f.size}`));
      return [...prev, ...uniqueNew];
    });
    setError(null);
  };

  const clientFileSummary = useMemo(() => {
    const validPdfs = selectedFiles.filter(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'
    );
    const invalidFiles = selectedFiles.filter(
      (f) => !(f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf')
    );
    const totalSize = selectedFiles.reduce((acc, f) => acc + f.size, 0);
    return { validPdfs, invalidFiles, totalSize };
  }, [selectedFiles]);

  const handleUploadJob = async () => {
    if (selectedFiles.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('folderName', folderName || 'Certificate_Batch');
      selectedFiles.forEach((f) => form.append('certificates', f, f.name));
      if (csvFile) {
        form.append('metadataCsv', csvFile);
      }
      if (Object.keys(manualMeta).length > 0) {
        form.append('metadataJson', JSON.stringify(manualMeta));
      }

      const res = await apiRequest<{ job: ProcessingJob; csvErrors: string[] }>('/api/jobs', {
        method: 'POST',
        body: form,
      });

      setSearchParams({ jobId: res.job.id });
      await loadJob(res.job.id);
      setSelectedFiles([]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const handleStartProcessing = async () => {
    if (!job) return;
    setActionBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/jobs/${job.id}/start`, { method: 'POST' });
      await loadJob(job.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancelProcessing = async () => {
    if (!job) return;
    setActionBusy(true);
    try {
      await apiRequest(`/api/jobs/${job.id}/cancel`, { method: 'POST' });
      await loadJob(job.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setActionBusy(false);
    }
  };

  const handleRetryProcessing = async () => {
    if (!job) return;
    setActionBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/jobs/${job.id}/retry`, { method: 'POST' });
      await loadJob(job.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSignBatchRegistration = async (
    item: PreparedTxPayload['pendingRegistrations'][number]
  ) => {
    if (!preparedTx || !job) return;
    setSigningBatchId(item.batchId);
    setError(null);
    try {
      const { contract } = await getContractWithSigner(
        preparedTx.contractAddress,
        preparedTx.abi,
        preparedTx.chainId,
        item.expectedIssuerWallet
      );
      const tx = await contract.registerBatch(
        item.onChainBatchId,
        item.merkleRoot,
        item.parentHashes,
        item.phdagNodeHash,
        BigInt(item.certificateCount),
        BigInt(item.phdagTimestamp),
        BigInt(item.algorithmVersion)
      );

      await apiRequest('/api/blockchain/confirm', {
        method: 'POST',
        body: JSON.stringify({
          jobId: job.id,
          batchId: item.batchId,
          txHash: tx.hash,
          phase: 'BATCH_REGISTRATION',
        }),
      });
      await loadJob(job.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSigningBatchId(null);
    }
  };

  const handleSignFinalAnchor = async (
    item: PreparedTxPayload['pendingFinalAnchors'][number]
  ) => {
    if (!preparedTx || !job) return;
    setSigningBatchId(item.batchId);
    setError(null);
    try {
      const { contract } = await getContractWithSigner(
        preparedTx.contractAddress,
        preparedTx.abi,
        preparedTx.chainId,
        item.expectedIssuerWallet
      );
      const tx = await contract.commitBatchFinalHashes(
        item.onChainBatchId,
        item.processedMerkleRoot
      );

      await apiRequest('/api/blockchain/confirm', {
        method: 'POST',
        body: JSON.stringify({
          jobId: job.id,
          batchId: item.batchId,
          txHash: tx.hash,
          phase: 'FINAL_DOCUMENT_ANCHOR',
        }),
      });
      await loadJob(job.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSigningBatchId(null);
    }
  };

  const progressPct = useMemo(() => {
    if (!job || job.validFiles === 0) return 0;
    if (job.status === 'COMPLETED') return 100;
    const completedStages = PIPELINE_STAGES.filter(
      (s) => job.stageTimings?.[s.key]?.status === 'COMPLETED'
    ).length;
    return Math.round((completedStages / PIPELINE_STAGES.length) * 100);
  }, [job]);

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (stageFilter !== 'ALL' && ev.stage !== stageFilter) return false;
      if (
        certFilter.trim() &&
        !(ev.certificateId || '').toLowerCase().includes(certFilter.toLowerCase()) &&
        !ev.message.toLowerCase().includes(certFilter.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [events, stageFilter, certFilter]);

  return (
    <div className={`w-full flex flex-col ${!job ? 'min-h-[calc(100vh-7.5rem)] justify-between gap-6' : 'space-y-6'}`}>
      <div className="space-y-5 flex-1 flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold text-navy-900">Register Certificates</h1>
        {job && (
          <button
            onClick={() => {
              setJob(null);
              setEvents([]);
              setSearchParams({});
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            + New Folder Upload
          </button>
        )}
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-start gap-2">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Folder Upload Interface */}
      {!job && (
        <div className="flex-1 bg-white rounded-2xl border border-slate-200 shadow-sm p-6 lg:p-8 flex flex-col justify-between gap-6">
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleFilesSelected(e.dataTransfer.files);
            }}
            className={`border-2 border-dashed border-slate-300 hover:border-blue-500 rounded-xl p-8 lg:p-12 text-center bg-slate-50/60 transition flex flex-col items-center justify-center ${
              selectedFiles.length === 0 ? 'flex-1 min-h-[340px]' : ''
            }`}
          >
            <div className="p-4 rounded-2xl bg-navy-50 text-navy-800 mb-4">
              <FolderOpen className="w-12 h-12" />
            </div>
            <h2 className="text-lg font-semibold text-navy-900">
              Drop Certificate Folder or PDFs
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              PDFs and optional metadata CSV. Processing begins only when you click Start Processing.
            </p>

            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-navy-900 hover:bg-navy-800 text-white text-sm font-semibold shadow-sm"
              >
                <FolderOpen className="w-4 h-4" />
                Select Certificate Folder
              </button>
              <button
                type="button"
                onClick={() => filesInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium"
              >
                <Upload className="w-4 h-4" />
                Multiple PDF Fallback
              </button>
              <button
                type="button"
                onClick={() => csvInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-sm font-medium"
              >
                <FileSpreadsheet className="w-4 h-4" />
                {csvFile ? `CSV: ${csvFile.name}` : 'Attach Metadata CSV (Optional)'}
              </button>
            </div>

            <input
              ref={folderInputRef}
              type="file"
              className="hidden"
              multiple
              {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
              onChange={(e) => handleFilesSelected(e.target.files)}
            />
            <input
              ref={filesInputRef}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              className="hidden"
              onChange={(e) => handleFilesSelected(e.target.files)}
            />
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => setCsvFile(e.target.files?.[0] ?? null)}
            />
          </div>

          {selectedFiles.length > 0 && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">Folder Name</div>
                  <div className="text-sm font-semibold text-navy-900 truncate">{folderName}</div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">Detected Files</div>
                  <div className="text-sm font-semibold text-navy-900">{selectedFiles.length}</div>
                </div>
                <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200">
                  <div className="text-[11px] text-emerald-700">Valid PDF Files</div>
                  <div className="text-sm font-semibold text-emerald-800">
                    {clientFileSummary.validPdfs.length}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-red-50 border border-red-200">
                  <div className="text-[11px] text-red-700">Invalid Extensions</div>
                  <div className="text-sm font-semibold text-red-800">
                    {clientFileSummary.invalidFiles.length}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">Total Upload Size</div>
                  <div className="text-sm font-semibold text-navy-900">
                    {(clientFileSummary.totalSize / (1024 * 1024)).toFixed(2)} MB
                  </div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 flex items-center justify-between text-xs font-semibold text-slate-700">
                  <span>Selected Certificates &amp; Optional Manual Metadata</span>
                  <button
                    type="button"
                    onClick={() => setSelectedFiles([])}
                    className="text-red-600 hover:underline"
                  >
                    Clear All
                  </button>
                </div>
                <div className="flex-1 min-h-[240px] max-h-[420px] overflow-y-auto divide-y divide-slate-100">
                  {selectedFiles.map((file, idx) => {
                    const key = file.name.toLowerCase();
                    const meta = manualMeta[key] || {
                      studentName: '',
                      certificateNumber: '',
                      course: '',
                      issueDate: '',
                    };
                    const isPdf = file.name.toLowerCase().endsWith('.pdf');
                    return (
                      <div
                        key={`${file.name}-${idx}`}
                        className="px-4 py-2.5 flex flex-wrap items-center gap-3 text-xs"
                      >
                        <div className="min-w-[180px] flex-1">
                          <span className="font-medium text-navy-900">{file.name}</span>
                          <span className="ml-2 text-slate-400">
                            {(file.size / 1024).toFixed(1)} KB
                          </span>
                          {!isPdf && (
                            <span className="ml-2 text-red-600 font-semibold">Unsupported</span>
                          )}
                        </div>
                        {!csvFile && isPdf && (
                          <div className="flex flex-wrap gap-2">
                            <input
                              placeholder="Student Name"
                              value={meta.studentName}
                              onChange={(e) =>
                                setManualMeta((p) => ({
                                  ...p,
                                  [key]: { ...meta, studentName: e.target.value },
                                }))
                              }
                              className="px-2 py-1 border border-slate-200 rounded w-32"
                            />
                            <input
                              placeholder="Cert #"
                              value={meta.certificateNumber}
                              onChange={(e) =>
                                setManualMeta((p) => ({
                                  ...p,
                                  [key]: { ...meta, certificateNumber: e.target.value },
                                }))
                              }
                              className="px-2 py-1 border border-slate-200 rounded w-24"
                            />
                            <input
                              placeholder="Course"
                              value={meta.course}
                              onChange={(e) =>
                                setManualMeta((p) => ({
                                  ...p,
                                  [key]: { ...meta, course: e.target.value },
                                }))
                              }
                              className="px-2 py-1 border border-slate-200 rounded w-28"
                            />
                            <input
                              type="date"
                              value={meta.issueDate}
                              onChange={(e) =>
                                setManualMeta((p) => ({
                                  ...p,
                                  [key]: { ...meta, issueDate: e.target.value },
                                }))
                              }
                              className="px-2 py-1 border border-slate-200 rounded"
                            />
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedFiles((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="p-1 text-slate-400 hover:text-red-600"
                          title="Remove file"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  disabled={uploading || clientFileSummary.validPdfs.length === 0}
                  onClick={handleUploadJob}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-50"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Uploading &amp; Validating...
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      Upload &amp; Validate Folder
                    </>
                  )}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Live Processing Dashboard */}
      {job && (
        <div className="space-y-6">
          {/* Top Pipeline Summary Card */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
              <div>
                <div className="flex items-center gap-3">
                  <h2 className="text-lg font-bold text-navy-900">{job.uploadedFolderName}</h2>
                  <StatusBadge status={job.status} />
                </div>
                <p className="text-xs text-slate-500 font-mono mt-1">Job ID: {job.id}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {job.status === 'CREATED' && (
                  <button
                    onClick={handleStartProcessing}
                    disabled={actionBusy || job.validFiles === 0}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold disabled:opacity-50"
                  >
                    <Play className="w-4 h-4" />
                    Start Processing
                  </button>
                )}
                {(job.status === 'RUNNING' ||
                  job.status === 'WAITING_WALLET_APPROVAL' ||
                  job.status === 'CREATED') && (
                  <button
                    onClick={handleCancelProcessing}
                    disabled={actionBusy}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-sm font-medium"
                  >
                    <XCircle className="w-4 h-4" />
                    Cancel Processing
                  </button>
                )}
                {job.status === 'FAILED' && (
                  <button
                    onClick={handleRetryProcessing}
                    disabled={actionBusy}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
                  >
                    <RotateCcw className="w-4 h-4" />
                    Retry From Checkpoint
                  </button>
                )}
                <button
                  onClick={() =>
                    downloadAuthorizedFile(
                      `/api/jobs/${job.id}/report`,
                      `processing-report-${job.id}.json`
                    )
                  }
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium"
                >
                  <Download className="w-4 h-4" />
                  Download Report
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-5">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-xs text-slate-500">Total Certificates</div>
                <div className="text-xl font-bold text-navy-900">{job.validFiles}</div>
              </div>
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200">
                <div className="text-xs text-emerald-700">Completed</div>
                <div className="text-xl font-bold text-emerald-800">{job.processedFiles}</div>
              </div>
              <div className="p-3 rounded-lg bg-red-50 border border-red-200">
                <div className="text-xs text-red-700">Failed / Rejected</div>
                <div className="text-xl font-bold text-red-800">
                  {job.failedFiles + job.invalidFiles + job.duplicateFiles}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-xs text-slate-500">Remaining</div>
                <div className="text-xl font-bold text-navy-900">
                  {Math.max(0, job.validFiles - job.processedFiles)}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-blue-50 border border-blue-200">
                <div className="text-xs text-blue-700">Overall Progress</div>
                <div className="text-xl font-bold text-blue-800">{progressPct}%</div>
              </div>
            </div>

            <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  job.status === 'FAILED'
                    ? 'bg-red-500'
                    : job.status === 'COMPLETED'
                      ? 'bg-emerald-500'
                      : 'bg-blue-600'
                }`}
                style={{ width: `${progressPct}%` }}
              />
            </div>

            {job.errorMessage && (
              <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                <strong>Error:</strong> {job.errorMessage}
              </div>
            )}
          </div>

          {/* MetaMask Wallet Approval Action Panel */}
          {job.status === 'WAITING_WALLET_APPROVAL' && preparedTx && (
            <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-6 space-y-4">
              <div className="flex items-center gap-3">
                <Wallet className="w-6 h-6 text-amber-700" />
                <div>
                  <h3 className="text-base font-bold text-amber-950">
                    MetaMask Issuer Approval Required
                  </h3>
                  <p className="text-xs text-amber-800">
                    Sign the Ethereum transaction(s) directly in MetaMask. The backend never holds
                    your private key and validates receipts directly from Ethereum.
                  </p>
                </div>
              </div>

              {preparedTx.pendingRegistrations.map((reg) => (
                <div
                  key={reg.batchId}
                  className="bg-white rounded-xl border border-amber-200 p-4 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="space-y-1 text-xs min-w-0 flex-1">
                    <div className="font-bold text-navy-900">
                      Phase A · Register Batch #{reg.batchNumber} ({reg.certificateCount} certificates)
                    </div>
                    <div className="font-mono text-slate-600 break-all">
                      Merkle Root: {reg.merkleRoot}
                    </div>
                    <div className="font-mono text-slate-600 break-all">
                      PHDAG Node: {reg.phdagNodeHash} (Parents: {reg.parentHashes.length || 'GENESIS'})
                    </div>
                  </div>
                  <button
                    disabled={signingBatchId === reg.batchId}
                    onClick={() => handleSignBatchRegistration(reg)}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold disabled:opacity-50"
                  >
                    {signingBatchId === reg.batchId ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Confirming...
                      </>
                    ) : (
                      <>
                        <Wallet className="w-4 h-4" />
                        Approve Batch #{reg.batchNumber} in MetaMask
                      </>
                    )}
                  </button>
                </div>
              ))}

              {preparedTx.pendingFinalAnchors.map((fin) => (
                <div
                  key={fin.batchId}
                  className="bg-white rounded-xl border border-amber-200 p-4 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="space-y-1 text-xs min-w-0 flex-1">
                    <div className="font-bold text-navy-900">
                      Phase B · Anchor Final QR-Embedded PDFs for Batch #{fin.batchNumber}
                    </div>
                    <div className="font-mono text-slate-600 break-all">
                      Processed Document Merkle Root: {fin.processedMerkleRoot}
                    </div>
                  </div>
                  <button
                    disabled={signingBatchId === fin.batchId}
                    onClick={() => handleSignFinalAnchor(fin)}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold disabled:opacity-50"
                  >
                    {signingBatchId === fin.batchId ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Confirming...
                      </>
                    ) : (
                      <>
                        <Wallet className="w-4 h-4" />
                        Anchor Final PDFs (Batch #{fin.batchNumber})
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Pipeline Stages + Live Activity Console */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Pipeline Checklist */}
            <div className="lg:col-span-5 lg:h-[660px] bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex flex-col">
              <div className="flex items-center justify-between mb-3 shrink-0">
                <h3 className="text-sm font-semibold text-navy-900">Processing Pipeline Stages</h3>
                <button
                  onClick={() => loadJob(job.id)}
                  className="text-xs text-slate-500 hover:text-navy-900 inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Refresh
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-1">
                {PIPELINE_STAGES.map((stage) => {
                  const timing = job.stageTimings?.[stage.key];
                  const st = timing?.status || 'PENDING';
                  return (
                    <div
                      key={stage.key}
                      className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-100 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {st === 'COMPLETED' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : st === 'FAILED' ? (
                          <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                        ) : st === 'RUNNING' ||
                          st === 'WAITING_WALLET_APPROVAL' ||
                          st === 'WAITING_BLOCKCHAIN_CONFIRMATION' ? (
                          <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
                        ) : (
                          <Clock className="w-4 h-4 text-slate-400 shrink-0" />
                        )}
                        <span className="font-medium text-navy-900 truncate">{stage.label}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {timing?.completedAt && (
                          <span className="hidden xl:inline text-[10px] text-slate-400 tabular-nums">
                            {timing.durationMs ?? 0} ms
                          </span>
                        )}
                        <StatusBadge status={st} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Live Processing Logs Console */}
            <div className="lg:col-span-7 h-[480px] lg:h-[660px] bg-navy-950 text-slate-100 rounded-2xl border border-navy-800 shadow-sm flex flex-col overflow-hidden">
              <div className="px-4 py-3 border-b border-navy-800 flex flex-wrap items-center justify-between gap-2 bg-navy-900 shrink-0">
                <span className="text-xs font-semibold tracking-wide uppercase text-blue-300">
                  Activity Log ({filteredEvents.length})
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={stageFilter}
                    onChange={(e) => setStageFilter(e.target.value)}
                    className="bg-navy-800 text-xs text-slate-200 border border-navy-700 rounded px-2 py-1"
                  >
                    <option value="ALL">All Stages</option>
                    {PIPELINE_STAGES.map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={certFilter}
                    onChange={(e) => setCertFilter(e.target.value)}
                    placeholder="Filter log..."
                    className="bg-navy-800 text-xs text-slate-200 border border-navy-700 rounded px-2 py-1 w-32"
                  />
                  <button
                    onClick={() => setAutoScroll((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-navy-800 hover:bg-navy-700 text-xs"
                  >
                    {autoScroll ? (
                      <>
                        <Pause className="w-3 h-3" /> Pause
                      </>
                    ) : (
                      <>
                        <Play className="w-3 h-3" /> Follow
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div
                ref={consoleBodyRef}
                className="flex-1 min-h-0 p-4 font-mono text-xs space-y-1.5 overflow-y-auto overflow-x-hidden"
              >
                {filteredEvents.length === 0 ? (
                  <div className="text-slate-400">Waiting for processing events...</div>
                ) : (
                  filteredEvents.map((ev) => {
                    const expanded = Boolean(expandedEventIds[ev.id]);
                    const hasDetails = ev.details && Object.keys(ev.details).length > 0;
                    return (
                      <div key={ev.id} className="border-b border-navy-900/80 pb-1.5">
                        <div
                          onClick={() =>
                            hasDetails &&
                            setExpandedEventIds((p) => ({ ...p, [ev.id]: !p[ev.id] }))
                          }
                          className={`flex items-start gap-2 min-w-0 ${hasDetails ? 'cursor-pointer hover:bg-navy-900/50 rounded px-1' : ''}`}
                        >
                          <span className="text-slate-500 shrink-0 tabular-nums">
                            [{new Date(ev.timestamp).toLocaleTimeString()}]
                          </span>
                          <span
                            className={`shrink-0 font-semibold ${
                              ev.status === 'FAILED'
                                ? 'text-red-400'
                                : ev.status === 'WAITING_WALLET_APPROVAL'
                                  ? 'text-amber-300'
                                  : 'text-emerald-400'
                            }`}
                          >
                            {ev.stage}
                          </span>
                          <span className="text-slate-200 min-w-0 flex-1 [overflow-wrap:anywhere]">
                            {ev.message}
                          </span>
                          {hasDetails &&
                            (expanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                            ))}
                        </div>
                        {expanded && hasDetails && (
                          <pre className="mt-1 ml-6 p-2 rounded bg-navy-900 text-[11px] text-blue-200 whitespace-pre-wrap break-all">
                            {JSON.stringify(ev.details, null, 2)}
                          </pre>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Research Quick Links if Batches Exist */}
          {job.batches && job.batches.length > 0 && (
            <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-600">
                Adaptive batching generated <strong>{job.batches.length}</strong> batch(es): [
                {job.batches.map((b) => b.certificateCount).join(', ')}]
              </div>
              <div className="flex flex-wrap gap-2">
                <Link
                  to={`/research/batching?jobId=${job.id}`}
                  className="px-3 py-1.5 rounded-lg bg-blue-50 text-blue-700 text-xs font-medium hover:bg-blue-100"
                >
                  Inspect Adaptive Batching &rarr;
                </Link>
                <Link
                  to={`/research/merkle?batchId=${job.batches[0].id}`}
                  className="px-3 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-medium hover:bg-indigo-100"
                >
                  Explore Merkle Tree &rarr;
                </Link>
                <Link
                  to="/research/phdag"
                  className="px-3 py-1.5 rounded-lg bg-violet-50 text-violet-700 text-xs font-medium hover:bg-violet-100"
                >
                  Open PHDAG Explorer &rarr;
                </Link>
              </div>
            </div>
          )}

          {/* Live Certificate Progress Table */}
          {job.certificates && job.certificates.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-navy-900">
                  Live Certificate Progress Table ({job.certificates.length})
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 uppercase border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3">Certificate</th>
                      <th className="px-4 py-3">SHA-256 Hash</th>
                      <th className="px-4 py-3">Batch</th>
                      <th className="px-4 py-3">QR</th>
                      <th className="px-4 py-3">Drive</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {job.certificates.map((cert) => {
                      const batchNum = job.batches?.find((b) => b.id === cert.batchId)?.batchNumber;
                      return (
                        <tr key={cert.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <div className="font-semibold text-navy-900">
                              {cert.originalFilename}
                            </div>
                            <div className="text-[11px] font-mono text-slate-500">{cert.id}</div>
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-600">
                            {cert.originalHash.slice(0, 12)}...
                          </td>
                          <td className="px-4 py-3">
                            {batchNum ? `Batch ${batchNum}` : 'Pending'}
                          </td>
                          <td className="px-4 py-3">
                            {cert.processedHash ? (
                              <span className="text-emerald-700 font-medium">
                                Done{cert.qrOverlapWarning ? ' (Shielded)' : ''}
                              </span>
                            ) : (
                              <span className="text-slate-400">Pending</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <StatusBadge status={cert.driveUploadStatus} />
                          </td>
                          <td className="px-4 py-3">
                            <StatusBadge status={cert.status} />
                          </td>
                          <td className="px-4 py-3 text-right">
                            {cert.processedHash && (
                              <button
                                onClick={() =>
                                  downloadAuthorizedFile(
                                    `/api/certificates/${cert.id}/download`,
                                    cert.processedFilename || `${cert.id}_Verified.pdf`
                                  )
                                }
                                className="inline-flex items-center gap-1 text-blue-600 hover:underline font-medium"
                              >
                                <Download className="w-3.5 h-3.5" /> PDF
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Rejected / Duplicate Files */}
          {job.rejectedFiles && job.rejectedFiles.length > 0 && (
            <div className="bg-white rounded-xl border border-red-200 p-4">
              <h4 className="text-xs font-semibold text-red-800 uppercase mb-2">
                Rejected / Duplicate Files ({job.rejectedFiles.length})
              </h4>
              <ul className="space-y-1 text-xs text-red-700">
                {job.rejectedFiles.map((r) => (
                  <li key={r.id}>
                    <strong>{r.originalFilename}</strong> ({r.category}): {r.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      </div>
    </div>
  );
};
