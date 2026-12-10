/**
 * Tự kiểm sau mỗi lần deploy: tool ĐĂNG KÝ ĐƯỢC và CHẠY ĐƯỢC.
 *
 * VÌ SAO CẦN, KHI ĐÃ CÓ e2e.js: e2e đi qua device flow nên phải có người bấm
 * Đồng ý trên Lark — không chạy tự động trong container được.
 *
 * VÌ SAO KHÔNG CHỈ ĐẾM `TOOL_COUNT`: đếm chỉ chứng minh module import sạch.
 * Đã trả giá đúng chỗ này: spec viết schema kiểu JSON Schema thay vì Zod raw
 * shape → `registerTool` ném lỗi cho CẢ danh sách → mọi POST /mcp trả 500, mà
 * `TOOL_COUNT` vẫn báo 66 rất bình thường. Bài này gọi registerTools thật, nên
 * lỗi đó nổ ngay tại đây.
 *
 * Chạy:  node test/selftest-tools.js [ou_xxx]
 * Không truyền open_id thì lấy người đầu tiên đã đăng nhập.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTools, TOOL_COUNT } from '../src/tools/index.js';
import { getValidAccessToken } from '../src/lark-auth.js';
import { listUsers } from '../src/store.js';

const openId = process.argv[2] || listUsers()[0] || 'ou_none';
let fail = 0;
const ok = (l, d = '') => console.log(`[OK]   ${l}${d ? ' → ' + d : ''}`);
const bad = (l, d = '') => (fail++, console.log(`[FAIL] ${l}${d ? ' → ' + d : ''}`));

// 1. Đăng ký — chỗ đã nổ lần trước
const srv = new McpServer({ name: 'selftest', version: '0' });
let registered = 0;
try {
  registered = registerTools(srv, () => getValidAccessToken(openId), { openId, name: 'selftest', clientId: 'local-admin' });
  ok('registerTools', `${registered} tool`);
} catch (e) {
  bad('registerTools', e.message);
  console.log('\nĐăng ký tool ném lỗi → MỌI POST /mcp sẽ trả 500. Dừng ở đây.');
  process.exit(1);
}

registered === TOOL_COUNT ? ok('số tool khớp TOOL_COUNT', String(TOOL_COUNT)) : bad('số tool', `${registered} ≠ ${TOOL_COUNT}`);

// 2. Mỗi tool phải có inputSchema dùng được — SDK chuyển Zod raw shape sang
//    JSON Schema lúc list. Tool nào thiếu là tool client không gọi nổi.
const reg = srv._registeredTools || {};
const names = Object.keys(reg);
const brokenSchema = names.filter((n) => {
  const s = reg[n].inputSchema;
  return s !== undefined && typeof s !== 'object';
});
brokenSchema.length ? bad('inputSchema hỏng', brokenSchema.join(' ')) : ok(`inputSchema của cả ${names.length} tool đọc được`);


// 3. Gọi thật qua callback đã đăng ký: một tool Lark đi hết đường REST.
async function call(name, args = {}) {
  const t = reg[name];
  if (!t) return bad(name, 'không được đăng ký');
  // SDK 1.30 đặt tên `handler`; các bản trước gọi là `callback`. Nhận cả hai để
  // bài test không hỏng vì nâng SDK — nhưng nếu không có cái nào thì phải BÁO,
  // đừng lặng lẽ bỏ qua: một bài test luôn xanh vì không gọi được gì là vô dụng.
  const fn = t.handler || t.callback;
  if (typeof fn !== 'function') return bad(name, `SDK không có handler/callback (có: ${Object.keys(t).join(',')})`);
  try {
    const out = await fn(args, { signal: new AbortController().signal });
    const text = (out?.content?.[0]?.text || '').replace(/\s+/g, ' ');
    out?.isError ? bad(name, text.slice(0, 150)) : ok(name, text.slice(0, 100));
  } catch (e) {
    bad(name, e.message.slice(0, 150));
  }
}

await call('lark_whoami');

console.log(`\n${fail ? fail + ' phép HỎNG' : 'tất cả qua'}`);
process.exit(fail ? 1 : 0);
