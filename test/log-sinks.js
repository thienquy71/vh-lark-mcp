/**
 * Kiểm nơi ghi log: đi ĐÚNG đường của tool call thật (auditToolCall → flush),
 * rồi đọc lại ở từng nơi đã cấu hình và xoá dòng thử.
 *
 *   docker compose exec lark-mcp node test/log-sinks.js
 *
 * Vì sao không chỉ nhìn log server: audit.js nuốt lỗi (đúng thiết kế — log hỏng
 * không được làm hỏng tool call), nên "không thấy báo lỗi" KHÔNG có nghĩa là
 * đã ghi được. Chỉ đọc lại mới chắc.
 */
import pg from 'pg';
import { auditToolCall, flushAudit, auditTargets } from '../src/audit.js';
import { baseLogEnabled, FIELDS } from '../src/logbase.js';
import { dbLogEnabled, dbLogSchema, closeDbLog } from '../src/logdb.js';
import { getBotToken, larkApi } from '../src/lark.js';

let fail = 0;
const ok = (l, d = '') => console.log(`[OK]   ${l}${d ? ' → ' + d : ''}`);
const bad = (l, d = '') => (fail++, console.log(`[FAIL] ${l}${d ? ' → ' + d : ''}`));

if (!auditTargets.length) {
  console.log('Chưa cấu hình nơi ghi log nào (LOG_BASE_* / LOG_DATABASE_URL / SUPABASE_*).');
  process.exit(1);
}
console.log(`Nơi ghi: ${auditTargets.join(' + ')}\n`);

const marker = `log-sinks-${Date.now()}`;
auditToolCall({
  openId: 'ou_selftest',
  userName: 'selftest',
  clientId: 'selftest',
  clientApp: 'selftest',
  toolName: 'selftest_log',
  args: { marker },
  ok: true,
  durationMs: 42,
});
await flushAudit();

if (dbLogEnabled) {
  const c = new pg.Client({ connectionString: process.env.LOG_DATABASE_URL });
  try {
    await c.connect();
    const r = await c.query(`select id, created_at from ${dbLogSchema}.audit_logs where tool_name = 'selftest_log' and args like $1`, [`%${marker}%`]);
    r.rowCount === 1 ? ok('Postgres ghi được', `${dbLogSchema}.audit_logs id=${r.rows[0].id}`) : bad('Postgres', `tìm thấy ${r.rowCount} dòng`);
    const m = await c.query(`select count(*)::int n from ${dbLogSchema}.machines`);
    ok('Postgres bảng machines có sẵn', `${m.rows[0].n} dòng`);
    await c.query(`delete from ${dbLogSchema}.audit_logs where tool_name = 'selftest_log' and args like $1`, [`%${marker}%`]);
  } catch (e) {
    bad('Postgres', e.message);
  } finally {
    await c.end().catch(() => {});
  }
}

if (baseLogEnabled) {
  const base = process.env.LOG_BASE_TOKEN.trim();
  const table = process.env.LOG_BASE_TABLE_ID.trim();
  try {
    const token = await getBotToken();
    const r = await larkApi('POST', `/open-apis/bitable/v1/apps/${base}/tables/${table}/records/search`, {
      token,
      params: { page_size: 5 },
      body: { filter: { conjunction: 'and', conditions: [{ field_name: FIELDS.args, operator: 'contains', value: [marker] }] } },
    });
    const items = r.data?.items || [];
    items.length === 1 ? ok('Lark Base ghi được', items[0].record_id) : bad('Lark Base', `tìm thấy ${items.length} dòng`);
    for (const it of items) {
      await larkApi('DELETE', `/open-apis/bitable/v1/apps/${base}/tables/${table}/records/${it.record_id}`, { token });
    }
  } catch (e) {
    bad('Lark Base', e.message);
  }
}

await closeDbLog();
console.log(`\n${fail ? fail + ' phép HỎNG' : 'tất cả qua (đã xoá dòng thử)'}`);
process.exit(fail ? 1 : 0);
