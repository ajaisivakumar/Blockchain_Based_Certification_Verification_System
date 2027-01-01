# Free Google Drive API Setup Guide (₹0)

Google Drive serves as the private archival storage for processed (`*_Verified.pdf`) academic certificates, organized automatically into `Batch_001/`, `Batch_002/`, etc.

> **Important:** Personal Google accounts **cannot** use a Service Account's empty quota for My Drive uploads (`storageQuotaExceeded`). Use **OAuth 2.0 with a Refresh Token** for personal Google Drive (15 GB free), or a Google Workspace Shared Drive if using a Service Account.

## Step 1: Create a Google Cloud Project & Enable Drive API (Free)
1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a new project (e.g., `academic-cert-verification`). No billing account is required.
2. Go to **APIs & Services -> Library**, search for **Google Drive API**, and click **Enable**.

## Step 2: Configure OAuth Consent Screen
1. Go to **APIs & Services -> OAuth consent screen**.
2. Choose **External**, fill in App Name and your email, and save.
3. Under **Test users**, add your own Gmail address (while in Testing status, or publish to avoid 7-day token expiration in test mode — note: for personal prototype Testing mode works immediately, and moving consent screen to **In Production** without restricted verification prompts keeps refresh tokens long-lived).
4. Add scope: `https://www.googleapis.com/auth/drive.file`.

## Step 3: Create OAuth 2.0 Client Credentials
1. Go to **APIs & Services -> Credentials -> Create Credentials -> OAuth client ID**.
2. Application type: **Web application**.
3. Add Authorized redirect URI: `https://developers.google.com/oauthplayground` (for generating your refresh token) or your backend callback URL.
4. Copy the generated **Client ID** (`GOOGLE_CLIENT_ID`) and **Client Secret** (`GOOGLE_CLIENT_SECRET`).

## Step 4: Obtain Refresh Token (Free via OAuth Playground)
1. Open [Google OAuth 2.0 Playground](https://developers.google.com/oauthplayground/).
2. Click the gear icon (top right) -> check **Use your own OAuth credentials** -> paste your `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
3. In Step 1 (left panel), enter `https://www.googleapis.com/auth/drive.file` and click **Authorize APIs**. Sign in with your Google account and grant permission.
4. In Step 2, click **Exchange authorization code for tokens**.
5. Copy the **Refresh token** (`GOOGLE_REFRESH_TOKEN`).

## Step 5: Create Destination Root Folder
1. Open Google Drive (`drive.google.com`) and create a private folder named `Academic_Certificate_Storage`.
2. Open the folder and copy the Folder ID from the URL (`https://drive.google.com/drive/folders/<GOOGLE_DRIVE_FOLDER_ID>`).

## Step 6: Configure `backend/.env`
```env
GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-client-secret
GOOGLE_REFRESH_TOKEN=your-refresh-token
GOOGLE_REDIRECT_URI=https://developers.google.com/oauthplayground
GOOGLE_DRIVE_FOLDER_ID=your-folder-id
```
Never commit `.env` to GitHub.
