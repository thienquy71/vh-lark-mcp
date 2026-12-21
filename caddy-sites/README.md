Mỗi dịch vụ khác muốn dùng chung Caddy (HTTPS) của stack này đặt một file
`<tên>.caddy` ở đây, rồi:

    docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile

File `*.caddy` thật không commit ở đây (.gitignore): mỗi dịch vụ giữ bản gốc
trong repo của nó, rồi chép sang server. Container đích phải tham gia network
`vh-lark-mcp_default`.

Đang có trên server Việt Hương:

| File | Tên miền | Bản gốc |
|---|---|---|
| `data.caddy` | `data-mcp.keyshu.vn` → container `vh-data-mcp` | `deploy/caddy-site.caddy` trong repo vh-data-mcp |
