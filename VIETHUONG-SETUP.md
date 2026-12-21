# VH Lark MCP — bản Việt Hương

Lark MCP thuần như Hapas: **không có tool truy vấn Postgres nghiệp vụ**. Dựng từ
`LamsonRetail/hapas-lark-remote` commit `4da74c0` (11/08/2026), cộng:

- **Sửa `dashboard_block_create`** (từ bản Calie): chuẩn hoá `data_config` trước
  khi gửi Lark. Test: `npm run test:dashboard`.
- **Gộp quyền tool trong Claude về một nhóm** "Always allow" (từ bản Calie).
  `SINGLE_TOOL_PERMISSION_GROUP=0` để tách lại hai nhóm như Hapas.
- **Log ra Lark Base + Postgres riêng**, thay cho Supabase.
- **Dashboard theo dõi `/admin`**, tương đương trang Admin của web-portal Hapas.

61 tool. Chưa có 9 tool Base mới của Hapas (view, field, form, button,
workflow get/update): repo gốc đã private.

## Tên miền

| Dịch vụ | Connector (dán vào Claude) | Dashboard |
|---|---|---|
| VH Lark MCP (repo này) | `https://lark-mcp.keyshu.vn/mcp` | `https://lark-mcp.keyshu.vn/admin` |
| VH Data MCP ([repo riêng](https://github.com/thienquy71/vh-data-mcp)) | `https://data-mcp.keyshu.vn/mcp` | `https://data-mcp.keyshu.vn/admin` |

Cả hai đi qua Caddy của stack này: `MCP_HOST=lark-mcp.keyshu.vn` trong `.env`, còn
`data-mcp.keyshu.vn` nằm trong `caddy-sites/data.caddy` (xem `caddy-sites/README.md`).
Bản tạm `<ip>.sslip.io` lúc mới dựng đã bỏ. IP và mật khẩu chỉ nằm trong `.env`
trên server, không có trong repo.

## Thành phần (docker compose)

| Service | Việc | Ra ngoài |
|---|---|---|
| `lark-mcp` | Server MCP + dashboard `/admin` | Không — chỉ qua Caddy |
| `postgres` | Database **riêng** của bản này: `lark_mcp.audit_logs`, `lark_mcp.machines` | Không mở cổng |
| `caddy` | HTTPS (tự xin cert Let's Encrypt cho `MCP_HOST`) | Cổng 80, 443 |

Không dùng chung database nào đang có trên server.

## Ghi log

Mỗi lô log gửi song song tới mọi nơi đã cấu hình; nơi nào hỏng thì chỉ nơi đó
mất log, tool call không bị ảnh hưởng.

| Nơi | Để làm gì | Cấu hình |
|---|---|---|
| **Postgres riêng** | Kho lâu dài, nguồn của dashboard `/admin` | `LOG_DB_PASSWORD` (compose tự ghép URL) |
| **Lark Base** | Xem nhanh/lọc ngay trên Lark | `LOG_BASE_TOKEN`, `LOG_BASE_TABLE_ID` — tạo bằng `node setup-log-base.js ou_admin` |

- Base do **bot** tạo (server ghi bằng token bot), cấp `full_access` cho admin
  truyền vào rồi chuyển chủ sở hữu sang admin đầu tiên; bot vẫn giữ quyền ghi.
- **Chỉ chia sẻ Base cho admin**: cột "Tham số" chứa nội dung người dùng gửi đi
  (tối đa 2000 ký tự mỗi lượt).
- Bitable có trần số dòng mỗi bảng: Base là chỗ **xem**, Postgres mới là kho.
- Kiểm tra thật (ghi → đọc lại → xoá dòng thử): `node test/log-sinks.js`.

## Dashboard `/admin`

`https://lark-mcp.keyshu.vn/admin` — tổng quan (lượt gọi, người dùng hoạt động, tỉ lệ lỗi,
thời gian xử lý), lượt gọi theo ngày, tool/người dùng nhiều nhất, lỗi theo mã
Lark, tab **Nhật ký** (có tham số từng lượt) và **Người dùng** (danh sách kết nối).
Bộ lọc ngày / tìm kiếm / kết quả áp cho mọi khối cùng lúc.

**Đăng nhập bằng Lark**, không có mật khẩu chung (bản Hapas ghi cứng `admin123`).
Chỉ open_id trong `ADMIN_OPEN_IDS` được vào. Lần đầu: đăng nhập → màn hình báo
chưa có quyền kèm open_id của bạn → thêm vào `ADMIN_OPEN_IDS` → `docker compose up -d`.

## Deploy

```bash
# trên server, trong /opt/vh-lark-mcp (đã có .env)
docker compose up -d --build
docker compose exec lark-mcp node test/selftest-tools.js
docker compose exec lark-mcp node test/log-sinks.js   # ghi log thật → đọc lại → xoá
docker compose exec lark-mcp node test/admin-api.js   # API dashboard trên DB thật

# cập nhật code
git pull && docker compose up -d --build lark-mcp
```

Connector URL cho Claude: `https://lark-mcp.keyshu.vn/mcp`. Caddy cần cổng 80 và 443 mở
từ internet; lần đầu mất 30–60 giây mới có cert. Đổi `MCP_HOST` = mọi người phải
xoá connector và cắm lại.

Backup: volume `lark-mcp-data` (token, mã hoá bằng `TOKEN_ENC_KEY` — backup cả
khoá) và database (`docker compose exec postgres pg_dump -U lark_mcp lark_mcp`).

## Những chỗ không được làm sai

- **Một instance duy nhất.** Refresh token Lark dùng một lần; hai bản cùng chạy
  trên cùng dữ liệu = Lark thu hồi cả chuỗi, người dùng bị đăng xuất ngẫu nhiên.
- **`TOKEN_ENC_KEY` riêng**, không dùng lại khoá của Calie/Hapas.
- Code nằm trong image: sửa file xong phải `docker compose up -d --build`.
- Đổi tên cột trong Base log là mất log (Lark ghi theo tên cột). Tên cột nằm ở
  `src/logbase.js`.
