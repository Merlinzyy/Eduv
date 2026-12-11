import { randomUUID } from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { MAX_IMAGE_BYTES } from '../services/storageService.js';
import { fail, num, str } from '../utils/helpers.js';

function formatPayment(row) {
  return {
    id: row.id,
    confirmationId: row.confirmation_id,
    payerUserId: row.payer_user_id,
    tutorId: row.tutor_id,
    payerName: row.payer_name ?? null,
    tutorName: row.tutor_name ?? null,
    classTitle: row.class_title ?? null,
    classStatus: row.class_status ?? null,
    disputeReason: row.dispute_reason || '',
    provider: row.provider,
    orderCode: row.order_code,
    providerTxnNo: row.provider_txn_no ?? null,
    amount: Number(row.amount),
    platformFee: Number(row.platform_fee),
    tutorNetAmount: Number(row.tutor_net_amount),
    status: row.status,
    receiptPath: row.receipt_path ?? null,
    createdAt: Number(row.created_at),
    paidAt: row.paid_at == null ? null : Number(row.paid_at),
    releasedAt: row.released_at == null ? null : Number(row.released_at),
    refundedAt: row.refunded_at == null ? null : Number(row.refunded_at),
  };
}

function formatBankAccount(row) {
  return {
    id: row.id,
    accountId: row.account_id,
    bankName: row.bank_name,
    accountNo: row.account_no,
    accountHolder: row.account_holder,
    verified: Number(row.verified) === 1,
    verifiedAt: row.verified_at == null ? null : Number(row.verified_at),
    createdAt: Number(row.created_at),
  };
}

function formatWithdrawal(row) {
  return {
    id: row.id,
    accountId: row.account_id,
    bankAccountId: row.bank_account_id ?? null,
    accountName: row.account_name ?? null,
    accountEmail: row.account_email ?? null,
    amount: Number(row.amount),
    bankName: row.bank_name,
    bankAccountNo: row.bank_account_no,
    bankAccountHolder: row.bank_account_holder,
    status: row.status,
    note: row.note || '',
    createdAt: Number(row.created_at),
    reviewedAt: row.reviewed_at == null ? null : Number(row.reviewed_at),
  };
}

/**
 * Validates withdrawal amount against role-based minimum rules and available balance.
 * Tutors require >= 50,000đ unless draining their entire remaining balance (< 50,000đ) to 0đ.
 * Learners require >= 1,000đ unless draining their entire remaining balance (< 1,000đ) to 0đ.
 */
export function validateWithdrawalAmount({ role, amount, withdrawable }) {
  const parsed = num(amount, 'Số tiền rút', 1, 1_000_000_000, true);
  if (parsed > withdrawable) {
    fail(400, `Số dư có thể rút không đủ (hiện có ${withdrawable.toLocaleString('vi-VN')}đ).`);
  }
  if (role === 'tutor') {
    const isFullSmallBalance = withdrawable < 50_000 && parsed === withdrawable;
    if (parsed < 50_000 && !isFullSmallBalance) {
      fail(400, 'Gia sư cần rút tối thiểu 50.000đ (hoặc rút toàn bộ số dư nếu ví dưới 50.000đ).');
    }
  } else {
    const isFullSmallBalance = withdrawable < 1_000 && parsed === withdrawable;
    if (parsed < 1_000 && !isFullSmallBalance) {
      fail(400, 'Số tiền rút tối thiểu là 1.000đ (hoặc rút toàn bộ số dư nếu dưới 1.000đ).');
    }
  }
  return parsed;
}

export function createPaymentsRouter({ db, env, auth, paymentService, storageService, emitToUsers, emitToConversation, emitToRole, emitAll }) {
  const router = express.Router();
  const receiptUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  });

  // POST /api/payments/create — Learner initiates Techcombank transfer + OCR verification flow
  router.post('/payments/create', auth.requireRole('user'), async (req, res, next) => {
    try {
      const learner = req.account;
      const confirmationId = str(req.body?.confirmationId, 'Mã lớp học', 1, 100);
      const now = Date.now();

      const { payment, confirmation } = await db.withTransaction(async tx => {
        const cls = await tx.get(
          'SELECT * FROM teaching_confirmations WHERE id = $1 AND learner_id = $2',
          [confirmationId, learner.id]
        );
        if (!cls) fail(404, 'Không tìm thấy lớp học.');
        if (cls.status === 'pending') {
          if (req.body?.autoConfirm) {
            await tx.run(
              "UPDATE teaching_confirmations SET learner_confirmed = 1, status = 'awaiting_payment', confirmed_at = $1 WHERE id = $2",
              [now, cls.id]
            );
            cls.status = 'awaiting_payment';
            cls.learner_confirmed = 1;
          } else {
            fail(409, 'Vui lòng xác nhận tham gia lớp học trước khi thanh toán.');
          }
        }
        if (cls.status !== 'awaiting_payment') {
          fail(409, 'Lớp học không ở trạng thái chờ thanh toán.');
        }

        const existing = await tx.get('SELECT * FROM payments WHERE confirmation_id = $1', [cls.id]);
        if (existing) {
          if (['held_in_escrow', 'released'].includes(existing.status)) {
            fail(409, 'Lớp học này đã được thanh toán.');
          }
          const nextOrderCode = paymentService.generateOrderCode();
          await tx.run(
            "UPDATE payments SET order_code = $1, status = 'pending', provider = 'techcombank_ocr' WHERE id = $2",
            [nextOrderCode, existing.id]
          );
          const refreshed = await tx.get('SELECT * FROM payments WHERE id = $1', [existing.id]);
          return { payment: refreshed, confirmation: cls };
        }

        const amount = Number(cls.total_amount);
        const platformFee = Math.round(amount * env.platformFeeRate);
        const tutorNetAmount = amount - platformFee;
        const paymentId = randomUUID();
        const orderCode = paymentService.generateOrderCode();

        await tx.run(
          `INSERT INTO payments (
            id, confirmation_id, payer_user_id, tutor_id, provider, order_code,
            amount, platform_fee, tutor_net_amount, status, created_at
          ) VALUES ($1, $2, $3, $4, 'techcombank_ocr', $5, $6, $7, $8, 'pending', $9)`,
          [paymentId, cls.id, learner.id, cls.tutor_id, orderCode, amount, platformFee, tutorNetAmount, now]
        );
        const created = await tx.get('SELECT * FROM payments WHERE id = $1', [paymentId]);
        return { payment: created, confirmation: cls };
      });

      const bankInfo = paymentService.getBankTransferInfo(payment, confirmation);
      const demoReceiptText = env.paymentDemoMode ? paymentService.buildDemoReceiptText(payment) : '';

      res.status(201).json({
        payment: formatPayment(payment),
        bankInfo,
        demoReceiptText,
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/payments/:orderCode/verify-ocr — Verify Techcombank transfer receipt (OCR text + optional receipt image) & hold in Escrow
  router.post('/payments/:orderCode/verify-ocr', auth.requireAuth, receiptUpload.single('receipt'), async (req, res, next) => {
    try {
      const orderCode = str(req.params.orderCode, 'Mã đơn', 1, 100);
      let receiptPath = null;
      if (req.file) {
        const saved = await storageService.saveReceiptImage(orderCode, req.file);
        receiptPath = saved.objectPath;
      }

      const ocrText = typeof req.body?.ocrText === 'string' ? req.body.ocrText : '';
      const useDemoReceipt = req.body?.useDemoReceipt === true || req.body?.useDemoReceipt === 'true';

      const result = await paymentService.verifyReceiptAndSettleEscrow({
        orderCode,
        actor: req.account,
        ocrText,
        receiptPath,
        useDemoReceipt,
      });

      res.json({
        ok: true,
        alreadyProcessed: result.alreadyProcessed,
        payment: formatPayment(result.payment),
        verificationReport: result.verificationReport,
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/payments/wallet — Wallet balance, transactions & withdrawal requests (for both Tutor and Learner)
  router.get('/payments/wallet', auth.requireAuth, async (req, res, next) => {
    try {
      const accountId = req.account.id;
      const wallet = await db.get(
        'SELECT available_balance, escrow_balance, pending_withdrawal_balance, refund_balance, updated_at FROM tutor_wallets WHERE tutor_id = $1',
        [accountId]
      );
      const transactions = await db.all(
        'SELECT * FROM wallet_transactions WHERE tutor_id = $1 ORDER BY created_at DESC LIMIT 50',
        [accountId]
      );
      const withdrawals = await db.all(
        'SELECT * FROM withdrawal_requests WHERE account_id = $1 ORDER BY created_at DESC LIMIT 30',
        [accountId]
      );
      const bankAccounts = await db.all(
        'SELECT * FROM bank_accounts WHERE account_id = $1 ORDER BY created_at ASC',
        [accountId]
      );

      const availableBalance = Number(wallet?.available_balance ?? 0);
      const refundBalance = Number(wallet?.refund_balance ?? 0);

      res.json({
        availableBalance,
        escrowBalance: Number(wallet?.escrow_balance ?? 0),
        pendingWithdrawalBalance: Number(wallet?.pending_withdrawal_balance ?? 0),
        refundBalance,
        withdrawableBalance: availableBalance + refundBalance,
        updatedAt: wallet?.updated_at == null ? null : Number(wallet.updated_at),
        bankAccounts: bankAccounts.map(formatBankAccount),
        transactions: transactions.map(t => ({
          id: t.id,
          paymentId: t.payment_id,
          type: t.type,
          amount: Number(t.amount),
          balanceAfter: Number(t.balance_after),
          note: t.note,
          createdAt: Number(t.created_at),
        })),
        withdrawals: withdrawals.map(formatWithdrawal),
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/bank-accounts — List saved bank accounts (max 2 per user/tutor)
  router.get('/bank-accounts', auth.requireRole('user', 'tutor'), async (req, res, next) => {
    try {
      const rows = await db.all(
        'SELECT * FROM bank_accounts WHERE account_id = $1 ORDER BY created_at ASC',
        [req.account.id]
      );
      res.json(rows.map(formatBankAccount));
    } catch (err) {
      next(err);
    }
  });

  // POST /api/bank-accounts — Add a bank account (max 2, defaults to verified = 0 "Chưa xác minh")
  router.post('/bank-accounts', auth.requireRole('user', 'tutor'), async (req, res, next) => {
    try {
      const account = req.account;
      const bankName = str(req.body?.bankName || 'Techcombank', 'Ngân hàng nhận', 2, 80);
      const accountNo = str(req.body?.accountNo, 'Số tài khoản nhận', 6, 30);
      const accountHolder = str(req.body?.accountHolder, 'Tên chủ tài khoản', 2, 100);
      const now = Date.now();
      const id = randomUUID();

      const created = await db.withTransaction(async tx => {
        const countRow = await tx.get(
          'SELECT COUNT(*) AS cnt FROM bank_accounts WHERE account_id = $1',
          [account.id]
        );
        if (Number(countRow?.cnt ?? 0) >= 2) {
          fail(409, 'Chỉ được lưu tối đa 2 tài khoản ngân hàng trong hồ sơ.');
        }
        const dup = await tx.get(
          'SELECT 1 AS ok FROM bank_accounts WHERE account_id = $1 AND account_no = $2',
          [account.id, accountNo]
        );
        if (dup) {
          fail(409, 'Số tài khoản ngân hàng này đã được lưu trong hồ sơ.');
        }
        await tx.run(
          `INSERT INTO bank_accounts (id, account_id, bank_name, account_no, account_holder, verified, verified_at, created_at)
           VALUES ($1, $2, $3, $4, $5, 0, NULL, $6)`,
          [id, account.id, bankName, accountNo, accountHolder, now]
        );
        return tx.get('SELECT * FROM bank_accounts WHERE id = $1', [id]);
      });

      emitToUsers?.([account.id], 'wallet:updated', {});
      res.status(201).json(formatBankAccount(created));
    } catch (err) {
      next(err);
    }
  });

  // DELETE /api/bank-accounts/:id — Remove own bank account unless referenced by pending withdrawal
  router.delete('/bank-accounts/:id', auth.requireRole('user', 'tutor'), async (req, res, next) => {
    try {
      const account = req.account;
      await db.withTransaction(async tx => {
        const existing = await tx.get(
          'SELECT * FROM bank_accounts WHERE id = $1 AND account_id = $2',
          [req.params.id, account.id]
        );
        if (!existing) fail(404, 'Không tìm thấy tài khoản ngân hàng.');

        const pendingWd = await tx.get(
          "SELECT 1 AS ok FROM withdrawal_requests WHERE bank_account_id = $1 AND status = 'pending'",
          [existing.id]
        );
        if (pendingWd) {
          fail(409, 'Không thể xóa tài khoản ngân hàng đang có yêu cầu rút tiền chờ duyệt.');
        }
        await tx.run('DELETE FROM bank_accounts WHERE id = $1 AND account_id = $2', [existing.id, account.id]);
      });

      emitToUsers?.([account.id], 'wallet:updated', {});
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/wallet/withdraw — Submit withdrawal request using a saved bankAccountId
  router.post('/wallet/withdraw', auth.requireRole('user', 'tutor'), async (req, res, next) => {
    try {
      const account = req.account;
      const parsedAmount = num(req.body?.amount, 'Số tiền rút', 1, 1_000_000_000, true);
      const bankAccountId = typeof req.body?.bankAccountId === 'string' ? req.body.bankAccountId.trim() : '';
      if (!bankAccountId) {
        fail(400, 'Vui lòng thêm/chọn tài khoản ngân hàng');
      }
      const now = Date.now();
      const reqId = randomUUID();

      const created = await db.withTransaction(async tx => {
        const bankAcc = await tx.get(
          'SELECT * FROM bank_accounts WHERE id = $1 AND account_id = $2',
          [bankAccountId, account.id]
        );
        if (!bankAcc) {
          fail(400, 'Vui lòng thêm/chọn tài khoản ngân hàng');
        }
        const bankName = bankAcc.bank_name;
        const bankAccountNo = bankAcc.account_no;
        const bankAccountHolder = bankAcc.account_holder;

        const wallet = await tx.get(
          'SELECT available_balance, refund_balance, pending_withdrawal_balance FROM tutor_wallets WHERE tutor_id = $1',
          [account.id]
        );
        const avail = Number(wallet?.available_balance ?? 0);
        const refund = Number(wallet?.refund_balance ?? 0);
        const withdrawable = avail + refund;
        const amount = validateWithdrawalAmount({ role: account.role, amount: parsedAmount, withdrawable });

        const takeFromAvailable = Math.min(avail, amount);
        const takeFromRefund = amount - takeFromAvailable;

        await tx.run(
          `UPDATE tutor_wallets
           SET available_balance = available_balance - $1,
               refund_balance = refund_balance - $2,
               pending_withdrawal_balance = pending_withdrawal_balance + $3,
               updated_at = $4
           WHERE tutor_id = $5`,
          [takeFromAvailable, takeFromRefund, amount, now, account.id]
        );

        await tx.run(
          `INSERT INTO withdrawal_requests (
            id, account_id, bank_account_id, amount, bank_name, bank_account_no, bank_account_holder, status, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8)`,
          [reqId, account.id, bankAcc.id, amount, bankName, bankAccountNo, bankAccountHolder, now]
        );

        await tx.run(
          `INSERT INTO wallet_transactions (id, tutor_id, payment_id, type, amount, balance_after, note, created_at)
           VALUES ($1, $2, NULL, 'withdrawal', $3, $4, $5, $6)`,
          [
            randomUUID(),
            account.id,
            -amount,
            withdrawable - amount,
            `Yêu cầu rút tiền về ${bankName} (${bankAccountNo})`,
            now,
          ]
        );

        return tx.get('SELECT * FROM withdrawal_requests WHERE id = $1', [reqId]);
      });

      emitToUsers?.([account.id], 'wallet:updated', {});
      emitToRole?.('admin', 'withdrawals', { withdrawalId: reqId });
      res.status(201).json(formatWithdrawal(created));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/payments/my — Current user/tutor payments list
  router.get('/payments/my', auth.requireAuth, async (req, res, next) => {
    try {
      const rows = await db.all(
        `SELECT p.*, pa.name AS payer_name, ta.name AS tutor_name, tc.title AS class_title,
                tc.status AS class_status, tc.dispute_reason
         FROM payments p
         JOIN accounts pa ON pa.id = p.payer_user_id
         JOIN accounts ta ON ta.id = p.tutor_id
         JOIN teaching_confirmations tc ON tc.id = p.confirmation_id
         WHERE p.payer_user_id = $1 OR p.tutor_id = $1
         ORDER BY p.created_at DESC`,
        [req.account.id]
      );
      res.json(rows.map(formatPayment));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/admin/payments — Admin payments & Escrow overview
  router.get('/admin/payments', auth.requireRole('admin'), async (_req, res, next) => {
    try {
      const rows = await db.all(
        `SELECT p.*, pa.name AS payer_name, ta.name AS tutor_name, tc.title AS class_title,
                tc.status AS class_status, tc.dispute_reason
         FROM payments p
         JOIN accounts pa ON pa.id = p.payer_user_id
         JOIN accounts ta ON ta.id = p.tutor_id
         JOIN teaching_confirmations tc ON tc.id = p.confirmation_id
         ORDER BY p.created_at DESC`
      );
      const payments = rows.map(formatPayment);
      const summary = {
        totalCount: payments.length,
        heldEscrowCount: payments.filter(p => p.status === 'held_in_escrow').length,
        heldEscrowAmount: payments.filter(p => p.status === 'held_in_escrow').reduce((s, p) => s + p.tutorNetAmount, 0),
        releasedAmount: payments.filter(p => p.status === 'released').reduce((s, p) => s + p.tutorNetAmount, 0),
        refundedAmount: payments.filter(p => p.status === 'refunded').reduce((s, p) => s + p.amount, 0),
        platformFeeTotal: payments.filter(p => p.status === 'released').reduce((s, p) => s + p.platformFee, 0),
      };
      res.json({ payments, summary });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/admin/payments/:id/resolve — Admin resolves held escrow (release to tutor or refund to learner's wallet)
  router.post('/admin/payments/:id/resolve', auth.requireRole('admin'), async (req, res, next) => {
    try {
      const action = str(req.body?.action, 'Hành động', 1, 30);
      if (!['release', 'refund'].includes(action)) fail(400, 'Hành động phải là release hoặc refund.');
      const now = Date.now();

      const outcome = await db.withTransaction(async tx => {
        const payment = await tx.get('SELECT * FROM payments WHERE id = $1', [req.params.id]);
        if (!payment) fail(404, 'Không tìm thấy giao dịch.');
        if (payment.status !== 'held_in_escrow') fail(409, 'Chỉ có thể xử lý giao dịch đang tạm giữ Escrow.');

        const cls = await tx.get('SELECT * FROM teaching_confirmations WHERE id = $1', [payment.confirmation_id]);
        const netAmount = Number(payment.tutor_net_amount);
        const fullAmount = Number(payment.amount);

        if (action === 'release') {
          await tx.run("UPDATE payments SET status = 'released', released_at = $1 WHERE id = $2", [now, payment.id]);
          await tx.run(
            `UPDATE teaching_confirmations
             SET status = 'completed', learner_completed = 1, tutor_completed = 1, completed_at = $1
             WHERE id = $2`,
            [now, cls.id]
          );
          await tx.run(
            `UPDATE tutor_wallets
             SET escrow_balance = GREATEST(0, escrow_balance - $1), available_balance = available_balance + $1, updated_at = $2
             WHERE tutor_id = $3`,
            [netAmount, now, payment.tutor_id]
          );
          const wallet = await tx.get('SELECT available_balance FROM tutor_wallets WHERE tutor_id = $1', [payment.tutor_id]);
          await tx.run(
            `INSERT INTO wallet_transactions (id, tutor_id, payment_id, type, amount, balance_after, note, created_at)
             VALUES ($1, $2, $3, 'escrow_release', $4, $5, $6, $7)`,
            [randomUUID(), payment.tutor_id, payment.id, netAmount, Number(wallet?.available_balance ?? netAmount), `Admin giải ngân (${payment.order_code})`, now]
          );
        } else {
          await tx.run("UPDATE payments SET status = 'refunded', refunded_at = $1 WHERE id = $2", [now, payment.id]);
          await tx.run(
            `UPDATE teaching_confirmations
             SET status = 'cancelled', cancelled_at = $1, cancel_reason = 'Admin hoàn tiền giải quyết tranh chấp'
             WHERE id = $2`,
            [now, cls.id]
          );
          await tx.run(
            `UPDATE tutor_wallets
             SET escrow_balance = GREATEST(0, escrow_balance - $1), updated_at = $2
             WHERE tutor_id = $3`,
            [netAmount, now, payment.tutor_id]
          );
          const tutorWallet = await tx.get('SELECT escrow_balance FROM tutor_wallets WHERE tutor_id = $1', [payment.tutor_id]);
          await tx.run(
            `INSERT INTO wallet_transactions (id, tutor_id, payment_id, type, amount, balance_after, note, created_at)
             VALUES ($1, $2, $3, 'escrow_refund', $4, $5, $6, $7)`,
            [randomUUID(), payment.tutor_id, payment.id, -netAmount, Number(tutorWallet?.escrow_balance ?? 0), `Admin hoàn tiền (${payment.order_code})`, now]
          );

          await tx.run(
            `INSERT INTO tutor_wallets (tutor_id, available_balance, escrow_balance, pending_withdrawal_balance, refund_balance, updated_at)
             VALUES ($1, 0, 0, 0, $2, $3)
             ON CONFLICT (tutor_id)
             DO UPDATE SET refund_balance = tutor_wallets.refund_balance + EXCLUDED.refund_balance, updated_at = EXCLUDED.updated_at`,
            [payment.payer_user_id, fullAmount, now]
          );
          const learnerWallet = await tx.get('SELECT refund_balance FROM tutor_wallets WHERE tutor_id = $1', [payment.payer_user_id]);
          await tx.run(
            `INSERT INTO wallet_transactions (id, tutor_id, payment_id, type, amount, balance_after, note, created_at)
             VALUES ($1, $2, $3, 'refund_credit', $4, $5, $6, $7)`,
            [randomUUID(), payment.payer_user_id, payment.id, fullAmount, Number(learnerWallet?.refund_balance ?? fullAmount), `Admin hoàn tiền lớp "${cls.title}" (${payment.order_code})`, now]
          );
        }

        const fresh = await tx.get('SELECT * FROM payments WHERE id = $1', [payment.id]);
        return { payment: fresh, cls };
      });

      const participants = [outcome.cls.learner_id, outcome.cls.tutor_id];
      emitToConversation?.(outcome.cls.conversation_id, 'class:updated', { confirmationId: outcome.cls.id });
      emitToUsers?.(participants, 'payment:updated', { paymentId: outcome.payment.id });
      emitToUsers?.(participants, 'wallet:updated', {});
      emitToRole?.('admin', 'payments', {});
      emitAll?.('catalog', {});

      res.json(formatPayment(outcome.payment));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/admin/withdrawals — Admin lists all withdrawal requests
  router.get('/admin/withdrawals', auth.requireRole('admin'), async (_req, res, next) => {
    try {
      const rows = await db.all(
        `SELECT w.*, a.name AS account_name, a.email AS account_email
         FROM withdrawal_requests w
         JOIN accounts a ON a.id = w.account_id
         ORDER BY CASE WHEN w.status = 'pending' THEN 0 ELSE 1 END, w.created_at DESC`
      );
      res.json(rows.map(formatWithdrawal));
    } catch (err) {
      next(err);
    }
  });

  // POST /api/admin/withdrawals/:id/review — Admin approves or rejects withdrawal request
  router.post('/admin/withdrawals/:id/review', auth.requireRole('admin'), async (req, res, next) => {
    try {
      const admin = req.account;
      const decision = str(req.body?.decision, 'Quyết định', 1, 20);
      if (!['approved', 'rejected'].includes(decision)) fail(400, 'Quyết định phải là approved hoặc rejected.');
      const note = str(req.body?.note ?? '', 'Ghi chú', 0, 400);
      const now = Date.now();

      const updated = await db.withTransaction(async tx => {
        const w = await tx.get('SELECT * FROM withdrawal_requests WHERE id = $1', [req.params.id]);
        if (!w) fail(404, 'Không tìm thấy yêu cầu rút tiền.');
        if (w.status !== 'pending') fail(409, 'Yêu cầu rút tiền này đã được xử lý.');

        const amount = Number(w.amount);
        if (decision === 'approved') {
          await tx.run(
            `UPDATE tutor_wallets
             SET pending_withdrawal_balance = GREATEST(0, pending_withdrawal_balance - $1), updated_at = $2
             WHERE tutor_id = $3`,
            [amount, now, w.account_id]
          );
          await tx.run(
            `INSERT INTO wallet_transactions (id, tutor_id, payment_id, type, amount, balance_after, note, created_at)
             VALUES ($1, $2, NULL, 'withdrawal_approved', $3, 0, $4, $5)`,
            [randomUUID(), w.account_id, -amount, note || `Đã chuyển khoản rút ${amount.toLocaleString('vi-VN')}đ`, now]
          );
          if (w.bank_account_id) {
            await tx.run(
              'UPDATE bank_accounts SET verified = 1, verified_at = COALESCE(verified_at, $1) WHERE id = $2',
              [now, w.bank_account_id]
            );
          }
        } else {
          await tx.run(
            `UPDATE tutor_wallets
             SET pending_withdrawal_balance = GREATEST(0, pending_withdrawal_balance - $1),
                 available_balance = available_balance + $1,
                 updated_at = $2
             WHERE tutor_id = $3`,
            [amount, now, w.account_id]
          );
          const wallet = await tx.get('SELECT available_balance FROM tutor_wallets WHERE tutor_id = $1', [w.account_id]);
          await tx.run(
            `INSERT INTO wallet_transactions (id, tutor_id, payment_id, type, amount, balance_after, note, created_at)
             VALUES ($1, $2, NULL, 'withdrawal_rejected', $3, $4, $5, $6)`,
            [randomUUID(), w.account_id, amount, Number(wallet?.available_balance ?? amount), note || `Hoàn lại số dư do từ chối yêu cầu rút tiền`, now]
          );
        }

        await tx.run(
          'UPDATE withdrawal_requests SET status = $1, note = $2, reviewed_by = $3, reviewed_at = $4 WHERE id = $5',
          [decision, note, admin.id, now, w.id]
        );
        return tx.get(
          `SELECT wr.*, a.name AS account_name, a.email AS account_email
           FROM withdrawal_requests wr JOIN accounts a ON a.id = wr.account_id WHERE wr.id = $1`,
          [w.id]
        );
      });

      emitToUsers?.([updated.account_id], 'wallet:updated', {});
      emitToUsers?.([updated.account_id], 'account', {});
      emitToRole?.('admin', 'withdrawals', {});
      res.json(formatWithdrawal(updated));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
