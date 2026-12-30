# 参与贡献

欢迎为本项目提交问题与改进。所有代码注释、提交信息、文档与界面文案统一使用**简体中文**（代码标识符、命令、环境变量、路径、URL、协议名与必须逐字匹配的字符串常量除外）。

## 开发环境

- Python 3.12 + FastAPI + PyMySQL；入口 `backend_py/app/main.py`，默认端口 3100。
- 运行测试不访问外网；网关相关测试使用本地桩或回环测试服务器。
- 插件为 Python 源码 `plugins/py/<id>.py`（清单含 `plugin` 字典与 `on_load`），由「插件管理」页安装、启停、卸载与热重载。

```bash
python3 -m pytest -q backend_py/tests   # 运行全部单元与集成测试
bash scripts/guard.sh                   # 语法 / 接口 / 硬编码 IP / 单测 / 前端接口覆盖
```

## 提交前检查

1. `bash scripts/guard.sh` 必须全部通过。
2. 改动接口时同步更新 [README.md](README.md) 与 [docs/API.md](docs/API.md) 的契约说明。
3. 改动页面时同步更新 [docs/ADMIN.md](docs/ADMIN.md) 或控制台内「使用手册」文案。
4. 新增/修改功能请补充对应测试（`backend_py/tests/test_*.py`）。
5. 不提交任何真实凭据、密钥、手机号明文或生产数据（`.gitignore` 已覆盖 `.env`、`data/`、`credentials/` 等）。

## 提交信息规范

使用简体中文描述「做了什么 + 为什么」，例如：

```text
修复即将到期口径：只统计仍有剩余额度的到期积分包
控制台栏目按职责拆分：账号管理 / 签到与轮换 / 凭证与设备
```

## 代码风格

- Python 遵循 PEP 8，4 空格缩进；前端 `frontend/console.html` 内嵌 JavaScript 可沿用原有风格。
- 函数与关键分支写简体中文注释，说明「为什么这样做」而不是复述代码。
- 不引入前端构建链：`frontend/console.html` 为单文件 HTML/CSS/JS；插件 UI 位于 `plugins/ui/*.js`，仅在浏览器运行。
- 涉及外部网络调用必须设置超时，失败不得静默吞错。

## 安全与隐私

- 凭据明文只保存在服务端凭据目录，接口只返回脱敏信息（`mask()`）。
- 虚拟 Key 明文只在创建时返回一次，服务端只保存 SHA-256 哈希。
- 审计日志不记录 prompt 正文与访问令牌。
- 发现安全问题请勿在公开 Issue 中粘贴凭据，请私下联系维护者。
