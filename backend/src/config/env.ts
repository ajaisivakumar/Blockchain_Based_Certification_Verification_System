import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const boolStr = z
  .string()
  .optional()
  .transform((val) => val === 'true' || val === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  CLIENT_URL: z.string().optional().default('http://localhost:5173'),
  BACKEND_URL: z.string().optional().default('http://localhost:5000'),

  DATABASE_URL: z.string().optional().default(''),
  DIRECT_URL: z.string().optional().default(''),

  JWT_SECRET: z.string().optional().default(''),
  JWT_EXPIRES_IN: z.string().default('1d'),
  BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(8).max(15).default(12),

  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),
  GOOGLE_REFRESH_TOKEN: z.string().optional().default(''),
  GOOGLE_REDIRECT_URI: z.string().optional().default(''),
  GOOGLE_DRIVE_FOLDER_ID: z.string().optional().default(''),

  GOOGLE_SERVICE_ACCOUNT_EMAIL: z.string().optional().default(''),
  GOOGLE_PRIVATE_KEY: z.string().optional().default(''),

  ETHEREUM_NETWORK: z.string().default('sepolia'),
  ETHEREUM_RPC_URL: z.string().optional().default(''),
  CHAIN_ID: z.coerce.number().int().positive().default(11155111),
  CONTRACT_ADDRESS: z.string().optional().default(''),
  BLOCK_EXPLORER_URL: z.string().optional().default('https://sepolia.etherscan.io'),

  MAX_FILE_SIZE: z.coerce.number().int().positive().default(10 * 1024 * 1024),
  MAX_FILES_PER_JOB: z.coerce.number().int().positive().default(1000),
  ALLOWED_FILE_TYPES: z.string().default('application/pdf'),

  QR_BASE_URL: z.string().optional().default(''),
  QR_SIZE: z.coerce.number().int().min(48).max(220).default(90),
  QR_MARGIN: z.coerce.number().int().min(4).max(80).default(15),
  QR_PAGE_RULE: z.enum(['first', 'last']).default('first'),

  MIN_BATCH_SIZE: z.coerce.number().int().min(1).default(5),
  MAX_BATCH_SIZE: z.coerce.number().int().min(1).default(100),
  DEFAULT_BATCH_SIZE: z.coerce.number().int().min(1).default(25),
  BATCH_COST_WEIGHT: z.coerce.number().min(0).max(1).default(0.5),
  BATCH_TIME_WEIGHT: z.coerce.number().min(0).max(1).default(0.3),
  BATCH_PROOF_WEIGHT: z.coerce.number().min(0).max(1).default(0.2),

  PHDAG_VERSION: z.coerce.number().int().positive().default(1),
  PHDAG_ENABLED: boolStr.default('true'),

  IPFS_ENABLED: boolStr.default('false'),
  PINATA_JWT: z.string().optional().default(''),
  PINATA_GATEWAY_URL: z.string().optional().default(''),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export type AppEnv = z.infer<typeof envSchema>;

function parseAndValidateEnv(): AppEnv {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const cfg = parsed.data;

  if (cfg.MIN_BATCH_SIZE > cfg.MAX_BATCH_SIZE) {
    throw new Error('MIN_BATCH_SIZE cannot exceed MAX_BATCH_SIZE');
  }

  if (cfg.IPFS_ENABLED && !cfg.PINATA_JWT) {
    throw new Error('IPFS_ENABLED=true requires PINATA_JWT to be configured');
  }

  if (cfg.NODE_ENV === 'production') {
    if (!cfg.DATABASE_URL) {
      throw new Error('DATABASE_URL is required in production');
    }
    if (!cfg.JWT_SECRET || cfg.JWT_SECRET.length < 32) {
      throw new Error('JWT_SECRET (>= 32 characters) is required in production');
    }
  }

  return cfg;
}

export const env: AppEnv = parseAndValidateEnv();

export interface IntegrationStatus {
  databaseConfigured: boolean;
  jwtConfigured: boolean;
  googleDriveMode: 'oauth' | 'service_account' | 'unconfigured';
  googleDriveConfigured: boolean;
  ethereumConfigured: boolean;
  contractConfigured: boolean;
  ipfsEnabled: boolean;
  ipfsConfigured: boolean;
  missingForFullProduction: string[];
}

export function getIntegrationStatus(): IntegrationStatus {
  const hasOAuth = Boolean(
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN
  );
  const hasServiceAccount = Boolean(
    env.GOOGLE_SERVICE_ACCOUNT_EMAIL && env.GOOGLE_PRIVATE_KEY
  );
  const googleDriveMode: IntegrationStatus['googleDriveMode'] = hasOAuth
    ? 'oauth'
    : hasServiceAccount
      ? 'service_account'
      : 'unconfigured';

  const googleDriveConfigured =
    googleDriveMode !== 'unconfigured' && Boolean(env.GOOGLE_DRIVE_FOLDER_ID);
  const ethereumConfigured = Boolean(env.ETHEREUM_RPC_URL);
  const contractConfigured = Boolean(
    env.CONTRACT_ADDRESS && /^0x[a-fA-F0-9]{40}$/.test(env.CONTRACT_ADDRESS)
  );
  const databaseConfigured = Boolean(env.DATABASE_URL);
  const jwtConfigured = Boolean(env.JWT_SECRET);

  const missingForFullProduction: string[] = [];
  if (!databaseConfigured) missingForFullProduction.push('DATABASE_URL (Neon PostgreSQL)');
  if (!jwtConfigured) missingForFullProduction.push('JWT_SECRET');
  if (!googleDriveConfigured) {
    missingForFullProduction.push(
      'Google Drive credentials (OAuth Client ID/Secret/Refresh Token or Service Account) + GOOGLE_DRIVE_FOLDER_ID'
    );
  }
  if (!ethereumConfigured) missingForFullProduction.push('ETHEREUM_RPC_URL');
  if (!contractConfigured) missingForFullProduction.push('CONTRACT_ADDRESS');

  return {
    databaseConfigured,
    jwtConfigured,
    googleDriveMode,
    googleDriveConfigured,
    ethereumConfigured,
    contractConfigured,
    ipfsEnabled: env.IPFS_ENABLED,
    ipfsConfigured: env.IPFS_ENABLED ? Boolean(env.PINATA_JWT) : false,
    missingForFullProduction,
  };
}
