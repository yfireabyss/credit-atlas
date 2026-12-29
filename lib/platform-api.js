// 平台控制面 REST 路由。所有变更操作都要求管理会话或 write scope。
import { adapterCatalog } from './adapters.js';
import { startWorkBuddyLogin, startTraeLogin, pollLogin, cancelLogin, getLogin, submitLoginCode, acceptTraeCallback } from './account-login.js';
import { listProviderPlugins, listAllProviderPlugins, addCustomProvider, removeCustomProvider, setProviderEnabled, getProvider } from './providers/registry.js';
import { setCollectPlugins } from './collectors.js';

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
      platform.reloadAccounts();
      return json(res, 200, { data: platform.listAccounts() }), true;
    }
    // 联网搜索（管理端测试）：直接用 WorkBuddy 账号调用搜索上游，不经过模型对话
    if (p === '/api/platform/web-search/test' && req.method === 'POST') {
      const bodyObj = await body() || {};
      const query = String(bodyObj.query || '').trim();
      if (!query) return json(res, 400, { error: '请填写搜索词 query' }), true;
      try {
        const result = await platform.searchWeb({ query, limit: bodyObj.limit, agentic: bodyObj.agentic });
        return json(res, 200, result), true;
      } catch (error) {
        return json(res, error?.status || 502, { error: error?.message || '搜索失败', code: error?.code || 'web_search_failed', details: error?.details || undefined }), true;
      }
    }
    if (p === '/api/platform/web-search/status' && req.method === 'GET') {
      const accounts = platform.listAccounts().filter(a => a.platform === 'WorkBuddy');
      const ready = accounts.filter(a => a.enabled !== false && a.healthy !== false && a.present !== false).length;
      return json(res, 200, { enabled: platform.state.settings.webSearchEnabled !== false, defaultLimit: Number(platform.state.settings.webSearchDefaultLimit) || 10, defaultAgentic: platform.state.settings.webSearchDefaultAgentic === true, workbuddyAccounts: accounts.length, workbuddyReady: ready, endpoints: ['/v1/search', '/v1/web_search', '/search'] }), true;
    }
    // 授权登录（设备码 / 授权链接模式）：按供应商插件的 login 能力分发，核心不写死平台
    if (p === '/api/platform/account-login/start' && req.method === 'POST') {
      const bodyObj = await body() || {};
      const plat = String(bodyObj.platform || '').toLowerCase();
        const provider = getProvider(plat);
        let result;
        if (provider?.login?.start) {
          if (plat === 'trae') {
            // Trae 授权页要求 auth_callback_url 必须是 http://127.0.0.1:<port>/authorize；
            // 授权码模式不依赖外部回调地址，startTraeLogin 内部固定使用回环占位地址。
            result = await provider.login.start();
          } else {
            // 透传前端提交的业务参数（如 deepseek-web 的 mobile/password）给供应商插件
            const args = { ...bodyObj, region: bodyObj.region === 'global' ? 'global' : 'cn' };
            delete args.platform;
            result = await provider.login.start(args);
          }
        if (result && result.ok) { result.platform = provider.name; result.ui = provider.ui || null; }
      } else result = { ok: false, error: `${provider?.name || plat || '该平台'} 未提供浏览器授权登录插件，请使用手动导入 accessToken` };
      audit('account.login.start', `${plat}:${result.ok ? result.loginId : 'fail'}`, !!result.ok);
      return json(res, result.ok ? 200 : 400, result), true;
    }
    if (p === '/api/platform/trae/callback' && (req.method === 'GET' || req.method === 'POST')) {
      let q = {};
      if (req.method === 'GET') {
        q = { code: url.searchParams.get('code') || url.searchParams.get('auth_code') || url.searchParams.get('authCode') || '', state: url.searchParams.get('state') || url.searchParams.get('login_trace_id') || '', loginId: url.searchParams.get('loginId') || url.searchParams.get('login_id') || '' };
      } else {
        const b = await body() || {};
        q = { code: b.code || b.auth_code || b.authCode || '', state: b.state || b.login_trace_id || '', loginId: b.loginId || b.login_id || '' };
      }
      const accepted = getProvider('trae')?.login?.acceptCallback ? getProvider('trae').login.acceptCallback(q) : { ok: false, error: 'Trae 授权插件未启用' };
      if (req.method === 'GET') {
        const ok = accepted.ok;
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><meta charset="utf-8"><title>Trae 授权</title><body style="font-family:sans-serif;padding:32px"><h2>${ok ? '授权已接收' : '授权失败'}</h2><p>${ok ? '可以关闭此页面并返回平台完成登录。' : String(accepted.error || '')}</p></body>`);
        return true;
      }
      return json(res, accepted.ok ? 200 : 400, accepted), true;
    }
    let loginMatch = p.match(/^\/api\/platform\/account-login\/([^/]+)$/);
    if (loginMatch && req.method === 'GET') {
      const lid = decodeURIComponent(loginMatch[1]);
      const info = getLogin(lid) || listProviderPlugins().map(pl => pl.login?.get?.(lid)).find(Boolean) || null;
      return json(res, info ? 200 : 404, info || { error: '登录会话不存在或已过期' }), true;
    }
    loginMatch = p.match(/^\/api\/platform\/account-login\/([^/]+)\/poll$/);
    if (loginMatch && req.method === 'POST') {
      const loginId = decodeURIComponent(loginMatch[1]);
      const pollBody = await body() || {};
      const pluginLoginGet = (id) => {
        for (const pl of listProviderPlugins()) {
          if (pl.login?.get) { const hit = pl.login.get(id); if (hit) return hit; }
        }
        return null;
      };
      const session = getLogin(loginId) || pluginLoginGet(loginId);
      const provider = getProvider(session?.platform || session?.account?.platform || '');
      if (typeof pollBody.code === 'string' && pollBody.code.trim() && provider?.login?.submitCode) {
        const submitted = provider.login.submitCode(loginId, pollBody.code);
        if (!submitted.ok) return json(res, 400, { state: 'error', error: submitted.error }), true;
      }
      const result = typeof pollBody.code === 'string' && pollBody.code.trim() && provider?.login?.poll
        ? await provider.login.poll(loginId, { code: pollBody.code.trim() })
        : await (provider?.login?.poll || pollLogin)(loginId);
      if (result.state === 'done' && result.account) {
        const acc = result.account;
        const input = provider?.login?.accountFromResult ? provider.login.accountFromResult(acc) : (acc.uid ? {
          platform: 'WorkBuddy', account: acc.nickname, accountId: acc.uid, accessToken: acc.accessToken,
          refreshToken: acc.refreshToken, expiresAtMs: acc.expiresAtMs, domain: acc.domain,
        } : {
          platform: 'Trae', account: acc.accountName, accountId: acc.userId, accessToken: acc.accessToken,
          refreshToken: acc.refreshToken, expiresAtMs: acc.expiresAtMs, host: acc.host,
        });
        const saved = await platform.importAccount(input);
        audit('account.login.poll', loginId, !!saved?.ok);
        let autoCheckin = null;
        if (saved?.ok) {
          try {
            const target = saved.account?.id || saved.account?.accountId || saved.account;
            const ck = await platform.runCheckins(target);
            autoCheckin = { ok: ck?.ok === true, results: ck?.results || [] };
          } catch (error) {
            autoCheckin = { ok: false, error: String(error?.message || error).slice(0, 200) };
          }
        }
        return json(res, saved?.ok ? 200 : 400, saved?.ok ? { state: 'done', ok: true, account: saved.account, imported: saved.imported, autoCheckin } : { state: 'error', error: saved?.error || '写入账号失败' }), true;
      }
      return json(res, result.state === 'error' ? 400 : 200, result), true;
    }
    loginMatch = p.match(/^\/api\/platform\/account-login\/([^/]+)\/cancel$/);
    if (loginMatch && req.method === 'POST') {
      const cancelId = decodeURIComponent(loginMatch[1]);
      const cs = getLogin(cancelId) || listProviderPlugins().map(pl => pl.login?.get?.(cancelId)).find(Boolean) || null;
      const cancelProvider = getProvider(cs?.platform || cs?.account?.platform || '');
      const result = (cancelProvider?.login?.cancel || cancelLogin)(cancelId);
      audit('account.login.cancel', decodeURIComponent(loginMatch[1]), !!result.ok);
      return json(res, 200, result), true;
    }
    // 手动添加账号（WorkBuddy / Trae）：直接写入本服务凭据目录，不依赖外部同步
    if (p === '/api/platform/accounts/model-probe' && req.method === 'POST') {
      const result = await platform.probeAccountModels();
      audit('account.models.probe', `${result.checked || 0} accounts`, !!result.ok);
      return json(res, 200, result), true;
    }
    if (p === '/api/platform/account-models' && req.method === 'GET') {
      return json(res, 200, platform.listAccountModelAvailability()), true;
    }
    if (p === '/api/platform/account-model-freezes' && req.method === 'GET') {
      const activeOnly = url.searchParams.get('active') === '1';
      return json(res, 200, { data: platform.listAccountModelFreezes({ activeOnly }), lastProbe: platform.state.modelProbe || null }), true;
    }
    if (p === '/api/platform/account-model-freezes/freeze' && req.method === 'POST') {
      const bodyObj = await body() || {};
      const rec = platform.freezeAccountModel(String(bodyObj.accountId || ''), String(bodyObj.modelId || ''), { reason: String(bodyObj.reason || 'manual'), error: String(bodyObj.error || '手动冻结'), frozenUntilMs: bodyObj.frozenUntilMs ? Number(bodyObj.frozenUntilMs) : null });
      return json(res, rec ? 200 : 400, rec || { error: '账号或参数无效' }), true;
    }
    if (p === '/api/platform/account-model-freezes/test' && req.method === 'POST') {
      const bodyObj = await body() || {};
      const r = await platform.testAccountModelRecovery(String(bodyObj.accountId || ''), String(bodyObj.modelId || ''));
      audit('account.model.test', `${bodyObj.accountId || ''}:${bodyObj.modelId || ''}`, !!r.ok);
      return json(res, 200, r), true;
    }
    if (p === '/api/platform/account-model-freezes/unfreeze' && req.method === 'POST') {
      const bodyObj = await body() || {};
      const ok = platform.unfreezeAccountModel(String(bodyObj.accountId || ''), String(bodyObj.modelId || ''));
      return json(res, 200, { ok }), true;
    }
    if (p === '/api/platform/account-model-freezes/unfreeze-account' && req.method === 'POST') {
      const bodyObj = await body() || {};
      const removed = platform.unfreezeAllAccountModels(String(bodyObj.accountId || ''), { reason: 'manual' });
      return json(res, 200, { ok: true, removed }), true;
    }
    if (p === '/api/platform/accounts/probe' && req.method === 'POST') {
      const bodyObj = await body() || {};
      const result = bodyObj.id ? await platform.probeAccount(String(bodyObj.id)) : await platform.probeAllAccounts();
      audit('account.probe', bodyObj.id ? String(bodyObj.id) : 'all', result && result.ok !== false);
      return json(res, result ? 200 : 404, result || { error: '账号不存在' }), true;
    }
    let reauthMatch = p.match(/^\/api\/platform\/accounts\/([^/]+)\/reauthorize$/);
    if (reauthMatch && req.method === 'POST') {
      const id = decodeURIComponent(reauthMatch[1]);
      const result = await platform.reauthorizeAccount(id);
      audit('account.reauthorize', id, !!result.ok);
      return json(res, result.ok ? 200 : 400, result), true;
    }
    if (p === '/api/platform/accounts/import' && req.method === 'POST') {
      const result = await platform.importAccount(await body() || {});
      audit('account.import', result.ok ? (result.account?.id || '') : 'fail', !!result.ok);
      return json(res, result.ok ? 200 : 400, result), true;
    }
    let match = p.match(/^\/api\/platform\/accounts\/([^/]+)\/renew$/);
    if (match && req.method === 'POST') {
      const id = decodeURIComponent(match[1]);
      const result = await platform.refreshAccount(id);
      audit('account.renew', id, result.ok !== false);
      return json(res, result.ok === false ? 409 : 200, result), true;
    }
    match = p.match(/^\/api\/platform\/accounts\/([^/]+)$/);
    if (match && req.method === 'DELETE') {
      const id = decodeURIComponent(match[1]);
      const result = await platform.deleteAccount(id);
      audit('account.delete', id, !!result.ok);
      return json(res, result.ok ? 200 : 404, result), true;
    }
    match = p.match(/^\/api\/platform\/accounts\/([^/]+)$/);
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
    if (p === '/api/platform/account-rotation') {
      if (req.method === 'GET') {
        return json(res, 200, {
          settings: platform.getAccountRotationSettings(),
          state: platform.listAccountRotation(),
          profiles: platform.listRotationProfiles(),
          customStrategies: platform.listCustomStrategies(),
          priorityFields: platform.getRotationPriorityFields(),
        }), true;
      }
      if (req.method === 'PATCH') {
        const bodyObj = await body();
        const settings = platform.updateAccountRotationSettings(bodyObj || {});
        audit('account.rotation.update', JSON.stringify(settings));
        return json(res, 200, { settings, state: platform.listAccountRotation() }), true;
      }
    }
    if (p === '/api/platform/rotation-profiles') {
      if (req.method === 'GET') return json(res, 200, { data: platform.listRotationProfiles() }), true;
      if (req.method === 'POST') {
        const created = platform.createRotationProfile(await body() || {});
        audit('rotation_profile.create', created.id);
        return json(res, 200, { data: created, profiles: platform.listRotationProfiles() }), true;
      }
    }
    let profileMatch = p.match(/^\/api\/platform\/rotation-profiles\/([^/]+)(\/activate)?$/);
    if (profileMatch) {
      const pid = decodeURIComponent(profileMatch[1]);
      if (profileMatch[2] && req.method === 'POST') {
        const active = platform.activateRotationProfile(pid);
        if (!active) return json(res, 404, { error: '策略方案不存在' }), true;
        audit('rotation_profile.activate', pid);
        return json(res, 200, { data: active, settings: platform.getAccountRotationSettings(), profiles: platform.listRotationProfiles() }), true;
      }
      if (!profileMatch[2] && req.method === 'PATCH') {
        const updated = platform.updateRotationProfile(pid, await body() || {});
        if (!updated) return json(res, 404, { error: '策略方案不存在' }), true;
        audit('rotation_profile.update', pid);
        return json(res, 200, { data: updated, profiles: platform.listRotationProfiles() }), true;
      }
      if (!profileMatch[2] && req.method === 'DELETE') {
        const ok = platform.deleteRotationProfile(pid);
        if (!ok) return json(res, 404, { error: '策略方案不存在' }), true;
        audit('rotation_profile.delete', pid);
        return json(res, 200, { ok: true, profiles: platform.listRotationProfiles() }), true;
      }
    }
    if (p === '/api/platform/rotation-strategies') {
      if (req.method === 'GET') return json(res, 200, { data: platform.listCustomStrategies() }), true;
      if (req.method === 'POST') {
        const created = platform.createCustomStrategy(await body() || {});
        audit('custom_strategy.create', created.id);
        return json(res, 200, { data: created, strategies: platform.listCustomStrategies() }), true;
      }
    }
    let csMatch = p.match(/^\/api\/platform\/rotation-strategies\/([^/]+)$/);
    if (csMatch) {
      const cid = decodeURIComponent(csMatch[1]);
      if (req.method === 'PATCH') {
        const updated = platform.updateCustomStrategy(cid, await body() || {});
        if (!updated) return json(res, 404, { error: '策略不存在' }), true;
        audit('custom_strategy.update', cid);
        return json(res, 200, { data: updated, strategies: platform.listCustomStrategies() }), true;
      }
      if (req.method === 'DELETE') {
        const ok = platform.deleteCustomStrategy(cid);
        audit('custom_strategy.delete', cid, ok);
        return json(res, ok ? 200 : 404, { ok, strategies: platform.listCustomStrategies() }), true;
      }
    }
    if (p === '/api/platform/account-rotation/reset' && req.method === 'POST') {
      platform.resetAccountRotation();
      audit('account.rotation.reset', 'all');
      return json(res, 200, { ok: true, state: platform.listAccountRotation() }), true;
    }
    let rotationMatch = p.match(/^\/api\/platform\/accounts\/([^/]+)\/rotation\/reset$/);
    if (rotationMatch && req.method === 'POST') {
      const id = decodeURIComponent(rotationMatch[1]);
      const ok = platform.resetAccountRotation(id);
      audit('account.rotation.reset', id, ok);
      return json(res, ok ? 200 : 404, { ok }), true;
    }
    if (p === '/api/platform/checkins' && req.method === 'GET') {
      return json(res, 200, { data: platform.getCheckinHistory({ limit: Number(url.searchParams.get('limit') || 100) }) }), true;
    }
    if (p === '/api/platform/checkins/run' && req.method === 'POST') {
      const result = await platform.runCheckins();
      audit('checkins.run', `${result.results.length} accounts`, result.ok);
      return json(res, 200, result), true;
    }
    // -------- 统一平台模型目录（WorkBuddy / Trae 合并、暴露开关、轮换配置） --------
    if (p === '/api/platform/models' && req.method === 'GET') return json(res, 200, platform.listModelCatalog()), true;
    if (p === '/api/platform/models/bulk' && req.method === 'POST') {
      const bodyObj = await body();
      const result = platform.bulkUpdateModelCatalog(bodyObj || {});
      audit('model-catalog.bulk', JSON.stringify(result));
      return json(res, 200, { ...result, catalog: platform.listModelCatalog() }), true;
    }
    if (p === '/api/platform/models/import' && req.method === 'POST') {
      const bodyObj = await body();
      const result = platform.importModelCatalog(bodyObj?.entries || []);
      audit('model-catalog.import', JSON.stringify(result));
      return json(res, 200, { ...result, catalog: platform.listModelCatalog() }), true;
    }
    if (p === '/api/platform/models/runtime/reset' && req.method === 'POST') {
      platform.resetModelCatalogRuntime();
      audit('model-catalog.runtime.reset', 'all');
      return json(res, 200, { ok: true, catalog: platform.listModelCatalog() }), true;
    }
    match = p.match(/^\/api\/platform\/models\/([^/]+)$/);
    if (match && req.method === 'PATCH') {
      const id = decodeURIComponent(match[1]);
      const value = platform.updateModelCatalogEntry(id, await body());
      if (!value) return json(res, 404, { error: '模型不存在' }), true;
      audit('model-catalog.update', id);
      return json(res, 200, value), true;
    }
    // -------- 平台模型费率刷新（跟随平台倍率调整） --------
    if (p === '/api/platform/rates' && req.method === 'GET') {
      return json(res, 200, platform.getRateRefreshStatus()), true;
    }
    if (p === '/api/platform/rates/refresh' && req.method === 'POST') {
      const result = await platform.refreshPlatformRates();
      audit('rates.refresh', `${result.updated} updated`);
      return json(res, 200, { ...result, status: platform.getRateRefreshStatus() }), true;
    }
    // -------- 三档自动模式（auto-free / auto-speed / auto-performance） --------
    if (p === '/api/platform/auto-modes' && req.method === 'GET') {
      return json(res, 200, { modes: platform.listAutoModes(), settings: { autoModesEnabled: platform.state.settings.autoModesEnabled !== false, autoModeMaxAttempts: Number(platform.state.settings.autoModeMaxAttempts) || 8 } }), true;
    }
    // -------- WorkBuddy 直连模式（按账号轮换，免费额度） --------
    if (p === '/api/platform/workbuddy/direct' && req.method === 'GET') {
      return json(res, 200, platform.getWorkBuddyDirectStatus()), true;
    }
    if (p === '/api/platform/workbuddy/direct/test' && req.method === 'POST') {
      const bodyObj = await body();
      const result = await platform.testWorkBuddyDirect(bodyObj || {});
      audit('workbuddy.direct.test', `${result.ok ? 'ok' : 'fail'} ${result.modelId}`);
      return json(res, 200, result), true;
    }
    if (p === '/api/platform/model-gateway/local') {
      if (req.method === 'GET') {
        const cfg = platform.getLocalGatewayConfig();
        const discovered = await platform.discoverLocalGatewayModels();
        return json(res, 200, { configured: cfg.configured, url: cfg.url || '', ok: discovered.ok, error: discovered.error || '', models: discovered.models || [], upstream: platform.listUpstreams().find(u => u.type === 'local-dsh') || null }), true;
      }
      if (req.method === 'POST') {
        const result = await platform.syncLocalGatewayUpstream();
        audit('model-gateway.sync-local', result.ok ? (result.upstream && result.upstream.id) || '' : 'fail', !!result.ok);
        return json(res, result.ok ? 200 : 400, result), true;
      }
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
      const b = await body() || {};
      const created = platform.createVirtualKey({ ...b, owner: b.owner ? String(b.owner).slice(0, 64) : null });
      audit('relay-key.create', created.id);
      return json(res, 201, created), true;
    }
    match = p.match(/^\/api\/platform\/virtual-keys\/([^/]+)\/permanent$/);
    if (match && req.method === 'DELETE') {
      const deleted = platform.deleteVirtualKey(decodeURIComponent(match[1]));
      audit('relay-key.delete', decodeURIComponent(match[1]));
      return json(res, deleted ? 200 : 404, { ok: deleted }), true;
    }
    match = p.match(/^\/api\/platform\/virtual-keys\/([^/]+)\/restore$/);
    if (match && req.method === 'POST') {
      const id = decodeURIComponent(match[1]);
      const ok = platform.restoreVirtualKey(id);
      audit('relay-key.restore', id, ok);
      return json(res, ok ? 200 : 404, { ok }), true;
    }
    match = p.match(/^\/api\/platform\/virtual-keys\/([^/]+)$/);
    if (match && req.method === 'DELETE') return json(res, platform.revokeVirtualKey(decodeURIComponent(match[1])) ? 200 : 404, { ok: true }), true;
    if (p === '/api/platform/gateway/requests' && req.method === 'GET') return json(res, 200, { data: platform.getGatewayLogs({ limit: Number(url.searchParams.get('limit') || 100) }) }), true;
    // 已注册模型供应商插件清单（控制台「添加账号/账号管理/筛选/插件管理」全由此驱动）
    if (p === '/api/platform/providers' && req.method === 'GET') {
      return json(res, 200, { providers: listAllProviderPlugins().map(pl => ({
        id: pl.id, name: pl.name, color: pl.color || '', glyph: pl.glyph || '',
        enabled: pl.enabled !== false, builtin: pl.builtin === true,
        custom: pl.custom === true,
        checkinInfo: pl.checkinInfo || (pl.checkin ? '接口签到' : '不支持'),
        capabilities: ['credentials', 'collectUsage', 'collectBalances', 'collectAccountUsage', 'checkin', 'refresh', 'login', 'relay', 'rateRefresh', 'webSearch', 'freeQuotaWindow', 'deriveDeviceIdentity']
          .filter(k => Boolean(pl[k])),
        ui: {
          region: Boolean(pl.ui?.region), regionLabel: pl.ui?.regionLabel || '',
          authCode: Boolean(pl.ui?.authCode), authCodeLabel: pl.ui?.authCodeLabel || '',
          loginHint: pl.ui?.loginHint || '', manualToken: pl.ui?.manualToken !== false,
        },
      })) }), true;
    }
    // 新增自定义供应商插件（UI 添加，无需改代码）
    if (p === '/api/platform/providers' && req.method === 'POST') {
      const b = await body() || {};
      try {
        const plugin = addCustomProvider(b);
        setCollectPlugins(listProviderPlugins());
        platform.reloadAccounts();
        audit?.('provider.add', plugin.id, true);
        return json(res, 201, { ok: true, id: plugin.id }), true;
      } catch (e) { return json(res, 400, { ok: false, error: String(e?.message || e) }), true; }
    }
    // 启用/停用供应商插件
    {
      const m = p.match(/^\/api\/platform\/providers\/([^/]+)$/);
      if (m && req.method === 'PATCH') {
        const b = await body() || {};
        try {
          setProviderEnabled(decodeURIComponent(m[1]), b.enabled !== false);
          setCollectPlugins(listProviderPlugins());
          platform.reloadAccounts();
          audit?.('provider.toggle', decodeURIComponent(m[1]), true);
          return json(res, 200, { ok: true }), true;
        } catch (e) { return json(res, 400, { ok: false, error: String(e?.message || e) }), true; }
      }
      if (m && req.method === 'DELETE') {
        const id = decodeURIComponent(m[1]);
        try {
          const all = listAllProviderPlugins().find(x => x.id === id);
          if (!all) throw new Error('供应商不存在');
          if (all.builtin) { setProviderEnabled(id, false); } else { removeCustomProvider(id); }
          setCollectPlugins(listProviderPlugins());
          platform.reloadAccounts();
          audit?.('provider.delete', id, true);
          return json(res, 200, { ok: true }), true;
        } catch (e) { return json(res, 400, { ok: false, error: String(e?.message || e) }), true; }
      }
    }
    if (p === '/api/platform/settings' && req.method === 'GET') {
      return json(res, 200, { ...platform.getSettings(), adapters: platform.getAdapters(), integrations: adapterCatalog(platform.getSettings().publicBaseUrl) }), true;
    }
    if (p === '/api/platform/settings' && req.method === 'PATCH') return json(res, 200, platform.updateSettings(await body())), true;
    if (p === '/api/platform/audit' && req.method === 'GET') return json(res, 200, { data: audit.read(Number(url.searchParams.get('limit') || 100)) }), true;
    json(res, 404, { error: '平台接口不存在' });
    return true;
  } catch (error) {
    json(res, 400, { error: String(error?.message || error).slice(0, 400) });
    return true;
  }
}
