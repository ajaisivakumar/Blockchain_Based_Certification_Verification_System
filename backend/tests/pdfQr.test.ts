import { describe, expect, it } from 'vitest';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { computeSha256Hex } from '../src/services/hashing/hashService.js';
import { generateCertificateQrPng } from '../src/services/qrcode/qrService.js';
import {
  embedQrCodeIntoPdf,
  extractQrFromPdfBuffer,
  validatePdfBuffer,
} from '../src/services/pdf/pdfService.js';

async function createSyntheticCertificatePdf(options?: {
  pages?: number;
  drawBottomRightSeal?: boolean;
  label?: string;
}): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const pageCount = options?.pages ?? 1;

  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([595.28, 841.89]); // A4 dimensions
    page.drawText('SYNTHETIC UNIVERSITY ACADEMIC CERTIFICATE', {
      x: 60,
      y: 740,
      size: 18,
      font,
      color: rgb(0.05, 0.1, 0.25),
    });
    page.drawText(options?.label ?? `Test Certificate Page ${i + 1}`, {
      x: 60,
      y: 690,
      size: 13,
      font,
    });

    if (options?.drawBottomRightSeal && i === 0) {
      page.drawRectangle({
        x: 470,
        y: 15,
        width: 110,
        height: 110,
        color: rgb(0.1, 0.15, 0.35),
      });
    }
  }

  return Buffer.from(await doc.save());
}

describe('PDF Validation, QR Generation, Embedding, Extraction & Two-Hash Workflow', () => {
  it('rejects executables and corrupted files while accepting valid synthetic PDFs', async () => {
    const exeBuffer = Buffer.from('MZ\x90\x00\x03\x00\x00\x00fake-executable');
    const exeCheck = await validatePdfBuffer(exeBuffer, 'malware.exe');
    expect(exeCheck.valid).toBe(false);
    expect(exeCheck.error).toContain('Executable');

    const corruptedPdf = Buffer.from('%PDF-1.7\ngarbage-not-valid-xref');
    const badCheck = await validatePdfBuffer(corruptedPdf, 'broken.pdf');
    expect(badCheck.valid).toBe(false);

    const validPdf = await createSyntheticCertificatePdf();
    const okCheck = await validatePdfBuffer(validPdf, 'Student_001.pdf');
    expect(okCheck.valid).toBe(true);
    expect(okCheck.pageCount).toBe(1);
    expect(Math.round(okCheck.pageWidth)).toBe(595);
    expect(Math.round(okCheck.pageHeight)).toBe(842);
  });

  it('embeds scannable QR code in bottom-right, preserves dimensions, detects overlap, and separates hashes', async () => {
    const originalPdf = await createSyntheticCertificatePdf({ pages: 2 });
    const originalHash = computeSha256Hex(originalPdf);
    const certId = 'CERT-TEST12345678';

    const { payload, pngBuffer } = await generateCertificateQrPng(certId);
    expect(payload).toContain(`/verify/${certId}`);
    expect(pngBuffer.length).toBeGreaterThan(200);

    const embedded = await embedQrCodeIntoPdf({
      originalBuffer: originalPdf,
      originalFilename: 'Student_001.pdf',
      qrPngBuffer: pngBuffer,
      pageRule: 'first',
    });

    expect(embedded.processedFilename).toBe('Student_001_Verified.pdf');
    expect(embedded.pageCount).toBe(2);
    expect(embedded.pageUsed).toBe(1);
    expect(embedded.overlapWarning).toBe(false);

    // Original dimensions must remain intact
    const processedValidation = await validatePdfBuffer(
      embedded.processedBuffer,
      embedded.processedFilename
    );
    expect(processedValidation.valid).toBe(true);
    expect(Math.round(processedValidation.pageWidth)).toBe(595);
    expect(Math.round(processedValidation.pageHeight)).toBe(842);

    // Two-hash workflow: processed hash differs cleanly from original hash
    const processedHash = computeSha256Hex(embedded.processedBuffer);
    expect(processedHash).not.toBe(originalHash);

    // Real QR extraction from rendered PDF page
    const extracted = await extractQrFromPdfBuffer(embedded.processedBuffer);
    expect(extracted.found).toBe(true);
    expect(extracted.certificateId).toBe(certId);
    expect(extracted.rawPayload).toBe(payload);
    expect(extracted.regionFound).toBe('bottom-right');

    // Copied QR code pasted onto a different fake PDF yields a different processed SHA-256
    const fakePdf = await createSyntheticCertificatePdf({ label: 'FORGED DEGREE CERTIFICATE' });
    const fakeWithCopiedQr = await embedQrCodeIntoPdf({
      originalBuffer: fakePdf,
      originalFilename: 'Forged.pdf',
      qrPngBuffer: pngBuffer,
    });
    const fakeExtracted = await extractQrFromPdfBuffer(fakeWithCopiedQr.processedBuffer);
    expect(fakeExtracted.certificateId).toBe(certId);
    expect(computeSha256Hex(fakeWithCopiedQr.processedBuffer)).not.toBe(processedHash);
  });

  it('flags overlap warning when bottom-right corner contains existing dark content', async () => {
    const busyPdf = await createSyntheticCertificatePdf({ drawBottomRightSeal: true });
    const { pngBuffer } = await generateCertificateQrPng('CERT-OVERLAP99');

    const embedded = await embedQrCodeIntoPdf({
      originalBuffer: busyPdf,
      originalFilename: 'BusySeal.pdf',
      qrPngBuffer: pngBuffer,
    });

    expect(embedded.overlapWarning).toBe(true);
    expect(embedded.overlapDetails).toContain('non-white content');

    // White quiet-zone shield ensures QR still decodes reliably despite busy background
    const extracted = await extractQrFromPdfBuffer(embedded.processedBuffer);
    expect(extracted.found).toBe(true);
    expect(extracted.certificateId).toBe('CERT-OVERLAP99');
  });

  it('returns found=false when no QR code exists in a PDF', async () => {
    const plainPdf = await createSyntheticCertificatePdf();
    const extracted = await extractQrFromPdfBuffer(plainPdf);
    expect(extracted.found).toBe(false);
    expect(extracted.certificateId).toBeNull();
  });
});
