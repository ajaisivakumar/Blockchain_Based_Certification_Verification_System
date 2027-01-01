# Backend & Smart Contracts Repository — Academic Certificate Verification System

Express.js + TypeScript + Prisma (Neon PostgreSQL) + PDF/QR Processing + Google Drive API + Solidity/Hardhat smart contracts for **Blockchain-Based Academic Certificate Verification Using Adaptive Batch-Linked Merkle Trees and Parent-Hash Directed Acyclic Graph (PHDAG) on Ethereum**.

## Directory Structure
- `src/` — REST API, JWT auth, Adaptive Batching, Merkle Trees, PHDAG, PDF/QR processing, Google Drive sync, SSE pipeline, Verification engine, Research benchmarks.
- `prisma/` — Prisma schema (`schema.prisma`) and database migrations.
- `blockchain/` — Solidity smart contracts (`CertificateRegistryPHDAG.sol`, `IndividualCertificateRegistry.sol`), Hardhat tests, and Sepolia/local deploy scripts.
- `tests/` — Vitest unit and integration test suites.
- `docs/` — Architecture, algorithms, API reference, Google Drive setup, blockchain deployment, and cloud deployment guides.

## Local Setup & Commands
1. Install backend and blockchain dependencies:
   ```bash
   npm install
   npm run blockchain:install
   ```
2. Copy `.env.example` to `.env` and `blockchain/.env.example` to `blockchain/.env`, filling in your Neon DB URLs, JWT secret, Google Drive OAuth credentials, and Ethereum RPC/contract settings.
3. Generate Prisma client, create initial migration, and create the first Administrator:
   ```bash
   npx prisma generate
   npx prisma migrate dev --name init
   npm run create-admin
   ```
4. Compile & test smart contracts:
   ```bash
   npm run blockchain:test
   ```
5. Deploy contracts (local Hardhat or Sepolia):
   ```bash
   npm run blockchain:deploy:local
   # or
   npm run blockchain:deploy:sepolia
   ```
6. Run backend tests & development server:
   ```bash
   npm test
   npm run dev
   ```

## Render Free Tier Deployment
1. Push this directory as the **`backend`** GitHub repository (make sure `prisma/migrations/` is committed and `.env` is ignored).
2. Create a **New Web Service** on [Render](https://render.com/) connected to the `backend` repository (Root Directory: `.`).
3. Build Command: `npm install && npx prisma generate && npm run build`
4. Start Command: `npx prisma migrate deploy && npm start`
5. Configure all environment variables from `.env.example` in the Render dashboard.

## Documentation
- [Architecture](docs/architecture.md)
- [Algorithms](docs/algorithms.md)
- [API Documentation](docs/api-documentation.md)
- [Google Drive Setup](docs/google-drive-setup.md)
- [Blockchain Deployment](docs/blockchain-deployment.md)
- [Deployment Guide](docs/deployment-guide.md)
