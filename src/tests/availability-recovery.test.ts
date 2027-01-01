/** 可用性清单「模型 × 平台」语义 + 失败分类 + 恢复时间自动放回 + 并行恢复调度 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-avail-'))
process.env.DATA_DIR = tmp
process.env.DB_FILE = path.join(tmp, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'

const { initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const av = await import('../availability.js')
const rec = await import('../recovery.js')

let app: any
let token = ''

before(async () => {
  initSchema(); ensureSeed()
  const { finishBootstrapForTests } = await import('./helpers.js')
  await finishBootstrapForTests()
  const { buildApp } = await import('../app.js')
  app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  token = login.json().token
})
after(async () => { try { await app.close() } catch {} })

test('失败分类：额度用完 → 次日签到后；限流 → 解析 reset / 指数退避；凭据失效 → 次日；其它 → 指数退避', () => {
  const now = Date.UTC(2027, 0, 1, 8, 0, 0)
  const q = rec.classifyFailure({ message: 'insufficient_quota: 今日积分已用完', status: 402 }, 1, now)
  assert.equal(q.kind, 'quota_exhausted')
  assert.ok(q.recoverAt > now && q.note.includes('签到后'))
  const r = rec.classifyFailure({ message: 'rate limit: retry-after: 120', status: 429 }, 1, now)
  assert.equal(r.kind, 'rate_limited')
  assert.equal(r.recoverAt, now + 120_000)
  const r2 = rec.classifyFailure({ message: 'too many requests 429', status: 429 }, 2, now)
  assert.equal(r2.kind, 'rate_limited')
  assert.equal(r2.recoverAt, now + 120_000) // 第二次退避 60s * 2^1
  const a = rec.classifyFailure({ message: '401 Unauthorized token expired', status: 401 }, 1, now)
  assert.equal(a.kind, 'auth')
  const t = rec.classifyFailure({ message: 'Internal shim error', status: 502 }, 1, now)
  assert.equal(t.kind, 'transient')
  assert.equal(t.recoverAt, now + 60_000)
  const t3 = rec.classifyFailure({ message: '500 Internal', status: 500 }, 3, now)
  assert.equal(t3.recoverAt, now + 240_000) // 封顶前 60s*2^2
})

test('markModelFailure：同一模型在不同平台独立标记；恢复时间写入 next_retry_at', () => {
  av.resetAvailability()
  const now = Date.now()
  const m1 = av.markModelFailure('platform-a', 'deepseek-v4', { message: 'rate limit retry-after: 60', status: 429 }, 20)
  assert.equal(m1.kind, 'rate_limited')
  const rowsA = av.getModelAvailability('platform-a', 'deepseek-v4')
  assert.equal(rowsA?.state, 'unavailable')
  assert.equal(rowsA?.kind, 'rate_limited')
  assert.ok(Number(rowsA?.next_retry_at) > now)
  // 另一个平台同模型不受影响
  assert.equal(av.isModelAvailable('platform-b', 'deepseek-v4'), true)
  // 额度用完 → 次日恢复
  const m2 = av.markModelFailure('platform-c', 'deepseek-v4', { message: 'insufficient_quota 积分不足', status: 402 }, 10)
  assert.equal(m2.kind, 'quota_exhausted')
  const rec = new Date(m2.recoverAt)
  assert.equal(rec.getHours(), 0)
  assert.equal(rec.getMinutes(), 10)
  assert.ok(m2.recoverAt > Date.now())
})

test('到期自动放回：直接把 next_retry_at 调到过去再读', async () => {
  av.resetAvailability()
  av.markModelFailure('p1', 'm1', { message: 'too many requests', status: 429 }, 5)
  assert.equal(av.isModelAvailable('p1', 'm1'), false)
  const { db } = await import('../db.js')
  db().prepare('UPDATE model_availability SET next_retry_at = ? WHERE provider=? AND model_id=?').run(Date.now() - 1000, 'p1', 'm1')
  assert.equal(av.isModelAvailable('p1', 'm1'), true, '到期后应自动放回')
  const row = av.getModelAvailability('p1', 'm1')
  assert.equal(row?.state, 'available')
  assert.equal(Number(row?.fail_count), 0)
})

test('reapExpired 批量放回并返回条数；成功恢复清除失败元信息', async () => {
  av.resetAvailability()
  for (let i = 0; i < 3; i++) av.markModelFailure('p2', 'm' + i, { message: 'timeout', status: 504 }, 1)
  const { db } = await import('../db.js')
  db().prepare("UPDATE model_availability SET next_retry_at = ? WHERE provider='p2'").run(Date.now() - 10)
  const n = av.reapExpired()
  assert.ok(n >= 3)
  const ov = av.availabilityOverview()
  assert.equal(ov.models.unavailable.filter((m: any) => m.provider === 'p2').length, 0)
  // 成功恢复
  av.markModelFailure('p3', 'm', { message: 'err', status: 500 }, 1)
  av.setModelAvailability('p3', 'm', 'available')
  const r = av.getModelAvailability('p3', 'm')
  assert.equal(r?.state, 'available'); assert.equal(r?.kind, ''); assert.equal(Number(r?.next_retry_at), 0)
})

test('availabilityOverview 不可用清单带恢复信息（recoverable / remaining_ms / kind / retry_note）', () => {
  av.resetAvailability()
  av.markModelFailure('pa', 'mX', { message: 'rate limit retry-after: 120', status: 429 }, 30)
  const ov = av.availabilityOverview()
  const u = ov.models.unavailable.find((m: any) => m.provider === 'pa')
  assert.ok(u)
  assert.equal(u.kind, 'rate_limited')
  assert.equal(u.recoverable, true)
  assert.ok(u.remaining_ms > 0)
  assert.ok(String(u.retry_note).includes('解封'))
})

test('HTTP：/api/availability/overview 返回恢复时间字段', async () => {
  av.resetAvailability()
  av.markModelFailure('pb', 'mY', { message: 'insufficient_quota', status: 402 }, 10)
  const r = await app.inject({ method: 'GET', url: '/api/availability/overview', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200)
  const j = r.json()
  const hit = j.models.unavailable.find((m: any) => m.provider === 'pb')
  assert.ok(hit)
  assert.equal(hit.kind, 'quota_exhausted')
  assert.ok(String(hit.retry_note).includes('签到'))
})
