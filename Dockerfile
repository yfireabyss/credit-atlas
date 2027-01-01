# Credit Atlas 0.3.0 单镜像（Node 24 + SQLite，单端口 3100）
#
# 国内网络约定（全部固化在镜像内，容器内无需再配）：
#   - npm 走淘宝源 https://registry.npmmirror.com
#   - git 走国内 GitHub 加速 https://gh-proxy.com/https://github.com/（并保留直连兜底）
#   - 内嵌 DSH 运行时依赖 @deepseek-ai/dsh 一并固化进镜像，开箱即用
ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG GITHUB_MIRROR=https://gh-proxy.com/https://github.com/
ARG DSH_VERSION=0.3.0-rc.3

FROM node:24-slim AS build
ARG NPM_REGISTRY
ARG GITHUB_MIRROR
ARG DSH_VERSION
WORKDIR /app
RUN npm config set registry "${NPM_REGISTRY}" \
 && git config --global url."${GITHUB_MIRROR}".insteadOf "https://github.com/" \
 && git config --global url."${GITHUB_MIRROR}".insteadOf "git://github.com/" \
 && git config --global --add safe.directory '*'
COPY package.json package-lock.json* tsconfig.json ./
RUN npm ci --include=dev --no-audit --no-fund || npm install --include=dev --no-audit --no-fund
COPY src ./src
RUN npm run build

FROM node:24-slim
ARG NPM_REGISTRY
ARG GITHUB_MIRROR
ARG DSH_VERSION
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3100 \
    HOST=0.0.0.0 \
    DATA_DIR=/app/data \
    CRED_DIR=/app/data/credentials \
    NPM_CONFIG_REGISTRY=${NPM_REGISTRY}
# 国内源固化：npm 淘宝源 + git GitHub 加速（直连仍可用，代理只做 insteadOf 改写）
RUN npm config set registry "${NPM_REGISTRY}" \
 && git config --global url."${GITHUB_MIRROR}".insteadOf "https://github.com/" \
 && git config --global url."${GITHUB_MIRROR}".insteadOf "git://github.com/" \
 && git config --global --add safe.directory '*'
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund
# 内嵌 DSH 运行时（可选 peer 依赖）固化进镜像：开箱即用，无需进容器再装
RUN npm install "@deepseek-ai/dsh@${DSH_VERSION}" --save-optional --no-audit --no-fund --force \
 && test -d node_modules/@deepseek-ai/dsh \
 && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY frontend ./frontend
COPY wiki ./wiki
COPY plugins ./plugins
COPY VERSION CHANGELOG.md README.md ./
COPY docs ./docs
RUN mkdir -p /app/data /app/data/credentials /app/data/plugins
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/cli.js", "start"]
