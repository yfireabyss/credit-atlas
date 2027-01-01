/** 用户邮箱 / 自助改密 / 超级管理员无限余额 验收 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-profile-'))
process.env.DATA_DIR = tmp
process.env.DB_FILE = path.join(tmp, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { buildApp } = await import('../app.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const { chargeUser } = await import('../credits.js')

let app: any
let token = ''

before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  token = login.json().token
})
after(async () => { try { await app.close() } catch {} })

test('超级管理员余额无限：可零余额调用、不扣 credits、只累计已用；充值/扣减被拒', async () => {
  // 把 superadmin 的 credits 设成 0，仍应能扣费成功
  db().prepare("UPDATE users SET credits = 0, used_credits = 0, total_credits = 0 WHERE username = 'admin'").run()
  assert.equal(chargeUser('admin', 12.5, 'm'), true, 'superadmin 余额为 0 也应能扣费')
  const row = db().prepare("SELECT credits, used_credits, total_credits FROM users WHERE username='admin'").get() as any
  assert.equal(Number(row.credits), 0, '余额不被扣减')
  assert.equal(Number(row.used_credits), 12.5, '已用积分累计')
  // 管理接口禁止给 superadmin 调整积分
  const r = await app.inject({ method: 'POST', url: '/api/users/admin/credits', headers: { authorization: `Bearer ${token}` }, payload: { delta: 100, reason: 'x' } })
  assert.equal(r.statusCode, 400)
  assert.equal(r.json().code, 'unlimited_credits')
  // 普通用户仍受余额约束
  db().prepare("UPDATE users SET role='user', credits = 5 WHERE username='admin'").run()
  assert.equal(chargeUser('admin', 10, 'm'), false, '普通用户余额不足应失败')
  db().prepare("UPDATE users SET role='superadmin' WHERE username='admin'").run()
})

test('/api/users 与 /api/me 返回 email 与 unlimitedCredits 标记', async () => {
  db().prepare("UPDATE users SET email = 'admin@example.com' WHERE username='admin'").run()
  let r = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200)
  assert.equal(r.json().user.email, 'admin@example.com')
  assert.equal(r.json().user.unlimitedCredits, true)
  r = await app.inject({ method: 'GET', url: '/api/users', headers: { authorization: `Bearer ${token}` } })
  const admin = r.json().data.find((u: any) => u.username === 'admin')
  assert.equal(admin.email, 'admin@example.com')
  assert.equal(admin.unlimitedCredits, true)
})

test('用户自助设置邮箱（格式校验）+ 管理员可维护邮箱', async () => {
  let r = await app.inject({ method: 'PATCH', url: '/api/me/profile', headers: { authorization: `Bearer ${token}` }, payload: { email: 'bad-email' } })
  assert.equal(r.statusCode, 400)
  assert.equal(r.json().code, 'invalid_email')
  r = await app.inject({ method: 'PATCH', url: '/api/me/profile', headers: { authorization: `Bearer ${token}` }, payload: { email: 'me@example.org' } })
  assert.equal(r.statusCode, 200)
  assert.equal(r.json().email, 'me@example.org')
  // 管理员创建用户时带邮箱、PATCH 改邮箱
  r = await app.inject({ method: 'POST', url: '/api/users', headers: { authorization: `Bearer ${token}` }, payload: { username: 'mailuser', password: 'pass-12345', role: 'user', email: 'm@example.com' } })
  assert.equal(r.statusCode, 200, r.body)
  r = await app.inject({ method: 'PATCH', url: '/api/users/mailuser', headers: { authorization: `Bearer ${token}` }, payload: { email: 'm2@example.com' } })
  assert.equal(r.statusCode, 200)
  const u = db().prepare("SELECT email FROM users WHERE username='mailuser'").get() as any
  assert.equal(u.email, 'm2@example.com')
})

test('自助改密：需当前密码、新密码≥8位；改后旧密码失效、旧 token 失效', async () => {
  let r = await app.inject({ method: 'POST', url: '/api/me/change-password', headers: { authorization: `Bearer ${token}` }, payload: { oldPassword: 'wrong-old', newPassword: 'newpass-123' } })
  assert.equal(r.statusCode, 400)
  assert.equal(r.json().code, 'wrong_password')
  r = await app.inject({ method: 'POST', url: '/api/me/change-password', headers: { authorization: `Bearer ${token}` }, payload: { oldPassword: 'test-pass-123', newPassword: 'short' } })
  assert.equal(r.statusCode, 400)
  assert.equal(r.json().code, 'password_too_short')
  r = await app.inject({ method: 'POST', url: '/api/me/change-password', headers: { authorization: `Bearer ${token}` }, payload: { oldPassword: 'test-pass-123', newPassword: 'newpass-123' } })
  assert.equal(r.statusCode, 200, r.body)
  // 旧 token 立即失效（password_version 递增）
  r = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 401)
  // 旧密码登录失败，新密码成功
  r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  assert.equal(r.statusCode, 401)
  r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'newpass-123' } })
  assert.equal(r.statusCode, 200)
  token = r.json().token
})
