# Cryptographic & Optimization Algorithms Specification

## 1. Original & Processed Two-Hash Integrity Binding

1. **Original Certificate Hash (`originalHash`):**
   - Computed over the untouched uploaded PDF bytes via `crypto.createHash('sha256').update(buffer).digest('hex')`.
   - Stored with unique index `(institutionId, originalHash)` to block accidental duplicate certificate registrations.
2. **Double-Hashed Merkle Leaf (`merkleLeaf`):**
   ```text
   innerLeaf = keccak256(abi.encode(
       string certificateId,
       bytes32 originalSha256,
       bytes32 keccak256(institutionId),
       bytes32 keccak256(certificateNumber)
   ))
   merkleLeaf = keccak256(abi.encodePacked(innerLeaf))
   ```
   Double-hashing provides domain separation so internal tree hashes cannot collide with leaf encodings.
3. **Final Processed Document Hash (`processedHash`) & Commitment (`processedMerkleRoot`):**
   - After Phase A confirms `BatchRegistered`, the backend generates a QR code pointing to `${QR_BASE_URL}/verify/${certificateId}` and embeds it into the bottom-right corner with a white quiet-zone shield.
   - Embedding modifies the PDF bytes, producing `processedHash = SHA-256(processedPdfBytes)`.
   - A second leaf `processedMerkleLeaf = keccak256(keccak256(abi.encode(certificateId, originalHashBytes32, processedHashBytes32)))` is aggregated per batch into `processedMerkleRoot` and anchored on Ethereum via `commitBatchFinalHashes(batchId, processedMerkleRoot)`.
   - This prevents circular self-hashing and guarantees that copying a valid QR onto another PDF fails verification immediately (`DOCUMENT_MODIFIED` + on-chain `verifyProcessedDocumentProof` mismatch).

## 2. Adaptive Batch Selection (`adaptiveBatchingService.ts`)

### Inputs & Constraints
- $N$: valid certificate count
- $B_{\min}$ (`MIN_BATCH_SIZE`, default 5), $B_{\max}$ (`MAX_BATCH_SIZE`, default 100)
- $T_{\max}$: maximum preparation latency per batch (30,000 ms)
- $D_{\max}$: maximum Merkle proof depth (10)
- Weights: $w_{\text{cost}} + w_{\text{time}} + w_{\text{proof}} = 1$ (defaults `0.5, 0.3, 0.2`)

### Candidate Generation & Objective Function
- When $N \le B_{\min}$ (including $N = 1$), a single batch $[N]$ is chosen.
- Otherwise, feasible batch counts $m \in [\lceil N/B_{\max}\rceil, \lfloor N/B_{\min}\rfloor]$ generate both balanced partitions and power-of-2-aligned partitions (reducing tree padding/depth variance).
- For every feasible candidate $P = [b_1, \dots, b_m]$, we evaluate:
  - Total estimated Ethereum gas (Phase A batch registration + PHDAG parent linking + Phase B final document root commitment)
  - Total estimated processing & confirmation latency
  - Certificate-weighted average Merkle proof size ($32 \times \lceil \log_2 b_i \rceil$ bytes)
- Values are min-max normalized across candidates and minimized via:
  $$J(P) = w_{\text{cost}} \cdot \hat{C}_{\text{gas}}(P) + w_{\text{time}} \cdot \hat{T}_{\text{proc}}(P) + w_{\text{proof}} \cdot \hat{V}_{\text{proof}}(P)$$
- Equal batch sizes are selected naturally whenever optimal; every decision stores full inputs, candidates, and rationale in `BatchOptimizationResult`.

## 3. Sorted-Pair Merkle Trees (`merkleService.ts`)

- Compatible byte-for-byte with OpenZeppelin `MerkleProof.verifyCalldata`.
- Internal nodes hash pairs deterministically by sorting `(left <= right)` before `keccak256(concat([min, max]))`.
- Odd leaf counts promote the unpaired node without duplicating leaves (preventing second-preimage/duplicate-leaf vulnerabilities).

## 4. Parent-Hash Directed Acyclic Graph (`phdagService.ts`)

- Each batch produces a PHDAG node:
  ```text
  nodeHash = keccak256(abi.encode(
      bytes32 onChainBatchId,
      bytes32 merkleRoot,
      bytes32[] sortedParentHashes,
      uint256 certificateCount,
      address issuerWallet,
      uint256 timestamp,
      uint256 algorithmVersion
  ))
  ```
- **Genesis node:** `parentHashes = []`.
- **Sequential & Merge rules:** Single-branch issuance links to the current head (honestly documented as a **chain-shaped DAG**); when concurrent heads exist, `canonicalizeParentHashes` deduplicates and sorts all head hashes to merge branches deterministically.
- **Validation:** Detects missing parents, unsorted parents, hash tampering, Merkle root mismatch, circular dependencies (3-color DFS), and Ethereum `BatchRegistered` event divergence.

## 5. Event-Based Anchoring vs Persistent Storage Trade-Off

- **Persistent Storage (minimal):** Stores `latestPhdagHead`, `totalBatches`, `knownPhdagNodes[hash]`, `revokedLeaves[leaf]`, and per-batch `BatchAnchor` structs (`merkleRoot`, `processedMerkleRoot`, `phdagNodeHash`, `issuer`).
- **Event-Based Anchoring:** Full `parentHashes[]`, `certificateCount`, `phdagTimestamp`, `algorithmVersion`, and revocation reasons emit via indexed Solidity events (`BatchRegistered`, `BatchFinalDocumentsCommitted`, `CertificateRevoked`) rather than dynamic on-chain arrays, saving substantial `SSTORE` gas while still enabling full historical verification directly against Ethereum logs.
