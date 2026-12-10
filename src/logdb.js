import pg from 'pg';
import { config } from './config.js';

/**
 * Kho log lâu dài trên Postgres của chính server — thay vai trò Supabase ở bản
 * Hapas/Calie: `audit_logs` (mỗi tool call một dòng) và `machines` (mỗi cặp
 * người + chỗ cắm một dòng).
 *
 * Nằm trong SCHEMA RIÊNG (mặc định `lark_mcp`) để không lẫn với dữ liệu nghiệp
 * vụ trong cùng database. Bảng tự tạo ở lần ghi đầu tiên (CREATE … IF NOT
 * EXISTS), không cần chạy migration tay.
 *
 * Cùng nguyên tắc với audit.js: lỗi ở đây KHÔNG BAO GIỜ lan tới tool call.
 * Mọi hàm export đều có thể ném; nơi gọi bắt và log ra.
 */

const URL_ = (process.env.LOG_DATABASE_URL || '').trim();
const SCHEMA = (process.env.LOG_DB_SCHEMA || 'lark_mcp').trim();

// Tên schema đi thẳng vào câu SQL (không truyền tham số được cho định danh),
// nên chỉ nhận chữ thường/số/gạch dưới.
if (URL_ && !/^[a-z_][a-z0-9_]{0,62}$/.test(SCHEMA)) {
  throw new Error(`LOG_DB_SCHEMA không hợp lệ: "${SCHEMA}" — chỉ dùng a-z, 0-9, _`);
}

export const dbLogEnabled = Boolean(URL_);
export const dbLogSchema = SCHEMA;

let pool = null;
function getPool() {
  if (!pool) {
    pool = new pg.Pool({
      connectionString: URL_,
      max: 4, // ghi log + vài truy vấn của dashboard /admin
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      application_name: 'lark-mcp-log',
    });
    // Kết nối rảnh bị DB cắt thì pool phát 'error'; không bắt là chết cả process.
    pool.on('error', (e) => console.error(`[logdb] kết nối rảnh lỗi: ${e.message}`));
  }
  return pool;
}

const DDL = `
create schema if not exists ${SCHEMA};

create table if not exists ${SCHEMA}.audit_logs (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  source      text,
  app_id      text,
  open_id     text,
  user_name   text,
  client_id   text,
  client_app  text,
  tool_name   text not null,
  args        text,
  ok          boolean not null,
  error_msg   text,
  lark_code   text,
  duration_ms integer
);
create index if not exists audit_logs_created_idx on ${SCHEMA}.audit_logs (created_at desc);
create index if not exists audit_logs_user_idx    on ${SCHEMA}.audit_logs (open_id, created_at desc);
create index if not exists audit_logs_tool_idx    on ${SCHEMA}.audit_logs (tool_name, created_at desc);

create table if not exists ${SCHEMA}.machines (
  machine_id   text primary key,
  app_id       text,
  user_id      text,
  display_name text,
  username     text,
  client_id    text,
  client_app   text,
  version      text,
  channel      text default 'mcp remote',
  status       text not null default 'active' check (status in ('active', 'revoked', 'inactive')),
  installed_at timestamptz not null default now(),
  last_seen    timestamptz not null default now()
);
create index if not exists machines_user_idx on ${SCHEMA}.machines (user_id);
`;

/**
 * Tạo schema/bảng một lần mỗi tiến trình. Thất bại (DB chưa lên, sai mật khẩu)
 * thì quên kết quả để lần ghi sau thử lại — không thì một lần DB khởi động
 * chậm hơn server là mất log tới lần restart sau.
 */
let ready = null;
export function ensureDbSchema() {
  if (!ready) {
    ready = getPool()
      .query(DDL)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

/** Ghi một lô audit. `_at` là lúc tool call xảy ra, không phải lúc flush. */
export async function writeDbLogs(rows) {
  if (!dbLogEnabled || !rows.length) return;
  await ensureDbSchema();
  const cols = ['created_at', 'source', 'app_id', 'open_id', 'user_name', 'client_id', 'client_app', 'tool_name', 'args', 'ok', 'error_msg', 'lark_code', 'duration_ms'];
  const values = [];
  const tuples = rows.map((r, i) => {
    const b = i * cols.length;
    values.push(
      new Date(r._at || Date.now()),
      r.source, r.app_id, r.open_id, r.user_name, r.client_id, r._app || null,
      r.tool_name, r.args, r.ok, r.error_msg, r.lark_code, r.duration_ms,
    );
    return `(${cols.map((_, j) => `$${b + j + 1}`).join(',')})`;
  });
  await getPool().query(`insert into ${SCHEMA}.audit_logs (${cols.join(',')}) values ${tuples.join(',')}`, values);
}

/**
 * Insert-hoặc-cập-nhật một chỗ cắm. Giữ nguyên `installed_at` của dòng cũ.
 * `activate` chỉ đúng với sự kiện auth thật — tool call đang bay lúc bấm revoke
 * không được kéo dòng vừa thu hồi về 'active' (xem machines.js).
 */
export async function upsertDbMachine({ machineId, openId, name, clientId, clientApp, label, activate }) {
  if (!dbLogEnabled) return;
  await ensureDbSchema();
  await getPool().query(
    `insert into ${SCHEMA}.machines
       (machine_id, app_id, user_id, display_name, username, client_id, client_app, version, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'active')
     on conflict (machine_id) do update set
       display_name = excluded.display_name,
       username     = excluded.username,
       client_app   = coalesce(excluded.client_app, ${SCHEMA}.machines.client_app),
       version      = excluded.version,
       last_seen    = now(),
       status       = case when $9 then 'active' else ${SCHEMA}.machines.status end`,
    [machineId, config.appId, openId, label, name || null, clientId || null, clientApp || null, config.version, Boolean(activate)],
  );
}

/** `machineIds` null = thu hồi mọi chỗ cắm của người này. Không xoá dòng. */
export async function revokeDbMachines({ openId, machineIds }) {
  if (!dbLogEnabled) return;
  await ensureDbSchema();
  if (machineIds) {
    await getPool().query(
      `update ${SCHEMA}.machines set status = 'revoked', last_seen = now() where machine_id = any($1) and app_id = $2`,
      [machineIds, config.appId],
    );
  } else {
    await getPool().query(
      `update ${SCHEMA}.machines set status = 'revoked', last_seen = now() where user_id = $1 and app_id = $2`,
      [openId, config.appId],
    );
  }
}

/** Truy vấn đọc cho dashboard /admin. Tên schema lấy từ `dbLogSchema`. */
export async function dbQuery(sql, params = []) {
  await ensureDbSchema();
  return getPool().query(sql, params);
}

export async function closeDbLog() {
  if (pool) await pool.end().catch(() => {});
  pool = null;
  ready = null;
}
