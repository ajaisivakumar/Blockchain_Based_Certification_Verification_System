# System Architecture & Implementation Plan

## 1. Research Architecture Overview

**Title:** Blockchain-Based Academic Certificate Verification Using Adaptive Batch-Linked Merkle Trees and Parent-Hash Directed Acyclic Graph (PHDAG) on Ethereum

This system eliminates the linear per-certificate Ethereum transaction bottleneck while preserving independent cryptographic verifiability, tamper detection, and verifiable batch history using zero-cost infrastructure:

- **Frontend:** React + Vite + TypeScript + Tailwind CSS + React Flow (`@xyflow/react`) + Recharts + MetaMask (`ethers` v6 BrowserProvider) -> Deployed on **Vercel Free Tier**.
- **Backend:** Node.js + Express + TypeScript + Prisma ORM + Multer + `pdf-lib` + `qrcode` + `pdfjs-dist` + `@napi-rs/canvas` + `jsqr` + `googleapis` + Server-Sent Events (SSE) -> Deployed on **Render Free Tier**.
- **Database:** **Neon PostgreSQL** (Free Tier; local PostgreSQL 18 supported for offline development/testing).
- **Blockchain:** Solidity + Hardhat + OpenZeppelin Contracts (`AccessControl`, `MerkleProof`) on **Ethereum Sepolia Testnet** (with **Hardhat Local Node** for ₹0 development and benchmarking).
- **Storage:** **Google Drive API** (OAuth 2.0 refresh token or configured service account) for private storage of processed (`*_Verified.pdf`) certificates; optional Pinata IPFS support when enabled.

## 2. Cryptographic & Processing Pipeline

1. **Folder / Multi-file Upload & Strict PDF Validation:**
   - Accepts PDF folders via `webkitdirectory` / drag-and-drop / multi-file fallback + optional metadata CSV (`filename,student_name,certificate_number,course,issue_date`) or inline metadata entry.
   - Validates PDF magic header (`%PDF-`), MIME type, size bounds (`MAX_FILE_SIZE`), and structural integrity via `pdf-lib` parsing.
   - Stores transient artifacts in PostgreSQL (`JobArtifact`) for Render restart resilience and immediately purges bytes once Google Drive upload finishes.
2. **Original Certificate Hashing (Hash 1):**
   - Computes `originalHash = SHA-256(originalPdfBytes)` using Node.js `crypto`.
   - Enforces `(institutionId, originalHash)` uniqueness in PostgreSQL to prevent accidental duplicate registration.
3. **Adaptive Batch Selection (`src/services/batching`):**
   - Evaluates feasible batch counts $m \in [\lceil N/B_{\max}\rceil, \lfloor N/B_{\min}\rfloor]$ and both balanced and power-of-2-aligned partition candidates.
   - Minimizes multi-objective cost function:
     $$J(P) = w_{\text{cost}} \cdot \hat{C}_{\text{gas}}(P) + w_{\text{time}} \cdot \hat{T}_{\text{proc}}(P) + w_{\text{proof}} \cdot \hat{V}_{\text{proof}}(P)$$
   - Handles $N < B_{\min}$ (including $N = 1$) cleanly and selects equal-sized batches whenever mathematically optimal.
4. **Sorted-Pair Double-Hashed Merkle Tree (`src/services/merkle`):**
   - Deterministic leaf construction:
     `innerLeaf = keccak256(abi.encode(certificateId, originalSha256Bytes32, institutionCodeHash, certNumberHash))`
     `leaf = keccak256(abi.encodePacked(innerLeaf))` (double-hash prevents second-preimage attacks).
   - Sorted-pair internal hashing (`min(a,b) || max(a,b)`) identical to OpenZeppelin `MerkleProof.sol`, promoting unpaired odd leaves cleanly.
5. **Parent-Hash Directed Acyclic Graph (`src/services/phdag`):**
   - Each batch creates a PHDAG node linking to existing head hash(es) (`parentHashes[]` sorted canonically).
   - Deterministic `nodeHash = keccak256(abi.encode(onChainBatchId, merkleRoot, sortedParentHashes, certificateCount, issuerWallet, timestamp, algorithmVersion))`.
   - Supports single-parent sequential chains (honestly documented as a chain-shaped DAG under single-branch issuance) as well as multi-parent tip merges when concurrent heads exist.
   - Validates missing parents, circularity (topological cycle detection), hash consistency, and on-chain head anchoring.
6. **Two-Phase Ethereum Anchoring (`CertificateRegistryPHDAG.sol`):**
   - **Event-based history + minimal on-chain state:** Persistent storage retains only authorized issuer roles, active PHDAG head(s), minimal latest batch anchor map (`batchId -> BatchAnchor` containing `merkleRoot`, `processedMerkleRoot`, `phdagNodeHash`, `issuer`, `revoked` flags/mapping), while full historical metadata/parent arrays emit via indexed Solidity events (`BatchRegistered`, `BatchFinalDocumentsCommitted`, `CertificateRevoked`) to minimize persistent storage gas.
   - **Phase A (Batch Registration):** Issuer signs `registerBatch(...)` via MetaMask -> backend validates tx receipt & event logs.
   - **Phase B (QR Code Embedding & Hash 2 Commitment):** After Phase A confirms, backend generates QR pointing to `${QR_BASE_URL}/verify/${certificateId}`, embeds it into the bottom-right corner with white quiet zone (detecting potential content overlap), saves `*_Verified.pdf`, computes `processedHash = SHA-256(processedPdfBytes)`, builds `processedMerkleRoot` per batch, and Issuer commits `commitBatchFinalHashes(...)` on-chain (`finalAnchorTransactionHash`). Thus, **the final distributed PDF is cryptographically bound on-chain**, never relying solely on a database-stored hash.
7. **Google Drive Private Archival & Cleanup:**
   - Creates `Batch_XXX` subfolders under `GOOGLE_DRIVE_FOLDER_ID` and uploads `*_Verified.pdf` sequentially with retry & idempotency.
   - Purges transient `JobArtifact` bytes from PostgreSQL once uploaded.

## 3. Verification Engine

Verification never trusts QR URLs or database rows alone:
1. Validate PDF structure and extract QR code (page rasterization via `pdfjs-dist` + `@napi-rs/canvas` -> `jsqr` decoding, checking bottom-right ROI first, then full pages).
2. Extract `certificateId` and fetch record + batch + PHDAG + contract metadata.
3. Compute `SHA-256` of the uploaded PDF and verify:
   - Exact match against `processedHash` (prevents copied QR on fake PDF or edited PDF).
   - Inclusion of `processedHash` in on-chain `processedMerkleRoot` via `processedMerkleProof` (authenticates processed PDF against Ethereum, not just DB).
   - Inclusion of original certificate fingerprint in on-chain `merkleRoot` via `merkleProof` (Solidity-equivalent verification + optional on-chain `verifyCertificateProof` check).
   - Full PHDAG ancestor chain integrity (`nodeHash` recomputation, parent existence, cycle absence, and on-chain `BatchRegistered` log validation).
   - Authorized issuer check & live on-chain revocation status (`isCertificateRevoked(certificateId)`).
4. Gracefully returns `BLOCKCHAIN_UNAVAILABLE` if RPC node cannot be reached, rather than falsely flagging a valid certificate as fake.

## 4. Phased Implementation Plan

- **Phase 1:** Monorepo scaffolding, `.env.example` templates, Prisma schema, local PostgreSQL migration.
- **Phase 2:** Core cryptographic modules (`hashing`, `batching`, `merkle`, `phdag`) + comprehensive Vitest unit tests.
- **Phase 3:** Solidity contract `CertificateRegistryPHDAG.sol`, Hardhat tests, deployment & ABI export scripts.
- **Phase 4:** Express server, env validation, JWT RBAC auth, Multer upload, job persistence, SSE live stream, blockchain verification service.
- **Phase 5:** QR generation, PDF embedding + overlap detector, PDF-to-QR extractor, Verification engine, Google Drive OAuth/service-account sync with retries.
- **Phase 6:** React frontend (Enterprise Navy SaaS layout, Dashboard, Register Certificates + live SSE console/table, Verify Certificate + QR direct landing, History & Settings).
- **Phase 7:** Research Explorers (React Flow Merkle Tree Explorer, React Flow PHDAG Explorer, Adaptive Batching Panel + Fixed vs Adaptive Recharts, 10–10,000 Benchmark Runner & CSV export).
- **Phase 8:** Full integration/E2E verification with synthetic PDFs, local Hardhat test run, and complete `README.md` + `docs/`.
