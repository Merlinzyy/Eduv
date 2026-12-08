export function initChatSocket({ db, auth, io, presence }) {
  io.use(async (socket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        (typeof socket.handshake.headers?.authorization === 'string' &&
          socket.handshake.headers.authorization.startsWith('Bearer ')
          ? socket.handshake.headers.authorization.slice(7).trim()
          : null);

      const account = token ? await auth.resolveAccountFromToken(token) : null;
      if (!account) {
        return next(new Error('UNAUTHORIZED'));
      }
      socket.data.account = account;
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  io.on('connection', async socket => {
    const account = socket.data.account;
    const now = Date.now();

    socket.join(`user:${account.id}`);
    socket.join(`role:${account.role}`);

    let sockets = presence.onlineUsers.get(account.id);
    const wasOffline = !sockets || sockets.size === 0;
    if (!sockets) {
      sockets = new Set();
      presence.onlineUsers.set(account.id, sockets);
    }
    sockets.add(socket.id);

    try {
      await db.run('UPDATE accounts SET last_seen_at = $1 WHERE id = $2', [now, account.id]);
      const convRows = await db.all(
        'SELECT id, learner_id, tutor_id FROM conversations WHERE archived_at IS NULL AND (learner_id = $1 OR tutor_id = $1)',
        [account.id]
      );
      const peerIds = new Set();
      for (const row of convRows) {
        socket.join(`conv:${row.id}`);
        peerIds.add(row.learner_id === account.id ? row.tutor_id : row.learner_id);
      }
      if (wasOffline) {
        for (const peerId of peerIds) {
          io.to(`user:${peerId}`).emit('presence:update', {
            userId: account.id,
            online: true,
            lastSeenAt: now,
          });
        }
      }
    } catch (err) {
      console.error('[chatSocket] init error', err);
    }

    socket.on('conversation:join', async payload => {
      try {
        const convId = payload?.conversationId;
        if (!convId) return;
        const row = await db.get(
          'SELECT id FROM conversations WHERE id = $1 AND archived_at IS NULL AND (learner_id = $2 OR tutor_id = $2)',
          [convId, account.id]
        );
        if (row) socket.join(`conv:${row.id}`);
      } catch {
        // ignore
      }
    });

    socket.on('typing', async payload => {
      try {
        const convId = payload?.conversationId;
        if (!convId) return;
        const row = await db.get(
          'SELECT id FROM conversations WHERE id = $1 AND archived_at IS NULL AND (learner_id = $2 OR tutor_id = $2)',
          [convId, account.id]
        );
        if (!row) return;
        socket.to(`conv:${convId}`).emit('typing', {
          conversationId: convId,
          userId: account.id,
          isTyping: Boolean(payload?.isTyping),
        });
      } catch {
        // ignore
      }
    });

    socket.on('message:read', async payload => {
      try {
        const convId = payload?.conversationId;
        if (!convId) return;
        const row = await db.get(
          'SELECT id, learner_id, tutor_id FROM conversations WHERE id = $1 AND archived_at IS NULL AND (learner_id = $2 OR tutor_id = $2)',
          [convId, account.id]
        );
        if (!row) return;
        const readAt = Date.now();
        await db.run(
          'UPDATE messages SET is_read = 1, read_at = $1 WHERE conversation_id = $2 AND sender_id <> $3 AND is_read = 0',
          [readAt, convId, account.id]
        );
        io.to(`conv:${convId}`).emit('message:read', {
          conversationId: convId,
          readerId: account.id,
          readAt,
        });
        io.to(`user:${row.learner_id}`).to(`user:${row.tutor_id}`).emit('inbox', { conversationId: convId });
      } catch {
        // ignore
      }
    });

    socket.on('disconnect', async () => {
      const userSockets = presence.onlineUsers.get(account.id);
      if (userSockets) {
        userSockets.delete(socket.id);
        if (userSockets.size === 0) {
          presence.onlineUsers.delete(account.id);
          const offlineAt = Date.now();
          try {
            await db.run('UPDATE accounts SET last_seen_at = $1 WHERE id = $2', [offlineAt, account.id]);
            const convRows = await db.all(
              'SELECT learner_id, tutor_id FROM conversations WHERE archived_at IS NULL AND (learner_id = $1 OR tutor_id = $1)',
              [account.id]
            );
            const peerIds = new Set();
            for (const row of convRows) {
              peerIds.add(row.learner_id === account.id ? row.tutor_id : row.learner_id);
            }
            for (const peerId of peerIds) {
              io.to(`user:${peerId}`).emit('presence:update', {
                userId: account.id,
                online: false,
                lastSeenAt: offlineAt,
              });
            }
          } catch {
            // ignore
          }
        }
      }
    });
  });
}
