// 独立前端容器：提供静态控制台页面，并把 /api、/v1、/mcp 等请求反向代理到后端容器。
// 容器间通过 Docker Compose 服务名/容器名 DNS（credit-mcp:3100）寻址，不写死任何 IP。
import http from 'node:http';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PAGE_FILE = fileURLToPath(new URL('../lib/console.js', import.meta.url));
let pageVersion = '';
let consoleHtml = null;
let pending = null;
// 页面经只读卷挂载，宿主替换文件后按 mtime+size 重新动态导入，绕开 ESM 模块缓存。
async function loadPage() {
  const st = statSync(PAGE_FILE);
  const version = `${st.mtimeMs}-${st.size}`;
  if (version === pageVersion && consoleHtml) return consoleHtml;
  if (pending && pending.version === version) return pending.promise;
  const task = import('../lib/console.js?v=' + encodeURIComponent(version)).then(m => {
    consoleHtml = m.consoleHtml;
    pageVersion = version;
    pending = null;
    return consoleHtml;
  }, err => {
    pending = null;
    throw err;
  });
  pending = { version, promise: task };
  return task;
}

const PORT = Number(process.env.PORT || 8080);
const API_TARGET = (process.env.API_TARGET || 'http://credit-mcp:3100').replace(/\/+$/, '');
const targetUrl = new URL(API_TARGET);

const PROXY_PREFIXES = ['/api', '/v1', '/mcp', '/models', '/chat/completions', '/responses', '/messages', '/search', '/web_search', '/audio/speech', '/audio/transcriptions'];

function shouldProxy(pathname) {
  return PROXY_PREFIXES.some(p => pathname === p || pathname.startsWith(p + '/'));
}

function proxy(req, res, url) {
  const headers = { ...req.headers };
  headers.host = targetUrl.host;
  headers['x-forwarded-host'] = req.headers.host || '';
  headers['x-forwarded-proto'] = 'http';
  headers['x-forwarded-for'] = req.socket.remoteAddress || '';
  const upstream = http.request({
    hostname: targetUrl.hostname,
    port: targetUrl.port || 80,
    method: req.method,
    path: url.pathname + url.search,
    headers,
  }, (up) => {
    res.writeHead(up.statusCode || 502, up.headers);
    up.pipe(res);
  });
  upstream.on('error', (e) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '后端 API 暂不可用', detail: String(e?.message || e).slice(0, 160) }));
  });
  req.pipe(upstream);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, role: 'frontend', apiTarget: API_TARGET }));
  }
  if (shouldProxy(url.pathname)) return proxy(req, res, url);
  try {
    const render = await loadPage();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    // 页面同源调用 /api、/v1，由本容器反代到后端容器
    res.end(render({ adminUser: '管理员', apiBase: '' }));
  } catch (e) {
    res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
    res.end('页面加载失败：' + String(e?.message || e).slice(0, 200));
  }
});
server.listen(PORT, '0.0.0.0', () => console.log(`credit-frontend listening on :${PORT}, proxy -> ${API_TARGET}`));
