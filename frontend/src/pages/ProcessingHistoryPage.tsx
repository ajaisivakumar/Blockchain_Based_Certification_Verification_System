import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, ArrowRight, Ban, Download, Search } from 'lucide-react';
import { apiRequest, downloadAuthorizedFile } from '../services/api';
import { getContractWithSigner } from '../services/web3';
import { useAuth } from '../context/AuthContext';
import { StatusBadge } from '../components/StatusBadge';
import { CertificateRecord, ProcessingJob } from '../types';

export const ProcessingHistoryPage: React.FC = () => {
  const { user } = useAuth();
  const [jobs, setJobs] = useState<ProcessingJob[]>([]);
  const [certs, setCerts] = useState<CertificateRecord[]>([]);
  const [search, setSearch] = useState('');
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = async () => {
    setLoading(true);
    try {
      const [jobsRes, certsRes] = await Promise.all([
        apiRequest<{ jobs: ProcessingJob[] }>('/api/jobs'),
        apiRequest<{ certificates: CertificateRecord[] }>(
          `/api/certificates${search ? `?search=${encodeURIComponent(search)}` : ''}`
        ),
      ]);
      setJobs(jobsRes.jobs);
      setCerts(certsRes.certificates);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const handleRevoke = async (cert: CertificateRecord) => {
    if (!cert.batch?.onChainBatchId || !cert.merkleLeaf) {
      setError('Certificate must be anchored on Ethereum before revocation.');
      return;
    }
    const reason = window.prompt(`Enter revocation reason for ${cert.id}:`, 'Administrative revocation');
    if (!reason || reason.trim().length < 3) return;

    setRevokingId(cert.id);
    setError(null);
    try {
      const cfg = await apiRequest<{
        contractAddress: string;
        chainId: number;
        abi: unknown[];
      }>('/api/blockchain/config');

      const { contract } = await getContractWithSigner(
        cfg.contractAddress,
        cfg.abi,
        cfg.chainId
      );

      const tx = await contract.revokeCertificate(
        cert.batch.onChainBatchId,
        cert.merkleLeaf,
        reason.trim()
      );

      await apiRequest(`/api/certificates/${cert.id}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ txHash: tx.hash, reason: reason.trim() }),
      });

      await loadData();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Processing History &amp; Issued Certificates</h1>
        <p className="text-sm text-slate-600">
          Inspect historical folder processing jobs, download Drive-archived PDFs, or revoke issued certificates on Ethereum.
        </p>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
          {error}
        </div>
      )}

      {/* Processing Jobs Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <Activity className="w-4 h-4 text-navy-700" />
          <h2 className="text-sm font-semibold text-navy-900">Processing Jobs ({jobs.length})</h2>
        </div>
        {loading ? (
          <div className="p-6 text-xs text-slate-500">Loading jobs...</div>
        ) : jobs.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No processing jobs recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Folder</th>
                  <th className="px-4 py-3">Valid / Total</th>
                  <th className="px-4 py-3">Batches</th>
                  <th className="px-4 py-3">Stage</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {jobs.map((j) => (
                  <tr key={j.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-navy-900">{j.uploadedFolderName}</div>
                      <div className="text-[11px] font-mono text-slate-400">{j.id}</div>
                    </td>
                    <td className="px-4 py-3">
                      {j.processedFiles}/{j.validFiles} (total {j.totalFiles})
                    </td>
                    <td className="px-4 py-3">
                      {j.optimizationResult?.selectedBatchSizes?.join(', ') || '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px]">{j.currentStage}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={j.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        to={`/register?jobId=${j.id}`}
                        className="inline-flex items-center gap-1 text-blue-600 hover:underline font-medium"
                      >
                        Dashboard <ArrowRight className="w-3.5 h-3.5" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Certificates Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-navy-900">
            Registered Certificates ({certs.length})
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadData();
            }}
            className="flex items-center gap-2"
          >
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ID, student, #..."
                className="pl-8 pr-3 py-1.5 border border-slate-300 rounded-lg text-xs"
              />
            </div>
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg bg-navy-900 text-white text-xs font-medium"
            >
              Search
            </button>
          </form>
        </div>
        {certs.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No certificates match your query.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Certificate ID</th>
                  <th className="px-4 py-3">Student / File</th>
                  <th className="px-4 py-3">Batch</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {certs.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-semibold text-navy-900">{c.id}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-navy-900">
                        {c.studentName || c.originalFilename}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {c.certificateNumber ? `#${c.certificateNumber}` : c.originalFilename}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {c.batch ? `Batch #${c.batch.batchNumber}` : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={c.revoked ? 'REVOKED' : c.status} />
                    </td>
                    <td className="px-4 py-3 text-right space-x-3">
                      {c.processedHash && (
                        <button
                          onClick={() =>
                            downloadAuthorizedFile(
                              `/api/certificates/${c.id}/download`,
                              c.processedFilename || `${c.id}_Verified.pdf`
                            )
                          }
                          className="inline-flex items-center gap-1 text-blue-600 hover:underline font-medium"
                        >
                          <Download className="w-3.5 h-3.5" /> PDF
                        </button>
                      )}
                      {(user?.role === 'ISSUER' || user?.role === 'ADMIN') &&
                        !c.revoked &&
                        c.blockchainTransactionHash && (
                          <button
                            disabled={revokingId === c.id}
                            onClick={() => handleRevoke(c)}
                            className="inline-flex items-center gap-1 text-red-600 hover:underline font-medium disabled:opacity-50"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            {revokingId === c.id ? 'Revoking...' : 'Revoke'}
                          </button>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
