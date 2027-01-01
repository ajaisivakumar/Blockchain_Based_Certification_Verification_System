import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Cpu, Sliders } from 'lucide-react';
import { apiRequest } from '../services/api';
import { FIXED_CHART_TOOLTIP_PROPS } from '../components/chartTooltipProps';
import { BatchOptimizationResult, ProcessingJob } from '../types';

export const AdaptiveBatchingPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const initialJobId = searchParams.get('jobId') || '';

  const [jobs, setJobs] = useState<ProcessingJob[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string>(initialJobId);
  const [jobDetail, setJobDetail] = useState<ProcessingJob | null>(null);

  // Interactive simulator parameters
  const [certCount, setCertCount] = useState(50);
  const [minBatch, setMinBatch] = useState(5);
  const [maxBatch, setMaxBatch] = useState(100);
  const [defaultFixed, setDefaultFixed] = useState(10);
  const [wCost, setWCost] = useState(0.5);
  const [wTime, setWTime] = useState(0.3);
  const [wProof, setWProof] = useState(0.2);
  const [simResult, setSimResult] = useState<BatchOptimizationResult | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ jobs: ProcessingJob[] }>('/api/jobs')
      .then((res) => {
        setJobs(res.jobs);
        if (!selectedJobId && res.jobs.length > 0) {
          setSelectedJobId(res.jobs[0].id);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedJobId) return;
    apiRequest<{ job: ProcessingJob }>(`/api/jobs/${selectedJobId}`)
      .then((res) => setJobDetail(res.job))
      .catch((err) => setError((err as Error).message));
  }, [selectedJobId]);

  const runSimulation = async () => {
    setSimLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ optimization: BatchOptimizationResult }>(
        '/api/experiments/simulate-adaptive',
        {
          method: 'POST',
          body: JSON.stringify({
            certificateCount: certCount,
            minBatchSize: minBatch,
            maxBatchSize: maxBatch,
            defaultBatchSize: defaultFixed,
            costWeight: wCost,
            timeWeight: wTime,
            proofWeight: wProof,
          }),
        }
      );
      setSimResult(res.optimization);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSimLoading(false);
    }
  };

  useEffect(() => {
    void runSimulation();
  }, []);

  const activeOpt = jobDetail?.optimizationResult || simResult;
  const activeCertTotal =
    jobDetail?.validFiles ??
    (activeOpt?.selectedBatchSizes.reduce((a, b) => a + b, 0) || certCount);

  const comparisonChartData = useMemo(() => {
    if (!activeOpt) return [];
    const maxLen = Math.max(
      activeOpt.fixedBatchSizes.length,
      activeOpt.selectedBatchSizes.length
    );
    return Array.from({ length: maxLen }, (_, idx) => ({
      batch: `Batch ${idx + 1}`,
      Fixed: activeOpt.fixedBatchSizes[idx] ?? 0,
      Adaptive: activeOpt.selectedBatchSizes[idx] ?? 0,
    }));
  }, [activeOpt]);

  const candidateChartData = useMemo(() => {
    if (!activeOpt) return [];
    return activeOpt.candidateEvaluations.slice(0, 12).map((c) => ({
      name: c.label.replace(' batches', 'b').replace(' batch', 'b'),
      GasK: Math.round(c.estimatedTotalGas / 1000),
      ProofBytes: Math.round(c.averageProofBytes),
      Score: Number((c.objectiveScore * 100).toFixed(1)),
    }));
  }, [activeOpt]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Adaptive Batch Selection Explorer</h1>
          <p className="text-sm text-slate-600">
            Inspect multi-objective batch optimization decisions balancing Ethereum gas cost,
            processing time, and Merkle proof size.
          </p>
        </div>

        {jobs.length > 0 && (
          <select
            value={selectedJobId}
            onChange={(e) => setSelectedJobId(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs font-medium"
          >
            <option value="">Interactive Algorithm Simulator</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                Job: {j.uploadedFolderName} ({j.validFiles} certs)
              </option>
            ))}
          </select>
        )}
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
          {error}
        </div>
      )}

      {/* Configurable Parameter Controls */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-navy-900">
            <Sliders className="w-4 h-4 text-blue-600" />
            Adaptive Optimization Parameter Simulator
          </div>
          <button
            onClick={() => {
              setSelectedJobId('');
              setJobDetail(null);
              void runSimulation();
            }}
            disabled={simLoading}
            className="px-4 py-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-medium"
          >
            {simLoading ? 'Optimizing...' : 'Run Optimization'}
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-slate-600">Certificates (N)</span>
            <input
              type="number"
              min={1}
              max={10000}
              value={certCount}
              onChange={(e) => setCertCount(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-600">Min Batch Size</span>
            <input
              type="number"
              min={1}
              max={200}
              value={minBatch}
              onChange={(e) => setMinBatch(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-600">Max Batch Size</span>
            <input
              type="number"
              min={1}
              max={500}
              value={maxBatch}
              onChange={(e) => setMaxBatch(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-600">Fixed Baseline</span>
            <input
              type="number"
              min={1}
              max={500}
              value={defaultFixed}
              onChange={(e) => setDefaultFixed(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-600">Gas Weight</span>
            <input
              type="number"
              step="0.1"
              min={0}
              max={1}
              value={wCost}
              onChange={(e) => setWCost(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-600">Time Weight</span>
            <input
              type="number"
              step="0.1"
              min={0}
              max={1}
              value={wTime}
              onChange={(e) => setWTime(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-600">Proof Weight</span>
            <input
              type="number"
              step="0.1"
              min={0}
              max={1}
              value={wProof}
              onChange={(e) => setWProof(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
          </label>
        </div>
      </div>

      {activeOpt && (
        <>
          {/* Summary Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Total Certificates</div>
              <div className="text-2xl font-bold text-navy-900 mt-1">{activeCertTotal}</div>
              <div className="text-[11px] text-slate-500 mt-1">
                Min {activeOpt.constraints.minBatchSize} / Max {activeOpt.constraints.maxBatchSize}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Selected Batch Sizes</div>
              <div className="text-lg font-bold text-blue-700 mt-1 font-mono">
                [{activeOpt.selectedBatchSizes.join(', ')}]
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {activeOpt.selectedBatchSizes.length} adaptive batch(es) vs{' '}
                {activeOpt.fixedBatchSizes.length} fixed
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Estimated vs Actual Gas</div>
              <div className="text-xl font-bold text-navy-900 mt-1">
                {activeOpt.estimatedCost.adaptiveTotalGas.toLocaleString()}
              </div>
              <div className="text-[11px] text-emerald-700 mt-1">
                Actual:{' '}
                {activeOpt.actualGasUsed
                  ? Number(activeOpt.actualGasUsed).toLocaleString()
                  : 'Pending tx confirmation'}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Avg Proof &amp; Merkle Time</div>
              <div className="text-xl font-bold text-navy-900 mt-1">
                {activeOpt.estimatedCost.adaptiveAvgProofBytes} bytes
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Merkle build: {activeOpt.merkleConstructionMs ?? 0} ms
              </div>
            </div>
          </div>

          {/* Decision Explanation */}
          <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 text-xs text-navy-900 space-y-1">
            <div className="font-semibold flex items-center gap-2">
              <Cpu className="w-4 h-4 text-blue-600" />
              Optimization Objective &amp; Decision Explanation
            </div>
            <p className="font-mono text-[11px] text-blue-900">
              Minimize J(P) = {activeOpt.inputParameters.costWeight}·normGas +{' '}
              {activeOpt.inputParameters.timeWeight}·normTime +{' '}
              {activeOpt.inputParameters.proofWeight}·normProofSize
            </p>
            <p className="text-slate-700 leading-relaxed">{activeOpt.decisionReason}</p>
          </div>

          {/* Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-navy-900 mb-4">
                Fixed Batching vs Adaptive Batching (Certificates per Batch)
              </h3>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={comparisonChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="batch" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip
                      {...FIXED_CHART_TOOLTIP_PROPS}
                      cursor={{ fill: 'rgba(148, 163, 184, 0.14)' }}
                    />
                    <Legend />
                    <Bar dataKey="Fixed" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Adaptive" fill="#2563eb" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-navy-900 mb-4">
                Candidate Partitions: Gas (k) vs Objective Score
              </h3>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={candidateChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip
                      {...FIXED_CHART_TOOLTIP_PROPS}
                      cursor={{ fill: 'rgba(148, 163, 184, 0.14)' }}
                    />
                    <Legend />
                    <Bar dataKey="GasK" name="Est. Gas (k)" fill="#1c3566" radius={[4, 4, 0, 0]} />
                    <Bar
                      dataKey="ProofBytes"
                      name="Avg Proof (B)"
                      fill="#7c3aed"
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Candidate Evaluations Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 text-sm font-semibold text-navy-900">
              Evaluated Partition Candidates ({activeOpt.candidateEvaluations.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 uppercase border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3">Candidate</th>
                    <th className="px-4 py-3">Batch Sizes</th>
                    <th className="px-4 py-3">Est. Gas</th>
                    <th className="px-4 py-3">Gas / Cert</th>
                    <th className="px-4 py-3">Avg Proof</th>
                    <th className="px-4 py-3">Feasible</th>
                    <th className="px-4 py-3">Objective Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeOpt.candidateEvaluations.map((c, idx) => {
                    const isSelected =
                      c.batchSizes.join(',') === activeOpt.selectedBatchSizes.join(',') &&
                      c.strategy !== 'fixed_baseline';
                    return (
                      <tr
                        key={`${c.label}-${idx}`}
                        className={isSelected ? 'bg-blue-50/70 font-semibold' : 'hover:bg-slate-50'}
                      >
                        <td className="px-4 py-2.5 text-navy-900">
                          {c.label} {isSelected && <span className="text-blue-600">(Selected)</span>}
                        </td>
                        <td className="px-4 py-2.5 font-mono">[{c.batchSizes.join(', ')}]</td>
                        <td className="px-4 py-2.5 font-mono">
                          {c.estimatedTotalGas.toLocaleString()}
                        </td>
                        <td className="px-4 py-2.5 font-mono">{c.estimatedGasPerCert}</td>
                        <td className="px-4 py-2.5">{c.averageProofBytes} B</td>
                        <td className="px-4 py-2.5">
                          {c.feasible ? (
                            <span className="text-emerald-700">Yes</span>
                          ) : (
                            <span className="text-red-600">No</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 font-mono">{c.objectiveScore}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
