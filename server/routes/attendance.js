import express from 'express';
import { randomUUID } from 'node:crypto';
import { fail, num, str } from '../utils/helpers.js';
import { ATTENDANCE_POLICY, auditAttendance, ensureSessions, getAttendance, lockClass, policiesAccepted, systemMessage, validateEvidence } from '../services/attendanceService.js';

export function createAttendanceRouter(ctx) {
  const { db, auth, storageService } = ctx;
  const router = express.Router();
  const publish = (cls, message) => {
    if (message) ctx.emitToConversation?.(cls.conversation_id, 'message:new', message);
    ctx.emitToConversation?.(cls.conversation_id, 'class:updated', { conversationId: cls.conversation_id });
    ctx.emitToUsers?.([cls.learner_id, cls.tutor_id], 'inbox', { conversationId: cls.conversation_id });
    ctx.emitToRole?.('admin', 'payments', {});
  };
  const route = (method, path, role, run) => router[method](path, role, async (req, res, next) => {
    try { await run(req, res); } catch (err) { next(err); }
  });
  const active = cls => { if (cls.status !== 'active') fail(409, 'Lớp học không còn hoạt động.'); };
  const canSchedule = cls => {
    active(cls);
    if (cls.dispute_status === 'open') fail(409, 'Lịch học đang tạm dừng do có yêu cầu hủy.');
    if (!policiesAccepted(cls)) fail(409, 'Hai bên cần chấp nhận chính sách điểm danh trước.');
  };
  const sessionFor = async (tx, cls, id) => {
    const row = await tx.get('SELECT * FROM course_sessions WHERE id = $1 AND class_id = $2', [id, cls.id]);
    if (!row) fail(404, 'Không tìm thấy buổi học.');
    return row;
  };

  route('get', '/classes/:id/attendance', auth.requireAuth, async (req, res) => {
    const data = await db.withTransaction(async tx => {
      const cls = await lockClass(tx, req.params.id, req.account, true);
      await ensureSessions(tx, cls);
      const attendance = await getAttendance(tx, cls);
      const disputes = await tx.all('SELECT * FROM course_disputes WHERE class_id = $1 ORDER BY created_at DESC', [cls.id]);
      const responses = await tx.all(`SELECT r.* FROM dispute_responses r JOIN course_disputes d ON d.id = r.dispute_id WHERE d.class_id = $1 ORDER BY r.created_at`, [cls.id]);
      const events = await tx.all('SELECT * FROM attendance_events WHERE class_id = $1 ORDER BY created_at, id', [cls.id]);
      const evidenceIds = new Set();
      for (const event of events) for (const id of JSON.parse(event.payload).evidenceIds || []) evidenceIds.add(id);
      for (const d of [...disputes, ...responses]) for (const id of JSON.parse(d.evidence_ids)) evidenceIds.add(id);
      const evidence = [];
      for (const id of evidenceIds) {
        const m = await tx.get('SELECT * FROM messages WHERE id = $1 AND conversation_id = $2', [id, cls.conversation_id]);
        if (m) evidence.push({ id, body: m.body, name: m.attachment_name, url: m.attachment_url && storageService ? await storageService.getSignedUrl(m.attachment_url, cls.conversation_id, req.account.id) : null });
      }
      const payment = await tx.get('SELECT * FROM payments WHERE confirmation_id = $1', [cls.id]);
      const settlement = payment ? await tx.get('SELECT * FROM payment_settlements WHERE payment_id = $1', [payment.id]) : null;
      return { ...attendance, class: { id: cls.id, title: cls.title, status: cls.status, conversationId: cls.conversation_id,
        tutorId: cls.tutor_id, learnerId: cls.learner_id, totalAmount: Number(cls.total_amount), unitPrice: Number(cls.agreed_hourly_rate),
        disputeStatus: cls.dispute_status, policyVersion: cls.attendance_policy_version, tutorPolicyAccepted: Boolean(cls.tutor_policy_accepted_at), learnerPolicyAccepted: Boolean(cls.learner_policy_accepted_at), tutorCompleted: Number(cls.tutor_completed) === 1, learnerCompleted: Number(cls.learner_completed) === 1 },
        payment: payment ? { id: payment.id, amount: Number(payment.amount), platformFee: Number(payment.platform_fee), status: payment.status } : null,
        settlement: settlement ? { tutorAmount: Number(settlement.tutor_amount), refundAmount: Number(settlement.refund_amount), feeAmount: Number(settlement.fee_amount), note: settlement.note } : null,
        disputes: disputes.map(d => ({ id: d.id, requestedBy: d.requested_by, reason: d.reason, createdAt: Number(d.created_at), resolvedAt: d.resolved_at == null ? null : Number(d.resolved_at), resolutionNote: d.resolution_note,
          sessionIds: JSON.parse(d.session_ids), evidenceIds: JSON.parse(d.evidence_ids), snapshot: JSON.parse(d.snapshot),
          responses: responses.filter(r => r.dispute_id === d.id).map(r => ({ accountId: r.account_id, body: r.body, evidenceIds: JSON.parse(r.evidence_ids), createdAt: Number(r.created_at) })) })),
        evidence, events: events.map(e => ({ id: e.id, sessionId: e.session_id, actorId: e.actor_id, type: e.event_type, payload: JSON.parse(e.payload), createdAt: Number(e.created_at) })) };
    });
    res.json(data);
  });

  route('post', '/classes/:id/attendance-policy', auth.requireRole('user', 'tutor'), async (req, res) => {
    if (req.body?.accepted !== true) fail(400, 'Vui lòng chấp nhận chính sách điểm danh và hoàn tiền.');
    const cls = await db.withTransaction(async tx => {
      const cls = await lockClass(tx, req.params.id, req.account);
      if (!['active', 'pending', 'awaiting_payment'].includes(cls.status)) fail(409, 'Lớp đã kết thúc.');
      const column = cls.tutor_id === req.account.id ? 'tutor_policy_accepted_at' : 'learner_policy_accepted_at';
      await tx.run(`UPDATE teaching_confirmations SET attendance_policy_version = $1, ${column} = COALESCE(${column}, $2) WHERE id = $3`, [ATTENDANCE_POLICY, Date.now(), cls.id]);
      await ensureSessions(tx, cls);
      await auditAttendance(tx, cls, req.account.id, 'policy_accepted', { version: ATTENDANCE_POLICY });
      return cls;
    });
    publish(cls);
    res.json({ ok: true });
  });

  route('post', '/classes/:id/sessions/:sessionId/schedule', auth.requireRole('user', 'tutor'), async (req, res) => {
    const proposalId = randomUUID();
    const startsAt = num(req.body?.startsAt, 'Giờ bắt đầu', 1, 8_640_000_000_000_000, true);
    const endsAt = num(req.body?.endsAt, 'Giờ kết thúc', startsAt + 60_000, startsAt + 12 * 60 * 60 * 1000, true);
    const mode = req.body?.mode;
    if (!['online', 'offline'].includes(mode)) fail(400, 'Hình thức học không hợp lệ.');
    const reason = str(req.body?.reason ?? '', 'Ghi chú lịch học', 0, 500);
    const cls = await db.withTransaction(async tx => {
      const cls = await lockClass(tx, req.params.id, req.account);
      canSchedule(cls);
      await ensureSessions(tx, cls);
      const row = await sessionFor(tx, cls, req.params.sessionId);
      if (row.proposed_schedule) fail(409, 'Đang chờ bên còn lại phản hồi đề nghị lịch.');
      const info = (await getAttendance(tx, cls)).sessions.find(s => s.id === row.id);
      const reports = await tx.get('SELECT id FROM session_attestations WHERE session_id = $1 AND schedule_version = $2 LIMIT 1', [row.id, row.schedule_version]);
      if (row.admin_outcome === 'confirmed' || (reports && info.status !== 'not_held')) fail(409, 'Buổi đã có xác nhận hoặc tranh chấp; cần Admin xử lý trước khi đổi lịch.');
      if (row.starts_at && !reason) fail(400, 'Vui lòng nêu lý do đổi lịch/học bù.');
      const proposal = { id: proposalId, startsAt, endsAt, mode, reason };
      await tx.run('UPDATE course_sessions SET proposed_schedule = $1, proposed_by = $2 WHERE id = $3', [JSON.stringify(proposal), req.account.id, row.id]);
      await auditAttendance(tx, cls, req.account.id, 'schedule_proposed', proposal, row.id);
      // A schedule change invalidates course-level consent to release funds.
      await tx.run('UPDATE teaching_confirmations SET learner_completed = 0, tutor_completed = 0 WHERE id = $1', [cls.id]);
      return cls;
    });
    publish(cls);
    res.json({ ok: true, proposalId });
  });

  route('post', '/classes/:id/sessions/:sessionId/schedule-response', auth.requireRole('user', 'tutor'), async (req, res) => {
    if (typeof req.body?.accepted !== 'boolean') fail(400, 'Phản hồi lịch không hợp lệ.');
    const cls = await db.withTransaction(async tx => {
      const cls = await lockClass(tx, req.params.id, req.account);
      canSchedule(cls);
      const row = await sessionFor(tx, cls, req.params.sessionId);
      if (!row.proposed_schedule || row.proposed_by === req.account.id) fail(409, 'Không có đề nghị lịch từ bên còn lại.');
      const proposal = JSON.parse(row.proposed_schedule);
      if (req.body?.proposalId !== proposal.id) fail(409, 'Đề nghị lịch đã thay đổi. Vui lòng tải lại hồ sơ trước khi phản hồi.');
      if (req.body.accepted) {
        await tx.run(`UPDATE course_sessions SET starts_at = $1, ends_at = $2, mode = $3, schedule_version = schedule_version + 1,
          proposed_schedule = NULL, proposed_by = NULL, admin_outcome = NULL, issue_reason = '' WHERE id = $4`, [proposal.startsAt, proposal.endsAt, proposal.mode, row.id]);
      } else await tx.run('UPDATE course_sessions SET proposed_schedule = NULL, proposed_by = NULL WHERE id = $1', [row.id]);
      await auditAttendance(tx, cls, req.account.id, req.body.accepted ? 'schedule_accepted' : 'schedule_rejected', { ...proposal, previousVersion: Number(row.schedule_version) }, row.id);
      return cls;
    });
    publish(cls);
    res.json({ ok: true });
  });

  route('post', '/classes/:id/sessions/:sessionId/attest', auth.requireRole('user', 'tutor'), async (req, res) => {
    const outcome = req.body?.outcome;
    if (!['completed', 'not_held', 'issue'].includes(outcome)) fail(400, 'Kết quả điểm danh không hợp lệ.');
    const reason = str(req.body?.reason ?? '', 'Diễn giải', outcome === 'completed' ? 0 : 3, 1000);
    const cls = await db.withTransaction(async tx => {
      const cls = await lockClass(tx, req.params.id, req.account);
      active(cls);
      if (!policiesAccepted(cls)) fail(409, 'Hai bên cần chấp nhận chính sách trước.');
      const row = await sessionFor(tx, cls, req.params.sessionId);
      const now = Date.now();
      if (req.body?.version !== Number(row.schedule_version)) fail(409, 'Lịch buổi học đã thay đổi. Vui lòng tải lại trước khi xác nhận.');
      if (!row.ends_at || Number(row.ends_at) > now || row.proposed_schedule) fail(409, 'Chỉ xác nhận sau giờ kết thúc của lịch đã được hai bên chấp nhận.');
      if (cls.dispute_status === 'open' && Number(row.starts_at) >= Number(cls.dispute_requested_at)) fail(409, 'Buổi tương lai đã tạm dừng khi gửi yêu cầu hủy.');
      if (row.admin_outcome) fail(409, 'Buổi đã có quyết định của Admin.');
      const evidenceIds = await validateEvidence(tx, cls, req.body?.evidenceIds);
      const existing = await tx.get('SELECT * FROM session_attestations WHERE session_id = $1 AND schedule_version = $2 AND account_id = $3', [row.id, row.schedule_version, req.account.id]);
      if (existing) fail(409, 'Bạn đã xác nhận buổi này. Có thể gửi báo vấn đề bổ sung để giữ nguyên lịch sử.');
      await tx.run(`INSERT INTO session_attestations (id,session_id,schedule_version,account_id,outcome,reason,evidence_ids,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), row.id, row.schedule_version, req.account.id, outcome, reason, JSON.stringify(evidenceIds), now]);
      await auditAttendance(tx, cls, req.account.id, 'attested', { version: Number(row.schedule_version), outcome, reason, evidenceIds }, row.id, now);
      return cls;
    });
    publish(cls);
    res.json({ ok: true });
  });

  route('post', '/classes/:id/sessions/:sessionId/issue', auth.requireRole('user', 'tutor'), async (req, res) => {
    const reason = str(req.body?.reason, 'Vấn đề cần xử lý', 3, 1000);
    const cls = await db.withTransaction(async tx => {
      const cls = await lockClass(tx, req.params.id, req.account);
      active(cls);
      const row = await sessionFor(tx, cls, req.params.sessionId);
      if (!row.ends_at || Number(row.ends_at) > Date.now()) fail(409, 'Buổi học chưa kết thúc.');
      if (req.body?.version !== Number(row.schedule_version)) fail(409, 'Lịch buổi học đã thay đổi. Vui lòng tải lại hồ sơ.');
      const evidenceIds = await validateEvidence(tx, cls, req.body?.evidenceIds);
      await tx.run('UPDATE course_sessions SET issue_reason = $1, admin_outcome = NULL WHERE id = $2', [reason, row.id]);
      await tx.run('UPDATE teaching_confirmations SET learner_completed = 0, tutor_completed = 0 WHERE id = $1', [cls.id]);
      await auditAttendance(tx, cls, req.account.id, 'issue_reported', { reason, evidenceIds }, row.id);
      return cls;
    });
    publish(cls);
    res.json({ ok: true });
  });

  route('post', '/classes/:id/dispute-response', auth.requireRole('user', 'tutor'), async (req, res) => {
    const body = str(req.body?.body, 'Phản hồi', 3, 1500);
    const cls = await db.withTransaction(async tx => {
      const cls = await lockClass(tx, req.params.id, req.account);
      const dispute = await tx.get('SELECT * FROM course_disputes WHERE class_id = $1 AND resolved_at IS NULL', [cls.id]);
      if (!dispute) fail(409, 'Không có yêu cầu hủy đang mở.');
      const evidenceIds = await validateEvidence(tx, cls, req.body?.evidenceIds);
      await tx.run(`INSERT INTO dispute_responses (id,dispute_id,account_id,body,evidence_ids,created_at) VALUES ($1,$2,$3,$4,$5,$6)`, [randomUUID(), dispute.id, req.account.id, body, JSON.stringify(evidenceIds), Date.now()]);
      await auditAttendance(tx, cls, req.account.id, 'dispute_response', { body, evidenceIds });
      return cls;
    });
    publish(cls);
    res.json({ ok: true });
  });

  route('post', '/admin/classes/:id/sessions/:sessionId/resolve', auth.requireRole('admin'), async (req, res) => {
    const outcome = req.body?.outcome;
    if (!['confirmed', 'not_held'].includes(outcome)) fail(400, 'Quyết định buổi học không hợp lệ.');
    const reason = str(req.body?.reason, 'Căn cứ quyết định', 10, 1500);
    const cls = await db.withTransaction(async tx => {
      const cls = await lockClass(tx, req.params.id, req.account, true);
      active(cls);
      const row = await sessionFor(tx, cls, req.params.sessionId);
      if (!row.ends_at || Number(row.ends_at) > Date.now() || row.proposed_schedule) fail(409, 'Không được công nhận buổi tương lai hoặc lịch chưa được chấp nhận.');
      if (req.body?.version !== Number(row.schedule_version)) fail(409, 'Lịch buổi học đã thay đổi. Vui lòng tải lại hồ sơ.');
      await tx.run("UPDATE course_sessions SET admin_outcome = $1, issue_reason = '' WHERE id = $2", [outcome, row.id]);
      await tx.run('UPDATE teaching_confirmations SET learner_completed = 0, tutor_completed = 0 WHERE id = $1', [cls.id]);
      await auditAttendance(tx, cls, req.account.id, 'admin_session_decision', { outcome, reason }, row.id);
      return cls;
    });
    publish(cls);
    res.json({ ok: true });
  });

  route('post', '/admin/classes/:id/dispute/continue', auth.requireRole('admin'), async (req, res) => {
    const reason = str(req.body?.reason, 'Căn cứ tiếp tục khóa học', 10, 1500);
    const result = await db.withTransaction(async tx => {
      const cls = await lockClass(tx, req.params.id, req.account, true);
      active(cls);
      if (cls.dispute_status !== 'open') fail(409, 'Không có yêu cầu hủy đang mở.');
      await tx.run("UPDATE teaching_confirmations SET dispute_status = 'resolved' WHERE id = $1", [cls.id]);
      await tx.run('UPDATE course_disputes SET resolved_at = $1, resolution_note = $2 WHERE class_id = $3 AND resolved_at IS NULL', [Date.now(), reason, cls.id]);
      await auditAttendance(tx, cls, req.account.id, 'course_continued', { reason });
      const message = await systemMessage(tx, cls, `Admin cho tiếp tục khóa "${cls.title}"; tiền vẫn giữ trong Escrow. Căn cứ: ${reason}`);
      return { cls, message };
    });
    publish(result.cls, result.message);
    res.json({ ok: true });
  });

  route('get', '/admin/attendance', auth.requireRole('admin'), async (_req, res) => {
    const rows = await db.all(`SELECT tc.* FROM teaching_confirmations tc WHERE tc.status = 'active' AND
      (tc.dispute_status = 'open' OR EXISTS (SELECT 1 FROM course_sessions s WHERE s.class_id = tc.id AND s.ends_at <= $1)) ORDER BY tc.created_at`, [Date.now()]);
    const items = [];
    for (const cls of rows) {
      const data = await getAttendance(db, cls);
      if (data.summary.overdue || data.summary.disputed || cls.dispute_status === 'open') items.push({ classId: cls.id, title: cls.title, disputeStatus: cls.dispute_status, ...data.summary });
    }
    res.json(items);
  });
  return router;
}
