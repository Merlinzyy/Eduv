import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server/server.js';
import { makeTestEnv, cleanupTestEnv } from './helpers/supabaseTestEnv.js';

async function startWithEnv(testEnv) {
  const srv = await createAppServer({ env: testEnv });
  await new Promise(resolveListen => srv.httpServer.listen(0, '127.0.0.1', resolveListen));
  const { port } = srv.httpServer.address();
  return { srv, baseUrl: `http://127.0.0.1:${port}` };
}

async function reqJson(baseUrl, path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('Phase 7: Supabase-Only Enforcement & Cross-Restart Persistence', async t => {
  // (a) Refuses to start without DATABASE_URL (no local fallback)
  await assert.rejects(
    createAppServer({ env: { databaseUrl: '' } }),
    /DATABASE_URL/
  );

  // (b) Account created before server restart/sleep persists in Supabase across restarts
  const testEnv = makeTestEnv('p7');
  let activeSrv = null;
  let supabaseClient = null;

  t.after(async () => {
    if (activeSrv) {
      await activeSrv.close().catch(() => {});
      activeSrv = null;
    }
    await cleanupTestEnv(testEnv, supabaseClient);
  });

  // Start Server A -> register persist@test.vn -> close Server A
  const serverA = await startWithEnv(testEnv);
  activeSrv = serverA.srv;
  supabaseClient = serverA.srv.ctx.supabase;

  const healthRes = await reqJson(serverA.baseUrl, '/api/health');
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.data.ok, true);
  assert.equal(healthRes.data.db, 'supabase-postgres');
  assert.equal(healthRes.data.schema, testEnv.dbSchema);
  assert.equal(healthRes.data.storage, 'supabase');

  const regRes = await reqJson(serverA.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { name: 'Tài Khoản Bền Vững', email: 'persist@test.vn', password: 'Password123!' },
  });
  assert.equal(regRes.status, 201);
  const createdId = regRes.data.id;
  assert.ok(createdId);

  await serverA.srv.close();
  activeSrv = null;

  // Start Server B on the SAME Supabase schema -> login must succeed with same account ID
  const serverB = await startWithEnv(testEnv);
  activeSrv = serverB.srv;

  const loginRes = await reqJson(serverB.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email: 'persist@test.vn', password: 'Password123!' },
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.data.id, createdId);
  assert.equal(loginRes.data.email, 'persist@test.vn');
});
