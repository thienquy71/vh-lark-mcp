import { z } from 'zod';

/**
 * ── data_config của dashboard block ──────────────────────────────────────
 *
 * API `base/v3 …/dashboards/{id}/blocks` là loại khó chịu nhất để dò: sai shape
 * thì trả `code 1` với `msg` RỖNG, còn khoá lạ thì BỎ QUA IM LẶNG. Nên gõ sai
 * tên khoá không báo gì, mà gõ đúng tên khoá với shape sai lại nổ không lý do.
 * Người dùng chỉ thấy "Lark 1:" rồi đoán lại — audit_logs ghi đúng vòng lặp đó.
 *
 * ĐÃ KIỂM BẰNG THỰC NGHIỆM trên base thật (7 phép, 10/09/2026):
 *   CHẠY  {table_name, count_all:true, group_by:[{field_name, mode:"integrated"}]}
 *         với type = bar | column | line | pie
 *   CHẠY  {table_name, count_all:true} với type = statistics (không cần group_by)
 *   LỖI   thiếu hẳn data_config                       → Lark 1, msg rỗng
 *   LỖI   group_by là chuỗi thay vì mảng object       → Lark 1, msg rỗng
 *   LỖI   series:[{type:"count_all"}] / [{field_name,type:"count"}] / ["COUNT_ALL"]
 *
 * `series` là khoá ĐƯỢC công nhận (khoá lạ bị bỏ qua, còn series thì làm nổ),
 * nhưng cả ba shape thử đều bị từ chối nên không có cách nào tổng/trung bình một
 * trường số qua API. Đừng đoán tiếp: hàm dưới từ chối thẳng và bảo người dùng
 * sửa block trong giao diện Lark, thay vì để họ nhận lỗi rỗng.
 */
const GROUP_MODE = 'integrated';

/** Một phần tử group_by đúng shape, nhận cả chuỗi lẫn object thiếu `mode`. */
function groupEntry(g) {
  if (typeof g === 'string') return { field_name: g, mode: GROUP_MODE };
  if (g && typeof g === 'object') {
    const name = g.field_name || g.name || g.field;
    if (!name) throw new Error('group_by thiếu field_name — cần TÊN trường, ví dụ {"field_name":"Phòng ban","mode":"integrated"}.');
    if (g.field_id && !g.field_name) throw new Error('group_by phải dùng field_name (TÊN trường), không dùng field_id.');
    return { ...g, field_name: name, mode: g.mode || GROUP_MODE };
  }
  throw new Error('group_by phải là tên trường hoặc object {field_name, mode}.');
}

/**
 * Sửa những shape sai đã gặp thật, và từ chối SỚM những shape không cứu được —
 * kèm lý do. Chuẩn hoá chứ không đoán bừa: chỗ nào đổi ngữ nghĩa (series → đếm)
 * thì chỉ đổi khi ý định đúng là đếm.
 */
export function normalizeDataConfig(raw, type) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('data_config phải là một object JSON.');
  }
  const cfg = { ...raw };

  if (!cfg.table_name) {
    throw new Error(
      cfg.table_id
        ? 'data_config cần table_name (TÊN hiển thị của bảng), không phải table_id. Lấy tên bảng rồi gọi lại.'
        : 'data_config thiếu table_name — tên hiển thị của bảng, ví dụ "List Champion".',
    );
  }

  if (cfg.group_by !== undefined) {
    cfg.group_by = (Array.isArray(cfg.group_by) ? cfg.group_by : [cfg.group_by]).map(groupEntry);
  }

  // series: chỉ cứu được đúng trường hợp ý định là ĐẾM bản ghi. Mọi dạng khác
  // (sum/avg một trường) API không nhận — nói thẳng thay vì trả lỗi rỗng.
  if (cfg.series !== undefined) {
    const list = Array.isArray(cfg.series) ? cfg.series : [cfg.series];
    const isCount = (s) =>
      s === 'count_all' ||
      s === 'COUNT_ALL' ||
      (s && typeof s === 'object' && !s.field_name && /count(_all)?/i.test(String(s.type || s.mode || s.aggregation || '')));
    if (list.every(isCount)) {
      delete cfg.series;
      cfg.count_all = true;
    } else {
      throw new Error(
        'Lark chưa nhận `series` qua API (đã thử ba shape, đều bị từ chối), nên không tổng/trung bình một trường số được. ' +
          'Dùng {"count_all":true} để đếm số bản ghi, hoặc tạo block rồi đổi phép đo trong giao diện Lark.',
      );
    }
  }

  // Biểu đồ nào cũng phải có phép đo. Lark UI mặc định là đếm bản ghi, và đó
  // cũng là phép đo duy nhất API nhận — nên thiếu thì điền, đừng để nổ.
  if (cfg.count_all === undefined) cfg.count_all = true;

  const t = String(type || '').toLowerCase();
  if (t !== 'statistics' && !cfg.group_by?.length) {
    throw new Error(
      `Biểu đồ "${type}" cần group_by, ví dụ "group_by":[{"field_name":"Phòng ban","mode":"integrated"}]. ` +
        'Chỉ type "statistics" mới chạy được khi không có group_by.',
    );
  }
  return cfg;
}

/**
 * `Lark 1:` với msg rỗng là toàn bộ những gì API trả về khi data_config sai.
 * Đính kèm cấu hình đã gửi + shape đúng, để lần sau sửa được ngay thay vì đoán.
 */
export function explainBlockError(e, cfg, type) {
  if (String(e?.code) !== '1' || (e?.message || '').replace(/^Lark 1:\s*/, '').trim()) return e;
  const err = new Error(
    `Lark từ chối data_config nhưng không nói lý do (code 1, msg rỗng) — gần như luôn là sai tên bảng, sai tên trường, ` +
      `hoặc loại biểu đồ "${type}" không hợp với cấu hình. Kiểm tra table_name và field_name khớp CHÍNH XÁC tên đang hiển thị trong Base. ` +
      `Đã gửi: ${JSON.stringify(cfg)}`,
  );
  err.code = e.code;
  return err;
}

/** Bitable: bảng, bản ghi, dashboard, automation. */
export default [
  {
    name: 'base_url_resolve',
    desc:
      '[BASE] Từ URL Bitable/Wiki/link chia sẻ record, tách ra base_token, table_id, view_id, record_id. ' +
      'Dùng ĐẦU TIÊN khi người dùng chỉ dán link — thay vì đoán token.',
    schema: { url: z.string() },
    handler: async (a, api) => {
      // Bản zip cũng chỉ phân tích chuỗi, không gọi API (dry-run trả api: []).
      const u = String(a.url);
      const out = {
        base_token: (u.match(/\/(?:base|wiki)\/([A-Za-z0-9]+)/) || [])[1] || null,
        table_id: (u.match(/[?&]table=([A-Za-z0-9]+)/) || [])[1] || null,
        view_id: (u.match(/[?&]view=([A-Za-z0-9]+)/) || [])[1] || null,
        record_id: (u.match(/[?&]record=([A-Za-z0-9]+)/) || [])[1] || null,
        dashboard_id: (u.match(/[?&]dashboard=([A-Za-z0-9]+)/) || [])[1] || null,
      };
      if (!out.base_token) throw new Error('Không nhận ra token Bitable trong URL này.');

      // Link Wiki trỏ tới Bitable: phải hỏi Lark node thật là gì
      if (/\/wiki\//.test(u)) {
        try {
          const n = await api.get('/open-apis/wiki/v2/spaces/get_node', { params: { token: out.base_token } });
          if (n.data?.node?.obj_token) {
            out.wiki_node_token = out.base_token;
            out.base_token = n.data.node.obj_token;
            out.obj_type = n.data.node.obj_type;
          }
        } catch {
          out.note = 'Là link Wiki nhưng không resolve được node — có thể thiếu quyền.';
        }
      }
      return out;
    },
  },

  // ── Bản ghi ───────────────────────────────────────────────────────────
  {
    name: 'base_record_list',
    desc: '[BASE] Đọc bản ghi trong một bảng Base.',
    schema: {
      base_token: z.string(),
      table_id: z.string(),
      // Lark chặn trên 200 (`800010701: Number must be less than or equal to
      // 200`); schema cũ cho tới 500 nên limit 201–500 ra lỗi khó hiểu.
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().optional(),
    },
    method: 'GET',
    path: '/open-apis/base/v3/bases/{base_token}/tables/{table_id}/records',
    query: ['limit', 'offset'],
  },
  {
    name: 'base_record_create',
    desc: '[BASE] Tạo một bản ghi mới trong Bitable.',
    schema: {
      base_token: z.string(),
      table_id: z.string(),
      fields: z.string().describe('JSON object các trường, ví dụ {"Tên":"A","Số":1}'),
    },
    handler: async (a, api, h) => batchCreate(api, a, [{ fields: h.jsonArg(a.fields, 'fields') }]),
  },
  {
    name: 'base_record_batch_create',
    desc: '[BASE] Tạo nhiều bản ghi cùng lúc.',
    schema: {
      base_token: z.string(),
      table_id: z.string(),
      records: z.string().describe('JSON mảng: [{"fields":{…}}, …]'),
    },
    handler: async (a, api, h) => {
      const recs = h.jsonArg(a.records, 'records');
      return batchCreate(api, a, Array.isArray(recs) ? recs : [recs]);
    },
  },
  {
    name: 'base_data_query',
    desc: '[BASE] Truy vấn/tổng hợp dữ liệu Base bằng JSON DSL (group, filter, sort, top N). dimensions và measures không được cùng rỗng.',
    schema: { base_token: z.string(), dsl: z.string().describe('Chuỗi JSON DSL') },
    handler: async (a, api, h) =>
      api.post(`/open-apis/base/v3/bases/${encodeURIComponent(a.base_token)}/data/query`, {
        body: h.jsonArg(a.dsl, 'dsl'),
      }),
  },

  // ── Dashboard (tên khớp bản zip) ──────────────────────────────────────
  {
    name: 'dashboard_create',
    desc: '[BASE] Tạo dashboard trong Base.',
    schema: { base_token: z.string(), name: z.string() },
    method: 'POST',
    path: '/open-apis/base/v3/bases/{base_token}/dashboards',
    body: ['name'],
  },
  {
    name: 'dashboard_block_list',
    desc: '[BASE] Liệt kê block trong dashboard.',
    schema: { base_token: z.string(), dashboard_id: z.string() },
    method: 'GET',
    path: '/open-apis/base/v3/bases/{base_token}/dashboards/{dashboard_id}/blocks',
  },
  {
    name: 'dashboard_block_create',
    desc:
      '[BASE] Tạo block biểu đồ trong dashboard. data_config BẮT BUỘC — thiếu là Lark trả lỗi rỗng. ' +
      'Shape đã kiểm chạy được: {"table_name":"TÊN BẢNG","count_all":true,' +
      '"group_by":[{"field_name":"TÊN TRƯỜNG","mode":"integrated"}]}. ' +
      'table_name là TÊN hiển thị của bảng, KHÔNG phải table_id. field_name là TÊN trường, không phải field_id. ' +
      'type đã kiểm: bar, column, line, pie (cần group_by) và statistics (chỉ cần count_all, không cần group_by). ' +
      'Phép đo duy nhất dùng được qua API là đếm số bản ghi (count_all). Muốn tổng/trung bình một trường số thì ' +
      'API chưa nhận — phải sửa block đó trong giao diện Lark.',
    schema: {
      base_token: z.string(),
      dashboard_id: z.string(),
      name: z.string(),
      type: z.string().describe('bar | column | line | pie | statistics'),
      data_config: z
        .string()
        .describe('JSON. VD: {"table_name":"List Champion","count_all":true,"group_by":[{"field_name":"Phòng ban","mode":"integrated"}]}'),
    },
    handler: async (a, api, h) => {
      const cfg = normalizeDataConfig(h.jsonArg(a.data_config, 'data_config'), a.type);
      try {
        return await api.post(
          `/open-apis/base/v3/bases/${encodeURIComponent(a.base_token)}/dashboards/${encodeURIComponent(a.dashboard_id)}/blocks`,
          { body: { name: a.name, type: a.type, data_config: cfg } },
        );
      } catch (e) {
        throw explainBlockError(e, cfg, a.type);
      }
    },
  },
  {
    name: 'dashboard_block_delete',
    desc: '[BASE] Xoá một block khỏi dashboard.',
    schema: { base_token: z.string(), dashboard_id: z.string(), block_id: z.string() },
    method: 'DELETE',
    path: '/open-apis/base/v3/bases/{base_token}/dashboards/{dashboard_id}/blocks/{block_id}',
  },
  {
    name: 'dashboard_arrange',
    desc: '[BASE] Sắp xếp bố cục dashboard.',
    schema: { base_token: z.string(), dashboard_id: z.string(), layout: z.string().optional().describe('JSON layout') },
    handler: async (a, api, h) =>
      api.post(
        `/open-apis/base/v3/bases/${encodeURIComponent(a.base_token)}/dashboards/${encodeURIComponent(a.dashboard_id)}/arrange`,
        { body: a.layout ? h.jsonArg(a.layout, 'layout') : {} },
      ),
  },

  // ── Automation ────────────────────────────────────────────────────────
  {
    name: 'base_workflow_list',
    desc: '[BASE] Liệt kê automation của một Base.',
    schema: { base_token: z.string() },
    method: 'POST',
    path: '/open-apis/base/v3/bases/{base_token}/workflows/list',
  },
  {
    name: 'base_workflow_enable',
    desc: '[BASE] Bật hoặc tắt một automation.',
    schema: { base_token: z.string(), workflow_id: z.string(), enable: z.boolean().optional() },
    handler: async (a, api) => {
      const action = a.enable === false ? 'disable' : 'enable';
      return api.patch(
        `/open-apis/base/v3/bases/${encodeURIComponent(a.base_token)}/workflows/${encodeURIComponent(a.workflow_id)}/${action}`,
        { body: {} },
      );
    },
  },
  {
    name: 'base_workflow_create',
    desc:
      '[BASE] Tạo automation mới. LƯU Ý GIỚI HẠN CỦA LARK: API chỉ tạo được trigger loại AddRecordTrigger ' +
      '(khi có dòng mới). FieldChangeTrigger và trigger theo lịch bị chặn hoàn toàn qua API — phải tạo bằng giao diện Lark.',
    schema: { base_token: z.string(), workflow_json: z.string().describe('JSON định nghĩa workflow') },
    handler: async (a, api, h) =>
      api.post(`/open-apis/base/v3/bases/${encodeURIComponent(a.base_token)}/workflows`, {
        body: h.jsonArg(a.workflow_json, 'workflow_json'),
      }),
  },
];

/**
 * Base v3 nhận bản ghi theo dạng CỘT: {fields:["Tên","Số"], rows:[["A",1]]}.
 * KHÔNG phải {records:[{fields:{…}}]} như bitable v1 — gửi shape cũ thì Lark trả
 * `800010701 invalid_request: Unrecognized key(s) in object: 'records'`. Shape
 * này bóc từ `lark-cli base +record-batch-create --dry-run` của bản zip.
 *
 * Tool vẫn nhận {fields:{…}} cho từng bản ghi vì đó là dạng dễ viết đúng hơn;
 * việc dựng ma trận cột nằm ở đây.
 */
function batchCreate(api, a, records) {
  const rows = records.map((r) => (r && typeof r === 'object' && 'fields' in r ? r.fields : r) || {});
  // Hợp của mọi khoá, giữ thứ tự xuất hiện — bản ghi thiếu trường thì để null
  const fields = [];
  for (const row of rows) for (const k of Object.keys(row)) if (!fields.includes(k)) fields.push(k);
  if (!fields.length) throw new Error('Không có trường nào để ghi.');

  return api.post(
    `/open-apis/base/v3/bases/${encodeURIComponent(a.base_token)}/tables/${encodeURIComponent(a.table_id)}/records/batch_create`,
    { body: { fields, rows: rows.map((row) => fields.map((f) => (row[f] === undefined ? null : row[f]))) } },
  );
}
