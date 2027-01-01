import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Background,
  Controls,
  Edge,
  MarkerType,
  Node,
  ReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Check, CheckCircle2, Copy, GitBranch, ShieldCheck, XCircle } from 'lucide-react';
import { apiRequest } from '../services/api';
import { BatchRecord, CertificateRecord } from '../types';

interface MerkleNodeStored {
  nodeId: string;
  level: number;
  index: number;
  hash: string;
  isLeaf: boolean;
  isRoot: boolean;
  isPromoted: boolean;
  certificateId?: string;
  label?: string;
  leftChildId: string | null;
  rightChildId: string | null;
}

interface MerkleTreeResponse {
  batchId: string;
  batchNumber: number;
  onChainBatchId: string;
  merkleRoot: string;
  processedMerkleRoot: string | null;
  merkleTreeData: {
    root: string;
    depth: number;
    leafCount: number;
    constructionTimeMs: number;
    nodes: MerkleNodeStored[];
  } | null;
  certificates: CertificateRecord[];
}

export const MerkleTreeExplorerPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialBatchId = searchParams.get('batchId') || '';

  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState(initialBatchId);
  const [treeData, setTreeData] = useState<MerkleTreeResponse | null>(null);
  const [selectedCertId, setSelectedCertId] = useState<string>('');
  const [collapsedNodes, setCollapsedNodes] = useState<Set<string>>(new Set());
  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  const [verifyOutput, setVerifyOutput] = useState<{
    valid: boolean;
    computedRoot: string;
    expectedRoot: string;
    proofHashes: string[];
  } | null>(null);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    apiRequest<{ batches: BatchRecord[] }>('/api/batches').then((res) => {
      setBatches(res.batches);
      if (!selectedBatchId && res.batches.length > 0) {
        setSelectedBatchId(res.batches[0].id);
      }
    });
  }, []);

  useEffect(() => {
    if (!selectedBatchId) return;
    setVerifyOutput(null);
    apiRequest<MerkleTreeResponse>(`/api/batches/${selectedBatchId}/merkle-tree`).then((res) => {
      setTreeData(res);
      if (res.certificates.length > 0) {
        setSelectedCertId(res.certificates[0].id);
      }
      // For large batches (>= 50), collapse mid-level branches by default to avoid visual clutter
      const nodes = res.merkleTreeData?.nodes ?? [];
      if (res.certificates.length >= 50) {
        const autoCollapse = new Set<string>();
        const targetLvl = Math.max(1, (res.merkleTreeData?.depth ?? 2) - 2);
        nodes
          .filter((n) => n.level === targetLvl && !n.isLeaf)
          .forEach((n) => autoCollapse.add(n.nodeId));
        setCollapsedNodes(autoCollapse);
      } else {
        setCollapsedNodes(new Set());
      }
    });
  }, [selectedBatchId]);

  const selectedCert = useMemo(
    () => treeData?.certificates.find((c) => c.id === selectedCertId) || null,
    [treeData, selectedCertId]
  );

  // Compute highlighted proof path nodes and sibling hashes
  const { pathNodeIds, siblingNodeIds } = useMemo(() => {
    const pathSet = new Set<string>();
    const sibSet = new Set<string>();
    const nodes = treeData?.merkleTreeData?.nodes;
    if (!nodes || !selectedCert) return { pathNodeIds: pathSet, siblingNodeIds: sibSet };

    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const leafNode = nodes.find((n) => n.isLeaf && n.certificateId === selectedCert.id);
    if (!leafNode) return { pathNodeIds: pathSet, siblingNodeIds: sibSet };

    let currentId: string | null = leafNode.nodeId;
    while (currentId) {
      pathSet.add(currentId);
      const parent = nodes.find(
        (n) => n.leftChildId === currentId || n.rightChildId === currentId
      );
      if (!parent) break;
      const siblingId =
        parent.leftChildId === currentId ? parent.rightChildId : parent.leftChildId;
      if (siblingId && byId.has(siblingId)) {
        sibSet.add(siblingId);
      }
      currentId = parent.nodeId;
    }
    return { pathNodeIds: pathSet, siblingNodeIds: sibSet };
  }, [treeData, selectedCert]);

  const { flowNodes, flowEdges } = useMemo(() => {
    const storedNodes = treeData?.merkleTreeData?.nodes ?? [];
    if (storedNodes.length === 0) return { flowNodes: [], flowEdges: [] };

    const byId = new Map(storedNodes.map((n) => [n.nodeId, n]));
    const rootNode = storedNodes.find((n) => n.isRoot);
    if (!rootNode) return { flowNodes: [], flowEdges: [] };

    // Determine visible subtree via BFS respecting collapsedNodes
    const visibleIds = new Set<string>();
    const queue: string[] = [rootNode.nodeId];
    while (queue.length > 0) {
      const id = queue.shift()!;
      visibleIds.add(id);
      if (collapsedNodes.has(id)) continue;
      const node = byId.get(id);
      if (node?.leftChildId) queue.push(node.leftChildId);
      if (node?.rightChildId) queue.push(node.rightChildId);
    }

    const maxLevel = treeData?.merkleTreeData?.depth ?? 0;
    const byLevel = new Map<number, MerkleNodeStored[]>();
    for (const n of storedNodes) {
      if (!visibleIds.has(n.nodeId)) continue;
      const arr = byLevel.get(n.level) ?? [];
      arr.push(n);
      byLevel.set(n.level, arr);
    }

    const rfNodes: Node[] = [];
    const rfEdges: Edge[] = [];
    const X_GAP = 195;
    const Y_GAP = 110;

    for (const [level, levelNodes] of byLevel.entries()) {
      levelNodes.sort((a, b) => a.index - b.index);
      const totalWidth = (levelNodes.length - 1) * X_GAP;
      const y = (maxLevel - level) * Y_GAP;

      levelNodes.forEach((n, i) => {
        const x = i * X_GAP - totalWidth / 2;
        const isPath = pathNodeIds.has(n.nodeId);
        const isSibling = siblingNodeIds.has(n.nodeId);
        const isCollapsed = collapsedNodes.has(n.nodeId);

        let bg = '#ffffff';
        let border = '#cbd5e1';
        if (n.isRoot) {
          bg = '#0b1733';
          border = '#1d4ed8';
        } else if (isPath) {
          bg = '#eff6ff';
          border = '#2563eb';
        } else if (isSibling) {
          bg = '#f5f3ff';
          border = '#7c3aed';
        }

        rfNodes.push({
          id: n.nodeId,
          position: { x, y },
          data: {
            label: (
              <div className="text-left min-w-[155px]">
                <div className="flex items-center justify-between text-[10px] font-semibold">
                  <span className={n.isRoot ? 'text-blue-300' : 'text-slate-500'}>
                    {n.isRoot
                      ? 'MERKLE ROOT'
                      : n.isLeaf
                        ? n.label || n.certificateId
                        : `Level ${n.level}`}
                  </span>
                  {isSibling && (
                    <span className="px-1 rounded bg-violet-100 text-violet-700">PROOF SIBLING</span>
                  )}
                  {isCollapsed && (
                    <span className="px-1 rounded bg-amber-100 text-amber-800">COLLAPSED</span>
                  )}
                </div>
                <div
                  className={`font-mono text-[11px] mt-0.5 ${
                    n.isRoot ? 'text-white font-semibold' : 'text-navy-900'
                  }`}
                >
                  {n.hash.slice(0, 10)}...{n.hash.slice(-6)}
                </div>
              </div>
            ),
          },
          style: {
            backgroundColor: bg,
            border: `2px solid ${border}`,
            borderRadius: 10,
            padding: 8,
            width: 175,
          },
        });

        if (!isCollapsed) {
          for (const childId of [n.leftChildId, n.rightChildId]) {
            if (!childId || !visibleIds.has(childId)) continue;
            const highlighted = pathNodeIds.has(n.nodeId) && (pathNodeIds.has(childId) || siblingNodeIds.has(childId));
            rfEdges.push({
              id: `${n.nodeId}->${childId}`,
              source: n.nodeId,
              target: childId,
              animated: pathNodeIds.has(childId),
              markerEnd: { type: MarkerType.ArrowClosed, color: highlighted ? '#2563eb' : '#94a3b8' },
              style: {
                stroke: pathNodeIds.has(childId)
                  ? '#2563eb'
                  : siblingNodeIds.has(childId)
                    ? '#7c3aed'
                    : '#cbd5e1',
                strokeWidth: highlighted ? 2.5 : 1.2,
              },
            });
          }
        }
      });
    }

    return { flowNodes: rfNodes, flowEdges: rfEdges };
  }, [treeData, collapsedNodes, pathNodeIds, siblingNodeIds]);

  const handleCopy = (val: string) => {
    void navigator.clipboard.writeText(val);
    setCopiedHash(val);
    setTimeout(() => setCopiedHash(null), 1500);
  };

  const handleToggleCollapse = useCallback(
    (_evt: React.MouseEvent, node: Node) => {
      const stored = treeData?.merkleTreeData?.nodes.find((n) => n.nodeId === node.id);
      if (!stored) return;
      if (stored.isLeaf && stored.certificateId) {
        setSelectedCertId(stored.certificateId);
        return;
      }
      setCollapsedNodes((prev) => {
        const next = new Set(prev);
        if (next.has(node.id)) next.delete(node.id);
        else next.add(node.id);
        return next;
      });
    },
    [treeData]
  );

  const handleVerifyProof = async () => {
    if (!selectedBatchId || !selectedCertId) return;
    setVerifying(true);
    try {
      const res = await apiRequest<{
        valid: boolean;
        computedRoot: string;
        expectedRoot: string;
        proofHashes: string[];
      }>(`/api/batches/${selectedBatchId}/verify-proof`, {
        method: 'POST',
        body: JSON.stringify({ certificateId: selectedCertId }),
      });
      setVerifyOutput(res);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold text-navy-900">Merkle Tree Explorer</h1>

        <select
          value={selectedBatchId}
          onChange={(e) => {
            setSelectedBatchId(e.target.value);
            setSearchParams({ batchId: e.target.value });
          }}
          className="px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs font-medium"
        >
          {batches.length === 0 && <option value="">No batches available</option>}
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              Batch #{b.batchNumber} ({b.certificateCount} certs) · {b.merkleRoot.slice(0, 10)}...
            </option>
          ))}
        </select>
      </div>

      {!treeData ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
          Register at least one certificate batch to visualize its Merkle Tree.
        </div>
      ) : (
        <div className="space-y-6 w-full">
          {/* 100% Width Merkle Tree */}
          <div className="w-full bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-semibold text-navy-900">
                <GitBranch className="w-4 h-4 text-blue-600" />
                Batch #{treeData.batchNumber} · {treeData.certificates.length} Leaves · Depth{' '}
                {treeData.merkleTreeData?.depth ?? 0}
              </div>
              <div className="flex items-center gap-4 text-[11px]">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-blue-600 inline-block" /> Proof Path
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-violet-600 inline-block" /> Sibling Hash
                </span>
                <button
                  onClick={() => setCollapsedNodes(new Set())}
                  className="text-blue-600 hover:underline font-medium"
                >
                  Expand All
                </button>
              </div>
            </div>
            <div className="h-[60vh] min-h-[460px] w-full bg-slate-50">
              <ReactFlow
                nodes={flowNodes}
                edges={flowEdges}
                nodesDraggable={false}
                nodesConnectable={false}
                onNodeClick={handleToggleCollapse}
                fitView
                fitViewOptions={{ padding: 0.2 }}
              >
                <Background />
                <Controls />
              </ReactFlow>
            </div>
          </div>

          {/* Followed Below by Full-Width Proof Contents & Verification Inspector */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-5 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Select Certificate Leaf
                  </label>
                  <select
                    value={selectedCertId}
                    onChange={(e) => {
                      setSelectedCertId(e.target.value);
                      setVerifyOutput(null);
                    }}
                    className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-xs"
                  >
                    {treeData.certificates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.originalFilename} ({c.id})
                      </option>
                    ))}
                  </select>
                </div>

                {selectedCert && (
                  <>
                    <button
                      onClick={handleVerifyProof}
                      disabled={verifying}
                      className="w-full py-2.5 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold flex items-center justify-center gap-2"
                    >
                      <ShieldCheck className="w-4 h-4" />
                      {verifying ? 'Verifying Proof...' : 'Verify Proof'}
                    </button>

                    {verifyOutput && (
                      <div
                        className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                          verifyOutput.valid
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-900'
                        }`}
                      >
                        <div className="font-bold flex items-center gap-1.5">
                          {verifyOutput.valid ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          ) : (
                            <XCircle className="w-4 h-4 text-red-600" />
                          )}
                          {verifyOutput.valid
                            ? 'Merkle Proof Valid (Matches Root)'
                            : 'Merkle Proof Invalid'}
                        </div>
                        <div className="font-mono text-[10px] break-all">
                          Computed: {verifyOutput.computedRoot}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="lg:col-span-7 space-y-4">
                <div>
                  <div className="text-[11px] font-semibold text-slate-500 uppercase mb-1">
                    Batch Merkle Root
                  </div>
                  <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-mono text-[11px]">
                    <span className="truncate">{treeData.merkleRoot}</span>
                    <button
                      onClick={() => handleCopy(treeData.merkleRoot)}
                      className="text-slate-500 hover:text-navy-900 shrink-0"
                      title="Copy Merkle Root"
                    >
                      {copiedHash === treeData.merkleRoot ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {selectedCert && (
                  <>
                    <div>
                      <div className="text-[11px] font-semibold text-slate-500 uppercase mb-1">
                        Certificate Merkle Leaf (Double Keccak-256)
                      </div>
                      <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-mono text-[11px]">
                        <span className="truncate">{selectedCert.merkleLeaf}</span>
                        {selectedCert.merkleLeaf && (
                          <button
                            onClick={() => handleCopy(selectedCert.merkleLeaf!)}
                            className="text-slate-500 hover:text-navy-900 shrink-0"
                          >
                            {copiedHash === selectedCert.merkleLeaf ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] font-semibold text-slate-500 uppercase mb-1">
                        Merkle Proof Siblings ({selectedCert.merkleProof?.length ?? 0} hashes)
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {(selectedCert.merkleProof || []).map((sib, idx) => (
                          <div
                            key={`${sib}-${idx}`}
                            className="flex items-center justify-between gap-2 bg-violet-50 border border-violet-200 rounded-lg px-3 py-2 font-mono text-[11px] text-violet-900"
                          >
                            <span className="truncate">
                              #{idx + 1}: {sib}
                            </span>
                            <button onClick={() => handleCopy(sib)} className="shrink-0">
                              <Copy className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                        {(selectedCert.merkleProof?.length ?? 0) === 0 && (
                          <div className="text-xs text-slate-500">
                            Single-leaf tree (leaf hash equals Merkle root).
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
