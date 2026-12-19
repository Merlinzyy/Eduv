import { getToken } from './auth.js';
import { attendancePolicyText, policyCheckbox } from './attendance.js';
import { api, avatar, classStatuses, emptyState, escape, formatBytes, formatDate, icon, linkifySafe, money } from './ui.js';

const VIDEO_EXT_RE = /\.(mp4|mov|avi|mkv|webm|flv|wmv|m4v|3gp|3g2|mpeg|mpg|ogv|ts|mts|m2ts|vob)$/i;
const IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);
const MAX_BATCH_FILES = 10;
const MAX_BATCH_BYTES = 10 * 1024 * 1024;

export function createChatController(context) {
  const dock = document.getElementById('chat-dock');
  let socket = null;
  let isOpen = false;
  let isMinimized = false;
  let activeChatId = '';
  let noticeChatId = '';
  let conversations = [];
  let unavailable = [];
  let totalUnread = 0;
  let currentDetail = null;
  let inboxError = '';
  let conversationError = '';
  let showClassForm = false;
  let showNicknameForm = false;
  let showReviewForm = false;
  let typingPeer = false;
  let typingTimer = null;
  let loadSeq = 0;
  let inboxSeq = 0;

  function updateBadge() {
    const badge = document.getElementById('inbox-badge');
    if (badge) {
      badge.textContent = totalUnread > 99 ? '99+' : String(totalUnread);
      badge.hidden = totalUnread <= 0;
    }
  }

  function connectSocket() {
    const token = getToken();
    if (!token || !window.io) return;
    if (socket) {
      socket.disconnect();
      socket = null;
    }
    socket = window.io({ auth: { token } });

    socket.on('inbox', () => {
      refreshInboxOnly().catch(() => {});
      if (isOpen && !isMinimized && activeChatId) {
        loadConversation(activeChatId, { markRead: true }).catch(() => {});
      }
    });

    socket.on('message:new', msg => {
      if (isOpen && !isMinimized && msg.conversationId === activeChatId) {
        loadConversation(activeChatId, { markRead: true }).catch(() => {});
      }
      refreshInboxOnly().catch(() => {});
    });

    socket.on('message:read', payload => {
      if (isOpen && !isMinimized && payload.conversationId === activeChatId) {
        loadConversation(activeChatId, { markRead: false }).catch(() => {});
      }
    });

    socket.on('presence:update', payload => {
      let changed = false;
      for (const c of conversations) {
        if (c.peerId === payload.userId) {
          c.peerOnline = payload.online;
          c.peerLastSeenAt = payload.lastSeenAt;
          changed = true;
        }
      }
      if (currentDetail && currentDetail.peerId === payload.userId) {
        currentDetail.peerOnline = payload.online;
        currentDetail.peerLastSeenAt = payload.lastSeenAt;
        changed = true;
      }
      if (changed && isOpen) renderWidget();
    });

    socket.on('typing', payload => {
      if (payload.conversationId === activeChatId && payload.userId !== context.getAccount()?.id) {
        typingPeer = Boolean(payload.isTyping);
        const indicator = dock.querySelector('[data-typing-indicator]');
        if (indicator) indicator.hidden = !typingPeer;
      }
    });

    socket.on('class:updated', payload => {
      if (isOpen && payload?.conversationId === activeChatId) {
        loadConversation(activeChatId, { markRead: false }).catch(() => {});
      }
      context.onClassOrPaymentChange?.();
    });

    socket.on('payment:updated', () => {
      if (isOpen && activeChatId) loadConversation(activeChatId, { markRead: false }).catch(() => {});
      context.onClassOrPaymentChange?.();
    });

    socket.on('wallet:updated', () => context.onWalletUpdated?.());
    socket.on('withdrawals', () => context.onAdminWithdrawalsUpdated?.());
    socket.on('catalog', () => context.onCatalogUpdated?.());
    socket.on('account', () => context.onAccountUpdated?.());
    socket.on('reviews', () => context.onReviewsUpdated?.());
    socket.on('payments', () => context.onAdminPaymentsUpdated?.());
    socket.on('tutor-unavailable', payload => {
      context.toast(payload?.message || 'Gia sư không tồn tại');
    });
  }

  function disconnectSocket() {
    if (socket) {
      socket.disconnect();
      socket = null;
    }
    conversations = [];
    unavailable = [];
    totalUnread = 0;
    currentDetail = null;
    activeChatId = '';
    noticeChatId = '';
    inboxError = '';
    conversationError = '';
    loadSeq++;
    inboxSeq++;
    isOpen = false;
    isMinimized = false;
    updateBadge();
    renderWidget();
  }

  async function refreshInboxOnly() {
    const accountId = context.getAccount()?.id;
    if (!accountId) return;
    const seq = ++inboxSeq;
    const isCurrent = () => seq === inboxSeq && accountId === context.getAccount()?.id;
    try {
      const res = await api('/conversations');
      if (!isCurrent()) return;
      inboxError = '';
      conversations = res.conversations || [];
      unavailable = res.unavailable || [];
      totalUnread = Number(res.totalUnread || 0);
      updateBadge();

      if (activeChatId && !conversations.some(c => c.id === activeChatId)) {
        if (unavailable.some(u => u.id === activeChatId)) noticeChatId = activeChatId;
        activeChatId = '';
        currentDetail = null;
        conversationError = '';
      }
      if (!activeChatId && !noticeChatId && conversations.length) {
        activeChatId = conversations[0].id;
      }
    } catch (err) {
      if (!isCurrent()) return;
      inboxError = err.message;
      throw err;
    } finally {
      if (isCurrent() && isOpen) renderWidget();
    }
  }

  async function loadConversation(id, { markRead = true } = {}) {
    if (!id) return;
    const seq = ++loadSeq;
    const accountId = context.getAccount()?.id;
    const isCurrent = () => seq === loadSeq && id === activeChatId && accountId === context.getAccount()?.id;
    conversationError = '';
    if (isOpen) renderWidget();
    try {
      const detail = await api(`/conversations/${encodeURIComponent(id)}`);
      if (!isCurrent()) return;
      currentDetail = detail;
      socket?.emit('conversation:join', { conversationId: id });
      if (isOpen) renderWidget(true);
      if (markRead && detail.unreadCount > 0 && !isMinimized) {
        try {
          await api(`/conversations/${encodeURIComponent(id)}/read`, {}, 'PUT');
          if (!isCurrent()) return;
          detail.unreadCount = 0;
          const convItem = conversations.find(c => c.id === id);
          if (convItem) {
            totalUnread = Math.max(0, totalUnread - convItem.unreadCount);
            convItem.unreadCount = 0;
            updateBadge();
          }
        } catch (err) {
          if (isCurrent()) context.toast(err.message);
        }
      }
      if (isCurrent() && isOpen) renderWidget(true);
    } catch (err) {
      if (!isCurrent()) return;
      if (err.status === 404) {
        noticeChatId = id;
        activeChatId = '';
        currentDetail = null;
        await refreshInboxOnly();
      } else {
        conversationError = err.message;
        if (isOpen) renderWidget();
      }
    }
  }

  async function open(convId = '') {
    if (!context.getAccount()) {
      context.requireLogin(() => open(convId));
      return;
    }
    isOpen = true;
    isMinimized = false;
    showClassForm = false;
    showNicknameForm = false;
    showReviewForm = false;
    conversationError = '';
    if (convId) {
      activeChatId = convId;
      noticeChatId = '';
    }
    renderWidget();
    try {
      await refreshInboxOnly();
    } catch {
      return;
    }
    if (activeChatId) {
      await loadConversation(activeChatId, { markRead: true });
    }
  }

  async function startWithTutor(tutorId) {
    if (!context.getAccount()) {
      context.requireLogin(() => startWithTutor(tutorId));
      return;
    }
    const { id } = await api('/conversations', { tutorId });
    await open(id);
  }

  function renderClassBanner(detail) {
    if (detail.learnerRole === 'admin') return '';
    const classes = detail.classes || [];
    const activeOrPending = classes.find(c => ['pending', 'awaiting_payment', 'active'].includes(c.status));
    const latestCompleted = classes.find(c => c.status === 'completed');
    const isLearner = detail.learner;
    const readonly = detail.mode === 'readonly';

    if (showClassForm && !isLearner && !readonly) {
      const defaultSubject = detail.listingSubjects?.[0] || 'Toán';
      const defaultRate = detail.listingRate || 180000;
      const defaultTitle = detail.listingTitle || `Khóa học ${defaultSubject}`;
      return `<form class="chat-class-form" data-chat-form="create-class">
        <div class="chat-class-form-head"><strong>Tạo đề nghị lớp học mới</strong><button type="button" class="text-button" data-chat-action="toggle-class-form">Hủy</button></div>
        <div class="chat-class-grid">
          <input name="title" value="${escape(defaultTitle)}" placeholder="Tên khóa học" minlength="3" maxlength="120" required>
          <input name="subject" value="${escape(defaultSubject)}" placeholder="Môn học" minlength="1" maxlength="60" required>
          <input name="totalSessions" type="number" min="1" max="200" value="8" placeholder="Số buổi" required>
          <input name="agreedHourlyRate" type="number" min="1000" max="10000000" value="${defaultRate}" placeholder="Học phí/buổi (đ)" required>
          <input class="full" name="scheduleNote" placeholder="Lịch học dự kiến (VD: T2, T4 lúc 19h00)" maxlength="300">
        </div>
        <details><summary>Chính sách điểm danh và hoàn tiền</summary><p>${attendancePolicyText}</p></details>${policyCheckbox()}
        <div class="chat-class-actions"><button type="submit" class="button button-primary">Gửi đề nghị lớp học</button></div>
      </form>`;
    }

    if (activeOrPending) {
      const c = activeOrPending;
      const statusBadge = `<span class="status ${c.status === 'active' ? 'approved' : 'pending'}">${c.disputeStatus === 'open' ? 'Đang xử lý yêu cầu hủy' : escape(classStatuses[c.status] || c.status)}</span>`;
      let actionsHtml = '';

      if (c.status === 'pending') {
        if (isLearner) {
          actionsHtml = `<button type="button" class="button button-primary" data-chat-action="confirm-and-pay" data-id="${escape(c.id)}">${icon('credit-card')} Xác nhận tham gia &amp; Thanh toán (${money(c.totalAmount)})</button>
            <button type="button" class="button button-quiet" data-chat-action="cancel-class" data-id="${escape(c.id)}">Từ chối</button>`;
        } else {
          actionsHtml = `<span class="chat-class-note">Chờ học viên xác nhận tham gia &amp; thanh toán.</span>
            <button type="button" class="button button-quiet" data-chat-action="cancel-class" data-id="${escape(c.id)}">Hủy đề nghị</button>`;
        }
      } else if (c.status === 'awaiting_payment') {
        if (isLearner) {
          actionsHtml = `<button type="button" class="button button-primary" data-chat-action="pay-class" data-id="${escape(c.id)}">${icon('credit-card')} Chuyển khoản Techcombank &amp; Quét OCR (${money(c.totalAmount)})</button>
            <button type="button" class="button button-quiet" data-chat-action="cancel-class" data-id="${escape(c.id)}">Hủy lớp</button>`;
        } else {
          actionsHtml = `<span class="chat-class-note">Học viên đã xác nhận. Chờ chuyển khoản Techcombank &amp; đối chiếu OCR.</span>`;
        }
      } else if (c.status === 'active') {
        const myDone = isLearner ? c.learnerCompleted : c.tutorCompleted;
        const peerDone = isLearner ? c.tutorCompleted : c.learnerCompleted;
        actionsHtml = `<span class="chat-class-note">Escrow giữ: <strong>${money(c.totalAmount)}</strong> · HV: ${c.learnerCompleted ? 'Đã XN' : 'Chưa'} · GS: ${c.tutorCompleted ? 'Đã XN' : 'Chưa'}</span>
          ${!myDone && c.readyToComplete ? `<button type="button" class="button button-primary" data-chat-action="complete-class" data-id="${escape(c.id)}">${icon('check')} Xác nhận hoàn thành khóa học</button>` : myDone ? `<span class="status approved">${peerDone ? 'Đã tất toán' : 'Bạn đã XN hoàn thành — Chờ đối phương'}</span>` : ''}
          ${c.disputeStatus === 'open' ? `<span class="status pending">Đã gửi Admin xử lý · Khóa tất toán</span>` : `<button type="button" class="button button-danger" data-chat-action="dispute-class" data-id="${escape(c.id)}">Yêu cầu Admin hủy / xử lý</button>`}`;
      }

      return `<div class="chat-class-card">
        <div class="chat-class-top"><div><strong>${escape(c.title)}</strong> <small>(${escape(c.subject)} · ${c.totalSessions} buổi · ${money(c.totalAmount)})</small></div>${statusBadge}</div>
        ${c.scheduleNote ? `<p class="chat-class-schedule">Lịch học: ${escape(c.scheduleNote)}</p>` : ''}
        ${c.status === 'active' ? `<p class="chat-class-schedule"><strong>${c.summary?.confirmed || 0}/${c.totalSessions} buổi đã xác minh</strong> · ${c.summary?.pending || 0} chờ xác minh · ${c.summary?.disputed || 0} có vấn đề</p><button type="button" class="button button-quiet" data-chat-action="attendance" data-id="${escape(c.id)}">Lịch học &amp; điểm danh</button>` : ''}
        <div class="chat-class-actions">${actionsHtml}</div>
      </div>`;
    }

    if (latestCompleted && isLearner && !latestCompleted.hasReview) {
      if (showReviewForm) {
        return `<form class="chat-class-form" data-chat-form="review" data-id="${escape(latestCompleted.id)}">
          <div class="chat-class-form-head"><strong>Đánh giá khóa học "${escape(latestCompleted.title)}"</strong><button type="button" class="text-button" data-chat-action="toggle-review-form">Đóng</button></div>
          <div class="chat-class-grid">
            <select name="rating" required>
              <option value="5">5 sao — Rất hài lòng</option>
              <option value="4">4 sao — Tốt</option>
              <option value="3">3 sao — Bình thường</option>
              <option value="2">2 sao — Chưa tốt</option>
              <option value="1">1 sao — Không hài lòng</option>
            </select>
            <input name="comment" placeholder="Nhận xét về gia sư (không bắt buộc)" maxlength="1000">
          </div>
          <div class="chat-class-actions"><button type="submit" class="button button-primary">Gửi đánh giá</button></div>
        </form>`;
      }
      return `<div class="chat-class-card">
        <div class="chat-class-top"><div><strong>${escape(latestCompleted.title)}</strong> <small>· Đã hoàn thành &amp; tất toán</small></div><button type="button" class="button button-primary" data-chat-action="toggle-review-form">${icon('star')} Đánh giá gia sư</button></div>
      </div>`;
    }

    if (!isLearner && !readonly) {
      return `<div class="chat-class-bar">
        <span>Thống nhất lộ trình xong? Tạo lớp để học viên xác nhận &amp; thanh toán an toàn qua Escrow.</span>
        <button type="button" class="button button-quiet" data-chat-action="toggle-class-form">${icon('plus')} Tạo lớp học</button>
      </div>`;
    }

    return '';
  }

  function renderMessageBubble(msg, myId, isLastMine) {
    if (msg.messageType === 'system') {
      return `<div class="bubble-system"><span>${escape(msg.body)}</span><time>${formatDate(msg.sentAt)}</time></div>`;
    }
    const mine = msg.senderId === myId;
    let content = '';
    if (msg.messageType === 'image' && msg.attachmentUrl) {
      content = `<a class="chat-img-wrap" href="${escape(msg.attachmentUrl)}" target="_blank" rel="noopener noreferrer"><img src="${escape(msg.attachmentUrl)}" alt="${escape(msg.attachmentName || 'Ảnh đính kèm')}" loading="lazy"></a>`;
      if (msg.body && msg.body !== msg.attachmentName) content += `<p>${linkifySafe(msg.body)}</p>`;
    } else if (msg.messageType === 'file' && msg.attachmentUrl) {
      content = `<a class="chat-file-card" href="${escape(msg.attachmentUrl)}" target="_blank" rel="noopener noreferrer" download="${escape(msg.attachmentName || 'file')}">${icon('file')}<span><strong>${escape(msg.attachmentName || 'Tệp đính kèm')}</strong><small>${formatBytes(msg.attachmentSize)}</small></span></a>`;
    } else {
      content = `<p>${linkifySafe(msg.body)}</p>`;
    }

    const receipt = mine && isLastMine ? `<span class="chat-receipt">${msg.isRead ? 'Đã xem' : 'Đã gửi'}</span>` : '';
    return `<div class="bubble-line ${mine ? 'mine' : ''}"><div class="bubble">${content}<div class="bubble-meta"><time datetime="${new Date(msg.sentAt).toISOString()}">${formatDate(msg.sentAt)}</time>${receipt}</div></div></div>`;
  }

  function renderWidget(scrollToBottom = false) {
    if (!isOpen) {
      dock.innerHTML = '';
      return;
    }

    if (isMinimized) {
      dock.innerHTML = `<div class="chat-minimized" role="region" aria-label="Hộp thư thu nhỏ">
        <button type="button" class="chat-min-restore" data-chat-action="restore">
          ${icon('messages')}
          <span>Tin nhắn EduV</span>
          ${totalUnread > 0 ? `<span class="chat-unread-pill">${totalUnread}</span>` : ''}
        </button>
        <button type="button" class="icon-button" data-chat-action="close" aria-label="Đóng hộp thư">${icon('x')}</button>
      </div>`;
      return;
    }

    const me = context.getAccount();
    const existingInput = dock.querySelector('form[data-chat-form="message"] input[name="body"]');
    const draftText = existingInput ? existingInput.value : '';
    const hadInputFocus = existingInput && document.activeElement === existingInput;

    const retryInbox = '<button type="button" class="button button-quiet" data-chat-action="retry-inbox">Thử lại</button>';
    const sidebarHtml = `${inboxError ? `<p class="notice warn" role="alert">Không thể tải danh sách hội thoại.</p>${retryInbox}` : ''}${conversations.map(c => {
      const current = c.id === activeChatId;
      return `<button type="button" class="chat-row ${current ? 'current' : ''}" data-chat-action="open-conv" data-id="${escape(c.id)}" title="${escape(c.peerName)}">
        <span class="avatar-wrap">${avatar(c.peerName, c.portrait)}<span class="presence-dot ${c.peerOnline ? 'online' : 'offline'}" title="${c.peerOnline ? 'Đang hoạt động' : 'Ngoại tuyến'}"></span></span>
        <span class="chat-row-text">
          <strong>${escape(c.peerName)}</strong>
          <small>${c.mode === 'readonly' ? 'Đã ngừng' : (c.peerOnline ? 'Online' : 'Offline')}</small>
        </span>
        ${c.unreadCount > 0 ? `<span class="chat-unread-pill">${c.unreadCount}</span>` : ''}
      </button>`;
    }).join('')}${unavailable.map(u => `<button type="button" class="chat-tombstone" data-chat-action="unavailable" data-id="${escape(u.id)}">${icon('warning')}<span>${escape(u.message)}</span></button>`).join('')}${!inboxError && !conversations.length && !unavailable.length ? '<p class="loading">Chưa có hội thoại</p>' : ''}`;

    let mainHtml = '';
    if (inboxError && (!currentDetail || currentDetail.id !== activeChatId)) {
      mainHtml = emptyState('warning', 'Không thể tải hộp thư', inboxError, retryInbox);
    } else if (conversationError) {
      mainHtml = emptyState('warning', 'Không thể tải cuộc trò chuyện', conversationError, '<button type="button" class="button button-quiet" data-chat-action="retry-conversation">Thử lại</button>');
    } else if (!activeChatId) {
      mainHtml = noticeChatId
        ? emptyState('warning', 'Gia sư không tồn tại', 'Cuộc trò chuyện này đã bị ẩn do gia sư ngừng hoạt động.')
        : emptyState('messages', 'Hộp thư EduV', 'Chọn một cuộc hội thoại bên trái hoặc nhắn tin từ hồ sơ gia sư.');
    } else if (!currentDetail || currentDetail.id !== activeChatId) {
      mainHtml = '<p class="loading">Đang tải cuộc trò chuyện…</p>';
    } else {
      const d = currentDetail;
      const readonly = d.mode === 'readonly';
      const msgs = d.messages || [];
      const lastMineIdx = [...msgs].reverse().findIndex(m => m.senderId === me?.id && m.messageType !== 'system');
      const lastMineActualIdx = lastMineIdx >= 0 ? msgs.length - 1 - lastMineIdx : -1;
      const msgsHtml = msgs.length
        ? msgs.map((m, idx) => renderMessageBubble(m, me?.id, idx === lastMineActualIdx)).join('')
        : '<p class="loading">Chưa có tin nhắn. Hãy gửi lời chào đầu tiên!</p>';

      const nickEditor = showNicknameForm
        ? `<form class="chat-nick-form" data-chat-form="nickname">
            <input name="nickname" value="${escape(d.peerNickname || '')}" placeholder="Đặt biệt danh riêng (để trống để xóa)" maxlength="60">
            <button type="submit" class="button button-primary">Lưu</button>
            <button type="button" class="button button-quiet" data-chat-action="toggle-nick">Hủy</button>
          </form>`
        : '';

      mainHtml = `<div class="chat-peer">
          <span class="avatar-wrap">${avatar(d.peerName, d.portrait)}<span class="presence-dot ${d.peerOnline ? 'online' : 'offline'}"></span></span>
          <div class="chat-peer-info">
            <div class="chat-peer-name">
              <h3>${escape(d.peerName)}</h3>
              ${d.peerNickname ? `<small class="real-name">(${escape(d.peerRealName)})</small>` : ''}
              <button type="button" class="icon-button tiny" data-chat-action="toggle-nick" title="Đặt biệt danh">${icon('edit')}</button>
            </div>
            <small class="presence-label">${d.peerOnline ? 'Đang hoạt động' : 'Ngoại tuyến'}${readonly ? ' · Tạm khóa (Chỉ đọc)' : ''}</small>
          </div>
          ${readonly ? '<span class="status rejected">Đã ngừng hoạt động</span>' : ''}
        </div>
        ${nickEditor}
        ${renderClassBanner(d)}
        <div class="chat-messages" data-chat-scroll aria-live="polite">${msgsHtml}</div>
        <div class="chat-typing" data-typing-indicator ${typingPeer ? '' : 'hidden'}>${escape(d.peerName)} đang nhập…</div>
        ${readonly
          ? `<p class="notice warn">${icon('warning')} Gia sư đã xác nhận ngừng hoạt động. Tạm thời khóa gửi/nhận tin nhắn mới.</p>`
          : `<form class="chat-form-rich" data-chat-form="message">
              <input type="file" id="chat-image-input" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden>
              <input type="file" id="chat-file-input" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip" multiple hidden>
              <button type="button" class="icon-button" data-chat-action="pick-image" title="Gửi tối đa 10 ảnh (tổng < 10MB, không video)">${icon('image')}</button>
              <button type="button" class="icon-button" data-chat-action="pick-file" title="Gửi tối đa 10 tệp (tổng < 10MB)">${icon('paperclip')}</button>
              <input name="body" aria-label="Tin nhắn" placeholder="Nhập tin nhắn hoặc dán link…" maxlength="2000" value="${escape(draftText)}" autocomplete="off">
              <button class="button button-primary" type="submit" aria-label="Gửi tin nhắn">${icon('send')}</button>
            </form>`}`;
    }

    dock.innerHTML = `<section class="chat-widget" role="dialog" aria-label="Trò chuyện EduV">
      <header class="chat-widget-header">
        <div class="chat-widget-title">
          ${icon('messages')}
          <strong>Tin nhắn EduV</strong>
          ${totalUnread > 0 ? `<span class="chat-unread-pill">${totalUnread} chưa đọc</span>` : ''}
        </div>
        <div class="chat-widget-controls">
          <button type="button" class="icon-button" data-chat-action="minimize" aria-label="Thu nhỏ" title="Thu nhỏ">${icon('minus')}</button>
          <button type="button" class="icon-button" data-chat-action="close" aria-label="Đóng" title="Đóng">${icon('x')}</button>
        </div>
      </header>
      <div class="chat-widget-body">
        <aside class="chat-list" aria-label="Danh sách cuộc hội thoại">${sidebarHtml}</aside>
        <div class="chat-main">${mainHtml}</div>
      </div>
    </section>`;

    const scroller = dock.querySelector('[data-chat-scroll]');
    if (scroller && scrollToBottom) scroller.scrollTop = scroller.scrollHeight;
    if (hadInputFocus) {
      const nextInput = dock.querySelector('form[data-chat-form="message"] input[name="body"]');
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
      }
    }
  }

  async function handleUploadFiles(fileList) {
    const files = [...(fileList || [])];
    if (!files.length || !activeChatId) return;
    if (files.length > MAX_BATCH_FILES) {
      context.toast('Chỉ được gửi tối đa 10 ảnh/tệp trong một lần gửi.');
      return;
    }
    let totalBytes = 0;
    for (const file of files) {
      if (file.type?.startsWith('video/') || VIDEO_EXT_RE.test(file.name || '')) {
        context.toast('Không hỗ trợ gửi video trong cuộc trò chuyện. Chỉ cho phép gửi ảnh hoặc tệp.');
        return;
      }
      if (IMAGE_MIMES.has(file.type) && file.size > 5 * 1024 * 1024) {
        context.toast('Mỗi ảnh gửi lên tối đa 5MB.');
        return;
      }
      totalBytes += file.size;
    }
    if (totalBytes >= MAX_BATCH_BYTES) {
      context.toast('Tổng dung lượng các tệp trong một lần gửi phải nhỏ hơn 10MB.');
      return;
    }
    const fd = new FormData();
    for (const file of files) fd.append('files', file);
    try {
      await api(`/conversations/${encodeURIComponent(activeChatId)}/upload`, fd, 'POST');
      await loadConversation(activeChatId, { markRead: true });
      await refreshInboxOnly();
    } catch (err) {
      context.toast(err.message);
    }
  }

  async function launchPayment(confirmationId, autoConfirm = false) {
    try {
      const res = await api('/payments/create', { confirmationId, autoConfirm });
      context.openBankPayment(res);
      if (activeChatId) await loadConversation(activeChatId, { markRead: false });
    } catch (err) {
      context.toast(err.message);
    }
  }

  dock.addEventListener('change', event => {
    if (event.target.id === 'chat-image-input' || event.target.id === 'chat-file-input') {
      const files = event.target.files ? [...event.target.files] : [];
      event.target.value = '';
      if (files.length) handleUploadFiles(files);
    }
  });

  dock.addEventListener('input', event => {
    if (event.target.closest('form[data-chat-form="message"]') && event.target.name === 'body' && activeChatId) {
      socket?.emit('typing', { conversationId: activeChatId, isTyping: true });
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => {
        socket?.emit('typing', { conversationId: activeChatId, isTyping: false });
      }, 1500);
    }
  });

  dock.addEventListener('click', async event => {
    const btn = event.target.closest('[data-chat-action]');
    if (!btn) return;
    const action = btn.dataset.chatAction;
    const id = btn.dataset.id;

    try {
      if (action === 'close') { isOpen = false; renderWidget(); }
      if (action === 'minimize') { isMinimized = true; renderWidget(); }
      if (action === 'restore') { isMinimized = false; renderWidget(true); if (activeChatId) loadConversation(activeChatId, { markRead: true }); }
      if (action === 'retry-inbox') {
        await refreshInboxOnly();
        if (activeChatId) await loadConversation(activeChatId, { markRead: true });
      }
      if (action === 'retry-conversation') await loadConversation(activeChatId, { markRead: true });
      if (action === 'open-conv') {
        activeChatId = id;
        noticeChatId = '';
        showClassForm = false;
        showNicknameForm = false;
        showReviewForm = false;
        await loadConversation(id, { markRead: true });
      }
      if (action === 'unavailable') {
        noticeChatId = id;
        activeChatId = '';
        currentDetail = null;
        renderWidget();
      }
      if (action === 'toggle-nick') { showNicknameForm = !showNicknameForm; renderWidget(); }
      if (action === 'toggle-class-form') { showClassForm = !showClassForm; renderWidget(); }
      if (action === 'toggle-review-form') { showReviewForm = !showReviewForm; renderWidget(); }
      if (action === 'pick-image') dock.querySelector('#chat-image-input')?.click();
      if (action === 'pick-file') dock.querySelector('#chat-file-input')?.click();

      if (action === 'confirm-and-pay') context.openEnrollment(id);
      if (action === 'pay-class') await launchPayment(id, false);
      if (['attendance', 'complete-class', 'dispute-class'].includes(action)) await context.openAttendance(id);
      if (action === 'cancel-class') {
        await api(`/classes/${encodeURIComponent(id)}/cancel`, { reason: 'Hủy qua cuộc trò chuyện' });
        context.toast('Đã hủy đề nghị lớp học.');
        await loadConversation(activeChatId, { markRead: false });
        context.onClassOrPaymentChange?.();
      }
    } catch (err) {
      context.toast(err.message);
    }
  });

  dock.addEventListener('submit', async event => {
    const form = event.target.closest('[data-chat-form]');
    if (!form) return;
    event.preventDefault();
    const kind = form.dataset.chatForm;
    const data = Object.fromEntries(new FormData(form));

    try {
      if (kind === 'message') {
        const text = (data.body || '').trim();
        if (!text) return;
        form.elements.body.value = '';
        socket?.emit('typing', { conversationId: activeChatId, isTyping: false });
        await api(`/conversations/${encodeURIComponent(activeChatId)}/messages`, { body: text });
        await loadConversation(activeChatId, { markRead: true });
        await refreshInboxOnly();
      }
      if (kind === 'nickname') {
        await api(`/conversations/${encodeURIComponent(activeChatId)}/nickname`, { nickname: data.nickname || '' }, 'PUT');
        showNicknameForm = false;
        await refreshInboxOnly();
        await loadConversation(activeChatId, { markRead: false });
        context.toast('Đã cập nhật biệt danh.');
      }
      if (kind === 'create-class') {
        await api('/classes', {
          conversationId: activeChatId,
          title: data.title,
          subject: data.subject,
          totalSessions: Number(data.totalSessions),
          agreedHourlyRate: Number(data.agreedHourlyRate),
          scheduleNote: data.scheduleNote || '',
          policyAccepted: data.policyAccepted === 'on',
        });
        showClassForm = false;
        await loadConversation(activeChatId, { markRead: false });
        context.toast('Đã gửi đề nghị lớp học.');
      }
      if (kind === 'review') {
        await api('/reviews', {
          confirmationId: form.dataset.id,
          rating: Number(data.rating),
          comment: data.comment || '',
        });
        showReviewForm = false;
        await loadConversation(activeChatId, { markRead: false });
        context.onCatalogUpdated?.();
        context.toast('Cảm ơn bạn đã đánh giá gia sư!');
      }
    } catch (err) {
      context.toast(err.message);
    }
  });

  return {
    connectSocket,
    disconnectSocket,
    refreshInboxOnly,
    open,
    startWithTutor,
    launchPayment,
    isOpen: () => isOpen,
  };
}
