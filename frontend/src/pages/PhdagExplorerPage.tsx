import React, { useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Edge,
  MarkerType,
  Node,
  ReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { CheckCircle2, ExternalLink, Network, ShieldAlert, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../services/api';
import { StatusBadge } from '../components/StatusBadge';
import { PHDAGNodeRecord } from '../types';

interface PhdagValidationResponse {
  valid: boolean;
  topologyType: string;
  validatedNodeCount: number;
  headHashes: string[];
  genesisHashes: string[];
  issues: Array<{ nodeHash: string; batchId: string; code: string; message: string }>;
  summary: string;
  blockchainChecked: boolean;
  blockchainError: string | null;
  verifiedAgainstEthereum: boolean;
}

export const PhdagExplorerPage: React.FC = () => {
  const [nodes, setNodes] = useState<PHDAGNodeRecord[]>([]);
  const [selectedNode, setSelectedNode] = useState<PHDAGNodeRecord | null>(null);
  const [explorerBase, setExplorerBase] = useState('https://sepolia.etherscan.io');
  const [validation, setValidation] = useState<PhdagValidationResponse | null>(null);
  const [validating, setValidating] = useState(false);

  const loadPhdag = async () => {
    const res = await apiRequest<{
      nodes: PHDAGNodeRecord[];
      blockExplorerUrl: string;
    }>('/api/phdag');
    setNodes(res.nodes);
    if (res.blockExplorerUrl) setExplorerBase(res.blockExplorerUrl.replace(/\/+$/, ''));
    if (res.nodes.length > 0 && !selectedNode) {
      setSelectedNode(res.nodes[res.nodes.length - 1]);
    }
  };

  useEffect(() => {
    void loadPhdag();
  }, []);

  const handleValidateHistory = async () => {
    setValidating(true);
    try {
      const report = await apiRequest<PhdagValidationResponse>('/api/phdag/validate', {
        method: 'POST',
      });
      setValidation(report);
      await loadPhdag();
    } finally {
      setValidating(false);
    }
  };

  const { flowNodes, flowEdges } = useMemo(() => {
    if (nodes.length === 0) return { flowNodes: [], flowEdges: [] };

    // Compute topological depth for each node so branching & merging layouts stay clean
    const byHash = new Map(nodes.map((n) => [n.nodeHash.toLowerCase(), n]));
    const depthMap = new Map<string, number>();

    const getDepth = (hash: string, visiting = new Set<string>()): number => {
      const h = hash.toLowerCase();
      if (depthMap.has(h)) return depthMap.get(h)!;
      if (visiting.has(h)) return 0;
      visiting.add(h);
      const node = byHash.get(h);
      if (!node || node.parentHashes.length === 0) {
        depthMap.set(h, 0);
        return 0;
      }
      const maxP = Math.max(...node.parentHashes.map((p) => getDepth(p, visiting)));
      const d = maxP + 1;
      depthMap.set(h, d);
      return d;
    };

    nodes.forEach((n) => getDepth(n.nodeHash));

    const columns = new Map<number, PHDAGNodeRecord[]>();
    nodes.forEach((n) => {
      const d = depthMap.get(n.nodeHash.toLowerCase()) ?? 0;
      const arr = columns.get(d) ?? [];
      arr.push(n);
      columns.set(d, arr);
    });

    const rfNodes: Node[] = [];
    const rfEdges: Edge[] = [];

    for (const [depth, colNodes] of columns.entries()) {
      colNodes.forEach((n, rowIdx) => {
        const isConfirmed = Boolean(n.blockchainTransactionHash);
        const isInvalid = n.validationStatus === 'INVALID';
        const isSelected = selectedNode?.nodeHash === n.nodeHash;

        rfNodes.push({
          id: n.nodeHash,
          position: { x: depth * 280, y: rowIdx * 140 },
          data: {
            label: (
              <div className="text-left">
                <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-navy-900">
                  <span>Batch #{n.batch?.batchNumber ?? '?'}</span>
                  {n.isHead && (
                    <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white text-[9px]">
                      HEAD
                    </span>
                  )}
                </div>
                <div className="font-mono text-[10px] text-slate-600 mt-0.5">
                  Node: {n.nodeHash.slice(0, 12)}...
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  {n.certificateCount} certs ·{' '}
                  {isInvalid ? 'Invalid' : isConfirmed ? 'Confirmed' : 'Pending'}
                </div>
              </div>
            ),
          },
          style: {
            width: 220,
            borderRadius: 12,
            padding: 10,
            backgroundColor: isInvalid
              ? '#fef2f2'
              : isConfirmed
                ? '#ecfdf5'
                : '#fffbeb',
            border: `2px solid ${
              isSelected
                ? '#2563eb'
                : isInvalid
                  ? '#ef4444'
                  : isConfirmed
                    ? '#10b981'
                    : '#f59e0b'
            }`,
          },
        });

        n.parentHashes.forEach((pHash) => {
          rfEdges.push({
            id: `${pHash}->${n.nodeHash}`,
            source: pHash.toLowerCase(),
            target: n.nodeHash,
            animated: isConfirmed,
            markerEnd: { type: MarkerType.ArrowClosed, color: '#1c3566' },
            style: { stroke: '#1c3566', strokeWidth: 2 },
          });
        });
      });
    }

    return { flowNodes: rfNodes, flowEdges: rfEdges };
  }, [nodes, selectedNode]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold text-navy-900">PHDAG Network Explorer</h1>
        <button
          onClick={handleValidateHistory}
          disabled={validating || nodes.length === 0}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-sm font-semibold disabled:opacity-50"
        >
          <ShieldCheck className="w-4 h-4" />
          {validating ? 'Validating Against Ethereum...' : 'Validate History'}
        </button>
      </div>

      {validation && (
        <div
          className={`p-4 rounded-xl border text-xs space-y-1 ${
            validation.verifiedAgainstEthereum
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-amber-50 border-amber-300 text-amber-900'
          }`}
        >
          <div className="font-bold flex items-center gap-2">
            {validation.verifiedAgainstEthereum ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-amber-600" />
            )}
            <span>
              {validation.verifiedAgainstEthereum
                ? 'PHDAG History Verified Against Ethereum'
                : validation.blockchainChecked
                  ? 'PHDAG Integrity Check Failed'
                  : 'Off-Chain Structure Checked (Ethereum RPC Unavailable)'}
            </span>
          </div>
          <p>{validation.summary}</p>
          {validation.blockchainError && (
            <p className="text-red-700 font-medium">Blockchain note: {validation.blockchainError}</p>
          )}
          {validation.issues.length > 0 && (
            <ul className="list-disc pl-5 text-red-700 mt-1">
              {validation.issues.map((issue, idx) => (
                <li key={idx}>
                  [{issue.code}] {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {nodes.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
          No PHDAG nodes recorded yet. Register certificate batches to build the PHDAG graph.
        </div>
      ) : (
        <div className="space-y-6 w-full">
          <div className="w-full bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 font-semibold text-navy-900">
                <Network className="w-4 h-4 text-violet-600" />
                PHDAG Graph ({nodes.length} node(s))
              </div>
              <div className="flex gap-3 text-[11px]">
                <span className="text-emerald-700 font-medium">● Confirmed</span>
                <span className="text-amber-700 font-medium">● Pending</span>
                <span className="text-red-700 font-medium">● Invalid</span>
              </div>
            </div>
            <div className="h-[55vh] min-h-[420px] w-full bg-slate-50">
              <ReactFlow
                nodes={flowNodes}
                edges={flowEdges}
                nodesDraggable={false}
                nodesConnectable={false}
                onNodeClick={(_e, rfNode) => {
                  const found = nodes.find((x) => x.nodeHash === rfNode.id);
                  if (found) setSelectedNode(found);
                }}
                fitView
                fitViewOptions={{ padding: 0.25 }}
              >
                <Background />
                <Controls />
              </ReactFlow>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-navy-900">Selected PHDAG Node</h3>
              {selectedNode && (
                <StatusBadge
                  status={
                    selectedNode.validationStatus === 'INVALID'
                      ? 'INVALID'
                      : selectedNode.blockchainTransactionHash
                        ? 'CONFIRMED'
                        : 'PENDING'
                  }
                />
              )}
            </div>

            {selectedNode ? (
              <div className="space-y-2.5">
                <div>
                  <div className="text-slate-500">Batch ID</div>
                  <div className="font-semibold text-navy-900">
                    Batch #{selectedNode.batch?.batchNumber} ({selectedNode.certificateCount} certs)
                  </div>
                  <div className="font-mono text-[10px] text-slate-500 break-all">
                    {selectedNode.batch?.onChainBatchId}
                  </div>
                </div>

                <div>
                  <div className="text-slate-500">PHDAG Node Hash</div>
                  <div className="font-mono text-[11px] bg-slate-50 p-2 rounded border border-slate-200 break-all">
                    {selectedNode.nodeHash}
                  </div>
                </div>

                <div>
                  <div className="text-slate-500">Parent Hash(es)</div>
                  {selectedNode.parentHashes.length === 0 ? (
                    <div className="font-mono text-[11px] text-blue-700 font-semibold">
                      NULL (Genesis Node)
                    </div>
                  ) : (
                    selectedNode.parentHashes.map((p) => (
                      <div
                        key={p}
                        className="font-mono text-[11px] bg-slate-50 p-2 rounded border border-slate-200 break-all mt-1"
                      >
                        {p}
                      </div>
                    ))
                  )}
                </div>

                <div>
                  <div className="text-slate-500">Merkle Root</div>
                  <div className="font-mono text-[11px] bg-slate-50 p-2 rounded border border-slate-200 break-all">
                    {selectedNode.merkleRoot}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="text-slate-500">Block Number</div>
                    <div className="font-semibold">{selectedNode.blockNumber ?? 'Pending'}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Timestamp</div>
                    <div className="font-semibold">
                      {new Date(Number(selectedNode.timestamp) * 1000).toLocaleString()}
                    </div>
                  </div>
                </div>

                {selectedNode.blockchainTransactionHash && (
                  <div>
                    <div className="text-slate-500">Blockchain Transaction</div>
                    <div className="font-mono text-[11px] break-all">
                      {selectedNode.blockchainTransactionHash}
                    </div>
                    <a
                      href={`${explorerBase}/tx/${selectedNode.blockchainTransactionHash}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-blue-600 hover:underline mt-1 font-medium"
                    >
                      View on Sepolia Block Explorer <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-slate-500">Click a PHDAG node on the graph to inspect it.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
