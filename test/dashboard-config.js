/**
 * Chuẩn hoá data_config của dashboard block.
 *
 * Mọi ca trong đây là ca CÓ THẬT, bóc từ audit_logs của bản Calie ngày
 * 10/09/2026 — không phải ca tưởng tượng. Cột `ok` trong audit nói ca nào Lark
 * nhận, ca nào trả `code 1` với msg rỗng; bài test giữ đúng ranh giới đó.
 *
 * Chạy: node test/dashboard-config.js
 */
import { normalizeDataConfig, explainBlockError } from '../src/tools/specs/base.js';

const DEPT = 'Bạn thuộc phòng ban nào (Điền đúng thông tin trong Orchart đã gửi trước đó)';
let fail = 0;
const ok = (l, d = '') => console.log(`[OK]   ${l}${d ? ' → ' + d : ''}`);
const bad = (l, d = '') => (fail++, console.log(`[FAIL] ${l}${d ? ' → ' + d : ''}`));

function accepts(label, cfg, type, check) {
  try {
    const out = normalizeDataConfig(cfg, type);
    const why = check(out);
    why ? bad(label, why) : ok(label, JSON.stringify(out).slice(0, 90));
  } catch (e) {
    bad(label, `bị từ chối: ${e.message.slice(0, 90)}`);
  }
}

function rejects(label, cfg, type, want) {
  try {
    normalizeDataConfig(cfg, type);
    bad(label, 'ĐƯỢC CHO QUA — sẽ thành lỗi rỗng của Lark');
  } catch (e) {
    e.message.toLowerCase().includes(want.toLowerCase())
      ? ok(label, e.message.slice(0, 80))
      : bad(label, `từ chối nhưng sai lý do: ${e.message.slice(0, 80)}`);
  }
}

// ── Shape đã chạy thật: giữ nguyên, không được bóp méo ───────────────────
accepts(
  'shape chuẩn giữ nguyên',
  { table_name: 'List Champion', count_all: true, group_by: [{ field_name: DEPT, mode: 'integrated' }] },
  'column',
  (o) => (o.count_all === true && o.group_by[0].field_name === DEPT && o.group_by[0].mode === 'integrated' ? null : 'bị đổi khác'),
);
accepts('statistics không cần group_by', { table_name: 'List Champion', count_all: true }, 'statistics', (o) =>
  o.group_by === undefined ? null : 'tự thêm group_by',
);

// ── Đúng hai ca đã hỏng thật trong audit ─────────────────────────────────
accepts(
  'group_by là chuỗi → bọc thành mảng object (ca hỏng 04:27)',
  { table_name: 'List Champion', group_by: DEPT, series: [{ type: 'count_all' }] },
  'column',
  (o) =>
    Array.isArray(o.group_by) && o.group_by[0].field_name === DEPT && o.group_by[0].mode === 'integrated' && o.count_all === true && !o.series
      ? null
      : 'chưa chuẩn hoá đủ: ' + JSON.stringify(o),
);
accepts(
  'thiếu phép đo → mặc định đếm bản ghi (ca hỏng 04:19)',
  { table_name: 'List Champion', group_by: [{ field_name: DEPT }] },
  'bar',
  (o) => (o.count_all === true && o.group_by[0].mode === 'integrated' ? null : 'không điền count_all/mode'),
);

// ── Những thứ phải từ chối SỚM, kèm lý do đọc được ───────────────────────
rejects('thiếu table_name', { count_all: true, group_by: [{ field_name: DEPT }] }, 'bar', 'table_name');
rejects('đưa table_id thay table_name', { table_id: 'tblXXXX', count_all: true, group_by: [{ field_name: DEPT }] }, 'bar', 'table_id');
rejects('group_by thiếu field_name', { table_name: 'T', group_by: [{ mode: 'integrated' }] }, 'bar', 'field_name');
rejects('biểu đồ cột mà không có group_by', { table_name: 'T', count_all: true }, 'column', 'group_by');
rejects(
  'series tổng một trường số — API không nhận',
  { table_name: 'T', group_by: [{ field_name: DEPT }], series: [{ field_name: 'Doanh thu', type: 'sum' }] },
  'column',
  'series',
);
rejects('data_config là mảng', [{ table_name: 'T' }], 'bar', 'object');

// ── Lỗi rỗng của Lark phải được diễn giải ────────────────────────────────
{
  const raw = Object.assign(new Error('Lark 1: '), { code: 1 });
  const out = explainBlockError(raw, { table_name: 'T' }, 'bar');
  out !== raw && out.message.includes('table_name') ? ok('lỗi rỗng được diễn giải') : bad('lỗi rỗng được diễn giải', out.message.slice(0, 80));

  // Lỗi Lark CÓ nội dung thì đừng đụng vào — nuốt mất thông tin thật còn tệ hơn.
  const real = Object.assign(new Error('Lark 91403: Forbidden'), { code: 91403 });
  explainBlockError(real, {}, 'bar') === real ? ok('lỗi có nội dung giữ nguyên') : bad('lỗi có nội dung giữ nguyên');
}

console.log(`\n${fail ? fail + ' phép HỎNG' : 'tất cả qua'}`);
process.exit(fail ? 1 : 0);
