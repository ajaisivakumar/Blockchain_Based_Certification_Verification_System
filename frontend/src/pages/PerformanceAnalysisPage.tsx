import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, Download, FlaskConical, Loader2, Play } from 'lucide-react';
import { apiRequest, downloadAuthorizedFile } from '../services/api';
import { FIXED_CHART_TOOLTIP_PROPS } from '../components/chartTooltipProps';

interface ApproachMetric {
  approach: string;
  label: string;
  certificateCount: number;
  batchCount: number;
  totalTransactions: number;
  totalGasUsed: number;
  gasMeasurementType: string;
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

interface BenchmarkExperiment {
  id: string;
  certificateCount: number;
  executionMode: string;
  fixedBatchSize: number;
  createdAt: string;
  results: {
    syntheticBenchmark: boolean;
    note: string;
    adaptiveDecisionReason: string;
    approaches: ApproachMetric[];
  };
}

const COUNTS = [10, 50, 100, 500, 1000, 5000, 10000];

export const PerformanceAnalysisPage: React.FC = () => {
  const [selectedCount, setSelectedCount] = useState(500);
  const [fixedBatchSize, setFixedBatchSize] = useState(25);
  const [experiments, setExperiments] = useState<BenchmarkExperiment[]>([]);
  const [activeExperiment, setActiveExperiment] = useState<BenchmarkExperiment | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadExperiments = async () => {
    const res = await apiRequest<{ experiments: BenchmarkExperiment[] }>('/api/experiments');
    setExperiments(res.experiments);
    if (res.experiments.length > 0 && !activeExperiment) {
      setActiveExperiment(res.experiments[0]);
    }
  };

  useEffect(() => {
    void loadExperiments().catch(() => {});
  }, []);

  const handleRun = async (count = selectedCount) => {
    setRunning(true);
    setError(null);
    try {
      const res = await apiRequest<{ experiment: BenchmarkExperiment }>('/api/experiments/run', {
        method: 'POST',
        body: JSON.stringify({ certificateCount: count, fixedBatchSize }),
      });
      setActiveExperiment(res.experiment);
      await loadExperiments();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const handleRunSuite = async () => {
    setRunning(true);
    setError(null);
    try {
      for (const c of COUNTS) {
        const res = await apiRequest<{ experiment: BenchmarkExperiment }>('/api/experiments/run', {
          method: 'POST',
          body: JSON.stringify({ certificateCount: c, fixedBatchSize }),
        });
        setActiveExperiment(res.experiment);
      }
      await loadExperiments();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRunning(false);
    }
  };

  // Multi-scale trend chart across saved experiments
  const scaleTrendData = useMemo(() => {
    const byCount = new Map<number, BenchmarkExperiment>();
    for (const exp of experiments) {
      if (!byCount.has(exp.certificateCount)) {
        byCount.set(exp.certificateCount, exp);
      }
    }
    return Array.from(byCount.values())
      .sort((a, b) => a.certificateCount - b.certificateCount)
      .map((exp) => {
        const a = exp.results.approaches.find((x) => x.approach === 'A_INDIVIDUAL');
        const b = exp.results.approaches.find((x) => x.approach === 'B_FIXED_MERKLE');
        const c = exp.results.approaches.find((x) => x.approach === 'C_ADAPTIVE_MERKLE_PHDAG');
        return {
          count: exp.certificateCount,
          IndividualGas: a?.totalGasUsed ?? 0,
          FixedGas: b?.totalGasUsed ?? 0,
          AdaptivePhdagGas: c?.totalGasUsed ?? 0,
          FixedTx: b?.totalTransactions ?? 0,
          AdaptiveTx: c?.totalTransactions ?? 0,
        };
      });
  }, [experiments]);

  const activeBarData = useMemo(() => {
    if (!activeExperiment) return [];
    return activeExperiment.results.approaches.map((a) => ({
      name:
        a.approach === 'A_INDIVIDUAL'
          ? 'A: Individual'
          : a.approach === 'B_FIXED_MERKLE'
            ? 'B: Fixed Merkle'
            : 'C: Adaptive + PHDAG',
      AvgGasPerCert: Math.round(a.averageGasPerCertificate),
      OnChainKB: Number((a.onChainPersistentStorageBytes / 1024).toFixed(2)),
      Transactions: a.totalTransactions,
    }));
  }, [activeExperiment]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Research Performance Evaluation</h1>
          <p className="text-sm text-slate-600">
            Empirical comparison of Approach A (Individual), Approach B (Fixed Merkle Batching), and
            Approach C (Adaptive Merkle Batching + PHDAG).
          </p>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
          {error}
        </div>
      )}

      {/* Synthetic Benchmark Controls */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-navy-900">
            <FlaskConical className="w-4 h-4 text-violet-600" />
            Synthetic Scalability Benchmark Runner (10 – 10,000 Certificates)
          </div>
          <span className="px-2.5 py-1 rounded-full bg-violet-50 border border-violet-200 text-violet-700 text-[11px] font-medium">
            Synthetic SHA-256 Certificates · Calibrated EVM Gas Model (Zero Sepolia Spend)
          </span>
        </div>

        <div className="flex flex-wrap items-end gap-3 text-xs">
          <div>
            <label className="block text-slate-600 mb-1">Certificate Volume</label>
            <select
              value={selectedCount}
              onChange={(e) => setSelectedCount(Number(e.target.value))}
              className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
            >
              {COUNTS.map((c) => (
                <option key={c} value={c}>
                  {c.toLocaleString()} certificates
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-slate-600 mb-1">Fixed Batch Size (Approach B)</label>
            <input
              type="number"
              min={1}
              max={250}
              value={fixedBatchSize}
              onChange={(e) => setFixedBatchSize(Number(e.target.value))}
              className="px-3 py-2 border border-slate-300 rounded-lg w-32"
            />
          </div>
          <button
            disabled={running}
            onClick={() => handleRun(selectedCount)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white font-semibold disabled:opacity-50"
          >
            {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            Run Benchmark
          </button>
          <button
            disabled={running}
            onClick={handleRunSuite}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold disabled:opacity-50"
          >
            Run Full Suite (10 to 10,000)
          </button>
        </div>
      </div>

      {activeExperiment && (
        <>
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-950 space-y-1">
            <div className="font-semibold">Methodology &amp; PHDAG Trade-Off Note</div>
            <p>{activeExperiment.results.note}</p>
          </div>

          {/* Comparison Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-navy-900">
                <BarChart3 className="w-4 h-4 text-blue-600" />
                Experiment Results: {activeExperiment.certificateCount.toLocaleString()} Synthetic
                Certificates
              </div>
              <button
                onClick={() =>
                  downloadAuthorizedFile(
                    `/api/experiments/${activeExperiment.id}/export`,
                    `benchmark-${activeExperiment.certificateCount}-certs.csv`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium"
              >
                <Download className="w-3.5 h-3.5" /> Export CSV
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 uppercase border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3">Approach</th>
                    <th className="px-4 py-3">Batches</th>
                    <th className="px-4 py-3">Tx Count</th>
                    <th className="px-4 py-3">Est. Total Gas</th>
                    <th className="px-4 py-3">Avg Gas/Cert</th>
                    <th className="px-4 py-3">Merkle (ms)</th>
                    <th className="px-4 py-3">PHDAG (ms / Gas)</th>
                    <th className="px-4 py-3">Proof Size</th>
                    <th className="px-4 py-3">On-Chain Storage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeExperiment.results.approaches.map((a) => (
                    <tr key={a.approach} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-semibold text-navy-900">{a.label}</td>
                      <td className="px-4 py-3">{a.batchCount.toLocaleString()}</td>
                      <td className="px-4 py-3">{a.totalTransactions.toLocaleString()}</td>
                      <td className="px-4 py-3 font-mono">{a.totalGasUsed.toLocaleString()}</td>
                      <td className="px-4 py-3 font-mono">
                        {a.averageGasPerCertificate.toLocaleString()}
                      </td>
                      <td className="px-4 py-3">{a.merkleConstructionTimeMs}</td>
                      <td className="px-4 py-3">
                        {a.phdagConstructionTimeMs} ms / +{a.phdagGasOverhead.toLocaleString()} gas
                      </td>
                      <td className="px-4 py-3">{a.merkleProofSizeBytes} B</td>
                      <td className="px-4 py-3">
                        {a.onChainPersistentStorageSlots.toLocaleString()} slots (
                        {(a.onChainPersistentStorageBytes / 1024).toFixed(2)} KB)
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Visual Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-navy-900 mb-4">
                Average Gas per Certificate (Estimated EVM Gas)
              </h3>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={activeBarData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip
                      {...FIXED_CHART_TOOLTIP_PROPS}
                      cursor={{ fill: 'rgba(148, 163, 184, 0.14)' }}
                    />
                    <Legend />
                    <Bar
                      dataKey="AvgGasPerCert"
                      name="Avg Gas / Certificate"
                      fill="#1c3566"
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-navy-900 mb-4">
                Multi-Scale Gas Scaling Across Certificate Volumes
              </h3>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={scaleTrendData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="count" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip
                      {...FIXED_CHART_TOOLTIP_PROPS}
                      cursor={{ stroke: '#94a3b8', strokeDasharray: '3 3' }}
                    />
                    <Legend />
                    <Line
                      type="monotone"
                      dataKey="IndividualGas"
                      name="A: Individual"
                      stroke="#dc2626"
                      strokeWidth={2}
                    />
                    <Line
                      type="monotone"
                      dataKey="FixedGas"
                      name="B: Fixed Merkle"
                      stroke="#64748b"
                      strokeWidth={2}
                    />
                    <Line
                      type="monotone"
                      dataKey="AdaptivePhdagGas"
                      name="C: Adaptive + PHDAG"
                      stroke="#2563eb"
                      strokeWidth={2.5}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
