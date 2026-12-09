import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server/server.js';
import { makeTestEnv, cleanupTestEnv } from './helpers/supabaseTestEnv.js';

async function startTestServer() {
  const testEnv = makeTestEnv('p1');
  const srv = await createAppServer({ env: testEnv });
  await new Promise(resolveListen => srv.httpServer.listen(0, '127.0.0.1', resolveListen));
  const { port } = srv.httpServer.address();
  return { srv, testEnv, baseUrl: `http://127.0.0.1:${port}` };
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

test('Phase 1 & 2: Supabase PostgreSQL, Async Bcrypt + JWT Per-Tab Auth, RBAC, and Tutor Application Workflow', async t => {
  const { srv, testEnv, baseUrl } = await startTestServer();
  t.after(async () => {
    await srv.close();
    await cleanupTestEnv(testEnv, srv.ctx.supabase);
  });

  // 1. Supabase PostgreSQL active + Demo seed loaded
  assert.equal(srv.db.dialect, 'postgres');
  assert.equal(srv.db.provider, 'supabase');
  assert.equal(srv.db.schema, testEnv.dbSchema);
  const listingsRes = await reqJson(baseUrl, '/api/listings');
  assert.equal(listingsRes.status, 200);
  assert.equal(listingsRes.data.length, 6, 'Should seed 6 demo tutor listings');

  // 2. Demo Quick-Login issues distinct JWTs for 3 independent roles
  const demoUser = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'user' } });
  const demoTutor = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'tutor' } });
  const demoAdmin = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'admin' } });
  assert.equal(demoUser.status, 200);
  assert.equal(demoUser.data.role, 'user');
  assert.ok(demoUser.data.token);
  assert.equal(demoTutor.data.role, 'tutor');
  assert.ok(demoTutor.data.wallet);
  assert.equal(demoAdmin.data.role, 'admin');
  assert.ok(demoAdmin.data.accountCounts.tutor >= 6);

  // 3. Register new learner + Login with async bcrypt + JWT
  const reg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { name: 'Nguyễn Văn Học', email: 'hoc@test.vn', password: 'Password123!' },
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.role, 'user');
  assert.ok(reg.data.token);

  const login = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email: 'hoc@test.vn', password: 'Password123!' },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.email, 'hoc@test.vn');
  const newToken = login.data.token;

  // 4. RBAC protection on Admin & Tutor endpoints
  const unauthAdmin = await reqJson(baseUrl, '/api/admin/requests');
  assert.equal(unauthAdmin.status, 401);

  const userAdmin = await reqJson(baseUrl, '/api/admin/requests', { token: newToken });
  assert.equal(userAdmin.status, 403);

  const userTutorEdit = await reqJson(baseUrl, '/api/my-listing', {
    method: 'PUT',
    token: newToken,
    body: { title: 'Test', subjects: ['Toán'], mode: 'online', rate: 100000, qualification: 'ĐH', experience: 1, bio: 'Mô tả test dài hơn 12 ký tự' },
  });
  assert.equal(userTutorEdit.status, 403);

  // 5. Submit tutor application & test 24h rejection cooldown + subsequent approval after clearing cooldown
  const apply1 = await reqJson(baseUrl, '/api/requests', {
    method: 'POST',
    token: newToken,
    body: {
      kind: 'apply',
      title: 'Gia sư Toán luyện thi cấp 3',
      subjects: ['Toán'],
      mode: 'both',
      rate: 150000,
      qualification: 'Cử nhân Sư phạm Toán',
      experience: 2,
      bio: 'Giảng dạy tận tâm theo sát năng lực từng học sinh.',
      city: 'TP. Hồ Chí Minh',
      district: 'Quận 3',
      lat: 10.78,
      lng: 106.68,
    },
  });
  assert.equal(apply1.status, 201);

  const rejectRes = await reqJson(baseUrl, `/api/admin/requests/${apply1.data.id}/review`, {
    method: 'POST',
    token: demoAdmin.data.token,
    body: { decision: 'rejected', fields: ['qualification'], note: 'Cần bổ sung bằng cấp.' },
  });
  assert.equal(rejectRes.status, 200);

  const retryBlocked = await reqJson(baseUrl, '/api/requests', {
    method: 'POST',
    token: newToken,
    body: {
      kind: 'apply',
      title: 'Gia sư Toán luyện thi cấp 3',
      subjects: ['Toán'],
      mode: 'both',
      rate: 150000,
      qualification: 'Cử nhân Sư phạm Toán loại Giỏi',
      experience: 2,
      bio: 'Giảng dạy tận tâm theo sát năng lực từng học sinh.',
      city: 'TP. Hồ Chí Minh',
      district: 'Quận 3',
      lat: 10.78,
      lng: 106.68,
    },
  });
  assert.equal(retryBlocked.status, 423);

  await srv.db.run('UPDATE accounts SET blocked_until = 0 WHERE email = $1', ['hoc@test.vn']);
  const apply2 = await reqJson(baseUrl, '/api/requests', {
    method: 'POST',
    token: newToken,
    body: {
      kind: 'apply',
      title: 'Gia sư Toán luyện thi cấp 3',
      subjects: ['Toán'],
      mode: 'both',
      rate: 150000,
      qualification: 'Cử nhân Sư phạm Toán loại Giỏi',
      experience: 2,
      bio: 'Giảng dạy tận tâm theo sát năng lực từng học sinh.',
      city: 'TP. Hồ Chí Minh',
      district: 'Quận 3',
      lat: 10.78,
      lng: 106.68,
    },
  });
  assert.equal(apply2.status, 201);

  const approveRes = await reqJson(baseUrl, `/api/admin/requests/${apply2.data.id}/review`, {
    method: 'POST',
    token: demoAdmin.data.token,
    body: { decision: 'approved', note: 'Hồ sơ đạt chuẩn.' },
  });
  assert.equal(approveRes.status, 200);

  const meAfter = await reqJson(baseUrl, '/api/auth/me', { token: newToken });
  assert.equal(meAfter.data.role, 'tutor');
  assert.ok(meAfter.data.wallet);
  assert.equal(meAfter.data.listing.title, 'Gia sư Toán luyện thi cấp 3');
});
