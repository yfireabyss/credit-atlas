#!/usr/bin/env bash
# Credit Atlas 容器入口：把「固化目录」（挂载的宿主目录）当作唯一工作区。
#
#   /workspace  ← 宿主挂载目录（源码 / 依赖 / 编译产物 / 运行数据 全在这里）
#   /opt/credit-atlas ← 镜像内置副本（未挂载时的回退，自包含可运行）
#
# 容器内可直接：
#   git -C /workspace pull        # 从 GitHub 更新源码（加速源已在镜像内配置）
#   npm --prefix /workspace install <pkg>   # 更新依赖（淘宝源已在镜像内配置）
#   容器重建后，源码 / node_modules / dist / data 都还在宿主目录，不丢。
set -euo pipefail

WORKSPACE="${WORKSPACE:-/workspace}"
FALLBACK=/opt/credit-atlas

if [ -f "${WORKSPACE}/package.json" ]; then
  APP_DIR="${WORKSPACE}"
elif [ -f "${FALLBACK}/package.json" ]; then
  APP_DIR="${FALLBACK}"
  echo "[entrypoint] 未挂载工作区，回退到镜像内置副本 ${FALLBACK}"
else
  echo "[entrypoint] 找不到可运行的工作区" >&2
  exit 1
fi

cd "${APP_DIR}"
echo "[entrypoint] 工作目录：${APP_DIR}"

# 依赖：缺失才装（装在固化目录里，容器重建不丢）
# devDependencies（含 tsc）必须留着：容器内要能现场编译 dist/
export npm_config_production=false
export npm_config_omit=""

if [ ! -d node_modules ] || [ ! -f node_modules/.package-lock.json ] || [ ! -x node_modules/.bin/tsc ]; then
  echo "[entrypoint] 安装依赖（registry=${NPM_CONFIG_REGISTRY:-default}，含 devDependencies 以便现场编译）"
  npm install --include=dev --no-audit --no-fund
fi

# 内嵌 DSH 运行时：可选 peer 依赖，缺失时补装（--include=dev 防止裁掉 tsc）
if [ ! -d node_modules/@deepseek-ai/dsh ]; then
  echo "[entrypoint] 安装内嵌 DSH 运行时 @deepseek-ai/dsh@${DSH_VERSION:-0.3.0-rc.3}"
  npm install "@deepseek-ai/dsh@${DSH_VERSION:-0.3.0-rc.3}" --save-optional --include=dev --no-audit --no-fund --force || \
    echo "[entrypoint] DSH 运行时安装失败，运行时将标记为 unavailable"
fi

# tsc 仍缺失（老 lock 或被裁剪）时单独补回
if [ ! -x node_modules/.bin/tsc ]; then
  echo "[entrypoint] 补装 typescript（用于容器内重新编译）"
  npm install --include=dev --no-audit --no-fund typescript@^7.1.2 @types/node@^26.6.12 || \
    echo "[entrypoint] typescript 补装失败"
fi

# 编译产物：缺失或源码更新时重建
needs_build=0
if [ ! -f dist/cli.js ]; then
  needs_build=1
elif [ -n "$(find src tsconfig.json -newer dist/cli.js -print -quit 2>/dev/null)" ]; then
  needs_build=1
fi
if [ "$needs_build" = "1" ]; then
  echo "[entrypoint] 构建（tsc → dist/）"
  npm run build
fi

exec "$@"
