#!/usr/bin/env bash
# Credit Atlas 发布：更新版本号 → 本地 build+guard → 推送 main/release → 打 tag 触发 GitHub Release
# 用法：bash scripts/release.sh X.Y.Z [--no-push]
set -euo pipefail
VER="${1:-}"
[ -n "$VER" ] || { echo "用法：bash scripts/release.sh X.Y.Z" >&2; exit 1; }
case "$VER" in [0-9]*.[0-9]*.[0-9]*) ;; *) echo "版本号格式应为 X.Y.Z" >&2; exit 1 ;; esac
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
REPO_SLUG="${ATLAS_REPO_SLUG:-yfireabyss/credit-atlas}"
REMOTE="${ATLAS_REMOTE:-atlas}"

[ -z "$(git status --porcelain)" ] || { echo "工作区不干净，请先提交或清理" >&2; git status --short; exit 1; }
grep -q "^## \[$VER\]" CHANGELOG.md || { echo "CHANGELOG.md 缺少 ## [$VER] 段落" >&2; exit 1; }
grep -q "\"version\": \"$VER\"" package.json || echo "提示：package.json 版本不是 $VER（将自动改写）"

git pull --ff-only "$REMOTE" main >/dev/null 2>&1 || true
printf '%s' "$VER" > VERSION
node -e "
const fs=require('fs');
for (const f of ['package.json','package-lock.json']) {
  const j=JSON.parse(fs.readFileSync(f,'utf8')); j.version='$VER';
  if (j.packages && j.packages['']) j.packages[''].version='$VER';
  fs.writeFileSync(f, JSON.stringify(j,null,2)+'\n');
}
"
npm run build >/dev/null
node dist/cli.js guard
if [ -z "$(git status --porcelain)" ]; then
  echo "版本号已是 $VER，无文件变更；直接打 tag"
else
  git add -A
  git commit -m "release: v$VER"
fi
git branch -f release HEAD
git push "$REMOTE" main
git push "$REMOTE" release
if git rev-parse -q --verify "refs/tags/v$VER" >/dev/null; then
  echo "tag v$VER 已存在" >&2; exit 1
fi
git tag -a "v$VER" -m "v$VER"
git push "$REMOTE" "refs/tags/v$VER"
echo "已推送 tag v$VER，等待 Actions 发布 Release："
echo "  https://github.com/$REPO_SLUG/actions/workflows/release.yml"
echo "发布完成后部署机执行：bash deploy.sh --update"
