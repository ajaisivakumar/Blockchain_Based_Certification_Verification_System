import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import jsQRImport from 'jsqr';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { env } from '../../config/env.js';

type JsQrFn = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  providedOptions?: { inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst' }
) => { data: string } | null;

const decodeQr: JsQrFn =
  (jsQRImport as unknown as { default?: JsQrFn }).default ??
  (jsQRImport as unknown as JsQrFn);

export interface PdfValidationResult {
  valid: boolean;
  pageCount: number;
  pageWidth: number;
  pageHeight: number;
  error?: string;
}

export interface QrEmbedResult {
  processedBuffer: Buffer;
  processedFilename: string;
  pageUsed: number;
  pageCount: number;
  overlapWarning: boolean;
  overlapDetails: string | null;
}

export interface QrExtractionResult {
  found: boolean;
  rawPayload: string | null;
  certificateId: string | null;
  pageFound: number | null;
  regionFound: 'bottom-right' | 'full-page' | null;
}

/**
 * Validates that an uploaded buffer is a genuine, non-corrupted, unencrypted PDF.
 * Rejects executables, zip archives, and malformed files.
 */
export async function validatePdfBuffer(
  buffer: Buffer,
  filename: string
): Promise<PdfValidationResult> {
  if (!buffer || buffer.length < 16) {
    return { valid: false, pageCount: 0, pageWidth: 0, pageHeight: 0, error: 'Empty or truncated file' };
  }

  // Reject PE executables (MZ), ELF binaries, shell scripts, ZIP archives
  if (
    (buffer[0] === 0x4d && buffer[1] === 0x5a) || // MZ
    (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) || // ELF
    (buffer[0] === 0x50 && buffer[1] === 0x4b) // PK zip
  ) {
    return {
      valid: false,
      pageCount: 0,
      pageWidth: 0,
      pageHeight: 0,
      error: `Executable or archive binary signature detected in ${filename}`,
    };
  }

  const head = buffer.subarray(0, 1024).toString('latin1');
  if (!head.includes('%PDF-')) {
    return {
      valid: false,
      pageCount: 0,
      pageWidth: 0,
      pageHeight: 0,
      error: 'Missing %PDF- header signature',
    };
  }

  try {
    const doc = await PDFDocument.load(buffer, { ignoreEncryption: false });
    const pageCount = doc.getPageCount();
    if (pageCount < 1) {
      return {
        valid: false,
        pageCount: 0,
        pageWidth: 0,
        pageHeight: 0,
        error: 'PDF contains zero pages',
      };
    }
    const firstPage = doc.getPage(0);
    const { width, height } = firstPage.getSize();
    return {
      valid: true,
      pageCount,
      pageWidth: width,
      pageHeight: height,
    };
  } catch (err) {
    return {
      valid: false,
      pageCount: 0,
      pageWidth: 0,
      pageHeight: 0,
      error: `Corrupted or encrypted PDF: ${(err as Error).message}`,
    };
  }
}

async function renderPdfPageToCanvas(
  pdfBytes: Uint8Array,
  pageNumber1Based: number,
  scale: number
) {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBytes),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  const pdfDoc = await loadingTask.promise;
  try {
    const page = await pdfDoc.getPage(pageNumber1Based);
    const viewport = page.getViewport({ scale });
    const width = Math.max(1, Math.ceil(viewport.width));
    const height = Math.max(1, Math.ceil(viewport.height));
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);

    await page.render({
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport,
    }).promise;

    const imageData = ctx.getImageData(0, 0, width, height);
    return { width, height, data: imageData.data };
  } finally {
    await pdfDoc.destroy();
  }
}

/**
 * Inspects rendered pixel coverage in the bottom-right corner box to warn if QR placement
 * overlaps existing certificate text, seals, or signatures.
 */
async function detectBottomRightOverlap(
  pdfBuffer: Buffer,
  pageIndex0Based: number,
  pageWidthPt: number,
  pageHeightPt: number,
  boxSizePt: number,
  marginPt: number
): Promise<{ overlapWarning: boolean; overlapDetails: string | null }> {
  try {
    const rendered = await renderPdfPageToCanvas(pdfBuffer, pageIndex0Based + 1, 1.0);
    const xStart = Math.max(0, Math.floor(pageWidthPt - marginPt - boxSizePt));
    const xEnd = Math.min(rendered.width, Math.ceil(pageWidthPt - marginPt));
    // Canvas coordinates have y=0 at top; PDF bottom margin corresponds to bottom of canvas
    const yStart = Math.max(0, Math.floor(rendered.height - marginPt - boxSizePt));
    const yEnd = Math.min(rendered.height, Math.ceil(rendered.height - marginPt));

    let totalPixels = 0;
    let nonWhitePixels = 0;

    for (let y = yStart; y < yEnd; y++) {
      for (let x = xStart; x < xEnd; x++) {
        const idx = (y * rendered.width + x) * 4;
        const r = rendered.data[idx];
        const g = rendered.data[idx + 1];
        const b = rendered.data[idx + 2];
        totalPixels += 1;
        if (r < 242 || g < 242 || b < 242) {
          nonWhitePixels += 1;
        }
      }
    }

    if (totalPixels === 0) {
      return { overlapWarning: false, overlapDetails: null };
    }

    const ratio = nonWhitePixels / totalPixels;
    if (ratio > 0.08) {
      return {
        overlapWarning: true,
        overlapDetails: `Bottom-right placement box overlaps ${(ratio * 100).toFixed(1)}% non-white content; white quiet-zone shield applied.`,
      };
    }

    return { overlapWarning: false, overlapDetails: null };
  } catch {
    return { overlapWarning: false, overlapDetails: null };
  }
}

/**
 * Generates a brand-new PDF with the QR code embedded at the bottom-right corner
 * while preserving original page dimensions, quality, and a white quiet zone.
 */
export async function embedQrCodeIntoPdf(params: {
  originalBuffer: Buffer;
  originalFilename: string;
  qrPngBuffer: Buffer;
  qrSize?: number;
  qrMargin?: number;
  pageRule?: 'first' | 'last';
}): Promise<QrEmbedResult> {
  const qrSize = params.qrSize ?? env.QR_SIZE;
  const qrMargin = params.qrMargin ?? env.QR_MARGIN;
  const pageRule = params.pageRule ?? env.QR_PAGE_RULE;
  const quietZone = 6;

  const pdfDoc = await PDFDocument.load(params.originalBuffer);
  const pageCount = pdfDoc.getPageCount();
  const targetPageIdx = pageRule === 'last' ? pageCount - 1 : 0;
  const targetPage = pdfDoc.getPage(targetPageIdx);
  const { width, height } = targetPage.getSize();

  const totalBoxSize = qrSize + quietZone * 2;
  const effectiveMargin = Math.min(qrMargin, Math.max(4, Math.min(width, height) * 0.05));
  const clampedBoxSize = Math.min(totalBoxSize, Math.max(40, width - effectiveMargin * 2));
  const clampedQrSize = clampedBoxSize - quietZone * 2;

  const { overlapWarning, overlapDetails } = await detectBottomRightOverlap(
    params.originalBuffer,
    targetPageIdx,
    width,
    height,
    clampedBoxSize,
    effectiveMargin
  );

  const boxX = Math.max(effectiveMargin, width - effectiveMargin - clampedBoxSize);
  const boxY = effectiveMargin;

  // Draw crisp white quiet zone shield
  targetPage.drawRectangle({
    x: boxX,
    y: boxY,
    width: clampedBoxSize,
    height: clampedBoxSize,
    color: rgb(1, 1, 1),
    borderColor: rgb(0.85, 0.88, 0.92),
    borderWidth: 0.5,
  });

  const qrImage = await pdfDoc.embedPng(params.qrPngBuffer);
  targetPage.drawImage(qrImage, {
    x: boxX + quietZone,
    y: boxY + quietZone,
    width: clampedQrSize,
    height: clampedQrSize,
  });

  const processedUint8 = await pdfDoc.save({ useObjectStreams: false });
  const parsedName = path.parse(params.originalFilename);
  const safeBase = parsedName.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const processedFilename = `${safeBase}_Verified.pdf`;

  return {
    processedBuffer: Buffer.from(processedUint8),
    processedFilename,
    pageUsed: targetPageIdx + 1,
    pageCount,
    overlapWarning,
    overlapDetails,
  };
}

export function parseCertificateIdFromQrPayload(payload: string): string | null {
  const trimmed = payload.trim();
  // Match URL ending in /verify/CERT-XXXX or direct CERT-XXXX
  const urlMatch = trimmed.match(/\/verify\/([A-Za-z0-9_-]+)/);
  if (urlMatch && urlMatch[1]) {
    return decodeURIComponent(urlMatch[1]);
  }
  if (/^CERT-[A-Za-z0-9_-]+$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function decodeRegion(
  fullData: Uint8ClampedArray,
  fullWidth: number,
  cropX: number,
  cropY: number,
  cropW: number,
  cropH: number
): string | null {
  const region = new Uint8ClampedArray(cropW * cropH * 4);
  for (let y = 0; y < cropH; y++) {
    const srcStart = ((cropY + y) * fullWidth + cropX) * 4;
    const dstStart = y * cropW * 4;
    region.set(fullData.subarray(srcStart, srcStart + cropW * 4), dstStart);
  }
  const code = decodeQr(region, cropW, cropH, { inversionAttempts: 'attemptBoth' });
  return code?.data ?? null;
}

/**
 * Extracts and decodes a QR code from an uploaded PDF by rendering pages at multi-DPI
 * and scanning both the configured bottom-right region and the full page.
 */
export async function extractQrFromPdfBuffer(pdfBuffer: Buffer): Promise<QrExtractionResult> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBuffer),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  const pdfDoc = await loadingTask.promise;
  const pageOrder: number[] = [];
  if (pdfDoc.numPages >= 1) {
    if (env.QR_PAGE_RULE === 'last' && pdfDoc.numPages > 1) {
      pageOrder.push(pdfDoc.numPages);
    }
    for (let p = 1; p <= pdfDoc.numPages; p++) {
      if (!pageOrder.includes(p)) pageOrder.push(p);
    }
  }

  try {
    for (const pageNum of pageOrder) {
      for (const scale of [2.5, 3.5]) {
        const rendered = await renderPdfPageToCanvas(pdfBuffer, pageNum, scale);

        // 1. Check bottom-right quadrant first (high-resolution targeted scan)
        const roiW = Math.min(rendered.width, Math.ceil(rendered.width * 0.45));
        const roiH = Math.min(rendered.height, Math.ceil(rendered.height * 0.45));
        const roiX = Math.max(0, rendered.width - roiW);
        const roiY = Math.max(0, rendered.height - roiH);

        const roiPayload = decodeRegion(rendered.data, rendered.width, roiX, roiY, roiW, roiH);
        if (roiPayload) {
          return {
            found: true,
            rawPayload: roiPayload,
            certificateId: parseCertificateIdFromQrPayload(roiPayload),
            pageFound: pageNum,
            regionFound: 'bottom-right',
          };
        }

        // 2. Fallback: scan entire rendered page (catches copied QR pasted anywhere)
        const fullCode = decodeQr(rendered.data, rendered.width, rendered.height, {
          inversionAttempts: 'attemptBoth',
        });
        if (fullCode?.data) {
          return {
            found: true,
            rawPayload: fullCode.data,
            certificateId: parseCertificateIdFromQrPayload(fullCode.data),
            pageFound: pageNum,
            regionFound: 'full-page',
          };
        }
      }
    }
  } finally {
    await pdfDoc.destroy();
  }

  return {
    found: false,
    rawPayload: null,
    certificateId: null,
    pageFound: null,
    regionFound: null,
  };
}
