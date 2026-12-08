import { randomUUID } from 'node:crypto';
import express from 'express';
import {
  accountStatus,
  checkTutorResignBlockers,
  fail,
  fieldLabels,
  findAreas,
  formatListing,
  listingSelect,
  readRequest,
  reviewFields,
  str,
  subjects,
  validateListing,
  validateLocation,
} from '../utils/helpers.js';

export function createTutorsRouter({ db, env, auth, emitToUsers, emitToRole, emitAll }) {
  const router = express.Router();

  router.get('/config', (_req, res) => {
    res.json({
      subjects,
      fieldLabels,
      reviewFields,
      demo: env.demo,
      tileUrl: env.tileUrl,
      platformFeeRate: env.platformFeeRate,
      paymentDemoMode: env.paymentDemoMode,
      bankName: env.bankName,
      bankBin: env.bankBin,
      bankAccountNo: env.bankAccountNo,
      bankAccountHolder: env.bankAccountHolder,
    });
  });

  router.get('/areas', (req, res) => {
    const q = String(req.query.q ?? '').trim().slice(0, 100);
    res.json(findAreas(q));
  });

  router.get('/listings', async (_req, res, next) => {
    try {
      const rows = await db.all(`${listingSelect} WHERE l.visible = 1 ORDER BY l.updated_at DESC`);
      res.json(rows.map(formatListing));
    } catch (err) {
      next(err);
    }
  });

  router.get('/listings/:id', async (req, res, next) => {
    try {
      const id = req.params.id;
      if (!/^[\w-]+$/.test(id)) fail(404, 'Gia sư không tồn tại');
      const row = await db.get(`${listingSelect} WHERE l.visible = 1 AND l.account_id = $1`, [id]);
      if (!row) fail(404, 'Gia sư không tồn tại');
      res.json(formatListing(row));
    } catch (err) {
      next(err);
    }
  });

  router.put('/my-listing', auth.requireRole('tutor'), async (req, res, next) => {
    try {
      const account = req.account;
      const data = validateListing(req.body ?? {});
      const pendingResign = await db.get(
        "SELECT 1 AS ok FROM requests WHERE account_id = $1 AND kind = 'resign' AND status = 'pending'",
        [account.id]
      );
      if (pendingResign) fail(409, 'Bạn có yêu cầu từ bỏ vai trò đang chờ duyệt.');

      await db.run(
        `UPDATE listings
         SET title = $1, subjects = $2, mode = $3, rate = $4, qualification = $5,
             experience = $6, bio = $7, updated_at = $8
         WHERE account_id = $9`,
        [
          data.title,
          JSON.stringify(data.subjects),
          data.mode,
          data.rate,
          data.qualification,
          data.experience,
          data.bio,
          Date.now(),
          account.id,
        ]
      );
      emitAll?.('catalog', {});
      res.json(await accountStatus(db, account));
    } catch (err) {
      next(err);
    }
  });

  router.post('/requests', auth.requireRole('user', 'tutor'), async (req, res, next) => {
    try {
      const account = req.account;
      const data = req.body ?? {};
      const { kind } = data;
      if (account.role === 'user' ? kind !== 'apply' : !['location', 'resign'].includes(kind)) {
        fail(403, 'Tài khoản không thể gửi loại yêu cầu này.');
      }

      const now = Date.now();
      if (kind !== 'resign' && Number(account.blocked_until ?? 0) > now) {
        fail(423, 'Bạn cần chờ đủ 24 giờ kể từ khi hồ sơ bị từ chối.');
      }

      if (kind === 'resign') {
        const blockers = await checkTutorResignBlockers(db, account.id);
        if (blockers.length > 0) {
          fail(409, `Chưa thể ngừng làm gia sư vì bạn ${blockers.join(', ')}. Vui lòng hoàn tất mọi khóa học và rút toàn bộ số dư ví trước.`);
        }
      }

      let payload;
      if (kind === 'apply') payload = { ...validateListing(data), ...validateLocation(data) };
      else if (kind === 'location') payload = validateLocation(data);
      else payload = { reason: str(data.reason ?? '', 'Lý do', 0, 500) };

      const id = randomUUID();
      await db.withTransaction(async tx => {
        const pending = await tx.get(
          "SELECT 1 AS ok FROM requests WHERE account_id = $1 AND status = 'pending'",
          [account.id]
        );
        if (pending) fail(409, 'Bạn đã có một yêu cầu đang chờ duyệt.');
        await tx.run(
          'INSERT INTO requests (id, account_id, kind, payload, created_at) VALUES ($1, $2, $3, $4, $5)',
          [id, account.id, kind, JSON.stringify(payload), now]
        );
      });

      if (kind === 'resign') {
        const rows = await db.all('SELECT learner_id FROM conversations WHERE tutor_id = $1 AND archived_at IS NULL', [account.id]);
        emitToUsers?.([account.id, ...rows.map(r => r.learner_id)], 'inbox', { tutorId: account.id });
        emitAll?.('catalog', {});
      }
      emitToUsers?.([account.id], 'account', {});
      emitToRole?.('admin', 'reviews', {});

      const created = await db.get('SELECT * FROM requests WHERE id = $1', [id]);
      res.status(201).json(readRequest(created));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
