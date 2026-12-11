import { randomUUID } from 'node:crypto';
import { fail } from '../utils/helpers.js';
import { auditAttendance, getAttendance, policiesAccepted } from './attendanceService.js';

// Caller holds the class row lock. Every resolution path uses the same class -> payment -> wallet lock order.
export async function settlePayment(tx, cls, actor, recognizedAmount, note, { automatic = false, now = Date.now() } = {}) {
  const payment = await tx.get('SELECT * FROM payments WHERE confirmation_id = $1 FOR UPDATE', [cls.id]);
  if (!payment || payment.status !== 'held_in_escrow') fail(409, 'Khoản tiền đã được xử lý hoặc không còn trong Escrow.');
  const amount = Number(payment.amount);
  if (!Number.isSafeInteger(recognizedAmount) || recognizedAmount < 0 || recognizedAmount > amount) fail(400, 'Học phí được công nhận không hợp lệ.');
  if (recognizedAmount > 0 && recognizedAmount < amount && !policiesAccepted(cls)) fail(409, 'Hai bên cần chấp nhận chính sách điểm danh và hoàn tiền theo buổi trước khi chia học phí.');
  const attendance = await getAttendance(tx, cls, now);
  if (automatic && !attendance.readyToComplete) fail(409, 'Chưa đủ buổi được xác minh hoặc lớp còn yêu cầu xử lý.');
  // The original payment freezes the fee rate; use integer ratios to avoid changing it with server configuration.
  const feeAmount = Math.round(recognizedAmount * Number(payment.platform_fee) / amount);
  const tutorAmount = recognizedAmount - feeAmount;
  const refundAmount = amount - recognizedAmount;
  const status = refundAmount === 0 ? 'released' : recognizedAmount === 0 ? 'refunded' : 'partially_refunded';
  const settlementId = randomUUID();
  const basis = { policy: cls.attendance_policy_version, attendance, disputeStatus: cls.dispute_status };
  await tx.run(`INSERT INTO payment_settlements (id,payment_id,actor_id,recognized_amount,tutor_amount,refund_amount,fee_amount,note,basis,created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [settlementId, payment.id, actor.id, recognizedAmount, tutorAmount, refundAmount, feeAmount, note, JSON.stringify(basis), now]);
  for (const id of [cls.tutor_id, cls.learner_id].sort()) {
    await tx.run(`INSERT INTO tutor_wallets (tutor_id,updated_at) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, now]);
    await tx.get('SELECT tutor_id FROM tutor_wallets WHERE tutor_id = $1 FOR UPDATE', [id]);
  }
  const debit = await tx.run(`UPDATE tutor_wallets SET escrow_balance = escrow_balance - $1, available_balance = available_balance + $2, updated_at = $3
    WHERE tutor_id = $4 AND escrow_balance >= $1`, [Number(payment.tutor_net_amount), tutorAmount, now, cls.tutor_id]);
  if (debit.rowCount !== 1) fail(409, 'Số dư Escrow không khớp; chưa thể tất toán.');
  const tutorWallet = await tx.get('SELECT * FROM tutor_wallets WHERE tutor_id = $1', [cls.tutor_id]);
  await tx.run(`INSERT INTO wallet_transactions (id,tutor_id,payment_id,type,amount,balance_after,note,created_at)
    VALUES ($1,$2,$3,'escrow_release',$4,$5,$6,$7)`, [randomUUID(), cls.tutor_id, payment.id, tutorAmount, Number(tutorWallet.available_balance), note, now]);
  const returnedNet = Number(payment.tutor_net_amount) - tutorAmount;
  if (returnedNet) await tx.run(`INSERT INTO wallet_transactions (id,tutor_id,payment_id,type,amount,balance_after,note,created_at)
    VALUES ($1,$2,$3,'escrow_refund',$4,$5,$6,$7)`, [randomUUID(), cls.tutor_id, payment.id, -returnedNet, Number(tutorWallet.escrow_balance), note, now]);
  if (refundAmount) {
    await tx.run('UPDATE tutor_wallets SET refund_balance = refund_balance + $1, updated_at = $2 WHERE tutor_id = $3', [refundAmount, now, cls.learner_id]);
    const wallet = await tx.get('SELECT refund_balance FROM tutor_wallets WHERE tutor_id = $1', [cls.learner_id]);
    await tx.run(`INSERT INTO wallet_transactions (id,tutor_id,payment_id,type,amount,balance_after,note,created_at)
      VALUES ($1,$2,$3,'refund_credit',$4,$5,$6,$7)`, [randomUUID(), cls.learner_id, payment.id, refundAmount, Number(wallet.refund_balance), note, now]);
  }
  await tx.run('UPDATE payments SET status = $1, released_at = $2, refunded_at = $3 WHERE id = $4', [status, tutorAmount ? now : null, refundAmount ? now : null, payment.id]);
  // Admin decisions do not impersonate either party's completion confirmation.
  await tx.run(`UPDATE teaching_confirmations SET status = $1, completed_at = $2, cancelled_at = $3, cancel_reason = $4,
    dispute_status = CASE WHEN dispute_status = 'open' THEN 'resolved' ELSE dispute_status END WHERE id = $5`,
  [refundAmount ? 'cancelled' : 'completed', refundAmount ? null : now, refundAmount ? now : null, refundAmount ? note : '', cls.id]);
  await tx.run('UPDATE course_disputes SET resolved_at = $1, resolution_note = $2 WHERE class_id = $3 AND resolved_at IS NULL', [now, note, cls.id]);
  await auditAttendance(tx, cls, actor.id, 'settlement', { settlementId, recognizedAmount, tutorAmount, refundAmount, feeAmount, note }, null, now);
  return { status, recognizedAmount, tutorAmount, refundAmount, feeAmount };
}
