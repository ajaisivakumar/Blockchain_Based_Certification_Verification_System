import React, { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { apiRequest } from '../services/api';
import { StatusBadge } from '../components/StatusBadge';

interface VerificationLogItem {
  id: string;
  certificateId: string | null;
  uploadedFilename: string | null;
  uploadedHash: string | null;
  result: string;
  verificationDuration: number;
  timestamp: string;
  certificate: {
    id: string;
    studentName: string | null;
    certificateNumber: string | null;
    course: string | null;
    institution: { name: string };
  } | null;
}

export const VerificationHistoryPage: React.FC = () => {
  const [logs, setLogs] = useState<VerificationLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ logs: VerificationLogItem[] }>('/api/verify/history/logs')
      .then((res) => setLogs(res.logs))
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Verification History</h1>
        <p className="text-sm text-slate-600">
          Your personal log of PDF certificate verification checks performed from this account.
        </p>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
          {error}
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <History className="w-4 h-4 text-navy-700" />
          <h2 className="text-sm font-semibold text-navy-900">
            Recorded Verifications ({logs.length})
          </h2>
        </div>

        {loading ? (
          <div className="p-6 text-xs text-slate-500">Loading verification logs...</div>
        ) : logs.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No verification logs recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Certificate / File</th>
                  <th className="px-4 py-3">Uploaded SHA-256</th>
                  <th className="px-4 py-3">Duration</th>
                  <th className="px-4 py-3">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 text-slate-600">
                      {new Date(log.timestamp).toLocaleString()}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-navy-900">
                        {log.certificate?.id || log.uploadedFilename || 'Unknown PDF'}
                      </div>
                      {log.certificate?.studentName && (
                        <div className="text-[11px] text-slate-500">
                          {log.certificate.studentName} · {log.certificate.institution?.name}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600">
                      {log.uploadedHash ? `${log.uploadedHash.slice(0, 14)}...` : '—'}
                    </td>
                    <td className="px-4 py-3">{log.verificationDuration} ms</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={log.result} />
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
