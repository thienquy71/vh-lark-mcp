/**
 * Kiểm API dashboard /admin trên database THẬT: chèn vài dòng log đánh dấu,
 * gọi summary / users / logs bằng một phiên admin thử, đối chiếu con số, rồi
 * xoá sạch dòng thử.
 *
 *   docker compose exec lark-mcp node test/admin-api.js
 *
 * Không đụng tới ADMIN_OPEN_IDS thật: bài này tự đặt một admin giả CHỈ trong
 * tiến trình test, và dựng router trên một cổng riêng.
 */
import express from 'express';
import pg from 'pg';

const ADMIN = 'ou_selftest_admin';
process.env.ADMIN_OPEN_IDS = ADMIN; // phải đặt TRƯỚC khi import admin.js
const { buildAdminRouter, sessionCookieFor } = await import('../src/admin.js');
const { dbLogSchema: S, closeDbLog, ensureDbSchema } = await import('../src/logdb.js');

let fail = 0;
const ok = (l, d = '') => console.log(`[OK]   ${l}${d ? ' → ' + d : ''}`);
const bad = (l, d = '') => (fail++, console.log(`[FAIL] ${l}${d ? ' → ' + d : ''}`));
const expect = (label, got, want) => (got === want ? ok(label, String(got)) : bad(label, `được ${got}, cần ${want}`));

const TAG = `selftest-admin-${Date.now()}`;
const db = new pg.Client({ connectionString: process.env.LOG_DATABASE_URL });
await db.connect();
await ensureDbSchema();

// 5 lượt gọi (3 OK, 2 lỗi) của 2 người, 1 dòng canary phải bị loại mặc định
const rows = [
  ['ou_t1', 'tool_a', true, null],
  ['ou_t1', 'tool_a', true, null],
  ['ou_t1', 'tool_b', false, '99991679'],
  ['ou_t2', 'tool_a', true, null],
  ['ou_t2', 'tool_b', false, '1254302'],
];
for (const [o, t, k, code] of rows) {
  await db.query(
    `insert into ${S}.audit_logs (open_id, user_name, client_id, client_app, tool_name, args, ok, error_msg, lark_code, duration_ms)
     values ($1, $2, 'c-test', 'selftest', $3, $4, $5, $6, $7, 100)`,
    [o, TAG, t, JSON.stringify({ tag: TAG }), k, k ? null : 'lỗi thử', code],
  );
}
await db.query(
  `insert into ${S}.audit_logs (open_id, user_name, client_id, tool_name, ok, duration_ms) values ('ou_t1', $1, 'canary', 'tool_a', true, 5)`,
  [TAG],
);
await db.query(
  `insert into ${S}.machines (machine_id, user_id, username, client_id, client_app, status) values ($1, 'ou_t1', $2, 'c-test', 'selftest', 'active')`,
  [`url-${TAG}`, TAG],
);

const app = express().use(buildAdminRouter());
const srv = app.listen(0);
const base = `http://127.0.0.1:${srv.address().port}`;
const cookie = sessionCookieFor({ openId: ADMIN, name: 'selftest' });
const get = async (path, withCookie = true) => {
  const r = await fetch(base + path, { headers: withCookie ? { cookie } : {} });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

try {
  expect('không cookie → 401', (await get('/admin/api/summary', false)).status, 401);

  const q = `q=${encodeURIComponent(TAG)}`;
  const sum = await get(`/admin/api/summary?${q}`);
  expect('summary 200', sum.status, 200);
  const k = sum.body.kpi || {};
  expect('lượt gọi (bỏ canary)', k.calls, 5);
  expect('lượt lỗi', k.errors, 2);
  expect('người dùng', k.users, 2);
  expect('số ngày có dữ liệu', (sum.body.daily || []).length, 1);
  expect('top tool đầu tiên', sum.body.tools?.[0]?.tool_name, 'tool_a');
  expect('lỗi theo mã', (sum.body.errors || []).length, 2);

  const withCanary = await get(`/admin/api/summary?${q}&canary=1`);
  expect('gồm canary', withCanary.body.kpi?.calls, 6);

  const errOnly = await get(`/admin/api/summary?${q}&status=err`);
  expect('chỉ lỗi', errOnly.body.kpi?.calls, 2);

  const byUser = await get(`/admin/api/summary?${q}&user=ou_t2`);
  expect('lọc theo người', byUser.body.kpi?.calls, 2);

  const logs = await get(`/admin/api/logs?${q}`);
  expect('logs 200', logs.status, 200);
  expect('logs total', logs.body.total, 5);

  const users = await get(`/admin/api/users?${q}`);
  const u = (users.body.rows || []).find((r) => r.username === TAG);
  u ? expect('users: lượt gọi của chỗ cắm', u.calls, 3) : bad('users', 'không thấy dòng machines thử');

  // Ký tự đặc biệt trong ô tìm kiếm không được làm vỡ câu SQL
  expect('tìm với %_\\\'', (await get(`/admin/api/summary?q=${encodeURIComponent("%_\\'x")}`)).status, 200);
} catch (e) {
  bad('lỗi không mong đợi', e.message);
} finally {
  srv.close();
  await db.query(`delete from ${S}.audit_logs where user_name = $1`, [TAG]);
  await db.query(`delete from ${S}.machines where machine_id = $1`, [`url-${TAG}`]);
  await db.end();
  await closeDbLog();
}

console.log(`\n${fail ? fail + ' phép HỎNG' : 'tất cả qua (đã xoá dòng thử)'}`);
process.exit(fail ? 1 : 0);
