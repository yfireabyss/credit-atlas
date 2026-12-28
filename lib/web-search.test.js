// 独立联网搜索单元测试：网络请求全部由测试内 fetch 桩提供，不访问外网，不消耗任何真实账号。
import test from 'node:test';
import assert from 'node:assert/strict';
import { searchWithWorkBuddyAccount } from './workbuddy-direct.js';
import { PlatformService } from './platform.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';

function makeVault(root, uid, token) {
  const dir = path.join(root, 'workbuddy-vault', 'cn');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${uid}.json`), JSON.stringify({
    version: 1, accountId: uid, account: { uid, nickname: `测试-${uid}` },
    auth: { accessToken: token, domain: 'www.codebuddy.cn', expiresAt: Math.floor(Date.now() / 1000) + 86400 },
  }));
  fs.writeFileSync(path.join(root, '.workbuddy-device.json'), JSON.stringify({ version: 1, salt: 'a'.repeat(64) }));
}

function makeService(t, tokens = ['tok-a', 'tok-b']) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'web-search-'));
  const credDir = path.join(root, 'credentials');
  fs.mkdirSync(credDir, { recursive: true });
  tokens.forEach((tok, i) => makeVault(credDir, `uid-${i + 1}`, tok));
  const listed = tokens.map((tok, i) => ({
    platform: 'WorkBuddy', account: `测试-uid-${i + 1}`, accountId: `uid-${i + 1}`,
    file: `uid-${i + 1}.json`, masked: 'tok…', expiresAtMs: Date.now() + 86400000,
  }));
  const service = new PlatformService({
    dataDir: path.join(root, 'data'), credDir,
    credentials: { listCredentials: () => listed },
    requestTimeoutMs: 2000, modelsTimeoutMs: 2000,
  });
  t.after(() => { service.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return service;
}

const jsonResponse = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

test('WorkBuddy 快路径搜索：解析 results 为 title/url/snippet/date 并去重', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), auth: (init.headers || {}).Authorization, body: JSON.parse(init.body || '{}') });
    return jsonResponse({ code: 0, data: { results: [
      { title: '示例一', url: 'https://example.com/a', snippet: '摘要一', date: '2026-01-01' },
      { title: '重复链接', url: 'https://example.com/a', snippet: '重复' },
      { title: '示例二', url: 'https://example.com/b', snippet: '摘要二' },
      { title: '非法链接', url: 'javascript:alert(1)', snippet: 'x' },
    ] } });
  };
  const r = await searchWithWorkBuddyAccount({ doc: { auth: { accessToken: 'tok-x', domain: 'www.codebuddy.cn' } }, query: '测试 搜索', maxResults: 5, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.sources.length, 2);
  assert.deepEqual(r.sources.map(s => s.title), ['示例一', '示例二']);
  assert.equal(r.sources[0].snippet, '摘要一');
  assert.equal(r.sources[0].date, '2026-01-01');
  assert.ok(calls[0].url.startsWith('https://copilot.tencent.com/agenttool/v1/search'));
  assert.equal(calls[0].auth, 'Bearer tok-x');
  assert.equal(calls[0].body.query, '测试 搜索');
  assert.equal(calls[0].body.max_results, 5);
});

test('WorkBuddy 搜索错误：空搜索词本地拒绝；401/会话失效按账号故障返回', async () => {
  const empty = await searchWithWorkBuddyAccount({ doc: { auth: { accessToken: 't' } }, query: '   ', fetchImpl: async () => jsonResponse({}) });
  assert.equal(empty.ok, false);
  assert.equal(empty.status, 400);
  const dead = await searchWithWorkBuddyAccount({ doc: { auth: { accessToken: 't' } }, query: '你好', fetchImpl: async () => jsonResponse({ code: 12153, msg: 'Offline user session not found' }, 401) });
  assert.equal(dead.ok, false);
  assert.equal(dead.accountFault, true);
  const biz = await searchWithWorkBuddyAccount({ doc: { auth: { accessToken: 't' } }, query: '你好', fetchImpl: async () => jsonResponse({ code: 40001, msg: '参数错误' }) });
  assert.equal(biz.ok, false);
  assert.match(biz.error, /code 40001/);
});

test('WorkBuddy 综述搜索：解析 SSE done 帧，抽取引用来源并清理内部标记', async () => {
  const sse = [
    ': keep-alive',
    '',
    'event: message',
    'data: {"delta":"x"}',
    '',
    'event: done',
    'data: ' + JSON.stringify({ synthesis: { content: '这是一段[综述](https://example.com/s1)。<selected-refs><ref>ignore</ref></selected-refs>另一个来源 https://example.com/s2。' } }),
    '',
  ].join('\n');
  const fetchImpl = async (url) => {
    assert.ok(String(url).endsWith('/agenttool/v1/agentic_search'));
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const r = await searchWithWorkBuddyAccount({ doc: { auth: { accessToken: 't' } }, query: '综述测试', agentic: true, fetchImpl });
  assert.equal(r.ok, true);
  assert.match(r.summary, /综述/);
  assert.equal(r.summary.includes('<selected-refs>'), false);
  assert.equal(r.sources.some(s => s.url === 'https://example.com/s1'), true);
  assert.equal(r.sources.some(s => s.url === 'https://example.com/s2'), true);
});

test('平台搜索服务：账号轮换（首个账号失败自动换下一个）、无模型 token 消耗、关闭开关与空账号报错', async t => {
  const service = makeService(t);
  const key = service.createVirtualKey({ name: 'search', scopes: ['relay'] });
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/agenttool/v1/search')) {
      const auth = (init.headers || {}).Authorization || '';
      calls.push(auth);
      if (auth === 'Bearer tok-a') return jsonResponse({ code: 14018, msg: '账号受限' }, 429);
      return jsonResponse({ code: 0, data: { results: [{ title: '结果', url: 'https://example.com/hit', snippet: 'ok' }] } });
    }
    return originalFetch(url, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const server = http.createServer((req, res) => { void service.handleRelay(req, res, null, req.url); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body) => {
    const init = { method, headers: { authorization: `Bearer ${key.secret}` } };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
    const res = await fetch(base + p, init);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: res.status, json };
  };

  // 上游首个账号 429，第二个账号成功
  const r = await call('POST', '/v1/search', { query: '测试', limit: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.ok, true);
  assert.equal(r.json.query, '测试');
  assert.equal(r.json.mode, 'snippet');
  assert.equal(r.json.results[0].url, 'https://example.com/hit');
  assert.ok(calls.includes('Bearer tok-a') && calls.includes('Bearer tok-b'), '应依次尝试两个账号');

  // 搜索不会产生模型对话请求，用量记录为模型名 web-search 且 token 为 0
  const reqs = service.getGatewayLogs({ limit: 50 }).filter(x => x.model === 'web-search');
  assert.ok(reqs.length >= 1);
  assert.equal(reqs[0].inputTokens + reqs[0].outputTokens, 0);

  // GET 查询参数形式 + 根路径别名
  const g = await call('GET', '/v1/web_search?query=' + encodeURIComponent('测试') + '&limit=2');
  assert.equal(g.status, 200, JSON.stringify(g.json));

  // 关闭开关后明确拒绝
  service.updateSettings({ webSearchEnabled: false });
  const off = await call('POST', '/v1/search', { query: '测试' });
  assert.equal(off.status, 403);
  assert.equal(off.json.error.code, 'web_search_disabled');

  // 空搜索词
  service.updateSettings({ webSearchEnabled: true });
  const blankErr = await call('POST', '/v1/search', { query: '' });
  assert.equal(blankErr.status, 400);
  assert.equal(blankErr.json.error.code, 'invalid_query');

  // 无效虚拟 Key
  const bad = await fetch(base + '/v1/search', { method: 'POST', headers: { authorization: 'Bearer cp_wrong' }, body: '{}' });
  assert.equal(bad.status, 401);
});

test('促销标签与思考等级：刷新元数据后 /v1/models 带徽章与思考档位，并按模型校验/透传 reasoning_effort', async t => {
  const service = makeService(t, ['tok-wb']);
  const key = service.createVirtualKey({ name: 'promo-test', scopes: ['relay'] });
  const d = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  const cfg = {
    code: 0,
    data: {
      models: [
        { id: 'hy4.1-flash', credits: 'x0.00', reasoning: { canDisableThinking: false, defaultEffort: 'high', supportedEfforts: ['high'] } },
        { id: 'deepseek-v4.1-flash', credits: 'x0.11', reasoning: { canDisableThinking: true, defaultEffort: 'high', supportedEfforts: ['low', 'high', 'max'] } },
        { id: 'glm-5.4', credits: 'x0.69' },
      ],
      modelPromotions: [
        { id: 'trial', enabled: true, priority: 200, modelIds: ['hy4.1-flash'], badge: { label: '限时免费', display: 'activeOnly' }, discount: { discountedCredits: '0x', displayMode: 'replace', factor: 0 },
          schedule: { timezone: 'Asia/Shanghai', validFrom: `${today}T00:00:00+08:00`, validUntil: '2099-01-01T00:00:00+08:00' } },
        { id: 'tier-wb', enabled: true, priority: 20, modelIds: ['glm-5.4'], badge: { label: '订阅优先' }, source: 'tier' },
      ],
      modelTiers: [{ id: 'tier-std', enabled: true, priority: 20, modelIds: ['glm-5.4'], badge: { label: '订阅优先' } }],
    },
  };
  const originalFetch = globalThis.fetch;
  const chatBodies = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/v3/config')) return jsonResponse(cfg);
    if (u.includes('/v2/enterprises/personal/models')) return jsonResponse({ code: 0, data: { models: [] } });
    if (u.includes('/v2/chat/completions')) {
      const b = JSON.parse(init.body || '{}');
      chatBodies.push(b);
      const sse = `data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta: { role: 'assistant', content: '好' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`;
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return originalFetch(url, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  service.updateSettings({ workbuddyDirectEnabled: true, workbuddyDirectScope: 'all' });
  for (const id of ['hy4.1-flash', 'deepseek-v4.1-flash', 'glm-5.4']) service.updateModelCatalogEntry(id, { exposed: true });
  const refreshed = await service.refreshPlatformRates();
  assert.equal(refreshed.ok, true, JSON.stringify(refreshed));

  const srv = http.createServer((req, res) => { void service.handleRelay(req, res, null, req.url); });
  srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, body) => {
    const init = { method, headers: { authorization: `Bearer ${key.secret}` } };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
    const r = await fetch(base + p, init); const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
    return { status: r.status, json: j };
  };
  const list = await call('GET', '/v1/models');
  assert.equal(list.status, 200);
  const hy = list.json.data.find(m => m.id === 'hy4.1-flash-wb');
  assert.equal(hy.name, '[wb] Hy4.1 flash-free · 限时免费', '免费模型展示名带 -free 后缀、当前生效标签与平台标注');
  assert.equal(hy.display_name, '[wb] Hy4.1 flash-free · 限时免费');
  assert.equal(hy.base_name, 'Hy4.1 flash');
  assert.equal(hy.badges.some(b => b.label === '限时免费'), true);
  assert.equal(hy.promotion.discount_multiplier, 0);
  assert.equal(hy.credit_multiplier, 0);
  const ds = list.json.data.find(m => m.id === 'deepseek-v4.1-flash-wb');
  assert.equal(ds.reasoning.supported, true);
  assert.deepEqual(ds.reasoning.efforts.map(e => e.id), ['low', 'high', 'max']);
  assert.deepEqual(ds.reasoning.efforts.map(e => e.label), ['低', '高', '最高']);
  assert.equal(ds.reasoning.default_effort, 'high');
  assert.equal(ds.reasoning.allow_off, true);
  const glm = list.json.data.find(m => m.id === 'glm-5.4-wb');
  assert.equal(glm.name, '[wb] GLM-5.4 · 订阅优先');
  assert.equal(glm.badges.some(b => b.label === '订阅优先'), true);
  assert.equal(glm.reasoning, undefined, '未声明思考能力的模型不应编造 reasoning 字段');

  // 思考等级：支持者透传；不支持的档位 400 并列出可用档位；允许关闭时 off 透传；不允许关闭时去掉字段
  const ok = await call('POST', '/v1/chat/completions', { model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'max' });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(chatBodies.at(-1).reasoning_effort, 'max');
  const badEffort = await call('POST', '/v1/chat/completions', { model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'ultra' });
  assert.equal(badEffort.status, 400);
  assert.equal(badEffort.json.error.code, 'invalid_reasoning_effort');
  assert.deepEqual(badEffort.json.error.details.supported_efforts, ['low', 'high', 'max']);
  const off = await call('POST', '/v1/chat/completions', { model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'off' });
  assert.equal(off.status, 200);
  assert.equal('reasoning_effort' in chatBodies.at(-1), false, 'WorkBuddy 上游不接受 off 档位，选不思考时应省略字段');
  const hyOff = await call('POST', '/v1/chat/completions', { model: 'hy4.1-flash', messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'off' });
  assert.equal(hyOff.status, 200);
  assert.equal('reasoning_effort' in chatBodies.at(-1), false, '不支持关闭思考的模型不应发送 off');
  const hyBad = await call('POST', '/v1/chat/completions', { model: 'hy4.1-flash', messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'low' });
  assert.equal(hyBad.status, 400);
  assert.deepEqual(hyBad.json.error.details.supported_efforts, ['high']);
});

test('免费模型展示：0 倍率模型名称必带「免费」标签并排在列表最前，限时免费促销不重复叠加，付费模型不带', async t => {
  const service = makeService(t, ['tok-1', 'tok-2']);
  const key = service.createVirtualKey({ name: 'free-label', scopes: ['relay'] });
  for (const id of ['hy4flash-free', 'hy4.1-flash', 'hy4.1-flash-paid', 'glm-5.3']) service.updateModelCatalogEntry(id, { exposed: true });
  // 给 hy4.1-flash 挂上「限时免费」促销（当前生效），验证标签不重复叠加
  const cat = service.ensureModelCatalog();
  const hy = cat.entries.find(e => e.id === 'hy4.1-flash');
  hy.bindings.workbuddy.promos = [{ id: 'trial', source: 'promotion', kind: 'discount', label: '限时免费', color: '#FF0000', display: 'activeOnly', modelIds: ['hy4.1-flash'], priority: 200, discountMultiplier: 0, discountDisplayMode: 'replace', schedule: { timezone: 'Asia/Shanghai', validFrom: Date.now() - 86400000, validUntil: Date.now() + 86400000 } }];

  const srv = http.createServer((req, res) => { void service.handleRelay(req, res, null, req.url); });
  srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  t.after(() => srv.close());
  const list = await (await fetch(`http://127.0.0.1:${srv.address().port}/v1/models`, { headers: { authorization: `Bearer ${key.secret}` } })).json();
  const byId = Object.fromEntries(list.data.map(m => [m.id, m]));

  // 0 倍率且无免费促销：名称带「免费」，badges/current 都有免费
  assert.equal(byId['hy4flash-free-wb'].name, '[wb] Hy4 flash-free · 免费');
  assert.equal(byId['hy4flash-free-wb'].badges.some(b => b.label === '免费'), true);
  assert.equal(byId['hy4flash-free-wb'].promotion.label, '免费');
  assert.equal(byId['hy4flash-free-wb'].credit_multiplier, 0);
  // 0 倍率且有限时免费促销：沿用「限时免费」，不出现「免费 · 限时免费」重复
  assert.equal(byId['hy4.1-flash-wb'].name, '[wb] Hy4.1 flash-free · 限时免费');
  assert.equal(byId['hy4.1-flash-wb'].badges.filter(b => b.label === '免费' || b.label === '限时免费').length, 1);
  assert.equal(byId['hy4.1-flash-wb'].badges.some(b => b.label === '免费'), false);
  // 付费模型不带免费标签
  assert.equal(byId['hy4.1-flash-paid-wb'].name, '[wb] Hy4.1 flash');
  assert.equal(byId['hy4.1-flash-paid-wb'].name.includes('免费'), false);
  assert.equal(byId['glm-5.3-wb'].name.includes('免费'), false);
  // 0 倍率模型排在付费模型前面
  const ids = list.data.filter(m => !m.auto).map(m => m.id);
  assert.ok(ids.indexOf('hy4flash-free-wb') < ids.indexOf('hy4.1-flash-paid-wb'), '免费模型应排在付费模型前');
  // 控制台目录也带免费徽章
  const consoleCat = service.listModelCatalog().entries.find(e => e.id === 'hy4flash-free');
  assert.equal(consoleCat.promo.badges.some(b => b.label === '免费'), true);
  assert.equal(consoleCat.promo.current.label, '免费');
});

test('网关对外不泄露内部轮换信息：成功时正文无提示，全耗尽时只报模型暂不可用且无 attempts/平台/账号/冷却字样', async t => {
  const service = makeService(t, ['tok-1', 'tok-2']);
  const key = service.createVirtualKey({ name: 'leak-check', scopes: ['relay'] });
  const originalFetch = globalThis.fetch;
  let mode = 'leaky-success';
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/v2/chat/completions')) {
      const auth = (init.headers || {}).Authorization || '';
      if (mode === 'exhausted') return new Response(JSON.stringify({ error: { data: { code: 14018, msg: '额度已用尽' } } }), { status: 429, headers: { 'content-type': 'application/json' } });
      if (mode === 'leaky-success' && auth === 'Bearer tok-1') return new Response(JSON.stringify({ error: { data: { code: 14018, msg: '额度已用尽' } } }), { status: 429, headers: { 'content-type': 'application/json' } });
      // 第二个账号返回的正文里带内部轮换提示（模拟上游注入）
      const delta = '> [dsh-connect-workbuddy] 「182****8791」上游异常，已改用池中另一个账号回答\n\n这是正常回答。';
      const sse = `data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta: { role: 'assistant', content: delta }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`;
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return originalFetch(url, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  service.updateSettings({ workbuddyDirectEnabled: true, workbuddyDirectScope: 'all' });
  service.updateModelCatalogEntry('hy4.1-flash', { exposed: true });
  service.updateModelCatalogEntry('glm-5.3', { exposed: true, bindings: { workbuddy: { enabled: true }, trae: { enabled: false } } });
  const srv = http.createServer((req, res) => { void service.handleRelay(req, res, null, req.url); });
  srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (body) => {
    const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
    return { status: r.status, text, json: j };
  };
  const leakRe = /dsh-connect-workbuddy|池中另一个账号|上游异常|182\*\*\*\*8791/;
  // 非流式：成功回答里不得带内部提示
  const ok = await call({ model: 'hy4.1-flash', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(leakRe.test(ok.text), false, '成功响应不得包含内部轮换提示：' + ok.text.slice(0, 300));
  assert.match(ok.json.choices[0].message.content, /这是正常回答/);
  // 流式：成功流里也不得带内部提示
  const st = await call({ model: 'hy4.1-flash', messages: [{ role: 'user', content: 'hi' }], stream: true });
  assert.equal(st.status, 200, st.text);
  assert.equal(leakRe.test(st.text), false, '流式响应不得包含内部轮换提示：' + st.text.slice(0, 300));
  assert.match(st.text, /这是正常回答/);
  // 全耗尽：对外只报模型暂不可用，无 attempts / 平台 / 账号 / 冷却 / 轮换 等细节
  mode = 'exhausted';
  const failed = await call({ model: 'hy4.1-flash', messages: [{ role: 'user', content: 'hi' }] });
  assert.ok([429, 503].includes(failed.status), String(failed.status));
  const errText = failed.text;
  assert.equal(/attempts|account|platform|workbuddy|trae|冷却|轮换|账号|平台|tok-1|tok-2/i.test(errText), false, '失败响应不得暴露内部信息：' + errText.slice(0, 400));
  assert.match(failed.json.error.message, /暂不可用/);
  assert.equal(failed.json.error.details, undefined);
  assert.equal(failed.json.error.code, 'model_unavailable');
  // Anthropic 格式同样只回中性错误，不含账号/平台/尝试记录
  const anth = await fetch(base + '/v1/messages', { method: 'POST', headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'hy4.1-flash', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] }) });
  const anthText = await anth.text();
  assert.ok([429, 503].includes(anth.status), String(anth.status));
  assert.equal(/attempts|account|platform|workbuddy|trae|冷却|轮换|账号|平台|tok-1|tok-2/i.test(anthText), false, 'Anthropic 失败响应不得暴露内部信息：' + anthText.slice(0, 300));
  const anthJson = JSON.parse(anthText);
  assert.equal(anthJson.type, 'error');
  assert.equal(anthJson.error.type, 'model_unavailable');
  assert.match(anthJson.error.message, /暂不可用/);
  assert.equal(anthJson.details, undefined);
});

test('模型能力同步：从聚合网关 /v1/models 补齐 input 与 Trae 思考档位，Responses 请求写出 reasoning.effort', async t => {
  const service = makeService(t, ['tok-wb']);
  const key = service.createVirtualKey({ name: 'caps-test', scopes: ['relay'] });
  process.env.DSH_MODEL_GATEWAY_URL = 'http://gw.local:18326';
  process.env.DSH_MODEL_GATEWAY_KEY = 'gw-key';
  t.after(() => { delete process.env.DSH_MODEL_GATEWAY_URL; delete process.env.DSH_MODEL_GATEWAY_KEY; });
  // 预先暴露一个 trae 绑定模型（初始无思考声明）
  const cat = service.ensureModelCatalog();
  const e = cat.entries.find(x => x.id === 'deepseek-v4.1-flash');
  e.bindings.trae = { modelId: 'deepseek-v4.1-flash', input: ['text'], creditMultiplier: 0.06 };
  e.exposed = true;
  assert.equal(e.bindings.trae.reasoning, undefined);

  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === 'http://gw.local:18326/v1/models') {
      return jsonResponse({ data: [
        { id: 'trae/deepseek-v4.1-flash', input: ['text', 'image'], reasoning: { efforts: ['off', 'low', 'high', 'xhigh'], default: 'high', openai_efforts: ['none', 'low', 'high', 'xhigh'] } },
        { id: 'workbuddy/hy4flash-free', input: ['text', 'image'], reasoning: { efforts: ['high'], default: 'high' } },
      ] });
    }
    if (u.includes('/v1/responses')) {
      seen.push(JSON.parse(init.body || '{}'));
      return jsonResponse({ id: 'resp_1', object: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }], usage: { input_tokens: 3, output_tokens: 1 } });
    }
    return originalFetch(url, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const res = await service.refreshModelCapabilities();
  assert.equal(res.ok, true);
  assert.equal(res.updated > 0, true);
  const after = service.ensureModelCatalog().entries.find(x => x.id === 'deepseek-v4.1-flash');
  assert.deepEqual(after.bindings.trae.input, ['text', 'image']);
  assert.deepEqual(after.bindings.trae.reasoning.supportedEfforts, ['low', 'high', 'xhigh']);
  assert.equal(after.bindings.trae.reasoning.defaultEffort, 'high');
  assert.equal(after.bindings.trae.reasoning.allowOff, true);

  const srv = http.createServer((req, res) => { void service.handleRelay(req, res, null, req.url); });
  srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const list = await (await fetch(base + '/v1/models', { headers: { authorization: `Bearer ${key.secret}` } })).json();
  const item = list.data.find(m => m.id === 'deepseek-v4.1-flash-trae');
  assert.deepEqual(item.input, ['text', 'image']);
  assert.deepEqual(item.input_modalities, ['text', 'image']);

  const r = await fetch(base + '/v1/responses', { method: 'POST', headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'deepseek-v4.1-flash', input: 'hi', reasoning: { effort: 'low' } }) });
  assert.equal(r.status, 200, await r.text());
  assert.equal(seen.at(-1).reasoning?.effort, 'low');
  assert.equal('reasoning_effort' in seen.at(-1), false);
});
