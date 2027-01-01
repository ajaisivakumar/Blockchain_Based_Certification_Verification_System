import React, { useEffect, useState } from 'react';
import { ExternalLink, Link2 } from 'lucide-react';
import { apiRequest } from '../services/api';
import { StatusBadge } from '../components/StatusBadge';

interface TxRecord {
  id: string;
  txHash: string;
  txType: string;
  fromAddress: string;
  toAddress: string;
  network: string;
  chainId: number;
  blockNumber: number | null;
  gasUsed: string | null;
  status: string;
  createdAt: string;
}

export const BlockchainRecordsPage: React.FC = () => {
  const [txs, setTxs] = useState<TxRecord[]>([]);
  const [explorerUrl, setExplorerUrl] = useState('https://sepolia.etherscan.io');
  const [contractAddress, setContractAddress] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<{
      transactions: TxRecord[];
      blockExplorerUrl: string;
      contractAddress: string;
    }>('/api/blockchain/transactions')
      .then((res) => {
        setTxs(res.transactions);
        if (res.blockExplorerUrl) setExplorerUrl(res.blockExplorerUrl.replace(/\/+$/, ''));
        setContractAddress(res.contractAddress);
      })
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Blockchain Records</h1>
        <p className="text-sm text-slate-600">
          Verified Ethereum transactions indexed from smart contract receipts and emitted events.
        </p>
        {contractAddress && (
          <div className="mt-2 text-xs font-mono text-slate-600">
            Contract: <span className="text-navy-900 font-semibold">{contractAddress}</span>
          </div>
        )}
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <Link2 className="w-4 h-4 text-navy-700" />
          <h2 className="text-sm font-semibold text-navy-900">
            Anchored Ethereum Transactions ({txs.length})
          </h2>
        </div>

        {loading ? (
          <div className="p-6 text-xs text-slate-500">Loading blockchain records...</div>
        ) : txs.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">
            No confirmed blockchain transactions recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Transaction Hash</th>
                  <th className="px-4 py-3">Operation</th>
                  <th className="px-4 py-3">Block #</th>
                  <th className="px-4 py-3">Gas Used</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Explorer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {txs.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-navy-900">
                      {tx.txHash.slice(0, 18)}...{tx.txHash.slice(-6)}
                    </td>
                    <td className="px-4 py-3 font-medium">{tx.txType.replace(/_/g, ' ')}</td>
                    <td className="px-4 py-3">{tx.blockNumber ?? '—'}</td>
                    <td className="px-4 py-3 font-mono">
                      {tx.gasUsed ? Number(tx.gasUsed).toLocaleString() : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={tx.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      {tx.chainId !== 31337 ? (
                        <a
                          href={`${explorerUrl}/tx/${tx.txHash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-blue-600 hover:underline"
                        >
                          Etherscan <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        <span className="text-slate-400">Local Hardhat</span>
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
