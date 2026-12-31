# 部署与更新

本服务采用「版本化发布 + 源码指纹校验 + 健康闸门 + 按需重建」的部署方式，杜绝「只传了部分文件导致线上 ImportError / 重启循环」这类事故，同时保证**插件与前端变更不重启容器、服务不中断**。

## 版本号

- 唯一来源：仓库根 `VERSION`（当前 `0.2.6`；`main` 分支不改版本号，对外开发版标识为 `0.2.6.<提交码>`）。
- 构建时注入 `APP_VERSION` / `APP_COMMIT` / `APP_BUILD_TIME`（见 `backend_py/Dockerfile` 与 `docker-compose.yml`）。
- `GET /health` 返回 `version` / `commit` / `buildTime` / `manifestFiles`；`GET /api/system/version` 返回同一组信息。
- 改代码后必须运行 `python3 scripts/gen_manifest.py` 重新生成 `deploy/manifest.json`，否则指纹校验会失败（这是刻意设计：防止「源码改了但清单是旧的」）。

## 源码指纹

`deploy/manifest.json` 记录当前源码目录的 sha256（`backend_py/app`、`plugins`、`frontend`、`scripts`、`VERSION`；当前 137 个文件）。

```bash
python3 scripts/gen_manifest.py            # 生成
python3 scripts/gen_manifest.py --verify   # 校验（0=通过）
```

校验失败会列出 `missing` / `mismatch` / `extra`，部署脚本据此拒绝继续。

## 一键部署（首次）

```bash
git clone <repo> credit-atlas && cd credit-atlas
./scripts/install.sh
```

做的事：校验指纹 → 生成缺失的 `.env`（随机 `ADMIN_PASS` / `JWT_SECRET` / MySQL 密码）→ 建 `data/` 目录 →
`docker compose up -d --build` → 轮询 `/health` 核对版本号。

幂等：已有 `.env` 与 `data/` 不会被覆盖，可重复执行。

## 手动更新

```bash
./scripts/update.sh --check          # 只检查是否有新版本
./scripts/update.sh                  # 更新到 GitHub 最新 Release
./scripts/update.sh --version 0.2.6  # 更新到指定版本
./scripts/update.sh --channel dev    # 部署 main 分支最新提交
./scripts/update.sh --source ./dist  # 用本地发布包（离线）
```

流程：查目标（版本号或分支 → 提交号）→ 下载并校验 SHA256 与包内源码指纹 → 备份当前代码到
`.update-backups/<时间戳>-<旧版本>/` → 原子替换源码 → **按变更范围决定是否重建**（见下）→ 轮询 `/health` 核对版本与提交号。

**失败自动回滚**：构建失败或健康闸门不通过，自动恢复备份并重建旧版本。

**不会碰的数据**（更新路径不包含）：`data/`、`data/credentials/`、`.env`、MySQL 数据卷、`mysql-data/`。
更新只改 `backend_py/`、`frontend/`、`plugins/`、`scripts/`、`deploy/` 与 `VERSION` 等源码文件。

---

## 按需重建：什么才需要重启容器

容器通过 bind mount 暴露了可热更目录，所以**不是每次更新都要重启**。

| 改动位置 | 是否重启容器 | 生效方式 |
|---|---|---|
| `plugins/<插件id>/backend/**` | **不重启** | 插件目录指纹变化 → 每个 worker 2～10 秒内自动热加载；部署脚本额外调 `POST /api/hot-reload/apply` |
| `frontend/**` | **不重启** | 前端 `server.py` 每次请求 `read_bytes()` 读 `index.html`，改完刷新页面即生效 |
| `deploy/**`、`scripts/**` | **不重启** | 仅影响清单与脚本 |
| `backend_py/app/**` | 重建镜像并重启服务容器 | 这部分被 `COPY` 进镜像，必须重建 |
| `backend_py/Dockerfile`、`backend_py/requirements.txt`、`VERSION` | 重建镜像并重启服务容器 | 同上 |

`update.sh` 的判定逻辑（与备份目录逐项比对）：

```bash
NEED_REBUILD=0
# Dockerfile / requirements.txt / VERSION 任一变化 → 1
# backend_py/app 目录 diff 非空 → 1
if [ "$NEED_REBUILD" = "1" ]; then
  $DC up -d --build          # 重建并重启（服务短暂中断）
else
  # 不重建、不重启：自动登录后调 /api/hot-reload/apply
fi
```

输出形如：

```
[update] 仅挂载目录/静态资源变化：不重建镜像、不重启容器
[update] 插件热加载：plugins=13 errors=0
[update] 更新完成：0.2.6.33e2604 → 0.2.6.fb1fda7 ✔
```

### 为什么「一律重启」是错的

- 服务中断会打断正在跑的流式对话、正在进行的签到/采集轮次；
- 插件与前端本就是热插拔的，重启没有收益；
- 重建镜像还有一次几十秒到几分钟的服务不可用。

因此现在的口径是：**只有镜像内的代码变了才重启。**

### 挂载点保护（必须知道）

`replace_dir()` **不能 `rm -rf` 掉 `$ROOT/$rel` 本身**：

```bash
# 正确：保留目录 inode，只清空内部内容再拷入
mkdir -p "$ROOT/$rel"
find "$ROOT/$rel" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
cp -a "$SRC/$rel/." "$ROOT/$rel/"
```

`plugins/` 与 `frontend/` 是容器的 bind mount 挂载点。删掉目录本身会让容器内的挂载变成已删除 inode——容器里 `/app/plugins` 瞬间变空、插件加载数从 13 掉到 0、前端页面 404。回滚路径同样必须用「原地替换」而不是删目录。

---

## 在控制台检测更新

登录控制台 →「系统设置 → 版本与更新」：显示当前版本、提交与指纹文件数，点「检测更新」调用
`GET /api/system/update/check`，有新版时展示 Release 说明。检测只读，不执行安装。

后端接口（管理员）：

- `GET /api/system/version` — 当前版本
- `GET /api/system/update/check?force=1` — 对比发布仓库最新 Release
- `GET /api/system/changelog` — `CHANGELOG.md` 摘要

发布仓库默认 `yfireabyss/credit-atlas`，可用环境变量 `UPDATE_REPO=owner/name` 覆盖；
GitHub 匿名接口有速率限制，可设 `UPDATE_GITHUB_TOKEN` 提高额度（只读）。

## 分支与发行（维护者）

只维护两条长期分支（完整规约见 `AGENTS.md`「分支规约（强制）」）：

| 分支 | 角色 | `VERSION` | tag / Release | 部署 |
|---|---|---|---|---|
| `main` | 开发/集成 | **不改**，标识 `0.2.6.<提交码>` | 不打 | `./scripts/update.sh --channel dev` |
| `release` | 发行 | **只在这里改**（发版提交） | 由它打 `vX.Y.Z` | `./scripts/update.sh --channel release` |

发版（唯一路径）：`main` 合并进 `release` → 在 `release` 改 `VERSION`、写 CHANGELOG 正式小节、
`python3 scripts/gen_manifest.py`、`bash scripts/guard.sh` → 提交 → `git tag vX.Y.Z` →
`git push origin release vX.Y.Z` → 发版提交回灌 `main`。

`.github/workflows/release.yml` 会自动：校验 tag 提交位于 `release` 分支 → 校验 tag 与 `VERSION` 一致 →
校验指纹 → 跑守卫 → 打包 `credit-atlas-<版本>.tar.gz` 与 `SHA256SUMS` → 以 `CHANGELOG.md` 对应小节为说明创建 GitHub Release。

## 版本号与提交编号

**版本号只在发版时更新**：`VERSION` 只在打 `vX.Y.Z` tag 发布 Release 时改动。其余改动不动版本号、
不打 tag、不建 Release，改用「发布版本 + 提交码」命名，形如 `0.2.6.5805fd5`。

| 载体 | 内容 | 谁写 |
|---|---|---|
| `VERSION` | 发布版号（`0.2.6`） | 仅发版时改 |
| `COMMIT` | 当前部署内容的提交号 | `update.sh` 部署成功后写；发布包由 `release.yml` 写入 |
| `/health` 的 `version` / `build` / `commit` | 发布版号 / 开发版标识 / 提交号 | `app/version.py` 读取 |

判定规则：

- **版本号不同** → 正常升级；
- **版本号相同、提交编号不同** → 也要更新（内容变了，只是没发版）；
- **版本号与提交编号都相同** → `update.sh` 直接退出，不做无谓重建。

### 两条部署通道

```bash
./scripts/update.sh --check                 # 只读：分别报告最新 Release / main / release
./scripts/update.sh --version 0.2.6         # 发布通道：拉发布版（tag 对应的 Release 资产）
./scripts/update.sh --channel dev           # 开发通道：部署 main 最新提交（= --ref main）
./scripts/update.sh --channel release       # 发行通道：部署 release 最新提交（= --ref release）
./scripts/update.sh --ref <任意分支>         # 部署任意分支最新提交
```

`--ref` 走 GitHub 分支 tarball，**提交号取自 tarball 顶层目录名**（`yfireabyss-credit-atlas-<提交码>`），
API `commits/<ref>` 仅作兜底（匿名接口常被限流）；取到的提交号写入 `COMMIT`，容器据此回报新内容。
未发布的改动就是这样上线的，不需要为每次改动发一个 Release。输出形如：

```
[update] 目标：0.2.6.5805fd5｜当前：0.2.6.33065f5
[update] 更新完成：0.2.6.33065f5 → 0.2.6.5805fd5 ✔
```

## 构建缓存（更新快慢的关键）

需要重建时，`update.sh` 会在部署机上执行 `docker compose up -d --build`。**构建耗时几乎全部来自
镜像里 `apt-get install` + `playwright install --with-deps chromium` 这一层**（约 100MB / 111 个包）。
Docker 按层缓存：只要这一层的**指令文本一字不变**，命中缓存后整次重建约 **1～2 秒**。

### 什么会让缓存失效（导致又跑一遍几十分钟的 apt 下载）

| 改动 | 后果 |
|---|---|
| 改 `backend_py/Dockerfile` 里 apt 源那一行（如换镜像源） | 该层缓存作废 → 重下 ~100MB |
| 改 `backend_py/requirements.txt` | pip 层缓存作废 → 重新装依赖（apt 层仍在） |
| 改 `_token_crypto.py`（crypto-builder 阶段） | 只重编 `.so`，不影响 apt 层 |
| `docker builder prune` / 磁盘压力清理缓存 | 全部作废 |

> **规约**：镜像源一经选定不要再改。当前固定为 `mirrors.aliyun.com`
> （tuna 对 t430 的 debian pool 会 403，官方源在 t430 只有 ~270KB/s）。
> 真要换源，就把换源当作一次「重建成本」提前安排。

### 怎么确认缓存还在命中

```bash
cd /home/fireabyss/credit-mcp
docker compose build credit-pool-service-mcp 2>&1 | grep -E "CACHED|apt-get update"
# 期望：apt 那层输出 CACHED，整次构建 1～2 秒
```

## 部署事故的根因与防治

事故：部署目录只更新了部分文件（`platform_settings.py` 新版导入了 `platform_catalog`，但
`model_catalog.py` 等仍是旧版）→ 容器启动 `ImportError` → 重启循环。

| 根因 | 防治 |
|---|---|
| 无版本标识，无法判断线上是哪个版本 | `VERSION` + `/health` 回报版本与提交 |
| 无文件完整性概念，部分更新无人发现 | `deploy/manifest.json` sha256 指纹，校验失败拒绝部署 |
| 无健康闸门，坏部署静默留下 | `install.sh` / `update.sh` 轮询 `/health` 核对版本，失败回滚 |
| 删掉 bind mount 挂载点目录，容器内目录变空 | `replace_dir()` 保留目录 inode，只替换内部内容 |
| 手工 scp 单文件绕过发布流程 | 统一走 `scripts/update.sh` 或 Release 资产 |
| 一律重建重启，插件/前端更新也要中断服务 | 按变更范围判定：只改挂载目录则热加载，不重启 |
