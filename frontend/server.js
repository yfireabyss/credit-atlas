// 独立前端容器：纯静态控制台页面，全部数据经 API 与后端容器交换。
import http from 'node:http';
import { consoleHtml } from './lib/console.js';
const PORT = Number(process.env.PORT || 8080);
const API_BASE = process.env.API_BASE || '';
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, apiBase: API_BASE })); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(consoleHtml({ adminUser: '管理员', apiBase: API_BASE }));
});
server.listen(PORT, '0.0.0.0', () => console.log(`credit-frontend listening on :${PORT} -> ${API_BASE}`));
