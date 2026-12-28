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
