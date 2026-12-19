import { completeAttendance } from './attendance-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server/server.js';
import { createStorageService } from '../server/services/storageService.js';
import { createPaymentService } from '../server/services/paymentService.js';
import { createChatRouter } from '../server/routes/chat.js';
import { createClassesRouter } from '../server/routes/classes.js';
import { createPaymentsRouter } from '../server/routes/payments.js';
import { initChatSocket } from '../server/socket/chatSocket.js';
import { makeTestEnv, cleanupTestEnv } from './helpers/supabaseTestEnv.js';

async function startPaymentTestServer() {
  const testEnv = makeTestEnv('p4', { paymentDemoMode: true });
  const srv = await createAppServer({
    env: testEnv,
    attachExtraRoutes: async (app, ctx) => {
      ctx.storageService = createStorageService(ctx);
      ctx.paymentService = createPaymentService(ctx);
      initChatSocket(ctx);
      app.use('/api', createChatRouter(ctx));
      app.use('/api', createClassesRouter(ctx));
      app.use('/api', createPaymentsRouter(ctx));
    },
  });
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

test('Phase 4: Class Creation -> Confirm -> Techcombank OCR (7.2% Fee) -> Escrow -> Admin-Only Active Cancel -> Dual Completion & Withdrawal -> Resign Guardrail', async t => {
  const { srv, testEnv, baseUrl } = await startPaymentTestServer();
  t.after(async () => {
    await srv.close();
    await cleanupTestEnv(testEnv, srv.ctx.supabase);
  });

  const learnerLogin = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'user' } });
  const tutorLogin = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'tutor' } });
  const adminLogin = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'admin' } });
  const learnerToken = learnerLogin.data.token;
  const tutorToken = tutorLogin.data.token;
  const adminToken = adminLogin.data.token;

  const adminConversation = await reqJson(baseUrl, '/api/conversations', {
    method: 'POST', token: adminToken, body: { tutorId: 'linh' },
  });
  assert.equal(adminConversation.status, 201);
  const adminClassProposal = await reqJson(baseUrl, '/api/classes', {
    method: 'POST', token: tutorToken,
    body: {
      conversationId: adminConversation.data.id,
      title: 'Lớp học với admin', subject: 'Toán', policyAccepted: true,
      totalSessions: 8, agreedHourlyRate: 180000,
    },
  });
  assert.equal(adminClassProposal.status, 403);
  assert.match(adminClassProposal.data.error, /quản trị viên/);

  const initialListing = await reqJson(baseUrl, '/api/listings/linh');
  const initialStudents = initialListing.data.students;

  // 1. Open conversation & Tutor creates class (10 * 180,000 = 1,800,000)
  const convRes = await reqJson(baseUrl, '/api/conversations', {
    method: 'POST',
    token: learnerToken,
    body: { tutorId: 'linh' },
  });
  const convId = convRes.data.id;

  const clsRes = await reqJson(baseUrl, '/api/classes', {
    method: 'POST',
    token: tutorToken,
    body: {
      conversationId: convId,
      title: 'Toán 12 Luyện Thi Đại Học',
      subject: 'Toán',
      policyAccepted: true, totalSessions: 10,
      agreedHourlyRate: 180000,
      scheduleNote: 'Tối thứ 3, 5 lúc 19h30',
    },
  });
  assert.equal(clsRes.status, 201);
  const classId = clsRes.data.id;

  // 2. Learner confirms -> Techcombank payment created with 7.2% platform fee (129,600đ; net = 1,670,400đ)
  await reqJson(baseUrl, `/api/classes/${classId}/confirm`, { method: 'POST', token: learnerToken, body: { policyAccepted: true } });
  const createPay = await reqJson(baseUrl, '/api/payments/create', {
    method: 'POST',
    token: learnerToken,
    body: { confirmationId: classId },
  });
  assert.equal(createPay.status, 201);
  assert.equal(createPay.data.payment.amount, 1_800_000);
  assert.equal(createPay.data.payment.platformFee, 129_600);
  assert.equal(createPay.data.payment.tutorNetAmount, 1_670_400);
  assert.equal(createPay.data.bankInfo.bankName, 'Techcombank');
  const orderCode = createPay.data.payment.orderCode;

  // 3. Mismatched OCR rejected (400)
  const badOcr = await reqJson(baseUrl, `/api/payments/${orderCode}/verify-ocr`, {
    method: 'POST',
    token: learnerToken,
    body: { ocrText: `TECHCOMBANK STK 19038888666688 So tien 500.000 VND Noi dung ${orderCode}` },
  });
  assert.equal(badOcr.status, 400);

  // 4. Valid Techcombank OCR -> held_in_escrow, active, student count +1
  const goodOcr = await reqJson(baseUrl, `/api/payments/${orderCode}/verify-ocr`, {
    method: 'POST',
    token: learnerToken,
    body: {
      ocrText: `TECHCOMBANK Chuyen khoan thanh cong\nSTK nhan: 19038888666688\nSo tien: 1.800.000 VND\nNoi dung: ${orderCode}`,
    },
  });
  assert.equal(goodOcr.status, 200);
  assert.equal(goodOcr.data.payment.status, 'held_in_escrow');

  const activeListing = await reqJson(baseUrl, '/api/listings/linh');
  assert.equal(activeListing.data.students, initialStudents + 1);

  // 5. Learner/Tutor CANNOT cancel active class directly (403); must submit dispute
  const learnerCancelActive = await reqJson(baseUrl, `/api/classes/${classId}/cancel`, {
    method: 'POST',
    token: learnerToken,
    body: { reason: 'Hủy trực tiếp' },
  });
  assert.equal(learnerCancelActive.status, 403);

  // Resign blocked (409) while active class & escrow exist
  const blockedResignSubmit = await reqJson(baseUrl, '/api/requests', {
    method: 'POST',
    token: tutorToken,
    body: { kind: 'resign', reason: 'Thử xin nghỉ sớm' },
  });
  assert.equal(blockedResignSubmit.status, 409);

  // 6. Dual completion -> releases 1,670,400đ to availableBalance
  await completeAttendance(baseUrl, classId, tutorToken, learnerToken);
  const lDone = await reqJson(baseUrl, `/api/classes/${classId}/complete`, { method: 'POST', token: learnerToken });
  assert.equal(lDone.data.status, 'active');

  const tDone = await reqJson(baseUrl, `/api/classes/${classId}/complete`, { method: 'POST', token: tutorToken });
  assert.equal(tDone.data.status, 'completed');

  const walletReleased = await reqJson(baseUrl, '/api/payments/wallet', { token: tutorToken });
  assert.equal(walletReleased.data.escrowBalance, 0);
  assert.equal(walletReleased.data.availableBalance, 1_670_400);

  // Resign STILL blocked (409) because tutor still has 1,670,400đ in wallet!
  const blockedResignBalance = await reqJson(baseUrl, '/api/requests', {
    method: 'POST',
    token: tutorToken,
    body: { kind: 'resign', reason: 'Chưa rút tiền' },
  });
  assert.equal(blockedResignBalance.status, 409);

  // 7. Tutor saves bank accounts (max 2, verified=false), withdraws with bankAccountId -> Admin approves (verified=true) -> Balance = 0 -> Resign allowed!
  const missingBankWd = await reqJson(baseUrl, '/api/wallet/withdraw', {
    method: 'POST',
    token: tutorToken,
    body: { amount: 1_670_400 },
  });
  assert.equal(missingBankWd.status, 400);

  const bank1 = await reqJson(baseUrl, '/api/bank-accounts', {
    method: 'POST',
    token: tutorToken,
    body: { bankName: 'Techcombank', accountNo: '19039999000011', accountHolder: 'NGUYEN THAO LINH' },
  });
  assert.equal(bank1.status, 201);
  assert.equal(bank1.data.verified, false);

  const bank2 = await reqJson(baseUrl, '/api/bank-accounts', {
    method: 'POST',
    token: tutorToken,
    body: { bankName: 'Vietcombank', accountNo: '0071001234567', accountHolder: 'NGUYEN THAO LINH' },
  });
  assert.equal(bank2.status, 201);

  const bank3 = await reqJson(baseUrl, '/api/bank-accounts', {
    method: 'POST',
    token: tutorToken,
    body: { bankName: 'MBBank', accountNo: '0909123456', accountHolder: 'NGUYEN THAO LINH' },
  });
  assert.equal(bank3.status, 409);

  const wdReq = await reqJson(baseUrl, '/api/wallet/withdraw', {
    method: 'POST',
    token: tutorToken,
    body: { amount: 1_670_400, bankAccountId: bank1.data.id },
  });
  assert.equal(wdReq.status, 201);

  // Cannot delete bank account while pending withdrawal references it
  const delPendingBank = await reqJson(baseUrl, `/api/bank-accounts/${bank1.data.id}`, {
    method: 'DELETE',
    token: tutorToken,
  });
  assert.equal(delPendingBank.status, 409);

  // Still pending withdrawal -> resign blocked 409
  const blockedPendingWd = await reqJson(baseUrl, '/api/requests', {
    method: 'POST',
    token: tutorToken,
    body: { kind: 'resign', reason: 'Đang chờ rút' },
  });
  assert.equal(blockedPendingWd.status, 409);

  const approveWd = await reqJson(baseUrl, `/api/admin/withdrawals/${wdReq.data.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: { decision: 'approved', note: 'Đã chuyển khoản' },
  });
  assert.equal(approveWd.status, 200);

  const banksAfterApprove = await reqJson(baseUrl, '/api/bank-accounts', { token: tutorToken });
  const verifiedBank1 = banksAfterApprove.data.find(b => b.id === bank1.data.id);
  assert.equal(verifiedBank1.verified, true);
  assert.ok(verifiedBank1.verifiedAt);

  const delBank2 = await reqJson(baseUrl, `/api/bank-accounts/${bank2.data.id}`, {
    method: 'DELETE',
    token: tutorToken,
  });
  assert.equal(delBank2.status, 200);

  const allowResign = await reqJson(baseUrl, '/api/requests', {
    method: 'POST',
    token: tutorToken,
    body: { kind: 'resign', reason: 'Đã hoàn tất khóa học và rút hết số dư' },
  });
  assert.equal(allowResign.status, 201);

  // 8. Admin Dispute Refund flow with tutor 'minh' -> credits learner refundBalance
  const minhLogin = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { email: 'minh@eduv.test' } });
  const minhConv = await reqJson(baseUrl, '/api/conversations', {
    method: 'POST',
    token: learnerToken,
    body: { tutorId: 'minh' },
  });
  const minhClass = await reqJson(baseUrl, '/api/classes', {
    method: 'POST',
    token: minhLogin.data.token,
    body: {
      conversationId: minhConv.data.id,
      title: 'IELTS Speaking 7.0',
      subject: 'IELTS',
      policyAccepted: true, totalSessions: 5,
      agreedHourlyRate: 220000,
    },
  });
  await reqJson(baseUrl, `/api/classes/${minhClass.data.id}/confirm`, { method: 'POST', token: learnerToken, body: { policyAccepted: true } });
  const minhPay = await reqJson(baseUrl, '/api/payments/create', {
    method: 'POST',
    token: learnerToken,
    body: { confirmationId: minhClass.data.id },
  });
  await reqJson(baseUrl, `/api/payments/${minhPay.data.payment.orderCode}/verify-ocr`, {
    method: 'POST',
    token: learnerToken,
    body: { useDemoReceipt: true },
  });

  const disputeRes = await reqJson(baseUrl, `/api/classes/${minhClass.data.id}/dispute`, {
    method: 'POST',
    token: learnerToken,
    body: { reason: 'Cần hủy lớp do bận lịch đột xuất' },
  });
  assert.equal(disputeRes.status, 200);

  const resolveRefund = await reqJson(baseUrl, `/api/admin/payments/${minhPay.data.payment.id}/resolve`, {
    method: 'POST',
    token: adminToken,
    body: { action: 'refund', note: 'Hoàn tiền toàn bộ theo yêu cầu và hồ sơ lớp học.' },
  });
  assert.equal(resolveRefund.status, 200);
  assert.equal(resolveRefund.data.status, 'refunded');

  const learnerWallet = await reqJson(baseUrl, '/api/payments/wallet', { token: learnerToken });
  assert.equal(learnerWallet.data.refundBalance, 1_100_000);
});
