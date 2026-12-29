# 容器网络与地址约定

项目：credit-pool-service。所有容器、镜像、Compose 项目名均以 `credit-pool-service` 为前缀。
Compose 项目名：`credit-pool-service`（默认网络 `credit-pool-service_default`）。

## 三容器拓扑
| Compose 服务名 | 容器名 / 镜像 | 内部访问地址 | 对外端口 |
|---|---|---|---|
| `credit-pool-service-mysql` | `credit-pool-service-mysql` / `mysql:8.4.4` | `credit-pool-service-mysql:3306`（Docker DNS） | 不对外 |
| `credit-pool-service-mcp` | `credit-pool-service-mcp` / `credit-pool-service-mcp:2.0-py` | `credit-pool-service-mcp:3100`（Docker DNS） | `192.168.188.11:3100`、`192.168.1.5:3100` |
| `credit-pool-service-frontend` | `credit-pool-service-frontend` / `credit-pool-service-frontend:2.0-py` | `credit-pool-service-frontend:8080` | `192.168.188.11:18080`、`192.168.1.5:18080` |

## 地址来源（禁止硬编码容器 IP）
- **后端 → MySQL**：`MYSQL_HOST=credit-pool-service-mysql`（Compose 服务名，Docker 内置 DNS 解析当前容器 IP）；**不要写 172.x 容器 IP**，重建容器 IP 会变。
- **前端 → 后端**：`API_TARGET=http://credit-pool-service-mcp:3100`（Compose 服务名）；前端容器（Python 标准库服务）把同源 `/api`、`/v1`、`/mcp`、`/models`、`/chat/completions`、`/responses`、`/messages`、`/search`、`/web_search`、`/audio/*` 代理到后端，浏览器页面通过同源相对路径调用，不依赖宿主 IP。
- **浏览器 → 服务**：访问 `http://<宿主IP>:18080`（前端容器），页面内 API 全部走同源 `/api`；换网段/换主机 IP 时只需改端口映射，不改前端代码。
- **平台授权回调**：`PUBLIC_BASE_URL=http://192.168.188.11:3100`，这是浏览器访问后端的公开地址，与容器间 DNS 地址分开配置。
- **凭据/数据**：全部在 MySQL 表与 `/app/data/*.json` 中，容器重建不丢；不要依赖容器 IP。

## 连通性自检
```bash
# 后端 → MySQL（容器 DNS）
docker exec credit-pool-service-mcp python3 -c "import socket;s=socket.create_connection(('credit-pool-service-mysql',3306),5);print('mcp->mysql OK');s.close()"
# 前端容器 → 后端（容器 DNS）
docker exec credit-pool-service-frontend python3 -c "import urllib.request;print('frontend->mcp',urllib.request.urlopen('http://credit-pool-service-mcp:3100/health',timeout=5).status)"
# 宿主机 → 前端 → 后端（同源代理）
curl -s -o /dev/null -w "%{http_code}\n" http://192.168.188.11:18080/health
curl -s http://192.168.188.11:18080/api/auth/settings
```

## 新部署防踩坑
- `docker compose up -d --build` 后：Compose 会按服务名重新注册 DNS，代码内只用 `credit-pool-service-mysql` / `credit-pool-service-mcp`，不需要改任何 IP。
- 前端依赖 `credit-pool-service-mcp`，后端依赖 `credit-pool-service-mysql`，均在 `depends_on` 声明；`restart: unless-stopped` 会在依赖恢复后自动重连。
- 若修改端口，改 `docker-compose.yml` 的 `ports` 与对应 `MYSQL_PORT`/`API_TARGET` 即可，无需改源代码。
