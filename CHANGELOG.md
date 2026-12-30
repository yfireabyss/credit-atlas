# 变更记录

## [0.2.1] - 2026-12-30

### 版本化部署与更新
- 新增 `VERSION`（唯一版本来源），`/health` 与 `/api/system/version` 回报版本号、提交、构建时间与源码指纹文件数。
- 新增 `deploy/manifest.json` 源码指纹清单与 `scripts/gen_manifest.py`（生成 / `--verify` 校验），校验失败拒绝部署。
- 新增 `scripts/install.sh` 一键部署（幂等，缺失时生成随机 `.env` 密钥，健康闸门核对版本）。
- 新增 `scripts/update.sh` 手动更新：校验 SHA256 与源码指纹 → 备份当前代码 → 原子替换 → 重建启动 → 健康检查，失败自动回滚；不触碰 `data/`、凭据、`.env` 与 MySQL 卷。
- 新增 `.github/workflows/release.yml`：打 `v*` tag 自动跑守卫、校验指纹、打包发布资产、创建带更新说明的 GitHub Release。
- 新增 `docs/UPDATE.md` 部署与更新手册。

### 更新检测
- 新增 `backend_py/app/update_check.py` 与 `/api/system/version`、`/api/system/update/check`、`/api/system/changelog`；控制台设置页展示当前版本、检测更新并展示更新说明。
- 新增环境变量 `UPDATE_REPO`（默认 `yfireabyss/credit-atlas`）。

### 工程
- 控制台版本面板、源码指纹、部署脚本与发布工作流。
