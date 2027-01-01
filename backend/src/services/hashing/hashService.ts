import crypto from 'node:crypto';
import { AbiCoder, keccak256, toUtf8Bytes } from 'ethers';

const abiCoder = AbiCoder.defaultAbiCoder();

/**
 * Computes raw SHA-256 hex digest (64 lowercase hex characters) of a file buffer.
 */
export function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Converts a 64-character SHA-256 hex string (with or without 0x) to 0x-prefixed bytes32.
 */
export function sha256HexToBytes32(hex: string): string {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (!/^[a-fA-F0-9]{64}$/.test(clean)) {
    throw new Error(`Invalid SHA-256 hex string: expected 64 hex chars, got length ${clean.length}`);
  }
  return `0x${clean.toLowerCase()}`;
}

/**
 * Generates a deterministic, readable unique Certificate ID bound to institution and original SHA-256.
 */
export function generateCertificateId(institutionId: string, originalHashHex: string): string {
  const digest = crypto
    .createHash('sha256')
    .update(`${institutionId}:${originalHashHex.toLowerCase()}`)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
  return `CERT-${digest}`;
}

/**
 * Generates deterministic bytes32 on-chain Batch ID from jobId and batchNumber.
 */
export function computeOnChainBatchId(jobId: string, batchNumber: number): string {
  return keccak256(toUtf8Bytes(`${jobId}:batch:${batchNumber}`));
}

/**
 * Constructs a double-hashed Merkle leaf cryptographically binding the certificate ID,
 * original PDF SHA-256 fingerprint, institution ID, and certificate number.
 * Double-hashing provides domain separation against second-preimage attacks.
 */
export function computeCertificateMerkleLeaf(params: {
  certificateId: string;
  originalHashHex: string;
  institutionId: string;
  certificateNumber?: string | null;
}): { innerLeaf: string; leaf: string } {
  const originalBytes32 = sha256HexToBytes32(params.originalHashHex);
  const institutionHash = keccak256(toUtf8Bytes(params.institutionId));
  const certNumHash = keccak256(toUtf8Bytes((params.certificateNumber ?? '').trim()));

  const innerLeaf = keccak256(
    abiCoder.encode(
      ['string', 'bytes32', 'bytes32', 'bytes32'],
      [params.certificateId, originalBytes32, institutionHash, certNumHash]
    )
  );
  const leaf = keccak256(innerLeaf);
  return { innerLeaf, leaf };
}

/**
 * Constructs a double-hashed leaf binding the final QR-embedded PDF hash
 * to the original certificate ID and original SHA-256 hash.
 */
export function computeProcessedDocumentLeaf(params: {
  certificateId: string;
  originalHashHex: string;
  processedHashHex: string;
}): { innerLeaf: string; leaf: string } {
  const originalBytes32 = sha256HexToBytes32(params.originalHashHex);
  const processedBytes32 = sha256HexToBytes32(params.processedHashHex);

  const innerLeaf = keccak256(
    abiCoder.encode(
      ['string', 'bytes32', 'bytes32'],
      [params.certificateId, originalBytes32, processedBytes32]
    )
  );
  const leaf = keccak256(innerLeaf);
  return { innerLeaf, leaf };
}
