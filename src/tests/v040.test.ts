/** 0.4.0 服务端分页 + Sprint-2/3/4 接口契约 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-v040-'))
process.env.DATA_DIR = tmp
process.env.DB_FILE = path.join(tmp, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'
const { initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { buildApp } = await import('../app.js')
const { finishBootstrapForTests } = await import('./helpers.js')

let app: any, token = ''
before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  app = buildApp()
  token = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })).json().token
})
after(async () => { try { await app.close() } catch {} })

test('分页：users / channels / virtual-keys / logs / public-models 返回 total/page/pages', async () => {
  for (const p of ['/api/users?page=1&pageSize=15', '/api/channels?page=1&pageSize=15', '/api/platform/virtual-keys?page=1&pageSize=15', '/api/logs?page=1&pageSize=15', '/api/public-models?page=1&pageSize=15']) {
    const r = await app.inject({ method: 'GET', url: p, headers: { authorization: `Bearer ${token}` } })
    assert.equal(r.statusCode, 200, p)
    const j = r.json()
    assert.ok(typeof j.total === 'number' && typeof j.page === 'number' && typeof j.pages === 'number', p)
    assert.ok(Array.isArray(j.data), p)
  }
})

test('Sprint-2：渠道多 Key CRUD / 亲和缓存 / 模型元数据同步', async () => {
  let r = await app.inject({ method: 'POST', url: '/api/channels/ch_test/keys', headers: { authorization: `Bearer ${token}` }, payload: { key_ref: 'env:TEST_KEY', weight: 2 } })
  assert.equal(r.statusCode, 200)
  const keyId = r.json().key.id
  r = await app.inject({ method: 'GET', url: '/api/channels/ch_test/keys', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.json().data.length, 1)
  r = await app.inject({ method: 'DELETE', url: `/api/channels/ch_test/keys/${keyId}`, headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.json().ok, true)
  r = await app.inject({ method: 'POST', url: '/api/channel-affinity', headers: { authorization: `Bearer ${token}` }, payload: { token_id: 't1', model: 'm1', channel_id: 'c1' } })
  assert.equal(r.json().ok, true)
  r = await app.inject({ method: 'GET', url: '/api/channel-affinity/t1/m1', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.json().channel_id, 'c1')
  r = await app.inject({ method: 'POST', url: '/api/model-metadata/sync', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200)
})

test('Sprint-3/4：兑换码生成与核销 / 通知 / 系统任务', async () => {
  let r = await app.inject({ method: 'POST', url: '/api/redemption-codes', headers: { authorization: `Bearer ${token}` }, payload: { count: 2, quota: 50 } })
  assert.equal(r.statusCode, 200)
  const code = r.json().codes[0]
  assert.ok(code.startsWith('ATLAS-'))
  r = await app.inject({ method: 'POST', url: '/api/redemption-codes/redeem', headers: { authorization: `Bearer ${token}` }, payload: { code } })
  assert.equal(r.statusCode, 200)
  assert.equal(r.json().quota, 50)
  r = await app.inject({ method: 'POST', url: '/api/notifications', headers: { authorization: `Bearer ${token}` }, payload: { title: '测试通知', body: '内容' } })
  assert.equal(r.json().ok, true)
  r = await app.inject({ method: 'GET', url: '/api/notifications', headers: { authorization: `Bearer ${token}` } })
  assert.ok(r.json().data.length >= 1)
  r = await app.inject({ method: 'POST', url: '/api/system-tasks', headers: { authorization: `Bearer ${token}` }, payload: { kind: 'prune_affinity' } })
  assert.equal(r.json().ok, true)
  r = await app.inject({ method: 'POST', url: '/api/system-tasks/run', headers: { authorization: `Bearer ${token}` }, payload: { limit: 10 } })
  assert.equal(r.statusCode, 200)
})

test('Sprint-3/4 剩余：订阅/钱包/用户组/排行/2FA/策略/性能/备份', async () => {
  let r = await app.inject({ method: 'POST', url: '/api/subscriptions', headers: { authorization: `Bearer ${token}` }, payload: { username: 'admin', quota: 50, days: 30 } })
  assert.equal(r.statusCode, 200); assert.equal(r.json().ok, true)
  r = await app.inject({ method: 'GET', url: '/api/subscriptions', headers: { authorization: `Bearer ${token}` } })
  assert.ok(r.json().total >= 1)
  r = await app.inject({ method: 'GET', url: '/api/wallet/transactions', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200)
  r = await app.inject({ method: 'POST', url: '/api/wallet/topup', headers: { authorization: `Bearer ${token}` }, payload: { username: 'admin', delta: 10, reason: 'test' } })
  assert.equal(r.json().ok, true)
  r = await app.inject({ method: 'POST', url: '/api/user-groups', headers: { authorization: `Bearer ${token}` }, payload: { grp: 'default', model_id: '*', multiplier: 1 } })
  assert.equal(r.json().ok, true)
  r = await app.inject({ method: 'GET', url: '/api/analytics/rankings', headers: { authorization: `Bearer ${token}` } })
  assert.ok(Array.isArray(r.json().users))
  r = await app.inject({ method: 'POST', url: '/api/auth/2fa/enroll', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200); assert.ok(r.json().secret)
  r = await app.inject({ method: 'POST', url: '/api/request-policies', headers: { authorization: `Bearer ${token}` }, payload: { scope: 'global', target: '*', policy: { max_tokens: 32000 } } })
  assert.equal(r.json().ok, true)
  r = await app.inject({ method: 'GET', url: '/api/performance/metrics', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200)
  r = await app.inject({ method: 'POST', url: '/api/backup', headers: { authorization: `Bearer ${token}` }, payload: { note: 'test' } })
  assert.equal(r.json().ok, true)
  r = await app.inject({ method: 'GET', url: '/api/backup', headers: { authorization: `Bearer ${token}` } })
  assert.ok(r.json().data.length >= 1)
})

test('/health 与 /api/system/info 返回运行代码版本字段（git）', async () => {
  const r = await app.inject({ method: 'GET', url: '/health' })
  const j = r.json()
  assert.equal(r.statusCode, 200)
  assert.ok(j.git && typeof j.git === 'object', 'git 对象存在')
  for (const k of ['commit','branch','deployedAt','tag','version','builtAt','runtimeKey']) assert.ok(k in j.git, 'git.' + k)
  assert.ok('pid' in j && 'startedAt' in j)
  const info = await app.inject({ method: 'GET', url: '/api/system/info' })
  assert.equal(info.statusCode, 200)
  assert.ok(info.json().git && 'commit' in info.json().git)
})
