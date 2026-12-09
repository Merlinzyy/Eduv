import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { getEnvConfig } from '../../server/config/env.js';

function resolveTestDatabaseUrl(rawUrl) {
  const testUrl = (process.env.TEST_DATABASE_URL ?? '').trim();
  const target = testUrl || rawUrl;
  const parsed = new URL(target);
  if (parsed.hostname.endsWith('pooler.supabase.com')) {
    parsed.port = '5432';
  }
  return parsed.toString();
}

export function makeTestEnv(label = 't', extra = {}) {
  const base = getEnvConfig();
  if (!base.databaseUrl || !base.supabaseUrl || !base.supabaseServiceKey) {
    throw new Error('Thiếu DATABASE_URL / SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY trong .env để chạy kiểm thử Supabase.');
  }
  const safeLabel = String(label).toLowerCase().replace(/[^a-z0-9_]/g, '') || 't';
  const runId = `${safeLabel}_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`.toLowerCase();
  return {
    databaseUrl: resolveTestDatabaseUrl(base.databaseUrl),
    dbSsl: base.dbSsl,
    dbSchema: `eduv_test_${runId}`,
    dbPoolMax: 3,
    storagePrefix: `__tests__/${runId}`,
    supabaseUrl: base.supabaseUrl,
    supabaseServiceKey: base.supabaseServiceKey,
    supabaseBucket: base.supabaseBucket || 'chat-images',
    demo: true,
    port: 0,
    host: '127.0.0.1',
    ...extra,
  };
}

async function listObjectsRecursively(storageApi, bucket, folderPath) {
  const paths = [];
  let offset = 0;
  while (true) {
    const { data, error } = await storageApi.from(bucket).list(folderPath, { limit: 1000, offset });
    if (error || !Array.isArray(data) || data.length === 0) break;
    for (const entry of data) {
      const fullPath = folderPath ? `${folderPath}/${entry.name}` : entry.name;
      if (entry.id === null) {
        const nested = await listObjectsRecursively(storageApi, bucket, fullPath);
        paths.push(...nested);
      } else {
        paths.push(fullPath);
      }
    }
    if (data.length < 1000) break;
    offset += data.length;
  }
  return paths;
}

export async function cleanupTestEnv(testEnv, supabaseClient) {
  const errors = [];
  if (testEnv?.dbSchema) {
    if (!/^eduv_test_[a-z0-9_]+$/.test(testEnv.dbSchema)) {
      throw new Error(`Refusing to drop non-test schema: ${testEnv.dbSchema}`);
    }
    const client = new pg.Client({
      connectionString: testEnv.databaseUrl,
      ssl: testEnv.dbSsl ? { rejectUnauthorized: false } : false,
    });
    try {
      await client.connect();
      await client.query(`DROP SCHEMA IF EXISTS "${testEnv.dbSchema}" CASCADE`);
    } catch (err) {
      errors.push(`DB cleanup (${testEnv.dbSchema}): ${err.message}`);
    } finally {
      await client.end().catch(() => {});
    }
  }

  if (supabaseClient && testEnv?.storagePrefix) {
    const bucket = testEnv.supabaseBucket || 'chat-images';
    try {
      const objects = await listObjectsRecursively(supabaseClient.storage, bucket, testEnv.storagePrefix);
      for (let i = 0; i < objects.length; i += 100) {
        const chunk = objects.slice(i, i + 100);
        const { error } = await supabaseClient.storage.from(bucket).remove(chunk);
        if (error) errors.push(`Storage cleanup chunk: ${error.message}`);
      }
    } catch (err) {
      errors.push(`Storage cleanup (${testEnv.storagePrefix}): ${err.message}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join('; '));
  }
}
