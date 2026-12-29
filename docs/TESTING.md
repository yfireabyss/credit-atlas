# 测试说明

## 运行方式

```bash
python3 -m pytest -q backend_py/tests   # Python 后端单元测试
bash scripts/guard.sh                   # 部署守卫（空文件/语法/入口一致性/import/OpenAPI/硬编码 IP/单测/前端接口覆盖）
```

## 目录与覆盖

| 文件 | 覆盖内容 |
|---|---|
| `backend_py/tests/test_core.py` | 配置默认值、虚拟 Key 拒绝、监控快照 |
| `backend_py/tests/test_security_plugins.py` | PBKDF2 密码、JWT/Refresh 轮换、RFC6238 TOTP、RBAC、Node `users.json` 兼容、PluginConfigStore Schema 校验、插件安装/启停/卸载/持久化/错误隔离 |
| `backend_py/tests/test_checkins.py` | 自动签到错峰调度（已领取跳过、间隔内跳过、每轮只签一个账号） |
| `backend_py/tests/test_frontend_plugins.py` | 前端静态页无硬编码 IP、Python 插件清单/路由注册 |

## 约定

- 所有测试使用临时目录或本地 mock，不访问外网，不读写生产数据。
- 守卫脚本 `scripts/guard.sh` 为纯 Python 实现，不依赖 Node.js；前端内联脚本语法不纳入服务器端测试（浏览器端行为由部署后冒烟验证）。

## 新增测试

在 `backend_py/tests/` 下新增 `test_*.py`，使用 `pytest` 运行；随守卫一起执行。
