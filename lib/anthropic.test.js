// Anthropic 格式兼容与手动账号管理测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { anthropicToOpenAiRequest, openAiToAnthropicMessage, createAnthropicStreamWriter, openAiToAnthropicMessageFromSse } from './anthropic.js';
import { PlatformService, PROVIDER_NAME } from './platform.js';
import * as creds from './credentials.js';
import { refreshAllCredentials } from './refresh.js';

test('Anthropic 请求转换为 OpenAI：system、多块 user、tool_use/tool_result、tools 与 tool_choice', () => {
  const req = anthropicToOpenAiRequest({
    model: 'deepseek-v4.1-flash', max_tokens: 512, temperature: 0.2, stream: true,
    system: [{ type: 'text', text: '你是助手' }],
    tools: [{ name: 'get_weather', description: '查天气', input_schema: { type: 'object', properties: { city: { type: 'string' } } } }],
    tool_choice: { type: 'tool', name: 'get_weather' },
    messages: [
      { role: 'user', content: [{ type: 'text', text: '你好' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] },
      { role: 'assistant', content: [{ type: 'text', text: '好的' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '晴 25 度' }] },
    ],
  });
  assert.equal(req.model, 'deepseek-v4.1-flash');
  assert.equal(req.messages[0].role, 'system');
  assert.equal(req.messages[0].content, '你是助手');
  assert.equal(req.messages[1].role, 'user');
  assert.ok(Array.isArray(req.messages[1].content), '带图片时 content 为 part 数组');
  assert.equal(req.messages[1].content[0].type, 'text');
  assert.equal(req.messages[1].content[1].type, 'image_url');
  assert.equal(req.messages[1].content[1].image_url.url, 'data:image/png;base64,AAAA');
  assert.equal(req.messages[2].role, 'assistant');
  assert.deepEqual(req.messages[3], { role: 'tool', tool_call_id: 'toolu_1', content: '晴 25 度' });
  assert.equal(req.tools[0].function.name, 'get_weather');
  assert.deepEqual(req.tool_choice, { type: 'function', function: { name: 'get_weather' } });
});

test('OpenAI 响应转换为 Anthropic Message：文本、思考、工具调用与 usage', () => {
  const msg = openAiToAnthropicMessage({
    id: 'chatcmpl-1', model: 'x',
    choices: [{ index: 0, message: { role: 'assistant', content: '你好', reasoning_content: '想一想', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'f', arguments: '{"a":1}' } }] }, finish_reason: 'tool_calls' }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  }, 'deepseek-v4.1-flash');
  assert.equal(msg.type, 'message');
  assert.equal(msg.role, 'assistant');
  assert.equal(msg.model, 'deepseek-v4.1-flash');
  assert.equal(msg.stop_reason, 'tool_use');
  assert.deepEqual(msg.content[0], { type: 'thinking', thinking: '想一想' });
  assert.deepEqual(msg.content[1], { type: 'text', text: '你好' });
  assert.equal(msg.content[2].type, 'tool_use');
  assert.equal(msg.content[2].name, 'f');
  assert.deepEqual(msg.content[2].input, { a: 1 });
  assert.equal(msg.usage.input_tokens, 10);
  assert.equal(msg.usage.output_tokens, 5);
});

test('Anthropic SSE 流式转换：文本增量、结束事件与 usage', () => {
  const w = createAnthropicStreamWriter('m');
  w.pushChunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '你' } }] });
  w.pushChunk({ choices: [{ index: 0, delta: { content: '好' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
  const sse = w.finish();
  assert.match(sse, /event: message_start/);
  assert.match(sse, /"type":"text_delta","text":"你"/);
  assert.match(sse, /"type":"text_delta","text":"好"/);
  assert.match(sse, /event: message_delta/);
  assert.match(sse, /"stop_reason":"end_turn"/);
  assert.match(sse, /event: message_stop/);
  assert.deepEqual(w.usage, { input: 3, output: 2 });
});

test('SSE 文本兜底转换为 Anthropic Message', () => {
  const sse = `data: {"choices":[{"index":0,"delta":{"content":"嗨"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\ndata: [DONE]\n\n`;
  const msg = openAiToAnthropicMessageFromSse(sse, 'm');
  assert.equal(msg.content[0].text, '嗨');
  assert.equal(msg.usage.input_tokens, 2);
});

test('网关 /v1/messages：固定供应商名、Anthropic 非流式与流式响应、错误体', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anth-gateway-'));
  const service = new PlatformService({
    dataDir: path.join(root, 'data'), credDir: path.join(root, 'credentials'),
    credentials: { listCredentials: () => [{ platform: 'WorkBuddy', account: 'wb', accountId: 'wb', file: 'wb.json' }] },
    requestTimeoutMs: 2000, modelsTimeoutMs: 2000,
  });
  t.after(() => { service.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const upstream = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'upstream-test-model', object: 'model', owned_by: PROVIDER_NAME }] }));
    }
    let body = ''; for await (const c of req) body += c;
    const parsed = JSON.parse(body || '{}');
    if (parsed.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: '流式' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { content: '答案' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2 } })}\n\n`);
      res.write('data: [DONE]\n\n'); res.end();
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'c2', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '非流式答案' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 } }));
    }
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  t.after(() => upstream.close());
  service.createUpstream({ name: 'up', provider: 'local', baseUrl: `http://127.0.0.1:${upstream.address().port}`, apiKey: 'k', status: 'healthy' });
  const key = service.createVirtualKey({ name: 'ak', scopes: ['relay'] });
  const gateway = http.createServer((req, res) => { void service.handleRelay(req, res, null, req.url); });
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  t.after(() => gateway.close());
  const base = `http://127.0.0.1:${gateway.address().port}`;
  // 没有暴露目录模型时 /v1/models 走健康上游透传；上游返回的模型 owned_by 保持供应商名
  const models = await fetch(`${base}/v1/models`, { headers: { 'x-api-key': key.secret } });
  const modelJson = await models.json();
  assert.equal(models.status, 200);
  assert.ok(modelJson.data.every(m => m.owned_by === PROVIDER_NAME), 'owned_by 使用固定供应商名');
  assert.equal(PROVIDER_NAME, 'Credit Atlas');
  // 非流式 Anthropic
  const r1 = await fetch(`${base}/v1/messages`, { method: 'POST', headers: { 'x-api-key': key.secret, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: 'upstream-test-model', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }) });
  const j1 = await r1.json();
  assert.equal(r1.status, 200, JSON.stringify(j1));
  assert.equal(j1.type, 'message');
  assert.equal(j1.content[0].text, '非流式答案');
  assert.equal(j1.usage.input_tokens, 5);
  // 流式 Anthropic
  const r2 = await fetch(`${base}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'upstream-test-model', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'hi' }] }) });
  const t2 = await r2.text();
  assert.equal(r2.status, 200);
  assert.match(t2, /event: message_start/);
  assert.match(t2, /"text":"流式"/);
  assert.match(t2, /"text":"答案"/);
  assert.match(t2, /event: message_stop/);
  // 统计 token 接口测试
  const r3 = await fetch(`${base}/v1/messages/count_tokens`, { method: 'POST', headers: { 'x-api-key': key.secret, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }) });
  const j3 = await r3.json();
  assert.ok(j3.input_tokens > 0);
  // 错误体为 Anthropic 形状
  const r4 = await fetch(`${base}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'upstream-test-model', messages: [] }) });
  const j4 = await r4.json();
  assert.equal(r4.status, 401, JSON.stringify(j4));
  assert.equal(j4.type, 'error');
});

test('手动导入/删除账号：WorkBuddy 与 Trae 均写入凭据目录并立即出现在账号池', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-import-'));
  const oldDir = process.env.CRED_DIR;
  process.env.CRED_DIR = path.join(root, 'credentials');
  t.after(() => { if (oldDir === undefined) delete process.env.CRED_DIR; else process.env.CRED_DIR = oldDir; fs.rmSync(root, { recursive: true, force: true }); });
  const wb = await creds.importCredential({ platform: 'WorkBuddy', account: '测试WB', accountId: 'uid-wb-1', accessToken: 'tok-wb' });
  assert.equal(wb.ok, true);
  const tr = await creds.importCredential({ platform: 'Trae', account: '测试Trae', accountId: 'uid-tr-1', accessToken: 'tok-tr', refreshToken: 'rt-tr' });
  assert.equal(tr.ok, true);
  const listed = creds.listCredentials();
  assert.equal(listed.filter(x => x.platform === 'WorkBuddy' && x.account === '测试WB').length, 1);
  assert.equal(listed.filter(x => x.platform === 'Trae' && x.account === '测试Trae').length, 1);
  // 用新的凭据目录创建 PlatformService，账号池应立即有 2 个账号
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: process.env.CRED_DIR, credentials: creds });
  t.after(() => service.close());
  const accounts = service.listAccounts();
  assert.equal(accounts.length, 2);
  assert.deepEqual(accounts.map(a => a.platform).sort(), ['Trae', 'WorkBuddy']);
  // 删除 Trae 账号
  const trae = accounts.find(a => a.platform === 'Trae');
  const del = await service.deleteAccount(trae.id);
  assert.equal(del.ok, true);
  assert.equal(service.listAccounts().length, 1);
  assert.equal(creds.listCredentials().filter(x => x.platform === 'Trae' && x.account === '测试Trae').length, 0);
  // 删除 WorkBuddy 账号
  const wbAcc = service.listAccounts()[0];
  const del2 = await service.deleteAccount(wbAcc.id);
  assert.equal(del2.ok, true);
  assert.equal(service.listAccounts().length, 0);
});

test('账号续期：无 refreshToken 的账号给出明确失败原因，带 refreshToken 的账号可刷新成功', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renew-'));
  const oldDir = process.env.CRED_DIR;
  process.env.CRED_DIR = path.join(root, 'cred');
  t.after(() => { if (oldDir === undefined) delete process.env.CRED_DIR; else process.env.CRED_DIR = oldDir; fs.rmSync(root, { recursive: true, force: true }); });
  await creds.importCredential({ platform: 'Trae', account: '无刷新令牌', accessToken: 'tok-old', accountId: 'uid-1' });
  // 起假 Trae 刷新上游，验证带 refreshToken 的账号可续期
  const upstream = http.createServer(async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ Result: { Token: 'tok-new', RefreshToken: 'rt-new', TokenExpireAt: Date.now() + 86400000 } }));
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  t.after(() => upstream.close());
  await creds.importCredential({ platform: 'Trae', account: '有刷新令牌', accessToken: 'tok-a', refreshToken: 'rt-a', accountId: 'uid-2', host: `http://127.0.0.1:${upstream.address().port}` });
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: process.env.CRED_DIR, credentials: creds, refreshAllCredentials });
  t.after(() => service.close());
  const accounts = service.listAccounts();
  const noRefresh = accounts.find(a => a.account === '无刷新令牌');
  const withRefresh = accounts.find(a => a.account === '有刷新令牌');
  // 没有 refreshToken 的账号：明确报错，不返回 ok
  const r1 = await service.refreshAccount(noRefresh.id);
  assert.equal(r1.ok, false);
  assert.match(r1.error, /refreshToken|续期/);
  // 有 refreshToken 的账号：刷新后 accessToken 更新
  const r2 = await service.refreshAccount(withRefresh.id);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  const pool = JSON.parse(fs.readFileSync(path.join(process.env.CRED_DIR, '.trae-auth.cn.json'), 'utf8'));
  const stored = pool.credentials.find(c => c.accountName === '有刷新令牌');
  assert.equal(stored.accessToken, 'tok-new', '刷新后的 token 应写回凭据文件');
  assert.equal(stored.refreshToken, 'rt-new', '轮换后的 refreshToken 应写回凭据文件');
});

test('控制台手动账号管理路由：POST import / POST :id/renew / DELETE :id 可达', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-api-'));
  const oldDir = process.env.CRED_DIR;
  process.env.CRED_DIR = path.join(root, 'cred');
  t.after(() => { if (oldDir === undefined) delete process.env.CRED_DIR; else process.env.CRED_DIR = oldDir; fs.rmSync(root, { recursive: true, force: true }); });
  const { handlePlatformApi } = await import('./platform-api.js');
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: process.env.CRED_DIR, credentials: creds, refreshAllCredentials });
  t.after(() => service.close());
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let raw = ''; for await (const c of req) raw += c;
    const handled = await handlePlatformApi({ req, res, url, platform: service, body: async () => raw ? JSON.parse(raw) : {}, canWrite: () => true, actor: 'test', audit: () => {} });
    if (!handled) { res.writeHead(404); res.end('{}'); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const imp = await fetch(`${base}/api/platform/accounts/import`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ platform: 'WorkBuddy', account: '路由测试', accountId: 'uid-api-1', accessToken: 'tok-x' }) });
  const impJ = await imp.json();
  assert.equal(imp.status, 200, JSON.stringify(impJ));
  assert.equal(impJ.ok, true);
  const id = impJ.account.id;
  assert.ok(service.listAccounts().some(a => a.id === id));
  // 无 refreshToken 续期返回 409 与明确原因
  const ren = await fetch(`${base}/api/platform/accounts/${encodeURIComponent(id)}/renew`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const renJ = await ren.json();
  assert.equal(ren.status, 409);
  assert.equal(renJ.ok, false);
  assert.match(renJ.error, /refreshToken|续期/);
  // 删除返回 200，账号与凭据一起移除
  const del = await fetch(`${base}/api/platform/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const delJ = await del.json();
  assert.equal(del.status, 200, JSON.stringify(delJ));
  assert.equal(delJ.ok, true);
  assert.equal(service.listAccounts().some(a => a.id === id), false);
});

test('可续期判定：refresh token 被吊销后 refreshable=false，重新授权导入新凭据后恢复为 true', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'revoked-'));
  const oldDir = process.env.CRED_DIR;
  process.env.CRED_DIR = path.join(root, 'cred');
  t.after(() => { if (oldDir === undefined) delete process.env.CRED_DIR; else process.env.CRED_DIR = oldDir; fs.rmSync(root, { recursive: true, force: true }); });
  // 造一个 WorkBuddy vault：有效 token + 已被吊销的 refreshToken
  fs.mkdirSync(path.join(process.env.CRED_DIR, 'workbuddy-vault/cn'), { recursive: true });
  fs.writeFileSync(path.join(process.env.CRED_DIR, 'workbuddy-vault/cn/uid-rev.json'), JSON.stringify({
    version: 1, accountId: 'uid-rev', account: { uid: 'uid-rev', nickname: '吊销号' },
    auth: { accessToken: 'tok-live', refreshToken: 'rt-dead', domain: 'www.codebuddy.cn', expiresAt: Math.floor(Date.now() / 1000) + 3600 },
  }));
  // 假 WorkBuddy 刷新端点：返回 refresh token revoked
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/v2/plugin/auth/token/refresh')) {
      return new Response(JSON.stringify({ code: 12153, msg: '12153:refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)' }), { status: 401, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(url, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: process.env.CRED_DIR, credentials: creds, refreshAllCredentials });
  t.after(() => service.close());
  const before = service.listAccounts().find(a => a.account === '吊销号');
  assert.equal(before.refreshable, true, '仅按字段存在时初始为 true');
  // 强制刷新 → 平台返回 revoked → 标记吊销
  const r = await service.refreshAccount(before.id);
  assert.equal(r.ok, false);
  const after = service.listAccounts().find(a => a.account === '吊销号');
  assert.equal(after.refreshable, false, 'refresh token 被吊销后不再计为可续期');
  assert.equal(after.refreshRevoked, true);
  assert.equal(after.refreshRevokedAt !== undefined, true);
  const vault = JSON.parse(fs.readFileSync(path.join(process.env.CRED_DIR, 'workbuddy-vault/cn/uid-rev.json'), 'utf8'));
  assert.equal(vault.auth.refreshRevoked, true, '吊销标记写回凭据文件');
  // 重新授权导入新凭据 → 清除吊销标记、可续期恢复
  const imp = await service.importAccount({ platform: 'WorkBuddy', account: '吊销号', accountId: 'uid-rev', accessToken: 'tok-new', refreshToken: 'rt-new', expiresAtMs: Date.now() + 86400000, domain: 'www.codebuddy.cn' });
  assert.equal(imp.ok, true, JSON.stringify(imp));
  const fresh = service.listAccounts().find(a => a.account === '吊销号');
  assert.equal(fresh.refreshable, true, '重新授权写入新 refreshToken 后恢复可续期');
  assert.equal(fresh.refreshRevoked, undefined);
  const vault2 = JSON.parse(fs.readFileSync(path.join(process.env.CRED_DIR, 'workbuddy-vault/cn/uid-rev.json'), 'utf8'));
  assert.equal(vault2.auth.refreshRevoked, undefined, '导入新凭据清除吊销标记');
});
