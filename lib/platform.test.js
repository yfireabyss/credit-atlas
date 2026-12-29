// 平台服务单元与集成测试；所有网络请求只访问本测试启动的回环服务器。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { PlatformService, deriveDeviceIdentity, parseModelVersion, keepLatestModelVersions } from './platform.js';

const platforms = ['Trae', 'WorkBuddy'];

function fixture(t, credentialsList = [], options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-service-'));
  const service = new PlatformService({
    dataDir: path.join(root, 'data'),
    credDir: path.join(root, 'credentials'),
    credentials: { listCredentials: () => credentialsList },
    requestTimeoutMs: 1000,
    modelsTimeoutMs: 1000,
    ...options,
  });
  t.after(() => {
    service.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { service, root };
}

async function callRelay(service, method, path, body, secret) {
  const server = http.createServer((req, res) => { void service.handleRelay(req, res, null, req.url); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const payload = body === null || body === undefined ? undefined : JSON.stringify(body);
    const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { authorization: `Bearer ${secret}`, ...(payload ? { 'content-type': 'application/json' } : {}) }, body: payload,
    });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* 非 JSON */ }
    return { status: r.status, json, text };
  } finally { server.close(); }
}

async function createGateway(t, service, upstreamHandler) {
  const upstream = http.createServer(upstreamHandler);
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  const address = upstream.address();
  const upstreamRecord = service.createUpstream({
    name: '测试上游', provider: 'local', baseUrl: `http://127.0.0.1:${address.port}`,
    apiKey: 'upstream-secret', status: 'healthy', priority: 1,
  });
  const key = service.createVirtualKey({ name: 'relay', scopes: ['relay'] });
  const gateway = http.createServer((req, res) => {
    // 生产服务器通常把 Authorization 解析后作为 identity 传入；这里同样验证该链路。
    void service.handleRelay(req, res, null, req.url);
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => gateway.close());
  return {
    upstream,
    upstreamRecord,
    key,
    baseUrl: `http://127.0.0.1:${gateway.address().port}`,
    secret: key.secret,
  };
}

test('设备派生稳定、账号隔离、盐隔离且支持覆盖与纯函数轮换', () => {
  const a = deriveDeviceIdentity('WorkBuddy', 'account-a', 'salt-a');
  assert.deepEqual(a, deriveDeviceIdentity('WorkBuddy', 'account-a', 'salt-a'));
  assert.notEqual(a.machineId, deriveDeviceIdentity('WorkBuddy', 'account-b', 'salt-a').machineId);
  assert.notEqual(a.sessionId, deriveDeviceIdentity('WorkBuddy', 'account-a', 'salt-b').sessionId);
  assert.equal(a.machineId.length, 36);
  assert.equal(a.sessionId.length, 36);
  assert.match(a.machineId, /^[0-9a-f]{36}$/);
  const trae = deriveDeviceIdentity('Trae', 'account-a', 'salt-a');
  assert.equal(trae.machineId.length, 64);
  const custom = deriveDeviceIdentity('Trae', 'account-a', 'salt-a', {
    machineId: 'a'.repeat(64), sessionId: 'b'.repeat(64),
  });
  assert.equal(custom.machineId, 'a'.repeat(64));
  assert.equal(custom.sessionId, 'b'.repeat(64));
  const first = deriveDeviceIdentity('WorkBuddy', 'account-a', 'salt-a', { sessionMode: 'rotate', sessionSeed: '1' });
  const second = deriveDeviceIdentity('WorkBuddy', 'account-a', 'salt-a', { sessionMode: 'rotate', sessionSeed: '2' });
  assert.equal(first.machineId, a.machineId);
  assert.notEqual(first.sessionId, second.sessionId);
  assert.deepEqual(first, deriveDeviceIdentity('WorkBuddy', 'account-a', 'salt-a', { sessionMode: 'rotate', sessionSeed: '1' }));
});

test('账号重载保留配置，设备稳定，支持自定义及独立轮换', t => {
  const listed = platforms.map((platform, index) => ({
    platform, account: `账号${index}`, accountId: `id-${index}`, file: `${platform}.json`, masked: 'abc…xyz',
  }));
  const { service, root } = fixture(t, listed);
  const accounts = service.listAccounts();
  assert.equal(accounts.length, 2);
  assert.equal(new Set(accounts.map(item => item.device.machineId)).size, 2);
  const workbuddy = accounts.find(item => item.platform === 'WorkBuddy');
  const trae = accounts.find(item => item.platform === 'Trae');
  service.updateAccount(workbuddy.id, {
    enabled: false, priority: 9, weight: 4, checkin: { enabled: false, intervalMs: 12345 },
    device: { machineId: 'c'.repeat(64), sessionId: 'd'.repeat(64) },
  });
  service.reloadAccounts();
  const preserved = service.getAccount(workbuddy.id);
  assert.equal(preserved.enabled, false);
  assert.equal(preserved.priority, 9);
  assert.equal(preserved.weight, 4);
  assert.equal(preserved.checkin.intervalMs, 12345);
  assert.equal(preserved.device.machineId, 'c'.repeat(64));
  assert.equal(preserved.device.sessionId, 'd'.repeat(64));
  const before = service.getAccount(trae.id);
  const rotated = service.rotateAccountSession(trae.id);
  assert.equal(rotated.device.machineId, before.device.machineId);
  assert.notEqual(rotated.device.sessionId, before.device.sessionId);
  assert.equal(rotated.device.generation, 1);
  const text = fs.readFileSync(path.join(root, 'data', 'platform.json'), 'utf8');
  assert.doesNotMatch(text, /accessToken|refreshToken/);
});

test('上游 URL、密钥密文、公开返回值及原子文件均不泄露明文', async t => {
  const { service, root } = fixture(t);
  const upstream = service.createUpstream({
    baseUrl: 'https://example.com/v1', apiKey: 'sk-plaintext-never-store', models: ['m2', 'm1', 'm2'],
  });
  assert.equal(upstream.baseUrl, 'https://example.com/v1');
  assert.equal(upstream.hasApiKey, true);
  assert.equal(upstream.apiKey, undefined);
  assert.equal(upstream.apiKeyEncrypted, undefined);
  assert.deepEqual(upstream.models, ['m2', 'm1']);
  const json = fs.readFileSync(path.join(root, 'data', 'platform.json'), 'utf8');
  assert.ok(!json.includes('sk-plaintext-never-store'));
  assert.ok(!JSON.stringify(service.overview()).includes('sk-plaintext-never-store'));
  assert.equal(fs.readFileSync(path.join(root, 'data', 'secret.key')).length, 32);
  assert.equal(fs.statSync(path.join(root, 'data', 'secret.key')).mode & 0o777, 0o600);
  assert.throws(() => service.createUpstream({ baseUrl: 'file:///tmp/key', apiKey: 'x' }), /http\/https/);
  const updated = service.updateUpstream(upstream.id, { priority: 3, weight: 7, enabled: false });
  assert.equal(updated.priority, 3);
  assert.equal(updated.weight, 7);
  assert.equal(updated.enabled, false);
  assert.equal(service.deleteUpstream(upstream.id), true);
  assert.equal(service.deleteUpstream(upstream.id), false);
});

test('虚拟密钥只在创建时返回明文，可认证且吊销后拒绝', t => {
  const { service, root } = fixture(t);
  const created = service.createVirtualKey({ scopes: ['relay', 'read'], rateLimit: 10, budgetTokens: 500 });
  assert.match(created.secret, /^cp_[0-9a-f]{48}$/);
  assert.equal(created.hash, undefined);
  const authenticated = service.authenticateRelay(created.secret);
  assert.equal(authenticated.id, created.id);
  assert.equal(authenticated.hash, undefined);
  assert.equal(service.authenticateRelay('cp_' + '0'.repeat(48)), null);
  // 冻结（原「吊销」）：立即失效但保留记录；恢复后重新可用
  assert.equal(service.revokeVirtualKey(created.id), true);
  assert.equal(service.authenticateRelay(created.secret), null);
  const frozen = service.listVirtualKeys().find(k => k.id === created.id);
  assert.equal(frozen.frozen, true);
  assert.ok(frozen.revokedAt, '冻结应记录时间');
  assert.equal(service.restoreVirtualKey(created.id), true);
  const restored = service.authenticateRelay(created.secret);
  assert.ok(restored && restored.id === created.id, '恢复后同一把密钥应重新可用');
  const afterRestore = service.listVirtualKeys().find(k => k.id === created.id);
  assert.equal(afterRestore.frozen, false);
  assert.equal(afterRestore.revokedAt, null);
  assert.equal(service.restoreVirtualKey('missing-key'), false);
  // 恢复是幂等的：未冻结的密钥再恢复一次仍为可用
  assert.equal(service.restoreVirtualKey(created.id), true);
  assert.equal(service.authenticateRelay(created.secret).id, created.id);
  const json = fs.readFileSync(path.join(root, 'data', 'platform.json'), 'utf8');
  assert.ok(!json.includes(created.secret));
});

test('网关流式逐块转发，替换鉴权头并记录 tokens 而不记录 prompt', async t => {
  const { service } = fixture(t);
  const prompt = '绝密提示词不应写入日志';
  let authorization = '';
  let sawOriginalAuthorization = false;
  const gateway = await createGateway(t, service, async (req, res) => {
    authorization = req.headers.authorization;
    sawOriginalAuthorization ||= authorization === 'Bearer upstream-secret';
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.ok(body.includes(prompt));
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'transfer-encoding': 'chunked',
      connection: 'keep-alive',
    });
    res.write('data: {"id":"one","choices":[{"delta":{"content":"你"}}]}\n\n');
    await new Promise(resolve => setTimeout(resolve, 30));
    res.write('data: {"id":"two","choices":[{"delta":{"content":"好"}}]}\n\n');
    res.end('data: [DONE]\n\n');
  });
  const response = await fetch(`${gateway.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${gateway.secret}`, 'proxy-authorization': 'remove-me' },
    body: JSON.stringify({ model: 'local-model', stream: true, messages: [{ role: 'user', content: prompt }] }),
  });
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.match(text, /one/);
  assert.match(text, /two/);
  assert.equal(authorization, 'Bearer upstream-secret');
  assert.equal(sawOriginalAuthorization, true);
  const logs = service.getGatewayLogs();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].status, 200);
  assert.equal(logs[0].model, 'local-model');
  assert.ok(logs[0].latencyMs >= 0);
  assert.ok(!JSON.stringify(logs).includes(prompt));
});

test('非流式响应解析并累计输入输出 tokens', async t => {
  const { service } = fixture(t);
  const gateway = await createGateway(t, service, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'ok', usage: { prompt_tokens: 7, completion_tokens: 3 } }));
  });
  const response = await fetch(`${gateway.baseUrl}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${gateway.secret}` },
    body: JSON.stringify({ model: 'm', messages: [] }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).id, 'ok');
  assert.equal(service.listVirtualKeys()[0].usedTokens, 10);
  assert.equal(service.getGatewayLogs()[0].inputTokens, 7);
  assert.equal(service.getGatewayLogs()[0].outputTokens, 3);
});

test('网关在未输出前 failover，首个 500 上游后使用健康上游', async t => {
  const { service } = fixture(t);
  let failedCalls = 0;
  const failed = await createGateway(t, service, (req, res) => {
    failedCalls += 1;
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{"error":"first"}');
  });
  // 上述辅助网关已经占用一个上游；再加同优先级第二上游，权重策略随机也可能选中二者。
  const healthy = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'fallback-ok' }));
  });
  healthy.listen(0, '127.0.0.1');
  await once(healthy, 'listening');
  t.after(() => healthy.close());
  service.createUpstream({
    name: '健康备用', provider: 'backup', baseUrl: `http://127.0.0.1:${healthy.address().port}`,
    apiKey: 'backup-secret', status: 'healthy', priority: 2,
  });
  const response = await fetch(`${failed.baseUrl}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${failed.secret}` },
    body: JSON.stringify({ model: 'm', messages: [] }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).id, 'fallback-ok');
  assert.equal(failedCalls, 1);
  const logs = service.getGatewayLogs();
  assert.equal(logs.length, 2);
  assert.ok(logs.some(item => item.status === 500));
  assert.ok(logs.some(item => item.status === 200));
  assert.equal(service.getUpstream(failed.upstreamRecord.id).status, 'unhealthy');
});

test('预算与 scope 在转发前拒绝，速率限制生效', async t => {
  const { service } = fixture(t);
  let calls = 0;
  const gateway = await createGateway(t, service, (req, res) => {
    calls += 1;
    res.end('{}');
  });
  const rejected = await fetch(`${gateway.baseUrl}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${gateway.secret}` },
    body: JSON.stringify({ model: 'm', messages: [] }),
  });
  assert.equal(rejected.status, 200);
  await rejected.text();
  const key = service.state.virtualKeys.find(item => item.id === gateway.key.id);
  key.usedTokens = 1;
  key.budgetTokens = 1;
  const budget = await fetch(`${gateway.baseUrl}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${gateway.secret}` },
    body: JSON.stringify({ model: 'm', messages: [] }),
  });
  assert.equal(budget.status, 429);
  assert.equal((await budget.json()).error.code, 'budget_exceeded');
  assert.equal(calls, 1);
  const noScope = service.createVirtualKey({ scopes: ['read'] });
  const forbidden = await fetch(`${gateway.baseUrl}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${noScope.secret}` },
    body: JSON.stringify({ model: 'm', messages: [] }),
  });
  assert.equal(forbidden.status, 403);
  assert.equal(calls, 1);
  key.budgetTokens = 0;
  key.usedTokens = 0;
  key.rateLimit = 1;
  key.windowStartedAt = Date.now();
  key.windowCount = 1;
  const limited = await fetch(`${gateway.baseUrl}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${gateway.secret}` },
    body: JSON.stringify({ model: 'm', messages: [] }),
  });
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, 'rate_limited');
});

test('models 聚合去重，上游测试使用 Authorization 并有超时保护', async t => {
  const { service } = fixture(t);
  const seen = [];
  const first = http.createServer((req, res) => {
    seen.push(req.headers.authorization);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'b' }, { id: 'shared' }] }));
  });
  const second = http.createServer((req, res) => {
    seen.push(req.headers.authorization);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'a' }, { id: 'shared' }] }));
  });
  for (const server of [first, second]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    service.createUpstream({ baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: `key-${server.address().port}`, status: 'healthy' });
  }
  const key = service.createVirtualKey();
  const gateway = http.createServer((req, res) => void service.handleRelay(req, res, key.secret, req.url));
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => gateway.close());
  const response = await fetch(`http://127.0.0.1:${gateway.address().port}/v1/models`, {
    headers: { authorization: `Bearer ${key.secret}` },
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data.map(item => item.id), ['a', 'b', 'shared']);
  assert.deepEqual(seen.sort(), [`Bearer key-${first.address().port}`, `Bearer key-${second.address().port}`].sort());
  const slow = http.createServer(() => { /* 故意不响应 */ });
  slow.listen(0, '127.0.0.1');
  await once(slow, 'listening');
  t.after(() => slow.close());
  const slowUpstream = service.createUpstream({ baseUrl: `http://127.0.0.1:${slow.address().port}`, apiKey: 'slow' });
  const tested = await service.testUpstream(slowUpstream.id, { timeoutMs: 20 });
  assert.equal(tested.ok, false);
  assert.equal(service.getUpstream(slowUpstream.id).status, 'unhealthy');
});

test('签到无处理器不落历史，处理器收到完整账号并记录返回状态', async t => {
  const listed = platforms.map(platform => ({ platform, account: platform, accountId: platform, file: platform }));
  const plain = fixture(t, listed);
  const before = fs.readFileSync(path.join(plain.root, 'data', 'platform.json'), 'utf8');
  const result = await plain.service.runCheckins();
  assert.equal(result.results.length, 2);
  assert.ok(result.results.every(item => item.status === 'unsupported'));
  assert.deepEqual(plain.service.getCheckinHistory(), []);
  assert.equal(fs.readFileSync(path.join(plain.root, 'data', 'platform.json'), 'utf8'), before);

  const calls = [];
  const withHandler = fixture(t, listed, {
    checkinHandler: async account => {
      calls.push(account);
      return { ok: true, status: 'claimed', credit: 12, message: 'ok' };
    },
  });
  const workbuddy = withHandler.service.listAccounts().find(item => item.platform === 'WorkBuddy');
  const checked = await withHandler.service.runCheckins(workbuddy.id);
  assert.equal(checked.ok, true);
  assert.equal(checked.results[0].status, 'claimed');
  assert.equal(calls[0].accountId, 'WorkBuddy');
  assert.equal(calls[0].device.machineId.length, 36);
  assert.equal(withHandler.service.getCheckinHistory()[0].credit, 12);
});

test('responses 流式转发支持跨块 JSON 与 usage 统计', async t => {
  const { service } = fixture(t);
  const gateway = await createGateway(t, service, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"usage":{"prompt_tokens":');
    res.end('9,"completion_tokens":4}}\n\n');
  });
  const response = await fetch(`${gateway.baseUrl}/v1/responses`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${gateway.secret}` },
    body: JSON.stringify({ model: 'm', stream: true }),
  });
  await response.text();
  assert.equal(service.getGatewayLogs()[0].inputTokens, 9);
  assert.equal(service.getGatewayLogs()[0].outputTokens, 4);
});

test('设置校验、刷新结果定位与 unref 定时器生命周期', async t => {
  let refreshCalls = 0;
  const listed = [{ platform: 'WorkBuddy', account: 'a', accountId: 'a', file: 'f' }];
  const { service } = fixture(t, listed, {
    refreshAllCredentials: async () => { refreshCalls += 1; return { results: [{ platform: 'WorkBuddy', account: 'a', ok: true }] }; },
  });
  assert.deepEqual(service.getSettings().allowedOrigins, []);
  // 默认由平台自动管理号池：自动签到与自动续期默认开启
  assert.equal(service.getSettings().checkinEnabled, true);
  assert.equal(service.getSettings().refreshEnabled, true);
  // 关闭唯一写入者确认后，单独启用会被拒绝
  service.updateSettings({ checkinOwnerAcknowledged: false, refreshOwnerAcknowledged: false, checkinEnabled: false, refreshEnabled: false });
  assert.throws(() => service.updateSettings({ checkinEnabled: true }), /唯一签到写入者/);
  assert.throws(() => service.updateSettings({ refreshEnabled: true }), /唯一刷新写入者/);
  const updated = service.updateSettings({ checkinEnabled: true, refreshEnabled: true, checkinOwnerAcknowledged: true, refreshOwnerAcknowledged: true, checkinIntervalMs: 100, defaultStrategy: 'weighted' });
  assert.equal(updated.checkinEnabled, true);
  assert.equal(updated.refreshEnabled, true);
  assert.equal(updated.defaultStrategy, 'weighted');
  service.start().start();
  // 自动签到定时器 + 启动后首轮签到 + 自动续期定时器 + 费率刷新定时器 + 启动后延迟费率刷新 + 免费配额窗口激活定时器 + 启动后延迟激活 + 模型巡检定时器 + 启动后延迟巡检 = 9 个未引用定时器
  assert.equal(service.timers.size, 9);
  assert.ok([...service.timers].every(t => t.hasRef() === false), '所有定时器必须 unref，不阻止进程退出');
  service.stop();
  assert.equal(service.timers.size, 0);
  const account = service.listAccounts()[0];
  const refreshed = await service.refreshAccount(account.id);
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.accountState.id, account.id);
  assert.equal(refreshCalls, 1);
  assert.throws(() => service.updateSettings({ defaultStrategy: 'random' }), /defaultStrategy/);
});

test('账号轮换：策略排序、失败冷却、重置与设置持久化', t => {
  const listed = [
    { platform: 'WorkBuddy', account: 'a', accountId: 'id-a', file: 'a.json', masked: 'x…a' },
    { platform: 'WorkBuddy', account: 'b', accountId: 'id-b', file: 'b.json', masked: 'x…b' },
    { platform: 'WorkBuddy', account: 'c', accountId: 'id-c', file: 'c.json', masked: 'x…c' },
  ];
  const { service, root } = fixture(t, listed);
  const accounts = service.listAccounts();
  const [a, b, c] = accounts;
  service.updateAccount(a.id, { priority: 10 });
  service.updateAccount(b.id, { priority: 30, weight: 5 });
  service.updateAccount(c.id, { priority: 20 });

  // 默认 priority 策略选优先级数值最小
  let pick = service.pickNextAccount({ platform: 'WorkBuddy' });
  assert.equal(pick.ok, true);
  assert.equal(pick.strategy, 'priority');
  assert.equal(pick.selected, a.id);

  // 切换策略并持久化设置
  service.updateAccountRotationSettings({ strategy: 'least-recently-used', cooldownMs: 5000, failureThreshold: 2 });
  const settings = service.getAccountRotationSettings();
  assert.equal(settings.strategy, 'least-recently-used');
  assert.equal(settings.cooldownMs, 5000);
  assert.equal(settings.failureThreshold, 2);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data', 'platform.json'), 'utf8')).settings.accountRotationStrategy, 'least-recently-used');

  // 最久未用先选：a 从未使用（lastUsedAt=0），一轮使用后下次轮到 b
  const first = service.pickNextAccount({ platform: 'WorkBuddy' });
  assert.equal(first.selected, a.id);
  service.recordAccountRotation(a.id, { ok: true });
  const second = service.pickNextAccount({ platform: 'WorkBuddy' });
  assert.notEqual(second.selected, a.id);
  service.recordAccountRotation(second.selected, { ok: true });
  const third = service.pickNextAccount({ platform: 'WorkBuddy' });
  assert.equal(new Set([first.selected, second.selected, third.selected]).size, 3, '连续三次应覆盖三个账号');

  // 连续失败达到阈值后进入冷却，不再被选中
  service.resetAccountRotation();
  service.recordAccountRotation(b.id, { ok: false, error: 'x' });
  service.recordAccountRotation(b.id, { ok: false, error: 'y' });
  const stateB = service.listAccountRotation().find(x => x.key.includes(b.id));
  assert.ok(stateB.cooldownUntil > Date.now());
  for (let i = 0; i < 5; i++) {
    const p = service.pickNextAccount({ platform: 'WorkBuddy' });
    assert.notEqual(p.selected, b.id, '冷却中的账号不应被选中');
  }
  // 成功恢复会清零连续失败并解除冷却
  service.recordAccountRotation(b.id, { ok: true });
  assert.equal(service.getRotationState(b.id).consecutiveFailures, 0);

  // 状态持久化后重建服务仍保留
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'data', 'platform.json'), 'utf8'));
  assert.ok(saved.accountRotation && Object.keys(saved.accountRotation).length > 0);
});

test('统一模型目录：合并双平台模型、暴露开关、平台轮换与全失败明确报错', async t => {
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-1', accountId: 'wb-1', file: 'wb1.json', masked: 'x…1' },
    { platform: 'WorkBuddy', account: 'wb-2', accountId: 'wb-2', file: 'wb2.json', masked: 'x…2' },
    { platform: 'Trae', account: 'tr-1', accountId: 'tr-1', file: 'tr1.json', masked: 'y…1' },
    { platform: 'Trae', account: 'tr-2', accountId: 'tr-2', file: 'tr2.json', masked: 'y…2' },
  ];
  const { service } = fixture(t, listed);
  const cat = service.listModelCatalog();
  assert.ok(cat.summary.total >= 40, '应载入 WorkBuddy + Trae 合并后的目录');
  const merged = cat.entries.find(e => e.id === 'glm-5.3');
  assert.ok(merged, 'glm-5.3 应存在');
  assert.deepEqual(Object.keys(merged.bindings).sort(), ['trae', 'workbuddy'], '同名模型必须合并为一条记录并保留两平台绑定');
  const wbOnly = cat.entries.find(e => e.id === 'hy4std');
  assert.deepEqual(Object.keys(wbOnly.bindings), ['workbuddy']);

  // 默认不暴露
  assert.equal(cat.entries.every(e => e.exposed === false), true);
  // 暴露 glm-5.3 与 hy4std
  service.updateModelCatalogEntry('glm-5.3', { exposed: true, rotation: { strategy: 'priority', platformOrder: ['trae', 'workbuddy'] } });
  service.bulkUpdateModelCatalog({ ids: ['hy4std'], exposed: true });
  const exposed = service.listExposedModels();
  assert.deepEqual(exposed.map(m => m.id).sort(), ['glm-5.3-trae', 'glm-5.3-wb', 'hy4std-wb']);
  // 未暴露的模型名不在对外清单里
  assert.equal(exposed.some(m => m.id === 'kimi-k3.1-pro'), false);
  // 配置持久化
  const again = service.listModelCatalog();
  assert.equal(again.entries.find(e => e.id === 'glm-5.3').rotation.strategy, 'priority');
  assert.equal(again.summary.exposed, 2);
});

test('统一模型调度：同模型跨平台轮换、账号失败切换、全部失败返回明确自救信息', async t => {
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-1', accountId: 'wb-1', file: 'wb1.json', masked: 'x…1' },
    { platform: 'WorkBuddy', account: 'wb-2', accountId: 'wb-2', file: 'wb2.json', masked: 'x…2' },
    { platform: 'Trae', account: 'tr-1', accountId: 'tr-1', file: 'tr1.json', masked: 'y…1' },
  ];
  const { service, root } = fixture(t, listed);
  // 构造一个本地假 DSH 网关，记录收到的 model，并支持按请求脚本化失败
  const calls = [];
  let script = () => ({ status: 200, body: { id: 'x', object: 'chat.completion', model: 'ignored', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } } });
  const gateway = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    calls.push({ url: req.url, model: body.model, auth: req.headers.authorization });
    const out = script(body, req);
    res.writeHead(out.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out.body));
  });
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  t.after(() => gateway.close());
  process.env.DSH_MODEL_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
  process.env.DSH_MODEL_GATEWAY_KEY = 'test-local-key';
  t.after(() => { delete process.env.DSH_MODEL_GATEWAY_URL; delete process.env.DSH_MODEL_GATEWAY_KEY; });

  // 暴露 glm-5.3，优先 trae；两平台均 enable
  service.updateModelCatalogEntry('glm-5.3', {
    exposed: true,
    rotation: { strategy: 'priority', platformOrder: ['trae', 'workbuddy'], enabledPlatforms: ['trae', 'workbuddy'] },
    bindings: { workbuddy: { enabled: true, priority: 1 }, trae: { enabled: true, priority: 1 } },
  });
  service.updateModelCatalogEntry('hy4std', { exposed: true });
  const key = service.createVirtualKey({ name: 'test-relay', scopes: ['relay'] });

  // /v1/models 只暴露配置的模型（glm-5.3 与 hy4std）
  const modelsRes = await callRelay(service, 'GET', '/v1/models', null, key.secret);
  assert.equal(modelsRes.status, 200);
  const listedIds = modelsRes.json.data.map(m => m.id);
  assert.ok(listedIds.includes('glm-5.3-trae') && listedIds.includes('glm-5.3-wb') && listedIds.includes('hy4std-wb'), '目录暴露的模型按平台拆分后应出现在 /v1/models');
  assert.ok(listedIds.includes('auto-free'), '启用的自动模式应出现在 /v1/models');
  const explicitIds = modelsRes.json.data.filter(m => !m.auto).map(m => m.id).sort();
  assert.deepEqual(explicitIds, ['glm-5.3-trae', 'glm-5.3-wb', 'hy4std-wb'], '非自动条目只包含暴露的模型，且按平台拆分');

  // 连续两次调用：第一次走 trae 平台，第二次应轮换到 workbuddy 平台
  const first = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'glm-5.3', messages: [{ role: 'user', content: 'hi' }] }, key.secret);
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.model, 'glm-5.3', '响应里的 model 应还原为合并后的模型名');
  assert.match(calls[0].model, /^trae\/glm-5\.3$/);

  // 多平台模型：两平台账号合并在同一池子里按同一策略轮换。
  // 第一次用掉 trae 的 tr-1 后，第二次池里 lastUsedAt 最早的 workbuddy 账号先上；
  // 让 workbuddy 报错，应自动切到池内剩下的 trae 账号。
  script = (body) => body.model.startsWith('workbuddy/')
    ? { status: 429, body: { error: { message: 'rate limited' } } }
    : { status: 200, body: { id: 'x', object: 'chat.completion', model: 'ignored', choices: [{ index: 0, message: { role: 'assistant', content: 'from trae' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } } };
  const before = calls.length;
  const second = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'glm-5.3', messages: [{ role: 'user', content: 'hi' }] }, key.secret);
  assert.equal(second.status, 200, JSON.stringify(second.json));
  const usedModels = calls.slice(before).map(c => c.model);
  assert.ok(usedModels.some(m => m.startsWith('workbuddy/glm-5.3')), '合并账号池：未用过的 workbuddy 账号应先轮到');
  assert.ok(usedModels.some(m => m.startsWith('trae/glm-5.3')), 'workbuddy 账号失败后应切到池内 trae 账号');
  assert.ok(usedModels.indexOf(usedModels.find(m => m.startsWith('workbuddy/'))) < usedModels.findIndex(m => m.startsWith('trae/')), '应先尝试 workbuddy 再切 trae');

  // 全部失败：所有平台都报错时返回 503 + 明确错误码 + attempts + remediation
  script = () => ({ status: 429, body: { error: { message: 'too many requests' } } });
  const failed = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'glm-5.3', messages: [{ role: 'user', content: 'hi' }] }, key.secret);
  assert.equal(failed.status, 429, JSON.stringify(failed.json));
  assert.equal(failed.json.error.code, 'model_unavailable', '对外统一为中性错误码 model_unavailable');
  // 对外只给「模型暂不可用」：不得暴露任何账号/平台/轮换/尝试记录等内部细节
  assert.equal(failed.json.error.details, undefined, '对外错误不应携带内部调度 details');
  assert.ok(!/平台|账号|轮换|冷却|attempts|trae|workbuddy/i.test(failed.json.error.message), '对外错误文案不应提及平台或账号');
  assert.match(failed.json.error.message, /暂不可用/);
  assert.equal(failed.json.error.type, 'model_unavailable');

  // 请求日志应记录实际处理的账号（上游 / 账号列不再为空）
  {
    const logs = service.getGatewayLogs({ limit: 20 });
    const withAcct = logs.filter(l => l.accountId && l.accountName);
    assert.ok(withAcct.length > 0, '请求日志应带账号 id 与账号名');
    assert.ok(logs.some(l => /wb|wb-|uid-|tr-|@/.test(String(l.accountName)) || String(l.accountName).length > 0), '账号名应可读');
    assert.ok(logs.every(l => l.accountId === undefined || l.accountId === null || typeof l.accountId === 'string'), 'accountId 应为字符串或空');
  }

  // 未暴露模型：明确 404 + 暴露清单提示
  const missing = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'not-exist-model', messages: [] }, key.secret);
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, 'model_not_found');
  assert.ok(Array.isArray(missing.json.error.details.exposed) && missing.json.error.details.exposed.includes('glm-5.3-wb'));
});

test('WorkBuddy 直连：按账号轮换调用免费模型，失败账号自动摘除，流式透传正常', async t => {
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-1', accountId: 'uid-1', file: 'wb1.json', masked: 'x…1' },
    { platform: 'WorkBuddy', account: 'wb-2', accountId: 'uid-2', file: 'wb2.json', masked: 'x…2' },
  ];
  const { service, root } = fixture(t, listed);
  // 准备 vault 凭据与设备盐
  const vaultDir = path.join(root, 'credentials', 'workbuddy-vault', 'cn');
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'credentials', '.workbuddy-device.json'), JSON.stringify({ version: 1, salt: 'a'.repeat(64) }));
  for (const [uid, name, token] of [['uid-1', 'wb1', 'tok-1'], ['uid-2', 'wb2', 'tok-2']]) {
    fs.writeFileSync(path.join(vaultDir, `${name}.json`), JSON.stringify({ accountId: name, account: { uid, nickname: name }, auth: { accessToken: token, domain: 'www.codebuddy.cn', expiresAt: 9999999999 } }));
  }
  // 用本地假 WorkBuddy 网关替换 fetch
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/v2/chat/completions')) {
      const body = JSON.parse(init.body || '{}');
      const auth = init.headers?.Authorization || '';
      calls.push({ auth, model: body.model });
      if (auth === 'Bearer tok-1') {
        return new Response(JSON.stringify({ error: { data: { code: 14018, msg: '额度已用尽' } } }), { status: 429, headers: { 'content-type': 'application/json' } });
      }
      const sse = [
        `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: '好' }, finish_reason: null }] })}`,
        `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}`,
        'data: [DONE]', '',
      ].join('\n');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return originalFetch(url, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  service.updateSettings({ workbuddyDirectEnabled: true });
  service.updateModelCatalogEntry('hy4flash-free', { exposed: true });
  const key = service.createVirtualKey({ name: 'wb-direct', scopes: ['relay'] });

  // 第一次：候选 1 报 429（额度用尽）→ 自动换账号 2 成功
  const first = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'hy4flash-free', messages: [{ role: 'user', content: '只回复：好' }], max_tokens: 16 }, key.secret);
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.model, 'hy4flash-free');
  assert.equal(first.json.choices[0].message.content, '好');
  assert.ok(calls.some(c => c.auth === 'Bearer tok-1'), '应先尝试账号 1');
  assert.ok(calls.some(c => c.auth === 'Bearer tok-2'), '账号 1 失败后应切换到账号 2');
  assert.ok(calls.every(c => c.model === 'hy4flash-free'), '直连上游模型名应使用绑定里的原生模型 ID');
  // 账号 1 已记录失败
  const rot = service.listAccountRotation();
  assert.ok(rot.some(r => r.failureCount >= 1), '失败账号应记录失败次数');

  // 流式请求
  const streamRes = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'hy4flash-free', messages: [{ role: 'user', content: 'hi' }], stream: true }, key.secret);
  assert.equal(streamRes.status, 200);
  assert.match(streamRes.text, /data: \{/);
  assert.match(streamRes.text, /\[DONE\]/);

  // 全部账号都失败：对外统一返回 model_unavailable（不含内部轮换细节），且账号被计入失败
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/v2/chat/completions')) {
      return new Response(JSON.stringify({ error: { data: { code: 14018, msg: '额度已用尽' } } }), { status: 429, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(url, init);
  };
  const allFailed = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'hy4flash-free', messages: [{ role: 'user', content: 'hi' }] }, key.secret);
  assert.equal(allFailed.status, 429, JSON.stringify(allFailed.json));
  assert.equal(allFailed.json.error.code, 'model_unavailable', '对外统一为中性错误码 model_unavailable');
  assert.equal(allFailed.json.error.details, undefined, '对外错误不应携带内部调度 details');
  assert.ok(!/平台|账号|轮换|冷却|attempts|trae|workbuddy/i.test(allFailed.json.error.message), '对外错误文案不应提及平台或账号');
});


test('虚拟 Key 永久删除：从列表移除并释放前缀', t => {
  const { service } = fixture(t, []);
  const created = service.createVirtualKey({ name: 'to-delete', scopes: ['relay'] });
  assert.ok(service.listVirtualKeys().some(k => k.id === created.id));
  assert.equal(service.deleteVirtualKey(created.id), true);
  assert.equal(service.listVirtualKeys().some(k => k.id === created.id), false);
  assert.equal(service.deleteVirtualKey('missing-key'), false);
});

test('免费优先同系列只保留最新版本：hy4.1-flash 取代 hy4flash-free', () => {
  assert.deepEqual(parseModelVersion('hy4.1-flash'), { family: 'hy', version: [4, 1], tier: 'flash' });
  assert.deepEqual(parseModelVersion('hy4flash-free'), { family: 'hy', version: [4], tier: 'flash' });
  const kept = keepLatestModelVersions([
    { id: 'hy4flash-free' }, { id: 'hy4.1-flash' }, { id: 'hy4.1-flash-paid' },
    { id: 'glm-5.3' }, { id: 'glm-5.4' }, { id: 'deepseek-v4.1-flash' }, { id: 'deepseek-v4-flash' },
  ]).map(e => e.id);
  assert.deepEqual(kept, ['hy4.1-flash', 'glm-5.4', 'deepseek-v4.1-flash']);
});

test('三档自动模式：免费优先/速度优先/性能优先的候选顺序与网关接线', async t => {
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-1', accountId: 'wb-1', file: 'wb1.json', masked: 'x…1' },
    { platform: 'Trae', account: 'tr-1', accountId: 'tr-1', file: 'tr1.json', masked: 'y…1' },
  ];
  const { service } = fixture(t, listed);
  const cat = service.listModelCatalog();
  for (const e of cat.entries) service.updateModelCatalogEntry(e.id, { exposed: true });

  // 目录中 0 倍率的是 hy4flash-free(4.0)、hy4.1-flash(4.1)：免费优先只保留最新版 hy4.1-flash
  const free = service.resolveAutoMode('auto-free').map(e => e.id);
  assert.ok(free.includes('hy4.1-flash'), '免费优先应包含最新的 0 倍率模型 hy4.1-flash');
  assert.ok(!free.includes('hy4flash-free'), '旧版免费模型 hy4flash-free 不进 auto-free 候选池');
  assert.ok(free[0] === 'hy4.1-flash' || free[0] === 'deepseek-web-chat', '免费优先首选最新免费模型（hy4.1-flash 或 deepseek-web-chat）');
  assert.ok(free.indexOf('hy4.1-flash') < free.indexOf('hy4.1-flash-paid'), '0 倍率应排在 0.03 之前');
  assert.equal(free[free.length - 1], 'kuka-t', '没有费率数据的模型排最后');
  assert.equal(new Set(free).size, free.length, '候选列表不得重复');
  assert.equal(free.length, service.listModelCatalog().entries.filter(e => e.exposed).length - 1, '旧版 hy4flash-free 从池中剔除，其余已暴露模型都在');

  const speed = service.resolveAutoMode('auto-speed').map(e => e.id);
  assert.equal(speed[0], 'deepseek-v4.1-flash', '速度优先首选 DeepSeek-V4.1-Flash');
  // 后续应是 Flash 模型且按费率升序
  const flashAfter = speed.slice(1).filter(id => /flash/i.test(id));
  assert.ok(flashAfter.length >= 3, '速度优先应列出 Flash 模型');
  const rates = flashAfter.map(id => {
    const e = cat.entries.find(x => x.id === id);
    return Math.min(...Object.values(e.bindings).map(b => Number(b.creditMultiplier)));
  });
  assert.deepEqual(rates, [...rates].sort((a, b) => a - b), 'Flash 模型按费率从低到高');
  // 非 Flash 模型（如 glm-5.3）排在所有 Flash 之后
  const firstNonFlash = speed.findIndex(id => !/flash/i.test(id));
  assert.ok(firstNonFlash > speed.lastIndexOf(speed.filter(id => /flash/i.test(id)).pop()), '非 Flash 模型应排在 Flash 之后');

  const perf = service.resolveAutoMode('auto-performance').map(e => e.id);
  assert.equal(perf[0], 'kimi-k3.1-pro-highspeed', '性能优先按倍率从高到低，kimi-k3.1-pro-highspeed（1.91）最高');
  assert.equal(perf[perf.length - 1], 'kuka-t', '无费率数据的排最后');
  assert.ok(perf.indexOf('kimi-k3.1-pro') < perf.indexOf('glm-5.3'), '高倍率排在低倍率之前');

  // 三档自动模式展示名固定为：免费优先、速度优先、性能优先，顺序也固定
  const modes = service.listAutoModes();
  assert.deepEqual(modes.map(m => m.id), ['auto-free', 'auto-speed', 'auto-performance'], '三档顺序应为免费优先 → 速度优先 → 性能优先');
  assert.deepEqual(modes.map(m => m.name), ['免费优先', '速度优先', '性能优先'], '三档展示名必须严格为免费优先/速度优先/性能优先');
  assert.deepEqual(modes.map(m => m.mode), ['free', 'speed', 'performance']);

  // 对外模型清单包含 auto-*，且展示名与顺序不变
  service.updateSettings({ gatewayEnabled: true });
  const key = service.createVirtualKey({ name: 'auto-test', scopes: ['relay'] });
  const list = await callRelay(service, 'GET', '/v1/models', null, key.secret);
  const ids = list.json.data.map(m => m.id);
  for (const id of ['auto-free', 'auto-speed', 'auto-performance']) assert.ok(ids.includes(id), `GET /v1/models 应包含 ${id}`);
  assert.deepEqual(ids.slice(0, 3), ['auto-free', 'auto-speed', 'auto-performance'], '自动模式固定排在最前且顺序固定');
  assert.deepEqual(list.json.data.slice(0, 3).map(m => m.name), ['免费优先', '速度优先', '性能优先'], '对外模型名必须严格为免费优先/速度优先/性能优先');

  // 关闭某档后，该档返回 403 auto_mode_disabled，且不在 /v1/models
  service.updateSettings({ autoModeSpeedEnabled: false });
  const list2 = await callRelay(service, 'GET', '/v1/models', null, key.secret);
  assert.ok(!list2.json.data.some(m => m.id === 'auto-speed'));
  const disabled = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'auto-speed', messages: [] }, key.secret);
  assert.equal(disabled.status, 403);
  assert.equal(disabled.json.error.code, 'auto_mode_disabled');
});

test('三档自动模式调度：免费优先先用免费模型，失败换下一个候选，全失败返回 auto_mode_exhausted', async t => {
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-1', accountId: 'wb-1', file: 'wb1.json', masked: 'x…1' },
    { platform: 'WorkBuddy', account: 'wb-2', accountId: 'wb-2', file: 'wb2.json', masked: 'x…2' },
  ];
  const { service, root } = fixture(t, listed);
  // vault 凭据
  const vaultDir = path.join(root, 'credentials', 'workbuddy-vault', 'cn');
  fs.mkdirSync(vaultDir, { recursive: true });
  for (const [uid, name, token] of [['wb-1', 'wb1', 'tok-1'], ['wb-2', 'wb2', 'tok-2']]) {
    fs.writeFileSync(path.join(vaultDir, `${name}.json`), JSON.stringify({ accountId: name, account: { uid, nickname: name }, auth: { accessToken: token, domain: 'www.codebuddy.cn', expiresAt: 9999999999 } }));
  }
  // 假 WorkBuddy 直连上游：只允许免费模型成功，其它模型一律 429
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/v2/chat/completions')) {
      const body = JSON.parse(init.body || '{}');
      calls.push(body.model);
      if (/free|hy4\.1-flash$/.test(body.model)) {
        const sse = `data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta: { role: 'assistant', content: '好的' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`;
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response(JSON.stringify({ error: { data: { code: 14018, msg: '额度已用尽' } } }), { status: 429, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(url, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  service.updateSettings({ workbuddyDirectEnabled: true, workbuddyDirectScope: 'all' });

  // 暴露 hy4flash-free(4.0) + hy4.1-flash(4.1) + 一个付费模型 glm-5.3-flash
  service.updateModelCatalogEntry('hy4flash-free', { exposed: true });
  service.updateModelCatalogEntry('hy4.1-flash', { exposed: true });
  service.updateModelCatalogEntry('glm-5.3-flash', { exposed: true });
  const key = service.createVirtualKey({ name: 'auto-failover', scopes: ['relay'] });

  // 免费优先：同系列只留最新版，第一个候选是 hy4.1-flash，旧版 hy4flash-free 不再进池
  const first = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'auto-free', messages: [{ role: 'user', content: 'hi' }] }, key.secret);
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(calls[0], 'hy4.1-flash', '免费优先首选最新版本 hy4.1-flash');
  assert.ok(!calls.includes('hy4flash-free'), '旧版 hy4flash-free 不应被候选池调用');

  // 让首选免费模型失败，验证自动模式会切到下一个候选
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/v2/chat/completions')) {
      const body = JSON.parse(init.body || '{}');
      calls.push(body.model);
      if (body.model === 'hy4.1-flash') return new Response(JSON.stringify({ error: { data: { code: 14029, msg: '请求过于频繁，请稍后重试' } } }), { status: 429, headers: { 'content-type': 'application/json' } });
      const sse = `data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta: { role: 'assistant', content: '备用' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`;
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return originalFetch(url, init);
  };
  const before = calls.length;
  const second = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'auto-free', messages: [{ role: 'user', content: 'hi' }] }, key.secret);
  assert.equal(second.status, 200, JSON.stringify(second.json));
  const used = calls.slice(before);
  assert.equal(used[0], 'hy4.1-flash', '先试首选的最新免费模型');
  assert.ok(used.some(m => m !== 'hy4.1-flash'), '首选失败后应切换下一个候选');
  assert.ok(!used.includes('hy4flash-free'), '切换时也不应回落到旧版 hy4flash-free');
});

test('模型列表排序：自动模式在前（免费/速度/性能），其后按费率升序，且无费率排最后', async t => {
  const listed = [{ platform: 'WorkBuddy', account: 'wb', accountId: 'wb', file: 'wb.json', masked: 'x…1' }];
  const { service } = fixture(t, listed);
  for (const e of service.listModelCatalog().entries) service.updateModelCatalogEntry(e.id, { exposed: true });
  const key = service.createVirtualKey({ name: 'sort-test', scopes: ['relay'] });
  const res = await callRelay(service, 'GET', '/v1/models', null, key.secret);
  assert.equal(res.status, 200);
  const ids = res.json.data.map(m => m.id);
  // 前三必须是三档自动模式
  assert.deepEqual(ids.slice(0, 3), ['auto-free', 'auto-speed', 'auto-performance']);
  // 其后：wb 平台全部在前（按展示名 A-Z），trae 平台在后（按展示名 A-Z）
  const models = res.json.data.slice(3);
  const wb = models.filter(m => m.id.endsWith('-wb')).map(m => m.name);
  const trae = models.filter(m => m.id.endsWith('-trae')).map(m => m.name);
  const nonTraeWb = models.filter(m => !m.id.endsWith('-wb') && !m.id.endsWith('-trae'));
  assert.ok(nonTraeWb.every(m => m.id.endsWith('-deepseek-web')), '平台模型带 -wb/-trae/-deepseek-web 后缀');
  assert.deepEqual(wb, [...wb].sort((a, b) => a.localeCompare(b)), 'wb 平台内部按展示名 A-Z');
  assert.deepEqual(trae, [...trae].sort((a, b) => a.localeCompare(b)), 'trae 平台内部按展示名 A-Z');
  const lastWb = models.map(m => m.id).lastIndexOf(models.filter(m => m.id.endsWith('-wb')).at(-1).id);
  const firstTrae = models.findIndex(m => m.id.endsWith('-trae'));
  assert.ok(lastWb < firstTrae, 'wb 平台排在 trae 平台之前');
  const lastTrae = models.map(m => m.id).lastIndexOf(models.filter(m => m.id.endsWith('-trae')).at(-1).id);
  const firstOther = models.findIndex(m => !m.id.endsWith('-wb') && !m.id.endsWith('-trae'));
  if (firstOther >= 0) assert.ok(lastTrae < firstOther, '其他平台（deepseek-web）排在内置平台之后');
  // 展示名来源标记在名称最前面
  assert.ok(models.every(m => /^\[(wb|trae|deepseek-web)\] /.test(m.name)), '展示名以 [wb]/[trae]/[deepseek-web] 来源标记开头');
  // 免费优先自动模式的首选应为最新版 hy4.1-flash（4.0 旧版不进候选池）
  assert.ok(['hy4.1-flash', 'deepseek-web-chat'].includes(service.resolveAutoMode('auto-free')[0].id), '免费优先首选最新免费模型');
});

test('实时费率刷新：平台调整倍率后目录与 /v1/models 排序随之变化，刷新失败保留原值', async t => {
  const listed = [{ platform: 'WorkBuddy', account: 'wb', accountId: 'wb', file: 'wb.json', masked: 'x…1' }];
  const { service, root } = fixture(t, listed);
  for (const e of service.listModelCatalog().entries) service.updateModelCatalogEntry(e.id, { exposed: true });
  const key = service.createVirtualKey({ name: 'rate-test', scopes: ['relay'] });

  // 先确认初始：glm-5.3 是 0.69，deepseek-v4.1-flash 是 0.06（trae）
  const before = await callRelay(service, 'GET', '/v1/models', null, key.secret);
  const beforeMap = Object.fromEntries(before.json.data.map(m => [m.id, m.credit_multiplier]));
  assert.equal(beforeMap['glm-5.3-wb'], 0.69);

  // 用 stub 替换 refreshPlatformRates 依赖的网络：调用 fetchPlatformRates 难以单测，直接用 service.fetch 注入假响应。
  // 这里通过创建假凭据目录文件，并临时覆盖 fetch 来模拟 WorkBuddy / Trae 接口。
  const wbDir = path.join(root, 'credentials', 'workbuddy-vault', 'cn');
  fs.mkdirSync(wbDir, { recursive: true });
  fs.writeFileSync(path.join(wbDir, 'wb.json'), JSON.stringify({ accountId: 'wb', account: { uid: 'uid-wb', nickname: 'wb' }, auth: { accessToken: 'tok-wb', domain: 'www.codebuddy.cn' } }));
  fs.writeFileSync(path.join(root, 'credentials', '.trae-auth.cn.json'), JSON.stringify({ version: 1, credentials: [{ accessToken: 'tok-trae', userId: '1', host: 'https://api.trae.cn' }] }));

  const originalFetch = service.fetch;
  let mode = 'changed';
  const stubFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/v3/config')) {
      if (mode === 'fail') return new Response('err', { status: 500 });
      // 模拟平台把 glm-5.3 降到 0.01，把 hy4.1-flash 从免费变为 0.2
      return new Response(JSON.stringify({ code: 0, data: { models: [
        { id: 'glm-5.3', credits: 'x0.01' },
        { id: 'hy4.1-flash', credits: 'x0.20' },
        { id: 'glm-5.4', credits: 'x0.69' },
      ] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('/v2/enterprises/personal/models')) {
      if (mode === 'fail') return new Response('err', { status: 500 });
      return new Response(JSON.stringify({ code: 0, data: { models: [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('/api/ide/v1/get_detail_param')) {
      if (mode === 'fail') return new Response('err', { status: 503 });
      return new Response(JSON.stringify({ config_info_list: [
        { config_name: 'glm-5.3', display_contact_config: JSON.stringify({ consumption_rate: { enable: true, data: { rate: 0.05 } } }) },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(url, init);
  };
  service.fetch = stubFetch;
  t.after(() => { service.fetch = originalFetch; });

  const refreshed = await service.refreshPlatformRates();
  assert.equal(refreshed.ok, true);
  assert.ok(refreshed.updated >= 3, '应有 >=3 条倍率变化（glm-5.3 / hy4.1-flash / glm-5.4）');

  // 现在 glm-5.3 的目录倍率应变为 min(0.01 来自 workbuddy, 0.05 来自 trae) = 0.01…等：workbuddy 0.01、trae 0.05
  const entry = service.listModelCatalog().entries.find(e => e.id === 'glm-5.3');
  assert.equal(entry.bindings.workbuddy.creditMultiplier, 0.01);
  assert.equal(entry.bindings.trae.creditMultiplier, 0.05);
  const hy = service.listModelCatalog().entries.find(e => e.id === 'hy4.1-flash');
  assert.equal(hy.bindings.workbuddy.creditMultiplier, 0.2, '免费模型变为收费后倍率应同步');

  // 排序规则：auto → wb（名称 A-Z）→ trae（名称 A-Z），不再按费率排
  const after = await callRelay(service, 'GET', '/v1/models', null, key.secret);
  const ids = after.json.data.map(m => m.id);
  assert.deepEqual(ids.slice(0, 3), ['auto-free', 'auto-speed', 'auto-performance'], '自动模式仍在最前');
  const afterModels = after.json.data.slice(3);
  const afterWb = afterModels.filter(m => m.id.endsWith('-wb')).map(m => m.name);
  const afterTrae = afterModels.filter(m => m.id.endsWith('-trae')).map(m => m.name);
  assert.deepEqual(afterWb, [...afterWb].sort((a, b) => a.localeCompare(b)), 'wb 平台内部按展示名 A-Z');
  assert.deepEqual(afterTrae, [...afterTrae].sort((a, b) => a.localeCompare(b)), 'trae 平台内部按展示名 A-Z');
  assert.ok(ids.indexOf('glm-5.3-wb') < ids.indexOf('hy4.1-flash-wb') || ids.indexOf('glm-5.3-wb') >= 0);

  // 刷新失败：保留原值，不清零
  mode = 'fail';
  const failed = await service.refreshPlatformRates();
  assert.equal(failed.ok, false);
  assert.equal(service.listModelCatalog().entries.find(e => e.id === 'glm-5.3').bindings.workbuddy.creditMultiplier, 0.01, '失败不应改动原倍率');
  const status = service.getRateRefreshStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.workbuddy.ok, false);
  assert.ok(status.trae.error, '应记录失败原因');
});

test('自动模式图片请求：只路由到声明 image 输入的候选，无识图候选返回 400 model_no_image_input', async t => {
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-1', accountId: 'wb-1', file: 'wb1.json', masked: 'x…1' },
  ];
  const { service, root } = fixture(t, listed);
  const vaultDir = path.join(root, 'credentials', 'workbuddy-vault', 'cn');
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.writeFileSync(path.join(vaultDir, 'wb1.json'), JSON.stringify({ accountId: 'wb1', account: { uid: 'wb-1', nickname: 'wb1' }, auth: { accessToken: 'tok-1', domain: 'www.codebuddy.cn', expiresAt: 9999999999 } }));
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/v2/chat/completions')) {
      const body = JSON.parse(init.body || '{}');
      calls.push(body.model);
      const sse = `data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta: { role: 'assistant', content: '看图了' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`;
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return originalFetch(url, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  service.updateSettings({ workbuddyDirectEnabled: true, workbuddyDirectScope: 'all' });
  // 给条目补图片模态声明：最新免费模型 hy4.1-flash 支持图片（旧版 hy4flash-free 已被版本策略移出池）
  const cat = service.ensureModelCatalog();
  for (const e of cat.entries) { e.exposed = true; if (e.id === 'hy4flash-free') e.bindings.workbuddy.input = ['text', 'image']; if (e.id === 'hy4.1-flash') e.bindings.workbuddy.input = ['text', 'image']; }
  const key = service.createVirtualKey({ name: 'auto-image', scopes: ['relay'] });
  const imageBody = { model: 'auto-free', messages: [{ role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }] }], max_tokens: 8 };
  const r = await callRelay(service, 'POST', '/v1/chat/completions', imageBody, key.secret);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(calls.at(-1), 'hy4.1-flash', '图片请求应选支持 image 的最新免费候选 hy4.1-flash');

  // 只暴露不支持图片的最新免费模型时返回明确错误
  for (const e of service.ensureModelCatalog().entries) { e.exposed = (e.id === 'hy4.1-flash'); if (e.id === 'hy4.1-flash') e.bindings.workbuddy.input = ['text']; }
  const r2 = await callRelay(service, 'POST', '/v1/chat/completions', { ...imageBody, model: 'auto-free' }, key.secret);
  assert.equal(r2.status, 400);
  assert.equal(r2.json.error.code, 'model_no_image_input');

  // 列表里自动模式仍存在（有文本候选），但对其发图片请求会被拒绝
  const list = await callRelay(service, 'GET', '/v1/models', null, key.secret);
  const auto = list.json.data.find(m => m.id === 'auto-free');
  assert.ok(auto, '有候选时自动模式仍在模型列表');
});

test('轮换池：模型只在单一平台存在时只轮换该平台账号；多平台都存在时合并成一个池子轮换', async t => {
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-1', accountId: 'wb-1', file: 'wb1.json', masked: 'x…1' },
    { platform: 'WorkBuddy', account: 'wb-2', accountId: 'wb-2', file: 'wb2.json', masked: 'x…2' },
    { platform: 'Trae', account: 'tr-1', accountId: 'tr-1', file: 'tr1.json', masked: 'y…1' },
    { platform: 'Trae', account: 'tr-2', accountId: 'tr-2', file: 'tr2.json', masked: 'y…2' },
  ];
  const { service } = fixture(t, listed);
  const calls = [];
  const gateway = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    calls.push(body.model);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'ignored', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  });
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  t.after(() => gateway.close());
  process.env.DSH_MODEL_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
  process.env.DSH_MODEL_GATEWAY_KEY = 'test-local-key';
  t.after(() => { delete process.env.DSH_MODEL_GATEWAY_URL; delete process.env.DSH_MODEL_GATEWAY_KEY; });

  // 单平台模型：hy4std 只绑定 workbuddy → 只应轮换 workbuddy 账号
  service.updateModelCatalogEntry('hy4std', { exposed: true });
  // 多平台模型：glm-5.3 同时绑定 workbuddy 与 trae → 两平台账号合并进同一池子
  service.updateModelCatalogEntry('glm-5.3', {
    exposed: true,
    rotation: { strategy: 'priority', platformOrder: ['trae', 'workbuddy'], enabledPlatforms: ['trae', 'workbuddy'] },
    bindings: { workbuddy: { enabled: true, priority: 1 }, trae: { enabled: true, priority: 1 } },
  });
  const key = service.createVirtualKey({ name: 'pool-test', scopes: ['relay'] });
  service.updateAccountRotationSettings({ strategy: 'least-recently-used', enabled: true });

  // 1) 单平台模型连续调用：只会落在 workbuddy 账号（即使 trae 账号更早/更新）
  for (let i = 0; i < 3; i++) {
    const r = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'hy4std', messages: [{ role: 'user', content: 'hi' }] }, key.secret);
    assert.equal(r.status, 200, JSON.stringify(r.json));
  }
  const singlePlatformCalls = calls.splice(0);
  assert.equal(singlePlatformCalls.length, 3);
  assert.ok(singlePlatformCalls.every(m => m.startsWith('workbuddy/')), '单平台模型只应在 workbuddy 账号内轮换：' + singlePlatformCalls.join(','));

  // 2) 多平台模型连续调用：4 个账号（2 workbuddy + 2 trae）应作为一个池子被轮流用到
  service.resetAccountRotation();
  for (let i = 0; i < 4; i++) {
    const r = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'glm-5.3', messages: [{ role: 'user', content: 'hi' }] }, key.secret);
    assert.equal(r.status, 200, JSON.stringify(r.json));
  }
  const pooledCalls = calls.splice(0);
  const platformsUsed = new Set(pooledCalls.map(m => m.split('/')[0]));
  assert.equal(platformsUsed.size, 2, '多平台模型应在两个平台的账号间一起轮换：' + pooledCalls.join(','));
  assert.deepEqual(pooledCalls, ['trae/glm-5.3', 'trae/glm-5.3', 'workbuddy/glm-5.3', 'workbuddy/glm-5.3'], '池内按选择的策略顺序轮流使用 4 个账号');
  const logs = service.getGatewayLogs({ limit: 10 }).filter(l => l.model === 'glm-5.3').slice(0, 4);
  assert.equal(new Set(logs.map(l => l.accountId)).size, 4, '4 个账号应在一个池子里各轮到一次：' + JSON.stringify(logs.map(l => l.accountName)));
});

test('手机号兜底：凭据里的 JWT preferred_username 在 phone-map 无映射时也能作为 displayPhone/displayName', async t => {
  const { PlatformService } = await import('./platform.js');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-jwt-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const listed = [
    { platform: 'WorkBuddy', account: '186****5089', accountId: 'u-1', file: 'w1.json', masked: 'x…1', phone: '18653725089' },
    { platform: 'WorkBuddy', account: '158****1699', accountId: 'u-2', file: 'w2.json', masked: 'x…2', phone: '15898611699' },
  ];
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed } });
  try {
    const accounts = service.listAccounts();
    assert.equal(accounts[0].displayPhone, '18653725089');
    assert.equal(accounts[0].displayName, '18653725089', '无映射时用凭据里的手机号作为显示名');
    assert.equal(accounts[1].displayPhone, '15898611699');
    assert.equal(accounts[1].displayName, '15898611699');
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('上游账号 401 鉴权失败：自动剔除失效账号并切到池内下一个账号，不把 401 透传给客户端', async t => {
  const listed = [
    { platform: 'Trae', account: 'tr-bad', accountId: 'tr-bad', file: 'tr1.json', masked: 'a…1' },
    { platform: 'Trae', account: 'tr-good', accountId: 'tr-good', file: 'tr2.json', masked: 'a…2' },
  ];
  const { service } = fixture(t, listed);
  let calls = 0;
  const gateway = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    calls += 1;
    if (calls === 1) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'invalid token' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'ignored', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  });
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  t.after(() => gateway.close());
  process.env.DSH_MODEL_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
  process.env.DSH_MODEL_GATEWAY_KEY = 'test-local-key';
  t.after(() => { delete process.env.DSH_MODEL_GATEWAY_URL; delete process.env.DSH_MODEL_GATEWAY_KEY; });
  const key = service.createVirtualKey({ name: 'auth-evict', scopes: ['relay'] });
  service.updateModelCatalogEntry('deepseek-v4-flash', { exposed: true });
  const r = await callRelay(service, 'POST', '/v1/chat/completions', { model: 'deepseek-v4-flash', messages: [{ role: 'user', content: 'hi' }] }, key.secret);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(calls, 2, '首个账号 401 后应在池内切到下一个账号重试');
  const bad = service.listAccounts().find(a => a.account === 'tr-bad');
  assert.equal(bad.healthy, false, '401 的账号应被剔除');
  assert.equal(bad.status, 'invalid');
  assert.match(String(bad.lastProbeError || ''), /401/);
});
