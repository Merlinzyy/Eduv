import { clearToken, setToken } from './auth.js';
import {
  api, avatar, classStatuses, controlSelector, emptyState, escape,
  formatDate, icon, modes, money, paymentStatuses, requestKinds, roles,
} from './ui.js';
import { createLocationPicker } from './map.js';
import { createAttendancePanel, attendancePolicyText, policyCheckbox } from './attendance.js';

const button = (label, command, options = {}) => `<button type="button" class="button ${options.style || 'button-quiet'}" data-dialog="${command}"${options.id ? ` data-value="${escape(options.id)}"` : ''}>${options.icon ? icon(options.icon) : ''}${label}</button>`;
const note = (copy, type = '') => `<p class="notice ${type}">${icon(type === 'warn' ? 'warning' : 'shield')}${escape(copy)}</p>`;
const error = '<p class="form-error" role="alert" tabindex="-1" hidden></p>';
const field = (label, input) => `<label class="field"><span>${label}</span>${input}</label>`;
const input = (name, value, props = '') => `<input name="${name}" value="${escape(value)}" ${props}>`;
const statusLabel = { pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Đã từ chối' };
const walletTxLabels = {
  escrow_hold: 'Tạm giữ Escrow',
  escrow_release: 'Tất toán về ví khả dụng',
  escrow_refund: 'Hoàn trả Escrow',
  refund_credit: 'Nhận tiền hoàn hủy lớp',
  withdrawal: 'Yêu cầu rút tiền',
  withdrawal_approved: 'Đã duyệt chuyển khoản rút tiền',
  withdrawal_rejected: 'Từ chối rút tiền (hoàn lại ví)',
};

export function createDialogs(context) {
  const dialog = document.getElementById('dialog');
  let kind = '';
  let opener = null;
  const toast = document.getElementById('toast');
  let revision = 0;
  let authNext = null;
  let areaMatches = [];
  let reviewRecords = [];
  let adminTab = 'requests';
  let currentBankPayment = null;
  let picker = null;
  const attendance = createAttendancePanel({ dialog, show, doing, getAccount: context.getAccount, getKind: () => kind, toast: context.toast, changed: () => context.onAttendanceChanged?.() });

  function close() { if (dialog.open) dialog.close(); }

  function show(next, title, content, { wide = false, description = '' } = {}) {
    picker?.remove();
    picker = null;
    const sameView = dialog.open && kind === next;
    const selector = sameView && controlSelector(document.activeElement);
    const scrollTop = sameView ? dialog.scrollTop : 0;
    if (!dialog.open) opener = document.activeElement;
    kind = next;
    const currentRevision = ++revision;
    dialog.classList.toggle('wide', wide);
    dialog.innerHTML = `<div class="dialog-head"><div><h2 id="dialog-title" tabindex="-1">${escape(title)}</h2>${description ? `<p>${escape(description)}</p>` : ''}</div><button type="button" data-dialog="close" class="icon-button" aria-label="Đóng">${icon('x')}</button></div><div class="dialog-body">${content}</div><div class="sr-only" role="status" data-submit-status></div>`;
    dialog.append(toast);
    if (!dialog.open) dialog.showModal();
    const focusTarget = selector && dialog.querySelector(selector);
    (focusTarget || dialog.querySelector('#dialog-title')).focus({ preventScroll: true });
    dialog.scrollTop = scrollTop;
    return currentRevision;
  }

  function showError(target, problem) {
    const message = target.querySelector('.form-error');
    if (!message) return context.toast(problem.message);
    message.textContent = problem.message;
    message.hidden = false;
    if (target.isConnected) message.focus();
  }

  async function doing(form, submitter, run) {
    if (form.getAttribute('aria-busy') === 'true') return;
    const message = form.querySelector('.form-error');
    if (message) message.hidden = true;
    const status = dialog.querySelector('[data-submit-status]');
    status.textContent = form.dataset.form === 'area' ? 'Đang tìm khu vực…' : 'Đang gửi…';
    const buttons = [...form.querySelectorAll('button[type="submit"]:enabled'), ...dialog.querySelectorAll('[data-dialog="demo"]:enabled')];
    form.setAttribute('aria-busy', 'true');
    buttons.forEach(b => { b.disabled = true; });
    submitter?.setAttribute('aria-busy', 'true');
    try { await run(); }
    catch (problem) { showError(form, problem); }
    finally {
      status.textContent = '';
      form.removeAttribute('aria-busy');
      buttons.forEach(b => { b.disabled = false; });
      submitter?.removeAttribute('aria-busy');
      if (submitter?.isConnected && !dialog.contains(document.activeElement)) submitter.focus();
    }
  }

  function auth(register = false, next = authNext) {
    authNext = next;
    const demoAvailable = context.getConfig()?.demo;
    show('auth', register ? 'Tạo tài khoản EduV' : 'Đăng nhập EduV', `<form class="form" data-form="${register ? 'register' : 'login'}">
      ${register ? field('Họ và tên', input('name', '', 'autocomplete="name" minlength="2" maxlength="90" required')) : ''}
      ${field('Email', input('email', '', 'type="email" autocomplete="email" maxlength="160" required'))}
      ${field('Mật khẩu', input('password', '', `type="password" autocomplete="${register ? 'new-password' : 'current-password'}" ${register ? 'minlength="8" placeholder="Ít nhất 8 ký tự"' : ''} maxlength="128" required`))}
      ${error}<button class="button button-primary" type="submit">${register ? 'Đăng ký' : 'Đăng nhập'}</button></form>
      <div class="auth-switch"><span>${register ? 'Đã có tài khoản?' : 'Chưa có tài khoản?'}</span> <button type="button" class="text-button" data-dialog="auth-switch" data-value="${register ? 'login' : 'register'}">${register ? 'Đăng nhập' : 'Đăng ký'}</button></div>
      ${!register && demoAvailable ? `<div class="demo-options"><p>Thử bằng tài khoản mẫu (JWT riêng từng tab)</p>${button('Người dùng', 'demo', { id: 'user' })}${button('Gia sư', 'demo', { id: 'tutor' })}${button('Quản trị viên', 'demo', { id: 'admin' })}</div>` : ''}`,
    { description: register ? 'Tài khoản mới có vai trò Người dùng.' : 'Mỗi tab trình duyệt có thể đăng nhập một vai trò độc lập.' });
  }

  function account() {
    const me = context.getAccount();
    if (!me) return auth(false, null);
    const w = me.wallet || {};
    const hasBalance = me.role !== 'admin';
    show('account', 'Tài khoản của tôi', `<div class="dialog-profile">${avatar(me.name, me.listing?.portrait)}<div><h3>${escape(me.name)}</h3><p>${escape(me.email)}</p><span class="tag">${roles[me.role]}</span></div></div>
      ${hasBalance ? `<div class="wallet-summary">
        <div><span>Số dư khả dụng</span><strong>${money(w.availableBalance)}</strong></div>
        <div><span>Tiền hoàn trả</span><strong>${money(w.refundBalance)}</strong></div>
        ${me.role === 'tutor' ? `<div><span>Đang tạm giữ (Escrow)</span><strong>${money(w.escrowBalance)}</strong></div>` : ''}
        <div><span>Chờ duyệt rút</span><strong>${money(w.pendingWithdrawalBalance)}</strong></div>
      </div>` : ''}
      <div class="form-actions split">
        <div class="form-actions">
          ${button(me.role === 'admin' ? 'Quản trị & Duyệt' : 'Trung tâm gia sư', 'work', { icon: me.role === 'admin' ? 'shield' : 'cap' })}
          ${me.role !== 'admin' ? button('Lớp học & Giao dịch', 'my-classes', { icon: 'credit-card' }) : ''}
          ${me.role !== 'admin' ? button('Ví & Rút tiền', 'my-wallet', { icon: 'wallet' }) : ''}
        </div>
        ${button('Đăng xuất', 'logout', { style: 'button-danger' })}
      </div>`);
  }

  function bankPayment(paymentData) {
    currentBankPayment = paymentData;
    const { payment, bankInfo } = paymentData;
    const feePct = ((bankInfo.platformFeeRate ?? 0.072) * 100).toFixed(1);
    show('bank-payment', 'Thanh toán chuyển khoản Techcombank (Demo)', `
      <div class="bank-transfer-box">
        <div class="bank-qr-col">
          <div class="qr-card" aria-label="Mã VietQR minh họa">
            <svg viewBox="0 0 100 100" class="qr-svg" aria-hidden="true">
              <rect width="100" height="100" rx="8" fill="#fff"/>
              <rect x="8" y="8" width="24" height="24" fill="#152d27"/><rect x="13" y="13" width="14" height="14" fill="#fff"/><rect x="17" y="17" width="6" height="6" fill="#087e64"/>
              <rect x="68" y="8" width="24" height="24" fill="#152d27"/><rect x="73" y="13" width="14" height="14" fill="#fff"/><rect x="77" y="17" width="6" height="6" fill="#087e64"/>
              <rect x="8" y="68" width="24" height="24" fill="#152d27"/><rect x="13" y="73" width="14" height="14" fill="#fff"/><rect x="17" y="77" width="6" height="6" fill="#087e64"/>
              <path d="M40 12h8v8h-8zm12 0h8v12h-8zm-12 16h12v8H40zm16 12h12v8H56zM12 42h14v8H12zm22 0h14v12H34zm40 0h14v10H74zM42 60h18v10H42zm24 10h22v10H66zm-24 14h14v8H42z" fill="#152d27"/>
            </svg>
            <small>VietQR Demo · ${escape(bankInfo.bankName)}</small>
          </div>
        </div>
        <dl class="review-details">
          <div><dt>Ngân hàng nhận</dt><dd>${escape(bankInfo.bankName)} (BIN ${escape(bankInfo.bankBin)})</dd></div>
          <div><dt>Số tài khoản</dt><dd><strong>${escape(bankInfo.accountNo)}</strong></dd></div>
          <div><dt>Chủ tài khoản</dt><dd>${escape(bankInfo.accountHolder)}</dd></div>
          <div><dt>Số tiền chuyển</dt><dd><strong class="price">${money(bankInfo.amount)}</strong></dd></div>
          <div class="full"><dt>Nội dung chuyển khoản (Bắt buộc)</dt><dd><strong>${escape(bankInfo.transferContent)}</strong></dd></div>
        </dl>
      </div>
      <div class="detail-copy">
        <h3>${icon('sparkles')} Quy trình xử lý thanh toán &amp; xác minh (Demo)</h3>
        <ol class="process-steps">
          <li><strong>Bước 1 — Khởi tạo giao dịch:</strong> Hệ thống tạo mã đơn duy nhất <code>${escape(bankInfo.transferContent)}</code> gắn với khóa học và số tiền <strong>${money(bankInfo.amount)}</strong>.</li>
          <li><strong>Bước 2 — Chuyển khoản ${escape(bankInfo.bankName)}:</strong> Học viên quét VietQR hoặc chuyển khoản thủ công đúng số tiền và nội dung mã đơn <code>${escape(bankInfo.transferContent)}</code>.</li>
          <li><strong>Bước 3 — Trích xuất OCR &amp; đối chiếu tự động:</strong> Hệ thống dùng OCR đọc số tiền, mã đơn, tài khoản nhận ${escape(bankInfo.bankName)} trên chứng từ giao dịch và đối chiếu tự động với tài khoản ngân hàng được kết nối.</li>
          <li><strong>Bước 4 — Giữ tiền Escrow &amp; kích hoạt lớp học:</strong> Sau khi đối chiếu hợp lệ, lớp học được kích hoạt ngay; tiền được giữ an toàn trong Escrow (phí sàn ${feePct}% là ${money(payment.platformFee)}, gia sư nhận ${money(payment.tutorNetAmount)} khi hoàn thành khóa học).</li>
        </ol>
      </div>
      <form class="form" data-form="verify-ocr" data-order-code="${escape(payment.orderCode)}">
        ${error}
        <div class="form-actions">
          <button type="submit" class="button button-primary">${icon('check')} Xác nhận đã chuyển khoản (Demo)</button>
        </div>
      </form>
    `, { wide: true, description: `Khóa học: ${bankInfo.classTitle || 'EduV'} · Mã đơn: ${payment.orderCode}` });
  }

  async function myWallet() {
    const me = context.getAccount();
    if (!me) return auth(false, myWallet);
    const reqId = show('wallet', 'Ví & Rút tiền', '<p class="loading">Đang tải thông tin ví…</p>', { wide: true });
    try {
      const [w, bankList] = await Promise.all([
        api('/payments/wallet'),
        api('/bank-accounts').catch(() => []),
      ]);
      if (revision !== reqId) return;
      const bankAccounts = Array.isArray(bankList) && bankList.length ? bankList : (w.bankAccounts || []);
      const bankAccountsHtml = bankAccounts.length
        ? bankAccounts.map(acc => `
            <article class="history-item">
              <div>
                <strong>${escape(acc.bankName)} · ${escape(acc.accountNo)}</strong>
                <span class="status ${acc.verified ? 'approved' : 'pending'}">${acc.verified ? 'Đã xác minh' : 'Chưa xác minh'}</span>
              </div>
              <small>${escape(acc.accountHolder)}</small>
              <div class="form-actions">${button('Xóa', 'delete-bank-account', { id: acc.id, style: 'button-danger' })}</div>
            </article>
          `).join('')
        : '<p class="loading">Chưa có tài khoản ngân hàng nào được lưu.</p>';
      const addBankFormHtml = bankAccounts.length < 2
        ? `
          <form class="form" data-form="add-bank-account">
            <h3>Thêm tài khoản ngân hàng nhận tiền (${bankAccounts.length}/2)</h3>
            <div class="form-grid">
              ${field('Ngân hàng', input('bankName', 'Techcombank', 'required maxlength="80"'))}
              ${field('Số tài khoản', input('accountNo', '', 'required minlength="6" maxlength="30" placeholder="Ví dụ: 1903..."'))}
              ${field('Tên chủ tài khoản', input('accountHolder', me.name.toUpperCase(), 'required minlength="2" maxlength="100"'))}
            </div>
            ${error}
            <div class="form-actions"><button type="submit" class="button">Lưu tài khoản ngân hàng</button></div>
          </form>
        `
        : note('Bạn đã lưu tối đa 2 tài khoản ngân hàng trong hồ sơ.', '');
      const bankSelectOptions = bankAccounts
        .map(acc => `<option value="${escape(acc.id)}">${escape(acc.bankName)} · ${escape(acc.accountNo)} (${acc.verified ? 'Đã xác minh' : 'Chưa xác minh'})</option>`)
        .join('');
      const txs = w.transactions?.length
        ? w.transactions.slice(0, 10).map(tx => `<article class="history-item"><div><strong>${escape(walletTxLabels[tx.type] || tx.type)}</strong><span>${tx.amount >= 0 ? '+' : ''}${money(tx.amount)}</span></div><small>${formatDate(tx.createdAt)}</small>${tx.note ? `<p>${escape(tx.note)}</p>` : ''}</article>`).join('')
        : '<p class="loading">Chưa có biến động ví.</p>';
      const withdrawalsHtml = w.withdrawals?.length
        ? w.withdrawals.map(wd => `<article class="history-item"><div><strong>${money(wd.amount)} → ${escape(wd.bankName)} (${escape(wd.bankAccountNo)})</strong><span class="status ${wd.status}">${statusLabel[wd.status] || wd.status}</span></div><small>${escape(wd.bankAccountHolder)} · ${formatDate(wd.createdAt)}</small>${wd.note ? `<p>${escape(wd.note)}</p>` : ''}</article>`).join('')
        : '<p class="loading">Chưa có yêu cầu rút tiền nào.</p>';

      show('wallet', 'Ví & Rút tiền', `
        <div class="wallet-summary">
          <div><span>Số dư khả dụng</span><strong>${money(w.availableBalance)}</strong></div>
          <div><span>Tiền hoàn hủy lớp</span><strong>${money(w.refundBalance)}</strong></div>
          <div><span>Đang tạm giữ (Escrow)</span><strong>${money(w.escrowBalance)}</strong></div>
          <div><span>Chờ duyệt rút</span><strong>${money(w.pendingWithdrawalBalance)}</strong></div>
        </div>
        <section class="request-history">
          <h3>Tài khoản ngân hàng đã lưu (tối đa 2)</h3>
          ${bankAccountsHtml}
        </section>
        ${addBankFormHtml}
        <form class="form" data-form="withdraw">
          <h3>Gửi yêu cầu rút tiền (Có thể rút: ${money(w.withdrawableBalance)})</h3>
          ${(() => {
            const isTutor = me.role === 'tutor';
            const minWithdraw = !isTutor
              ? (w.withdrawableBalance > 0 && w.withdrawableBalance < 1000 ? w.withdrawableBalance : 1000)
              : (w.withdrawableBalance > 0 && w.withdrawableBalance < 50000 ? w.withdrawableBalance : 50000);
            const maxWithdraw = Math.max(minWithdraw, w.withdrawableBalance);
            const hint = isTutor
              ? (w.withdrawableBalance > 0 && w.withdrawableBalance < 50000
                  ? `<p class="notice">${icon('info')} Ví gia sư dưới 50.000đ: bạn được phép rút toàn bộ ${money(w.withdrawableBalance)} để đưa số dư về 0đ.</p>`
                  : `<p class="loading">Hạn mức rút tối thiểu cho gia sư: 50.000đ (không áp dụng cho học viên).</p>`)
              : '';
            return `${hint}<div class="form-grid">
            ${field('Số tiền rút (đ)', input('amount', w.withdrawableBalance > 0 ? w.withdrawableBalance : '', `type="number" min="${minWithdraw}" max="${maxWithdraw}" required`))}
            ${field('Chọn tài khoản ngân hàng nhận', `<select name="bankAccountId" required ${bankAccounts.length === 0 ? 'disabled' : ''}>${bankAccounts.length ? bankSelectOptions : '<option value="">Vui lòng thêm tài khoản ngân hàng trước</option>'}</select>`)}
          </div>`;
          })()}
          ${error}
          <div class="form-actions"><button type="submit" class="button button-primary" ${w.withdrawableBalance <= 0 || bankAccounts.length === 0 ? 'disabled' : ''}>Gửi yêu cầu rút tiền</button></div>
        </form>
        <section class="request-history"><h3>Lịch sử yêu cầu rút tiền</h3>${withdrawalsHtml}</section>
        <section class="request-history"><h3>Lịch sử biến động ví</h3>${txs}</section>
      `, { wide: true });
    } catch (problem) {
      if (revision === reqId) show('wallet', 'Ví & Rút tiền', note(problem.message, 'warn'));
    }
  }

  async function detail(id) {
    const request = show('detail', 'Hồ sơ gia sư', '<p class="loading" role="status">Đang tải hồ sơ…</p>');
    try {
      const [t, reviewData] = await Promise.all([
        api(`/listings/${encodeURIComponent(id)}`),
        api(`/reviews/tutor/${encodeURIComponent(id)}`).catch(() => ({ reviews: [], rating: null, reviewCount: 0 })),
      ]);
      if (revision !== request) return;
      const saved = context.getFavorites().has(t.id);
      const canChat = !t.resignPending && (!context.getAccount() || ['user', 'admin'].includes(context.getAccount().role));
      const reviewsList = reviewData.reviews?.length
        ? reviewData.reviews.map(r => `<article class="history-item"><div><strong>${escape(r.reviewerName)}</strong><span class="rating">${icon('star')} ${r.rating}.0</span></div><small>${escape(r.classTitle)} · ${formatDate(r.createdAt)}</small>${r.comment ? `<p>${escape(r.comment)}</p>` : ''}</article>`).join('')
        : '<p class="loading">Chưa có đánh giá từ khóa học hoàn thành.</p>';

      show('detail', 'Hồ sơ gia sư', `<div class="dialog-profile">${avatar(t.name, t.portrait)}<div><h3>${escape(t.name)} <span class="verified" role="img" aria-label="Hồ sơ đã duyệt">${icon('badge')}</span></h3><p>${escape(t.title)}</p><p>${icon('pin')} ${escape(t.district)}, ${escape(t.city)}</p></div></div>
        ${t.resignPending ? note('Gia sư đã ngừng hoạt động. Hồ sơ chỉ hiển thị để tra cứu và không nhận tin nhắn/học viên mới.', 'warn') : ''}
        <div class="tags">${t.subjects.map(name => `<span class="tag">${escape(name)}</span>`).join('')}<span class="tag mode">${modes[t.mode]}</span></div>
        <div class="profile-stats"><div><span>Học phí</span><strong class="price">${money(t.rate)} / giờ</strong></div><div><span>Đang dạy</span><strong>${t.students} học viên</strong></div><div><span>Kinh nghiệm</span><strong>${t.experience} năm</strong></div><div><span>Đánh giá</span><strong>${t.rating == null ? 'Mới' : `${t.rating.toFixed(1)} (${t.reviewCount})`}</strong></div></div>
        <div class="detail-copy"><h3>Giới thiệu</h3><p>${escape(t.bio)}</p><h3>Trình độ / bằng cấp</h3><p>${escape(t.qualification)}</p></div>
        <section class="request-history"><h3>Đánh giá từ học viên</h3>${reviewsList}</section>
        <div class="form-actions split"><button type="button" class="button button-quiet" data-action="favorite" data-id="${escape(t.id)}" data-detail-favorite aria-pressed="${saved}">${icon('heart')}${saved ? 'Đã lưu' : 'Lưu hồ sơ'}</button>${canChat ? button('Nhắn tin cho gia sư', 'chat-start', { style: 'button-primary', id, icon: 'messages' }) : ''}</div>`);
    } catch (problem) {
      if (revision === request) show('detail', 'Hồ sơ gia sư', note(problem.message, 'warn') + button('Thử tải lại hồ sơ', 'detail-retry', { id }));
    }
  }

  function saved() {
    const { loading, loadError } = context.getCatalogState();
    if (loading) return show('saved', 'Gia sư đã lưu', '<p class="loading" role="status">Đang tải gia sư…</p>');
    if (loadError) return show('saved', 'Gia sư đã lưu', emptyState('warning', 'Không thể tải gia sư', loadError, '<button type="button" class="text-button" data-action="refresh">Thử lại</button>'));
    const favorites = context.getFavorites();
    const records = context.getListings().filter(tutor => favorites.has(tutor.id));
    show('saved', 'Gia sư đã lưu', records.length ? `<div class="tutor-grid">${records.map(tutor => context.card(tutor, favorites)).join('')}</div>` : emptyState('heart', 'Chưa lưu gia sư nào', 'Chọn biểu tượng trái tim trên hồ sơ để xem lại sau.'), { wide: records.length > 1 });
  }

  function subjects() {
    const config = context.getConfig();
    if (!config) {
      const { loadError } = context.getCatalogState();
      return show('subjects', 'Tất cả môn học', loadError
        ? emptyState('warning', 'Không thể tải môn học', loadError, '<button class="text-button" type="button" data-action="refresh">Thử lại</button>')
        : '<p class="loading" role="status">Đang tải môn học…</p>');
    }
    show('subjects', 'Tất cả môn học', `<div class="tags subject-dialog">${config.subjects.map(name => button(escape(name), 'choose-subject', { id: name })).join('')}</div>`);
  }

  function area(required = false, message = '') {
    const label = required ? 'Nhập khu vực của bạn' : 'Chọn khu vực';
    areaMatches = [];
    show('area', label, `${message ? note(message, 'warn') : ''}<form class="form" data-form="area">
      ${field('Tỉnh / Thành phố hoặc Quận / Huyện', input('query', '', 'type="search" placeholder="Ví dụ: Quận 3, TP. Hồ Chí Minh" maxlength="100" required'))}
      ${error}<button type="submit" class="button button-primary">Tìm khu vực</button></form>
      <div class="area-results" aria-live="polite"></div>
      ${required ? '' : `<div class="form-actions">${context.getAccount()?.role === 'admin' ? button('Toàn quốc', 'nationwide', { icon: 'map' }) : ''}${button('Dùng vị trí của tôi', 'gps', { icon: 'locate' })}</div>`}
      <p class="attribution">Địa danh từ <a href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames</a></p>`);
    dialog.querySelector('[name="query"]').focus();
  }

  async function searchArea(queryValue) {
    const request = revision;
    const matches = await api(`/areas?q=${encodeURIComponent(queryValue)}`);
    if (revision !== request) return;
    areaMatches = matches;
    const target = dialog.querySelector('.area-results');
    target.innerHTML = matches.length ? `<p class="results-label">Chọn một kết quả</p>${matches.map(place => `<button type="button" class="area-option" data-dialog="choose-area" data-value="${place.id}">${icon('pin')}<span><strong>${escape(place.name)}</strong>${place.city !== place.name ? `<small>${escape(place.city)}</small>` : ''}</span>${icon('check')}</button>`).join('')}` : '<p class="loading">Không tìm thấy địa danh. Hãy thử tên khác hoặc thêm tên tỉnh sau dấu phẩy.</p>';
    if (matches.length) target.querySelector('button').focus();
  }

  function history(me) {
    if (!me.requests.length) return '';
    const labels = context.getConfig()?.fieldLabels ?? {};
    return `<section class="request-history"><h3>Lịch sử yêu cầu</h3>${me.requests.map(record => `<article class="history-item"><div><strong>${requestKinds[record.kind]}</strong><span class="status ${record.status}">${statusLabel[record.status]}</span></div><small>${formatDate(record.createdAt)}</small>${record.fields.length ? `<ul>${record.fields.map(key => `<li>${escape(labels[key])}</li>`).join('')}</ul>` : ''}${record.note ? `<p>${escape(record.note)}</p>` : ''}</article>`).join('')}</section>`;
  }

  async function work() {
    const me = context.getAccount();
    if (!me) return auth(false, work);
    if (me.role === 'admin') return reviews();

    const pending = me.requests.find(record => record.status === 'pending');
    const wait = me.blockedUntil > Date.now();
    const title = me.role === 'user' ? 'Trở thành gia sư' : 'Quản lý gia sư';
    let content = '';
    if (pending) {
      const explanation = { apply: 'Hồ sơ sẽ hiển thị sau khi được duyệt.', location: 'Bản đồ vẫn dùng vị trí đã duyệt.', resign: 'Hồ sơ hiện gắn nhãn Đã ngừng hoạt động và các cuộc trò chuyện tạm khóa gửi/nhận tin nhắn mới.' };
      content += note(`${requestKinds[pending.kind]} đang chờ Admin duyệt. ${explanation[pending.kind]}`);
    }
    if (wait) content += note(`Bạn có thể nộp lại hồ sơ từ ${formatDate(me.blockedUntil)}. Xem các mục cần bổ sung trong lịch sử.`, 'warn');
    if (me.role === 'user' && !pending && !wait) {
      content += `<p class="loading">Gửi thông tin giảng dạy, bằng cấp và ghim vị trí để Admin xét duyệt hồ sơ.</p><div class="form-actions">${button('Điền hồ sơ gia sư', 'request', { id: 'apply', style: 'button-primary', icon: 'cap' })}</div>`;
    }

    if (me.role === 'tutor') {
      let walletHtml = '';
      try {
        const w = await api('/payments/wallet');
        const txs = w.transactions?.length
          ? w.transactions.slice(0, 6).map(tx => `<article class="history-item"><div><strong>${escape(walletTxLabels[tx.type] || tx.type)}</strong><span>${tx.amount >= 0 ? '+' : ''}${money(tx.amount)}</span></div><small>${formatDate(tx.createdAt)}</small>${tx.note ? `<p>${escape(tx.note)}</p>` : ''}</article>`).join('')
          : '<p class="loading">Chưa có biến động ví.</p>';
        walletHtml = `<section class="request-history"><h3>${icon('wallet')} Ví gia sư &amp; Escrow</h3>
          <div class="wallet-summary"><div><span>Số dư khả dụng</span><strong>${money(w.availableBalance)}</strong></div><div><span>Đang tạm giữ (Escrow)</span><strong>${money(w.escrowBalance)}</strong></div><div><span>Chờ duyệt rút</span><strong>${money(w.pendingWithdrawalBalance)}</strong></div></div>
          <div class="form-actions">${button('Quản lý ví & Rút tiền', 'my-wallet', { style: 'button-primary', icon: 'wallet' })}</div>
          ${txs}</section>`;
      } catch { /* ignore */ }

      content += `<div class="work-listing"><h3>${escape(me.listing?.title)}</h3><p>${icon('pin')} ${escape(me.listing?.district)}, ${escape(me.listing?.city)} · ${me.listing?.students ?? 0} học viên đang học</p><div class="form-actions">${pending?.kind !== 'resign' ? button('Sửa tin đăng', 'request', { id: 'edit' }) : ''}${!pending && !wait ? button('Đổi vị trí', 'request', { id: 'location', icon: 'pin' }) : ''}${button('Lớp học của tôi', 'my-classes', { icon: 'credit-card' })}${!pending ? button('Ngừng làm gia sư', 'request', { id: 'resign', style: 'button-danger' }) : ''}</div></div>${walletHtml}`;
    }

    show('work', title, `${content}${history(me)}`, { wide: me.role === 'tutor' });
  }

  function enroll(id) {
    show('enroll', 'Xác nhận tham gia khóa học', `<form class="form" data-form="enroll" data-id="${escape(id)}"><p>${attendancePolicyText}</p>${policyCheckbox()}${error}<button type="submit" class="button button-primary">Đồng ý tham gia &amp; Thanh toán</button></form>`);
  }

  async function myClasses() {
    const me = context.getAccount();
    if (!me) return auth(false, myClasses);
    const reqId = show('my-classes', 'Lớp học & Thanh toán', '<p class="loading">Đang tải danh sách lớp học…</p>', { wide: true });
    try {
      const classes = await api('/classes');
      if (revision !== reqId) return;
      const isLearner = me.role === 'user';
      const body = classes.length
        ? `<div class="review-list">${classes.map(c => {
            let btns = '';
            if (c.status === 'pending' && isLearner) {
              btns = `<button type="button" class="button button-primary" data-dialog="cls-confirm-pay" data-value="${escape(c.id)}">Xác nhận &amp; Thanh toán</button>`;
            } else if (c.status === 'awaiting_payment' && isLearner) {
              btns = `<button type="button" class="button button-primary" data-dialog="cls-pay" data-value="${escape(c.id)}">Chuyển khoản &amp; OCR</button>`;
            } else if (c.status === 'active') {
              const myDone = isLearner ? c.learnerCompleted : c.tutorCompleted;
              if (!myDone && c.readyToComplete) btns = `<button type="button" class="button button-primary" data-dialog="cls-complete" data-value="${escape(c.id)}">Xác nhận hoàn thành</button>`;
            }
            return `<article class="review-item">
              <div>
                <h3>${escape(c.title)} · ${money(c.totalAmount)}</h3>
                <p>${escape(c.subject)} · ${c.totalSessions} buổi · Đối tác: ${escape(isLearner ? c.tutorName : c.learnerName)}</p>
                <p>${c.summary?.confirmed || 0}/${c.totalSessions} buổi đã xác minh · ${c.summary?.disputed || 0} có vấn đề</p><p>Trạng thái lớp: <strong>${c.disputeStatus === 'open' ? 'Đang xử lý yêu cầu hủy' : escape(classStatuses[c.status] || c.status)}</strong>${c.paymentStatus ? ` · Thanh toán: <strong>${escape(paymentStatuses[c.paymentStatus] || c.paymentStatus)}</strong>` : ''}</p>
              </div>
              <div class="form-actions">${button('Lịch học & điểm danh', 'attendance', { id: c.id })}${button('Mở chat', 'open-conv', { id: c.conversationId })}${btns}</div>
            </article>`;
          }).join('')}</div>`
        : emptyState('cap', 'Chưa có lớp học nào', 'Trao đổi trong khung chat với gia sư/học viên để tạo và xác nhận lớp học.');
      show('my-classes', 'Lớp học & Thanh toán', body, { wide: true });
    } catch (problem) {
      if (revision === reqId) show('my-classes', 'Lớp học & Thanh toán', note(problem.message, 'warn'));
    }
  }

  function listingFields(value = {}) {
    const options = context.getConfig()?.subjects ?? [];
    return `<div class="form-grid">
      <div class="full">${field('Tiêu đề tin đăng', input('title', value.title, 'required minlength="6" maxlength="110" placeholder="Ví dụ: Gia sư Toán THCS và THPT"'))}</div>
      <fieldset class="check-list full"><legend>Môn nhận dạy</legend><div>${options.map(subject => `<label><input type="checkbox" name="subjects" value="${escape(subject)}"${value.subjects?.includes(subject) ? ' checked' : ''}> ${escape(subject)}</label>`).join('')}</div></fieldset>
      ${field('Hình thức dạy', `<select name="mode" required><option value="">Chọn hình thức</option>${Object.entries(modes).map(([key, label]) => `<option value="${key}" ${value.mode === key ? 'selected' : ''}>${label}</option>`).join('')}</select>`)}
      ${field('Học phí (đ/giờ)', input('rate', value.rate, 'type="number" min="1000" max="10000000" required'))}
      ${field('Trình độ / bằng cấp', input('qualification', value.qualification, 'required minlength="2" maxlength="160"'))}
      ${field('Số năm kinh nghiệm', input('experience', value.experience, 'type="number" min="0" max="80" required'))}
      <div class="full">${field('Giới thiệu', `<textarea name="bio" required minlength="12" maxlength="1500" rows="3">${escape(value.bio)}</textarea>`)}</div>
    </div>`;
  }

  async function requestForm(type) {
    const me = context.getAccount();
    if (!me) return auth(false, work);
    if (type === 'resign') {
      show('request', 'Ngừng làm gia sư', `<form class="form" data-form="request" data-kind="resign">${note('Yêu cầu bắt buộc: bạn phải hoàn tất toàn bộ khóa học đang nhận và rút hết toàn bộ số dư ví về 0đ trước khi xin ngừng làm gia sư. Khi chờ duyệt, tin nhắn tạm khóa và hồ sơ gắn nhãn Đã ngừng hoạt động.', 'warn')}${field('Lý do (không bắt buộc)', '<textarea name="reason" maxlength="500" rows="3"></textarea>')}${error}<div class="form-actions split">${button('Quay lại', 'work')}<button type="submit" class="button button-danger">Gửi yêu cầu ngừng dạy</button></div></form>`);
      return;
    }
    const title = type === 'edit' ? 'Sửa tin đăng' : requestKinds[type];
    const request = show('request', title, '<p class="loading" role="status">Đang tải biểu mẫu…</p>', { wide: true });
    try {
      const cities = type === 'edit' ? [] : await api('/areas');
      if (request !== revision) return;
      const recent = me.requests.find(record => record.kind === type && record.status === 'rejected');
      const location = recent?.payload ?? me.listing ?? {};
      const city = cities.find(item => item.city === (location.city ?? context.getArea().city)) ?? cities[0];
      const viaMap = type === 'edit' ? '' : `<section class="location-fields"><h3>Vị trí dạy</h3><p>Vị trí đã duyệt sẽ được hiển thị công khai. Chọn điểm dạy hoặc điểm hẹn trên bản đồ.</p><div class="form-grid">
        ${field('Tỉnh / Thành phố', `<select name="city" required>${cities.map(item => `<option value="${escape(item.name)}" ${item.id === city.id ? 'selected' : ''}>${escape(item.name)}</option>`).join('')}</select>`)}
        ${field('Quận / Huyện hoặc khu vực', input('district', location.district, 'maxlength="100" placeholder="Ví dụ: Quận 3" required'))}</div>
        <div id="location-map" class="location-map" aria-label="Nhấp vào bản đồ để đặt ghim" role="region"></div>
        <div class="form-grid">${field('Vĩ độ', input('lat', location.lat, 'type="number" min="-90" max="90" step="any" required'))}${field('Kinh độ', input('lng', location.lng, 'type="number" min="-180" max="180" step="any" required'))}</div></section>`;
      show('request', title, `<form class="form" data-form="request" data-kind="${type}">
        ${type === 'location' ? note('Bản đồ sẽ giữ vị trí hiện tại đến khi Admin duyệt thay đổi.') : listingFields(type === 'edit' ? me.listing : recent?.payload)}
        ${viaMap}${error}<div class="form-actions split">${button('Quay lại', 'work')}<button type="submit" class="button button-primary">${type === 'edit' ? 'Lưu tin đăng' : 'Gửi Admin duyệt'}</button></div></form>`, { wide: true });
      if (city) {
        const form = dialog.querySelector('form');
        const latitude = form.elements.lat;
        const longitude = form.elements.lng;
        picker = createLocationPicker(dialog.querySelector('#location-map'), context.getConfig().tileUrl, city, location, ({ lat, lng }) => {
          latitude.value = lat.toFixed(6);
          longitude.value = lng.toFixed(6);
        });
        form.elements.city.addEventListener('change', event => {
          latitude.value = '';
          longitude.value = '';
          picker?.center(cities.find(item => item.city === event.target.value));
        });
        for (const coordinate of [latitude, longitude]) coordinate.addEventListener('change', () => {
          if (latitude.value && longitude.value && latitude.validity.valid && longitude.validity.valid) picker?.pin(latitude.valueAsNumber, longitude.valueAsNumber);
        });
      }
    } catch (problem) { if (request === revision) show('request', title, note(problem.message, 'warn') + button('Thử tải lại biểu mẫu', 'request', { id: type })); }
  }

  async function reviews(quiet = false) {
    if (context.getAccount()?.role !== 'admin') return;
    const request = quiet ? revision : show('reviews', 'Quản trị hệ thống EduV', '<p class="loading" role="status">Đang tải dữ liệu quản trị…</p>', { wide: true });
    try {
      const [records, payData, withdrawals, attendanceQueue] = await Promise.all([
        api('/admin/requests'),
        api('/admin/payments'),
        api('/admin/withdrawals'),
        api('/admin/attendance'),
      ]);
      if (revision !== request) return;
      reviewRecords = records;
      const pendingReq = records.filter(record => record.status === 'pending').length;
      const pendingWd = withdrawals.filter(w => w.status === 'pending').length;

      const tabsHtml = `<div class="admin-tabs">
        <button type="button" class="filter ${adminTab === 'attendance' ? 'selected' : ''}" data-dialog="admin-tab" data-value="attendance">Điểm danh &amp; yêu cầu hủy (${attendanceQueue.length})</button>
        <button type="button" class="filter ${adminTab === 'requests' ? 'selected' : ''}" data-dialog="admin-tab" data-value="requests">Yêu cầu kiểm duyệt (${pendingReq})</button>
        <button type="button" class="filter ${adminTab === 'payments' ? 'selected' : ''}" data-dialog="admin-tab" data-value="payments">Thanh toán &amp; Escrow (${payData.summary.heldEscrowCount})</button>
        <button type="button" class="filter ${adminTab === 'withdrawals' ? 'selected' : ''}" data-dialog="admin-tab" data-value="withdrawals">Yêu cầu rút tiền (${pendingWd})</button>
      </div>`;

      let tabBody = '';
      if (adminTab === 'attendance') {
        tabBody = attendanceQueue.length ? `<div class="review-list">${attendanceQueue.map(c => `<article class="review-item"><div><h3>${escape(c.title)}</h3><p>${c.confirmed}/${c.total} đã xác minh · ${c.disputed} có vấn đề · ${c.overdue} quá hạn</p><p>${c.disputeStatus === 'open' ? 'Đang xử lý yêu cầu hủy · tiền được khóa' : 'Cần đối chiếu buổi học'}</p></div>${button('Xem hồ sơ & xử lý', 'attendance', { id: c.classId })}</article>`).join('')}</div>` : emptyState('check', 'Chưa có hồ sơ cần xử lý', 'Các buổi quá hạn, có vấn đề hoặc yêu cầu hủy sẽ xuất hiện tại đây.');
      } else if (adminTab === 'requests') {
        const empty = emptyState('shield', 'Chưa có yêu cầu', 'Hồ sơ gia sư, thay đổi vị trí và yêu cầu ngừng dạy sẽ xuất hiện ở đây.');
        tabBody = records.length
          ? `<div class="review-list">${records.map(record => `<article class="review-item"><div><h3>${escape(record.name)}</h3><p>${requestKinds[record.kind]} · ${formatDate(record.createdAt)}</p></div><span class="status ${record.status}">${statusLabel[record.status]}</span>${button(record.status === 'pending' ? 'Xem và duyệt' : 'Xem chi tiết', 'review-detail', { id: record.id })}</article>`).join('')}</div>`
          : empty;
      } else if (adminTab === 'payments') {
        const s = payData.summary;
        const summaryHtml = `<div class="profile-stats">
          <div><span>Đang giữ Escrow</span><strong>${money(s.heldEscrowAmount)}</strong></div>
          <div><span>Đã tất toán gia sư</span><strong>${money(s.releasedAmount)}</strong></div>
          <div><span>Đã hoàn tiền</span><strong>${money(s.refundedAmount)}</strong></div>
          <div><span>Phí sàn đã ghi nhận</span><strong>${money(s.platformFeeTotal)}</strong></div>
        </div>`;
        const rowsHtml = payData.payments.length
          ? `<div class="review-list">${payData.payments.map(p => `<article class="review-item">
              <div>
                <h3>${escape(p.orderCode)} · ${money(p.amount)}</h3>
                <p>${escape(p.classTitle)} · HV: ${escape(p.payerName)} → GS: ${escape(p.tutorName)}</p>
                <p>Phí dự kiến cả khóa: ${money(p.platformFee)} · Dự kiến gia sư cả khóa: ${money(p.tutorNetAmount)} · ${formatDate(p.createdAt)}</p>
                ${p.disputeReason ? `<p class="notice warn">${icon('warning')} Tranh chấp/Hủy: ${escape(p.disputeReason)}</p>` : ''}
              </div>
              <span class="status ${p.status === 'released' ? 'approved' : p.status === 'refunded' || p.status === 'failed' ? 'rejected' : 'pending'}">${escape(paymentStatuses[p.status] || p.status)}</span>
              ${p.settlement ? `<p>Đã chia: GS ${money(p.settlement.tutorAmount)} · Hoàn về ví HV ${money(p.settlement.refundAmount)} · Phí ${money(p.settlement.feeAmount)}</p>` : ''}
              <div class="form-actions">${button('Xem hồ sơ & xử lý', 'attendance', { id: p.confirmationId })}</div>
            </article>`).join('')}</div>`
          : emptyState('credit-card', 'Chưa có giao dịch thanh toán', 'Các giao dịch Techcombank OCR & Escrow sẽ hiển thị tại đây.');
        tabBody = summaryHtml + rowsHtml;
      } else {
        tabBody = withdrawals.length
          ? `<div class="review-list">${withdrawals.map(w => `<article class="review-item">
              <div>
                <h3>${escape(w.accountName)} · ${money(w.amount)}</h3>
                <p>${escape(w.bankName)} · STK: <strong>${escape(w.bankAccountNo)}</strong> · ${escape(w.bankAccountHolder)}</p>
                <p>${escape(w.accountEmail)} · ${formatDate(w.createdAt)}</p>
              </div>
              <span class="status ${w.status}">${statusLabel[w.status] || w.status}</span>
              ${w.status === 'pending' ? `<div class="form-actions"><button type="button" class="button button-primary" data-dialog="admin-review-wd" data-value="${escape(w.id)}:approved">Duyệt chuyển</button><button type="button" class="button button-danger" data-dialog="admin-review-wd" data-value="${escape(w.id)}:rejected">Từ chối</button></div>` : ''}
            </article>`).join('')}</div>`
          : emptyState('wallet', 'Chưa có yêu cầu rút tiền', 'Các yêu cầu rút tiền từ ví gia sư/học viên sẽ hiển thị tại đây.');
      }

      show('reviews', 'Quản trị hệ thống EduV', `${tabsHtml}${tabBody}`, { wide: true, description: `${pendingReq} yêu cầu duyệt · ${payData.summary.totalCount} giao dịch · ${pendingWd} yêu cầu rút tiền` });
    } catch (problem) {
      if (request === revision) show('reviews', 'Quản trị hệ thống EduV', note(problem.message, 'warn') + button('Thử tải lại', 'reviews'));
    }
  }

  function reviewDetail(id) {
    const record = reviewRecords.find(item => item.id === id);
    if (!record) return reviews();
    const labels = context.getConfig().fieldLabels;
    const allowed = context.getConfig().reviewFields[record.kind];
    const payload = record.payload;
    const values = { ...payload, subjects: payload.subjects?.join(', '), mode: modes[payload.mode], rate: payload.rate ? `${money(payload.rate)} / giờ` : '', coordinates: `${payload.lat}, ${payload.lng}` };
    const coordinates = `https://www.openstreetmap.org/?mlat=${payload.lat}&amp;mlon=${payload.lng}#map=16/${payload.lat}/${payload.lng}`;
    const details = record.kind === 'resign' ? `<p class="loading">${escape(payload.reason || 'Gia sư chưa nhập lý do.')}</p>` : `<dl class="review-details">${allowed.map(key => `<div><dt>${escape(labels[key])}</dt><dd>${key === 'coordinates' ? `<a href="${coordinates}" target="_blank" rel="noreferrer">${escape(values[key])} · Xem trên bản đồ</a>` : escape(values[key])}</dd></div>`).join('')}</dl>`;
    const form = record.status === 'pending' ? `<form class="form" data-form="review" data-id="${escape(id)}"><p>${icon('warning')} Khi từ chối hồ sơ hoặc vị trí, tài khoản phải chờ 24 giờ để nộp lại.</p>
      ${allowed.length ? `<fieldset class="check-list"><legend>Đánh dấu mục cần bổ sung nếu từ chối</legend><div>${allowed.map(key => `<label><input type="checkbox" name="fields" value="${key}"> ${escape(labels[key])}</label>`).join('')}</div></fieldset>` : ''}
      ${field('Ghi chú phản hồi', '<textarea name="note" rows="2" maxlength="600" placeholder="Giải thích phần cần bổ sung hoặc chỉnh sửa"></textarea>')}${error}<div class="form-actions split">${button('Quay lại', 'reviews')}<div class="form-actions"><button type="submit" name="decision" value="rejected" class="button button-danger">Từ chối</button><button type="submit" name="decision" value="approved" class="button button-primary">Phê duyệt</button></div></div></form>` : `<div class="form-actions split">${button('Quay lại', 'reviews')}<span class="status ${record.status}">${statusLabel[record.status]}</span></div>${record.fields.length ? `<p class="loading">Mục cần bổ sung · ${record.fields.map(key => escape(labels[key])).join(', ')}</p>` : ''}${record.note ? note(record.note) : ''}`;
    show('review-detail', requestKinds[record.kind], `${details}${form}`, { wide: true, description: `${record.name} · ${record.email}` });
  }

  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    picker?.remove();
    picker = null;
    kind = '';
    document.body.append(toast);
    if (opener && !opener.isConnected) {
      const selector = controlSelector(opener);
      (selector && document.querySelector(selector) || document.getElementById('explore-title')).focus({ preventScroll: true });
    }
    opener = null;
    revision++;
  });

  dialog.addEventListener('click', async event => {
    const clicked = event.target.closest('[data-dialog]');
    if (!clicked) return;
    const { dialog: action, value } = clicked.dataset;
    const pending = ['logout', 'chat-start', 'demo', 'cls-confirm-pay', 'cls-pay', 'cls-complete', 'admin-resolve-pay', 'admin-review-wd'].includes(action);
    if (pending) {
      clicked.disabled = true;
      clicked.setAttribute('aria-busy', 'true');
    }
    try {
      if (action === 'close') close();
      if (action === 'detail-retry') detail(value);
      if (action === 'auth-switch') auth(value === 'register');
      if (action === 'demo') {
        const me = await api('/auth/demo', { role: value });
        setToken(me.token);
        const next = authNext;
        authNext = null;
        context.onAccount(me);
        context.toast(`Đã đăng nhập nhanh (${roles[me.role]}).`);
        close();
        if (next) await next();
      }
      if (action === 'logout') {
        await api('/auth/logout', {}).catch(() => {});
        clearToken();
        context.onAccount(null);
        close();
        context.toast('Đã đăng xuất.');
      }
      if (action === 'work') work();
      if (action === 'my-classes') myClasses();
      if (action === 'my-wallet') myWallet();
      if (action === 'delete-bank-account') {
        await api(`/bank-accounts/${encodeURIComponent(value)}`, undefined, 'DELETE');
        await myWallet();
        context.toast('Đã xóa tài khoản ngân hàng.');
      }
      if (action === 'request') requestForm(value);
      if (action === 'reviews') reviews();
      if (action === 'admin-tab') { adminTab = value; reviews(); }
      if (action === 'review-detail') reviewDetail(value);
      if (action === 'gps') context.locate();
      if (action === 'nationwide' && context.getAccount()?.role === 'admin') { context.showNationwide(); close(); }
      if (action === 'choose-subject') { close(); context.setSubject(value); }
      if (action === 'choose-area') {
        const place = areaMatches.find(item => item.id === Number(value));
        if (place) { context.setArea(place); close(); }
      }
      if (action === 'chat-start') {
        close();
        await context.startChat(value);
      }
      if (action === 'open-conv') {
        close();
        await context.openInbox(value);
      }
      if (action === 'cls-confirm-pay') enroll(value);
      if (action === 'attendance') await attendance.open(value);
      if (action === 'cls-pay') {
        await context.launchPayment(value);
      }
      if (action === 'cls-complete') await attendance.open(value);
      if (action === 'admin-review-wd') {
        const [wdId, decision] = value.split(':');
        await api(`/admin/withdrawals/${encodeURIComponent(wdId)}/review`, { decision });
        context.toast(decision === 'approved' ? 'Đã duyệt chuyển khoản rút tiền.' : 'Đã từ chối và hoàn số dư về ví.');
        await reviews(true);
      }
    } catch (problem) { context.toast(problem.message); }
    finally {
      if (pending) {
        clicked.disabled = false;
        clicked.removeAttribute('aria-busy');
      }
    }
  });

  dialog.addEventListener('submit', event => {
    const form = event.target;
    const action = form.dataset.form;
    if (!action) return;
    event.preventDefault();
    const values = new FormData(form);
    const data = Object.fromEntries(values);
    doing(form, event.submitter, async () => {
      if (action === 'login' || action === 'register') {
        const me = await api(`/auth/${action}`, data);
        setToken(me.token);
        const next = authNext;
        authNext = null;
        context.onAccount(me);
        context.toast(action === 'login' ? 'Đã đăng nhập.' : 'Đã tạo tài khoản.');
        close();
        if (next) await next();
      }
      if (action === 'enroll') {
        await api(`/classes/${encodeURIComponent(form.dataset.id)}/confirm`, { policyAccepted: true });
        await context.launchPayment(form.dataset.id);
      }
      if (action === 'area') await searchArea(data.query);
      if (action === 'request') {
        const type = form.dataset.kind;
        data.subjects = values.getAll('subjects');
        if (type === 'edit') await api('/my-listing', data, 'PUT');
        else await api('/requests', { ...data, kind: type });
        await context.refreshAccount();
        work();
        context.toast(type === 'edit' ? 'Đã lưu tin đăng.' : 'Đã gửi yêu cầu cho Admin.');
      }
      if (action === 'review') {
        await api(`/admin/requests/${encodeURIComponent(form.dataset.id)}/review`, {
          note: data.note,
          decision: event.submitter.value,
          fields: values.getAll('fields'),
        });
        await reviews();
        context.toast('Đã lưu kết quả duyệt.');
      }
      if (action === 'verify-ocr') {
        const orderCode = form.dataset.orderCode;
        const fd = new FormData();
        const demoText = currentBankPayment?.demoReceiptText || '';
        fd.append('ocrText', demoText);
        if (!demoText.trim()) fd.append('useDemoReceipt', 'true');
        await api(`/payments/${encodeURIComponent(orderCode)}/verify-ocr`, fd, 'POST');
        close();
        context.toast('Xác nhận thanh toán Demo thành công! Tiền đã vào Escrow và lớp học đã kích hoạt.');
        context.onPaymentVerified?.();
      }
      if (action === 'add-bank-account') {
        await api('/bank-accounts', {
          bankName: data.bankName,
          accountNo: data.accountNo,
          accountHolder: data.accountHolder,
        });
        await myWallet();
        context.toast('Đã lưu tài khoản ngân hàng (Chưa xác minh).');
      }
      if (action === 'withdraw') {
        await api('/wallet/withdraw', {
          amount: Number(data.amount),
          bankAccountId: data.bankAccountId,
        });
        await context.refreshAccount();
        await myWallet();
        context.toast('Đã gửi yêu cầu rút tiền cho Quản trị viên.');
      }
    });
  });

  function refresh(target) {
    if (!dialog.open) return;
    if (kind === 'attendance' && ['classes', 'payments'].includes(target)) attendance.markChanged();
    if (kind === 'work' && target === 'account') work();
    if (kind === 'account' && target === 'account') account();
    if (kind === 'wallet' && (target === 'wallet' || target === 'account')) myWallet();
    if (kind === 'reviews' && (target === 'reviews' || target === 'payments' || target === 'withdrawals')) reviews(true);
    if (kind === 'my-classes' && (target === 'classes' || target === 'payments')) myClasses();
    if (kind === 'saved' && target === 'saved') saved();
    if (kind === 'subjects' && target === 'config') subjects();
    if (kind === 'detail' && target === 'saved') {
      const trigger = dialog.querySelector('[data-detail-favorite]');
      if (trigger) {
        const isSaved = context.getFavorites().has(trigger.dataset.id);
        trigger.innerHTML = `${icon('heart')}${isSaved ? 'Đã lưu' : 'Lưu hồ sơ'}`;
        trigger.setAttribute('aria-pressed', isSaved);
      }
    }
  }

  return { current: () => kind, close, auth, account, bankPayment, myWallet, detail, saved, subjects, area, work, myClasses, enroll, attendance: attendance.open, refresh };
}
