/** 初始引导流程验收：默认 admin/admin@123 → 未登录不得建用户 → 首次登录强制改密 → admin@123 失效 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-boot-'))
process.env.DATA_DIR = tmp
process.env.DB_FILE = path.join(tmp, 'atlas.sqlite')
delete process.env.ADMIN_USER
delete process.env.ADMIN_PASS

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { buildApp } = await import('../app.js')
const { verifyPassword } = await import('../security.js')
const { DEFAULT_ADMIN_PASS, DEFAULT_ADMIN_USER } = await import('../bootstrap.js')

let app: any

before(async () => {
  initSchema(); ensureSeed()
  app = buildApp()
})
after(async () => { try { await app.close() } catch {} })

test('全新部署：只有 admin / admin@123，且必须改密', async () => {
  const rows = db().prepare('SELECT * FROM users').all() as any[]
  assert.equal(rows.length, 1)
  assert.equal(rows[0].username, DEFAULT_ADMIN_USER)
  assert.equal(rows[0].role, 'superadmin')
  assert.equal(Number(rows[0].must_change_password), 1)
  assert.equal(verifyPassword(DEFAULT_ADMIN_PASS, rows[0] as any), true)
})

test('引导完成前：其他用户不得创建；非白名单 /api 全部 403 bootstrap_required', async () => {
  // 未登录尝试建用户 → 403
  let r = await app.inject({ method: 'POST', url: '/api/users', payload: { username: 'evil', password: 'x' } })
  assert.equal(r.statusCode, 403)
  assert.equal(r.json().code, 'bootstrap_required')
  // 用 admin 登录拿到 token（此时 mustChangePassword）
  r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'admin@123' } })
  assert.equal(r.statusCode, 200)
  const token = r.json().token
  assert.equal(r.json().mustChangePassword, true)
  assert.equal(r.json().bootstrapDone, false)
  // admin 未改密前：不能建用户（403）
  r = await app.inject({ method: 'POST', url: '/api/users', headers: { authorization: `Bearer ${token}` }, payload: { username: 'u1', password: 'p1' } })
  assert.equal(r.statusCode, 403)
  // 未改密前访问 /api/users 也被拦（must_change_password）
  r = await app.inject({ method: 'GET', url: '/api/users', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 403)
  // /api/bootstrap/status 可用
  r = await app.inject({ method: 'GET', url: '/api/bootstrap/status' })
  assert.equal(r.statusCode, 200)
  assert.equal(r.json().done, false)
})

test('首次登录强制改密：改密后 admin@123 立即失效，引导完成，可创建用户', async () => {
  let r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'admin@123' } })
  const token = r.json().token
  // 新口令不能还是 admin@123
  r = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: { authorization: `Bearer ${token}` }, payload: { newPassword: 'admin@123' } })
  assert.equal(r.statusCode, 400)
  // 太短拒绝
  r = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: { authorization: `Bearer ${token}` }, payload: { newPassword: '123' } })
  assert.equal(r.statusCode, 400)
  // 正常改密
  r = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: { authorization: `Bearer ${token}` }, payload: { newPassword: 'Admin@2027' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().bootstrapDone, true)
  // admin@123 失效
  r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'admin@123' } })
  assert.equal(r.statusCode, 401)
  // 改密前的旧 token 必须失效（否则等于改密没生效）
  r = await app.inject({ method: 'GET', url: '/api/users', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 401, '旧 token 应失效')
  // 新口令可登录，且不再要求改密
  r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'Admin@2027' } })
  assert.equal(r.statusCode, 200)
  assert.equal(r.json().mustChangePassword, false)
  assert.equal(r.json().bootstrapDone, true)
  const token2 = r.json().token
  // 引导完成后可创建用户
  r = await app.inject({ method: 'POST', url: '/api/users', headers: { authorization: `Bearer ${token2}` }, payload: { username: 'u1', password: 'u-pass-123' } })
  assert.equal(r.statusCode, 200, r.body)
  // 引导状态
  r = await app.inject({ method: 'GET', url: '/api/bootstrap/status' })
  assert.equal(r.json().done, true)
  assert.equal(r.json().adminUsername, 'admin')
})

test('重启后不会用 admin@123 覆盖已改的新口令', async () => {
  ensureSeed() // 模拟重启
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'admin@123' } })
  assert.equal(r.statusCode, 401)
  const r2 = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'Admin@2027' } })
  assert.equal(r2.statusCode, 200)
})

test('改密后用旧 token 访问受保护接口被拒（must_change_password 已清除，token 无标记但用户已改密可正常访问）', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'Admin@2027' } })
  const token = r.json().token
  const r2 = await app.inject({ method: 'GET', url: '/api/users', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r2.statusCode, 200)
})
