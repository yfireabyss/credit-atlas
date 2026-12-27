# 部署到 T430

## 前提

- T430 是 Debian，已装 Docker + docker compose
- 能从本机访问 T430（当前本机 SSH 配置里**没有 t430 条目**，需要你确认 IP / 登录方式）
- T430 上要有对应凭据文件（Trae / WorkBuddy / MiniMax）

## 1. 传源码到 T430

```bash
# 把 credit-mcp 目录打包传过去（在 kylin-pc 上执行）
cd /home/fireabyss/DSH
tar czf credit-mcp.tar.gz credit-mcp/
scp credit-mcp.tar.gz user@<T430-IP>:~/
ssh user@<T430-IP> 'tar xzf ~/credit-mcp.tar.gz'
```

## 2. 在 T430 上准备凭据

```bash
mkdir -p ~/.dsh/workbuddy-vault/cn
# 把三份凭据从本机拷到 T430（按实际路径）
scp ~/.dsh/.trae-auth.cn.json user@<T430-IP>:~/.dsh/
scp ~/.dsh/.minimax-code-pool.json user@<T430-IP>:~/.dsh/
scp -r ~/.dsh/workbuddy-vault/cn user@<T430-IP>:~/.dsh/workbuddy-vault/
```

## 3. 配置并启动

```bash
cd ~/credit-mcp
cat > .env <<'EOF'
ADMIN_USER=admin
ADMIN_PASS=请改成强密码
JWT_SECRET=请改成随机长字符串
EOF
docker compose up -d --build
docker compose logs -f
```

## 4. 验证

```bash
curl http://<T430-IP>:3100/health
# 浏览器打开 http://<T430-IP>:3100/ 登录
```

## 5. DSH 里配置 MCP（可选）

在 DSH 的 MCP 配置里加：
```json
{
  "mcpServers": {
    "credit": {
      "url": "http://<T430-IP>:3100/mcp/sse"
    }
  }
}
```

## 待确认

- T430 的 IP 与 SSH 登录方式（本机 `~/.ssh/config` 只有 `7840hs=192.168.188.108`、`ubun-*`，无 `t430`）
- T430 上是否已有 Docker（若无：`curl -fsSL https://get.docker.com | sh`）
- 凭据是否允许从本机复制到 T430（涉及 token，注意保管）
