#!/usr/bin/env bash
# Credit Atlas 容器入口。
#
# 推荐模式（0.4.1+ 不可变 Release）：
#   ATLAS_RELEASE_DIR=/opt/credit-atlas/releases/<ver>-<sha12>
#   → 代码是只读挂载的 Release 产物（CI 已编译好 dist/），依赖来自镜像的 /opt/credit-atlas/node_modules，
#     数据在 /workspace/data（可写卷）。入口只校验后直接启动，不安装依赖、不重新编译。
#
# 兼容模式（旧 workspace / 镜像内置副本）：
#   /workspace  ← 宿主挂载目录（源码 / 依赖 / 编译产物 / 运行数据 全在这里）
#   /opt/credit-atlas ← 镜像内置副本（未挂载时的回退，自包含可运行）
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

# ---------- 不可变 Release 模式 ----------
if [ -n "${ATLAS_RELEASE_DIR:-}" ]; then
  if [ ! -f "${ATLAS_RELEASE_DIR}/dist/cli.js" ]; then
    echo "[entrypoint] ATLAS_RELEASE_DIR=${ATLAS_RELEASE_DIR} 缺少 dist/cli.js（Release 不完整）" >&2
    exit 1
  fi
  if [ ! -d "${ATLAS_RELEASE_DIR}/frontend" ]; then
    echo "[entrypoint] ATLAS_RELEASE_DIR=${ATLAS_RELEASE_DIR} 缺少 frontend/" >&2
    exit 1
  fi
  # 依赖由运行时镜像提供（/opt/credit-atlas/node_modules）；向上解析要求 release 放在 /opt/credit-atlas/releases/ 下
  case "${ATLAS_RELEASE_DIR}" in
    /opt/credit-atlas/releases/*) ;;
    *) echo "[entrypoint] 警告：ATLAS_RELEASE_DIR 不在 /opt/credit-atlas/releases/ 下，Node 可能解析不到镜像依赖" >&2 ;;
  esac
  cd "${ATLAS_RELEASE_DIR}"
  export ATLAS_RELEASE_MODE=1
  echo "[entrypoint] Release 模式：${ATLAS_RELEASE_DIR}（只读代码，数据目录=${DATA_DIR:-未设置}）"
  echo "[entrypoint] 版本：$(cat VERSION 2>/dev/null || echo '?')  commit：$(sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' .atlas-build.json 2>/dev/null | head -1)"
  exec "$@"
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
