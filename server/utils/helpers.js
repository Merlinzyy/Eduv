import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { projectRoot } from '../config/env.js';

export const DAY_MS = 86_400_000;

export const subjects = [
  'Toán', 'Tiếng Anh', 'Ngữ văn', 'Vật lý', 'Hóa học',
  'Tin học', 'IELTS', 'Sinh học', 'Lịch sử', 'Địa lý', 'Môn khác',
];

export const fieldLabels = {
  title: 'Tiêu đề tin đăng',
  subjects: 'Môn nhận dạy',
  mode: 'Hình thức dạy',
  rate: 'Học phí',
  qualification: 'Trình độ / bằng cấp',
  experience: 'Kinh nghiệm giảng dạy',
  bio: 'Giới thiệu',
  city: 'Tỉnh / Thành phố',
  district: 'Quận / Huyện hoặc khu vực',
  coordinates: 'Vị trí ghim trên bản đồ',
};

export const reviewFields = {
  apply: Object.keys(fieldLabels),
  location: ['city', 'district', 'coordinates'],
  resign: [],
};

const catalog = JSON.parse(readFileSync(resolve(projectRoot, 'db', 'places.json'), 'utf8')).map((row, index) => {
  const [name, city, lat, lng, zoom, kind, aliases] = row;
  return { id: index + 1, name, city, lat, lng, zoom, kind, aliases };
});

export const cities = catalog.filter(place => place.kind === 'ADM1');

export class HttpError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const fail = (status, message, details = null) => {
  throw new HttpError(status, message, details);
};

export function str(value, label, min, max) {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max) {
    fail(400, `${label} cần có từ ${min} đến ${max} ký tự.`);
  }
  return value.trim();
}

export function num(value, label, min, max, integer = false) {
  if (value === '' || value === null || value === undefined || !['number', 'string'].includes(typeof value)) {
    fail(400, `Vui lòng nhập ${label.toLowerCase()}.`);
  }
  const result = Number(value);
  if (!Number.isFinite(result) || result < min || result > max || (integer && !Number.isInteger(result))) {
    fail(400, `${label} không hợp lệ.`);
  }
  return result;
}

export function fold(value = '') {
  return String(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9,]+/g, ' ')
    .trim();
}

export const placeKey = value => fold(value).replace(/^(?:thanh pho|tinh|quan|huyen|thi xa|tp|q)\s+/, '');
const placeKeys = place => [place.name, ...place.aliases].map(placeKey);
const cleanPlace = ({ aliases, ...place }) => place;

export function findAreas(query) {
  if (!query) return cities.map(cleanPlace);
  const [name, city] = query.split(',', 2).map(placeKey);
  if (!name) return [];
  const cityMatch = city && cities.find(place => placeKeys(place).includes(city));
  const candidates = city ? catalog.filter(place => place.city === cityMatch?.city || placeKey(place.city) === city) : catalog;
  const exact = candidates.filter(place => placeKeys(place).includes(name));
  const matches = exact.length ? exact : candidates.filter(place => placeKeys(place).some(key => key.startsWith(name)));
  return matches.slice(0, 24).map(cleanPlace);
}

export function validateLocation(data) {
  const city = str(data.city, fieldLabels.city, 2, 100);
  const district = str(data.district, fieldLabels.district, 1, 100);
  const canonical = cities.find(place => placeKeys(place).includes(placeKey(city)));
  if (!canonical) fail(400, 'Vui lòng nhập tên Tỉnh / Thành phố tại Việt Nam.');
  return {
    city: canonical.city,
    district,
    lat: num(data.lat, 'Vĩ độ', -90, 90),
    lng: num(data.lng, 'Kinh độ', -180, 180),
  };
}

export function validateListing(data) {
  const title = str(data.title, fieldLabels.title, 6, 110);
  const tags = Array.isArray(data.subjects) ? [...new Set(data.subjects)] : [];
  if (!tags.length || !tags.every(subject => subjects.includes(subject))) {
    fail(400, 'Vui lòng chọn ít nhất một môn nhận dạy hợp lệ.');
  }
  if (!['online', 'offline', 'both'].includes(data.mode)) {
    fail(400, 'Vui lòng chọn hình thức dạy.');
  }
  return {
    title,
    subjects: tags,
    mode: data.mode,
    rate: num(data.rate, 'Học phí', 1000, 10_000_000, true),
    qualification: str(data.qualification, fieldLabels.qualification, 2, 160),
    experience: num(data.experience, 'Số năm kinh nghiệm', 0, 80, true),
    bio: str(data.bio, 'Giới thiệu', 12, 1500),
  };
}

export const accountSelect = `
  SELECT a.*,
    CASE
      WHEN ad.account_id IS NOT NULL THEN 'admin'
      WHEN t.account_id IS NOT NULL THEN 'tutor'
      WHEN u.account_id IS NOT NULL THEN 'user'
    END AS role
  FROM accounts a
  LEFT JOIN admins ad ON ad.account_id = a.id
  LEFT JOIN tutors t ON t.account_id = a.id
  LEFT JOIN users u ON u.account_id = a.id
`;

export const listingSelect = `
  SELECT l.*, a.name, l.current_students_count AS students,
    EXISTS (
      SELECT 1 FROM requests r
      WHERE r.account_id = l.account_id AND r.kind = 'resign' AND r.status = 'pending'
    ) AS resign_pending
  FROM listings l
  JOIN accounts a ON a.id = l.account_id
  JOIN tutors t ON t.account_id = l.account_id
`;

export function formatListing(row) {
  const {
    account_id, updated_at, latitude, longitude, subjects: tags,
    review_count, visible, current_students_count, students, resign_pending, ...fields
  } = row;
  return {
    id: account_id,
    ...fields,
    students: Number(students ?? current_students_count ?? 0),
    rate: Number(fields.rate),
    experience: Number(fields.experience),
    rating: fields.rating == null ? null : Number(fields.rating),
    lat: Number(latitude),
    lng: Number(longitude),
    subjects: typeof tags === 'string' ? JSON.parse(tags) : tags,
    reviewCount: Number(review_count ?? 0),
    resignPending: Boolean(resign_pending),
    updatedAt: Number(updated_at),
  };
}

export function readRequest(row) {
  if (!row) return null;
  const { account_id, created_at, reviewed_at, reviewed_by, ...record } = row;
  return {
    ...record,
    accountId: account_id,
    createdAt: Number(created_at),
    reviewedAt: reviewed_at == null ? null : Number(reviewed_at),
    payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
    fields: typeof row.fields === 'string' ? JSON.parse(row.fields) : row.fields,
  };
}

export async function checkTutorResignBlockers(db, tutorId) {
  const openClass = await db.get(
    `SELECT COUNT(*) AS cnt FROM teaching_confirmations
     WHERE tutor_id = $1 AND status IN ('pending', 'awaiting_payment', 'active')
       AND learner_id NOT LIKE 'sample-%'`,
    [tutorId]
  );
  const heldPayment = await db.get(
    "SELECT COUNT(*) AS cnt FROM payments WHERE tutor_id = $1 AND status = 'held_in_escrow'",
    [tutorId]
  );
  const wallet = await db.get(
    'SELECT available_balance, escrow_balance, pending_withdrawal_balance, refund_balance FROM tutor_wallets WHERE tutor_id = $1',
    [tutorId]
  );
  const pendingWithdrawal = await db.get(
    "SELECT COUNT(*) AS cnt FROM withdrawal_requests WHERE account_id = $1 AND status = 'pending'",
    [tutorId]
  );

  const reasons = [];
  if (Number(openClass?.cnt ?? 0) > 0) {
    reasons.push('vẫn còn khóa học chưa hoàn tất');
  }
  if (Number(heldPayment?.cnt ?? 0) > 0 || Number(wallet?.escrow_balance ?? 0) > 0) {
    reasons.push('vẫn còn học phí đang tạm giữ (Escrow)');
  }
  if (
    Number(wallet?.available_balance ?? 0) > 0 ||
    Number(wallet?.refund_balance ?? 0) > 0 ||
    Number(wallet?.pending_withdrawal_balance ?? 0) > 0 ||
    Number(pendingWithdrawal?.cnt ?? 0) > 0
  ) {
    reasons.push('số dư ví gia sư chưa được rút hết về 0đ');
  }

  return reasons;
}

export async function accountStatus(db, account) {
  if (!account) return null;
  const recent = await db.all(
    'SELECT * FROM requests WHERE account_id = $1 ORDER BY created_at DESC LIMIT 8',
    [account.id]
  );
  const ownListing = account.role === 'tutor'
    ? await db.get(`${listingSelect} WHERE l.account_id = $1`, [account.id])
    : null;

  let wallet = null;
  if (account.role === 'tutor' || account.role === 'user') {
    wallet = await db.get(
      'SELECT available_balance, escrow_balance, pending_withdrawal_balance, refund_balance, updated_at FROM tutor_wallets WHERE tutor_id = $1',
      [account.id]
    );
  }

  let accountCounts;
  if (account.role === 'admin') {
    const counts = await db.get(`
      SELECT
        (SELECT COUNT(*) FROM accounts) AS total,
        (SELECT COUNT(*) FROM users) AS "user",
        (SELECT COUNT(*) FROM tutors) AS tutor,
        (SELECT COUNT(*) FROM admins) AS admin
    `);
    accountCounts = {
      total: Number(counts.total),
      user: Number(counts.user),
      tutor: Number(counts.tutor),
      admin: Number(counts.admin),
    };
  }

  return {
    id: account.id,
    name: account.name,
    email: account.email,
    role: account.role,
    blockedUntil: Number(account.blocked_until ?? 0),
    lastSeenAt: account.last_seen_at == null ? null : Number(account.last_seen_at),
    ...(account.role === 'admin' ? { accountCounts } : {}),
    requests: recent.map(readRequest),
    listing: ownListing ? formatListing(ownListing) : null,
    wallet: wallet ? {
      availableBalance: Number(wallet.available_balance),
      escrowBalance: Number(wallet.escrow_balance),
      pendingWithdrawalBalance: Number(wallet.pending_withdrawal_balance ?? 0),
      refundBalance: Number(wallet.refund_balance ?? 0),
      updatedAt: Number(wallet.updated_at),
    } : {
      availableBalance: 0,
      escrowBalance: 0,
      pendingWithdrawalBalance: 0,
      refundBalance: 0,
      updatedAt: null,
    },
  };
}
