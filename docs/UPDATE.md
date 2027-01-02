# 更新机制：不可变 GitHub Release + 运行时镜像分离

Credit Atlas 的「发布」和「部署」是两个独立动作：

- **发布（GitHub，CI 完成）**：打 tag `vX.Y.Z` → Actions 在干净环境 `npm ci && npm run build && guard` → 产出**不可变**的 Release 资产（代码 tarball、`SHA256SUMS`、`release.json`）并附 **Sigstore 构建来源证明**。
- **部署（目标主机）**：`deploy.sh --update` 从 GitHub 下载 Release 资产 → 校验 SHA256 与 `release.json` → 解压成只读的 `releases/<ver>-<sha12>/` → 用已成型的运行时镜像启动容器（只读挂载代码 + 独立可写 `data/`）→ 健康门禁；失败自动回滚到上一版本。

参考：[GitHub Immutable releases](https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/immutable-releases)、[actions/attest-build-provenance](https://github.com/actions/attest-build-provenance)、[Verifying release integrity](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)。

## 1. 发布：从开发提交到 GitHub Release

1. 在 `CHANGELOG.md` 顶部写 `## [X.Y.Z] - 日期` 段落；把 `VERSION` 改成 `X.Y.Z`；`package.json` / `package-lock.json` 版本同步（`scripts/release.sh` 会检查）。
2. 提交到 `main`，并让 `release` 指向同一提交：
   ```bash
   git push atlas main
   git branch -f release main && git push atlas release
   ```
3. 打 tag 并推送（tag 只能在 `release` 的提交上）：
   ```bash
   git tag vX.Y.Z && git push atlas vX.Y.Z
   ```
   `scripts/release.sh X.Y.Z` 把上面几步合成一条命令（含本地 build+guard 校验、版本文件写入、提交与推送、打 tag）。
4. Actions `release` 工作流：
   - 校验 tag 是 `release` 分支祖先、`VERSION` 与 tag 一致、`CHANGELOG` 有对应段落；
   - `npm ci --include=dev`、`npm run build`、`node dist/cli.js guard`；
   - 生成 `release-stage/credit-atlas-X.Y.Z/`（dist、frontend、wiki、plugins、docs、deploy、package*.json、docker-entrypoint.sh、deploy.sh，以及 `.atlas-build.json`，内含 version/tag/commit/builtAt/runtimeKey）；
   - 确定性打包（`tar --sort=name --mtime=@commit时间 --owner=0 --group=0`）得到 `credit-atlas-X.Y.Z-code.tar.gz`，生成 `SHA256SUMS` 与 `release.json`；
   - `actions/attest-build-provenance@v4` 为三个资产生成 SLSA 构建来源证明；
   - 先创建 draft Release 并上传全部资产，再把 draft 发布为**不可变 Release**（开启仓库 Immutable releases 后，发布后资产与 tag 均不可再改）。

Release 资产（匿名可下，无需登录）：

| 资产 | 说明 |
|---|---|
| `credit-atlas-X.Y.Z-code.tar.gz` | 编译好的运行代码（约 250KB），顶层目录 `credit-atlas-X.Y.Z/` |
| `SHA256SUMS` | 代码 tarball 的 SHA256 |
| `release.json` | `{schema, version, tag, commit, builtAt, runtimeKey, asset, sha256}` |

## 2. GitHub 仓库一次性设置

- 打开 **Immutable releases**（仓库 Settings → Releases / 或组织级），之后每个新 Release 发布即锁定 tag 与资产。
- 添加 tag 规则集（Settings → Rules → New tag ruleset）：模式 `v*`，禁止更新与删除 tag。
- 可选：依赖锁定（Dependabot / `npm ci` 已固定 `package-lock.json`）。

## 3. 部署机：目录结构与状态

```
/home/fireabyss/31-Projects/credit-atlas/
  deploy.sh                       # 最新版部署脚本（来自仓库）
  deploy/compose.template.yml    # 参考模板
  deploys/main/
    .env                          # ADMIN_PASS/JWT_SECRET 等（600，不进发布物）
    state.json                    # current / previous / history
    releases/<ver>-<sha12>/       # 只读发布代码（dist/frontend/…），容器挂到 /opt/credit-atlas/releases/<id>:ro
    data/                         # 唯一可写运行数据（容器内 /workspace/data）
    compose.yml                   # 由 deploy.sh 按当前版本渲染
    backups/                      # 数据预升级快照（只保留最近 3 份）
    logs/                         # 运行时镜像构建日志、失败容器日志
```

容器 `credit-atlas-main`：
- 镜像 `credit-atlas-runtime:<runtimeKey>`：Node 24 + 生产依赖 + `@deepseek-ai/dsh`，**不含业务代码**；
- 环境 `ATLAS_RELEASE_DIR=/opt/credit-atlas/releases/<id>` → 入口脚本直接 `cd` 上去并启动，不再 `npm install` / `npm run build`；
- 代码目录只读挂载，数据目录是唯一可写卷；`DSH_MODEL_NO_AUTO_SETUP=1`、健康检查 `timeout: 20s`、`user: 1000:1000`、`restart: unless-stopped`。

`runtimeKey = sha256(package-lock.json + deploy/runtime.Dockerfile + DSH_VERSION)[0:12]`。依赖、DSH 版本或运行时 Dockerfile 变化才会触发一次运行时镜像构建（几分钟），平时每次更新只下载几百 KB 代码。

## 4. 日常操作

```bash
cd /home/fireabyss/31-Projects/credit-atlas

bash deploy.sh --update             # 更新到最新 Release（自动下载/校验/切换/健康门禁/失败回滚）
bash deploy.sh --update --to v0.4.2 # 指定版本或回切到某 Release
bash deploy.sh --check-update       # 只检查：退出码 0=有新版本，2=已最新
bash deploy.sh --rollback           # 回滚到 previous
bash deploy.sh --rebuild-runtime    # 用当前版本依赖重建运行时镜像并重启
bash deploy.sh --status             # 容器状态 + state.json 摘要 + /health 摘要
bash deploy.sh --backup             # 手动数据快照
bash deploy.sh --restore <快照名>   # 停容器 → 恢复 data/ 与 .env → 启动
bash deploy.sh --logs               # 跟踪容器日志
```

首次部署/迁移（旧版 `deploys/main/workspace/` 过渡到 `data/`）：把最新 `deploy.sh` 与 `deploy/` 目录放到 `deploys/main/` 外层，执行一次 `bash deploy.sh --update --to <当前最新 tag>`；脚本会检测旧 `workspace/data`，停容器后把它迁到 `deploys/main/data`（旧目录保留作备份），再用 Release 代码启动。数据全程不删除。

更新流程的每一步失败都不会影响线上：

| 阶段 | 失败处理 |
|---|---|
| 拉取 Release 列表/资产 | 直接退出，线上容器不动 |
| SHA256 / release.json 校验 | 删除临时目录并退出，线上不动 |
| 运行时镜像构建（仅依赖变化时） | 退出并提示日志路径，线上不动 |
| `compose up` 或健康门禁不通过 | 记录失败日志，切回 `state.json.previous` 并验证其健康；退出码 1 |
| 手动回滚 | `--rollback`，同样过健康门禁 |

健康门禁判定：容器 `healthy` + `/health` 返回 `ok:true`、`version == 目标版本`、`git.commit == 目标提交` + 首页 `/` 可访问。

## 5. 校验与供应链证明

- `deploy.sh --update` 每次强制：`sha256sum -c SHA256SUMS`，并核对 `release.json` 的 `version/tag/commit/runtimeKey/sha256`。
- 若机器上装有 GitHub CLI 2.x（`gh`），脚本还会执行 `gh attestation verify <tarball> --repo yfireabyss/credit-atlas` 核对 Sigstore 构建来源证明并记录结果；设置 `ATLAS_REQUIRE_ATTESTATION=1` 时证明校验是硬性失败条件（未装 gh 或验证失败即中止）。
- 手工核验：
  ```bash
  gh release verify vX.Y.Z --repo yfireabyss/credit-atlas
  gh attestation verify credit-atlas-X.Y.Z-code.tar.gz --repo yfireabyss/credit-atlas
  curl -fsSL https://github.com/yfireabyss/credit-atlas/releases/download/vX.Y.Z/SHA256SUMS | sha256sum -c -
  ```

## 6. 运行状况核对

```bash
curl -s http://127.0.0.1:3100/health | jq
# {"ok":true,"version":"0.4.1","build":"0.4.1",
#  "git":{"commit":"<40位>","branch":"main","deployedAt":"…","tag":"v0.4.1","version":"0.4.1","builtAt":"…","runtimeKey":"…"},
#  "pid":1,"startedAt":"…","db":"sqlite","users":1,"bootstrapDone":true}
cat deploys/main/state.json | jq '{current,previous}'
docker inspect --format '{{.Image}} {{.State.Status}} {{.State.Health.Status}}' credit-atlas-main
```

`/api/system/info` 同样包含 `git` 字段。前端首页 `/` 的 `?v=` 版本号在响应时按 release 内 `app.js` 修改时间注入（不写盘）。

## 7. 旧机制差异（为什么不用 git pull）

旧 `deploy.sh --update` 直接在 `workspace` git 工作区 `git pull`，再在宿主机手动 `npm run build` 并 `compose up -d`：工作区脏/浅克隆/Node 版本不同/compose 未变不重启/失败被管道吞掉都会导致「脚本说成功、线上还是旧代码」。新机制里**线上版本 = GitHub 不可变 Release 的一个 tag**，每个版本独立只读目录，按 SHA256 与提交号双重校验，健康失败自动回滚；`git` 只用于开发与 CI，不再参与部署主链路。

## 8. 可选：自动检查更新

`deploy/atlas-update-check.service` + `deploy/atlas-update-check.timer`（每日一次）：

```bash
sudo cp deploy/atlas-update-check.service deploy/atlas-update-check.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now atlas-update-check.timer
journalctl -u atlas-update-check.service -n 20
```

定时器只做只读检查并写日志；如需自动更新，把 service 的 `ExecStart` 改为 `/home/fireabyss/31-Projects/credit-atlas/deploy.sh --update`（会自动过健康门禁并失败回滚）。

## 9. 网络与代理（部署机侧）

- `deploy.sh` 下载 Release 资产时：优先 `ATLAS_PROXY`，其次环境变量 `HTTPS_PROXY` / `https_proxy`；两者都没设时先直连探测 `https://github.com`，不可达且本机 `127.0.0.1:7897`（Clash Verge mixed-port）可连则自动启用该代理。
- 直连 GitHub 失败时自动回退到 `GITHUB_MIRROR`（默认空；可在 `.env` 里设置 `GITHUB_MIRROR=https://gh-proxy.com/https://github.com/`）。
- `resolve_latest_tag()` 用 `https://github.com/<repo>/releases/latest` 的 302 `Location` 解析最新 tag，不消耗 GitHub API 配额。
- 运行时镜像构建参数 `APT_MIRROR` / `APT_SECURITY_MIRROR` 默认阿里云、apt 强制 IPv4；`NPM_REGISTRY` 默认 npmmirror。
- 注意：`runtimeKey` 由 `package-lock.json + deploy/runtime.Dockerfile + DSH_VERSION` 决定；只改业务代码/文档不改变 `runtimeKey`，此时更新不重建镜像（切换在 ~20 秒内完成）；改动依赖或 `runtime.Dockerfile` 才需要构建一次运行时镜像（t430 实测 4–5 分钟）。
