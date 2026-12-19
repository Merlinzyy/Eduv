import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatController } from '../public/chat.js';

function setup(t, handleRequest) {
  const previousDocument = globalThis.document;
  const previousFetch = globalThis.fetch;
  const listeners = new Map();
  const dock = {
    innerHTML: '',
    querySelector: () => null,
    addEventListener: (name, listener) => listeners.set(name, listener),
  };
  const badge = {};
  const account = { id: 'admin', role: 'admin' };
  const toasts = [];
  const conversations = ['first', 'second'].map(id => ({
    id, mode: 'open', learner: true, learnerRole: 'admin',
    peerName: `Gia sư ${id}`, peerRealName: `Gia sư ${id}`,
    peerOnline: false, unreadCount: 0,
  }));
  globalThis.document = {
    activeElement: null,
    getElementById: id => id === 'chat-dock' ? dock : badge,
  };
  const defaultResponse = (path, options) => {
    if (path === '/api/conversations') {
      return Response.json(options.method === 'POST'
        ? { id: 'first' }
        : { conversations, unavailable: [], totalUnread: 0 });
    }
    const conversation = conversations.find(c => path === `/api/conversations/${c.id}`);
    if (conversation) return Response.json({ ...conversation, messages: [], classes: [] });
    throw new Error(`Unexpected request: ${path}`);
  };
  globalThis.fetch = async (path, options) => {
    const response = await handleRequest?.(path, options);
    return response ?? defaultResponse(path, options);
  };
  t.after(() => {
    globalThis.document = previousDocument;
    globalThis.fetch = previousFetch;
  });
  const controller = createChatController({
    getAccount: () => account,
    toast: message => toasts.push(message),
  });
  const click = (action, id) => listeners.get('click')({
    target: { closest: () => ({ dataset: { chatAction: action, id } }) },
  });
  return { controller, dock, click, conversations, toasts };
}

test('Admin opens the tutor conversation and gets the message composer', async t => {
  const { controller, dock } = setup(t, (path, options) => {
    if (path === '/api/conversations' && options.method === 'POST') {
      assert.deepEqual(JSON.parse(options.body), { tutorId: 'tutor' });
    }
  });
  await controller.startWithTutor('tutor');
  assert.match(dock.innerHTML, /Gia sư first/);
  assert.match(dock.innerHTML, /data-chat-form="message"/);
  assert.doesNotMatch(dock.innerHTML, /Đang tải cuộc trò chuyện/);
});

test('Inbox failures replace the loading state and can be retried', async t => {
  let failing = true;
  const { controller, dock, click } = setup(t, path => {
    if (path === '/api/conversations' && failing) {
      return Response.json({ error: 'Dịch vụ hộp thư tạm thời lỗi.' }, { status: 500 });
    }
  });
  await controller.open('first');
  assert.match(dock.innerHTML, /Không thể tải hộp thư/);
  assert.match(dock.innerHTML, /Dịch vụ hộp thư tạm thời lỗi/);
  assert.match(dock.innerHTML, /data-chat-action="retry-inbox"/);
  assert.doesNotMatch(dock.innerHTML, /Đang tải cuộc trò chuyện|Chưa có hội thoại/);
  failing = false;
  await click('retry-inbox');
  assert.match(dock.innerHTML, /data-chat-form="message"/);
  assert.doesNotMatch(dock.innerHTML, /Không thể tải hộp thư/);
});

test('Conversation failures show an inline error and a working retry button', async t => {
  let failing = true;
  const { controller, dock, click } = setup(t, path => {
    if (path === '/api/conversations/first' && failing) {
      return Response.json({ error: 'Không đọc được tin nhắn.' }, { status: 500 });
    }
  });
  await controller.open('first');
  assert.match(dock.innerHTML, /Không thể tải cuộc trò chuyện/);
  assert.match(dock.innerHTML, /Không đọc được tin nhắn/);
  assert.match(dock.innerHTML, /data-chat-action="retry-conversation"/);
  assert.doesNotMatch(dock.innerHTML, /Đang tải cuộc trò chuyện/);
  failing = false;
  await click('retry-conversation');
  assert.match(dock.innerHTML, /data-chat-form="message"/);
  assert.doesNotMatch(dock.innerHTML, /Không thể tải cuộc trò chuyện/);
});

test('A network failure shows a recoverable error instead of an endless spinner', async t => {
  const { controller, dock } = setup(t, () => { throw new TypeError('Failed to fetch'); });
  await controller.open('first');
  assert.match(dock.innerHTML, /Không thể tải hộp thư/);
  assert.match(dock.innerHTML, /data-chat-action="retry-inbox"/);
  assert.doesNotMatch(dock.innerHTML, /Đang tải cuộc trò chuyện/);
});

test('Read receipt failures keep the loaded conversation usable', async t => {
  const { controller, dock, conversations, toasts } = setup(t, path => {
    if (path === '/api/conversations/first/read') {
      return Response.json({ error: 'Không cập nhật được trạng thái đã đọc.' }, { status: 500 });
    }
  });
  conversations[0].unreadCount = 1;
  await controller.open('first');
  assert.match(dock.innerHTML, /data-chat-form="message"/);
  assert.doesNotMatch(dock.innerHTML, /Đang tải cuộc trò chuyện|Không thể tải cuộc trò chuyện/);
  assert.deepEqual(toasts, ['Không cập nhật được trạng thái đã đọc.']);
});

test('Late conversation errors cannot overwrite the newly selected conversation', async t => {
  let finishFirst;
  let startedFirst;
  const firstStarted = new Promise(resolve => { startedFirst = resolve; });
  const firstResponse = new Promise(resolve => { finishFirst = resolve; });
  const { controller, dock, click } = setup(t, path => {
    if (path === '/api/conversations/first') {
      startedFirst();
      return firstResponse;
    }
  });
  const opening = controller.open('first');
  await firstStarted;
  await click('open-conv', 'second');
  finishFirst(Response.json({ error: 'Lỗi hội thoại cũ.' }, { status: 500 }));
  await opening;
  assert.match(dock.innerHTML, /<h3>Gia sư second<\/h3>/);
  assert.match(dock.innerHTML, /data-chat-form="message"/);
  assert.doesNotMatch(dock.innerHTML, /Lỗi hội thoại cũ|Không thể tải cuộc trò chuyện/);
});

test('A late inbox response cannot reopen the widget after disconnect', async t => {
  let finishInbox;
  const pendingInbox = new Promise(resolve => { finishInbox = resolve; });
  const { controller, dock } = setup(t, () => pendingInbox);
  const opening = controller.open('first');
  controller.disconnectSocket();
  finishInbox(Response.json({ conversations: [], unavailable: [], totalUnread: 0 }));
  await opening;
  assert.equal(dock.innerHTML, '');
});
