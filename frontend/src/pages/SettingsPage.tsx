import React, { useEffect, useState } from 'react';
import { Building2, CheckCircle2, KeyRound, ShieldAlert, UserPlus, Wallet } from 'lucide-react';
import { apiRequest } from '../services/api';
import { getContractWithSigner } from '../services/web3';
import { useAuth } from '../context/AuthContext';
import { StatusBadge } from '../components/StatusBadge';
import { Institution } from '../types';

interface HealthInfo {
  ok: boolean;
  environment: string;
  network: string;
  chainId: number;
  integrations: {
    databaseConfigured: boolean;
    jwtConfigured: boolean;
    googleDriveMode: string;
    googleDriveConfigured: boolean;
    ethereumConfigured: boolean;
    contractConfigured: boolean;
    ipfsEnabled: boolean;
    ipfsConfigured: boolean;
    missingForFullProduction: string[];
  };
}

export const SettingsPage: React.FC = () => {
  const { user } = useAuth();
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [institutions, setInstitutions] = useState<Institution[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Admin institution creation form
  const [instName, setInstName] = useState('');
  const [instCode, setInstCode] = useState('');
  const [instWallet, setInstWallet] = useState('');

  // Admin issuer account provisioning form
  const [issuerName, setIssuerName] = useState('');
  const [issuerEmail, setIssuerEmail] = useState('');
  const [issuerPassword, setIssuerPassword] = useState('');
  const [issuerInstId, setIssuerInstId] = useState('');

  const loadAll = async () => {
    try {
      const h = await apiRequest<HealthInfo>('/api/health');
      setHealth(h);
      if (user?.role === 'ADMIN' || user?.role === 'ISSUER') {
        const instRes = await apiRequest<{ institutions: Institution[] }>('/api/auth/institutions');
        setInstitutions(instRes.institutions);
        if (instRes.institutions.length > 0 && !issuerInstId) {
          setIssuerInstId(instRes.institutions[0].id);
        }
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [user?.role]);

  const handleCreateInstitution = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    try {
      await apiRequest('/api/auth/institutions', {
        method: 'POST',
        body: JSON.stringify({ name: instName, code: instCode, issuerWallet: instWallet }),
      });
      setInstName('');
      setInstCode('');
      setInstWallet('');
      setSuccess('Institution created. Authorize its issuer wallet on-chain below.');
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleAuthorizeOnChain = async (inst: Institution) => {
    setError(null);
    setSuccess(null);
    try {
      const cfg = await apiRequest<{ contractAddress: string; chainId: number; abi: unknown[] }>(
        '/api/blockchain/config'
      );
      const { contract } = await getContractWithSigner(cfg.contractAddress, cfg.abi, cfg.chainId);
      const tx = await contract.authorizeIssuer(inst.issuerWallet, inst.code);
      await apiRequest(`/api/auth/institutions/${inst.id}/authorize`, {
        method: 'POST',
        body: JSON.stringify({ txHash: tx.hash }),
      });
      setSuccess(`Institution ${inst.code} authorized on Ethereum!`);
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleCreateIssuerUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    try {
      await apiRequest('/api/auth/users/issuer', {
        method: 'POST',
        body: JSON.stringify({
          name: issuerName,
          email: issuerEmail,
          password: issuerPassword,
          institutionId: issuerInstId,
        }),
      });
      setIssuerName('');
      setIssuerEmail('');
      setIssuerPassword('');
      setSuccess('Authorized University Issuer user created.');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">System Settings &amp; Administration</h1>
        <p className="text-sm text-slate-600">
          Inspect free-tier integration status, network configuration, and manage authorized university issuers.
        </p>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
          {error}
        </div>
      )}
      {success && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm">
          {success}
        </div>
      )}

      {/* Integration Health Panel */}
      {health && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-navy-900">
            <KeyRound className="w-4 h-4 text-blue-600" />
            Free-Tier Infrastructure &amp; Credential Status
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            {[
              ['PostgreSQL / Neon DB', health.integrations.databaseConfigured],
              ['JWT Secret', health.integrations.jwtConfigured],
              [`Google Drive (${health.integrations.googleDriveMode})`, health.integrations.googleDriveConfigured],
              [`Ethereum RPC (${health.network}, chain ${health.chainId})`, health.integrations.ethereumConfigured],
              ['Smart Contract Deployed', health.integrations.contractConfigured],
              [
                health.integrations.ipfsEnabled ? 'Pinata IPFS (Enabled)' : 'Pinata IPFS (Optional / Off)',
                !health.integrations.ipfsEnabled || health.integrations.ipfsConfigured,
              ],
            ].map(([label, ok]) => (
              <div
                key={String(label)}
                className="flex items-center justify-between px-3 py-2.5 rounded-lg bg-slate-50 border border-slate-200"
              >
                <span className="font-medium text-navy-900">{label}</span>
                {ok ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                    <CheckCircle2 className="w-4 h-4" /> Ready
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                    <ShieldAlert className="w-4 h-4" /> Needs .env
                  </span>
                )}
              </div>
            ))}
          </div>

          {health.integrations.missingForFullProduction.length > 0 && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
              <div className="font-semibold">Pending External Credentials (configure via .env / dashboards):</div>
              <ul className="list-disc pl-5 space-y-0.5">
                {health.integrations.missingForFullProduction.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Admin Controls */}
      {user?.role === 'ADMIN' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form
            onSubmit={handleCreateInstitution}
            className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-navy-900">
              <Building2 className="w-4 h-4 text-navy-700" />
              Register University Institution
            </div>
            <input
              required
              value={instName}
              onChange={(e) => setInstName(e.target.value)}
              placeholder="Institution Full Name (e.g. Anna University)"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <input
              required
              value={instCode}
              onChange={(e) => setInstCode(e.target.value)}
              placeholder="Unique Code (e.g. ANNA_UNIV)"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono"
            />
            <input
              required
              value={instWallet}
              onChange={(e) => setInstWallet(e.target.value)}
              placeholder="Issuer MetaMask Wallet (0x...)"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-sm font-medium"
            >
              Create Institution
            </button>
          </form>

          <form
            onSubmit={handleCreateIssuerUser}
            className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-navy-900">
              <UserPlus className="w-4 h-4 text-blue-600" />
              Provision University Issuer Account
            </div>
            <select
              required
              value={issuerInstId}
              onChange={(e) => setIssuerInstId(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            >
              {institutions.map((inst) => (
                <option key={inst.id} value={inst.id}>
                  {inst.name} ({inst.code})
                </option>
              ))}
            </select>
            <input
              required
              value={issuerName}
              onChange={(e) => setIssuerName(e.target.value)}
              placeholder="Registrar / Issuer Name"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <input
              required
              type="email"
              value={issuerEmail}
              onChange={(e) => setIssuerEmail(e.target.value)}
              placeholder="issuer@university.edu"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <input
              required
              minLength={8}
              type="password"
              value={issuerPassword}
              onChange={(e) => setIssuerPassword(e.target.value)}
              placeholder="Password (min 8 chars)"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
            >
              Create Issuer Account
            </button>
          </form>
        </div>
      )}

      {/* Institutions List */}
      {(user?.role === 'ADMIN' || user?.role === 'ISSUER') && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 text-sm font-semibold text-navy-900">
            Institutions &amp; Authorized Issuer Wallets ({institutions.length})
          </div>
          <div className="divide-y divide-slate-100">
            {institutions.map((inst) => (
              <div key={inst.id} className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-semibold text-navy-900">
                    {inst.name} <span className="font-mono text-slate-500">({inst.code})</span>
                  </div>
                  <div className="font-mono text-slate-600 mt-0.5">{inst.issuerWallet}</div>
                </div>
                <div className="flex items-center gap-3">
                  <StatusBadge status={inst.authorizationStatus} />
                  {user.role === 'ADMIN' && inst.authorizationStatus !== 'AUTHORIZED' && (
                    <button
                      onClick={() => handleAuthorizeOnChain(inst)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium"
                    >
                      <Wallet className="w-3.5 h-3.5" /> Authorize on Ethereum
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
