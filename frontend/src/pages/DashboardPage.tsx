import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Award,
  CheckCircle2,
  FileCheck2,
  FilePlus2,
  Layers,
  ShieldAlert,
} from 'lucide-react';
import { apiRequest } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { StatusBadge } from '../components/StatusBadge';
import { ProcessingJob } from '../types';

interface DashboardStatsResponse {
  stats: {
    totalCertificates: number;
    completedCertificates: number;
    revokedCertificates: number;
    totalBatches: number;
    confirmedBatches: number;
    totalVerifications: number;
    validVerifications: number;
    totalTransactions: number;
    totalJobs: number;
  };
  recentJobs: ProcessingJob[];
  recentVerifications: Array<{
    id: string;
    result: string;
    verificationDuration: number;
    uploadedFilename: string | null;
    timestamp: string;
    certificate: {
      id: string;
      studentName: string | null;
      certificateNumber: string | null;
      originalFilename: string;
    } | null;
  }>;
}

export const DashboardPage: React.FC = () => {
  const { user } = useAuth();
  const isIssuerOrAdmin = user?.role === 'ISSUER' || user?.role === 'ADMIN';
  const [data, setData] = useState<DashboardStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activityTab, setActivityTab] = useState<'processing' | 'verification'>(
    user?.role === 'VERIFIER' ? 'verification' : 'processing'
  );

  useEffect(() => {
    setActivityTab(user?.role === 'VERIFIER' ? 'verification' : 'processing');
  }, [user?.role]);

  useEffect(() => {
    apiRequest<DashboardStatsResponse>('/api/dashboard/stats')
      .then(setData)
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false));
  }, [user?.id]);

  const stats = data?.stats;

  const summaryItems = isIssuerOrAdmin
    ? [
        {
          label: 'Certificates',
          value: stats?.totalCertificates ?? 0,
          meta: `${stats?.completedCertificates ?? 0} completed · ${stats?.totalJobs ?? 0} jobs`,
          icon: <Award className="w-4 h-4 text-blue-600" />,
        },
        {
          label: 'Anchored Batches',
          value: stats?.totalBatches ?? 0,
          meta: `${stats?.confirmedBatches ?? 0} confirmed · ${stats?.totalTransactions ?? 0} txs`,
          icon: <Layers className="w-4 h-4 text-indigo-600" />,
        },
        {
          label: 'Verifications',
          value: stats?.totalVerifications ?? 0,
          meta: `${stats?.validVerifications ?? 0} valid checks`,
          icon: <CheckCircle2 className="w-4 h-4 text-emerald-600" />,
        },
        {
          label: 'Revoked',
          value: stats?.revokedCertificates ?? 0,
          meta: 'On-chain status',
          icon: <ShieldAlert className="w-4 h-4 text-red-600" />,
        },
      ]
    : [
        {
          label: 'My Verifications',
          value: stats?.totalVerifications ?? 0,
          meta: 'Performed by your account',
          icon: <FileCheck2 className="w-4 h-4 text-blue-600" />,
        },
        {
          label: 'Valid Certificates',
          value: stats?.validVerifications ?? 0,
          meta: 'Verified authentic',
          icon: <CheckCircle2 className="w-4 h-4 text-emerald-600" />,
        },
        {
          label: 'Flagged / Invalid',
          value: Math.max(0, (stats?.totalVerifications ?? 0) - (stats?.validVerifications ?? 0)),
          meta: 'Tampered, revoked, or unregistered',
          icon: <ShieldAlert className="w-4 h-4 text-red-600" />,
        },
      ];

  return (
    <div className="space-y-6 w-full">
      {/* Primary Prominent Actions */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {(user?.role === 'ISSUER' || user?.role === 'ADMIN') && (
          <Link
            to="/register"
            className="group bg-navy-900 hover:bg-navy-800 text-white rounded-2xl p-6 flex items-center justify-between transition shadow-sm"
          >
            <div>
              <h2 className="text-xl font-bold flex items-center gap-2">
                Register Certificates
                <ArrowRight className="w-4 h-4 opacity-70 group-hover:translate-x-1 transition-transform" />
              </h2>
              <p className="text-sm text-navy-200 mt-1">
                Upload PDF certificates and anchor batches on Ethereum.
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-blue-600 group-hover:scale-105 transition shrink-0 ml-4">
              <FilePlus2 className="w-6 h-6" />
            </div>
          </Link>
        )}

        <Link
          to="/verify"
          className={`group bg-white hover:border-blue-400 border border-slate-200 rounded-2xl p-6 flex items-center justify-between transition shadow-sm ${
            user?.role === 'VERIFIER' ? 'md:col-span-2' : ''
          }`}
        >
          <div>
            <h2 className="text-xl font-bold text-navy-900 flex items-center gap-2">
              Verify Certificate
              <ArrowRight className="w-4 h-4 text-slate-400 group-hover:translate-x-1 transition-transform" />
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Check document integrity, Merkle proof, PHDAG, and revocation.
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-emerald-50 text-emerald-700 group-hover:scale-105 transition shrink-0 ml-4">
            <FileCheck2 className="w-6 h-6" />
          </div>
        </Link>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
          Failed to load dashboard statistics: {error}
        </div>
      )}

      {/* Clean Single-Row Overview Metrics */}
      <div
        className={`grid gap-4 ${
          isIssuerOrAdmin ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-1 sm:grid-cols-3'
        }`}
      >
        {summaryItems.map((item) => (
          <div
            key={item.label}
            className="bg-white rounded-xl border border-slate-200 px-5 py-4 shadow-sm flex items-center justify-between"
          >
            <div>
              <div className="text-xs font-medium text-slate-500">{item.label}</div>
              <div className="text-2xl font-bold text-navy-900 mt-0.5">
                {loading ? '—' : item.value.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">{item.meta}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">{item.icon}</div>
          </div>
        ))}
      </div>

      {/* Empty State if zero certificates */}
      {isIssuerOrAdmin && !loading && stats && stats.totalCertificates === 0 && (
        <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center">
          <h3 className="text-base font-semibold text-navy-900">No Certificates Registered Yet</h3>
          <p className="text-sm text-slate-500 mt-1 max-w-lg mx-auto">
            Select <strong>Register Certificates</strong> above to process your first certificate folder.
          </p>
        </div>
      )}

      {/* Single Clean Tabbed Activity Card */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          {isIssuerOrAdmin ? (
            <div className="inline-flex rounded-lg bg-slate-100 p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => setActivityTab('processing')}
                className={`px-3 py-1.5 rounded-md transition ${
                  activityTab === 'processing'
                    ? 'bg-white text-navy-900 shadow-sm'
                    : 'text-slate-600 hover:text-navy-900'
                }`}
              >
                Recent Processing ({data?.recentJobs.length ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setActivityTab('verification')}
                className={`px-3 py-1.5 rounded-md transition ${
                  activityTab === 'verification'
                    ? 'bg-white text-navy-900 shadow-sm'
                    : 'text-slate-600 hover:text-navy-900'
                }`}
              >
                Recent Verifications ({data?.recentVerifications.length ?? 0})
              </button>
            </div>
          ) : (
            <div className="text-sm font-semibold text-navy-900">
              My Recent Verifications ({data?.recentVerifications.length ?? 0})
            </div>
          )}

          <Link
            to={
              isIssuerOrAdmin && activityTab === 'processing'
                ? '/history/processing'
                : '/history/verification'
            }
            className="text-xs font-medium text-blue-600 hover:underline"
          >
            View full history &rarr;
          </Link>
        </div>

        {isIssuerOrAdmin && activityTab === 'processing' ? (
          data && data.recentJobs.length > 0 ? (
            <div className="divide-y divide-slate-100">
              {data.recentJobs.map((job) => (
                <Link
                  key={job.id}
                  to={`/register?jobId=${job.id}`}
                  className="px-5 py-3.5 flex items-center justify-between hover:bg-slate-50 transition"
                >
                  <div>
                    <div className="text-sm font-medium text-navy-900">{job.uploadedFolderName}</div>
                    <div className="text-xs text-slate-500">
                      {job.processedFiles}/{job.validFiles} certificates ·{' '}
                      {new Date(job.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <StatusBadge status={job.status} />
                </Link>
              ))}
            </div>
          ) : (
            <div className="p-8 text-center text-xs text-slate-500">
              No processing jobs recorded yet.
            </div>
          )
        ) : data && data.recentVerifications.length > 0 ? (
          <div className="divide-y divide-slate-100">
            {data.recentVerifications.map((log) => (
              <div key={log.id} className="px-5 py-3.5 flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium text-navy-900">
                    {log.certificate?.id || log.uploadedFilename || 'Uploaded PDF'}
                  </div>
                  <div className="text-xs text-slate-500">
                    {log.verificationDuration} ms · {new Date(log.timestamp).toLocaleString()}
                  </div>
                </div>
                <StatusBadge status={log.result} />
              </div>
            ))}
          </div>
        ) : (
          <div className="p-8 text-center text-xs text-slate-500">
            No certificate verifications recorded yet.
          </div>
        )}
      </div>
    </div>
  );
};
