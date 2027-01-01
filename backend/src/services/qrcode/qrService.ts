import QRCode from 'qrcode';
import { env } from '../../config/env.js';

export function buildVerificationUrl(certificateId: string): string {
  const base = (env.QR_BASE_URL || env.CLIENT_URL || 'http://localhost:5173').replace(/\/+$/, '');
  return `${base}/verify/${encodeURIComponent(certificateId)}`;
}

/**
 * Generates an actual scannable QR code PNG buffer pointing to the public verification URL.
 * Contains NO private student PII, secrets, or credentials.
 */
export async function generateCertificateQrPng(certificateId: string): Promise<{
  payload: string;
  pngBuffer: Buffer;
}> {
  const payload = buildVerificationUrl(certificateId);
  const pngBuffer = await QRCode.toBuffer(payload, {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 360,
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });

  return { payload, pngBuffer };
}
