// Trae agent-v3 直连：稳定 conversation_id（前缀缓存亲和键）与缓存 usage 上报测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveTraeConversationId, buildTraeAgentV3Body } from './trae-direct.js';

const messages = [
  { role: 'system', content: 'You are a helpful assistant.' },
  { role: 'user', content: '帮我修一个 bug' },
];
const credential = { userId: 'u-1', accessToken: 'tok' };

test('Trae conversation_id：首个真实 user 消息决定稳定亲和键，追加历史/工具结果不变', () => {
  const a = deriveTraeConversationId(messages, 'u-1');
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const turn2 = [
    ...messages,
    { role: 'assistant', content: '好的' },
    { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
    { role: 'user', content: '继续' },
  ];
  assert.equal(deriveTraeConversationId(turn2, 'u-1'), a);
  assert.notEqual(deriveTraeConversationId(messages, 'u-2'), a, '不同 uid 不同键');
  assert.notEqual(deriveTraeConversationId([messages[0], { role: 'user', content: '另一个问题' }], 'u-1'), a);
  assert.equal(deriveTraeConversationId([], 'u-1').length >= 32, true, '无 user 消息时退回随机 UUID');
});

test('buildTraeAgentV3Body：conversation_id 使用稳定亲和键', () => {
  const b1 = buildTraeAgentV3Body({ payload: { messages }, model: 'deepseek-v4.1-flash', credential, deviceId: 'dev-1' });
  const b2 = buildTraeAgentV3Body({ payload: { messages: [...messages, { role: 'assistant', content: 'x' }, { role: 'user', content: '继续' }] }, model: 'deepseek-v4.1-flash', credential, deviceId: 'dev-1' });
  assert.equal(b1.conversation_id, deriveTraeConversationId(messages, 'u-1'));
  assert.equal(b1.conversation_id, b2.conversation_id);
  assert.notEqual(b1.session_id, b2.session_id, 'session_id 每请求仍随机');
});
