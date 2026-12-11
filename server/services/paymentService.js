import crypto from 'node:crypto';
import { fail } from '../utils/helpers.js';

function normalizeFold(text = '') {
  return String(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd');
}

export function parseBankReceiptOcrText(rawText = '') {
  const source = String(rawText || '');
  const folded = normalizeFold(source);

  // Extract order code (e.g., EDUV1733660000ABC123)
  const orderMatches = source.match(/\bEDUV[A-Z0-9]{8,30}\b/gi) || [];
  const extractedOrderCodes = [...new Set(orderMatches.map(s => s.toUpperCase()))];

  // Extract numeric VND amounts (e.g., 1.800.000 VND, 1,800,000đ, 1800000)
  const amountMatches = [...source.matchAll(/(\d{1,3}(?:[.,]\d{3})+|\d{4,10})\s*(?:vnd|vnđ|đ|d\b)?/gi)];
  const parsedAmounts = [];
  for (const m of amountMatches) {
    const digits = m[1].replace(/[.,]/g, '');
    const val = Number(digits);
    if (Number.isInteger(val) && val >= 1000 && val <= 1_000_000_000) {
      parsedAmounts.push(val);
    }
  }

  // Extract account numbers (8-16 digits)
  const accountMatches = [...source.matchAll(/\b\d{8,16}\b/g)].map(m => m[0]);

  const hasTechcombank = folded.includes('techcombank') || folded.includes('tcb') || folded.includes('970407');

  return {
    rawText: source,
    extractedOrderCodes,
    parsedAmounts: [...new Set(parsedAmounts)],
    accountMatches: [...new Set(accountMatches)],
    hasTechcombank,
  };
}

export function createPaymentService({ db, env, emitToUsers, emitToConversation, emitToRole, emitAll }) {
  function generateOrderCode() {
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `EDUV${Date.now()}${rand}`;
  }

  function getBankTransferInfo(payment, confirmation) {
    return {
      bankName: env.bankName,
      bankBin: env.bankBin,
      accountNo: env.bankAccountNo,
      accountHolder: env.bankAccountHolder,
      amount: Number(payment.amount),
      transferContent: payment.order_code,
      classTitle: confirmation?.title || '',
      platformFeeRate: env.platformFeeRate,
      platformFee: Number(payment.platform_fee),
      tutorNetAmount: Number(payment.tutor_net_amount),
      qrPayload: `VIETQR|${env.bankBin}|${env.bankAccountNo}|${Number(payment.amount)}|${payment.order_code}`,
    };
  }

  function buildDemoReceiptText(payment) {
    const formattedAmount = Number(payment.amount).toLocaleString('vi-VN');
    return [
      'TECHCOMBANK - BIEN LAI CHUYEN KHOAN THANH CONG',
      `Ngan hang thu huong: ${env.bankName} (BIN ${env.bankBin})`,
      `So tai khoan nhan: ${env.bankAccountNo}`,
      `Ten nguoi nhan: ${env.bankAccountHolder}`,
      `So tien: ${formattedAmount} VND`,
      `Noi dung chuyen khoan: Thanh toan hoc phi ${payment.order_code}`,
      `Ma giao dich: TCB${Date.now().toString().slice(-8)}`,
    ].join('\n');
  }

  function evaluateOcrAgainstPayment(ocrText, payment) {
    const parsed = parseBankReceiptOcrText(ocrText);
    const expectedAmount = Number(payment.amount);
    const expectedCode = String(payment.order_code).toUpperCase();
    const expectedAccount = String(env.bankAccountNo).trim();
    const foldedText = normalizeFold(ocrText);

    const amountMatched = parsed.parsedAmounts.includes(expectedAmount);
    const contentMatched =
      parsed.extractedOrderCodes.includes(expectedCode) ||
      ocrText.toUpperCase().includes(expectedCode);
    const receiverMatched =
      (expectedAccount && (parsed.accountMatches.includes(expectedAccount) || ocrText.includes(expectedAccount))) ||
      (parsed.hasTechcombank && foldedText.includes('eduv'));

    return {
      ok: amountMatched && contentMatched && receiverMatched,
      amountMatched,
      contentMatched,
      receiverMatched,
      expected: {
        amount: expectedAmount,
        transferContent: expectedCode,
        bankName: env.bankName,
        accountNo: expectedAccount,
        accountHolder: env.bankAccountHolder,
      },
      parsed,
    };
  }

  async function verifyReceiptAndSettleEscrow({
    orderCode,
    actor,
    ocrText = '',
    receiptPath = null,
    useDemoReceipt = false,
  }) {
    const existingPayment = await db.get('SELECT * FROM payments WHERE order_code = $1', [orderCode]);
    if (!existingPayment) fail(404, 'Không tìm thấy đơn thanh toán.');
    if (actor.role !== 'admin' && existingPayment.payer_user_id !== actor.id) {
      fail(403, 'Bạn không có quyền xác minh đơn thanh toán này.');
    }

    if (['held_in_escrow', 'released', 'partially_refunded', 'refunded'].includes(existingPayment.status)) {
      const confirmation = await db.get('SELECT * FROM teaching_confirmations WHERE id = $1', [existingPayment.confirmation_id]);
      return {
        alreadyProcessed: true,
        payment: existingPayment,
        confirmation,
        verificationReport: existingPayment.ocr_result ? JSON.parse(existingPayment.ocr_result) : { ok: true },
      };
    }

    const effectiveText = useDemoReceipt && !String(ocrText || '').trim()
      ? buildDemoReceiptText(existingPayment)
      : String(ocrText || '');

    if (!effectiveText.trim()) {
      fail(400, 'Không đọc được nội dung biên lai OCR. Vui lòng nhập/dán nội dung biên lai Techcombank hoặc chọn chế độ biên lai mẫu Demo.');
    }

    const report = evaluateOcrAgainstPayment(effectiveText, existingPayment);
    if (!report.ok) {
      const missing = [];
      if (!report.amountMatched) missing.push('số tiền chuyển khoản');
      if (!report.contentMatched) missing.push('nội dung chuyển khoản (mã đơn)');
      if (!report.receiverMatched) missing.push('tài khoản/ngân hàng nhận Techcombank');
      fail(400, `Đối chiếu OCR biên lai không khớp: ${missing.join(', ')}.`, { verificationReport: report });
    }

    const now = Date.now();
    const txnNo = `TCBOCR${now.toString().slice(-8)}`;

    const outcome = await db.withTransaction(async tx => {
      const confirmation = await tx.get('SELECT * FROM teaching_confirmations WHERE id = $1 FOR UPDATE', [existingPayment.confirmation_id]);
      const payment = await tx.get('SELECT * FROM payments WHERE order_code = $1 FOR UPDATE', [orderCode]);
      if (!payment) fail(409, 'Mã thanh toán đã thay đổi.');
      if (['held_in_escrow', 'released', 'partially_refunded', 'refunded'].includes(payment.status)) {
        return { alreadyProcessed: true, payment, confirmation, systemMsg: null };
      }
      if (!confirmation || !['awaiting_payment', 'pending'].includes(confirmation.status)) {
        fail(409, 'Trạng thái lớp học không hợp lệ để thanh toán.');
      }

      const netAmount = Number(payment.tutor_net_amount);

      await tx.run(
        `UPDATE payments
         SET status = 'held_in_escrow', paid_at = $1, provider_txn_no = $2,
             receipt_path = COALESCE($3, receipt_path), ocr_result = $4, raw_callback = $5
         WHERE id = $6`,
        [now, txnNo, receiptPath, JSON.stringify(report), effectiveText.slice(0, 2000), payment.id]
      );

      await tx.run(
        `UPDATE teaching_confirmations
         SET status = 'active', learner_confirmed = 1, confirmed_at = COALESCE(confirmed_at, $1), activated_at = $1
         WHERE id = $2`,
        [now, confirmation.id]
      );

      await tx.run(
        `INSERT INTO tutor_wallets (tutor_id, available_balance, escrow_balance, pending_withdrawal_balance, refund_balance, updated_at)
         VALUES ($1, 0, $2, 0, 0, $3)
         ON CONFLICT (tutor_id)
         DO UPDATE SET escrow_balance = tutor_wallets.escrow_balance + EXCLUDED.escrow_balance, updated_at = EXCLUDED.updated_at`,
        [payment.tutor_id, netAmount, now]
      );

      const wallet = await tx.get('SELECT escrow_balance FROM tutor_wallets WHERE tutor_id = $1', [payment.tutor_id]);
      await tx.run(
        `INSERT INTO wallet_transactions (id, tutor_id, payment_id, type, amount, balance_after, note, created_at)
         VALUES ($1, $2, $3, 'escrow_hold', $4, $5, $6, $7)`,
        [
          crypto.randomUUID(),
          payment.tutor_id,
          payment.id,
          netAmount,
          Number(wallet.escrow_balance),
          `OCR Techcombank xác nhận tạm giữ học phí lớp "${confirmation.title}" (${orderCode})`,
          now,
        ]
      );

      const msgId = crypto.randomUUID();
      const body = `OCR Techcombank đã đối chiếu thành công ${Number(payment.amount).toLocaleString('vi-VN')}đ (Mã: ${orderCode}). Số tiền ${netAmount.toLocaleString('vi-VN')}đ (sau phí sàn ${(env.platformFeeRate * 100).toFixed(1)}%) đang được tạm giữ an toàn (Escrow). Lớp học "${confirmation.title}" đã kích hoạt!`;
      await tx.run(
        `INSERT INTO messages (id, conversation_id, sender_id, body, message_type, is_read, sent_at)
         VALUES ($1, $2, $3, $4, 'system', 0, $5)`,
        [msgId, confirmation.conversation_id, payment.payer_user_id, body, now]
      );
      await tx.run('UPDATE conversations SET updated_at = $1 WHERE id = $2', [now, confirmation.conversation_id]);

      const updatedPayment = await tx.get('SELECT * FROM payments WHERE id = $1', [payment.id]);
      const updatedConfirmation = await tx.get('SELECT * FROM teaching_confirmations WHERE id = $1', [confirmation.id]);
      const systemMsg = await tx.get('SELECT * FROM messages WHERE id = $1', [msgId]);
      return { alreadyProcessed: false, payment: updatedPayment, confirmation: updatedConfirmation, systemMsg };
    });

    if (!outcome.alreadyProcessed && outcome.confirmation) {
      const convId = outcome.confirmation.conversation_id;
      const participants = [outcome.confirmation.learner_id, outcome.confirmation.tutor_id];
      if (outcome.systemMsg) {
        emitToConversation?.(convId, 'message:new', {
          id: outcome.systemMsg.id,
          conversationId: outcome.systemMsg.conversation_id,
          senderId: outcome.systemMsg.sender_id,
          body: outcome.systemMsg.body,
          messageType: outcome.systemMsg.message_type,
          isRead: false,
          sentAt: Number(outcome.systemMsg.sent_at),
        });
      }
      emitToConversation?.(convId, 'class:updated', { confirmationId: outcome.confirmation.id, status: 'active' });
      emitToUsers?.(participants, 'payment:updated', { paymentId: outcome.payment.id, status: 'held_in_escrow' });
      emitToUsers?.([outcome.confirmation.tutor_id], 'wallet:updated', {});
      emitToUsers?.(participants, 'inbox', { conversationId: convId });
      emitToRole?.('admin', 'payments', {});
      emitAll?.('catalog', {});
    }

    return {
      alreadyProcessed: outcome.alreadyProcessed,
      payment: outcome.payment,
      confirmation: outcome.confirmation,
      verificationReport: report,
    };
  }

  return {
    generateOrderCode,
    getBankTransferInfo,
    buildDemoReceiptText,
    parseBankReceiptOcrText,
    evaluateOcrAgainstPayment,
    verifyReceiptAndSettleEscrow,
  };
}
