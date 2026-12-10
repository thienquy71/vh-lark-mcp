# Bản Việt Hương chạy bằng Docker — KHÔNG dùng supervisor.js.
# supervisor lo tunnel + tự bật lại; trên VPS thì Traefik lo TLS và Docker lo
# restart, nên vào thẳng src/server.js. Chạy supervisor trong container là có
# hai thứ cùng giành việc bật lại.
FROM node:24-alpine

WORKDIR /app

# npm ci trước, copy code sau — sửa code không phải cài lại dependency
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# config.js đọc version từ package.json nên package.json phải có trong image
COPY src ./src
# Công cụ quản trị: docker compose exec … node token.js / revoke.js
COPY token.js revoke.js setup-log-base.js ./
COPY test ./test

# Token nằm ở đây, mã hoá bằng TOKEN_ENC_KEY. PHẢI là volume bền:
# mất thư mục này = cả team Việt Hương đăng nhập lại.
ENV DATA_DIR=/data
RUN mkdir -p /data && chown node:node /data
VOLUME /data

# Không chạy bằng root: server này nhận request từ internet.
USER node

ENV PORT=8787
EXPOSE 8787

# Server tự chết khi Lark đổi gì thì Docker bật lại; healthcheck để Docker biết
# tiến trình còn sống chứ không treo. /health không cần auth.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
