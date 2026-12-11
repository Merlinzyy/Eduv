import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import bcrypt from 'bcryptjs';
import { projectRoot } from './env.js';
import { migrateLegacyDisputes } from '../services/attendanceService.js';

export const DEMO_PASSWORD = 'EduvDemo2026!';

const DEMO_PROFILES = [
  ['linh', 'Nguyễn Thảo Linh', 'Gia sư Toán THCS và THPT', ['Toán', 'Vật lý'], 'both', 180000, 'Đại học Sư phạm TP.HCM', 5, 'Quận 3', 10.78258, 106.68489, 4.9, 28, 12],
  ['minh', 'Trần Đức Minh', 'Tiếng Anh giao tiếp và IELTS', ['Tiếng Anh', 'IELTS'], 'online', 220000, 'Đại học Ngoại thương, IELTS 8.0', 4, 'Bình Thạnh', 10.80089, 106.70985, 5.0, 19, 8],
  ['anh', 'Lê Ngọc Anh', 'Ngữ văn và kỹ năng viết', ['Ngữ văn'], 'both', 160000, 'Đại học Khoa học Xã hội và Nhân văn', 3, 'Quận 1', 10.77487, 106.70181, 4.9, 16, 6],
  ['huy', 'Phạm Quốc Huy', 'Vật lý và Toán luyện thi', ['Vật lý', 'Toán'], 'offline', 200000, 'Đại học Bách khoa TP.HCM', 6, 'Phú Nhuận', 10.79429, 106.67439, 4.8, 22, 9],
  ['mai', 'Võ Thanh Mai', 'Hóa học từ cơ bản đến nâng cao', ['Hóa học'], 'both', 175000, 'Đại học Khoa học Tự nhiên', 4, 'Tân Bình', 10.80309, 106.65397, 4.9, 13, 7],
  ['nam', 'Đỗ Hoàng Nam', 'Lập trình Scratch và Python', ['Tin học'], 'online', 190000, 'Đại học Công nghệ Thông tin', 4, 'Thủ Đức', 10.79415, 106.73318, 4.8, 12, 5],
];

export function hashPassword(password) {
  return bcrypt.hashSync(password, 10);
}

export async function hashPasswordAsync(password) {
  return bcrypt.hash(password, 10);
}

export function verifyPassword(password, hash) {
  if (!password || !hash || !hash.startsWith('$2')) return false;
  return bcrypt.compareSync(password, hash);
}

export async function verifyPasswordAsync(password, hash) {
  if (!password || !hash || !hash.startsWith('$2')) return false;
  return bcrypt.compare(password, hash);
}

export async function initDatabase(db, options = {}) {
  if (db.ensureSchema) await db.ensureSchema();
  const ddl = readFileSync(resolve(projectRoot, 'database', 'schema.sql'), 'utf8');
  await db.exec(ddl);
  await migrateLegacyDisputes(db);

  const shouldSeedDemo = options.demo ?? (process.env.EDUV_DEMO !== '0');
  if (shouldSeedDemo) {
    await seedDemoData(db);
  }

  const adminEmail = options.adminEmail ?? process.env.EDUV_ADMIN_EMAIL;
  const adminPassword = options.adminPassword ?? process.env.EDUV_ADMIN_PASSWORD;
  if (adminEmail && adminPassword) {
    await bootstrapAdmin(db, adminEmail, adminPassword);
  }
}

async function bootstrapAdmin(db, rawEmail, password) {
  const email = rawEmail.trim().toLowerCase();
  if (password.length < 12 || password.length > 128) {
    throw new Error('EDUV_ADMIN_PASSWORD phải có từ 12 đến 128 ký tự.');
  }
  const existing = await db.get('SELECT 1 AS ok FROM accounts WHERE email = $1', [email]);
  if (existing) return;

  const hashed = await hashPasswordAsync(password);
  await db.withTransaction(async tx => {
    const id = randomUUID();
    await tx.run(
      'INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)',
      [id, 'Quản trị EduV', email, hashed]
    );
    await tx.run('INSERT INTO admins (account_id) VALUES ($1)', [id]);
  });
}

export async function seedDemoData(db) {
  const alreadySeeded = await db.get("SELECT 1 AS ok FROM accounts WHERE id = 'demo-admin'");
  if (alreadySeeded) return;

  const passwordHash = await hashPasswordAsync(DEMO_PASSWORD);
  const now = Date.now();

  await db.withTransaction(async tx => {
    await tx.run(
      'INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING',
      ['demo-admin', 'Quản trị EduV', 'admin@eduv.test', passwordHash]
    );
    await tx.run('INSERT INTO admins (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', ['demo-admin']);

    await tx.run(
      'INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING',
      ['demo-learner', 'Minh An', 'hvien@eduv.test', passwordHash]
    );
    await tx.run('INSERT INTO users (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', ['demo-learner']);
    await tx.run(
      'INSERT INTO tutor_wallets (tutor_id, available_balance, escrow_balance, pending_withdrawal_balance, refund_balance, updated_at) VALUES ($1, 0, 0, 0, 0, $2) ON CONFLICT (tutor_id) DO NOTHING',
      ['demo-learner', now]
    );

    for (const [index, profile] of DEMO_PROFILES.entries()) {
      const [id, name, title, subjects, mode, rate, qualification, experience, district, lat, lng, rating, reviewCount, activeCount] = profile;
      await tx.run(
        'INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING',
        [id, name, `${id}@eduv.test`, passwordHash]
      );
      await tx.run('INSERT INTO tutors (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', [id]);
      await tx.run(
        'INSERT INTO tutor_wallets (tutor_id, available_balance, escrow_balance, pending_withdrawal_balance, refund_balance, updated_at) VALUES ($1, 0, 0, 0, 0, $2) ON CONFLICT (tutor_id) DO NOTHING',
        [id, now]
      );
      await tx.run(
        `INSERT INTO listings (
          account_id, title, subjects, mode, rate, qualification, experience, bio,
          city, district, latitude, longitude, portrait, rating, review_count,
          current_students_count, visible, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 1, $17)
        ON CONFLICT (account_id) DO NOTHING`,
        [
          id,
          title,
          JSON.stringify(subjects),
          mode,
          rate,
          qualification,
          experience,
          `${name} có ${experience} năm kinh nghiệm giảng dạy và xây dựng lộ trình theo mục tiêu của từng học viên. Mỗi buổi học có phần ôn tập, thực hành và trao đổi để theo dõi tiến bộ.`,
          'TP. Hồ Chí Minh',
          district,
          lat,
          lng,
          index,
          rating,
          reviewCount,
          activeCount,
          now - index,
        ]
      );

      for (let i = 0; i < activeCount; i++) {
        const studentId = `sample-${id}-${i + 1}`;
        const convId = `class-${studentId}`;
        await tx.run(
          'INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING',
          [studentId, `Học viên mẫu ${i + 1}`, `${studentId}@eduv.test`, '!']
        );
        await tx.run('INSERT INTO users (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', [studentId]);
        await tx.run(
          'INSERT INTO conversations (id, learner_id, tutor_id, updated_at) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING',
          [convId, studentId, id, now - 1000 - i]
        );
        await tx.run(
          `INSERT INTO teaching_confirmations (
            id, conversation_id, learner_id, tutor_id, listing_id,
            title, subject, total_sessions, agreed_hourly_rate, total_amount,
            tutor_confirmed, learner_confirmed, status, created_at, confirmed_at, activated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 8, $8, $9, 1, 1, 'active', $10, $10, $10)
          ON CONFLICT (id) DO NOTHING`,
          [
            `tc-${studentId}`,
            convId,
            studentId,
            id,
            id,
            title,
            subjects[0],
            rate,
            rate * 8,
            now - 1000 - i,
          ]
        );
      }
    }
  });
}
