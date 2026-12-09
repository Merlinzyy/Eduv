import test from 'node:test';
import assert from 'node:assert/strict';
import { startEduvServer } from '../server.mjs';
import { processAttendanceNotifications } from '../server/services/attendanceService.js';
import { completeAttendance } from './attendance-fixtures.mjs';
import { initDatabase } from '../server/config/initDb.js';
import { makeTestEnv, cleanupTestEnv } from './helpers/supabaseTestEnv.js';

test('Attendance, cancellation evidence and partial settlement preserve consent, history and money', async t => {
  const testEnv = makeTestEnv('attendance', { paymentDemoMode: true });
  const srv = await startEduvServer({ env: testEnv });
  await new Promise(resolve => srv.httpServer.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await srv.close();
    await cleanupTestEnv(testEnv, srv.ctx.supabase);
  });
  const base = `http://127.0.0.1:${srv.httpServer.address().port}`;
  const call = async (path, token, body, expected = 200) => {
    const response = await fetch(`${base}/api${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, expected, `${path}: ${JSON.stringify(result)}`);
    return result;
  };
  const learner = await call('/auth/demo', null, { role: 'user' });
  assert.equal((await call('/health')).features.attendance, true);
  await call('/classes/not-a-class/attendance', null, undefined, 401);
  const tutor = await call('/auth/demo', null, { role: 'tutor' });
  const admin = await call('/auth/demo', null, { role: 'admin' });
  const outsider = await call('/auth/register', null, { name: 'Người ngoài lớp', email: 'outsider-attendance@test.vn', password: 'Password123!' }, 201);
  const conv = await call('/conversations', learner.token, { tutorId: 'linh' }, 201);
  const proposal = { conversationId: conv.id, title: 'Toán xác minh hai phía', subject: 'Toán', totalSessions: 8, agreedHourlyRate: 180000 };
  await call('/classes', tutor.token, proposal, 400);
  const cls = await call('/classes', tutor.token, { ...proposal, policyAccepted: true }, 201);
  const root = `/classes/${cls.id}`;
  await call(`${root}/confirm`, learner.token, {}, 400);
  await call(`${root}/confirm`, learner.token, { policyAccepted: true });
  const pay = await call('/payments/create', learner.token, { confirmationId: cls.id }, 201);
  const verify = () => call(`/payments/${pay.payment.orderCode}/verify-ocr`, learner.token, { useDemoReceipt: true });
  await Promise.all([verify(), verify()]);
  assert.equal((await call('/payments/wallet', tutor.token)).escrowBalance, 1_336_320);
  const detail = () => call(`${root}/attendance`, learner.token);
  const initial = await detail();
  assert.equal(initial.sessions.length, 8);
  assert.equal(initial.summary.confirmed, 0);
  await call(`${root}/attendance`, outsider.token, undefined, 404);
  await call(`${root}/complete`, learner.token, {}, 409);
  const session = i => `${root}/sessions/${encodeURIComponent(initial.sessions[i - 1].id)}`;
  const propose = async (i, start = Date.now() - 7_200_000, end = Date.now() - 3_600_000) => {
    await call(`${session(i)}/schedule`, tutor.token, { startsAt: start, endsAt: end, mode: 'online', reason: 'Thống nhất lịch học / học bù.' });
  };
  const accept = async i => call(`${session(i)}/schedule-response`, learner.token, { accepted: true, proposalId: (await detail()).sessions[i - 1].proposedSchedule.id });
  const attest = async (i, token, outcome = 'completed') => call(`${session(i)}/attest`, token, { outcome, version: (await detail()).sessions[i - 1].version, reason: outcome === 'completed' ? '' : 'Buổi này chưa học như dự kiến.' });

  await t.test('Schedules require the peer and completion is never accepted early', async () => {
    await propose(1, Date.now() + 3_600_000, Date.now() + 7_200_000);
    await call(`${session(1)}/schedule-response`, tutor.token, { accepted: true }, 409);
    await call(`${session(1)}/schedule-response`, outsider.token, { accepted: true }, 404);
    await accept(1);
    await call(`${session(1)}/attest`, learner.token, { outcome: 'completed' }, 409);
    await propose(1);
    await call(`${session(1)}/attest`, learner.token, { outcome: 'completed' }, 409);
    await call(`${session(1)}/schedule-response`, learner.token, { accepted: true, proposalId: 'stale-proposal' }, 409);
    await accept(1);
    await call(`${session(1)}/attest`, learner.token, { outcome: 'completed', version: 1 }, 409);
    await attest(1, tutor.token);
    assert.equal((await detail()).summary.confirmed, 0);
    await call(`${session(1)}/attest`, tutor.token, { outcome: 'completed' }, 409);
    await attest(1, learner.token);
    assert.equal((await detail()).summary.confirmed, 1);
    await call(`${session(1)}/schedule`, tutor.token, { startsAt: Date.now(), endsAt: Date.now() + 600000, mode: 'online', reason: 'Đổi lịch sau khi xác nhận' }, 409);
  });

  await t.test('Conflicts, quality issues and Admin decisions keep both original reports', async () => {
    await propose(2); await accept(2);
    await attest(2, tutor.token); await attest(2, learner.token, 'not_held');
    assert.equal((await detail()).summary.disputed, 1);
    await call(`${root}/complete`, tutor.token, {}, 409);
    const resolve = `${'/admin'}${session(2)}/resolve`;
    await call(resolve, admin.token, { outcome: 'confirmed', version: 1, reason: 'ngắn' }, 400);
    await call(resolve, learner.token, { outcome: 'confirmed', version: 1, reason: 'Không có quyền giả làm Admin' }, 403);
    await call(resolve, admin.token, { outcome: 'confirmed', version: 1, reason: 'Đối chiếu tài liệu, hai bên thống nhất đã học.' });
    let data = await detail();
    assert.equal(data.summary.confirmed, 2);
    assert.equal(data.sessions[1].attestations[1].outcome, 'not_held');
    await call(`${session(2)}/issue`, learner.token, { reason: 'Có vấn đề chất lượng cần xem xét bổ sung.', version: 1 });
    assert.equal((await detail()).summary.disputed, 1);
    await call(resolve, admin.token, { outcome: 'confirmed', version: 1, reason: 'Đã xem xét phản ánh bổ sung và hai bên chấp nhận.' });
  });

  await t.test('A makeup schedule keeps the previous attendance round', async () => {
    await propose(3); await accept(3);
    await attest(3, tutor.token, 'not_held'); await attest(3, learner.token, 'not_held');
    await propose(3); await accept(3);
    await attest(3, tutor.token); await attest(3, learner.token);
    const data = await detail();
    assert.equal(data.summary.confirmed, 3);
    assert.equal(data.sessions[2].version, 2);
    const history = await srv.db.all('SELECT * FROM session_attestations WHERE session_id = $1', [initial.sessions[2].id]);
    assert.equal(history.length, 4);
  });

  await t.test('24-hour reminders and 48-hour escalation are durable and never imply consent', async () => {
    const end = Date.now() - 50 * 3_600_000;
    await propose(4, end - 3_600_000, end); await accept(4);
    await attest(4, tutor.token);
    await processAttendanceNotifications(srv.ctx, end + 25 * 3_600_000);
    await processAttendanceNotifications(srv.ctx, end + 25 * 3_600_000);
    await processAttendanceNotifications(srv.ctx);
    await processAttendanceNotifications(srv.ctx);
    const rows = await srv.db.all('SELECT * FROM attendance_notifications WHERE session_id = $1', [initial.sessions[3].id]);
    assert.equal(rows.length, 2);
    assert.equal((await detail()).summary.confirmed, 3);
    const queue = await call('/admin/attendance', admin.token);
    assert.ok(queue.some(item => item.classId === cls.id && item.overdue === 1));
  });

  await t.test('Cancellation captures evidence, freezes money and future schedules, and permits replies', async () => {
    const otherConv = await call('/conversations', learner.token, { tutorId: 'minh' }, 201);
    const otherMessage = await call(`/conversations/${otherConv.id}/messages`, learner.token, { body: 'Không thuộc lớp này' }, 201);
    await call(`${root}/dispute`, learner.token, { reason: 'Xin hủy và đối chiếu', evidenceIds: [otherMessage.id] }, 400);
    await call(`${root}/dispute`, learner.token, { reason: 'Xin hủy và đối chiếu', sessionIds: ['unknown'] }, 400);
    const ownMessage = await call(`/conversations/${conv.id}/messages`, learner.token, { body: 'Đề nghị đối chiếu buổi 4 vì chưa thống nhất kết quả.' }, 201);
    const fd = new FormData();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/C8sAAAAASUVORK5CYII=', 'base64');
    fd.append('files', new Blob([png], { type: 'image/png' }), 'bang-chung.png');
    const upload = await fetch(`${base}/api/conversations/${conv.id}/upload`, { method: 'POST', headers: { Authorization: `Bearer ${learner.token}` }, body: fd });
    assert.equal(upload.status, 201);
    const uploaded = await upload.json();
    await call(`${root}/dispute`, learner.token, { reason: 'Xin hủy phần còn lại vì đổi lịch cá nhân.', sessionIds: [initial.sessions[3].id], evidenceIds: [ownMessage.id, uploaded.messages[0].id] });
    await call(`${root}/dispute`, tutor.token, { reason: 'Yêu cầu trùng lặp' }, 409);
    await call(`${root}/complete`, learner.token, {}, 409);
    await call(`${root}/complete`, tutor.token, {}, 409);
    await call(`${session(5)}/schedule`, tutor.token, { startsAt: Date.now(), endsAt: Date.now() + 600000, mode: 'online' }, 409);
    await call(`${root}/dispute-response`, tutor.token, { body: 'Đã ghi nhận, đề nghị Admin kiểm tra hồ sơ buổi 4.' });
    await attest(4, learner.token);
    const data = await call(`${root}/attendance`, admin.token);
    assert.equal(data.summary.confirmed, 4);
    assert.equal(data.disputes[0].snapshot.summary.confirmed, 3);
    assert.equal(data.disputes[0].responses.length, 1);
    assert.equal(data.evidence[0].body, ownMessage.body);
    const privateEvidence = data.evidence.find(e => e.name === 'bang-chung.png');
    assert.ok(privateEvidence.url);
    assert.equal((await fetch(new URL(privateEvidence.url, base))).status, 200);
    await call(`${root}/attendance`, outsider.token, undefined, 404);
  });

  await t.test('An inconsistent escrow balance aborts the whole resolution', async () => {
    const wallet = await call('/payments/wallet', tutor.token);
    await srv.db.run('UPDATE tutor_wallets SET escrow_balance = 0 WHERE tutor_id = $1', [tutor.id]);
    await call(`/admin/payments/${pay.payment.id}/resolve`, admin.token, { action: 'split', recognizedAmount: 540000, note: 'Kiểm tra giao dịch phải dừng khi số dư Escrow không khớp.' }, 409);
    assert.equal((await srv.db.get('SELECT status FROM payments WHERE id = $1', [pay.payment.id])).status, 'held_in_escrow');
    assert.equal((await srv.db.all('SELECT id FROM payment_settlements WHERE payment_id = $1', [pay.payment.id])).length, 0);
    assert.equal((await call('/payments/wallet', learner.token)).refundBalance, 0);
    await srv.db.run('UPDATE tutor_wallets SET escrow_balance = $1 WHERE tutor_id = $2', [wallet.escrowBalance, tutor.id]);
  });

  await t.test('Concurrent partial settlement conserves money and credits each wallet once', async () => {
    const url = `/admin/payments/${pay.payment.id}/resolve`;
    await call(url, admin.token, { action: 'split', recognizedAmount: 540000, note: 'ngắn' }, 400);
    await call(url, admin.token, { action: 'split', recognizedAmount: 1440001, note: 'Không được vượt quá số tiền đã thanh toán' }, 400);
    const body = { action: 'split', recognizedAmount: 540000, note: 'Công nhận ba buổi đầu; buổi 4 được gia sư đồng ý miễn phí theo phản hồi.' };
    const results = await Promise.all([1, 2].map(async () => {
      const res = await fetch(`${base}/api${url}`, { method: 'POST', headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    }));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    const settled = results.find(r => r.status === 200).data;
    assert.equal(settled.status, 'partially_refunded');
    assert.equal(settled.settlement.tutorAmount, 501120);
    assert.equal(settled.settlement.refundAmount, 900000);
    assert.equal(settled.settlement.feeAmount, 38880);
    assert.equal(settled.settlement.tutorAmount + settled.settlement.refundAmount + settled.settlement.feeAmount, 1440000);
    const tw = await call('/payments/wallet', tutor.token);
    const lw = await call('/payments/wallet', learner.token);
    assert.equal(tw.escrowBalance, 0);
    assert.equal(tw.availableBalance, 501120);
    assert.equal(lw.refundBalance, 900000);
    assert.equal((await srv.db.all('SELECT * FROM payment_settlements WHERE payment_id = $1', [pay.payment.id])).length, 1);
    const overview = await call('/admin/payments', admin.token);
    assert.equal(overview.summary.releasedAmount, 501120);
    assert.equal(overview.summary.refundedAmount, 900000);
    assert.equal(overview.summary.platformFeeTotal, 38880);
    await verify();
    assert.equal((await call('/payments/wallet', learner.token)).refundBalance, 900000);
    await call(`${session(1)}/issue`, learner.token, { reason: 'Không được sửa hồ sơ đã tất toán' }, 409);
    assert.equal((await detail()).class.disputeStatus, 'resolved');
  });

  await t.test('Legacy classes require two explicit policy consents before prorated settlement', async () => {
    const next = await call('/classes', tutor.token, { ...proposal, policyAccepted: true, totalSessions: 2 }, 201);
    await call(`/classes/${next.id}/confirm`, learner.token, { policyAccepted: true });
    const p = await call('/payments/create', learner.token, { confirmationId: next.id }, 201);
    await call(`/payments/${p.payment.orderCode}/verify-ocr`, learner.token, { useDemoReceipt: true });
    // Migration fixture: this course was already active before attendance v1 existed.
    await srv.db.run("UPDATE teaching_confirmations SET attendance_policy_version = '', tutor_policy_accepted_at = NULL, learner_policy_accepted_at = NULL, dispute_reason = 'Yêu cầu hủy đã gửi trước khi nâng cấp', dispute_requested_by = $2, dispute_requested_at = $3 WHERE id = $1", [next.id, learner.id, Date.now() - 3600000]);
    await initDatabase(srv.db, { demo: false });
    await initDatabase(srv.db, { demo: false });
    const migrated = await call(`/classes/${next.id}/attendance`, learner.token);
    assert.equal(migrated.class.disputeStatus, 'open');
    assert.equal(migrated.disputes.length, 1);
    assert.equal(migrated.disputes[0].snapshot.migrated, true);
    assert.equal(migrated.summary.confirmed, 0);
    await call(`/classes/${next.id}/complete`, learner.token, {}, 409);
    await call(`/admin/classes/${next.id}/dispute/continue`, admin.token, { reason: 'Đã đối chiếu yêu cầu cũ và hai bên đồng ý tiếp tục.' });
    const settle = `/admin/payments/${p.payment.id}/resolve`;
    const body = { action: 'split', recognizedAmount: 180000, note: 'Chia học phí cần có sự chấp nhận chính sách từ hai bên.' };
    await call(settle, admin.token, body, 409);
    await call(`/classes/${next.id}/attendance-policy`, learner.token, { accepted: true });
    await call(settle, admin.token, body, 409);
    await call(`/classes/${next.id}/attendance-policy`, tutor.token, { accepted: true });
    await completeAttendance(base, next.id, tutor.token, learner.token);
    await call(`/classes/${next.id}/dispute`, learner.token, { reason: 'Tạm dừng khóa để đối chiếu' });
    await call(`/admin/classes/${next.id}/dispute/continue`, admin.token, { reason: 'Hai bên đã thống nhất tiếp tục và giữ tiền trong Escrow.' });
    const completion = await Promise.all([learner.token, tutor.token].map(token => call(`/classes/${next.id}/complete`, token, {})));
    assert.ok(completion.some(c => c.status === 'completed'));
    const final = await call(`/classes/${next.id}/attendance`, admin.token);
    assert.equal(final.class.status, 'completed');
    assert.equal(final.disputes[0].resolvedAt > 0, true);
    assert.equal(final.settlement.refundAmount, 0);
  });
});
