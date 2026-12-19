import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateWithdrawalAmount } from '../server/routes/payments.js';
import { ATTENDANCE_POLICY, policiesAccepted } from '../server/services/attendanceService.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Unit: Tutor withdrawal >= 50,000đ and full-balance < 50,000đ resign exception', () => {
  // Tutor with sufficient balance >= 50k
  assert.throws(() => validateWithdrawalAmount({ role: 'tutor', amount: 10_000, withdrawable: 200_000 }), err => err.status === 400);
  assert.throws(() => validateWithdrawalAmount({ role: 'tutor', amount: 49_999, withdrawable: 200_000 }), err => err.status === 400);
  assert.equal(validateWithdrawalAmount({ role: 'tutor', amount: 50_000, withdrawable: 200_000 }), 50_000);
  assert.equal(validateWithdrawalAmount({ role: 'tutor', amount: 200_000, withdrawable: 200_000 }), 200_000);
  assert.throws(() => validateWithdrawalAmount({ role: 'tutor', amount: 200_001, withdrawable: 200_000 }), err => err.status === 400);

  // Tutor with small balance < 50k (e.g. 35,000đ) -> partial blocked, full allowed
  assert.throws(() => validateWithdrawalAmount({ role: 'tutor', amount: 10_000, withdrawable: 35_000 }), err => err.status === 400);
  assert.equal(validateWithdrawalAmount({ role: 'tutor', amount: 35_000, withdrawable: 35_000 }), 35_000);

  // Tutor with tiny balance < 1,000đ (e.g. 500đ) -> partial blocked, full allowed for resign
  assert.throws(() => validateWithdrawalAmount({ role: 'tutor', amount: 200, withdrawable: 500 }), err => err.status === 400);
  assert.equal(validateWithdrawalAmount({ role: 'tutor', amount: 500, withdrawable: 500 }), 500);
});

test('Unit: Learner withdrawal exempt from 50,000đ minimum (1,000đ floor + full < 1,000đ)', () => {
  assert.equal(validateWithdrawalAmount({ role: 'user', amount: 1_000, withdrawable: 200_000 }), 1_000);
  assert.equal(validateWithdrawalAmount({ role: 'user', amount: 10_000, withdrawable: 200_000 }), 10_000);
  assert.throws(() => validateWithdrawalAmount({ role: 'user', amount: 500, withdrawable: 200_000 }), err => err.status === 400);

  // Learner with tiny balance < 1,000đ
  assert.throws(() => validateWithdrawalAmount({ role: 'user', amount: 200, withdrawable: 500 }), err => err.status === 400);
  assert.equal(validateWithdrawalAmount({ role: 'user', amount: 500, withdrawable: 500 }), 500);
});

test('Unit: Invalid withdrawal amounts rejected with 400', () => {
  for (const bad of [0, -100, 100.5, NaN]) {
    assert.throws(() => validateWithdrawalAmount({ role: 'user', amount: bad, withdrawable: 100_000 }), err => err.status === 400);
    assert.throws(() => validateWithdrawalAmount({ role: 'tutor', amount: bad, withdrawable: 100_000 }), err => err.status === 400);
  }
});

test('Unit: Attendance policy consent requires dual-v1 and both timestamps', () => {
  assert.equal(policiesAccepted({ attendance_policy_version: ATTENDANCE_POLICY, tutor_policy_accepted_at: 1, learner_policy_accepted_at: 2 }), true);
  assert.equal(policiesAccepted({ attendance_policy_version: '', tutor_policy_accepted_at: 1, learner_policy_accepted_at: 2 }), false);
  assert.equal(policiesAccepted({ attendance_policy_version: ATTENDANCE_POLICY, tutor_policy_accepted_at: null, learner_policy_accepted_at: 2 }), false);
  assert.equal(policiesAccepted({ attendance_policy_version: ATTENDANCE_POLICY, tutor_policy_accepted_at: 1, learner_policy_accepted_at: null }), false);
});

test('Static UI: Every icon() & data-icon across public/ exists in ui.js & Techcombank 4-step workflow present', async () => {
  const uiSrc = await fs.readFile(path.join(rootDir, 'public/ui.js'), 'utf8');
  const dialogsSrc = await fs.readFile(path.join(rootDir, 'public/dialogs.js'), 'utf8');
  const htmlSrc = await fs.readFile(path.join(rootDir, 'public/index.html'), 'utf8');

  const iconsBlockMatch = uiSrc.match(/const icons = \{([\s\S]*?)\};/);
  assert.ok(iconsBlockMatch, 'icons map missing in public/ui.js');
  const definedIcons = new Set();
  for (const m of iconsBlockMatch[1].matchAll(/(?:['"]([a-z0-9-]+)['"]|([a-z0-9-]+))\s*:/g)) {
    definedIcons.add(m[1] || m[2]);
  }

  for (const rel of ['public/dialogs.js', 'public/app.js', 'public/chat.js', 'public/attendance.js', 'public/map.js']) {
    const src = await fs.readFile(path.join(rootDir, rel), 'utf8');
    for (const m of src.matchAll(/\bicon\(\s*['"]([a-z0-9-]+)['"]\s*\)/g)) {
      assert.ok(definedIcons.has(m[1]), `Missing icon "${m[1]}" referenced in ${rel}`);
    }
  }

  for (const m of htmlSrc.matchAll(/data-icon(?:|-before)=['"]([a-z0-9-]+)['"]/g)) {
    assert.ok(definedIcons.has(m[1]), `Missing data-icon "${m[1]}" referenced in public/index.html`);
  }

  assert.match(dialogsSrc, /Quy trình xử lý thanh toán/);
  assert.match(dialogsSrc, /Bước 1/);
  assert.match(dialogsSrc, /Bước 2/);
  assert.match(dialogsSrc, /Bước 3/);
  assert.match(dialogsSrc, /Bước 4/);
  assert.match(dialogsSrc, /OCR/);
  assert.match(dialogsSrc, /Escrow/);
});

test('Static UI: Impeccable fixes preserved in public/styles.css (no regressions)', async () => {
  const css = await fs.readFile(path.join(rootDir, 'public/styles.css'), 'utf8');

  assert.doesNotMatch(css, /\.hero h1\s*\{[^}]*letter-spacing:\s*-\.057em/);
  assert.doesNotMatch(css, /\.hero h1\s*\{[^}]*letter-spacing:\s*-\.045em/);
  assert.doesNotMatch(css, /\.explore-heading h2\s*\{[^}]*letter-spacing:\s*-\.045em/);
  assert.doesNotMatch(css, /box-shadow:\s*inset 0 -3px/);
  assert.doesNotMatch(css, /\.brand small\s*\{[^}]*font-size:\s*[78]px/);
  assert.doesNotMatch(css, /font-size:\s*\.6[0-8](?:rem)?\b/);
  assert.doesNotMatch(css, /dialog\s*\{[^}]*90px/);
  assert.doesNotMatch(css, /\.chat-widget\s*\{[^}]*64px/);
  assert.match(css, /\.search\s*\{[^}]*background:\s*transparent;\s*box-shadow:\s*none;/);
  assert.match(css, /\.leaflet-control-attribution\s*\{[^}]*padding:\s*4px 8px/);
  assert.match(css, /\.leaflet-control-attribution\s*\{[^}]*margin:\s*0 8px 8px 0/);
});
