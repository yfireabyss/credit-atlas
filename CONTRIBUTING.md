# 参与贡献

代码注释、提交信息、文档与界面文案统一使用**简体中文**（代码标识符、命令、环境变量、路径、URL、协议名除外）。

## 开发环境

- Node.js 24+（使用内置 `node:sqlite`）。
- `git clone` 后：`cp .env.example .env`（如存在）→ `npm install` → `npm run build` → `node dist/cli.js start`。

## 修改代码

```bash
npm run build
node dist/cli.js guard                # 编译 + 路由面检查 + 全部测试
node --test dist/tests/*.test.js      # 仅跑测试
```

- 提交前 `git pull`，提交信息用简体中文，有远程则 push。
- 不要提交 `data/`、凭据、`.env`、`dist/`、`node_modules/`。
