import { env } from '../../config/env.js';

/**
 * Optional IPFS Pinata upload service (only active when IPFS_ENABLED=true and PINATA_JWT is set).
 */
export async function pinCertificateToIpfs(params: {
  filename: string;
  buffer: Buffer;
  certificateId: string;
}): Promise<string | null> {
  if (!env.IPFS_ENABLED) {
    return null;
  }
  if (!env.PINATA_JWT) {
    throw new Error('IPFS_ENABLED is true but PINATA_JWT is not configured');
  }

  const form = new FormData();
  const blob = new Blob([new Uint8Array(params.buffer)], { type: 'application/pdf' });
  form.append('file', blob, params.filename);
  form.append(
    'pinataMetadata',
    JSON.stringify({
      name: `${params.certificateId}_${params.filename}`,
    })
  );

  const response = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.PINATA_JWT}`,
    },
    body: form,
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Pinata IPFS upload failed (${response.status}): ${body}`);
  }

  const data = (await response.json()) as { IpfsHash?: string };
  return data.IpfsHash ?? null;
}
