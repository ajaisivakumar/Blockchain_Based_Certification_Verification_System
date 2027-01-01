# Full Zero-Cost Cloud Deployment Guide (Neon + Render + Vercel)

## 1. Database: Neon PostgreSQL (Free Tier)
1. Sign up at [neon.tech](https://neon.tech/) (free tier, no credit card required).
2. Create a project and database (e.g. `cert_verification`).
3. Copy both connection strings from the Neon dashboard:
   - Pooled connection string -> `DATABASE_URL`
   - Direct (non-pooled) connection string -> `DIRECT_URL`
4. Run Prisma migrations against Neon from `backend/`:
   ```bash
   npx prisma migrate deploy
   npm run create-admin
   ```

## 2. Backend: Render Web Service (Free Tier)
1. Push the `backend/` folder to your **`backend`** GitHub repository (verify `.env` and `blockchain/.env` are ignored by `.gitignore`, and `prisma/migrations/` is committed).
2. In [Render](https://render.com/), create a **New Web Service** connected to your `backend` repository (or use the included `render.yaml` blueprint).
3. Root Directory: `.` (leave blank since `backend` is its own repository)
4. Build Command: `npm install && npx prisma generate && npm run build`
5. Start Command: `npx prisma migrate deploy && npm start`
6. Add all environment variables from `.env.example` in the Render Environment tab (`DATABASE_URL`, `DIRECT_URL`, `JWT_SECRET`, `CLIENT_URL`, `BACKEND_URL`, `QR_BASE_URL`, Google Drive credentials, `ETHEREUM_RPC_URL`, `CONTRACT_ADDRESS`, `CHAIN_ID=11155111`).

## 3. Frontend: Vercel (Free Tier)
1. Push the `frontend/` folder to your **`frontend`** GitHub repository.
2. In [Vercel](https://vercel.com/), import your `frontend` GitHub repository.
3. Set **Root Directory** to `.` (default).
4. Framework Preset: `Vite`.
5. Add Environment Variables (`frontend/.env.example`):
   - `VITE_API_BASE_URL`: Your Render backend URL (`https://your-service.onrender.com`)
   - `VITE_CHAIN_ID`: `11155111`
   - `VITE_CONTRACT_ADDRESS`: Deployed Sepolia `CertificateRegistryPHDAG` address
   - `VITE_BLOCK_EXPLORER_URL`: `https://sepolia.etherscan.io`
6. Deploy! `vercel.json` automatically configures SPA fallback routing for direct QR verification URLs (`/verify/:certificateId`).
7. Update `CLIENT_URL` and `QR_BASE_URL` on Render to your live Vercel URL so newly generated QR codes point to your deployed verifier.
