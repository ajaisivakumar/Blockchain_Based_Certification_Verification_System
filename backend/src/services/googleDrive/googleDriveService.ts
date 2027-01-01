import { Readable } from 'node:stream';
import { google, drive_v3 } from 'googleapis';
import { env, getIntegrationStatus } from '../../config/env.js';

function createDriveClient(): drive_v3.Drive {
  const status = getIntegrationStatus();

  if (!status.googleDriveConfigured) {
    throw new Error(
      'Google Drive integration is not configured. Set GOOGLE_DRIVE_FOLDER_ID and either OAuth credentials (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN) or Service Account credentials in backend/.env.'
    );
  }

  if (status.googleDriveMode === 'oauth') {
    const oauth2Client = new google.auth.OAuth2(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      env.GOOGLE_REDIRECT_URI || 'http://localhost:5000/api/auth/google/callback'
    );
    oauth2Client.setCredentials({
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
    });
    return google.drive({ version: 'v3', auth: oauth2Client });
  }

  const privateKey = env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n');
  const jwtAuth = new google.auth.JWT({
    email: env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    key: privateKey,
    scopes: ['https://www.googleapis.com/auth/drive.file'],
  });
  return google.drive({ version: 'v3', auth: jwtAuth });
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const statusCode =
        (err as { code?: number; response?: { status?: number } })?.code ||
        (err as { response?: { status?: number } })?.response?.status;

      // Do not retry permanent quota/auth/permission errors
      if (statusCode === 401 || statusCode === 403 || statusCode === 404) {
        throw err;
      }

      if (attempt < maxAttempts) {
        const delayMs = 700 * 2 ** (attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

function formatDriveError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('storageQuotaExceeded') || msg.includes('Service Accounts do not have storage quota')) {
    return 'Google Drive storage quota exceeded or Service Account lacks Shared Drive quota. Configure OAuth 2.0 refresh token for personal Google Drive.';
  }
  if (msg.includes('invalid_grant')) {
    return 'Google OAuth refresh token expired or revoked. Regenerate GOOGLE_REFRESH_TOKEN in Google Cloud Console.';
  }
  return msg;
}

/**
 * Finds or creates a batch subfolder (e.g. Batch_001) inside GOOGLE_DRIVE_FOLDER_ID.
 */
export async function ensureBatchDriveFolder(batchNumber: number): Promise<string> {
  const drive = createDriveClient();
  const folderName = `Batch_${String(batchNumber).padStart(3, '0')}`;
  const parentId = env.GOOGLE_DRIVE_FOLDER_ID;

  try {
    return await withRetry(async () => {
      const q = `name = '${folderName}' and '${parentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
      const existing = await drive.files.list({
        q,
        fields: 'files(id, name)',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });

      if (existing.data.files && existing.data.files.length > 0 && existing.data.files[0].id) {
        return existing.data.files[0].id;
      }

      const created = await drive.files.create({
        requestBody: {
          name: folderName,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [parentId],
        },
        fields: 'id',
        supportsAllDrives: true,
      });

      if (!created.data.id) {
        throw new Error('Google Drive did not return folder ID');
      }
      return created.data.id;
    });
  } catch (err) {
    throw new Error(formatDriveError(err));
  }
}

/**
 * Uploads a processed verified certificate PDF to private Google Drive storage (no public link).
 */
export async function uploadProcessedPdfToDrive(params: {
  folderId: string;
  filename: string;
  pdfBuffer: Buffer;
  certificateId: string;
}): Promise<{ fileId: string; folderId: string }> {
  const drive = createDriveClient();

  try {
    return await withRetry(async () => {
      const existing = await drive.files.list({
        q: `name = '${params.filename.replace(/'/g, "\\'")}' and '${params.folderId}' in parents and trashed = false`,
        fields: 'files(id, name)',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });

      if (existing.data.files && existing.data.files.length > 0 && existing.data.files[0].id) {
        return {
          fileId: existing.data.files[0].id,
          folderId: params.folderId,
        };
      }

      const response = await drive.files.create({
        requestBody: {
          name: params.filename,
          parents: [params.folderId],
          description: `Verified academic certificate ${params.certificateId}`,
        },
        media: {
          mimeType: 'application/pdf',
          body: Readable.from(params.pdfBuffer),
        },
        fields: 'id',
        supportsAllDrives: true,
      });

      if (!response.data.id) {
        throw new Error('Google Drive upload succeeded without returning file ID');
      }

      return {
        fileId: response.data.id,
        folderId: params.folderId,
      };
    });
  } catch (err) {
    throw new Error(formatDriveError(err));
  }
}

/**
 * Streams a private processed PDF file back to an authorized authenticated user.
 */
export async function downloadPdfFromDrive(fileId: string): Promise<Buffer> {
  const drive = createDriveClient();
  try {
    const res = await drive.files.get(
      { fileId, alt: 'media', supportsAllDrives: true },
      { responseType: 'arraybuffer' }
    );
    return Buffer.from(res.data as ArrayBuffer);
  } catch (err) {
    throw new Error(formatDriveError(err));
  }
}
