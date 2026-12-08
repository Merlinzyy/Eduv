import express from 'express';
import { checkTutorResignBlockers, DAY_MS, fail, readRequest, reviewFields, str } from '../utils/helpers.js';

export function createAdminRouter({ db, auth, emitToUsers, emitToRole, emitAll }) {
  const router = express.Router();

  async function listRequests(_req, res, next) {
    try {
      const rows = await db.all(`
        SELECT r.*, a.name, a.email
        FROM requests r
        JOIN accounts a ON a.id = r.account_id
        ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.created_at DESC
      `);
      res.json(rows.map(readRequest));
    } catch (err) {
      next(err);
    }
  }

  async function reviewRequest(req, res, next) {
    try {
      const admin = req.account;
      const { id } = req.params;
      const data = req.body ?? {};
      const { decision } = data;
      if (!['approved', 'rejected'].includes(decision)) fail(400, 'Quyết định không hợp lệ.');

      const note = str(data.note ?? '', 'Ghi chú', 0, 600);
      const now = Date.now();

      const { record, peers } = await db.withTransaction(async tx => {
        const raw = await tx.get('SELECT * FROM requests WHERE id = $1', [id]);
        const record = readRequest(raw);
        if (!record) fail(404, 'Không tìm thấy yêu cầu.');
        if (record.status !== 'pending') fail(409, 'Yêu cầu này đã được xử lý.');

        const { kind, accountId, payload } = record;
        const fields = decision === 'rejected' && Array.isArray(data.fields) ? [...new Set(data.fields)] : [];
        const requiresFields = decision === 'rejected' && kind !== 'resign';
        if ((requiresFields && fields.length === 0) || !fields.every(field => reviewFields[kind].includes(field))) {
          fail(400, 'Vui lòng tích chọn các mục chưa đạt hoặc còn thiếu.');
        }

        const peerRows = kind === 'resign'
          ? await tx.all('SELECT learner_id FROM conversations WHERE tutor_id = $1 AND archived_at IS NULL', [accountId])
          : [];
        const peers = [accountId, ...peerRows.map(r => r.learner_id)];

        if (decision === 'rejected' && kind !== 'resign') {
          await tx.run('UPDATE accounts SET blocked_until = $1 WHERE id = $2', [now + DAY_MS, accountId]);
        }

        if (decision === 'approved' && kind === 'apply') {
          await tx.run('DELETE FROM users WHERE account_id = $1', [accountId]);
          await tx.run('INSERT INTO tutors (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', [accountId]);
          await tx.run(
            'INSERT INTO tutor_wallets (tutor_id, available_balance, escrow_balance, pending_withdrawal_balance, refund_balance, updated_at) VALUES ($1, 0, 0, 0, 0, $2) ON CONFLICT (tutor_id) DO NOTHING',
            [accountId, now]
          );
          await tx.run(
            `INSERT INTO listings (
              account_id, title, subjects, mode, rate, qualification, experience, bio,
              city, district, latitude, longitude, visible, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1, $13)
            ON CONFLICT (account_id) DO UPDATE SET
              title = EXCLUDED.title,
              subjects = EXCLUDED.subjects,
              mode = EXCLUDED.mode,
              rate = EXCLUDED.rate,
              qualification = EXCLUDED.qualification,
              experience = EXCLUDED.experience,
              bio = EXCLUDED.bio,
              city = EXCLUDED.city,
              district = EXCLUDED.district,
              latitude = EXCLUDED.latitude,
              longitude = EXCLUDED.longitude,
              visible = 1,
              updated_at = EXCLUDED.updated_at`,
            [
              accountId,
              payload.title,
              JSON.stringify(payload.subjects),
              payload.mode,
              payload.rate,
              payload.qualification,
              payload.experience,
              payload.bio,
              payload.city,
              payload.district,
              payload.lat,
              payload.lng,
              now,
            ]
          );
        }

        if (decision === 'approved' && kind === 'location') {
          await tx.run(
            'UPDATE listings SET city = $1, district = $2, latitude = $3, longitude = $4, updated_at = $5 WHERE account_id = $6',
            [payload.city, payload.district, payload.lat, payload.lng, now, accountId]
          );
        }

        if (decision === 'approved' && kind === 'resign') {
          const blockers = await checkTutorResignBlockers(tx, accountId);
          if (blockers.length > 0) {
            fail(409, `Không thể duyệt ngừng làm gia sư vì tài khoản ${blockers.join(', ')}.`);
          }

          await tx.run('UPDATE listings SET visible = 0, updated_at = $1 WHERE account_id = $2', [now, accountId]);
          await tx.run(
            'UPDATE conversations SET archived_at = $1, updated_at = $2 WHERE tutor_id = $3 AND archived_at IS NULL',
            [now, now, accountId]
          );
          await tx.run('DELETE FROM tutors WHERE account_id = $1', [accountId]);
          await tx.run('INSERT INTO users (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', [accountId]);
        }

        await tx.run(
          'UPDATE requests SET status = $1, fields = $2, note = $3, reviewed_by = $4, reviewed_at = $5 WHERE id = $6',
          [decision, JSON.stringify(fields), note, admin.id, now, id]
        );

        return { record, peers };
      });

      emitToUsers?.([record.accountId], 'account', {});
      if (decision === 'approved' && record.kind !== 'location') {
        emitToRole?.('admin', 'account', {});
      }
      emitToRole?.('admin', 'reviews', {});
      if (record.kind === 'resign' && peers.length) {
        emitToUsers?.(peers, 'inbox', {});
        if (decision === 'approved') {
          emitToUsers?.(peers.slice(1), 'tutor-unavailable', { message: 'Gia sư không tồn tại' });
        }
      }
      if (decision === 'approved' || record.kind === 'resign') emitAll?.('catalog', {});

      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }

  router.get('/admin/requests', auth.requireRole('admin'), listRequests);
  router.post('/admin/requests/:id/review', auth.requireRole('admin'), reviewRequest);
  router.get('/reviews', auth.requireRole('admin'), listRequests);
  router.post('/reviews/:id', auth.requireRole('admin'), reviewRequest);

  return router;
}
