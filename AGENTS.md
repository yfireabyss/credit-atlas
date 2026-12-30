# Credit Atlas 项目规约

## 技术栈

- 后端：Python 3.12 + FastAPI + PyMySQL，入口 `backend_py/app/main.py`。
- 容器：`backend_py/Dockerfile`（`python:3.12-slim`），镜像 `credit-atlas-mcp:0.2.1`。
- 前端静态容器 `credit-atlas-frontend`（Python 标准库静态服务 + 反向代理，`API_TARGET=http://credit-atlas-mcp:3100`）。
- 数据库容器 `credit-atlas-mysql`（MySQL，`credit_mcp` 库）。
- 容器间一律按 Compose 服务名 DNS 寻址：`credit-atlas-mysql:3306`、`http://credit-atlas-mcp:3100`，禁止在源码中硬编码容器 IP。
- 项目名统一以 `credit-atlas` 为前缀。

## 数据

- 运行时数据位于 `DATA_DIR`（容器内 `/app/data`）：`platform.json`、`users.json`、`apikeys.json`、`plugin-manager.json` 等 JSON 文件与 MySQL 表，更新时不得重建或覆盖。
- `CRED_DIR`（默认 `/app/data/credentials`）存放平台凭据；`.env` 存放部署密钥，均不进入版本库。

## 守卫与提交

- 提交前必须运行 `bash scripts/guard.sh`：Python 语法、入口一致性、相对 import、OpenAPI、硬编码 IP、pytest 单测、前端接口覆盖；不通过不提交。
- 前端为 `frontend/console.html`（浏览器原生 JS）与 `frontend/server.py`（Python 标准库静态服务 + 反向代理）；插件 UI 模块 `plugins/ui/*.js` 仅在浏览器运行。
- 有远程仓库时先 `git pull` 后提交；提交信息用简体中文。
- 改代码后需运行 `python3 scripts/gen_manifest.py` 重新生成 `deploy/manifest.json`，否则指纹校验会失败。
- **版本号只在发版时更新（强制）**：完整规则见下一节「版本号与提交编号」，不得自行发挥。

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

# 开发通道：部署分支最新提交 —— 不必为每次改动发版
./scripts/update.sh --ref main
```

- `--ref` 走 GitHub 分支 tarball，并用分支 HEAD 的提交号写入 `COMMIT`。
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
