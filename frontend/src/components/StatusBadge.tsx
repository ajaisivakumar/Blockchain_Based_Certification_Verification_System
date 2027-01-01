import React from 'react';

const STYLES: Record<string, string> = {
  COMPLETED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  VALID: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  CONFIRMED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  FINAL_CONFIRMED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  UPLOADED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  AUTHORIZED: 'bg-emerald-50 text-emerald-700 border-emerald-200',

  RUNNING: 'bg-blue-50 text-blue-700 border-blue-200',
  BATCHED: 'bg-blue-50 text-blue-700 border-blue-200',
  ANCHORED: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  QR_EMBEDDED: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  FINAL_ANCHORED: 'bg-violet-50 text-violet-700 border-violet-200',

  PENDING: 'bg-amber-50 text-amber-700 border-amber-200',
  CREATED: 'bg-slate-100 text-slate-700 border-slate-200',
  WAITING_WALLET_APPROVAL: 'bg-amber-50 text-amber-800 border-amber-300',
  WAITING_BLOCKCHAIN_CONFIRMATION: 'bg-amber-50 text-amber-800 border-amber-300',
  WAITING_WALLET: 'bg-amber-50 text-amber-800 border-amber-300',
  FINAL_PENDING: 'bg-amber-50 text-amber-800 border-amber-300',
  BLOCKCHAIN_UNAVAILABLE: 'bg-amber-50 text-amber-800 border-amber-300',

  FAILED: 'bg-red-50 text-red-700 border-red-200',
  REVOKED: 'bg-red-50 text-red-700 border-red-200',
  DOCUMENT_MODIFIED: 'bg-red-50 text-red-700 border-red-200',
  NOT_REGISTERED: 'bg-red-50 text-red-700 border-red-200',
  QR_CODE_NOT_FOUND: 'bg-red-50 text-red-700 border-red-200',
  INVALID: 'bg-red-50 text-red-700 border-red-200',
  CANCELLED: 'bg-slate-100 text-slate-600 border-slate-300',
  SKIPPED: 'bg-slate-100 text-slate-500 border-slate-200',
};

export const StatusBadge: React.FC<{ status: string; label?: string }> = ({ status, label }) => {
  const cls = STYLES[status] || 'bg-slate-100 text-slate-700 border-slate-200';
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${cls}`}
    >
      {label ?? status.replace(/_/g, ' ')}
    </span>
  );
};
