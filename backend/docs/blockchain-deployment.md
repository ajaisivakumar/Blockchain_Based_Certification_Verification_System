# Blockchain Testing & Deployment Guide (Hardhat + Sepolia)

## 1. Local Development with Hardhat (₹0, No Internet Needed)

1. Compile contracts and run automated Solidity tests (from the `backend/` repository):
   ```bash
   npm run blockchain:test
   ```
2. Start a persistent local Ethereum node (Chain ID `31337`):
   ```bash
   npm run blockchain:node
   ```
3. In a second terminal, deploy `CertificateRegistryPHDAG` and export ABIs to `src/config/abi` (and sibling `../frontend/src/config/abi` if present):
   ```bash
   npm run blockchain:deploy:local
   ```
4. Copy the printed `CertificateRegistryPHDAG` address into `backend/.env` (`CONTRACT_ADDRESS`, `ETHEREUM_RPC_URL=http://127.0.0.1:8545`, `CHAIN_ID=31337`, `ETHEREUM_NETWORK=localhost`) and `frontend/.env` (`VITE_CONTRACT_ADDRESS`, `VITE_CHAIN_ID=31337`).
5. Import one of Hardhat's local test private keys into MetaMask on network `http://127.0.0.1:8545` (Chain ID `31337`) for local testing only.

## 2. Ethereum Sepolia Testnet Deployment (₹0)

1. **Free Sepolia RPC URL:**
   - Create a free account on [Alchemy](https://www.alchemy.com/), [Infura](https://www.infura.io/), or use a free public Sepolia RPC endpoint (e.g., from Chainlist / Alchemy free tier).
2. **Free Sepolia Test ETH:**
   - Create/use a MetaMask test wallet and claim free Sepolia ETH from a public faucet (e.g., Google Cloud Web3 Sepolia Faucet, Alchemy Sepolia Faucet, or Chainlink Faucet).
3. Configure `blockchain/.env` (copy from `blockchain/.env.example`):
   ```env
   SEPOLIA_RPC_URL=https://eth-sepolia.g.alchemy.com/v2/YOUR_FREE_KEY
   DEPLOYER_PRIVATE_KEY=YOUR_TEST_WALLET_PRIVATE_KEY
   INITIAL_ADMIN_ADDRESS=YOUR_ADMIN_METAMASK_ADDRESS
   INITIAL_ISSUER_ADDRESS=YOUR_ISSUER_METAMASK_ADDRESS
   ```
4. Deploy to Sepolia and export ABI:
   ```bash
   cd blockchain
   npm run deploy:sepolia
   ```
5. Update `CONTRACT_ADDRESS` in `backend/.env` (and Render dashboard) and `VITE_CONTRACT_ADDRESS` in `frontend/.env` (and Vercel dashboard).
   Note: Never commit `blockchain/.env` or deployer private keys to Git.
