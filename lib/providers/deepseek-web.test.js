import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deepseekWebProvider, solveDeepSeekChallenge, extractDeltaFromEvent } from './deepseek-web.js';

test('deepseek-web 插件契约：id/name/capabilities/前端登录字段', async () => {
  assert.equal(deepseekWebProvider.id, 'deepseek-web');
  assert.equal(deepseekWebProvider.name, 'DeepSeek web端');
  assert.ok(deepseekWebProvider.credentials.list && deepseekWebProvider.credentials.import && deepseekWebProvider.credentials.delete);
  assert.ok(deepseekWebProvider.login?.start && deepseekWebProvider.login?.poll && deepseekWebProvider.login?.cancel && deepseekWebProvider.login?.get);
  assert.ok(deepseekWebProvider.relay?.invokeChat && deepseekWebProvider.relay?.directEnabledKey && deepseekWebProvider.relay?.readCredentials);
  assert.equal(deepseekWebProvider.relay.directEnabledKey, 'deepseekWebDirectEnabled');
});

test('docs/API.md 登录 start 契约字段：authUrl / expiresInSec', () => {
  const src = fs.readFileSync(new URL('../deepseek-web-login.js', import.meta.url), 'utf8');
  assert.ok(src.includes('authUrl: \'https://chat.deepseek.com/sign_in\''), 'start 返回 authUrl');
  assert.ok(src.includes('expiresInSec: Math.round(LOGIN_TTL_MS / 1000)'), 'start 返回 expiresInSec');
});

test('extractDeltaFromEvent：2026 SSE 片段归一化与错误码', () => {
  const d = extractDeltaFromEvent({ event: 'message', data: '{"v":{"response":{"fragments":[{"content":"2"}]}}}' });
  assert.equal(d.content, '2');
  const t = extractDeltaFromEvent({ event: 'message', data: '{"v":{"response":{"thinking_enabled":true,"fragments":[{"content":"想"}]}}}' });
  assert.equal(t.reasoning_content, '想');
  assert.throws(() => extractDeltaFromEvent({ event: 'message', data: '{"code":40003,"msg":"Authorization Failed"}' }), /Authorization Failed/);
});
