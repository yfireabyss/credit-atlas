# Credit Atlas 0.3.0 单镜像：完整运行环境（Node 24 + npm + git + 原生编译链）
#
# 设计要点：
#   1) 运行代码固化在宿主挂载目录（默认 ./ → /workspace）：源码、依赖、编译产物、运行数据都在宿主，
#      容器重建/换镜像都不丢；容器内 git pull / npm install 直接改宿主目录。
#   2) 镜像提供完整运行环境：node 24、npm、git、编译原生模块所需的工具链。
#   3) 国内源固化进镜像：npm 淘宝源 + GitHub 加速（git insteadOf），容器内无需再配代理。
#   4) 未挂载宿主目录时，回退用镜像内置的 /opt/credit-atlas（自包含可运行）。
ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG GITHUB_MIRROR=https://gh-proxy.com/https://github.com/
ARG DSH_VERSION=0.3.0-rc.3
ARG APT_MIRROR=https://mirrors.aliyun.com/debian
ARG APT_SECURITY_MIRROR=https://mirrors.aliyun.com/debian-security

FROM node:24-slim
ARG NPM_REGISTRY
ARG GITHUB_MIRROR
ARG DSH_VERSION
ARG APT_MIRROR
ARG APT_SECURITY_MIRROR
ENV NODE_ENV=production \
    PORT=3100 \
    HOST=0.0.0.0 \
    NPM_CONFIG_REGISTRY=${NPM_REGISTRY} \
    DSH_VERSION=${DSH_VERSION} \
    WORKSPACE=/workspace

# 完整运行环境：git（github 更新）、编译工具链（npm 原生模块）、证书（https 拉取）
# apt 源固化到国内镜像（阿里云），再装完整运行环境
RUN set -eux; \
    . /etc/os-release; \
    # 先用 http（bootstrap 镜像里可能缺 ca-certificates），装完 CA 再切 https
    APT_MIRROR_HTTP="$(echo "${APT_MIRROR}" | sed 's#^https://#http://#')"; \
    APT_SECURITY_HTTP="$(echo "${APT_SECURITY_MIRROR}" | sed 's#^https://#http://#')"; \
    sed -i "s|http://deb.debian.org/debian-security|${APT_SECURITY_HTTP}|g; s|http://deb.debian.org/debian|${APT_MIRROR_HTTP}|g; s|https://deb.debian.org/debian-security|${APT_SECURITY_HTTP}|g; s|https://deb.debian.org/debian|${APT_MIRROR_HTTP}|g" \
        /etc/apt/sources.list.d/debian.sources; \
    if [ -f /etc/apt/sources.list ]; then sed -i "s|deb.debian.org/debian-security|${APT_SECURITY_HTTP#http://}|g; s|deb.debian.org/debian|${APT_MIRROR_HTTP#http://}|g" /etc/apt/sources.list; fi; \
    apt-get update; \
    apt-get install -y --no-install-recommends git ca-certificates build-essential python3 make g++; \
    rm -rf /var/lib/apt/lists/*; \
    npm config set registry "${NPM_REGISTRY}"; \
    git config --global url."${GITHUB_MIRROR}".insteadOf "https://github.com/"; \
    git config --global url."${GITHUB_MIRROR}".insteadOf "git://github.com/"; \
    git config --global --add safe.directory '*'

# 镜像内置一份源码（自包含可运行；挂载宿主目录时会被 /workspace 覆盖）
WORKDIR /opt/credit-atlas
COPY --chown=node:node package.json package-lock.json* tsconfig.json ./
RUN npm ci --include=dev --no-audit --no-fund || npm install --include=dev --no-audit --no-fund
COPY --chown=node:node src ./src
COPY --chown=node:node frontend ./frontend
COPY --chown=node:node wiki ./wiki
COPY --chown=node:node plugins ./plugins
COPY --chown=node:node docs ./docs
COPY --chown=node:node VERSION CHANGELOG.md README.md ./
RUN npm run build \
 && npm install "@deepseek-ai/dsh@${DSH_VERSION}" --save-optional --no-audit --no-fund --force \
 && test -d node_modules/@deepseek-ai/dsh \
 && npm cache clean --force

# 说明：新版本请使用 deploy/runtime.Dockerfile（运行时镜像，不含业务代码）+ deploy.sh（GitHub Release 部署）。
# 本文件保留用于单镜像/本地开发构建。
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
 && mkdir -p ${WORKSPACE} /home/node \
 && chown node:node ${WORKSPACE} /home/node
WORKDIR ${WORKSPACE}
# 容器以非 root 运行（node 用户 uid=1000 gid=1000，与宿主 fireabyss 一致）：
# 固化目录里的源码/依赖/数据都归宿主普通用户所有，不再产生 root 属主文件。
USER node
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/cli.js", "start"]
