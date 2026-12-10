import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { startDeviceFlow, pollDeviceFlow } from './lark-auth.js';
import { larkApi } from './lark.js';
import { dbLogEnabled, dbLogSchema as S, dbQuery } from './logdb.js';

/**
 * Dashboard theo dõi tại /admin — tương đương trang Admin của web-portal Hapas
 * (tab Người dùng + Audit Logs, lọc theo tên/ngày, phân trang), cộng phần tổng
 * quan: lượt gọi theo ngày, tỉ lệ lỗi, tool/người dùng nhiều nhất, lỗi theo mã.
 * Đọc từ Postgres (logdb.js), không đọc Base: Base có trần số dòng và mỗi lần
 * tải trang là vài trăm call API Lark.
 *
 * ĐĂNG NHẬP BẰNG LARK, không phải mật khẩu chung. Bản Hapas ghi cứng
 * `admin123` trong code — ai đọc được repo là vào được, và không biết ai đã
 * xem. Ở đây dùng lại đúng device flow của connector, rồi chỉ cho vào nếu
 * open_id nằm trong ADMIN_OPEN_IDS. Token Lark của lần đăng nhập này chỉ dùng
 * một lần để hỏi danh tính rồi bỏ — KHÔNG lưu vào store, không đụng tới phiên
 * MCP đang chạy của người đó.
 */

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'admin');
const ADMINS = new Set((process.env.ADMIN_OPEN_IDS || '').split(/[\s,]+/).filter(Boolean));
const TZ = process.env.ADMIN_TZ || 'Asia/Ho_Chi_Minh';
const COOKIE = 'lark_mcp_admin';
const SESSION_MS = 12 * 3600_000;
const SECURE = config.publicUrl.startsWith('https://');

export const adminConfigured = ADMINS.size > 0;

// Khoá ký cookie suy ra từ TOKEN_ENC_KEY: đổi khoá đó thì mọi phiên admin cũng
// mất hiệu lực, đúng như mong đợi. Dev chưa đặt khoá thì sinh tạm theo tiến trình.
const KEY = config.tokenKey
  ? crypto.createHmac('sha256', Buffer.from(config.tokenKey, 'hex')).update('admin-session-v1').digest()
  : crypto.randomBytes(32);

const b64 = (b) => Buffer.from(b).toString('base64url');
const sign = (payload) => b64(crypto.createHmac('sha256', KEY).update(payload).digest());

/**
 * Giá trị cookie phiên cho một admin. Export cho test/admin-api.js — ai gọi
 * được hàm này là đã chạy code trong server, tức đã có TOKEN_ENC_KEY.
 */
export function sessionCookieFor(who) {
  const payload = b64(JSON.stringify({ o: who.openId, n: who.name, e: Date.now() + SESSION_MS }));
  return `${COOKIE}=${payload}.${sign(payload)}`;
}

function issueCookie(res, who) {
  const value = sessionCookieFor(who).slice(COOKIE.length + 1);
  res.set(
    'Set-Cookie',
    `${COOKIE}=${value}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${SECURE ? '; Secure' : ''}`,
  );
}

function readSession(req) {
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  if (!raw) return null;
  const [payload, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!payload || !sig) return null;
  const want = Buffer.from(sign(payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    // Kiểm lại danh sách mỗi request: gỡ ai khỏi ADMIN_OPEN_IDS + restart là
    // người đó mất quyền ngay, không phải đợi cookie hết hạn.
    if (s.e < Date.now() || !ADMINS.has(s.o)) return null;
    return { openId: s.o, name: s.n };
  } catch {
    return null;
  }
}

// ── Đăng nhập: device flow, giống trang /authorize của connector ─────────────
const flows = new Map(); // id → { deviceCode, interval, nextPollAt, expiresAt }
const MAX_FLOWS = 20; // trang công khai — chặn ai đó spam xin device code từ Lark

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of flows) if (v.expiresAt < now) flows.delete(k);
}, 60_000).unref();

// ── Truy vấn ──────────────────────────────────────────────────────────────
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => ymd(new Date(Date.parse(`${s}T00:00:00Z`) + n * 86400_000));

/** Ngày "hôm nay" theo giờ Việt Nam, không theo giờ của container (UTC). */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

function parseFilter(q) {
  const to = DAY.test(q.to || '') ? q.to : today();
  const from = DAY.test(q.from || '') ? q.from : addDays(to, -6);
  return {
    from: from <= to ? from : to,
    to,
    q: String(q.q || '').trim().slice(0, 100),
    status: q.status === 'ok' || q.status === 'err' ? q.status : '',
    tool: String(q.tool || '').slice(0, 100),
    user: String(q.user || '').slice(0, 100),
    canary: q.canary === '1',
  };
}

/** Điều kiện WHERE dùng chung cho mọi khối trên trang — lọc gì thì mọi số liệu cùng đổi theo. */
function where(f, { from = f.from, to = f.to } = {}) {
  const params = [from, to, TZ];
  const cond = [
    'created_at >= ($1::date)::timestamp at time zone $3',
    'created_at < ($2::date + 1)::timestamp at time zone $3',
  ];
  if (!f.canary) cond.push("coalesce(client_id, '') <> 'canary'");
  if (f.status === 'ok') cond.push('ok');
  if (f.status === 'err') cond.push('not ok');
  if (f.q) {
    params.push(`%${f.q.replace(/[\\%_]/g, '\\$&')}%`);
    const p = `$${params.length}`;
    cond.push(`(user_name ilike ${p} or tool_name ilike ${p} or open_id ilike ${p})`);
  }
  if (f.tool) {
    params.push(f.tool);
    cond.push(`tool_name = $${params.length}`);
  }
  if (f.user) {
    params.push(f.user);
    cond.push(`open_id = $${params.length}`);
  }
  return { sql: cond.join(' and '), params };
}

async function summary(f) {
  const days = Math.round((Date.parse(f.to) - Date.parse(f.from)) / 86400_000) + 1;
  const w = where(f);
  const prev = where(f, { from: addDays(f.from, -days), to: addDays(f.from, -1) });
  const T = `${S}.audit_logs`;

  const [kpi, kpiPrev, daily, tools, people, errors] = await Promise.all([
    dbQuery(
      `select count(*)::int calls, count(*) filter (where not ok)::int errors,
              count(distinct open_id)::int users,
              percentile_cont(0.5) within group (order by duration_ms) p50,
              percentile_cont(0.95) within group (order by duration_ms) p95
         from ${T} where ${w.sql}`,
      w.params,
    ),
    dbQuery(
      `select count(*)::int calls, count(*) filter (where not ok)::int errors, count(distinct open_id)::int users
         from ${T} where ${prev.sql}`,
      prev.params,
    ),
    dbQuery(
      `select to_char(created_at at time zone $3, 'YYYY-MM-DD') d,
              count(*) filter (where ok)::int ok, count(*) filter (where not ok)::int err
         from ${T} where ${w.sql} group by 1 order by 1`,
      w.params,
    ),
    dbQuery(
      `select tool_name, count(*)::int n, count(*) filter (where not ok)::int err, round(avg(duration_ms))::int avg_ms
         from ${T} where ${w.sql} group by 1 order by n desc limit 12`,
      w.params,
    ),
    dbQuery(
      `select open_id, max(user_name) user_name, count(*)::int n, count(*) filter (where not ok)::int err,
              max(created_at) last_call
         from ${T} where ${w.sql} group by open_id order by n desc limit 12`,
      w.params,
    ),
    dbQuery(
      `select coalesce(lark_code, '—') code, count(*)::int n, max(error_msg) sample
         from ${T} where ${w.sql} and not ok group by 1 order by n desc limit 10`,
      w.params,
    ),
  ]);

  return {
    range: { from: f.from, to: f.to, days, tz: TZ },
    kpi: { ...kpi.rows[0], prev: kpiPrev.rows[0] },
    daily: daily.rows,
    tools: tools.rows,
    people: people.rows,
    errors: errors.rows,
  };
}

async function users(f) {
  const w = where(f);
  const r = await dbQuery(
    `select m.machine_id, m.user_id, m.username, m.client_app, m.client_id, m.version, m.status,
            m.installed_at, m.last_seen, coalesce(s.n, 0)::int calls, coalesce(s.err, 0)::int errors
       from ${S}.machines m
       left join (
         select open_id, client_id, count(*) n, count(*) filter (where not ok) err
           from ${S}.audit_logs where ${w.sql} group by 1, 2
       ) s on s.open_id = m.user_id and s.client_id = m.client_id
      order by m.last_seen desc
      limit 500`,
    w.params,
  );
  const q = f.q.toLowerCase();
  return {
    rows: q
      ? r.rows.filter((x) => `${x.username || ''} ${x.user_id || ''} ${x.client_app || ''}`.toLowerCase().includes(q))
      : r.rows,
  };
}

const PAGE = 50;
async function logs(f, page) {
  const w = where(f);
  const p = Math.max(1, Math.min(10_000, Number(page) || 1));
  const [total, rows] = await Promise.all([
    dbQuery(`select count(*)::int n from ${S}.audit_logs where ${w.sql}`, w.params),
    dbQuery(
      `select id, created_at, user_name, open_id, client_app, tool_name, ok, error_msg, lark_code, duration_ms, args
         from ${S}.audit_logs where ${w.sql}
        order by created_at desc limit ${PAGE} offset ${(p - 1) * PAGE}`,
      w.params,
    ),
  ]);
  return { page: p, pageSize: PAGE, total: total.rows[0].n, rows: rows.rows };
}

// ── Router ────────────────────────────────────────────────────────────────
export function buildAdminRouter() {
  const r = express.Router();

  r.use('/admin', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    // Không script/style ngoài, không inline: dữ liệu log là nội dung người dùng
    // gửi đi, một chuỗi lọt vào DOM sai cách cũng không chạy được.
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    next();
  });

  // Express không phân biệt `/admin` với `/admin/` — không kiểm originalUrl thì
  // chính `/admin/` cũng bị chuyển hướng về `/admin/`, vòng lặp vô tận.
  r.get('/admin', (req, res, next) => (req.originalUrl.split('?')[0] === '/admin' ? res.redirect('/admin/') : next()));
  r.use('/admin', express.static(DIR, { index: 'index.html', maxAge: 0 }));

  r.post('/admin/login/start', async (_req, res) => {
    if (flows.size >= MAX_FLOWS) return res.status(429).json({ error: 'Quá nhiều lượt đăng nhập đang chờ, thử lại sau ít phút.' });
    try {
      const flow = await startDeviceFlow();
      const id = crypto.randomBytes(16).toString('base64url');
      flows.set(id, {
        deviceCode: flow.deviceCode,
        interval: flow.interval * 1000,
        nextPollAt: 0,
        expiresAt: Date.now() + flow.expiresIn * 1000,
      });
      res.json({ flow: id, verifyUrl: flow.verifyUrl, userCode: flow.userCode });
    } catch (e) {
      res.status(502).json({ error: `Không khởi tạo được đăng nhập Lark: ${e.message}` });
    }
  });

  r.get('/admin/login/poll', async (req, res) => {
    const f = flows.get(String(req.query.flow || ''));
    if (!f || f.expiresAt < Date.now()) return res.json({ status: 'expired' });
    if (Date.now() < f.nextPollAt) return res.json({ status: 'pending' });
    f.nextPollAt = Date.now() + f.interval;

    const out = await pollDeviceFlow(f.deviceCode);
    if (out.status === 'pending' || out.status === 'network') return res.json({ status: 'pending' });
    if (out.status === 'slow_down') {
      f.interval += 2000;
      return res.json({ status: 'pending' });
    }
    flows.delete(String(req.query.flow));
    if (out.status !== 'done') return res.json({ status: 'error', message: `${out.error}: ${out.description}` });

    try {
      const me = await larkApi('GET', '/open-apis/authen/v1/user_info', { token: out.tokens.access_token });
      const who = { openId: me.data.open_id, name: me.data.name };
      // Từ chối nhưng vẫn cho biết open_id: lần đầu dựng, admin cần chính số
      // này để thêm mình vào ADMIN_OPEN_IDS.
      if (!ADMINS.has(who.openId)) return res.json({ status: 'denied', ...who });
      issueCookie(res, who);
      res.json({ status: 'done', name: who.name });
    } catch (e) {
      res.json({ status: 'error', message: e.message });
    }
  });

  r.post('/admin/logout', (_req, res) => {
    res.set('Set-Cookie', `${COOKIE}=; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=0${SECURE ? '; Secure' : ''}`);
    res.json({ ok: true });
  });

  // Mọi thứ dưới /admin/api cần phiên hợp lệ
  r.use('/admin/api', (req, res, next) => {
    const s = readSession(req);
    if (!s) return res.status(401).json({ error: 'Cần đăng nhập.', adminConfigured });
    req.admin = s;
    next();
  });

  r.get('/admin/api/me', (req, res) => res.json({ ...req.admin, db: dbLogEnabled, schema: S, tz: TZ }));

  const handle = (fn) => async (req, res) => {
    if (!dbLogEnabled) return res.status(503).json({ error: 'Chưa cấu hình LOG_DATABASE_URL — dashboard đọc log từ Postgres.' });
    try {
      res.json(await fn(parseFilter(req.query), req.query));
    } catch (e) {
      console.error(`[admin] ${req.path}: ${e.message}`);
      res.status(500).json({ error: e.message });
    }
  };
  r.get('/admin/api/summary', handle((f) => summary(f)));
  r.get('/admin/api/users', handle((f) => users(f)));
  r.get('/admin/api/logs', handle((f, q) => logs(f, q.page)));

  return r;
}
