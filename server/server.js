import { createServer } from 'node:http';
import { resolve } from 'node:path';
import express from 'express';
import cors from 'cors';
import { Server as SocketIOServer } from 'socket.io';
import { getEnvConfig, projectRoot } from './config/env.js';
import { createDb } from './config/db.js';
import { initDatabase } from './config/initDb.js';
import { createSupabaseClient } from './config/supabase.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createAuthRouter } from './routes/auth.js';
import { createTutorsRouter } from './routes/tutors.js';
import { createAdminRouter } from './routes/admin.js';
import { HttpError } from './utils/helpers.js';

export async function createAppServer(options = {}) {
  const env = { ...getEnvConfig(), ...options.env };
  const db = options.db ?? createDb(env);
  await initDatabase(db, {
    demo: env.demo,
    adminEmail: options.adminEmail,
    adminPassword: options.adminPassword,
  });

  const supabase = options.supabase ?? createSupabaseClient(env);
  if (!supabase) {
    throw new Error('Thiếu SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY – Supabase Storage là kho lưu trữ duy nhất.');
  }

  const app = express();
  const httpServer = createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: { origin: true, credentials: true },
  });

  const presence = {
    onlineUsers: new Map(),
    isOnline: userId => (presence.onlineUsers.get(userId)?.size ?? 0) > 0,
  };

  const emitToUsers = (userIds, event, payload = {}) => {
    for (const id of new Set(userIds || [])) {
      io.to(`user:${id}`).emit(event, payload);
    }
  };
  const emitToRole = (role, event, payload = {}) => {
    io.to(`role:${role}`).emit(event, payload);
  };
  const emitToConversation = (conversationId, event, payload = {}) => {
    io.to(`conv:${conversationId}`).emit(event, payload);
  };
  const emitAll = (event, payload = {}) => {
    io.emit(event, payload);
  };

  const auth = createAuthMiddleware(db, env);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false }));
  app.use(auth.attachAccount);

  const ctx = {
    db,
    env,
    supabase,
    auth,
    io,
    presence,
    emitToUsers,
    emitToRole,
    emitToConversation,
    emitAll,
    closeTasks: [],
  };

  app.use('/api', createAuthRouter(ctx));
  app.use('/api', createTutorsRouter(ctx));
  app.use('/api', createAdminRouter(ctx));

  app.get('/api/health', async (_req, res) => {
    try {
      await db.get('SELECT 1 AS ok');
      res.json({ ok: true, db: 'supabase-postgres', schema: db.schema, storage: 'supabase', features: { attendance: Boolean(ctx.attendanceEnabled) } });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  if (options.attachExtraRoutes) {
    await options.attachExtraRoutes(app, ctx);
  }

  app.use('/api', (_req, _res, next) => {
    next(new HttpError(404, 'Không tìm thấy yêu cầu.', { code: 'API_ROUTE_NOT_FOUND' }));
  });

  const publicDir = resolve(projectRoot, 'public');
  app.use(express.static(publicDir, {
    setHeaders: (res, filePath) => {
      const cache = filePath.includes(`${resolve(publicDir, 'vendor')}`)
        ? 'public, max-age=86400'
        : 'no-cache';
      res.setHeader('Cache-Control', cache);
    },
  }));

  app.use((err, req, res, _next) => {
    if (res.headersSent) return;
    if (err instanceof SyntaxError && err.status === 400) {
      return res.status(400).json({ error: 'Dữ liệu gửi lên không hợp lệ.' });
    }
    if (err?.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'Tổng dung lượng các tệp gửi lên phải nhỏ hơn 10MB.' });
    }
    if (err?.code === 'LIMIT_FILE_COUNT' || err?.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ error: 'Chỉ được gửi tối đa 10 ảnh/tệp trong một lần gửi.' });
    }
    const status = err instanceof HttpError ? err.status : (err.statusCode || err.status || 500);
    if (status >= 500 && !(err instanceof HttpError)) {
      console.error('[EduV Server Error]', req.method, req.originalUrl, err);
    }
    const message = err instanceof HttpError || status < 500
      ? err.message
      : 'Có lỗi xảy ra. Vui lòng thử lại.';
    res.status(status).json({
      error: message,
      ...(err?.details ? { details: err.details } : {}),
    });
  });

  return {
    app,
    httpServer,
    io,
    db,
    env,
    ctx,
    async close() {
      for (const cleanup of ctx.closeTasks) await cleanup();
      await new Promise(resolveClose => io.close(resolveClose));
      if (httpServer.listening) {
        await new Promise(resolveClose => httpServer.close(resolveClose));
      }
      await db.close();
    },
  };
}
