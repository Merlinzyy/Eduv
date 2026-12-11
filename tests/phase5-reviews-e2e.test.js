import { completeAttendance } from './attendance-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { startEduvServer } from '../server.mjs';
import { makeTestEnv, cleanupTestEnv } from './helpers/supabaseTestEnv.js';

async function startFullTestServer() {
  const testEnv = makeTestEnv('p5', { paymentDemoMode: true });
  const srv = await startEduvServer({ env: testEnv });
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

test('Phase 5: Full End-to-End Flow on Supabase PostgreSQL (Apply -> Approve -> Chat -> Class -> Techcombank OCR -> Complete -> Review & PL/pgSQL Trigger)', async t => {
  const { srv, testEnv, baseUrl } = await startFullTestServer();
  t.after(async () => {
    await srv.close();
    await cleanupTestEnv(testEnv, srv.ctx.supabase);
  });

  const learnerReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { name: 'Học Viên E2E', email: 'e2e-learner@test.vn', password: 'Password123!' },
  });
  const candidateReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { name: 'Gia Sư Mới E2E', email: 'e2e-tutor@test.vn', password: 'Password123!' },
  });
  const adminLogin = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'admin' } });

  const learnerToken = learnerReg.data.token;
  const tutorToken = candidateReg.data.token;
  const adminToken = adminLogin.data.token;

  const applyRes = await reqJson(baseUrl, '/api/requests', {
    method: 'POST',
    token: tutorToken,
    body: {
      kind: 'apply',
      title: 'Gia sư Hóa 10-11-12 E2E',
      subjects: ['Hóa học'],
      mode: 'online',
      rate: 250000,
      qualification: 'Thạc sĩ Hóa học',
      experience: 5,
      bio: 'Chuyên ôn thi đại học khối A và B với phương pháp dễ hiểu.',
      city: 'TP. Hồ Chí Minh',
      district: 'Quận 1',
      lat: 10.775,
      lng: 106.701,
    },
  });
  assert.equal(applyRes.status, 201);

  await reqJson(baseUrl, `/api/admin/requests/${applyRes.data.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: { decision: 'approved' },
  });

  const tutorId = candidateReg.data.id;
  const convRes = await reqJson(baseUrl, '/api/conversations', {
    method: 'POST',
    token: learnerToken,
    body: { tutorId },
  });
  const classRes = await reqJson(baseUrl, '/api/classes', {
    method: 'POST',
    token: tutorToken,
    body: {
      conversationId: convRes.data.id,
      title: 'Hóa 12 Chuyên Sâu',
      subject: 'Hóa học',
      policyAccepted: true, totalSessions: 4,
      agreedHourlyRate: 250000,
    },
  });
  const classId = classRes.data.id;

  const earlyReview = await reqJson(baseUrl, '/api/reviews', {
    method: 'POST',
    token: learnerToken,
    body: { confirmationId: classId, rating: 5, comment: 'Chưa học xong' },
  });
  assert.equal(earlyReview.status, 400);

  await reqJson(baseUrl, `/api/classes/${classId}/confirm`, { method: 'POST', token: learnerToken, body: { policyAccepted: true } });
  const payCreate = await reqJson(baseUrl, '/api/payments/create', {
    method: 'POST',
    token: learnerToken,
    body: { confirmationId: classId },
  });
  await reqJson(baseUrl, `/api/payments/${payCreate.data.payment.orderCode}/verify-ocr`, {
    method: 'POST',
    token: learnerToken,
    body: { useDemoReceipt: true },
  });

  await completeAttendance(baseUrl, classId, tutorToken, learnerToken);
  await reqJson(baseUrl, `/api/classes/${classId}/complete`, { method: 'POST', token: learnerToken });
  await reqJson(baseUrl, `/api/classes/${classId}/complete`, { method: 'POST', token: tutorToken });

  const revRes = await reqJson(baseUrl, '/api/reviews', {
    method: 'POST',
    token: learnerToken,
    body: { confirmationId: classId, rating: 5, comment: 'Thầy giảng cực kỳ dễ hiểu và nhiệt tình!' },
  });
  assert.equal(revRes.status, 201);
  assert.equal(revRes.data.listingRating, 5);
  assert.equal(revRes.data.listingReviewCount, 1);

  const dupRev = await reqJson(baseUrl, '/api/reviews', {
    method: 'POST',
    token: learnerToken,
    body: { confirmationId: classId, rating: 4, comment: 'Đánh giá lần 2' },
  });
  assert.equal(dupRev.status, 409);

  const updatedListing = await reqJson(baseUrl, `/api/listings/${tutorId}`);
  assert.equal(updatedListing.data.rating, 5);
  assert.equal(updatedListing.data.reviewCount, 1);
});
