# 测试说明（最新架构）

## 运行方式

```bash
python3 -m pytest -q backend_py/tests    # Python 后端单元测试（当前 54 个测试文件）
bash scripts/guard.sh                    # 部署守卫（7 步）
python3 scripts/gen_manifest.py --verify # 源码指纹校验
```

`bash scripts/guard.sh` 的 7 步：
1. 空 Python 文件检查（`backend_py`、`frontend`、`plugins/py`、`scripts`）；
2. `python3 -m py_compile` 语法检查 + 入口一致性（Dockerfile 为 `python:3.12-slim`、前端 `CMD ["python", "server.py"]`、`API_TARGET=http://credit-atlas-mcp:3100`）；
2b. 入口文件非空检查；
3. `scripts/check_imports.py` 本地 import 完整性；
4. `scripts/check_openapi.py` 校验 `docs/openapi.yaml` 结构（`openapi: 3.0.3` + 关键路径）；
5. 硬编码容器/宿主 IP 检查（`172.19.`、`192.168.188.11`、`192.168.1.5`）；
6. `pytest -q backend_py/tests`；
7. `scripts/check_console_api.py` 前端控制台调用覆盖（扫描 `frontend/index.html（拆分为 css/app.css、css/bt-layout.css、js/app.js、js/nav.js）` 的 `/api/*`，与 `api.py`、`routers/*.py`、`plugins/<插件id>/backend/plugin.py` 的路由比对）。

当前基线：**396 passed / 2 skipped**。

## 测试目录与重点覆盖

`backend_py/tests/test_*.py` 共 54 个文件（全部使用临时目录或本地 mock，不访问外网、不读写生产数据）。与核心/插件边界和出站身份相关的测试：

| 文件 | 覆盖内容 |
|---|---|
| `test_core.py` | 配置默认值、虚拟 Key 拒绝、监控快照 |
| `test_security_plugins.py` | PBKDF2、JWT/Refresh 轮换、TOTP、RBAC、`users.json` 兼容、`PluginConfigStore` Schema 校验、插件安装/启停/卸载/持久化/错误隔离 |
| `test_plugin_conformance.py`、`test_plugin_validation.py` | 插件清单与契约校验、失败隔离、**`core("...")` 白名单**（插件只能访问白名单内的核心模块） |
| `test_device_identity.py`、`test_device_salt_stable.py`、`test_protocols_and_device.py` | 平台插件侧设备身份派生稳定性与协议头校验 |
| `test_wb_auth_user_agent.py`、`test_workbuddy_official_headers.py`、`test_workbuddy_plugin.py` | WorkBuddy 官方客户端对齐头与插件钩子 |
| `test_trae_checkin.py`、`test_trae_tool_calls.py`、`test_trae_context_window.py`、`test_trae_rate_limit_4011.py` | Trae 统一身份链、签到设备号、工具调用与限流 |
| `test_minimax_plugin.py`、`test_minimax_checkin.py`、`test_minimax_media.py`、`test_minimax_labels.py` | MiniMax 插件与签名/签到/媒体 |
| `test_deepseek_web.py` | DeepSeek web 登录与 `x-device-id` 身份校验 |
| `test_account_availability.py` | **失败粒度**：免费模型额度用尽只封该账号该模型、收费模型余额不足才封账号、模型级 auth 到期放行、免费模型冻结时长 24h |
| `test_checkins.py`、`test_account_availability.py`、`test_account_probe_concurrent.py` | 核心调度、探测写回与可用性 |
| `test_chat_auth_not_cleared_by_billing_probe.py`、`test_probe_clears_auth_record.py` | 对话通道鉴权失败不被计费探活清除；探测通过后恢复 |
| `test_frontend_plugins.py`、`test_model_catalog_contract.py`、`test_version_identity.py` | 前端插件清单、模型目录契约、版本标识 |

## 约定

- 核心测试只验核心决策/调度/存储，不引入平台协议细节；平台身份头与设备派生由各平台插件测试覆盖。
- 任何新增身份派生逻辑必须写在对应插件唯一身份服务（`*_impl/identity.py` 或 `headers.py` / `direct.py`），并在对应插件测试中断言稳定性与缺失报错分支。
- 失败粒度（账号级 vs 账号+模型级）属于核心行为，必须有回归测试：`backend_py/tests/test_account_availability.py` 是这类测试的落点。
- 前端内联脚本语法不纳入服务器端测试（浏览器端由部署后冒烟验证）。
- 改代码后必须 `python3 scripts/gen_manifest.py` 重建 `deploy/manifest.json`，否则指纹校验与部署闸门会拒绝；`main` 分支不改 `VERSION`。

## 生产验证纪律

自检与验证**一律走平台自己的 API**，不写脚本直打上游：

- 账号探测：`POST /api/platform/accounts/probe`
- 签到：`POST /api/platform/checkins/run`
- 真实对话：`POST /v1/chat/completions`（虚拟 Key）
- 插件状态：`GET /api/plugins`

这样保证所有出站请求都经过插件的统一身份服务，与线上行为一致。
