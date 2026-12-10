/**
 * Tạo Lark Base chứa nhật ký tool call, chạy MỘT LẦN.
 *
 *   node setup-log-base.js ou_admin1 [ou_admin2 ...]
 *   docker compose exec lark-mcp node setup-log-base.js ou_admin1
 *
 * Làm gì:
 *   1. Bot tạo Base mới + bảng "Nhật ký" đủ cột mà logbase.js ghi vào.
 *   2. Cấp full_access cho từng open_id truyền vào (CHỈ admin — cột "Tham số"
 *      chứa nội dung người dùng gửi đi, đừng mở cho cả công ty).
 *   3. Chuyển chủ sở hữu sang admin đầu tiên để Base nằm trong không gian của
 *      người thật, bot vẫn giữ full_access để ghi tiếp.
 *   4. In ra hai dòng .env cần thêm.
 *
 * VÌ SAO BOT TẠO chứ không phải người dùng: server ghi log bằng token bot. Base
 * do người tạo thì phải vào giao diện thêm app làm cộng tác viên bằng tay, quên
 * bước đó là log âm thầm không ghi được.
 *
 * open_id lấy ở đâu: người đó đăng nhập connector một lần, rồi
 *   docker compose exec lark-mcp node -e "import('./src/store.js').then(m=>console.log(m.listUsers()))"
 */
import { getBotToken, larkApi } from './src/lark.js';
import { TABLE_FIELDS } from './src/logbase.js';

const admins = process.argv.slice(2).filter((a) => /^ou_[\w]+$/.test(a));
if (!admins.length) {
  console.error('Cần ít nhất một open_id admin (ou_...). Xem hướng dẫn đầu file.');
  process.exit(1);
}

const NAME = process.env.LOG_BASE_NAME || 'Lark MCP — Nhật ký sử dụng';
const token = await getBotToken();
const call = (method, path, opts = {}) => larkApi(method, path, { token, ...opts });

// 1. Base + bảng
const app = (await call('POST', '/open-apis/bitable/v1/apps', { body: { name: NAME } })).data.app;
console.log(`[1/4] Đã tạo Base: ${app.url || app.app_token}`);

const table = (
  await call('POST', `/open-apis/bitable/v1/apps/${app.app_token}/tables`, {
    body: { table: { name: 'Nhật ký', default_view_name: 'Tất cả', fields: TABLE_FIELDS } },
  })
).data;
console.log(`[2/4] Đã tạo bảng "Nhật ký" (${TABLE_FIELDS.length} cột)`);

// Base mới luôn kèm một bảng trống mặc định — bỏ đi cho khỏi nhầm.
if (app.default_table_id) {
  await call('DELETE', `/open-apis/bitable/v1/apps/${app.app_token}/tables/${app.default_table_id}`).catch((e) =>
    console.warn(`      (không xoá được bảng mặc định: ${e.message} — xoá tay cũng được)`),
  );
}

// 2. Quyền cho admin
for (const id of admins) {
  try {
    await call('POST', `/open-apis/drive/v1/permissions/${app.app_token}/members`, {
      params: { type: 'bitable', need_notification: true },
      body: { member_type: 'openid', member_id: id, perm: 'full_access' },
    });
    console.log(`[3/4] full_access → ${id}`);
  } catch (e) {
    console.error(`[3/4] KHÔNG cấp được quyền cho ${id}: ${e.message}`);
  }
}

// 3. Chuyển chủ sở hữu, bot giữ full_access
try {
  await call('POST', `/open-apis/drive/v1/permissions/${app.app_token}/members/transfer_owner`, {
    params: { type: 'bitable', need_notification: true, remove_old_owner: false, old_owner_perm: 'full_access' },
    body: { member_type: 'openid', member_id: admins[0] },
  });
  console.log(`[4/4] Chủ sở hữu → ${admins[0]} (bot giữ full_access để ghi log)`);
} catch (e) {
  console.warn(`[4/4] Chưa chuyển được chủ sở hữu (${e.message}) — Base vẫn dùng được, bot là chủ.`);
}

console.log(`
Thêm vào .env rồi restart (docker compose up -d):

LOG_BASE_TOKEN=${app.app_token}
LOG_BASE_TABLE_ID=${table.table_id}
`);
