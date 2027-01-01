# REST API Documentation

Base URL (local): `http://localhost:5000`

## Health & System
- `GET /api/health` — Returns backend environment, network/chain ID, and free-tier integration status (DB, JWT, Google Drive, Ethereum RPC, Contract, optional IPFS).

## Authentication & Administration
- `POST /api/auth/login` — Email/password login returning JWT and user/institution profile.
- `POST /api/auth/register` — Public registration strictly restricted to `VERIFIER` role.
- `GET /api/auth/me` — Authenticated user profile.
- `GET /api/auth/institutions` (`ADMIN`, `ISSUER`) — List registered university institutions.
- `POST /api/auth/institutions` (`ADMIN`) — Register a new institution (`name`, `code`, `issuerWallet`).
- `POST /api/auth/institutions/:id/authorize` (`ADMIN`) — Verify `IssuerAuthorized` Ethereum txHash and mark institution `AUTHORIZED`.
- `POST /api/auth/users/issuer` (`ADMIN`) — Provision a `ISSUER` user account linked to an institution.

## Bulk Certificate Processing Jobs
- `POST /api/jobs` (`ISSUER`, `ADMIN`) — Multipart upload (`certificates[]` PDFs, optional `metadataCsv`, optional `metadataJson`, `folderName`). Validates PDFs, detects duplicates, creates persistent job in `CREATED` state.
- `PUT /api/jobs/:id/metadata` (`ISSUER`, `ADMIN`) — Update certificate metadata before starting processing.
- `GET /api/jobs` — List processing jobs.
- `GET /api/jobs/:id` — Full job state including batches, certificates, rejected files, and optimization result.
- `GET /api/jobs/:id/events` — Persisted processing event log (`?stage=&certificateId=`).
- `GET /api/jobs/:id/stream` — Server-Sent Events (SSE) endpoint emitting `snapshot` + real-time `progress` events.
- `GET /api/jobs/:id/report` — Download complete JSON processing report.
- `POST /api/jobs/:id/start` (`ISSUER`, `ADMIN`) — Start asynchronous processing pipeline.
- `POST /api/jobs/:id/cancel` (`ISSUER`, `ADMIN`) — Request graceful cancellation.
- `POST /api/jobs/:id/retry` (`ISSUER`, `ADMIN`) — Resume failed job from last persisted checkpoint without repeating confirmed blockchain txs.

## Certificates
- `GET /api/certificates` — Search registered certificates (`?search=&batchId=`).
- `GET /api/certificates/:id` — Full certificate record, proofs, hashes, and batch/PHDAG link.
- `GET /api/certificates/:id/download` — Stream processed `*_Verified.pdf` from private Google Drive (or pending buffer).
- `POST /api/certificates/:id/revoke` (`ISSUER`, `ADMIN`) — Verify `CertificateRevoked` Ethereum txHash and mark certificate revoked.

## Verification (Public & Authenticated)
- `POST /api/verify/upload` — Upload one PDF (`certificate` field). Runs PDF validation, QR extraction, SHA-256 check against `processedHash`, Merkle proof check, processed-document Merkle check, PHDAG history validation, live Ethereum verification, and revocation check.
- `GET /api/verify/:certificateId` — Public QR landing lookup returning non-sensitive verification summary and live on-chain check.
- `GET /api/verify/history/logs` (Authenticated) — Historical verification audit logs.

## Batches, Merkle Trees, PHDAG & Blockchain
- `GET /api/batches` — List registered batches.
- `GET /api/batches/:id` — Batch detail.
- `GET /api/batches/:id/merkle-tree` — Tree topology nodes, root, and leaf proofs for React Flow Explorer.
- `GET /api/batches/:id/proofs` — All certificate proofs for the batch.
- `POST /api/batches/:id/verify-proof` — Execute live Merkle proof verification for a certificate in the batch.
- `GET /api/phdag` — List all PHDAG nodes and parent edges.
- `GET /api/phdag/:nodeHash` — Inspect individual PHDAG node.
- `POST /api/phdag/validate` — Run complete PHDAG graph validation + Ethereum `BatchRegistered` log cross-check.
- `GET /api/blockchain/config` — Active contract ABI, address, chain ID, and live RPC summary.
- `POST /api/blockchain/prepare` — Retrieve pending Phase A (`registerBatch`) or Phase B (`commitBatchFinalHashes`) payloads for MetaMask signing.
- `POST /api/blockchain/confirm` — Validate submitted Ethereum txHash against RPC receipt and contract logs and resume pipeline.
- `GET /api/blockchain/transactions` — List verified blockchain transaction records.

## Dashboard & Research Evaluation
- `GET /api/dashboard/stats` — Live PostgreSQL metrics and recent activity.
- `POST /api/experiments/simulate-adaptive` — Run interactive Adaptive Batching simulation.
- `POST /api/experiments/run` — Execute synthetic benchmark (10 to 10,000 certificates) comparing Approaches A, B, and C.
- `GET /api/experiments` — List stored benchmark experiments.
- `GET /api/experiments/:id/export` — Download CSV report for an experiment.
