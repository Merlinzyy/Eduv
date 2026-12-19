import { randomUUID } from 'node:crypto';
import express from 'express';
import { fail, num, str } from '../utils/helpers.js';
import { conversationSelect } from './chat.js';
import { createAttendanceRouter } from './attendance.js';
import { ATTENDANCE_POLICY, auditAttendance, ensureSessions, getAttendance, lockClass, validateEvidence } from '../services/attendanceService.js';
import { settlePayment } from '../services/settlementService.js';

export function formatClassRecord(row) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    learnerId: row.learner_id,
    tutorId: row.tutor_id,
    listingId: row.listing_id,
    learnerName: row.learner_name ?? null,
    tutorName: row.tutor_name ?? null,
    title: row.title,
    subject: row.subject,
    scheduleNote: row.schedule_note || '',
    totalSessions: Number(row.total_sessions),
    agreedHourlyRate: Number(row.agreed_hourly_rate),
    totalAmount: Number(row.total_amount),
    tutorConfirmed: Number(row.tutor_confirmed) === 1,
    learnerConfirmed: Number(row.learner_confirmed) === 1,
    tutorCompleted: Number(row.tutor_completed) === 1,
    learnerCompleted: Number(row.learner_completed) === 1,
    status: row.status,
    disputeReason: row.dispute_reason || '',
    disputeStatus: row.dispute_status || '',
    tutorPolicyAccepted: Boolean(row.tutor_policy_accepted_at),
    learnerPolicyAccepted: Boolean(row.learner_policy_accepted_at),
    disputeRequestedBy: row.dispute_requested_by ?? null,
    disputeRequestedAt: row.dispute_requested_at == null ? null : Number(row.dispute_requested_at),
    createdAt: Number(row.created_at),
    confirmedAt: row.confirmed_at == null ? null : Number(row.confirmed_at),
    activatedAt: row.activated_at == null ? null : Number(row.activated_at),
    completedAt: row.completed_at == null ? null : Number(row.completed_at),
    cancelledAt: row.cancelled_at == null ? null : Number(row.cancelled_at),
    cancelReason: row.cancel_reason || '',
    paymentId: row.payment_id ?? null,
    paymentStatus: row.payment_status ?? null,
    orderCode: row.order_code ?? null,
    hasReview: Boolean(row.review_id),
  };
}

export function createClassesRouter(ctx) {
  const { db, auth, emitToUsers, emitToConversation, emitToRole, emitAll } = ctx;
  const router = express.Router();
  router.use(createAttendanceRouter(ctx));
  ctx.attendanceEnabled = true;

  async function postSystemMessage(tx, convId, senderId, body, now) {
    const id = randomUUID();
    await tx.run(
      `INSERT INTO messages (id, conversation_id, sender_id, body, message_type, is_read, sent_at)
       VALUES ($1, $2, $3, $4, 'system', 0, $5)`,
      [id, convId, senderId, body, now]
    );
    await tx.run('UPDATE conversations SET updated_at = $1 WHERE id = $2', [now, convId]);
    return {
      id,
      conversationId: convId,
      senderId,
      body,
      messageType: 'system',
      isRead: false,
      sentAt: now,
    };
  }

  // GET /api/classes — List classes for logged-in Learner or Tutor
  router.get('/classes', auth.requireAuth, async (req, res, next) => {
    try {
      const me = req.account;
      const rows = await db.all(
        `SELECT tc.*, la.name AS learner_name, ta.name AS tutor_name,
                p.id AS payment_id, p.status AS payment_status, p.order_code, r.id AS review_id
         FROM teaching_confirmations tc
         JOIN accounts la ON la.id = tc.learner_id
         JOIN accounts ta ON ta.id = tc.tutor_id
         LEFT JOIN payments p ON p.confirmation_id = tc.id
         LEFT JOIN reviews r ON r.confirmation_id = tc.id
         WHERE (tc.learner_id = $1 OR tc.tutor_id = $1)
           AND tc.learner_id NOT LIKE 'sample-%'
         ORDER BY tc.created_at DESC`,
        [me.id]
      );
      res.json(await Promise.all(rows.map(async row => ({ ...formatClassRecord(row), ...(await getAttendance(db, row)) }))));
    } catch (err) {
      next(err);
    }
  });

  // POST /api/classes — Tutor creates a class proposal inside an open conversation (allows concurrent classes across DIFFERENT learners)
  router.post('/classes', auth.requireRole('tutor'), async (req, res, next) => {
    try {
      const tutor = req.account;
      const conversationId = str(req.body?.conversationId, 'Cuộc trò chuyện', 1, 100);
      const title = str(req.body?.title, 'Tên khóa học', 3, 120);
      const subject = str(req.body?.subject, 'Môn học', 1, 60);
      const scheduleNote = str(req.body?.scheduleNote ?? '', 'Lịch học dự kiến', 0, 300);
      const totalSessions = num(req.body?.totalSessions, 'Số buổi học', 1, 200, true);
      const agreedHourlyRate = num(req.body?.agreedHourlyRate, 'Học phí mỗi buổi', 1000, 10_000_000, true);
      const totalAmount = totalSessions * agreedHourlyRate;
      if (req.body?.policyAccepted !== true) fail(400, 'Vui lòng chấp nhận chính sách điểm danh và hoàn tiền theo buổi.');
      const now = Date.now();
      const classId = randomUUID();

      const { created, systemMsg, conv } = await db.withTransaction(async tx => {
        const conv = await tx.get(
          `${conversationSelect} WHERE c.id = $1 AND c.tutor_id = $2`,
          [conversationId, tutor.id]
        );
        if (!conv || conv.mode === 'hidden') fail(404, 'Cuộc trò chuyện không tồn tại.');
        if (conv.mode === 'readonly') fail(409, 'Bạn đang chờ duyệt ngừng dạy, không thể tạo lớp học mới.');
        if (conv.learner_role === 'admin') fail(403, 'Không thể tạo lớp học trong cuộc trò chuyện với quản trị viên.');

        // Only prevent duplicate open class within the SAME conversation (1 learner), never across different learners
        const openClass = await tx.get(
          `SELECT id FROM teaching_confirmations
           WHERE conversation_id = $1 AND status IN ('pending', 'awaiting_payment', 'active')`,
          [conv.id]
        );
        if (openClass) {
          fail(409, 'Bạn đã có một đề nghị/lớp học chưa kết thúc với học viên này.');
        }

        await tx.run(
          `INSERT INTO teaching_confirmations (
            id, conversation_id, learner_id, tutor_id, listing_id,
            title, subject, schedule_note, total_sessions, agreed_hourly_rate, total_amount,
            tutor_confirmed, learner_confirmed, tutor_completed, learner_completed,
            status, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, 0, 0, 0, 'pending', $12)`,
          [
            classId,
            conv.id,
            conv.learner_id,
            tutor.id,
            tutor.id,
            title,
            subject,
            scheduleNote,
            totalSessions,
            agreedHourlyRate,
            totalAmount,
            now,
          ]
        );

        const msgText = `Gia sư đã tạo lớp học "${title}" (${subject} · ${totalSessions} buổi × ${agreedHourlyRate.toLocaleString('vi-VN')}đ = ${totalAmount.toLocaleString('vi-VN')}đ). Vui lòng xác nhận tham gia và chuyển khoản Techcombank để kích hoạt lớp.`;
        const systemMsg = await postSystemMessage(tx, conv.id, tutor.id, msgText, now);
        await tx.run('UPDATE teaching_confirmations SET attendance_policy_version = $1, tutor_policy_accepted_at = $2 WHERE id = $3', [ATTENDANCE_POLICY, now, classId]);
        const row = await tx.get('SELECT * FROM teaching_confirmations WHERE id = $1', [classId]);
        await ensureSessions(tx, row);
        await auditAttendance(tx, row, tutor.id, 'policy_accepted', { version: ATTENDANCE_POLICY }, null, now);
        return { created: formatClassRecord(row), systemMsg, conv };
      });

      emitToConversation?.(conv.id, 'message:new', systemMsg);
      emitToConversation?.(conv.id, 'class:updated', created);
      emitToUsers?.([conv.learner_id, conv.tutor_id], 'inbox', { conversationId: conv.id });

      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/classes/:id/confirm — Learner confirms participation -> awaiting_payment
  router.post('/classes/:id/confirm', auth.requireRole('user'), async (req, res, next) => {
    try {
      const learner = req.account;
      if (req.body?.policyAccepted !== true) fail(400, 'Vui lòng chấp nhận chính sách điểm danh và hoàn tiền theo buổi.');
      const now = Date.now();

      const { updated, systemMsg } = await db.withTransaction(async tx => {
        const cls = await tx.get(
          'SELECT * FROM teaching_confirmations WHERE id = $1 AND learner_id = $2 FOR UPDATE',
          [req.params.id, learner.id]
        );
        if (!cls) fail(404, 'Không tìm thấy lớp học.');
        if (['pending', 'awaiting_payment'].includes(cls.status)) {
          await tx.run('UPDATE teaching_confirmations SET attendance_policy_version = $1, learner_policy_accepted_at = COALESCE(learner_policy_accepted_at, $2) WHERE id = $3', [ATTENDANCE_POLICY, now, cls.id]);
          await auditAttendance(tx, cls, learner.id, 'policy_accepted', { version: ATTENDANCE_POLICY }, null, now);
        }
        if (cls.status === 'awaiting_payment') {
          return { updated: formatClassRecord(cls), systemMsg: null };
        }
        if (cls.status !== 'pending') {
          fail(409, 'Lớp học không ở trạng thái chờ xác nhận.');
        }

        await tx.run(
          `UPDATE teaching_confirmations
           SET learner_confirmed = 1, status = 'awaiting_payment', confirmed_at = $1
           WHERE id = $2`,
          [now, cls.id]
        );

        const msgText = `Học viên đã xác nhận tham gia lớp "${cls.title}". Đang chờ chuyển khoản ${Number(cls.total_amount).toLocaleString('vi-VN')}đ qua Techcombank và xác minh OCR.`;
        const systemMsg = await postSystemMessage(tx, cls.conversation_id, learner.id, msgText, now);
        const fresh = await tx.get('SELECT * FROM teaching_confirmations WHERE id = $1', [cls.id]);
        return { updated: formatClassRecord(fresh), systemMsg };
      });

      if (systemMsg) emitToConversation?.(updated.conversationId, 'message:new', systemMsg);
      emitToConversation?.(updated.conversationId, 'class:updated', updated);
      emitToUsers?.([updated.learnerId, updated.tutorId], 'inbox', { conversationId: updated.conversationId });

      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/classes/:id/complete — Dual confirmation of course completion -> releases Escrow
  router.post('/classes/:id/complete', auth.requireRole('user', 'tutor'), async (req, res, next) => {
    try {
      const actor = req.account;
      const now = Date.now();

      const outcome = await db.withTransaction(async tx => {
        const cls = await lockClass(tx, req.params.id, actor);
        if (cls.status !== 'active') fail(409, 'Chỉ có thể hoàn thành lớp đang hoạt động.');
        if (cls.dispute_status === 'open') fail(409, 'Đang xử lý yêu cầu hủy; không thể tất toán.');
        await ensureSessions(tx, cls);
        if (!(await getAttendance(tx, cls, now)).readyToComplete) fail(409, 'Cần đủ số buổi được xác minh, không còn vấn đề và hai bên đã chấp nhận chính sách.');

        const isLearner = cls.learner_id === actor.id;
        if (isLearner && Number(cls.learner_completed) === 1) {
          fail(409, 'Bạn đã xác nhận hoàn thành khóa học rồi, đang chờ gia sư xác nhận.');
        }
        if (!isLearner && Number(cls.tutor_completed) === 1) {
          fail(409, 'Bạn đã xác nhận hoàn thành khóa học rồi, đang chờ học viên xác nhận.');
        }

        const nextLearnerDone = isLearner ? 1 : Number(cls.learner_completed);
        const nextTutorDone = !isLearner ? 1 : Number(cls.tutor_completed);
        const bothCompleted = nextLearnerDone === 1 && nextTutorDone === 1;

        if (!bothCompleted) {
          await tx.run(
            'UPDATE teaching_confirmations SET learner_completed = $1, tutor_completed = $2 WHERE id = $3',
            [nextLearnerDone, nextTutorDone, cls.id]
          );
          const actorLabel = isLearner ? 'Học viên' : 'Gia sư';
          const waitingLabel = isLearner ? 'gia sư' : 'học viên';
          const systemMsg = await postSystemMessage(
            tx,
            cls.conversation_id,
            actor.id,
            `${actorLabel} đã xác nhận hoàn thành khóa học "${cls.title}". Chờ ${waitingLabel} xác nhận để tất toán học phí.`,
            now
          );
          const fresh = await tx.get('SELECT * FROM teaching_confirmations WHERE id = $1', [cls.id]);
          return { updated: formatClassRecord(fresh), released: false, systemMsg };
        }

        await tx.run('UPDATE teaching_confirmations SET learner_completed = 1, tutor_completed = 1 WHERE id = $1', [cls.id]);
        const settlement = await settlePayment(tx, cls, actor, Number(cls.total_amount), `Hoàn thành khóa học "${cls.title}"`, { automatic: true, now });
        const releasedAmount = settlement.tutorAmount;

        const systemMsg = await postSystemMessage(
          tx,
          cls.conversation_id,
          actor.id,
          `Cả hai bên đã xác nhận hoàn thành khóa học "${cls.title}".${releasedAmount > 0 ? ` Đã tất toán ${releasedAmount.toLocaleString('vi-VN')}đ vào ví khả dụng của gia sư.` : ''}`,
          now
        );
        const fresh = await tx.get(
          `SELECT tc.*, p.id AS payment_id, p.status AS payment_status, p.order_code
           FROM teaching_confirmations tc
           LEFT JOIN payments p ON p.confirmation_id = tc.id
           WHERE tc.id = $1`,
          [cls.id]
        );
        return { updated: formatClassRecord(fresh), released: true, systemMsg };
      });

      emitToConversation?.(outcome.updated.conversationId, 'message:new', outcome.systemMsg);
      emitToConversation?.(outcome.updated.conversationId, 'class:updated', outcome.updated);
      emitToUsers?.([outcome.updated.learnerId, outcome.updated.tutorId], 'inbox', {
        conversationId: outcome.updated.conversationId,
      });

      if (outcome.released) {
        emitToUsers?.([outcome.updated.learnerId, outcome.updated.tutorId], 'payment:updated', {
          status: 'released',
        });
        emitToUsers?.([outcome.updated.tutorId], 'wallet:updated', {});
        emitToRole?.('admin', 'payments', {});
        emitAll?.('catalog', {});
      }

      res.json(outcome.updated);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/classes/:id/dispute — Learner or Tutor requests Admin resolution on an active class
  router.post('/classes/:id/dispute', auth.requireRole('user', 'tutor'), async (req, res, next) => {
    try {
      const actor = req.account;
      const reason = str(req.body?.reason, 'Lý do yêu cầu Admin xử lý', 3, 400);
      const now = Date.now();

      const { updated, systemMsg } = await db.withTransaction(async tx => {
        const cls = await lockClass(tx, req.params.id, actor);
        if (cls.status !== 'active') fail(409, 'Chỉ có thể yêu cầu hủy lớp đang hoạt động.');
        if (cls.dispute_status === 'open') fail(409, 'Đã có yêu cầu hủy đang được xử lý.');
        await ensureSessions(tx, cls);
        const evidenceIds = await validateEvidence(tx, cls, req.body?.evidenceIds);
        const sessionIds = req.body?.sessionIds ?? [];
        if (!Array.isArray(sessionIds) || sessionIds.length > Number(cls.total_sessions)) fail(400, 'Danh sách buổi liên quan không hợp lệ.');
        const snapshot = await getAttendance(tx, cls, now);
        if (sessionIds.some(id => !snapshot.sessions.some(s => s.id === id))) fail(400, 'Buổi liên quan không thuộc lớp.');
        await tx.run(`INSERT INTO course_disputes (id,class_id,requested_by,reason,session_ids,evidence_ids,snapshot,created_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), cls.id, actor.id, reason, JSON.stringify(sessionIds), JSON.stringify(evidenceIds), JSON.stringify({ ...snapshot, policyVersion: cls.attendance_policy_version, totalAmount: Number(cls.total_amount) }), now]);
        await tx.run(`UPDATE teaching_confirmations SET dispute_reason = $1, dispute_requested_by = $2, dispute_requested_at = $3,
          dispute_status = 'open', learner_completed = 0, tutor_completed = 0 WHERE id = $4`, [reason, actor.id, now, cls.id]);
        await auditAttendance(tx, cls, actor.id, 'cancellation_requested', { reason, sessionIds, evidenceIds }, null, now);

        const roleLabel = actor.role === 'tutor' ? 'Gia sư' : 'Học viên';
        const systemMsg = await postSystemMessage(
          tx,
          cls.conversation_id,
          actor.id,
          `${roleLabel} đã gửi yêu cầu Quản trị viên giải quyết hủy/tranh chấp lớp "${cls.title}". Lý do: ${reason}.`,
          now
        );
        const fresh = await tx.get(
          `SELECT tc.*, p.id AS payment_id, p.status AS payment_status, p.order_code
           FROM teaching_confirmations tc
           LEFT JOIN payments p ON p.confirmation_id = tc.id
           WHERE tc.id = $1`,
          [cls.id]
        );
        return { updated: formatClassRecord(fresh), systemMsg };
      });

      emitToConversation?.(updated.conversationId, 'message:new', systemMsg);
      emitToConversation?.(updated.conversationId, 'class:updated', updated);
      emitToUsers?.([updated.learnerId, updated.tutorId], 'inbox', { conversationId: updated.conversationId });
      emitToRole?.('admin', 'payments', { confirmationId: updated.id });

      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  // Paid courses must go through an audited settlement, including Admin cancellation.
  router.post('/classes/:id/cancel', auth.requireAuth, async (req, res, next) => {
    try {
      const actor = req.account;
      const reason = str(req.body?.reason ?? '', 'Lý do hủy', 0, 300);
      const outcome = await db.withTransaction(async tx => {
        const cls = await lockClass(tx, req.params.id, actor, true);
        if (cls.status === 'active') fail(actor.role === 'admin' ? 409 : 403, 'Lớp đã thanh toán; cần gửi yêu cầu hủy và xử lý trong hồ sơ thanh toán.');
        if (!['pending', 'awaiting_payment'].includes(cls.status)) fail(409, 'Lớp đã kết thúc.');
        const now = Date.now();
        await tx.run("UPDATE teaching_confirmations SET status = 'cancelled', cancelled_at = $1, cancel_reason = $2 WHERE id = $3", [now, reason, cls.id]);
        await tx.run("UPDATE payments SET status = 'failed' WHERE confirmation_id = $1 AND status = 'pending'", [cls.id]);
        const systemMsg = await postSystemMessage(tx, cls.conversation_id, actor.id, `Lớp học "${cls.title}" đã được hủy. ${reason}`, now);
        return { updated: formatClassRecord(await tx.get('SELECT * FROM teaching_confirmations WHERE id = $1', [cls.id])), systemMsg };
      });
      emitToConversation?.(outcome.updated.conversationId, 'message:new', outcome.systemMsg);
      emitToConversation?.(outcome.updated.conversationId, 'class:updated', outcome.updated);
      res.json(outcome.updated);
    } catch (err) { next(err); }
  });
  return router;
}
