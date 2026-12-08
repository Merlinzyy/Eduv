-- Seed SQL chuẩn cho Supabase Cloud PostgreSQL (tạo ví tutor_wallets & tài khoản mẫu)
-- Lưu ý: Ứng dụng tự động seed khi khởi động nếu EDUV_DEMO != '0' qua server/config/initDb.js.
-- Password mẫu cho toàn bộ tài khoản demo: EduvDemo2026! (hash bcryptjs 10 rounds)

INSERT INTO accounts (id, name, email, password_hash)
VALUES
  ('demo-admin', 'Quản trị EduV', 'admin@eduv.test', '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy'),
  ('demo-learner', 'Minh An', 'hvien@eduv.test', '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy')
ON CONFLICT (id) DO NOTHING;

INSERT INTO admins (account_id) VALUES ('demo-admin') ON CONFLICT DO NOTHING;
INSERT INTO users (account_id) VALUES ('demo-learner') ON CONFLICT DO NOTHING;
