# Credit Atlas 项目规约

## 技术栈

- 后端：Node.js 24 + TypeScript + Fastify + SQLite（node:sqlite），入口 `src/app.ts` / CLI `src/cli.ts`。
- 0.3.0 起为单栈：无 Python、无 MySQL、无 MCP、无 Ollama；单端口 3100。
- 容器：`backend_py/Dockerfile`（`python:3.12-slim`），Compose 服务名 `credit-atlas-mcp`。
- 前端静态容器 `credit-atlas-mcp（3100 单端口统一提供前端与 API）`（Python 标准库静态服务 + 反向代理，`API_TARGET=http://credit-atlas-mcp:3100`）。
- 数据库容器 `credit-atlas-mysql`（MySQL，`credit_mcp` 库）。
- 容器间一律按 Compose 服务名 DNS 寻址：`credit-atlas-mysql:3306`、`http://credit-atlas-mcp:3100`，禁止在源码中硬编码容器 IP。
- 项目名统一以 `credit-atlas` 为前缀。

## 数据

- 运行时数据位于 `DATA_DIR`（容器内 `/app/data`）：`platform.json`、`users.json`、`apikeys.json`、`plugin-manager.json` 等 JSON 文件与 MySQL 表，更新时不得重建或覆盖。
- `CRED_DIR`（默认 `/app/data/credentials`）存放平台凭据；`.env` 存放部署密钥，均不进入版本库。

## 守卫与提交

- 提交前必须运行 `bash scripts/guard.sh`：Python 语法、入口一致性、相对 import、OpenAPI、硬编码 IP、pytest 单测、前端接口覆盖；不通过不提交。
- 前端为 `frontend/index.html（拆分为 css/app.css、css/bt-layout.css、js/app.js、js/nav.js）`（浏览器原生 JS）与 `frontend/server.py`（Python 标准库静态服务 + 反向代理）；插件 UI 模块 `plugins/<插件id>/ui/ui.js` 仅在浏览器运行。
- 有远程仓库时先 `git pull` 后提交；提交信息用简体中文。
- 改代码后需运行 `python3 scripts/gen_manifest.py` 重新生成 `deploy/manifest.json`，否则指纹校验会失败。
- **版本号只在发版时更新（强制）**：完整规则见下一节「版本号与提交编号」，不得自行发挥。

## 分支规约（强制）

只维护两条长期分支：`main`（开发/集成）与 `release`（发行）。其它临时分支（`feature/*`、`fix/*`）合并后删除。

| 分支 | 角色 | 放什么 | 改 `VERSION` 吗 | 打 tag / 建 Release 吗 | 部署命令 |
|---|---|---|---|---|---|
| `main` | 开发/集成分支 | 全部日常改动（功能、修复、文档、脚本） | **不改** | **不打** | `update.sh --channel dev`（= `--ref main`） |
| `release` | 发行分支 | 即将/已发布的最终代码 + 升好的 `VERSION` + CHANGELOG 正式小节 | **只在这里改** | 由它打 `vX.Y.Z` | `update.sh --channel release`（= `--ref release`） |

### 日常：只动 `main`

- 所有改动直接提交到 `main` 并推送；`main` 上**永远不改 `VERSION`、不打 tag、不建 Release**，身份就是 `0.2.6.<提交码>`。
- 线上要最新改动：`bash scripts/update.sh --channel dev`（或 `--ref main`）。

### 发版：从 `main` 推进 `release`（唯一路径）

1. `git switch main && git pull`，确认守卫通过、要发的改动都在。
2. `git switch release`（首次 `git switch -c release main`），`git merge --ff-only main`（有分叉用普通 merge）。
3. 做**发版提交**（`release` 上唯一允许的改动类型）：`VERSION` 升到新版本号（如 `0.2.6` → `0.2.7`）；`CHANGELOG.md` 把「未发布」小节改成正式小节 `## [0.2.7] - <日期>`；`python3 scripts/gen_manifest.py`；`bash scripts/guard.sh`。
4. 提交、打 tag、一起推：`git tag v0.2.7 && git push atlas release v0.2.7`（或 `origin`）。
5. `release.yml` 校验 tag 提交**必须位于 `release` 分支**、tag 与 `VERSION` 一致后，打包资产并建 Release。
6. 发版提交回灌 `main`：`git switch main && git merge --ff-only release && git push atlas main`。

### 硬性约束

- `main` 与 `release` **都不得 force-push**，历史只追加不重写。
- `release` 上**不得直接写业务代码**；代码只能从 `main` 合并进来，`release` 只允许「改 `VERSION` + 写 CHANGELOG + 重建 manifest」这类发版提交。
- tag 只能打在 `release` 分支的提交上，打在 `main` 上会被 `release.yml` 拒绝。
- 公开仓库（`atlas`）的本机历史与远端不同源：推送时以「远端当前 HEAD 为父、本机 HEAD 树为内容」生成一个追加提交（见文末说明），不使用 force-push。
- `VERSION` 里永远不写 `0.2.6.<提交码>`（开发版标识只出现在 `/health` 的 `build` 与 CHANGELOG 未发布小节）。

## 版本号与提交编号（强制规则）

这一节定义本项目「什么算版本号、什么算开发版标识、什么时候才能改版本号、怎么发布、怎么部署、怎么比对」，
全项目（含其它对话）统一按此执行，不得各自发挥。

### 1. 两个不同的标识，别混用

| 标识 | 形态 | 含义 | 存放位置 |
|---|---|---|---|
| **发布版本号** | `0.2.6` | 一次正式发布的版本 | 仓库根 `VERSION` 文件（**唯一来源**） |
| **开发版标识** | `0.2.6.5805fd5` | 某个具体内容快照 | `<发布版本号>.<提交码前 7 位>` |

- 提交码 = 该内容所在提交的短哈希（`git rev-parse --short=7 HEAD`）。
- 开发版标识**只在已发布版本号之后追加提交码**，不新起版本段、不升第三位：`0.2.6` → `0.2.6.5805fd5`，
  而不是 `0.2.7`，更不是 `0.3.0`。
- 提交码未知时（无 git、无 `COMMIT` 文件），开发版标识退化为纯发布版本号。

### 2. 什么时候可以改 `VERSION`

**只有发版时可以改。** 发版 = 打 `vX.Y.Z` tag 并推出对应 GitHub Release。

| 场景 | 改 `VERSION` 吗 | 打 tag / 建 Release 吗 | 怎么命名 |
|---|---|---|---|
| 修文案、补文档、改注释 | **不改** | 不打 | `0.2.6.<提交码>` |
| 改代码、加功能、修 bug | **不改** | 不打 | `0.2.6.<提交码>` |
| 只想让线上拿到最新改动 | **不改** | 不打 | `0.2.6.<提交码>` |
| 正式发布一个版本 | **改**（`0.2.6` → `0.2.7`） | 打 `v0.2.7` + 建 Release | `0.2.7` |

判定口诀：**没发版，就不动版本号。**

### 3. 开发版标识必须出现在哪里

1. **CHANGELOG**：`VERSION` 之后紧跟的「未发布」小节，标题用开发版标识：

   ```markdown
   ## [0.2.6.5805fd5] - 2026-12-30 · 未发布
   ```

   同一天多次改动可并列多个小节，各用自己的提交码。
2. **`/health`**：同时回报三个字段——`version`（发布版本号）、`build`（开发版标识）、`commit`（完整提交号）。
3. **部署目录 `COMMIT` 文件**：记录当前部署内容的提交号（`update.sh` 部署成功后写入；
   `release.yml` 打包时写入发布包）。`COMMIT` **不进源码指纹清单**（每次提交都变，会造成指纹抖动）。

### 4. 两条部署通道

```bash
# 发布通道：拉某个发布版（tag 对应的 Release 资产或源码包）
./scripts/update.sh --version 0.2.6

# 开发通道：部署 main 分支最新提交 —— 不必为每次改动发版
./scripts/update.sh --channel dev          # 等价 --ref main

# 发行通道：部署 release 分支最新提交
./scripts/update.sh --channel release      # 等价 --ref release
```

- `--channel dev|release` 是 `--ref main|release` 的别名，`--ref <分支>` 仍可指定任意分支。
- `--ref` 走 GitHub 分支 tarball，并用分支 HEAD 的提交号写入 `COMMIT`，输出统一形如
  `[update] 目标：0.2.6.5805fd5｜当前：0.2.6.33065f5`，结尾为
  `[update] 更新完成：0.2.6.33065f5 → 0.2.6.5805fd5 ✔`。
- `--check` 只读报告三条通道：最新 Release、`main`、`release`。
- 两条通道都不碰 `data/`、凭据、`.env`、MySQL 卷；失败自动回滚。

### 5. 更新时的比对规则

| 当前 | 目标 | 动作 |
|---|---|---|
| 版本号不同 | 更高版本 | 正常升级 |
| 版本号相同、提交号不同 | 同版本新提交 | **也要升级**（内容变了，只是没发版） |
| 版本号相同、提交号相同 | 完全一致 | 直接退出，不做无谓重建 |

`update.sh` 输出统一用开发版标识：

```
[update] 目标：0.2.6.5805fd5｜当前：0.2.6.33065f5
[update] 更新完成：0.2.6.33065f5 → 0.2.6.5805fd5 ✔
```

### 6. 硬性约束

- 任何对话在未发版时**不得**修改 `VERSION`、**不得**推 `v*` tag、**不得**触发 Release 工作流。
- 不得把 `VERSION` 与提交码混写（`0.2.6.5805fd5` 只能作为开发版标识出现，不能写进 `VERSION` 文件）。
- 改代码后仍要重建 `deploy/manifest.json`（指纹与版本号是两件事，指纹每次改动都要重建）。

## 部署方案（强制）

本项目的部署只有**两条通道**，都用 `scripts/update.sh`，其它方式（手工 scp、git 拉代码到部署目录、
直接改容器内文件）一律禁止。

### 通道一：发布通道（打 tag 的正式版）

```bash
cd /home/fireabyss/credit-mcp
bash scripts/update.sh --version 0.2.6        # 部署某个发布版
bash scripts/update.sh                        # 部署最新 Release
bash scripts/update.sh --check                # 只看有没有更新
```

- 取 Release 资产（`credit-atlas-<版本>.tar.gz` + `SHA256SUMS`）；无资产时回退 GitHub 源码包。
- 校验链：SHA256 → 包内源码指纹（`gen_manifest.py --verify`）→ 版本号一致。

### 通道二：分支通道（开发 `main` / 发行 `release`）

```bash
cd /home/fireabyss/credit-mcp
bash scripts/update.sh --channel dev          # 部署 main 分支最新提交（= --ref main）
bash scripts/update.sh --channel release      # 部署 release 分支最新提交（= --ref release）
```

- 走 GitHub 分支 tarball；**提交号**取自 tarball 顶层目录名（`yfireabyss-credit-atlas-<提交码>`），
  API `commits/<ref>` 作为兜底（匿名接口可能被限流）。
- **不改版本号**：版本号仍是被发布的那个（如 `0.2.6`），内容身份靠提交号区分，
  对外标识为 `0.2.6.<提交码>`（`/health` 的 `build` 字段）。
- 用途：改完代码当天就能上线，不必为每次改动发一个 Release。

### update.sh 内部流程（按需重建）

1. 解析目标（版本号或分支 → 提交号）。
2. 比对内容身份：版本号 + 提交号都相同 → 直接退出，不重建。
3. 取发布包/源码包，校验 SHA256 与源码指纹。
4. 备份当前代码到 `.update-backups/<时间戳>-<旧版本>/`（不含 data/）。
5. 替换源码（`replace_dir()` **保留挂载点目录 inode**，只替换内部内容——`plugins/`、`frontend/` 是 bind mount，删目录会让容器内目录变空、插件全灭）。
6. 写 `COMMIT`（部署目录 + `release-src/`），供容器回报提交号。
7. **按变更范围决定是否重建**：
   - 只有镜像内文件变化（`backend_py/app`、`backend_py/Dockerfile`、`backend_py/requirements.txt`、`VERSION`）→ `docker compose up -d --build` 重建并重启服务容器；
   - 只改 `plugins/`、`frontend/`、`deploy/`、`scripts/` → **不重建、不重启**，脚本自动登录后调 `POST /api/hot-reload/apply` 完成插件热加载（前端每次请求读盘，天然即时生效）。
8. 健康闸门：轮询 `/health`，版本号一致、提交号一致才算就绪；否则回滚。

> 插件代码本身还带自动热加载：后端每个 worker 每 2～10 秒检测插件目录指纹，变化即自动重载并重挂路由。

### 失败回滚

构建失败或健康闸门不通过 → 自动从 `.update-backups/` 恢复旧代码 → 重建旧版本 → 退出码非零。
**任何一步失败都不会留下半新半旧的部署。**

### 绝不触碰的数据

`data/`、`data/credentials/`、`.env`、MySQL 数据卷、`mysql-data/`。更新只改代码与 `VERSION` 等。

### 部署后验证（每次都要做）

```bash
curl -s http://192.168.188.11:3100/health | python3 -m json.tool | head -20
# 期望：version=发布版本号、build=0.2.6.<提交码>、commit=完整提交号、manifestFiles>0
curl -s -o /dev/null -w "%{http_code}\n" http://192.168.188.11:18080/   # 前端期望 200
docker top credit-pool-service-mcp | grep uvicorn                        # 期望 --workers 2
```

### 构建耗时

镜像里 `apt-get install` + `playwright install --with-deps chromium` 这层最慢（约 100MB）。
Docker 按层缓存：**该层指令不变时命中缓存，重建 1～2 秒**。改镜像源 / 改 `requirements.txt` /
清缓存都会让这层作废、又跑一遍几十分钟的下载。镜像源固定 `mirrors.aliyun.com`，不要随手改。
详见 `docs/UPDATE.md` 的「构建缓存」章节。
