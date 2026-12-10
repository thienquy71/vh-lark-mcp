import { getBotToken, larkApi } from './lark.js';

/**
 * Ghi nhật ký tool call vào một bảng Lark Base — để admin mở ra xem/lọc ngay
 * trên Lark, không cần vào database.
 *
 * Ghi bằng token BOT (tenant_access_token), không phải token của người gọi:
 * log phải ghi được kể cả khi người đó vừa bị thu hồi quyền, và người dùng
 * thường KHÔNG được thấy bảng này (cột "Tham số" chứa nội dung họ gửi đi).
 * Bot là chủ cũ của Base (setup-log-base.js tạo bằng bot) nên luôn có quyền.
 *
 * CHỈ LÀ CHỖ XEM TẠM. Bitable có trần số dòng mỗi bảng; bản Hapas từng dùng
 * Base làm kho log và bị tràn, nên kho lâu dài là Postgres (logdb.js). Khi Base
 * đầy, tạo Base mới bằng setup-log-base.js rồi đổi hai biến bên dưới.
 */

const BASE = (process.env.LOG_BASE_TOKEN || '').trim();
const TABLE = (process.env.LOG_BASE_TABLE_ID || '').trim();

export const baseLogEnabled = Boolean(BASE && TABLE);

/**
 * Tên cột PHẢI khớp với bảng do setup-log-base.js tạo. Lark ghi theo TÊN cột,
 * và một tên lạ làm hỏng CẢ lô (FieldNameNotFound) — đổi tên cột trên giao diện
 * Base là mất log cho tới khi sửa lại ở đây.
 */
export const FIELDS = {
  tool: 'Tool',
  at: 'Thời gian',
  user: 'Người dùng',
  result: 'Kết quả',
  error: 'Lỗi',
  code: 'Mã Lark',
  duration: 'Thời lượng (ms)',
  args: 'Tham số',
  app: 'Ứng dụng',
  openId: 'open_id',
  clientId: 'client_id',
};

/** Định nghĩa cột cho lúc tạo bảng — dùng chung với setup-log-base.js. */
export const TABLE_FIELDS = [
  { field_name: FIELDS.tool, type: 1 },
  { field_name: FIELDS.at, type: 5, property: { date_formatter: 'yyyy/MM/dd HH:mm', auto_fill: false } },
  { field_name: FIELDS.user, type: 1 },
  { field_name: FIELDS.result, type: 3, property: { options: [{ name: 'OK' }, { name: 'Lỗi' }] } },
  { field_name: FIELDS.error, type: 1 },
  { field_name: FIELDS.code, type: 1 },
  { field_name: FIELDS.duration, type: 2, property: { formatter: '0' } },
  { field_name: FIELDS.args, type: 1 },
  { field_name: FIELDS.app, type: 1 },
  { field_name: FIELDS.openId, type: 1 },
  { field_name: FIELDS.clientId, type: 1 },
];

/** Bỏ ô rỗng: gửi null vào cột chữ/số có lúc bị Lark từ chối cả bản ghi. */
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''));

export function toBaseRecord(r) {
  return {
    fields: compact({
      [FIELDS.tool]: r.tool_name,
      [FIELDS.at]: r._at,
      [FIELDS.user]: r.user_name,
      [FIELDS.result]: r.ok ? 'OK' : 'Lỗi',
      [FIELDS.error]: r.error_msg,
      [FIELDS.code]: r.lark_code,
      [FIELDS.duration]: r.duration_ms,
      [FIELDS.args]: r.args,
      [FIELDS.app]: r._app,
      [FIELDS.openId]: r.open_id,
      [FIELDS.clientId]: r.client_id,
    }),
  };
}

/** Ném lỗi khi thất bại — audit.js bắt và chỉ log ra, không lan tới tool call. */
export async function writeBaseLogs(rows) {
  if (!baseLogEnabled || !rows.length) return;
  const token = await getBotToken();
  await larkApi('POST', `/open-apis/bitable/v1/apps/${BASE}/tables/${TABLE}/records/batch_create`, {
    token,
    body: { records: rows.map(toBaseRecord) },
    timeoutMs: 15000,
  });
}
