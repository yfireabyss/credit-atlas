// MCP API Key 冻结/恢复单元测试：使用临时文件，不触碰真实数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-keys-'));
process.env.USERS_FILE = path.join(root, 'users.json');
process.env.KEYS_FILE = path.join(root, 'apikeys.json');
process.env.SESSIONS_FILE = path.join(root, 'sessions.json');
process.env.AUDIT_FILE = path.join(root, 'audit.log');
const auth = await import('./auth.js');

test('MCP API Key：冻结后立即失效但保留记录，恢复后同一把密钥重新可用', t => {
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  auth.seedUser('admin', 'pass-123456');
  const created = auth.createApiKey({ user: 'admin', name: '测试Key', scopes: ['read'] });
  assert.ok(auth.verifyApiKey(created.secret), '创建后应可用');

  // 冻结
  assert.equal(auth.revokeApiKey(created.id), true);
  assert.equal(auth.verifyApiKey(created.secret), null, '冻结后应立即失效');
  const frozen = auth.listApiKeys().find(k => k.id === created.id);
  assert.equal(frozen.revoked, true);
  assert.ok(frozen.revokedAt, '冻结应记录时间');

  // 恢复
  assert.equal(auth.restoreApiKey(created.id), true);
  const back = auth.verifyApiKey(created.secret);
  assert.ok(back && back.id === created.id, '恢复后同一把密钥应重新可用');
  const restored = auth.listApiKeys().find(k => k.id === created.id);
  assert.equal(restored.revoked, false);
  assert.equal(restored.revokedAt, null);

  // 幂等：未冻结再恢复不报错
  assert.equal(auth.restoreApiKey(created.id), true);
  assert.ok(auth.verifyApiKey(created.secret));
  assert.equal(auth.restoreApiKey('ak_missing'), false);

  // 删除仍不可恢复
  assert.equal(auth.deleteApiKey(created.id), true);
  assert.equal(auth.verifyApiKey(created.secret), null);
  assert.equal(auth.restoreApiKey(created.id), false);
});
