import { randomUUID } from 'node:crypto';
import { fail } from '../utils/helpers.js';

export const ATTENDANCE_POLICY = 'dual-v1';
export const RESPONSE_WINDOW_MS = 48 * 60 * 60 * 1000;
export const REMINDER_MS = 24 * 60 * 60 * 1000;

export async function lockClass(tx, id, actor, adminAllowed = false) {
  const cls = await tx.get('SELECT * FROM teaching_confirmations WHERE id = $1 FOR UPDATE', [id]);
  if (!cls || (!(adminAllowed && actor.role === 'admin') && ![cls.learner_id, cls.tutor_id].includes(actor.id))) {
    fail(404, 'Không tìm thấy lớp học.');
  }
  return cls;
}

export function policiesAccepted(cls) {
  return cls.attendance_policy_version === ATTENDANCE_POLICY && Boolean(cls.tutor_policy_accepted_at && cls.learner_policy_accepted_at);
}

export async function ensureSessions(tx, cls) {
  await tx.run(
    `INSERT INTO course_sessions (id, class_id, session_number, unit_price, created_at)
     SELECT $1 || ':' || n, $1, n, $3, $4 FROM generate_series(1, $2::integer) AS n
     ON CONFLICT (class_id, session_number) DO NOTHING`,
    [cls.id, Number(cls.total_sessions), Number(cls.agreed_hourly_rate), Number(cls.created_at)]
  );
}

export async function auditAttendance(tx, cls, actorId, type, payload, sessionId = null, now = Date.now()) {
  await tx.run(`INSERT INTO attendance_events (id, class_id, session_id, actor_id, event_type, payload, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [randomUUID(), cls.id, sessionId, actorId, type, JSON.stringify(payload), now]);
}

export async function systemMessage(tx, cls, body, now = Date.now(), senderId = cls.tutor_id) {
  const msg = { id: randomUUID(), conversationId: cls.conversation_id, senderId, body, messageType: 'system', isRead: false, sentAt: now };
  await tx.run(`INSERT INTO messages (id, conversation_id, sender_id, body, message_type, is_read, sent_at)
    VALUES ($1,$2,$3,$4,'system',0,$5)`, [msg.id, msg.conversationId, senderId, body, now]);
  await tx.run('UPDATE conversations SET updated_at = $1 WHERE id = $2', [now, cls.conversation_id]);
  return msg;
}

export async function validateEvidence(tx, cls, ids = []) {
  if (!Array.isArray(ids) || ids.length > 10 || ids.some(id => typeof id !== 'string' || id.length > 100)) fail(400, 'Bằng chứng không hợp lệ (tối đa 10 tệp/tin nhắn).');
  const unique = [...new Set(ids)];
  for (const id of unique) {
    if (!await tx.get('SELECT id FROM messages WHERE id = $1 AND conversation_id = $2 AND message_type <> \'system\'', [id, cls.conversation_id])) {
      fail(400, 'Bằng chứng phải thuộc cuộc trò chuyện của lớp học.');
    }
  }
  return unique;
}

export async function getAttendance(tx, cls, now = Date.now()) {
  const sessions = await tx.all('SELECT * FROM course_sessions WHERE class_id = $1 ORDER BY session_number', [cls.id]);
  const attestations = await tx.all(`SELECT a.* FROM session_attestations a JOIN course_sessions s ON s.id = a.session_id WHERE s.class_id = $1 ORDER BY a.created_at`, [cls.id]);
  const items = sessions.map(row => {
    const reports = attestations.filter(a => a.session_id === row.id && Number(a.schedule_version) === Number(row.schedule_version));
    const both = reports.length === 2;
    let status = !row.ends_at ? 'unscheduled' : Number(row.ends_at) > now ? 'scheduled' : 'awaiting';
    if (reports.some(a => a.outcome === 'issue') || (both && reports[0].outcome !== reports[1].outcome)) status = 'disputed';
    else if (both) status = reports[0].outcome === 'completed' ? 'confirmed' : 'not_held';
    if (row.admin_outcome) status = row.admin_outcome;
    if (row.issue_reason) status = 'disputed';
    return {
      id: row.id, number: Number(row.session_number), unitPrice: Number(row.unit_price),
      startsAt: row.starts_at == null ? null : Number(row.starts_at), endsAt: row.ends_at == null ? null : Number(row.ends_at),
      mode: row.mode, version: Number(row.schedule_version), proposedSchedule: row.proposed_schedule ? JSON.parse(row.proposed_schedule) : null,
      proposedBy: row.proposed_by, status, adminOutcome: row.admin_outcome, issueReason: row.issue_reason,
      deadline: row.ends_at == null ? null : Number(row.ends_at) + RESPONSE_WINDOW_MS,
      overdue: Boolean(row.ends_at && now >= Number(row.ends_at) + RESPONSE_WINDOW_MS && ['awaiting', 'disputed'].includes(status)),
      attestations: reports.map(a => ({ accountId: a.account_id, outcome: a.outcome, reason: a.reason, evidenceIds: JSON.parse(a.evidence_ids), createdAt: Number(a.created_at) })),
    };
  });
  const summary = { confirmed: items.filter(s => s.status === 'confirmed').length, pending: items.filter(s => s.status === 'awaiting').length,
    disputed: items.filter(s => s.status === 'disputed').length, overdue: items.filter(s => s.overdue).length, total: Number(cls.total_sessions) };
  return { sessions: items, summary, readyToComplete: cls.status === 'active' && summary.confirmed === summary.total && !summary.disputed && !items.some(s => s.proposedSchedule) && cls.dispute_status !== 'open' && policiesAccepted(cls) };
}

export async function migrateLegacyDisputes(db) {
  await db.withTransaction(async tx => {
    const rows = await tx.all(`SELECT * FROM teaching_confirmations
      WHERE status = 'active' AND dispute_status = '' AND TRIM(dispute_reason) <> '' FOR UPDATE`);
    for (const cls of rows) {
      const now = Date.now();
      await ensureSessions(tx, cls);
      const snapshot = { ...(await getAttendance(tx, cls, now)), migrated: true, capturedAt: now, policyVersion: cls.attendance_policy_version, totalAmount: Number(cls.total_amount) };
      await tx.run(`INSERT INTO course_disputes (id,class_id,requested_by,reason,snapshot,created_at)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [randomUUID(), cls.id, cls.dispute_requested_by, cls.dispute_reason, JSON.stringify(snapshot), Number(cls.dispute_requested_at || now)]);
      await tx.run("UPDATE teaching_confirmations SET dispute_status = 'open', learner_completed = 0, tutor_completed = 0 WHERE id = $1", [cls.id]);
      await auditAttendance(tx, cls, cls.dispute_requested_by, 'legacy_dispute_migrated', { reason: cls.dispute_reason, capturedAt: now }, null, now);
    }
  });
}

export async function processAttendanceNotifications(ctx, now = Date.now()) {
  const notices = await ctx.db.withTransaction(async tx => {
    const rows = await tx.all(`SELECT DISTINCT tc.* FROM teaching_confirmations tc JOIN course_sessions s ON s.class_id = tc.id
      WHERE tc.status = 'active' AND tc.dispute_status <> 'open' AND s.ends_at <= $1`, [now - REMINDER_MS]);
    const notices = [];
    for (const row of rows) {
      const cls = await lockClass(tx, row.id, { id: row.tutor_id });
      const data = await getAttendance(tx, cls, now);
      for (const s of data.sessions.filter(s => ['awaiting', 'disputed'].includes(s.status) && s.endsAt <= now - REMINDER_MS)) {
        const kind = s.overdue ? 'overdue' : 'reminder';
        const inserted = await tx.run(`INSERT INTO attendance_notifications (session_id, schedule_version, kind, created_at)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [s.id, s.version, kind, now]);
        if (!inserted.rowCount) continue;
        const msg = await systemMessage(tx, cls, `Buổi ${s.number} — ${cls.title}: ${s.overdue ? 'đã quá hạn phản hồi 48 giờ, cần Admin xem xét. Không tự động ghi nhận đã học.' : 'vui lòng xác nhận buổi học hoặc báo vấn đề trước hạn 48 giờ.'}`, now);
        notices.push({ cls, msg, kind });
      }
    }
    return notices;
  });
  for (const { cls, msg, kind } of notices) {
    ctx.emitToConversation?.(cls.conversation_id, 'message:new', msg);
    ctx.emitToUsers?.([cls.learner_id, cls.tutor_id], 'inbox', { conversationId: cls.conversation_id });
    if (kind === 'overdue') ctx.emitToRole?.('admin', 'payments', {});
  }
}
