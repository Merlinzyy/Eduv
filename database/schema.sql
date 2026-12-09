-- EduV / YoTutor PostgreSQL Schema (Supabase Cloud PostgreSQL Only)

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  blocked_until BIGINT NOT NULL DEFAULT 0,
  last_seen_at BIGINT
);

CREATE TABLE IF NOT EXISTS admins (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS users (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tutors (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS listings (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  subjects TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('online', 'offline', 'both')),
  rate INTEGER NOT NULL CHECK (rate > 0),
  qualification TEXT NOT NULL,
  experience INTEGER NOT NULL CHECK (experience >= 0),
  bio TEXT NOT NULL,
  city TEXT NOT NULL,
  district TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  portrait INTEGER CHECK (portrait BETWEEN 0 AND 5),
  rating DOUBLE PRECISION CHECK (rating BETWEEN 0 AND 5),
  review_count INTEGER NOT NULL DEFAULT 0,
  current_students_count INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('apply', 'location', 'resign')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  payload TEXT NOT NULL,
  fields TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  reviewed_by TEXT REFERENCES admins(account_id),
  reviewed_at BIGINT
);
CREATE UNIQUE INDEX IF NOT EXISTS requests_one_pending ON requests (account_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  tutor_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  updated_at BIGINT NOT NULL,
  archived_at BIGINT,
  CHECK (learner_id <> tutor_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS conversations_one_active ON conversations (learner_id, tutor_id) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS conversations_by_tutor ON conversations (tutor_id);
CREATE INDEX IF NOT EXISTS conversations_by_learner ON conversations (learner_id);

CREATE TABLE IF NOT EXISTS conversation_nicknames (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  nickname TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE (conversation_id, owner_user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',
  message_type TEXT NOT NULL DEFAULT 'text' CHECK (message_type IN ('text', 'image', 'file', 'link', 'system')),
  attachment_url TEXT,
  attachment_name TEXT,
  attachment_mime TEXT,
  attachment_size INTEGER,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  read_at BIGINT,
  sent_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages (conversation_id, sent_at);
CREATE INDEX IF NOT EXISTS messages_unread_idx ON messages (conversation_id, is_read, sender_id);

CREATE TABLE IF NOT EXISTS teaching_confirmations (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  learner_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  tutor_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  listing_id TEXT NOT NULL REFERENCES listings(account_id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  subject TEXT NOT NULL,
  schedule_note TEXT NOT NULL DEFAULT '',
  total_sessions INTEGER NOT NULL CHECK (total_sessions > 0),
  agreed_hourly_rate INTEGER NOT NULL CHECK (agreed_hourly_rate > 0),
  total_amount INTEGER NOT NULL CHECK (total_amount > 0),
  tutor_confirmed INTEGER NOT NULL DEFAULT 1 CHECK (tutor_confirmed IN (0, 1)),
  learner_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (learner_confirmed IN (0, 1)),
  tutor_completed INTEGER NOT NULL DEFAULT 0 CHECK (tutor_completed IN (0, 1)),
  learner_completed INTEGER NOT NULL DEFAULT 0 CHECK (learner_completed IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'awaiting_payment', 'active', 'completed', 'cancelled')),
  created_at BIGINT NOT NULL,
  confirmed_at BIGINT,
  activated_at BIGINT,
  completed_at BIGINT,
  cancelled_at BIGINT,
  cancel_reason TEXT NOT NULL DEFAULT '',
  dispute_reason TEXT NOT NULL DEFAULT '',
  dispute_requested_by TEXT REFERENCES accounts(id),
  dispute_requested_at BIGINT
);
ALTER TABLE teaching_confirmations ADD COLUMN IF NOT EXISTS dispute_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE teaching_confirmations ADD COLUMN IF NOT EXISTS dispute_requested_by TEXT REFERENCES accounts(id);
ALTER TABLE teaching_confirmations ADD COLUMN IF NOT EXISTS dispute_requested_at BIGINT;

CREATE INDEX IF NOT EXISTS tc_by_conversation ON teaching_confirmations (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tc_by_tutor_status ON teaching_confirmations (tutor_id, status);
CREATE INDEX IF NOT EXISTS tc_by_learner ON teaching_confirmations (learner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  confirmation_id TEXT NOT NULL UNIQUE REFERENCES teaching_confirmations(id) ON DELETE CASCADE,
  payer_user_id TEXT NOT NULL REFERENCES accounts(id),
  tutor_id TEXT NOT NULL REFERENCES accounts(id),
  provider TEXT NOT NULL DEFAULT 'techcombank_ocr',
  order_code TEXT NOT NULL UNIQUE,
  provider_txn_no TEXT,
  amount INTEGER NOT NULL CHECK (amount > 0),
  platform_fee INTEGER NOT NULL DEFAULT 0 CHECK (platform_fee >= 0),
  tutor_net_amount INTEGER NOT NULL CHECK (tutor_net_amount >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'held_in_escrow', 'released', 'refunded', 'failed')),
  created_at BIGINT NOT NULL,
  paid_at BIGINT,
  released_at BIGINT,
  refunded_at BIGINT,
  raw_callback TEXT,
  receipt_path TEXT,
  ocr_result TEXT
);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS receipt_path TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS ocr_result TEXT;

CREATE INDEX IF NOT EXISTS payments_by_tutor ON payments (tutor_id, status);
CREATE INDEX IF NOT EXISTS payments_by_payer ON payments (payer_user_id, created_at DESC);

-- Attendance v1: existing classes retain their original financial policy until both parties opt in.
ALTER TABLE teaching_confirmations ADD COLUMN IF NOT EXISTS attendance_policy_version TEXT NOT NULL DEFAULT '';
ALTER TABLE teaching_confirmations ADD COLUMN IF NOT EXISTS tutor_policy_accepted_at BIGINT;
ALTER TABLE teaching_confirmations ADD COLUMN IF NOT EXISTS learner_policy_accepted_at BIGINT;
ALTER TABLE teaching_confirmations ADD COLUMN IF NOT EXISTS dispute_status TEXT NOT NULL DEFAULT '';
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check CHECK (status IN ('pending', 'held_in_escrow', 'released', 'refunded', 'partially_refunded', 'failed'));

CREATE TABLE IF NOT EXISTS course_sessions (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES teaching_confirmations(id),
  session_number INTEGER NOT NULL CHECK (session_number > 0),
  unit_price INTEGER NOT NULL CHECK (unit_price > 0),
  starts_at BIGINT,
  ends_at BIGINT,
  mode TEXT NOT NULL DEFAULT 'online' CHECK (mode IN ('online', 'offline')),
  schedule_version INTEGER NOT NULL DEFAULT 0,
  proposed_schedule TEXT,
  proposed_by TEXT REFERENCES accounts(id),
  admin_outcome TEXT CHECK (admin_outcome IN ('confirmed', 'not_held')),
  issue_reason TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  UNIQUE (class_id, session_number),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS course_sessions_by_class ON course_sessions(class_id, session_number);
CREATE TABLE IF NOT EXISTS session_attestations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES course_sessions(id),
  schedule_version INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'not_held', 'issue')),
  reason TEXT NOT NULL DEFAULT '',
  evidence_ids TEXT NOT NULL DEFAULT '[]',
  created_at BIGINT NOT NULL,
  UNIQUE (session_id, schedule_version, account_id)
);
CREATE TABLE IF NOT EXISTS attendance_events (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES teaching_confirmations(id),
  session_id TEXT REFERENCES course_sessions(id),
  actor_id TEXT REFERENCES accounts(id),
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS attendance_events_by_class ON attendance_events(class_id, created_at);
CREATE TABLE IF NOT EXISTS course_disputes (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES teaching_confirmations(id),
  requested_by TEXT REFERENCES accounts(id),
  reason TEXT NOT NULL,
  session_ids TEXT NOT NULL DEFAULT '[]',
  evidence_ids TEXT NOT NULL DEFAULT '[]',
  snapshot TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  resolved_at BIGINT,
  resolution_note TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS course_disputes_one_open ON course_disputes(class_id) WHERE resolved_at IS NULL;
ALTER TABLE course_disputes ALTER COLUMN requested_by DROP NOT NULL;
CREATE TABLE IF NOT EXISTS dispute_responses (
  id TEXT PRIMARY KEY,
  dispute_id TEXT NOT NULL REFERENCES course_disputes(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  body TEXT NOT NULL,
  evidence_ids TEXT NOT NULL DEFAULT '[]',
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS payment_settlements (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL UNIQUE REFERENCES payments(id),
  actor_id TEXT NOT NULL REFERENCES accounts(id),
  recognized_amount INTEGER NOT NULL CHECK (recognized_amount >= 0),
  tutor_amount INTEGER NOT NULL CHECK (tutor_amount >= 0),
  refund_amount INTEGER NOT NULL CHECK (refund_amount >= 0),
  fee_amount INTEGER NOT NULL CHECK (fee_amount >= 0),
  note TEXT NOT NULL,
  basis TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS attendance_notifications (
  session_id TEXT NOT NULL REFERENCES course_sessions(id),
  schedule_version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reminder', 'overdue')),
  created_at BIGINT NOT NULL,
  PRIMARY KEY(session_id, schedule_version, kind)
);

CREATE TABLE IF NOT EXISTS tutor_wallets (
  tutor_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  available_balance INTEGER NOT NULL DEFAULT 0 CHECK (available_balance >= 0),
  escrow_balance INTEGER NOT NULL DEFAULT 0 CHECK (escrow_balance >= 0),
  pending_withdrawal_balance INTEGER NOT NULL DEFAULT 0 CHECK (pending_withdrawal_balance >= 0),
  refund_balance INTEGER NOT NULL DEFAULT 0 CHECK (refund_balance >= 0),
  updated_at BIGINT NOT NULL
);
ALTER TABLE tutor_wallets ADD COLUMN IF NOT EXISTS pending_withdrawal_balance INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tutor_wallets ADD COLUMN IF NOT EXISTS refund_balance INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id TEXT PRIMARY KEY,
  tutor_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN (
    'escrow_hold', 'escrow_release', 'escrow_refund',
    'refund_credit', 'withdrawal', 'withdrawal_approved', 'withdrawal_rejected'
  )),
  amount INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS wallet_tx_by_tutor ON wallet_transactions (tutor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bank_accounts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  bank_name TEXT NOT NULL,
  account_no TEXT NOT NULL,
  account_holder TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
  verified_at BIGINT,
  created_at BIGINT NOT NULL,
  UNIQUE(account_id, account_no)
);
CREATE INDEX IF NOT EXISTS bank_accounts_by_account ON bank_accounts (account_id, created_at ASC);

CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  bank_account_id TEXT,
  amount INTEGER NOT NULL CHECK (amount > 0),
  bank_name TEXT NOT NULL,
  bank_account_no TEXT NOT NULL,
  bank_account_holder TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  note TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  reviewed_by TEXT REFERENCES admins(account_id),
  reviewed_at BIGINT
);
ALTER TABLE withdrawal_requests ADD COLUMN IF NOT EXISTS bank_account_id TEXT;
CREATE INDEX IF NOT EXISTS withdrawal_by_account ON withdrawal_requests (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS withdrawal_by_status ON withdrawal_requests (status, created_at DESC);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  confirmation_id TEXT NOT NULL UNIQUE REFERENCES teaching_confirmations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  tutor_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  listing_id TEXT NOT NULL REFERENCES listings(account_id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS reviews_by_tutor ON reviews (tutor_id, created_at DESC);

-- Trigger: tự động cập nhật listings.current_students_count theo teaching_confirmations.status = 'active'
CREATE OR REPLACE FUNCTION fn_update_student_count() RETURNS TRIGGER AS $$
DECLARE
  target_listing TEXT;
BEGIN
  target_listing := COALESCE(NEW.listing_id, OLD.listing_id);
  UPDATE listings
  SET current_students_count = (
    SELECT COUNT(*) FROM teaching_confirmations
    WHERE listing_id = target_listing AND status = 'active'
  )
  WHERE account_id = target_listing;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_update_student_count ON teaching_confirmations;
CREATE TRIGGER trg_update_student_count
AFTER INSERT OR UPDATE OF status OR DELETE ON teaching_confirmations
FOR EACH ROW EXECUTE FUNCTION fn_update_student_count();

-- Trigger: tự động tính lại listings.rating và listings.review_count khi có đánh giá mới/sửa/xóa
CREATE OR REPLACE FUNCTION fn_recalculate_tutor_rating() RETURNS TRIGGER AS $$
DECLARE
  target_listing TEXT;
BEGIN
  target_listing := COALESCE(NEW.listing_id, OLD.listing_id);
  UPDATE listings
  SET
    rating = (SELECT ROUND(AVG(rating)::numeric, 2)::double precision FROM reviews WHERE listing_id = target_listing),
    review_count = (SELECT COUNT(*) FROM reviews WHERE listing_id = target_listing)
  WHERE account_id = target_listing;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_recalculate_tutor_rating ON reviews;
CREATE TRIGGER trg_recalculate_tutor_rating
AFTER INSERT OR UPDATE OR DELETE ON reviews
FOR EACH ROW EXECUTE FUNCTION fn_recalculate_tutor_rating();
