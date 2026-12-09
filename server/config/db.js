import pg from 'pg';
import { getEnvConfig } from './env.js';

const { Pool } = pg;
const SCHEMA_NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;

function validateSchemaName(schema) {
  if (!schema) return '';
  if (!SCHEMA_NAME_RE.test(schema)) {
    throw new Error(`Tên schema PostgreSQL không hợp lệ: "${schema}"`);
  }
  return schema;
}

function createPgPoolAdapter(databaseUrl, useSsl, { schema = '', poolMax = 15 } = {}) {
  const validSchema = validateSchemaName(schema);
  const poolConfig = {
    connectionString: databaseUrl,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    max: poolMax || 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  };
  if (validSchema) {
    poolConfig.options = `-c search_path=${validSchema}`;
  }
  const pool = new Pool(poolConfig);

  const wrapClient = client => ({
    dialect: 'postgres',
    provider: 'supabase',
    schema: validSchema || 'public',
    async query(sql, params = []) {
      const res = await client.query(sql, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    },
    async get(sql, params = []) {
      const res = await client.query(sql, params);
      return res.rows[0] ?? null;
    },
    async all(sql, params = []) {
      const res = await client.query(sql, params);
      return res.rows;
    },
    async run(sql, params = []) {
      const res = await client.query(sql, params);
      return { rowCount: res.rowCount ?? 0 };
    },
    async exec(sql) {
      await client.query(sql);
    },
  });

  const base = wrapClient(pool);
  return {
    ...base,
    async ensureSchema() {
      if (!validSchema) return;
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${validSchema}"`);
    },
    async withTransaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const tx = wrapClient(client);
        const result = await fn(tx);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

export function createDb(overrides = {}) {
  const env = { ...getEnvConfig(), ...overrides };
  if (!env.databaseUrl) {
    throw new Error('DATABASE_URL chưa được cấu hình. Supabase PostgreSQL là database duy nhất của EduV – không có fallback cục bộ.');
  }
  return createPgPoolAdapter(env.databaseUrl, env.dbSsl, {
    schema: env.dbSchema,
    poolMax: env.dbPoolMax,
  });
}
