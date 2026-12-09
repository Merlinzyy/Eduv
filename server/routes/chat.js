import { randomUUID } from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { fail, listingSelect, str } from '../utils/helpers.js';
import { getAttendance } from '../services/attendanceService.js';
import { MAX_FILE_BYTES } from '../services/storageService.js';

const URL_REGEX = /https?:\/\/[^\s<>"{}|\\^`[\]]+/i;

export const conversationSelect = `
  SELECT c.*,
    learner.name AS learner_name,
    learner.last_seen_at AS learner_last_seen_at,
    tutor.name AS tutor_name,
    tutor.last_seen_at AS tutor_last_seen_at,
    l.portrait,
    l.title AS listing_title,
    l.subjects AS listing_subjects,
    l.rate AS listing_rate,
    CASE
      WHEN c.archived_at IS NOT NULL OR t.account_id IS NULL THEN 'hidden'
      WHEN EXISTS (
        SELECT 1 FROM requests r
        WHERE r.account_id = c.tutor_id AND r.kind = 'resign' AND r.status = 'pending'
      ) THEN 'readonly'
      ELSE 'open'
    END AS mode
  FROM conversations c
  JOIN accounts learner ON learner.id = c.learner_id
  JOIN accounts tutor ON tutor.id = c.tutor_id
  LEFT JOIN tutors t ON t.account_id = c.tutor_id
  LEFT JOIN listings l ON l.account_id = c.tutor_id
`;

export function createChatRouter({ db, env, auth, presence, storageService, emitToUsers, emitToConversation }) {
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_BYTES, files: 11 },
  });

  async function liveConversation(id, account) {
    const row = await db.get(
      `${conversationSelect} WHERE c.id = $1 AND (c.learner_id = $2 OR c.tutor_id = $2)`,
      [id, account.id]
    );
    if (!row || row.mode === 'hidden') fail(404, 'Gia sư không tồn tại');
    return row;
  }

  async function formatMessage(row, viewerUserId) {
    let signedUrl = null;
    if (row.attachment_url) {
      signedUrl = await storageService.getSignedUrl(row.attachment_url, row.conversation_id, viewerUserId);
    }
    return {
      id: row.id,
      conversationId: row.conversation_id,
      senderId: row.sender_id,
      body: row.body,
      messageType: row.message_type || 'text',
      attachmentUrl: signedUrl,
      attachmentPath: row.attachment_url ?? null,
      attachmentName: row.attachment_name ?? null,
      attachmentMime: row.attachment_mime ?? null,
      attachmentSize: row.attachment_size == null ? null : Number(row.attachment_size),
      isRead: Number(row.is_read) === 1,
      readAt: row.read_at == null ? null : Number(row.read_at),
      sentAt: Number(row.sent_at),
    };
  }

  function formatClassSummary(row) {
    return {
      id: row.id,
      conversationId: row.conversation_id,
      learnerId: row.learner_id,
      tutorId: row.tutor_id,
      listingId: row.listing_id,
      title: row.title,
      subject: row.subject,
      scheduleNote: row.schedule_note,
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

  async function buildConversationSummary(row, account) {
    const isLearner = row.learner_id === account.id;
    const peerId = isLearner ? row.tutor_id : row.learner_id;
    const peerRealName = isLearner ? row.tutor_name : row.learner_name;
    const peerLastSeenAt = isLearner ? row.tutor_last_seen_at : row.learner_last_seen_at;

    const nickRow = await db.get(
      'SELECT nickname FROM conversation_nicknames WHERE conversation_id = $1 AND owner_user_id = $2',
      [row.id, account.id]
    );
    const unreadRow = await db.get(
      'SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = $1 AND sender_id <> $2 AND is_read = 0',
      [row.id, account.id]
    );
    const lastMsg = await db.get(
      'SELECT sender_id, body, message_type, attachment_name, sent_at FROM messages WHERE conversation_id = $1 ORDER BY sent_at DESC LIMIT 1',
      [row.id]
    );

    return {
      id: row.id,
      mode: row.mode,
      learner: isLearner,
      peerId,
      peerRealName,
      peerNickname: nickRow?.nickname || null,
      peerName: nickRow?.nickname || peerRealName,
      peerOnline: presence.isOnline(peerId),
      peerLastSeenAt: peerLastSeenAt == null ? null : Number(peerLastSeenAt),
      portrait: isLearner ? row.portrait : null,
      listingTitle: row.listing_title ?? '',
      listingRate: row.listing_rate == null ? null : Number(row.listing_rate),
      listingSubjects: row.listing_subjects ? JSON.parse(row.listing_subjects) : [],
      unreadCount: Number(unreadRow?.cnt ?? 0),
      lastMessage: lastMsg ? {
        senderId: lastMsg.sender_id,
        body: lastMsg.body,
        messageType: lastMsg.message_type,
        attachmentName: lastMsg.attachment_name,
        sentAt: Number(lastMsg.sent_at),
      } : null,
      updatedAt: Number(row.updated_at),
    };
  }

  // GET /api/storage/signed — Serve private Virtual Supabase Storage object only when Signed URL signature is valid & unexpired
  router.get('/storage/signed', (req, res, next) => {
    try {
      const obj = storageService.resolveVirtualSignedObject(req.query);
      res.setHeader('Content-Type', obj.contentType);
      res.setHeader('Content-Length', obj.buffer.length);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(obj.buffer);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/conversations — Inbox list for both Learner & Tutor
  router.get('/conversations', auth.requireAuth, async (req, res, next) => {
    try {
      const account = req.account;
      const rows = await db.all(
        `${conversationSelect} WHERE c.learner_id = $1 OR c.tutor_id = $1 ORDER BY c.updated_at DESC`,
        [account.id]
      );
      const activeRows = rows.filter(row => row.mode !== 'hidden' && !row.learner_id.startsWith('sample-'));
      const conversations = await Promise.all(activeRows.map(row => buildConversationSummary(row, account)));
      const unavailable = rows
        .filter(row => row.learner_id === account.id && row.mode === 'hidden')
        .map(row => ({ id: row.id, message: 'Gia sư không tồn tại' }));
      const totalUnread = conversations.reduce((sum, c) => sum + c.unreadCount, 0);

      res.json({ conversations, unavailable, totalUnread });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/conversations — Learner starts or opens conversation with visible tutor
  router.post('/conversations', auth.requireRole('user'), async (req, res, next) => {
    try {
      const account = req.account;
      const { tutorId } = req.body ?? {};
      if (typeof tutorId !== 'string' || tutorId === account.id) fail(400, 'Gia sư không hợp lệ.');

      const convId = await db.withTransaction(async tx => {
        const listing = await tx.get(`${listingSelect} WHERE l.account_id = $1 AND l.visible = 1`, [tutorId]);
        if (!listing) fail(404, 'Gia sư không tồn tại');

        const existing = await tx.get(
          'SELECT id FROM conversations WHERE learner_id = $1 AND tutor_id = $2 AND archived_at IS NULL',
          [account.id, tutorId]
        );
        if (existing) return existing.id;

        const pendingResign = await tx.get(
          "SELECT 1 AS ok FROM requests WHERE account_id = $1 AND kind = 'resign' AND status = 'pending'",
          [tutorId]
        );
        if (pendingResign) fail(409, 'Gia sư đã ngừng hoạt động và hiện không nhận tin nhắn mới.');

        const id = randomUUID();
        await tx.run(
          'INSERT INTO conversations (id, learner_id, tutor_id, updated_at) VALUES ($1, $2, $3, $4)',
          [id, account.id, tutorId, Date.now()]
        );
        return id;
      });

      emitToUsers?.([account.id, tutorId], 'inbox', { conversationId: convId });
      res.status(201).json({ id: convId });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/conversations/:id — Conversation detail + messages (with freshly signed attachment URLs) + classes
  router.get('/conversations/:id', auth.requireAuth, async (req, res, next) => {
    try {
      const account = req.account;
      const row = await liveConversation(req.params.id, account);
      const summary = await buildConversationSummary(row, account);

      const messageRows = await db.all(
        'SELECT * FROM messages WHERE conversation_id = $1 ORDER BY sent_at ASC, id ASC',
        [row.id]
      );
      const messages = await Promise.all(messageRows.map(m => formatMessage(m, account.id)));

      const classRows = await db.all(
        `SELECT tc.*, p.id AS payment_id, p.status AS payment_status, p.order_code, r.id AS review_id
         FROM teaching_confirmations tc
         LEFT JOIN payments p ON p.confirmation_id = tc.id
         LEFT JOIN reviews r ON r.confirmation_id = tc.id
         WHERE tc.conversation_id = $1
         ORDER BY tc.created_at DESC`,
        [row.id]
      );

      res.json({
        ...summary,
        messages,
        classes: await Promise.all(classRows.map(async c => ({ ...formatClassSummary(c), ...(await getAttendance(db, c)) }))),
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/conversations/:id/attachments/:messageId/signed-url — Issue fresh Signed URL strictly for participants
  router.get('/conversations/:id/attachments/:messageId/signed-url', auth.requireAuth, async (req, res, next) => {
    try {
      const account = req.account;
      const conv = await liveConversation(req.params.id, account);
      const msg = await db.get(
        'SELECT id, attachment_url FROM messages WHERE id = $1 AND conversation_id = $2',
        [req.params.messageId, conv.id]
      );
      if (!msg || !msg.attachment_url) fail(404, 'Không tìm thấy tệp đính kèm trong cuộc trò chuyện.');
      const signedUrl = await storageService.getSignedUrl(msg.attachment_url, conv.id, account.id);
      res.json({ signedUrl, expiresIn: env.signedUrlTtlSeconds });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/conversations/:id/messages — Send text or link message
  router.post('/conversations/:id/messages', auth.requireAuth, async (req, res, next) => {
    try {
      const account = req.account;
      const body = str(req.body?.body, 'Tin nhắn', 1, 2000);
      const messageType = URL_REGEX.test(body) ? 'link' : 'text';
      const now = Date.now();
      const msgId = randomUUID();

      const { conv, message } = await db.withTransaction(async tx => {
        const conv = await tx.get(
          `${conversationSelect} WHERE c.id = $1 AND (c.learner_id = $2 OR c.tutor_id = $2)`,
          [req.params.id, account.id]
        );
        if (!conv || conv.mode === 'hidden') fail(404, 'Gia sư không tồn tại');
        if (conv.mode === 'readonly') fail(409, 'Gia sư đang tạm ngừng hoạt động. Cuộc trò chuyện chỉ đọc.');

        await tx.run(
          `INSERT INTO messages (id, conversation_id, sender_id, body, message_type, is_read, sent_at)
           VALUES ($1, $2, $3, $4, $5, 0, $6)`,
          [msgId, conv.id, account.id, body, messageType, now]
        );
        await tx.run('UPDATE conversations SET updated_at = $1 WHERE id = $2', [now, conv.id]);
        const inserted = await tx.get('SELECT * FROM messages WHERE id = $1', [msgId]);
        return { conv, message: await formatMessage(inserted, account.id) };
      });

      emitToConversation?.(conv.id, 'message:new', message);
      emitToUsers?.([conv.learner_id, conv.tutor_id], 'inbox', { conversationId: conv.id });
      res.status(201).json(message);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/conversations/:id/upload — Multi-file upload (max 10 files, total < 10MB, STRICTLY NO VIDEO)
  const uploadMiddleware = upload.fields([
    { name: 'files', maxCount: 11 },
    { name: 'file', maxCount: 11 },
  ]);

  router.post('/conversations/:id/upload', auth.requireAuth, uploadMiddleware, async (req, res, next) => {
    try {
      const account = req.account;
      const conv = await liveConversation(req.params.id, account);
      if (conv.mode === 'readonly') fail(409, 'Gia sư đang tạm ngừng hoạt động. Cuộc trò chuyện chỉ đọc.');

      const collected = [
        ...(req.files?.files || []),
        ...(req.files?.file || []),
      ];
      const uploadedItems = await storageService.saveChatAttachments(conv.id, collected);
      const caption = typeof req.body?.caption === 'string' ? req.body.caption.trim().slice(0, 500) : '';
      const baseNow = Date.now();

      const messages = await db.withTransaction(async tx => {
        const created = [];
        for (const [idx, item] of uploadedItems.entries()) {
          const msgId = randomUUID();
          const sentAt = baseNow + idx;
          await tx.run(
            `INSERT INTO messages (
              id, conversation_id, sender_id, body, message_type,
              attachment_url, attachment_name, attachment_mime, attachment_size,
              is_read, sent_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10)`,
            [
              msgId,
              conv.id,
              account.id,
              (idx === 0 && caption) ? caption : item.name,
              item.messageType,
              item.objectPath,
              item.name,
              item.mime,
              item.size,
              sentAt,
            ]
          );
          const inserted = await tx.get('SELECT * FROM messages WHERE id = $1', [msgId]);
          created.push(await formatMessage(inserted, account.id));
        }
        await tx.run('UPDATE conversations SET updated_at = $1 WHERE id = $2', [baseNow + uploadedItems.length, conv.id]);
        return created;
      });

      for (const msg of messages) {
        emitToConversation?.(conv.id, 'message:new', msg);
      }
      emitToUsers?.([conv.learner_id, conv.tutor_id], 'inbox', { conversationId: conv.id });

      // Include single-message top-level fields when count === 1 for backward compatibility
      const responsePayload = messages.length === 1
        ? { ...messages[0], count: 1, messages }
        : { count: messages.length, messages };
      res.status(201).json(responsePayload);
    } catch (err) {
      next(err);
    }
  });

  // PUT /api/conversations/:id/read — Mark all peer messages in conversation as read
  router.put('/conversations/:id/read', auth.requireAuth, async (req, res, next) => {
    try {
      const account = req.account;
      const conv = await liveConversation(req.params.id, account);
      const readAt = Date.now();
      const result = await db.run(
        'UPDATE messages SET is_read = 1, read_at = $1 WHERE conversation_id = $2 AND sender_id <> $3 AND is_read = 0',
        [readAt, conv.id, account.id]
      );
      if (result.rowCount > 0) {
        emitToConversation?.(conv.id, 'message:read', {
          conversationId: conv.id,
          readerId: account.id,
          readAt,
        });
        emitToUsers?.([conv.learner_id, conv.tutor_id], 'inbox', { conversationId: conv.id });
      }
      res.json({ ok: true, updated: result.rowCount });
    } catch (err) {
      next(err);
    }
  });

  // PUT /api/conversations/:id/nickname — Per-user private nickname for peer
  router.put('/conversations/:id/nickname', auth.requireAuth, async (req, res, next) => {
    try {
      const account = req.account;
      const conv = await liveConversation(req.params.id, account);
      const raw = typeof req.body?.nickname === 'string' ? req.body.nickname.trim() : '';
      if (raw.length > 60) fail(400, 'Biệt danh tối đa 60 ký tự.');

      if (!raw) {
        await db.run(
          'DELETE FROM conversation_nicknames WHERE conversation_id = $1 AND owner_user_id = $2',
          [conv.id, account.id]
        );
      } else {
        await db.run(
          `INSERT INTO conversation_nicknames (id, conversation_id, owner_user_id, nickname, updated_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (conversation_id, owner_user_id)
           DO UPDATE SET nickname = EXCLUDED.nickname, updated_at = EXCLUDED.updated_at`,
          [randomUUID(), conv.id, account.id, raw, Date.now()]
        );
      }

      emitToUsers?.([account.id], 'inbox', { conversationId: conv.id });
      res.json({ ok: true, nickname: raw || null });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
