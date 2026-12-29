// WorkBuddy 直连：前缀缓存亲和键（稳定 X-Conversation-ID）测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveStableConversationId, buildChatHeaders, prepareWorkBuddyBody } from './workbuddy-direct.js';

const base = {
  model: 'deepseek-v4.1-flash',
  messages: [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: '你好，帮我修一个 bug' },
  ],
};

test('稳定会话 ID：同前缀的多轮请求（追加历史/工具结果/注入上下文）得到同一个键', () => {
  const a = deriveStableConversationId(JSON.stringify(base));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const turn2 = {
    ...base,
    messages: [
      ...base.messages,
      { role: 'assistant', content: '好的' },
      { role: 'user', content: 'Time sampled while preparing turn 2, step 1: 10:00' },
      { role: 'user', content: 'Current runtime context. some dynamic stuff' },
      { role: 'user', content: '继续' },
    ],
  };
  assert.equal(deriveStableConversationId(JSON.stringify(turn2)), a, '追加历史与注入块不改变亲和键');
  // 注入块不能当成首个真实用户消息
  const injectedFirst = {
    ...base,
    messages: [base.messages[0], { role: 'user', content: 'Time sampled while preparing turn 1, step 1: x' }, base.messages[1]],
  };
  assert.equal(deriveStableConversationId(JSON.stringify(injectedFirst)), a);
});

test('稳定会话 ID：模型、system 或首个真实用户内容变化时键随之变化', () => {
  const a = deriveStableConversationId(JSON.stringify(base));
  assert.notEqual(deriveStableConversationId(JSON.stringify({ ...base, model: 'hy4flash-free' })), a);
  assert.notEqual(deriveStableConversationId(JSON.stringify({
    ...base, messages: [{ role: 'system', content: '另一个 system' }, base.messages[1]],
  })), a);
  assert.notEqual(deriveStableConversationId(JSON.stringify({
    ...base, messages: [base.messages[0], { role: 'user', content: '另一个问题' }],
  })), a);
  assert.equal(deriveStableConversationId(JSON.stringify({ ...base, messages: [base.messages[1]] })), undefined, '缺少 system 返回 undefined');
  assert.equal(deriveStableConversationId('not json'), undefined);
});

test('请求头：X-Conversation-ID 固定为亲和键，其余请求级 id 每请求新鲜且互不相同', () => {
  const doc = { account: { uid: 'u-1' }, auth: { accessToken: 'tok', domain: 'www.codebuddy.cn' } };
  const key = deriveStableConversationId(JSON.stringify(base));
  const h1 = buildChatHeaders(doc, { salt: 's', stableConversationId: key });
  const h2 = buildChatHeaders(doc, { salt: 's', stableConversationId: key });
  assert.equal(h1['X-Conversation-ID'], key);
  assert.equal(h2['X-Conversation-ID'], key);
  assert.notEqual(h1['X-Conversation-Request-ID'], h2['X-Conversation-Request-ID'], '请求级 ID 每请求新生成');
  assert.notEqual(h1['X-Conversation-Message-ID'], h2['X-Conversation-Message-ID']);
  assert.equal(h1['X-Conversation-Request-ID'], h1['X-Root-Request-ID']);
  assert.notEqual(h1['X-Conversation-ID'], h1['X-Conversation-Request-ID']);
  // 没传亲和键时退回每请求随机 UUIDv7
  const h3 = buildChatHeaders(doc, { salt: 's' });
  assert.notEqual(h3['X-Conversation-ID'], h1['X-Conversation-ID']);
});

test('prepareWorkBuddyBody 与亲和键派生组合：稳定前缀不被每次改写', () => {
  const prepared = prepareWorkBuddyBody(base);
  const body1 = JSON.stringify({ ...prepared, model: 'deepseek-v4.1-flash' });
  const body2 = JSON.stringify({ ...prepareWorkBuddyBody({ ...base, messages: [...base.messages, { role: 'assistant', content: 'ok' }, { role: 'user', content: '继续' }] }), model: 'deepseek-v4.1-flash' });
  assert.equal(deriveStableConversationId(body1), deriveStableConversationId(body2));
});
