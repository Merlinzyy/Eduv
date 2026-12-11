import { completeAttendance } from './attendance-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { startEduvServer } from '../server.mjs';
import { projectRoot } from '../server/config/env.js';
import { makeTestEnv, cleanupTestEnv } from './helpers/supabaseTestEnv.js';

async function startServer() {
  const testEnv = makeTestEnv('p6', { paymentDemoMode: true });
  const srv = await startEduvServer({ env: testEnv });
  await new Promise(r => srv.httpServer.listen(0, '127.0.0.1', r));
  return { srv, testEnv, baseUrl: `http://127.0.0.1:${srv.httpServer.address().port}` };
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

test('Phase 6: Supabase Private Signed URLs, Multi-File Upload (10 max, <10MB), Multi-Learner Classes, Techcombank OCR + Receipt Upload, and Resign Inactive Search', async t => {
  const { srv, testEnv, baseUrl } = await startServer();
  t.after(async () => {
    await srv.close();
    await cleanupTestEnv(testEnv, srv.ctx.supabase);
  });

  // 0. Confirm no local data/ folder is created and Supabase is active
  assert.equal(existsSync(resolve(projectRoot, 'data')), false);
  assert.equal(srv.db.provider, 'supabase');
  assert.equal(srv.db.schema, testEnv.dbSchema);

  const learner1 = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { name: 'Học Viên Một', email: 'hv1@test.vn', password: 'Password123!' },
  });
  const learner2 = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { name: 'Học Viên Hai', email: 'hv2@test.vn', password: 'Password123!' },
  });
  const outsider = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { name: 'Người Lạ', email: 'outsider@test.vn', password: 'Password123!' },
  });
  const tutor = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'tutor' } });
  const admin = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'admin' } });

  // 1. Multi-learner simultaneous class creation by the same tutor
  const conv1 = await reqJson(baseUrl, '/api/conversations', {
    method: 'POST',
    token: learner1.data.token,
    body: { tutorId: 'linh' },
  });
  const conv2 = await reqJson(baseUrl, '/api/conversations', {
    method: 'POST',
    token: learner2.data.token,
    body: { tutorId: 'linh' },
  });

  const cls1 = await reqJson(baseUrl, '/api/classes', {
    method: 'POST',
    token: tutor.data.token,
    body: { conversationId: conv1.data.id, title: 'Lớp A', subject: 'Toán', policyAccepted: true, totalSessions: 4, agreedHourlyRate: 200000 },
  });
  const cls2 = await reqJson(baseUrl, '/api/classes', {
    method: 'POST',
    token: tutor.data.token,
    body: { conversationId: conv2.data.id, title: 'Lớp B', subject: 'Vật lý', policyAccepted: true, totalSessions: 5, agreedHourlyRate: 200000 },
  });
  assert.equal(cls1.status, 201);
  assert.equal(cls2.status, 201);

  // Duplicate open class for SAME learner still blocked (409)
  const dupCls1 = await reqJson(baseUrl, '/api/classes', {
    method: 'POST',
    token: tutor.data.token,
    body: { conversationId: conv1.data.id, title: 'Lớp A2', subject: 'Toán', policyAccepted: true, totalSessions: 4, agreedHourlyRate: 200000 },
  });
  assert.equal(dupCls1.status, 409);

  // 2. Multi-file upload: 10 images (<10MB) succeeds; 11 images rejected; >=10MB rejected; 1 video in batch rejected
  const pngTiny = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

  const fd10 = new FormData();
  for (let i = 0; i < 10; i++) fd10.append('files', new Blob([pngTiny], { type: 'image/png' }), `img-${i}.png`);
  const up10Res = await fetch(`${baseUrl}/api/conversations/${conv1.data.id}/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${learner1.data.token}` },
    body: fd10,
  });
  const up10Data = await up10Res.json();
  assert.equal(up10Res.status, 201);
  assert.equal(up10Data.count, 10);
  assert.equal(up10Data.messages.length, 10);

  // 11 images -> rejected 400
  const fd11 = new FormData();
  for (let i = 0; i < 11; i++) fd11.append('files', new Blob([pngTiny], { type: 'image/png' }), `img-${i}.png`);
  const up11Res = await fetch(`${baseUrl}/api/conversations/${conv1.data.id}/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${learner1.data.token}` },
    body: fd11,
  });
  assert.equal(up11Res.status, 400);

  // Total combined size >= 10MB -> rejected 400 (3 files x 4MB = 12MB)
  const bigBuf = Buffer.alloc(4 * 1024 * 1024, 0x41);
  const fdBig = new FormData();
  for (let i = 0; i < 3; i++) fdBig.append('files', new Blob([bigBuf], { type: 'application/pdf' }), `doc-${i}.pdf`);
  const upBigRes = await fetch(`${baseUrl}/api/conversations/${conv1.data.id}/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${learner1.data.token}` },
    body: fdBig,
  });
  assert.equal(upBigRes.status, 400);

  // Batch with 1 video mixed with 1 PNG -> entire batch rejected 400
  const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  const fdMix = new FormData();
  fdMix.append('files', new Blob([pngTiny], { type: 'image/png' }), 'ok.png');
  fdMix.append('files', new Blob([mp4Bytes], { type: 'video/mp4' }), 'bad.mp4');
  const upMixRes = await fetch(`${baseUrl}/api/conversations/${conv1.data.id}/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${learner1.data.token}` },
    body: fdMix,
  });
  assert.equal(upMixRes.status, 400);

  // 3. Private Signed URL access control (Supabase Storage)
  const firstMsg = up10Data.messages[0];
  assert.ok(firstMsg.attachmentUrl.startsWith(`${testEnv.supabaseUrl.replace(/\/$/, '')}/storage/v1/object/sign/`));
  const participantImg = await fetch(firstMsg.attachmentUrl);
  assert.equal(participantImg.status, 200);

  // Non-participant trying to request signed URL for conv1 -> 404
  const outsiderSignReq = await reqJson(baseUrl, `/api/conversations/${conv1.data.id}/attachments/${firstMsg.id}/signed-url`, {
    token: outsider.data.token,
  });
  assert.equal(outsiderSignReq.status, 404);

  // Tampered token query param -> rejected (status !== 200); legacy virtual route /api/storage/signed -> 404
  const parsedSigned = new URL(firstMsg.attachmentUrl);
  const tok = parsedSigned.searchParams.get('token') || '';
  parsedSigned.searchParams.set('token', `${tok.slice(0, -4)}0000`);
  const tamperedRes = await fetch(parsedSigned.toString());
  assert.notEqual(tamperedRes.status, 200);

  const legacyVirtualRes = await fetch(`${baseUrl}/api/storage/signed?path=test`);
  assert.equal(legacyVirtualRes.status, 404);

  // 4. Techcombank OCR with multipart receipt image + OCR text
  await reqJson(baseUrl, `/api/classes/${cls1.data.id}/confirm`, { method: 'POST', token: learner1.data.token, body: { policyAccepted: true } });
  const pay1 = await reqJson(baseUrl, '/api/payments/create', {
    method: 'POST',
    token: learner1.data.token,
    body: { confirmationId: cls1.data.id },
  });
  const fdReceipt = new FormData();
  fdReceipt.append('receipt', new Blob([pngTiny], { type: 'image/png' }), 'tcb-receipt.png');
  fdReceipt.append('ocrText', `TECHCOMBANK STK 19038888666688 So tien 800.000 VND Noi dung ${pay1.data.payment.orderCode}`);
  const ocrRes = await fetch(`${baseUrl}/api/payments/${pay1.data.payment.orderCode}/verify-ocr`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${learner1.data.token}` },
    body: fdReceipt,
  });
  const ocrData = await ocrRes.json();
  assert.equal(ocrRes.status, 200);
  assert.equal(ocrData.payment.status, 'held_in_escrow');
  assert.ok(ocrData.payment.receiptPath);

  // Complete cls1, cancel pending cls2, withdraw tutor balance, then resign -> searchable inactive tutor!
  await completeAttendance(baseUrl, cls1.data.id, tutor.data.token, learner1.data.token);
  await reqJson(baseUrl, `/api/classes/${cls1.data.id}/complete`, { method: 'POST', token: learner1.data.token });
  await reqJson(baseUrl, `/api/classes/${cls1.data.id}/complete`, { method: 'POST', token: tutor.data.token });
  await reqJson(baseUrl, `/api/classes/${cls2.data.id}/cancel`, { method: 'POST', token: tutor.data.token, body: { reason: 'Dừng lớp B' } });

  const wInfo = await reqJson(baseUrl, '/api/payments/wallet', { token: tutor.data.token });
  const bankAcc = await reqJson(baseUrl, '/api/bank-accounts', {
    method: 'POST',
    token: tutor.data.token,
    body: { bankName: 'Techcombank', accountNo: '1903000111222', accountHolder: 'NGUYEN THAO LINH' },
  });
  assert.equal(bankAcc.status, 201);
  assert.equal(bankAcc.data.verified, false);

  const minBlockedWd = await reqJson(baseUrl, '/api/wallet/withdraw', {
    method: 'POST',
    token: tutor.data.token,
    body: { amount: 10000, bankAccountId: bankAcc.data.id },
  });
  assert.equal(minBlockedWd.status, 400);

  const wdRes = await reqJson(baseUrl, '/api/wallet/withdraw', {
    method: 'POST',
    token: tutor.data.token,
    body: { amount: wInfo.data.availableBalance, bankAccountId: bankAcc.data.id },
  });
  assert.equal(wdRes.status, 201);
  await reqJson(baseUrl, `/api/admin/withdrawals/${wdRes.data.id}/review`, {
    method: 'POST',
    token: admin.data.token,
    body: { decision: 'approved' },
  });
  const banksNow = await reqJson(baseUrl, '/api/bank-accounts', { token: tutor.data.token });
  assert.equal(banksNow.data.find(b => b.id === bankAcc.data.id)?.verified, true);

  const resignRes = await reqJson(baseUrl, '/api/requests', {
    method: 'POST',
    token: tutor.data.token,
    body: { kind: 'resign', reason: 'Ngừng dạy sau khi hoàn tất' },
  });
  assert.equal(resignRes.status, 201);

  // Tutor still searchable on catalog with resignPending: true & chat locked both ways
  const searchLinh = await reqJson(baseUrl, '/api/listings/linh');
  assert.equal(searchLinh.status, 200);
  assert.equal(searchLinh.data.resignPending, true);

  const lockSend = await reqJson(baseUrl, `/api/conversations/${conv1.data.id}/messages`, {
    method: 'POST',
    token: learner1.data.token,
    body: { body: 'Nhắn khi đã ngừng' },
  });
  assert.equal(lockSend.status, 409);
});
