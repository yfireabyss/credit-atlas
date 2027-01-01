# Credit Atlas 0.3.0 单镜像（Node 24 + SQLite，单端口 3100）
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json* tsconfig.json ./
RUN npm ci --include=dev --no-audit --no-fund || npm install --include=dev --no-audit --no-fund
COPY src ./src
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3100 \
    HOST=0.0.0.0 \
    DATA_DIR=/app/data \
    CRED_DIR=/app/data/credentials
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund
COPY --from=build /app/dist ./dist
COPY frontend ./frontend
COPY wiki ./wiki
COPY VERSION CHANGELOG.md README.md ./
COPY docs ./docs
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/cli.js", "start"]
