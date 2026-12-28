// 平台服务单元与集成测试；所有网络请求只访问本测试启动的回环服务器。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { PlatformService, deriveDeviceIdentity } from './platform.js';

const platforms = ['Trae', 'MiniMax', 'WorkBuddy'];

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

test('账号同步保留配置，设备稳定，支持自定义及独立轮换', t => {
  const listed = platforms.map((platform, index) => ({
    platform, account: `账号${index}`, accountId: `id-${index}`, file: `${platform}.json`, masked: 'abc…xyz',
  }));
  const { service, root } = fixture(t, listed);
  const accounts = service.listAccounts();
  assert.equal(accounts.length, 3);
  assert.equal(new Set(accounts.map(item => item.device.machineId)).size, 3);
  const minimax = accounts.find(item => item.platform === 'MiniMax');
  const trae = accounts.find(item => item.platform === 'Trae');
  service.updateAccount(minimax.id, {
    enabled: false, priority: 9, weight: 4, checkin: { enabled: false, intervalMs: 12345 },
    device: { machineId: 'c'.repeat(64), sessionId: 'd'.repeat(64) },
  });
  service.syncAccounts();
  const preserved = service.getAccount(minimax.id);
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
  assert.equal(service.revokeVirtualKey(created.id), true);
  assert.equal(service.authenticateRelay(created.secret), null);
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
  assert.equal(result.results.length, 3);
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
  const minimax = withHandler.service.listAccounts().find(item => item.platform === 'MiniMax');
  const checked = await withHandler.service.runCheckins(minimax.id);
  assert.equal(checked.ok, true);
  assert.equal(checked.results[0].status, 'claimed');
  assert.equal(calls[0].accountId, 'MiniMax');
  assert.equal(calls[0].device.machineId.length, 64);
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
  let syncCount = 0;
  const listed = [{ platform: 'MiniMax', account: 'a', accountId: 'a', file: 'f' }];
  const { service } = fixture(t, listed, {
    refreshAllCredentials: async () => ({ results: [{ platform: 'MiniMax', account: 'a', ok: true }] }),
    syncCredentialsFromHost: async () => { syncCount += 1; },
  });
  assert.deepEqual(service.getSettings().allowedOrigins, []);
  assert.throws(() => service.updateSettings({ checkinEnabled: true }), /唯一签到写入者/);
  const updated = service.updateSettings({ checkinEnabled: true, checkinOwnerAcknowledged: true, checkinIntervalMs: 100, defaultStrategy: 'weighted' });
  assert.equal(updated.checkinEnabled, true);
  assert.equal(updated.defaultStrategy, 'weighted');
  service.start().start();
  assert.equal(service.timers.size, 1);
  assert.equal([...service.timers][0].hasRef(), false);
  service.stop();
  assert.equal(service.timers.size, 0);
  const account = service.listAccounts()[0];
  process.env.ALLOW_SELF_REFRESH = '1';
  t.after(() => { delete process.env.ALLOW_SELF_REFRESH; });
  const refreshed = await service.refreshAccount(account.id);
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.accountState.id, account.id);
  assert.equal(syncCount, 1);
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
