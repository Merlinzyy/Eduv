import jwt from 'jsonwebtoken';
import { accountSelect, fail } from '../utils/helpers.js';

export function signAuthToken(account, env) {
  return jwt.sign(
    {
      sub: account.id,
      role: account.role,
      email: account.email,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn || '7d' }
  );
}

export function verifyAuthToken(token, env) {
  if (!token || typeof token !== 'string') return null;
  try {
    return jwt.verify(token, env.jwtSecret);
  } catch {
    return null;
  }
}

export function extractBearerToken(req) {
  const authHeader = req.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers?.cookie;
  if (typeof cookieHeader === 'string') {
    const match = cookieHeader.match(/(?:^|;\s*)eduv_jwt=([^;]+)/);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return null;
}

export function createAuthMiddleware(db, env) {
  async function resolveAccountFromToken(token) {
    const decoded = verifyAuthToken(token, env);
    if (!decoded?.sub) return null;
    const account = await db.get(`${accountSelect} WHERE a.id = $1`, [decoded.sub]);
    return account ?? null;
  }

  async function attachAccount(req, _res, next) {
    try {
      const token = extractBearerToken(req);
      req.account = token ? await resolveAccountFromToken(token) : null;
      next();
    } catch (err) {
      next(err);
    }
  }

  function requireAuth(req, _res, next) {
    try {
      if (!req.account) fail(401, 'Vui lòng đăng nhập để tiếp tục.');
      next();
    } catch (err) {
      next(err);
    }
  }

  function requireRole(...roles) {
    return (req, _res, next) => {
      try {
        if (!req.account) fail(401, 'Vui lòng đăng nhập để tiếp tục.');
        if (roles.length && !roles.includes(req.account.role)) {
          fail(403, 'Tài khoản của bạn không có quyền thực hiện thao tác này.');
        }
        next();
      } catch (err) {
        next(err);
      }
    };
  }

  return {
    resolveAccountFromToken,
    attachAccount,
    requireAuth,
    requireRole,
  };
}
