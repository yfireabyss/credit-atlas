# 基于官方 Node 24 镜像：自带 node:sqlite、xz、ca-certificates，无需 apt-get 下载
FROM node:24-bookworm-slim

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY lib/ ./lib/
COPY server.js bench.mjs ./
COPY lib/checkins.js lib/adapters.js lib/platform.js lib/platform-api.js lib/console.js ./lib/

ENV PORT=3100 \
    DATA_DIR=/app/data \
    POLL_MS=600000 \
    DAYS=30 \
    ADMIN_USER=admin \
    ADMIN_PASS=change-me-please

# 源码对任意 uid 可读（便于以宿主 uid 运行），数据目录可写
RUN mkdir -p /app/data /app/credentials \
    && chmod -R a+rX /app \
    && chmod 777 /app/data /app/credentials

# 凭据目录需要可写（支持通过 API/MCP 更新凭据），因此以 root 运行；
# 如需降权，可把挂载目录 chmod 777 后改用 USER node
USER root

EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
