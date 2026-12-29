# 容器网络与地址约定

## 三容器拓扑（Docker Compose 默认网络 `credit-mcp_default`）
| Compose 服务名 | 容器名 | 内部访问地址 | 对外端口 |
|---|---|---|---|
| `mysql` | `credit-mysql` | `mysql:3306` / `credit-mysql:3306`（Docker DNS） | 不对外 |
| `credit-mcp` | `credit-mcp` | `credit-mcp:3100`（Docker DNS） | `192.168.188.11:3100`、`192.168.1.5:3100` |
| `credit-frontend` | `credit-frontend` | `credit-frontend:8080` | `192.168.188.11:18080`、`192.168.1.5:18080` |

## 地址来源（禁止硬编码容器 IP）
- **后端 → MySQL**：`MYSQL_HOST=mysql`（Compose 服务名，Docker 内置 DNS 解析当前容器 IP）；**不要写 172.x 容器 IP**，重建容器 IP 会变。
- **前端 → 后端**：`API_TARGET=http://credit-mcp:3100`（Compose 服务名）；前端容器的 Node 反代把同源 `/api`、`/v1`、`/mcp`、`/models`、`/chat/completions`、`/search` 代理到后端，浏览器页面通过同源相对路径调用，不依赖 `192.168.188.11` 这类宿主 IP。
- **浏览器 → 服务**：访问 `http://<宿主IP>:18080`（前端容器），页面内 API 全部走同源 `/api`；因此换网段/换主机 IP 时只需改端口映射，不改前端代码。
- **平台授权回调**：`PUBLIC_BASE_URL=http://192.168.188.11:3100`，这是浏览器访问后端的公开地址（如 Trae 回调 `/api/platform/trae/callback`），与容器间 DNS 地址分开配置。
- **凭据/数据**：全部在 MySQL 表与 `platform_files`（凭据 JSON）中，容器重建不丢；不要依赖容器本地文件或容器 IP。

## 连通性自检
```bash
# 后端 → MySQL（容器 DNS）
docker exec credit-mcp node -e "import('node:net').then(m=>{const s=m.connect(3306,'mysql',()=>{console.log('mcp->mysql OK');s.end()});s.on('error',e=>console.log('FAIL',e.message))})"
# 前端容器 → 后端（容器 DNS）
docker exec credit-frontend node -e "import('node:http').then(h=>h.get('http://credit-mcp:3100/health',r=>{console.log('frontend->mcp',r.statusCode);r.resume()}).on('error',e=>console.log('FAIL',e.message)))"
# 宿主机 → 前端 → 后端（同源代理）
curl -s -o /dev/null -w "%{http_code}\n" http://192.168.188.11:18080/health
curl -s http://192.168.188.11:18080/api/auth/settings
```

## 新部署防踩坑
- `docker compose up -d --build` 后：Compose 会为三个服务重新注册 DNS，代码内只用 `mysql` / `credit-mcp` 名字，不需要改任何 IP。
- 前端容器依赖后端容器名 `credit-mcp`，后端依赖 `mysql`，均在 `depends_on` 声明；`restart: unless-stopped` 会在依赖恢复后自动重连。
- 若修改端口，改 `docker-compose.yml` 的 `ports` 与对应 `MYSQL_PORT`/`API_TARGET` 即可，无需改源代码硬编码 IP。
