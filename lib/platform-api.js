// 平台控制面 REST 路由。所有变更操作都要求管理会话或 write scope。
import { adapterCatalog } from './adapters.js';

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

export async function handlePlatformApi({ req, res, url, body, platform, canWrite, actor, audit }) {
  const p = url.pathname;
  if (!p.startsWith('/api/platform/')) return false;
  const mutate = !['GET', 'HEAD'].includes(req.method);
  if (mutate && !canWrite()) return json(res, 403, { error: '需要 write 权限' }), true;
  try {
    if (p === '/api/platform/overview' && req.method === 'GET') return json(res, 200, platform.getOverview()), true;
    if (p === '/api/platform/accounts' && req.method === 'GET') {
      platform.syncAccounts();
      return json(res, 200, { data: platform.listAccounts() }), true;
    }
    let match = p.match(/^\/api\/platform\/accounts\/([^/]+)$/);
    if (match && req.method === 'PATCH') {
      const value = platform.updateAccount(decodeURIComponent(match[1]), await body());
      return value ? json(res, 200, value) : json(res, 404, { error: '账号不存在' }), true;
    }
    match = p.match(/^\/api\/platform\/accounts\/([^/]+)\/(checkin|refresh)$/);
    if (match && req.method === 'POST') {
      const id = decodeURIComponent(match[1]);
      const result = match[2] === 'checkin' ? await platform.runCheckins(id) : await platform.refreshAccount(id);
      audit(`account.${match[2]}`, id, result.ok !== false);
      return json(res, result.ok === false ? 409 : 200, result), true;
    }
    match = p.match(/^\/api\/platform\/accounts\/([^/]+)\/device$/);
    if (match && req.method === 'POST') {
      const value = platform.updateAccount(decodeURIComponent(match[1]), { device: await body() });
      return value ? json(res, 200, value) : json(res, 404, { error: '账号不存在' }), true;
    }
    match = p.match(/^\/api\/platform\/accounts\/([^/]+)\/device\/rotate$/);
    if (match && req.method === 'POST') {
      const value = platform.rotateAccountSession(decodeURIComponent(match[1]));
      return value ? json(res, 200, value) : json(res, 404, { error: '账号不存在' }), true;
    }
    if (p === '/api/platform/checkins' && req.method === 'GET') {
      return json(res, 200, { data: platform.getCheckinHistory({ limit: Number(url.searchParams.get('limit') || 100) }) }), true;
    }
    if (p === '/api/platform/checkins/run' && req.method === 'POST') {
      const result = await platform.runCheckins();
      audit('checkins.run', `${result.results.length} accounts`, result.ok);
      return json(res, 200, result), true;
    }
    if (p === '/api/platform/upstreams' && req.method === 'GET') return json(res, 200, { data: platform.listUpstreams() }), true;
    if (p === '/api/platform/upstreams' && req.method === 'POST') return json(res, 201, platform.createUpstream(await body())), true;
    match = p.match(/^\/api\/platform\/upstreams\/([^/]+)$/);
    if (match && req.method === 'PATCH') {
      const value = platform.updateUpstream(decodeURIComponent(match[1]), await body());
      return value ? json(res, 200, value) : json(res, 404, { error: '上游不存在' }), true;
    }
    if (match && req.method === 'DELETE') return json(res, platform.deleteUpstream(decodeURIComponent(match[1])) ? 200 : 404, { ok: true }), true;
    match = p.match(/^\/api\/platform\/upstreams\/([^/]+)\/test$/);
    if (match && req.method === 'POST') return json(res, 200, await platform.testUpstream(decodeURIComponent(match[1]))), true;
    if (p === '/api/platform/virtual-keys' && req.method === 'GET') return json(res, 200, { data: platform.listVirtualKeys() }), true;
    if (p === '/api/platform/virtual-keys' && req.method === 'POST') {
      const created = platform.createVirtualKey(await body());
      audit('relay-key.create', created.id);
      return json(res, 201, created), true;
    }
    match = p.match(/^\/api\/platform\/virtual-keys\/([^/]+)$/);
    if (match && req.method === 'DELETE') return json(res, platform.revokeVirtualKey(decodeURIComponent(match[1])) ? 200 : 404, { ok: true }), true;
    if (p === '/api/platform/gateway/requests' && req.method === 'GET') return json(res, 200, { data: platform.getGatewayLogs({ limit: Number(url.searchParams.get('limit') || 100) }) }), true;
    if (p === '/api/platform/settings' && req.method === 'GET') {
      return json(res, 200, { ...platform.getSettings(), adapters: platform.getAdapters(), integrations: adapterCatalog(platform.getSettings().publicBaseUrl) }), true;
    }
    if (p === '/api/platform/settings' && req.method === 'PATCH') return json(res, 200, platform.updateSettings(await body())), true;
    if (p === '/api/platform/credentials/sync' && req.method === 'POST') return json(res, 200, { data: await platform.syncCredentials() }), true;
    if (p === '/api/platform/audit' && req.method === 'GET') return json(res, 200, { data: audit.read(Number(url.searchParams.get('limit') || 100)) }), true;
    json(res, 404, { error: '平台接口不存在' });
    return true;
  } catch (error) {
    json(res, 400, { error: String(error?.message || error).slice(0, 400) });
    return true;
  }
}
