import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { io as ioClient } from 'socket.io-client';
import { createAppServer } from '../server/server.js';
import { createStorageService } from '../server/services/storageService.js';
import { createChatRouter } from '../server/routes/chat.js';
import { initChatSocket } from '../server/socket/chatSocket.js';
import { makeTestEnv, cleanupTestEnv } from './helpers/supabaseTestEnv.js';

async function startChatTestServer() {
  const testEnv = makeTestEnv('p3');
  const srv = await createAppServer({
    env: testEnv,
    attachExtraRoutes: async (app, ctx) => {
      ctx.storageService = createStorageService(ctx);
      initChatSocket(ctx);
      app.use('/api', createChatRouter(ctx));
    },
  });
  await new Promise(resolveListen => srv.httpServer.listen(0, '127.0.0.1', resolveListen));
  const { port } = srv.httpServer.address();
  return { srv, testEnv, baseUrl: `http://127.0.0.1:${port}` };
}

async function reqJson(baseUrl, path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

function connectSocket(baseUrl, token) {
  return new Promise((resolveSocket, rejectSocket) => {
    const socket = ioClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });
    socket.once('connect', () => resolveSocket(socket));
    socket.once('connect_error', err => rejectSocket(err));
  });
}

test('Phase 3: Real-time 2-way Socket.IO Chat, Presence, Nicknames, Read Receipts, Private Signed URLs, Strict Video Block, Readonly/Hidden', async t => {
  const { srv, testEnv, baseUrl } = await startChatTestServer();
  const sockets = [];
  t.after(async () => {
    for (const s of sockets) s.close();
    await srv.close();
    await cleanupTestEnv(testEnv, srv.ctx.supabase);
  });

  const learnerLogin = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'user' } });
  const tutorLogin = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'tutor' } });
  const adminLogin = await reqJson(baseUrl, '/api/auth/demo', { method: 'POST', body: { role: 'admin' } });

  const learnerToken = learnerLogin.data.token;
  const tutorToken = tutorLogin.data.token;
  const adminToken = adminLogin.data.token;

  await assert.rejects(
    () => connectSocket(baseUrl, 'invalid-jwt-token'),
    err => /UNAUTHORIZED/.test(err.message)
  );

  const convCreate = await reqJson(baseUrl, '/api/conversations', {
    method: 'POST',
    token: learnerToken,
    body: { tutorId: 'linh' },
  });
  assert.equal(convCreate.status, 201);
  const convId = convCreate.data.id;

  const learnerSocket = await connectSocket(baseUrl, learnerToken);
  const tutorSocket = await connectSocket(baseUrl, tutorToken);
  sockets.push(learnerSocket, tutorSocket);

  learnerSocket.emit('conversation:join', { conversationId: convId });
  tutorSocket.emit('conversation:join', { conversationId: convId });

  const inboxLearnerOnline = await reqJson(baseUrl, '/api/conversations', { token: learnerToken });
  assert.equal(inboxLearnerOnline.data.conversations.find(c => c.id === convId).peerOnline, true);

  const receivedPromise = new Promise(resolveMsg => {
    tutorSocket.on('message:new', msg => {
      if (msg.messageType === 'link') resolveMsg(msg);
    });
  });

  const textRes = await reqJson(baseUrl, `/api/conversations/${convId}/messages`, {
    method: 'POST',
    token: learnerToken,
    body: { body: 'Chào cô Linh, em muốn học Toán ạ.' },
  });
  assert.equal(textRes.status, 201);

  const linkRes = await reqJson(baseUrl, `/api/conversations/${convId}/messages`, {
    method: 'POST',
    token: learnerToken,
    body: { body: 'Tài liệu tham khảo ở đây https://example.com/de-thi-toan' },
  });
  assert.equal(linkRes.status, 201);
  assert.equal(linkRes.data.messageType, 'link');

  const realtimeLink = await receivedPromise;
  assert.equal(realtimeLink.id, linkRes.data.id);

  const readRes = await reqJson(baseUrl, `/api/conversations/${convId}/read`, {
    method: 'PUT',
    token: tutorToken,
  });
  assert.equal(readRes.status, 200);
  assert.equal(readRes.data.updated, 2);

  await reqJson(baseUrl, `/api/conversations/${convId}/nickname`, {
    method: 'PUT',
    token: learnerToken,
    body: { nickname: 'Cô Linh Toán 12' },
  });

  const learnerDetail = await reqJson(baseUrl, `/api/conversations/${convId}`, { token: learnerToken });
  assert.equal(learnerDetail.status, 200);
  assert.equal(learnerDetail.data.learnerRole, 'user');
  assert.equal(learnerDetail.data.peerName, 'Cô Linh Toán 12');
  assert.equal(learnerDetail.data.peerRealName, 'Nguyễn Thảo Linh');

  async function uploadFile(bytes, filename, mime, token = learnerToken) {
    const fd = new FormData();
    fd.append('file', new Blob([bytes], { type: mime }), filename);
    const res = await fetch(`${baseUrl}/api/conversations/${convId}/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: fd,
    });
    return { status: res.status, data: await res.json() };
  }

  // PNG upload -> Signed URL from Supabase Private Storage
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const pngRes = await uploadFile(pngBytes, 'bai-tap.png', 'image/png');
  assert.equal(pngRes.status, 201);
  assert.equal(pngRes.data.messageType, 'image');
  assert.ok(pngRes.data.attachmentUrl.startsWith(`${testEnv.supabaseUrl.replace(/\/$/, '')}/storage/v1/object/sign/`));

  const fetchedUpload = await fetch(pngRes.data.attachmentUrl);
  assert.equal(fetchedUpload.status, 200);

  // PDF document upload
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF');
  const pdfRes = await uploadFile(pdfBytes, 'de-cuong.pdf', 'application/pdf', tutorToken);
  assert.equal(pdfRes.status, 201);
  assert.equal(pdfRes.data.messageType, 'file');

  // Video & disguised video strictly rejected
  const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  const mp4Res = await uploadFile(mp4Bytes, 'clip.mp4', 'video/mp4');
  assert.equal(mp4Res.status, 400);
  assert.match(mp4Res.data.error, /Không hỗ trợ gửi video/i);

  const spoofedRes = await uploadFile(mp4Bytes, 'spoofed.jpg', 'image/jpeg');
  assert.equal(spoofedRes.status, 400);
  assert.match(spoofedRes.data.error, /Không hỗ trợ gửi video/i);

  await t.test('Admin contacts tutors through a separate private conversation with realtime replies', async () => {
    const anonymousCreate = await reqJson(baseUrl, '/api/conversations', {
      method: 'POST', body: { tutorId: 'linh' },
    });
    assert.equal(anonymousCreate.status, 401);
    const tutorCreate = await reqJson(baseUrl, '/api/conversations', {
      method: 'POST', token: tutorToken, body: { tutorId: 'linh' },
    });
    assert.equal(tutorCreate.status, 403);

    const adminCreate = await reqJson(baseUrl, '/api/conversations', {
      method: 'POST', token: adminToken, body: { tutorId: 'linh' },
    });
    assert.equal(adminCreate.status, 201);
    const adminConvId = adminCreate.data.id;
    assert.notEqual(adminConvId, convId);
    const adminReopen = await reqJson(baseUrl, '/api/conversations', {
      method: 'POST', token: adminToken, body: { tutorId: 'linh' },
    });
    assert.equal(adminReopen.status, 201);
    assert.equal(adminReopen.data.id, adminConvId);

    const adminSocket = await connectSocket(baseUrl, adminToken);
    sockets.push(adminSocket);
    const [tutorInboxEvent, adminMessage] = await Promise.all([
      once(tutorSocket, 'inbox', { signal: AbortSignal.timeout(5000) }),
      reqJson(baseUrl, `/api/conversations/${adminConvId}/messages`, {
        method: 'POST', token: adminToken, body: { body: 'Chào cô Linh, admin cần trao đổi về hồ sơ.' },
      }),
    ]);
    assert.equal(adminMessage.status, 201);
    assert.equal(tutorInboxEvent[0].conversationId, adminConvId);
    const tutorInbox = await reqJson(baseUrl, '/api/conversations', { token: tutorToken });
    const adminThread = tutorInbox.data.conversations.find(c => c.id === adminConvId);
    assert.equal(adminThread.peerId, adminLogin.data.id);
    assert.equal(adminThread.learnerRole, 'admin');
    assert.equal(adminThread.unreadCount, 1);

    const [adminInboxEvent, tutorReply] = await Promise.all([
      once(adminSocket, 'inbox', { signal: AbortSignal.timeout(5000) }),
      reqJson(baseUrl, `/api/conversations/${adminConvId}/messages`, {
        method: 'POST', token: tutorToken, body: { body: 'Chào admin, tôi sẵn sàng trao đổi.' },
      }),
    ]);
    assert.equal(tutorReply.status, 201);
    assert.equal(adminInboxEvent[0].conversationId, adminConvId);
    const adminInbox = await reqJson(baseUrl, '/api/conversations', { token: adminToken });
    assert.equal(adminInbox.data.conversations.find(c => c.id === adminConvId).unreadCount, 1);

    const adminDetail = await reqJson(baseUrl, `/api/conversations/${adminConvId}`, { token: adminToken });
    assert.equal(adminDetail.status, 200);
    assert.equal(adminDetail.data.peerRealName, 'Nguyễn Thảo Linh');
    assert.equal(adminDetail.data.learnerRole, 'admin');
    assert.equal(adminDetail.data.messages.length, 2);
    const adminRead = await reqJson(baseUrl, `/api/conversations/${adminConvId}/read`, {
      method: 'PUT', token: adminToken,
    });
    assert.equal(adminRead.status, 200);
    assert.equal(adminRead.data.updated, 1);

    const adminUpload = new FormData();
    adminUpload.append('file', new Blob([pdfBytes], { type: 'application/pdf' }), 'ho-so.pdf');
    const uploadResponse = await fetch(`${baseUrl}/api/conversations/${adminConvId}/upload`, {
      method: 'POST', headers: { Authorization: `Bearer ${adminToken}` }, body: adminUpload,
    });
    assert.equal(uploadResponse.status, 201);
    const uploaded = await uploadResponse.json();
    const tutorSignedUrl = await reqJson(baseUrl, `/api/conversations/${adminConvId}/attachments/${uploaded.id}/signed-url`, { token: tutorToken });
    assert.equal(tutorSignedUrl.status, 200);

    const learnerAccess = await reqJson(baseUrl, `/api/conversations/${adminConvId}`, { token: learnerToken });
    assert.equal(learnerAccess.status, 404);
    const learnerSend = await reqJson(baseUrl, `/api/conversations/${adminConvId}/messages`, {
      method: 'POST', token: learnerToken, body: { body: 'Không được phép gửi' },
    });
    assert.equal(learnerSend.status, 404);
    const learnerSignedUrl = await reqJson(baseUrl, `/api/conversations/${adminConvId}/attachments/${uploaded.id}/signed-url`, { token: learnerToken });
    assert.equal(learnerSignedUrl.status, 404);
    const adminAccess = await reqJson(baseUrl, `/api/conversations/${convId}`, { token: adminToken });
    assert.equal(adminAccess.status, 404);
  });

  // Resign pending -> readonly (listing visible with resignPending = true); Resign approved -> hidden
  const resignReq = await reqJson(baseUrl, '/api/requests', {
    method: 'POST',
    token: tutorToken,
    body: { kind: 'resign', reason: 'Tạm nghỉ dạy' },
  });
  assert.equal(resignReq.status, 201);

  const listingsWhilePending = await reqJson(baseUrl, '/api/listings');
  const linhRow = listingsWhilePending.data.find(x => x.id === 'linh');
  assert.equal(linhRow.resignPending, true);

  const readonlySend = await reqJson(baseUrl, `/api/conversations/${convId}/messages`, {
    method: 'POST',
    token: learnerToken,
    body: { body: 'Tin nhắn khi chỉ đọc' },
  });
  assert.equal(readonlySend.status, 409);

  const approveResign = await reqJson(baseUrl, `/api/admin/requests/${resignReq.data.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: { decision: 'approved' },
  });
  assert.equal(approveResign.status, 200);

  const hiddenDetail = await reqJson(baseUrl, `/api/conversations/${convId}`, { token: learnerToken });
  assert.equal(hiddenDetail.status, 404);
  assert.equal(hiddenDetail.data.error, 'Gia sư không tồn tại');
});
