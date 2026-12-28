# 部署到 T430（宝塔 Docker API）

## 前提

- T430 已装 Docker + docker compose，本机 SSH 别名为 `t430`
- 宝塔 API：`https://192.168.188.11:65534`，使用签名 API，不把密码或 token 写入仓库
- T430 上要有对应凭据文件（Trae / WorkBuddy / MiniMax）

## 当前生产路径

项目与数据保留在 `~/credit-mcp`，凭据保留在 `~/.dsh/credentials`。
宝塔文件 API 负责发布源码与触发构建，Docker 数据卷继续指向上述目录。

发布前 `npm test && npm run check && docker build -t credit-atlas:test .`。
发布后用 `/health`、容器健康状态和真实登录回归验收，不以面板“任务完成”替代验收。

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

## 访问边界

仅 `192.168.188.11:3100` 与 `192.168.1.5:3100`，无公网端口、无公网反向代理。
如未来开放公网，需另行配置 TLS、独立虚拟 Key、限流和管理面网段限制。
