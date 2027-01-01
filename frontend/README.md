# Frontend Repository — Academic Certificate Verification System

React + Vite + TypeScript + Tailwind CSS + React Flow + Recharts + Ethers.js v6 frontend for **Blockchain-Based Academic Certificate Verification Using Adaptive Batch-Linked Merkle Trees and Parent-Hash Directed Acyclic Graph (PHDAG) on Ethereum**.

## Local Setup
1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in:
   - `VITE_API_BASE_URL=http://localhost:5000`
   - `VITE_CHAIN_ID=11155111` (or `31337` for local Hardhat)
   - `VITE_CONTRACT_ADDRESS=0x...`
   - `VITE_BLOCK_EXPLORER_URL=https://sepolia.etherscan.io`
3. Start development server:
   ```bash
   npm run dev
   ```

## Vercel Free Tier Deployment
1. Push this directory as the **`frontend`** GitHub repository.
2. Import the `frontend` repository in [Vercel](https://vercel.com/) (Root Directory: `.`, Framework: `Vite`).
3. Set `VITE_API_BASE_URL`, `VITE_CHAIN_ID`, `VITE_CONTRACT_ADDRESS`, and `VITE_BLOCK_EXPLORER_URL` in Vercel Environment Variables.
4. `vercel.json` automatically configures SPA routing for direct QR verification links (`/verify/:certificateId`).
