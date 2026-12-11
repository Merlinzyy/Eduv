import { api, escape, formatDate, money } from './ui.js';

export const attendancePolicyText = 'Mỗi buổi cần xác nhận từ học viên và gia sư sau giờ kết thúc. Phản hồi trong 48 giờ, nhắc sau 24 giờ; im lặng không được tính là đồng ý. Tiền tiếp tục được giữ đến khi tất toán. Khi hủy, Admin đối chiếu số buổi và bằng chứng; phần chưa học được hoàn về ví, phí sàn chỉ tính trên học phí được công nhận. Không tự động phạt vắng học/hủy sát giờ. Xác nhận đã học không làm mất quyền phản ánh chất lượng.';
export const policyCheckbox = () => `<label class="attendance-consent"><input type="checkbox" name="policyAccepted" required> <span>Tôi đã đọc và đồng ý chính sách điểm danh, xử lý hủy và hoàn tiền nêu trên.</span></label>`;
const statuses = { unscheduled: 'Chưa có lịch', scheduled: 'Đã thống nhất lịch', awaiting: 'Chờ xác minh', confirmed: 'Đã xác minh', not_held: 'Chưa học / đã hoãn', disputed: 'Cần xử lý vấn đề' };
const outcomes = { completed: 'Đã học đủ buổi', not_held: 'Chưa học / đã hoãn', issue: 'Có vấn đề' };
const eventNames = { legacy_dispute_migrated: 'Ghi nhận lại yêu cầu hủy trước đây', policy_accepted: 'Chấp nhận chính sách', schedule_proposed: 'Đề nghị lịch', schedule_accepted: 'Đồng ý lịch', schedule_rejected: 'Từ chối lịch', attested: 'Xác nhận buổi học', issue_reported: 'Báo vấn đề bổ sung', admin_session_decision: 'Admin quyết định buổi học', cancellation_requested: 'Yêu cầu hủy', dispute_response: 'Phản hồi yêu cầu hủy', settlement: 'Phân chia học phí', course_continued: 'Admin cho tiếp tục khóa' };
const error = '<p class="form-error" role="alert" tabindex="-1" hidden></p>';
const field = (label, html) => `<label class="field"><span>${label}</span>${html}</label>`;
const reasonInput = (name = 'reason', min = 3, max = 1000) => `<textarea name="${name}" minlength="${min}" maxlength="${max}" rows="3" required></textarea>`;
const evidenceInput = () => field('Bằng chứng (tối đa 10 ảnh/tài liệu, tổng dưới 10MB; không hỗ trợ video)', '<input name="evidence" type="file" multiple>');
const actionButton = (action, label, id = '') => `<button class="button button-quiet" type="button" data-attendance-action="${action}" data-id="${escape(id)}">${label}</button>`;
const dateInput = () => '<input type="datetime-local" step="60" required>';

export function createAttendancePanel({ dialog, show, doing, getAccount, getKind, toast, changed }) {
  let currentId = '';
  let currentData = null;
  let requestSequence = 0;
  const who = id => !id ? 'Chưa xác định người gửi' : id === currentData?.class.tutorId ? 'Gia sư' : id === currentData?.class.learnerId ? 'Học viên' : 'Admin';
  const form = (type, contents, sessionId = '') => `<form class="form attendance-form" data-attendance-form="${type}" data-session-id="${escape(sessionId)}" data-schedule-version="${currentData?.sessions.find(s => s.id === sessionId)?.version ?? 0}">${contents}${error}<button type="submit" class="button button-primary">${type === 'settle' ? 'Xác nhận phân chia học phí' : 'Gửi xác nhận'}</button></form>`;
  const evidenceLinks = ids => (ids || []).map(id => { const item = currentData?.evidence.find(e => e.id === id); return item ? `<span class="attendance-evidence">${item.url ? `<a href="${escape(item.url)}" target="_blank" rel="noopener">${escape(item.name || 'Xem bằng chứng')}</a>` : escape(item.body)}</span>` : ''; }).join('');
  const range = (start, end) => start ? `${formatDate(start)} – ${formatDate(end)}` : 'Chưa có lịch cụ thể';

  function sessionCard(s, data, admin, accepted, frozen) {
    const cls = data.class;
    const me = getAccount().id;
    const active = cls.status === 'active';
    const mine = s.attestations.find(a => a.accountId === me);
    const ended = s.endsAt && s.endsAt <= Date.now();
    let actions = '';
    if (s.proposedSchedule) {
      const p = s.proposedSchedule;
      actions += `<div class="notice">${escape(who(s.proposedBy))} đề nghị: ${escape(range(p.startsAt, p.endsAt))} · ${p.mode === 'online' ? 'Online' : 'Trực tiếp'}${p.reason ? ` · ${escape(p.reason)}` : ''}</div>`;
      if (!admin && active && !frozen && s.proposedBy !== me) actions += `${actionButton('accept-schedule', 'Đồng ý lịch', s.id)} ${actionButton('reject-schedule', 'Từ chối lịch', s.id)}`;
    } else if (!admin && active && accepted && !frozen && ((!s.attestations.length && s.adminOutcome !== 'confirmed') || s.status === 'not_held')) {
      actions += `<details><summary>${s.startsAt ? 'Đề nghị đổi lịch / học bù' : 'Đề nghị lịch buổi học'}</summary>${form('schedule', `<div class="form-grid">${field('Bắt đầu (giờ Việt Nam, UTC+7)', dateInput().replace('type="datetime-local"', 'name="startsAt" type="datetime-local"'))}${field('Kết thúc (giờ Việt Nam, UTC+7)', dateInput().replace('type="datetime-local"', 'name="endsAt" type="datetime-local"'))}${field('Hình thức', '<select name="mode"><option value="online">Online</option><option value="offline">Trực tiếp</option></select>')}</div>${field('Lý do / nội dung lịch học', `<textarea name="reason" rows="2" maxlength="500" ${s.startsAt ? 'required' : ''}></textarea>`)}`, s.id)}</details>`;
    }
    if (!admin && active && accepted && ended && !s.proposedSchedule && !mine && !s.adminOutcome && (!frozen || s.startsAt < data.disputes.find(d => !d.resolvedAt)?.createdAt)) {
      actions += `<details><summary>Xác nhận kết quả buổi học</summary>${form('attest', `${field('Kết quả của bạn', `<select name="outcome" required><option value="">Chọn kết quả</option>${Object.entries(outcomes).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>`)}${field('Diễn giải (bắt buộc nếu chưa học hoặc có vấn đề)', '<textarea name="reason" maxlength="1000" rows="2"></textarea>')}${evidenceInput()}`, s.id)}</details>`;
    }
    if (!admin && active && ended && !s.proposedSchedule) actions += `<details><summary>Báo vấn đề bổ sung</summary>${form('issue', `${field('Vấn đề cần Admin xem xét', reasonInput())}${evidenceInput()}`, s.id)}</details>`;
    if (admin && active && ended && !s.proposedSchedule) actions += `<details><summary>Admin xác minh buổi học</summary>${form('resolve-session', `${field('Quyết định', '<select name="outcome"><option value="confirmed">Công nhận đã học</option><option value="not_held">Không công nhận đã học</option></select>')}${field('Căn cứ quyết định (lưu vào nhật ký)', reasonInput('reason', 10, 1500))}`, s.id)}</details>`;
    return `<article class="attendance-session"><div class="attendance-session-head"><h3>Buổi ${s.number} · ${money(s.unitPrice)}</h3><span class="status ${s.status === 'confirmed' ? 'approved' : 'pending'}">${escape(statuses[s.status])}${s.adminOutcome ? ' · Admin xác minh' : ''}</span></div>
      <p>${escape(range(s.startsAt, s.endsAt))}${s.startsAt ? ` · ${s.mode === 'online' ? 'Online' : 'Trực tiếp'}` : ''}</p>
      ${s.deadline && ended ? `<p>Hạn phản hồi: ${formatDate(s.deadline)}${s.overdue ? ' · Quá hạn, đang chờ Admin; chưa tự động tính buổi' : ''}</p>` : ''}
      <div class="attendance-reports">${[cls.learnerId, cls.tutorId].map(id => { const a = s.attestations.find(a => a.accountId === id); return `<p><strong>${who(id)}:</strong> ${a ? `${escape(outcomes[a.outcome])} · ${formatDate(a.createdAt)}${a.reason ? `<br>${escape(a.reason)}` : ''}${evidenceLinks(a.evidenceIds)}` : 'Chưa xác nhận'}</p>`; }).join('')}</div>
      ${s.issueReason ? `<p class="notice warn">${escape(s.issueReason)}</p>` : ''}<div class="attendance-session-actions">${actions}</div></article>`;
  }

  function render(data) {
    const cls = data.class;
    const admin = getAccount().role === 'admin';
    const frozen = cls.disputeStatus === 'open';
    const accepted = cls.tutorPolicyAccepted && cls.learnerPolicyAccepted;
    const mineAccepted = getAccount().id === cls.tutorId ? cls.tutorPolicyAccepted : cls.learnerPolicyAccepted;
    const active = cls.status === 'active';
    const alreadyCompleted = getAccount().id === cls.tutorId ? cls.tutorCompleted : cls.learnerCompleted;
    const summary = data.summary;
    let body = `<p class="attendance-updates" hidden>Có cập nhật mới. ${actionButton('reload', 'Tải lại hồ sơ')}</p><div class="attendance-summary" role="status"><strong>${summary.confirmed}/${summary.total} buổi đã xác minh</strong><span>${summary.pending} chờ xác minh</span><span>${summary.disputed} có vấn đề</span><span>${summary.overdue} quá hạn</span></div>`;
    if (!cls.policyVersion) body += '<p class="notice">Lớp cũ chưa có đầy đủ hồ sơ điểm danh từng buổi. Các mục trống không có nghĩa buổi học chưa diễn ra; cần hai bên xác nhận hoặc Admin đối chiếu.</p>';
    if (frozen) body += '<p class="notice warn">Đang xử lý yêu cầu hủy. Lịch tương lai tạm dừng; không thể tất toán tự động. Bạn vẫn có thể bổ sung hồ sơ các buổi đã diễn ra.</p>';
    body += `<details class="attendance-policy" ${!accepted ? 'open' : ''}><summary>Chính sách điểm danh &amp; hoàn tiền · v1</summary><p>${attendancePolicyText}</p><p>Gia sư: ${cls.tutorPolicyAccepted ? 'Đã chấp nhận' : 'Chưa chấp nhận'} · Học viên: ${cls.learnerPolicyAccepted ? 'Đã chấp nhận' : 'Chưa chấp nhận'}</p>${!admin && !mineAccepted && ['active', 'pending', 'awaiting_payment'].includes(cls.status) ? form('policy', policyCheckbox()) : ''}</details>`;
    if (data.settlement) body += `<div class="notice">Đã xử lý: gia sư ${money(data.settlement.tutorAmount)} · hoàn về ví học viên ${money(data.settlement.refundAmount)} · phí sàn ${money(data.settlement.feeAmount)}. ${escape(data.settlement.note)} Tiền về ví chưa đồng nghĩa đã chuyển về ngân hàng; xem lịch sử rút tiền.</div>`;
    body += `<div class="attendance-sessions">${data.sessions.map(s => sessionCard(s, data, admin, accepted, frozen)).join('')}</div>`;
    if (data.disputes.length) body += `<section class="attendance-disputes"><h3>Hồ sơ yêu cầu hủy</h3>${data.disputes.map(d => `<article class="attendance-session"><p><strong>${escape(who(d.requestedBy))} · ${formatDate(d.createdAt)}</strong> · ${d.resolvedAt ? 'Đã xử lý' : 'Đang mở'}</p><p>${escape(d.reason)}</p>${evidenceLinks(d.evidenceIds)}${d.sessionIds.length ? `<p>Buổi liên quan: ${d.sessionIds.map(id => data.sessions.find(s => s.id === id)?.number).join(', ')}</p>` : ''}${d.snapshot.migrated ? `<p class="notice">Hồ sơ của yêu cầu cũ được ghi nhận ngày ${formatDate(d.snapshot.capturedAt)}; không phải bản ghi tại thời điểm gửi yêu cầu ban đầu.</p>` : ''}<p>${d.snapshot.migrated ? 'Khi ghi nhận hồ sơ cũ' : 'Tại lúc yêu cầu'}: ${d.snapshot.summary.confirmed}/${d.snapshot.summary.total} buổi đã xác minh · ${d.snapshot.summary.disputed} có vấn đề.</p>${d.responses.map(r => `<blockquote><strong>${who(r.accountId)} · ${formatDate(r.createdAt)}</strong><p>${escape(r.body)}</p>${evidenceLinks(r.evidenceIds)}</blockquote>`).join('')}${d.resolutionNote ? `<p>Quyết định: ${escape(d.resolutionNote)}</p>` : ''}</article>`).join('')}</section>`;
    if (!admin && active && !frozen) body += `<details class="attendance-cancel"><summary>Yêu cầu hủy khóa học</summary>${form('dispute', `${field('Lý do yêu cầu hủy', reasonInput('reason', 3, 400))}<fieldset class="check-list"><legend>Buổi liên quan (nếu có)</legend><div>${data.sessions.map(s => `<label><input type="checkbox" name="sessions" value="${escape(s.id)}"> Buổi ${s.number}</label>`).join('')}</div></fieldset>${evidenceInput()}<p>Gửi yêu cầu sẽ tạm dừng lịch tương lai và khóa tất toán của khóa này để Admin đối chiếu.</p>`)}</details>`;
    if (!admin && active && frozen) body += `<details><summary>Phản hồi yêu cầu hủy / bổ sung bằng chứng</summary>${form('dispute-response', `${field('Ý kiến của bạn', reasonInput('body', 3, 1500))}${evidenceInput()}`)}</details>`;
    if (!admin && active && data.readyToComplete && alreadyCompleted) body += '<p class="notice">Bạn đã xác nhận hoàn thành khóa; đang chờ bên còn lại xác nhận để tất toán.</p>';
    if (!admin && active && data.readyToComplete && !alreadyCompleted) body += form('complete', '<p>Tất cả buổi đã được công nhận. Khi cả hai xác nhận hoàn thành khóa, tiền sẽ được tất toán cho gia sư.</p><label class="attendance-consent"><input name="confirm" type="checkbox" required> Tôi xác nhận hoàn thành khóa học và đồng ý tất toán.</label>');
    if (admin && active && data.payment?.status === 'held_in_escrow') {
      const recognized = summary.confirmed * cls.unitPrice;
      body += `<section class="attendance-settlement"><h3>Phân chia khoản giữ ${money(cls.totalAmount)}</h3><p>Gợi ý từ các buổi đã xác minh: ${money(recognized)}. Admin có thể điều chỉnh theo bằng chứng và phải ghi rõ căn cứ. Phần chưa học không tự động bị tính phạt.</p>${form('settle', `${field('Học phí được công nhận (trước phí sàn)', `<input type="number" name="recognizedAmount" value="${recognized}" min="0" max="${cls.totalAmount}" step="1" required>`)}<p class="attendance-money-preview" role="status"></p>${!accepted ? '<p class="notice warn">Lớp chưa được cả hai chấp nhận chính sách mới. Chỉ có thể hoàn hoặc giải ngân toàn bộ; chưa được chia một phần.</p>' : ''}${field('Căn cứ xử lý và giải thích số tiền', reasonInput('note', 10, 1500))}<label class="attendance-consent"><input type="checkbox" required> Tôi đã đối chiếu hồ sơ và xác nhận phân chia theo các khoản hiển thị.</label>`)}</section>`;
      if (!cls.policyVersion) body += '<p class="notice">Lớp cũ chưa có đầy đủ hồ sơ điểm danh từng buổi. Các mục trống không có nghĩa buổi học chưa diễn ra; cần hai bên xác nhận hoặc Admin đối chiếu.</p>';
    if (frozen) body += `<details><summary>Cho tiếp tục khóa học, giữ nguyên tiền trong Escrow</summary>${form('continue', field('Căn cứ bác yêu cầu hủy / tiếp tục khóa', reasonInput('reason', 10, 1500)))}</details>`;
    }
    body += `<details class="attendance-history"><summary>Nhật ký xác nhận và thay đổi (${data.events.length})</summary>${data.events.map(e => `<article><p><strong>${escape(eventNames[e.type] || 'Cập nhật hồ sơ')}</strong> · ${who(e.actorId)} · ${formatDate(e.createdAt)}${e.sessionId ? ` · Buổi ${data.sessions.find(s => s.id === e.sessionId)?.number}` : ''}</p><p>${escape(e.payload.reason || e.payload.note || e.payload.body || outcomes[e.payload.outcome] || '')}</p>${evidenceLinks(e.payload.evidenceIds)}${e.payload.startsAt ? `<p>${escape(range(e.payload.startsAt, e.payload.endsAt))}</p>` : ''}</article>`).join('') || '<p>Chưa có sự kiện.</p>'}</details>`;
    if (data.evidence.length) body += `<section><h3>Bằng chứng đính kèm</h3>${data.evidence.map(e => `<p>${e.url ? `<a href="${escape(e.url)}" target="_blank" rel="noopener">${escape(e.name || 'Xem tệp')}</a>` : escape(e.body)}</p>`).join('')}</section>`;
    body += actionButton('reload', 'Tải lại hồ sơ');
    return body;
  }

  async function open(id) {
    currentId = id;
    const seq = ++requestSequence;
    show('attendance', 'Lịch học & điểm danh', '<p role="status">Đang tải hồ sơ…</p>', { wide: true });
    try {
      const data = await api(`/classes/${encodeURIComponent(id)}/attendance`);
      if (seq !== requestSequence || getKind() !== 'attendance' || !dialog.open) return;
      currentData = data;
      show('attendance', 'Lịch học & điểm danh', render(data), { wide: true, description: data.class.title });
      previewMoney();
    } catch (error) {
      const message = error.status === 404 && (error.message === 'Không tìm thấy yêu cầu.' || error.details?.code === 'API_ROUTE_NOT_FOUND')
        ? 'Máy chủ chưa nạp chức năng điểm danh. Cần cập nhật máy chủ rồi tải lại trang để sử dụng.'
        : error.message;
      if (seq === requestSequence && getKind() === 'attendance' && dialog.open) show('attendance', 'Lịch học & điểm danh', `<p role="alert">${escape(message)}</p>${actionButton('reload', 'Thử tải lại')}`, { wide: true });
    }
  }

  function previewMoney() {
    const input = dialog.querySelector('[name="recognizedAmount"]');
    const target = dialog.querySelector('.attendance-money-preview');
    if (!input || !target || !currentData?.payment) return;
    const recognized = Number(input.value);
    const p = currentData.payment;
    const valid = input.value !== '' && Number.isSafeInteger(recognized) && recognized >= 0 && recognized <= p.amount;
    const fee = Math.round(recognized * p.platformFee / p.amount);
    target.textContent = valid ? `Gia sư nhận: ${money(recognized - fee)} · Hoàn về ví học viên: ${money(p.amount - recognized)} · Phí sàn: ${money(fee)}` : 'Vui lòng nhập số tiền nguyên từ 0 đến học phí đã thanh toán.';
  }

  async function uploadEvidence(target) {
    if (target.dataset.evidenceIds) return JSON.parse(target.dataset.evidenceIds);
    const files = [...(target.elements.evidence?.files || [])];
    if (!files.length) return [];
    if (files.length > 10 || files.reduce((sum, f) => sum + f.size, 0) >= 10 * 1024 * 1024) throw new Error('Chỉ được gửi tối đa 10 tệp, tổng dưới 10MB.');
    const fd = new FormData();
    files.forEach(f => fd.append('files', f));
    fd.append('caption', 'Bằng chứng điểm danh / yêu cầu hủy khóa');
    const result = await api(`/conversations/${encodeURIComponent(currentData.class.conversationId)}/upload`, fd, 'POST');
    const ids = result.messages.map(m => m.id);
    target.dataset.evidenceIds = JSON.stringify(ids);
    return ids;
  }

  dialog.addEventListener('input', e => { if (e.target.name === 'recognizedAmount') previewMoney(); });
  dialog.addEventListener('change', e => { if (e.target.name === 'evidence') delete e.target.form.dataset.evidenceIds; });
  dialog.addEventListener('click', async e => {
    const button = e.target.closest('[data-attendance-action]');
    if (!button || button.disabled) return;
    if (button.dataset.attendanceAction === 'reload') return open(currentId);
    button.disabled = true;
    try {
      await api(`/classes/${encodeURIComponent(currentId)}/sessions/${encodeURIComponent(button.dataset.id)}/schedule-response`, { accepted: button.dataset.attendanceAction === 'accept-schedule', proposalId: currentData.sessions.find(s => s.id === button.dataset.id)?.proposedSchedule?.id });
      changed?.();
      await open(currentId);
      toast('Đã lưu phản hồi lịch học.');
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  });
  dialog.addEventListener('submit', e => {
    const target = e.target.closest('[data-attendance-form]');
    if (!target) return;
    e.preventDefault();
    const fd = new FormData(target);
    const data = Object.fromEntries(fd);
    const type = target.dataset.attendanceForm;
    const submittedClassId = currentId;
    const id = encodeURIComponent(submittedClassId);
    const sessionId = encodeURIComponent(target.dataset.sessionId);
    doing(target, e.submitter, async () => {
      if (type === 'attest' && data.outcome !== 'completed' && String(data.reason || '').trim().length < 3) throw new Error('Vui lòng diễn giải lý do chưa học hoặc vấn đề gặp phải.');
      const evidenceIds = await uploadEvidence(target);
      if (type === 'policy') await api(`/classes/${id}/attendance-policy`, { accepted: true });
      if (type === 'schedule') {
        const startsAt = Date.parse(`${data.startsAt}${data.startsAt.length === 16 ? ':00' : ''}+07:00`);
        const endsAt = Date.parse(`${data.endsAt}${data.endsAt.length === 16 ? ':00' : ''}+07:00`);
        if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) throw new Error('Giờ kết thúc phải sau giờ bắt đầu.');
        await api(`/classes/${id}/sessions/${sessionId}/schedule`, { startsAt, endsAt, mode: data.mode, reason: data.reason });
      }
      if (type === 'attest' || type === 'issue') await api(`/classes/${id}/sessions/${sessionId}/${type}`, { outcome: data.outcome, reason: data.reason, evidenceIds, version: Number(target.dataset.scheduleVersion) });
      if (type === 'dispute') await api(`/classes/${id}/dispute`, { reason: data.reason, sessionIds: fd.getAll('sessions'), evidenceIds });
      if (type === 'dispute-response') await api(`/classes/${id}/dispute-response`, { body: data.body, evidenceIds });
      if (type === 'resolve-session') await api(`/admin/classes/${id}/sessions/${sessionId}/resolve`, { outcome: data.outcome, reason: data.reason, version: Number(target.dataset.scheduleVersion) });
      if (type === 'settle') await api(`/admin/payments/${encodeURIComponent(currentData.payment.id)}/resolve`, { action: 'split', recognizedAmount: Number(data.recognizedAmount), note: data.note });
      if (type === 'continue') await api(`/admin/classes/${id}/dispute/continue`, { reason: data.reason });
      if (type === 'complete') await api(`/classes/${id}/complete`, {});
      changed?.();
      if (getKind() === 'attendance' && dialog.open && currentId === submittedClassId) await open(submittedClassId);
      toast('Đã lưu kết quả vào hồ sơ lớp học.');
    });
  });
  return { open, markChanged: () => { const banner = dialog.querySelector('.attendance-updates'); if (getKind() === 'attendance' && banner) banner.hidden = false; } };
}
