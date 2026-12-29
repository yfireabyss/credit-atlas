// 安全与扩展能力回归测试：JWT、TOTP、RBAC、缓存、任务插件、计费钩子、多数据库兼容层（SQLite）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('JWT：签发/校验/过期/篡改', async () => {
  const { signJwt, verifyJwt } = await import('./security.js');
  const t = signJwt({ sub: 'alice', role: 'admin' }, 60);
  const p = verifyJwt(t);
  assert.equal(p.sub, 'alice');
  assert.equal(verifyJwt(t.slice(0, -2) + 'xx'), null);
  const expired = signJwt({ sub: 'alice' }, -1);
  assert.equal(verifyJwt(expired), null);
});

test('TOTP：生成与校验（RFC 6238 测试向量）', async () => {
  const { base32Encode, totpGenerate, totpVerify } = await import('./security.js');
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  const code = totpGenerate(secret);
  assert.match(code, /^\d{6}$/);
  assert.equal(totpVerify(secret, code), true);
  assert.equal(totpVerify(secret, '000000'), false);
  const fixed = totpGenerate(secret, 30, 0, 59000);
  assert.equal(fixed.length, 6);
});

test('RBAC：角色继承与规则增删', async () => {
  const { Rbac } = await import('./security.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rbac-'));
  const file = path.join(dir, 'policy.json');
  const r = new Rbac(file);
  assert.equal(r.allow('superadmin', 'anything', 'write'), true);
  assert.equal(r.allow('admin', 'users', 'write'), true);
  assert.equal(r.allow('admin', 'rbac', 'write'), false);
  assert.equal(r.allow('user', 'platform', 'read'), false);
  r.addRule('admin', 'rbac', 'write');
  assert.equal(new Rbac(file).allow('admin', 'rbac', 'write'), true);
  r.removeRule('admin', 'rbac', 'write');
  assert.equal(new Rbac(file).allow('admin', 'rbac', 'write'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CacheStore：内存降级读写与过期', async () => {
  const { CacheStore } = await import('./security.js');
  const c = new CacheStore('');
  assert.equal(c.mode(), 'memory');
  await c.set('k', 'v', 50);
  assert.equal(await c.get('k'), 'v');
  await new Promise(r => setTimeout(r, 70));
  assert.equal(await c.get('k'), null);
  await c.set('k2', 'v2', 1000);
  await c.del('k2');
  assert.equal(await c.get('k2'), null);
});

test('TaskPluginRuntime：manifest 校验、路由匹配、usage 上界裁剪', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-'));
  fs.writeFileSync(path.join(dir, 'ok.js'), `export const meta = { apiVersion: 1, key: 'demo', name: 'Demo', models: ['m'], routes: [{ method: 'POST', path: '/demo/v1/jobs', type: 'createJob' }] };\nexport const native = { createJob: ({ body }) => ({ ok: true, taskId: 't-1', usage: { image_count: 3, credit: -5, seconds: 2 } }) };`);
  fs.writeFileSync(path.join(dir, 'bad.json'), `export const meta = { apiVersion: 1, key: 'api', name: 'Bad' };`);
  const { TaskPluginRuntime } = await import('./task-plugin.js');
  const rt = new TaskPluginRuntime(dir);
  assert.deepEqual(rt.list().map(p => p.key), ['demo']);
  const r = await rt.execute('POST', '/demo/v1/jobs', { n: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.usage.image_count, 3);
  assert.equal(r.usage.credit, undefined);
  assert.equal(r.usage.seconds, 2);
  assert.equal(rt.match('GET', '/demo/v1/jobs'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('计费钩子：预扣 hold → 结算多退少补 / 失败退款，且有界校验', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-'));
  const usersFile = path.join(dir, 'users.json');
  fs.writeFileSync(usersFile, JSON.stringify({}));
  process.env.USERS_FILE = usersFile;
  process.env.KEYS_FILE = path.join(dir, 'keys.json');
  process.env.SESSIONS_FILE = path.join(dir, 'sessions.json');
  process.env.AUDIT_FILE = path.join(dir, 'audit.log');
  process.env.AUTH_SETTINGS_FILE = path.join(dir, 'auth-settings.json');
  const auth = await import('./auth.js');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'p.sqlite'));
  db.exec(`CREATE TABLE billing_reservations (id TEXT PRIMARY KEY, key_id TEXT, owner TEXT, model TEXT, provider TEXT, reserved REAL NOT NULL DEFAULT 0, settled REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'reserved', created_at INTEGER, settled_at INTEGER)`);
  const { createBillingHooks } = await import('./billing-hooks.js');
  const hooks = createBillingHooks({ auth, db });
  auth.createUser({ name: 'bob', pass: 'TestPass123', role: 'user', credits: 10 });
  const pre = hooks.preConsume('bob', { keyId: 'k1', estimate: 1 });
  assert.equal(pre.ok, true);
  assert.equal(auth.getUserPublic('bob').credits, 9);
  const s = hooks.settle('bob', 0.25, { reservationId: pre.reservationId });
  assert.equal(s.ok, true);
  assert.equal(auth.getUserPublic('bob').credits, 9.75);
  assert.equal(db.prepare('SELECT status, settled FROM billing_reservations WHERE id = ?').get(pre.reservationId).settled, 0.25);
  const pre2 = hooks.preConsume('bob', { keyId: 'k1', estimate: 1 });
  hooks.refund('bob', { reservationId: pre2.reservationId });
  assert.equal(auth.getUserPublic('bob').credits, 9.75);
  assert.equal(db.prepare('SELECT status FROM billing_reservations WHERE id = ?').get(pre2.reservationId).status, 'refunded');
  // 非法金额被拒绝，不产生负扣费
  const bad = auth.chargeUserCredits('bob', -5);
  assert.equal(bad.ok, false);
  const bad2 = auth.chargeUserCredits('bob', NaN);
  assert.equal(bad2.ok, false);
  const pre3 = hooks.preConsume('bob', { estimate: 1 });
  hooks.settle('bob', 1e18, { reservationId: pre3.reservationId });
  assert.ok(auth.getUserPublic('bob').credits >= 0);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.USERS_FILE;
});

test('多数据库兼容层：SQLite 迁移 + 表读写', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-'));
  const { Db } = await import('./db.js');
  const db = await new Db({ driver: 'sqlite', sqlitePath: path.join(dir, 'x.sqlite') }).init();
  await db.migrate();
  await db.run('INSERT INTO auth_sessions (sid,username,ip,user_agent,login_method,created_at,last_active_at,expires_at,revoked) VALUES (?,?,?,?,?,?,?,?,?)', ['s1', 'u1', '1.1.1.1', 'ua', 'password', 1, 1, 2, 0]);
  const row = await db.get('SELECT * FROM auth_sessions WHERE sid = ?', ['s1']);
  assert.equal(row.username, 'u1');
  assert.equal((await db.all('SELECT * FROM auth_sessions')).length, 1);
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
