import { randomUUID } from 'node:crypto';
import express from 'express';
import { DEMO_PASSWORD, hashPasswordAsync, verifyPasswordAsync } from '../config/initDb.js';
import { signAuthToken } from '../middleware/auth.js';
import { accountSelect, accountStatus, fail, str } from '../utils/helpers.js';

export function createAuthRouter({ db, env, auth, emitToRole }) {
  const router = express.Router();
  const attempts = new Map();

  function checkRateLimit(req) {
    const key = req.ip || req.socket?.remoteAddress || 'local';
    const now = Date.now();
    for (const [address, entry] of attempts) {
      if (entry.until <= now) attempts.delete(address);
    }
    const limit = attempts.get(key) ?? { count: 0, until: now + 60_000 };
    if (limit.count >= 60) {
      fail(429, 'Vui lòng chờ một phút rồi thử lại.');
    }
    limit.count++;
    attempts.set(key, limit);
  }

  async function handleRegister(req, res, next) {
    try {
      checkRateLimit(req);
      const email = str(req.body?.email, 'Email', 3, 160).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Email không hợp lệ.');
      const password = req.body?.password;
      if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
        fail(400, 'Mật khẩu cần có từ 8 đến 128 ký tự.');
      }
      const name = str(req.body?.name, 'Họ và tên', 2, 90);
      const id = randomUUID();
      const now = Date.now();
      const passwordHash = await hashPasswordAsync(password);

      await db.withTransaction(async tx => {
        const exists = await tx.get('SELECT 1 AS ok FROM accounts WHERE email = $1', [email]);
        if (exists) fail(409, 'Email đã được sử dụng.');
        await tx.run(
          'INSERT INTO accounts (id, name, email, password_hash, last_seen_at) VALUES ($1, $2, $3, $4, $5)',
          [id, name, email, passwordHash, now]
        );
        await tx.run('INSERT INTO users (account_id) VALUES ($1)', [id]);
        await tx.run(
          'INSERT INTO tutor_wallets (tutor_id, available_balance, escrow_balance, pending_withdrawal_balance, refund_balance, updated_at) VALUES ($1, 0, 0, 0, 0, $2) ON CONFLICT (tutor_id) DO NOTHING',
          [id, now]
        );
      });

      const account = await db.get(`${accountSelect} WHERE a.id = $1`, [id]);
      const token = signAuthToken(account, env);
      const user = await accountStatus(db, account);
      emitToRole?.('admin', 'account', { accountId: id });
      res.status(201).json({ ...user, token });
    } catch (err) {
      next(err);
    }
  }

  async function handleLogin(req, res, next) {
    try {
      checkRateLimit(req);
      const email = str(req.body?.email, 'Email', 3, 160).toLowerCase();
      const password = req.body?.password;
      if (typeof password !== 'string' || password.length < 1 || password.length > 128) {
        fail(400, 'Mật khẩu cần có từ 1 đến 128 ký tự.');
      }
      const account = await db.get(`${accountSelect} WHERE a.email = $1`, [email]);
      if (!account || !(await verifyPasswordAsync(password, account.password_hash))) {
        fail(401, 'Email hoặc mật khẩu không đúng.');
      }
      await db.run('UPDATE accounts SET last_seen_at = $1 WHERE id = $2', [Date.now(), account.id]);
      const token = signAuthToken(account, env);
      const user = await accountStatus(db, account);
      res.json({ ...user, token });
    } catch (err) {
      next(err);
    }
  }

  async function handleDemoLogin(req, res, next) {
    try {
      if (!env.demo) fail(403, 'Chức năng đăng nhập nhanh tài khoản mẫu đang tắt.');
      const roleMap = {
        user: 'hvien@eduv.test',
        learner: 'hvien@eduv.test',
        hvien: 'hvien@eduv.test',
        tutor: 'linh@eduv.test',
        linh: 'linh@eduv.test',
        admin: 'admin@eduv.test',
      };
      const rawKey = String(req.body?.role || req.body?.account || req.body?.email || '').trim().toLowerCase();
      const email = roleMap[rawKey] || (rawKey.endsWith('@eduv.test') ? rawKey : null);
      if (!email) fail(400, 'Tài khoản mẫu không hợp lệ.');

      const account = await db.get(`${accountSelect} WHERE a.email = $1`, [email]);
      if (!account || !(await verifyPasswordAsync(DEMO_PASSWORD, account.password_hash))) {
        fail(404, 'Không tìm thấy tài khoản mẫu.');
      }
      await db.run('UPDATE accounts SET last_seen_at = $1 WHERE id = $2', [Date.now(), account.id]);
      const token = signAuthToken(account, env);
      const user = await accountStatus(db, account);
      res.json({ ...user, token });
    } catch (err) {
      next(err);
    }
  }

  async function handleMe(req, res, next) {
    try {
      if (!req.account) return res.json(null);
      res.json(await accountStatus(db, req.account));
    } catch (err) {
      next(err);
    }
  }

  async function handleLogout(req, res, next) {
    try {
      if (req.account) {
        await db.run('UPDATE accounts SET last_seen_at = $1 WHERE id = $2', [Date.now(), req.account.id]);
      }
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }

  router.post('/auth/register', handleRegister);
  router.post('/auth/login', handleLogin);
  router.post('/auth/demo', handleDemoLogin);
  router.get('/auth/me', handleMe);
  router.post('/auth/logout', handleLogout);

  router.post('/register', handleRegister);
  router.post('/login', handleLogin);
  router.get('/me', handleMe);
  router.post('/logout', handleLogout);

  router.get('/auth/verify', auth.requireAuth, (req, res) => {
    res.json({ ok: true, id: req.account.id, role: req.account.role });
  });

  return router;
}
