Mỗi dịch vụ khác muốn dùng chung Caddy (HTTPS) của stack này đặt một file
`<tên>.caddy` ở đây, rồi:

    docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile

File `*.caddy` thật chứa tên miền của server nên không commit (.gitignore).
Container đích phải tham gia network `vh-lark-mcp_default`.
