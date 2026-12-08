import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { getEnvConfig, projectRoot } from './env.js';

const { Pool } = pg;

function createVirtualPgAdapter(virtualPgDir = '') {
  let pgClientPromise = null;
  let txQueue = Promise.resolve();

  function getClient() {
    if (!pgClientPromise) {
      if (virtualPgDir) {
        const resolved = resolve(projectRoot, virtualPgDir);
        mkdirSync(resolved, { recursive: true });
        pgClientPromise = PGlite.create(resolved);
      } else {
        pgClientPromise = PGlite.create();
      }
    }
    return pgClientPromise;
  }

  const wrapRunner = runner => ({
    dialect: 'postgres',
    isVirtualSupabase: true,
    async query(sql, params = []) {
      const client = await runner();
      const res = await client.query(sql, params);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    },
    async get(sql, params = []) {
      const client = await runner();
      const res = await client.query(sql, params);
      return res.rows[0] ?? null;
    },
    async all(sql, params = []) {
      const client = await runner();
      const res = await client.query(sql, params);
      return res.rows;
    },
    async run(sql, params = []) {
      const client = await runner();
      const res = await client.query(sql, params);
      return { rowCount: res.affectedRows ?? 0 };
    },
    async exec(sql) {
      const client = await runner();
      await client.exec(sql);
    },
  });

  const base = wrapRunner(getClient);
  return {
    ...base,
    async withTransaction(fn) {
      const runTx = async () => {
        const client = await getClient();
        return client.transaction(async pgliteTx => {
          const tx = wrapRunner(async () => pgliteTx);
          return fn(tx);
        });
      };
      const next = txQueue.then(runTx, runTx);
      txQueue = next.catch(() => {});
      return next;
    },
    async close() {
      if (pgClientPromise) {
        const client = await pgClientPromise;
        await client.close();
        pgClientPromise = null;
      }
    },
  };
}

function createPgPoolAdapter(databaseUrl, useSsl) {
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  const wrapClient = client => ({
    dialect: 'postgres',
    isVirtualSupabase: false,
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
  if (env.databaseUrl) {
    return createPgPoolAdapter(env.databaseUrl, env.dbSsl);
  }
  return createVirtualPgAdapter(env.virtualPgDir);
}
