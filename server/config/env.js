import dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const projectRoot = resolve(__dirname, '..', '..');

dotenv.config({ path: resolve(projectRoot, '.env'), quiet: true });
dotenv.config({ path: resolve(projectRoot, 'server', '.env'), quiet: true });

export function getEnvConfig() {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST || '0.0.0.0';
  const databaseUrl = (process.env.DATABASE_URL ?? '').trim();
  const dbSchema = (process.env.DB_SCHEMA ?? '').trim();
  const parsedPoolMax = Number(process.env.DB_POOL_MAX ?? 15);
  const dbPoolMax = Number.isFinite(parsedPoolMax) && parsedPoolMax > 0 ? parsedPoolMax : 15;
  const dbSsl = process.env.DB_SSL !== 'false';
  const storagePrefix = (process.env.STORAGE_PREFIX ?? '').trim();

  const jwtSecret = process.env.JWT_SECRET || 'eduv_dev_secret_key_change_in_production_2026';
  const jwtExpiresIn = process.env.JWT_EXPIRES_IN || '7d';
  const signedUrlSecret = process.env.SIGNED_URL_SECRET || `${jwtSecret}:signed-storage`;
  const signedUrlTtlSeconds = Number(process.env.SIGNED_URL_TTL_SECONDS ?? 300);

  const supabaseUrl = (process.env.SUPABASE_URL ?? '').trim();
  const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  const supabaseBucket = process.env.SUPABASE_CHAT_BUCKET || 'chat-images';

  const paymentDemoMode = process.env.PAYMENT_DEMO_MODE !== 'false';
  const bankName = process.env.BANK_NAME || 'Techcombank';
  const bankBin = process.env.BANK_BIN || '970407';
  const bankAccountNo = process.env.BANK_ACCOUNT_NO || '19038888666688';
  const bankAccountHolder = process.env.BANK_ACCOUNT_HOLDER || 'CONG TY CO PHAN GIAO DUC EDUV';

  const parsedFee = Number(process.env.PLATFORM_FEE_RATE ?? 0.072);
  const platformFeeRate = Number.isFinite(parsedFee) ? parsedFee : 0.072;

  const demo = process.env.EDUV_DEMO !== '0';
  const tileUrl = process.env.EDUV_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  return {
    port,
    host,
    databaseUrl,
    dbSchema,
    dbPoolMax,
    dbSsl,
    storagePrefix,
    jwtSecret,
    jwtExpiresIn,
    signedUrlSecret,
    signedUrlTtlSeconds: Number.isFinite(signedUrlTtlSeconds) ? signedUrlTtlSeconds : 300,
    supabaseUrl,
    supabaseServiceKey,
    supabaseBucket,
    paymentDemoMode,
    bankName,
    bankBin,
    bankAccountNo,
    bankAccountHolder,
    platformFeeRate,
    demo,
    tileUrl,
  };
}
