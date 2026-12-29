import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyWebFailure, splitSseFrames, consumeSseStream, openAiChunk, openAiCompletion,
  estimateWebUsage, readCredentialPool, writeCredentialPoolAtomic, deriveWebDeviceId,
  runWebChat, WebUpstreamError, DEFAULT_WEB_TIMEOUT_MS,
} from './web-upstream.js';

test('classifyWebFailure：区分鉴权失效、风控、参数错误与限流', () => {
  const auth = classifyWebFailure({ status: 200, body: '{"code":40003,"msg":"Authorization Failed"}' });
  assert.equal(auth.authFailure, true);
  assert.equal(auth.accountFault, true);
  assert.equal(auth.code, 40003);

  const risk = classifyWebFailure({ status: 200, body: '"code":710022004,"message":"rate limited"' });
  assert.equal(risk.quotaExhausted, true);
  assert.equal(risk.accountFault, true);
  assert.equal(risk.code, 710022004);

  const param = classifyWebFailure({ status: 400, body: '{"error":"invalid model"}' });
  assert.equal(param.paramError, true);
  assert.equal(param.accountFault, false);

  const ok429 = classifyWebFailure({ status: 429 });
  assert.equal(ok429.quotaExhausted, true);
  assert.equal(ok429.status, 429);
});

test('splitSseFrames：解析 event/data 与多行 data', () => {
  const frames = splitSseFrames('event: ready\ndata: {"a":1}\n\nevent: close\ndata: line1\ndata: line2\n\n');
  assert.equal(frames.length, 2);
  assert.equal(frames[0].event, 'ready');
  assert.equal(frames[0].data, '{"a":1}');
  assert.equal(frames[1].event, 'close');
  assert.equal(frames[1].data, 'line1\nline2');
});

test('consumeSseStream：逐帧消费并支持提前终止', async () => {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode('event: ready\ndata: {"x":1}\n\n'));
      controller.enqueue(enc.encode('data: {"v":{"response":{"fragments":[{"content":"2"}]}}}\n\n'));
      controller.enqueue(enc.encode('event: close\ndata: {}\n\n'));
      controller.close();
    },
  });
  const got = [];
  const r = await consumeSseStream(stream, { onEvent: ev => { got.push(ev); } });
  assert.equal(r.frames, 3);
  assert.equal(got[1].data.includes('"content":"2"'), true);
});

test('consumeSseStream：空闲超时抛 WebUpstreamError（修复上游不关流挂起）', async () => {
  const stream = new ReadableStream({ start() { /* 不推送也不关闭 */ } });
  await assert.rejects(
    () => consumeSseStream(stream, { idleTimeoutMs: 60 }),
    err => err instanceof WebUpstreamError && err.accountFault === true && err.status === 504,
  );
});

test('openAiChunk / openAiCompletion / estimateWebUsage', () => {
  const c = openAiChunk({ content: 'hi' }, { model: 'm' });
  assert.equal(c.object, 'chat.completion.chunk');
  assert.equal(c.choices[0].delta.content, 'hi');
  const j = openAiCompletion('2', { model: 'm', reasoning: 'think' });
  assert.equal(j.choices[0].message.content, '2');
  assert.equal(j.choices[0].message.reasoning_content, 'think');
  const u = estimateWebUsage({ input: 'abc', output: '123456' });
  assert.ok(u.input >= 1 && u.output >= 2);
});

test('凭据池 0600 原子写与读取', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-up-'));
  const file = path.join(dir, 'nested', 'cred.json');
  writeCredentialPoolAtomic(file, { accounts: [{ id: 'a', credential: { accessToken: 't' } }] });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(readCredentialPool(file).accounts[0].credential.accessToken, 't');
  assert.deepEqual(readCredentialPool(path.join(dir, 'missing.json')), { accounts: [] });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('deriveWebDeviceId：同账号稳定、不同账号隔离', () => {
  const a = deriveWebDeviceId('18653762913');
  assert.equal(a, deriveWebDeviceId('18653762913'));
  assert.notEqual(a, deriveWebDeviceId('15263730795'));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('runWebChat：新契约成功与失败归一化', async () => {
  const plugin = { id: 'demo', name: 'Demo', relay: {
    invokeChat: async () => ({ ok: true, json: openAiCompletion('8', { model: 'm' }) }),
  } };
  const ok = await runWebChat({ plugin, credential: {}, modelId: 'm', parsedBody: {} });
  assert.equal(ok.ok, true);
  assert.equal(ok.json.choices[0].message.content, '8');

  const failPlugin = { id: 'demo', name: 'Demo', relay: {
    invokeChat: async () => ({ ok: false, status: 401, error: 'Authorization Failed' }),
  } };
  const bad = await runWebChat({ plugin: failPlugin, credential: {}, modelId: 'm', parsedBody: {} });
  assert.equal(bad.ok, false);
  assert.equal(bad.authFailure, true);
  assert.equal(bad.accountFault, true);
});

test('DEFAULT_WEB_TIMEOUT_MS 与配置一致', () => {
  assert.equal(DEFAULT_WEB_TIMEOUT_MS, 45000);
});
