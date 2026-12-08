import { randomUUID } from 'node:crypto';
import express from 'express';
import { fail, num, str } from '../utils/helpers.js';
import { conversationSelect } from './chat.js';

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

export function createClassesRouter({ db, auth, emitToUsers, emitToConversation, emitToRole, emitAll }) {
  const router = express.Router();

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
      res.json(rows.map(formatClassRecord));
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
      const now = Date.now();
      const classId = randomUUID();

      const { created, systemMsg, conv } = await db.withTransaction(async tx => {
        const conv = await tx.get(
          `${conversationSelect} WHERE c.id = $1 AND c.tutor_id = $2`,
          [conversationId, tutor.id]
        );
        if (!conv || conv.mode === 'hidden') fail(404, 'Cuộc trò chuyện không tồn tại.');
        if (conv.mode === 'readonly') fail(409, 'Bạn đang chờ duyệt ngừng dạy, không thể tạo lớp học mới.');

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
        const row = await tx.get('SELECT * FROM teaching_confirmations WHERE id = $1', [classId]);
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
      const now = Date.now();

      const { updated, systemMsg } = await db.withTransaction(async tx => {
        const cls = await tx.get(
          'SELECT * FROM teaching_confirmations WHERE id = $1 AND learner_id = $2',
          [req.params.id, learner.id]
        );
        if (!cls) fail(404, 'Không tìm thấy lớp học.');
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
        const cls = await tx.get(
          'SELECT * FROM teaching_confirmations WHERE id = $1 AND (learner_id = $2 OR tutor_id = $2)',
          [req.params.id, actor.id]
        );
        if (!cls) fail(404, 'Không tìm thấy lớp học.');
        if (cls.status === 'completed') {
          fail(409, 'Lớp học đã được hoàn thành và tất toán trước đó.');
        }
        if (cls.status !== 'active') {
          fail(409, 'Chỉ có thể xác nhận hoàn thành khi lớp học đang hoạt động.');
        }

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

        await tx.run(
          `UPDATE teaching_confirmations
           SET learner_completed = 1, tutor_completed = 1, status = 'completed', completed_at = $1
           WHERE id = $2`,
          [now, cls.id]
        );

        const payment = await tx.get(
          "SELECT * FROM payments WHERE confirmation_id = $1 AND status = 'held_in_escrow'",
          [cls.id]
        );
        let releasedAmount = 0;
        if (payment) {
          releasedAmount = Number(payment.tutor_net_amount);
          await tx.run(
            "UPDATE payments SET status = 'released', released_at = $1 WHERE id = $2",
            [now, payment.id]
          );
          await tx.run(
            `UPDATE tutor_wallets
             SET escrow_balance = GREATEST(0, escrow_balance - $1),
                 available_balance = available_balance + $1,
                 updated_at = $2
             WHERE tutor_id = $3`,
            [releasedAmount, now, cls.tutor_id]
          );
          const wallet = await tx.get('SELECT available_balance FROM tutor_wallets WHERE tutor_id = $1', [cls.tutor_id]);
          await tx.run(
            `INSERT INTO wallet_transactions (id, tutor_id, payment_id, type, amount, balance_after, note, created_at)
             VALUES ($1, $2, $3, 'escrow_release', $4, $5, $6, $7)`,
            [
              randomUUID(),
              cls.tutor_id,
              payment.id,
              releasedAmount,
              Number(wallet?.available_balance ?? releasedAmount),
              `Tất toán học phí lớp "${cls.title}" (${payment.order_code})`,
              now,
            ]
          );
        }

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
        return { updated: formatClassRecord(fresh), released: Boolean(payment), systemMsg };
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
        const cls = await tx.get(
          'SELECT * FROM teaching_confirmations WHERE id = $1 AND (learner_id = $2 OR tutor_id = $2)',
          [req.params.id, actor.id]
        );
        if (!cls) fail(404, 'Không tìm thấy lớp học.');
        if (cls.status !== 'active') {
          fail(409, 'Chỉ có thể gửi yêu cầu Admin xử lý đối với lớp đang hoạt động.');
        }

        await tx.run(
          `UPDATE teaching_confirmations
           SET dispute_reason = $1, dispute_requested_by = $2, dispute_requested_at = $3
           WHERE id = $4`,
          [reason, actor.id, now, cls.id]
        );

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

  // POST /api/classes/:id/cancel — Pending/awaiting_payment can be cancelled by parties; ACTIVE class cancellation restricted to ADMIN ONLY
  router.post('/classes/:id/cancel', auth.requireAuth, async (req, res, next) => {
    try {
      const actor = req.account;
      const reason = str(req.body?.reason ?? '', 'Lý do hủy', 0, 300);
      const now = Date.now();

      const outcome = await db.withTransaction(async tx => {
        const cls = await tx.get('SELECT * FROM teaching_confirmations WHERE id = $1', [req.params.id]);
        if (!cls) fail(404, 'Không tìm thấy lớp học.');
        if (actor.role !== 'admin' && cls.learner_id !== actor.id && cls.tutor_id !== actor.id) {
          fail(403, 'Bạn không có quyền hủy lớp học này.');
        }
        if (['completed', 'cancelled'].includes(cls.status)) {
          fail(409, 'Không thể hủy lớp học đã hoàn thành hoặc đã hủy.');
        }
        if (cls.status === 'active' && actor.role !== 'admin') {
          fail(403, 'Lớp học đang hoạt động đã thanh toán Escrow. Chỉ Quản trị viên mới có quyền xử lý hủy/hoàn tiền hoặc giải ngân.');
        }

        await tx.run(
          `UPDATE teaching_confirmations
           SET status = 'cancelled', cancelled_at = $1, cancel_reason = $2
           WHERE id = $3`,
          [now, reason, cls.id]
        );

        const payment = await tx.get('SELECT * FROM payments WHERE confirmation_id = $1', [cls.id]);
        let refunded = false;
        if (payment?.status === 'held_in_escrow') {
          refunded = true;
          const netAmount = Number(payment.tutor_net_amount);
          const fullAmount = Number(payment.amount);
          await tx.run("UPDATE payments SET status = 'refunded', refunded_at = $1 WHERE id = $2", [now, payment.id]);
          await tx.run(
            `UPDATE tutor_wallets
             SET escrow_balance = GREATEST(0, escrow_balance - $1), updated_at = $2
             WHERE tutor_id = $3`,
            [netAmount, now, cls.tutor_id]
          );
          const tutorWallet = await tx.get('SELECT escrow_balance FROM tutor_wallets WHERE tutor_id = $1', [cls.tutor_id]);
          await tx.run(
            `INSERT INTO wallet_transactions (id, tutor_id, payment_id, type, amount, balance_after, note, created_at)
             VALUES ($1, $2, $3, 'escrow_refund', $4, $5, $6, $7)`,
            [
              randomUUID(),
              cls.tutor_id,
              payment.id,
              -netAmount,
              Number(tutorWallet?.escrow_balance ?? 0),
              `Admin hoàn tiền học phí lớp "${cls.title}" (${payment.order_code})`,
              now,
            ]
          );

          // Credit learner refund_balance
          await tx.run(
            `INSERT INTO tutor_wallets (tutor_id, available_balance, escrow_balance, pending_withdrawal_balance, refund_balance, updated_at)
             VALUES ($1, 0, 0, 0, $2, $3)
             ON CONFLICT (tutor_id)
             DO UPDATE SET refund_balance = tutor_wallets.refund_balance + EXCLUDED.refund_balance, updated_at = EXCLUDED.updated_at`,
            [cls.learner_id, fullAmount, now]
          );
          const learnerWallet = await tx.get('SELECT refund_balance FROM tutor_wallets WHERE tutor_id = $1', [cls.learner_id]);
          await tx.run(
            `INSERT INTO wallet_transactions (id, tutor_id, payment_id, type, amount, balance_after, note, created_at)
             VALUES ($1, $2, $3, 'refund_credit', $4, $5, $6, $7)`,
            [
              randomUUID(),
              cls.learner_id,
              payment.id,
              fullAmount,
              Number(learnerWallet?.refund_balance ?? fullAmount),
              `Hoàn tiền lớp "${cls.title}" (${payment.order_code}) vào ví`,
              now,
            ]
          );
        } else if (payment?.status === 'pending') {
          await tx.run("UPDATE payments SET status = 'failed' WHERE id = $1", [payment.id]);
        }

        const systemMsg = await postSystemMessage(
          tx,
          cls.conversation_id,
          actor.id,
          `Lớp học "${cls.title}" đã bị hủy.${reason ? ` Lý do: ${reason}.` : ''}${refunded ? ' Học phí đang tạm giữ đã được hoàn trả vào ví học viên.' : ''}`,
          now
        );

        const fresh = await tx.get(
          `SELECT tc.*, p.id AS payment_id, p.status AS payment_status, p.order_code
           FROM teaching_confirmations tc
           LEFT JOIN payments p ON p.confirmation_id = tc.id
           WHERE tc.id = $1`,
          [cls.id]
        );
        return { updated: formatClassRecord(fresh), refunded, systemMsg };
      });

      emitToConversation?.(outcome.updated.conversationId, 'message:new', outcome.systemMsg);
      emitToConversation?.(outcome.updated.conversationId, 'class:updated', outcome.updated);
      emitToUsers?.([outcome.updated.learnerId, outcome.updated.tutorId], 'inbox', {
        conversationId: outcome.updated.conversationId,
      });
      if (outcome.refunded) {
        emitToUsers?.([outcome.updated.learnerId, outcome.updated.tutorId], 'payment:updated', { status: 'refunded' });
        emitToUsers?.([outcome.updated.learnerId, outcome.updated.tutorId], 'wallet:updated', {});
        emitToRole?.('admin', 'payments', {});
        emitAll?.('catalog', {});
      }

      res.json(outcome.updated);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
