# Credit Atlas 运行时镜像（运行时依赖 + DSH，不含业务代码）
# 业务代码由 Release 资产提供，只读挂载到 /opt/credit-atlas/releases/<id>。
# 只要 package-lock.json / DSH_VERSION / 本文件不变，运行时镜像即保持不变；
# 指纹 runtimeKey = sha256(package-lock.json + 本文件 + DSH_VERSION)[0:12]。
ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG GITHUB_MIRROR=https://gh-proxy.com/https://github.com/
ARG DSH_VERSION=0.3.0-rc.3

FROM node:24-slim
ARG NPM_REGISTRY
ARG GITHUB_MIRROR
ARG DSH_VERSION
ENV NODE_ENV=production \
    PORT=3100 \
    HOST=0.0.0.0 \
    NPM_CONFIG_REGISTRY=${NPM_REGISTRY} \
    DSH_VERSION=${DSH_VERSION}

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates bash git; \
    rm -rf /var/lib/apt/lists/*; \
    npm config set registry "${NPM_REGISTRY}"; \
    git config --global --add safe.directory '*'

WORKDIR /opt/credit-atlas
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund
RUN npm install "@deepseek-ai/dsh@${DSH_VERSION}" --save-optional --no-audit --no-fund --force \
 && test -d node_modules/@deepseek-ai/dsh \
 && npm cache clean --force

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
 && mkdir -p /workspace /opt/credit-atlas/releases /home/node \
 && chown -R node:node /workspace /opt/credit-atlas/releases /home/node

USER node
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=20s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/cli.js", "start"]
