import React, { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCheck2,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../services/api';
import { StatusBadge } from '../components/StatusBadge';
import { VerificationResponse } from '../types';

export const VerifyCertificatePage: React.FC = () => {
  const { certificateId: urlCertificateId } = useParams<{ certificateId?: string }>();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [result, setResult] = useState<VerificationResponse | null>(null);
  const [qrLookupRecord, setQrLookupRecord] = useState<Record<string, unknown> | null>(null);
  const [qrLookupError, setQrLookupError] = useState<string | null>(null);
  const [showTechnicalReport, setShowTechnicalReport] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!urlCertificateId) {
      setQrLookupRecord(null);
      setQrLookupError(null);
      return;
    }
    apiRequest<Record<string, unknown>>(`/api/verify/${encodeURIComponent(urlCertificateId)}`)
      .then(setQrLookupRecord)
      .catch((err) => setQrLookupError((err as Error).message));
  }, [urlCertificateId]);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null);
      return;
    }
    const objUrl = URL.createObjectURL(selectedFile);
    setPreviewUrl(objUrl);
    return () => URL.revokeObjectURL(objUrl);
  }, [selectedFile]);

  const handleFilePick = (file: File | null) => {
    if (!file) return;
    setSelectedFile(file);
    setResult(null);
    setError(null);
  };

  const handleVerify = async () => {
    if (!selectedFile) return;
    setVerifying(true);
    setError(null);
    setResult(null);
    try {
      const form = new FormData();
      form.append('certificate', selectedFile);
      const data = await apiRequest<VerificationResponse>('/api/verify/upload', {
        method: 'POST',
        body: form,
      });
      setResult(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="w-full space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-navy-900">Verify Certificate</h1>
      </div>

      {/* Direct QR Scan Info Banner */}
      {urlCertificateId && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-navy-900">
              QR Verification Lookup: <span className="font-mono">{urlCertificateId}</span>
            </div>
            {qrLookupRecord && (
              <StatusBadge
                status={(qrLookupRecord.revoked as boolean) ? 'REVOKED' : 'CONFIRMED'}
              />
            )}
          </div>
          {qrLookupError ? (
            <p className="text-xs text-red-700">{qrLookupError}</p>
          ) : qrLookupRecord ? (
            <div className="text-xs text-slate-700 space-y-1">
              <p>
                <strong>Institution:</strong>{' '}
                {(qrLookupRecord.institution as { name?: string })?.name} ·{' '}
                <strong>Student:</strong> {(qrLookupRecord.studentName as string) || 'Not disclosed'} ·{' '}
                <strong>Certificate #:</strong>{' '}
                {(qrLookupRecord.certificateNumber as string) || 'Not specified'}
              </p>
              <p className="text-blue-800 font-medium">
                To prove this document has not been tampered with or cloned with a copied QR code,
                upload the PDF certificate below to verify its SHA-256 hash against the Ethereum
                commitment.
              </p>
            </div>
          ) : (
            <p className="text-xs text-slate-500">Loading registry &amp; blockchain record...</p>
          )}
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Upload & Preview Column */}
        <div className="lg:col-span-6 bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleFilePick(e.dataTransfer.files?.[0] ?? null);
            }}
            className="border-2 border-dashed border-slate-300 hover:border-blue-500 rounded-xl p-6 text-center bg-slate-50/50 transition"
          >
            <Upload className="w-8 h-8 text-navy-700 mx-auto mb-2" />
            <h2 className="text-sm font-semibold text-navy-900">
              Drag &amp; Drop Processed PDF Certificate
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Upload the QR-embedded <code>*_Verified.pdf</code> file.
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-medium"
            >
              <FileCheck2 className="w-4 h-4" />
              Upload Certificate
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => handleFilePick(e.target.files?.[0] ?? null)}
            />
          </div>

          {selectedFile && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                <span className="font-medium text-navy-900 truncate">{selectedFile.name}</span>
                <span className="text-slate-500">
                  {(selectedFile.size / 1024).toFixed(1)} KB
                </span>
              </div>

              {previewUrl && (
                <div className="border border-slate-200 rounded-xl overflow-hidden h-72 bg-slate-100">
                  <iframe
                    src={previewUrl}
                    title="Certificate PDF Preview"
                    className="w-full h-full"
                  />
                </div>
              )}

              <button
                type="button"
                onClick={handleVerify}
                disabled={verifying}
                className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {verifying ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Running Cryptographic &amp; On-Chain Verification...
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    Verify Certificate
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {/* Verification Results Column */}
        <div className="lg:col-span-6 space-y-4">
          {!result && !verifying && (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500 h-full flex flex-col justify-center">
              <ShieldCheck className="w-10 h-10 text-slate-300 mx-auto mb-3" />
              <p className="font-medium text-slate-700">Ready for Verification</p>
              <p className="text-xs mt-1">
                Upload a processed certificate PDF to inspect its QR code, document SHA-256 hash,
                Merkle proof, PHDAG chain, and live Ethereum smart contract status.
              </p>
            </div>
          )}

          {verifying && (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-navy-900">
                <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                Executing Multi-Stage Verification Pipeline
              </div>
              <ul className="text-xs text-slate-600 space-y-1.5 pl-6 list-disc">
                <li>Validating PDF structure &amp; extracting embedded QR code</li>
                <li>Computing SHA-256 fingerprint of uploaded PDF</li>
                <li>Verifying Merkle proof &amp; PHDAG lineage integrity</li>
                <li>Querying Ethereum smart contract &amp; revocation status</li>
              </ul>
            </div>
          )}

          {result && (
            <div
              className={`bg-white rounded-2xl border-2 shadow-sm p-6 space-y-5 ${
                result.verified
                  ? 'border-emerald-500'
                  : result.status === 'BLOCKCHAIN_UNAVAILABLE'
                    ? 'border-amber-400'
                    : 'border-red-500'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  {result.verified ? (
                    <CheckCircle2 className="w-8 h-8 text-emerald-600 shrink-0" />
                  ) : result.status === 'BLOCKCHAIN_UNAVAILABLE' ? (
                    <AlertTriangle className="w-8 h-8 text-amber-500 shrink-0" />
                  ) : (
                    <ShieldAlert className="w-8 h-8 text-red-600 shrink-0" />
                  )}
                  <div>
                    <div
                      className={`text-lg font-bold ${
                        result.verified
                          ? 'text-emerald-700'
                          : result.status === 'BLOCKCHAIN_UNAVAILABLE'
                            ? 'text-amber-700'
                            : 'text-red-700'
                      }`}
                    >
                      {result.headline}
                    </div>
                    <p className="text-xs text-slate-600 mt-1">{result.message}</p>
                  </div>
                </div>
                <StatusBadge status={result.status} />
              </div>

              {result.certificate && (
                <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <div className="text-slate-500">Certificate ID</div>
                    <div className="font-mono font-semibold text-navy-900">
                      {result.certificate.id}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Institution</div>
                    <div className="font-semibold text-navy-900">
                      {result.certificate.institutionName}
                    </div>
                  </div>
                  {result.certificate.studentName && (
                    <div>
                      <div className="text-slate-500">Student Name</div>
                      <div className="font-semibold text-navy-900">
                        {result.certificate.studentName}
                      </div>
                    </div>
                  )}
                  {result.certificate.certificateNumber && (
                    <div>
                      <div className="text-slate-500">Certificate Number</div>
                      <div className="font-semibold text-navy-900">
                        {result.certificate.certificateNumber}
                      </div>
                    </div>
                  )}
                  {result.certificate.course && (
                    <div>
                      <div className="text-slate-500">Course</div>
                      <div className="font-semibold text-navy-900">{result.certificate.course}</div>
                    </div>
                  )}
                  {result.certificate.issueDate && (
                    <div>
                      <div className="text-slate-500">Issue Date</div>
                      <div className="font-semibold text-navy-900">
                        {result.certificate.issueDate}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Verification Checks Matrix */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-700 uppercase">
                  Cryptographic &amp; On-Chain Checks ({result.verificationDurationMs} ms)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {[
                    ['Document Integrity', result.checks.documentIntegrity],
                    ['Merkle Proof', result.checks.merkleProof],
                    ['Processed PDF Anchor', result.checks.processedDocumentAnchor],
                    ['PHDAG History', result.checks.phdagHistory],
                    ['Blockchain Registration', result.checks.blockchainRegistration],
                    ['Authorized Issuer', result.checks.authorizedIssuer],
                    ['Revocation Status', result.checks.revocationStatus],
                  ].map(([label, val]) => {
                    const str = String(val);
                    const ok =
                      str === 'Passed' ||
                      str === 'Confirmed' ||
                      str === 'Verified' ||
                      str === 'Not Revoked';
                    const fail = str === 'Failed' || str === 'Revoked';
                    return (
                      <div
                        key={String(label)}
                        className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-50 border border-slate-100"
                      >
                        <span className="text-slate-700">{label}</span>
                        <span
                          className={`font-semibold inline-flex items-center gap-1 ${
                            ok ? 'text-emerald-700' : fail ? 'text-red-700' : 'text-amber-700'
                          }`}
                        >
                          {ok && <CheckCircle2 className="w-3.5 h-3.5" />}
                          {fail && <XCircle className="w-3.5 h-3.5" />}
                          {str}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Expandable Technical Verification Report */}
              <div className="border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setShowTechnicalReport((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:underline"
                >
                  {showTechnicalReport ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  Technical Verification Report
                </button>
                {showTechnicalReport && (
                  <pre className="mt-2 p-3 rounded-lg bg-navy-950 text-blue-200 font-mono text-[11px] overflow-x-auto max-h-72">
                    {JSON.stringify(result.technicalReport, null, 2)}
                  </pre>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
