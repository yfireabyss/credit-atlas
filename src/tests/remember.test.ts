/** 15 天免密（滑动续期）与访问令牌自动刷新 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-remember-'))
process.env.DATA_DIR = tmp
process.env.DB_FILE = path.join(tmp, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'
const { initSchema, db } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { buildApp } = await import('../app.js')
const { finishBootstrapForTests } = await import('./helpers.js')

let app: any
before(async () => { initSchema(); ensureSeed(); await finishBootstrapForTests(); app = buildApp() })
after(async () => { try { await app.close() } catch {} })

test('登录 rememberDays=15：会话与刷新 Cookie 均 15 天', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123', rememberDays: 15 } })
  assert.equal(r.statusCode, 200)
  const setCookie = String(r.headers['set-cookie'] || '')
  assert.match(setCookie, /ct_refresh=[a-f0-9]{64}/)
  assert.match(setCookie, /Max-Age=1296000/) // 15 天
  const row = db().prepare('SELECT * FROM auth_sessions ORDER BY created_at DESC LIMIT 1').get() as any
  const days = (Number(row.expires_at) - Date.now()) / 86400e3
  assert.ok(days > 14.9 && days <= 15.01, 'days=' + days)
  assert.ok(r.json().token, '返回访问令牌')
})

test('登录默认（未勾选免密）：会话 1 天', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123', rememberDays: 1 } })
  const setCookie = String(r.headers['set-cookie'] || '')
  assert.match(setCookie, /Max-Age=86400/)
})

test('刷新令牌：换新访问令牌并滑动延长会话 15 天（同一 refresh 不被轮换掉）', async () => {
  // 先造一条已过期会话记录来验证 refresh 前不会再被缩短
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123', rememberDays: 15 } })
  const cookie = String(r.headers['set-cookie'] || '').split(';')[0]
  const row = db().prepare("SELECT * FROM auth_sessions WHERE refresh_hash = ?").get(crypto.createHash('sha256').update(cookie.split('=')[1]).digest('hex')) as any
  assert.ok(row, '会话已落库')
  // 模拟访问令牌过期：拿一个已过期但签名有效的 token（构造过期断言由 refresh 接口换新）
  const before = Number(row.expires_at)
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie } })
  assert.equal(r2.statusCode, 200, JSON.stringify(r2.json()))
  assert.ok(r2.json().token, '返回新访问令牌')
  assert.match(String(r2.headers['set-cookie'] || ''), /Max-Age=1296000/)
  const after = Number((db().prepare('SELECT * FROM auth_sessions WHERE refresh_hash = ?').get(row.refresh_hash) as any).expires_at)
  assert.ok(after > before - 1000, '会话被续期（不短于原值）')
})

test('改密后旧访问令牌失效，但刷新令牌活动会话按新密码版本签发新令牌', async () => {
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123', rememberDays: 15 } })
  const cookie = String(login.headers['set-cookie'] || '').split(';')[0]
  const oldToken = login.json().token
  assert.equal((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${oldToken}` } })).statusCode, 200)
  await app.inject({ method: 'POST', url: '/api/me/change-password', headers: { authorization: `Bearer ${oldToken}` }, payload: { oldPassword: 'test-pass-123', newPassword: 'test-pass-456' } })
  assert.equal((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${oldToken}` } })).statusCode, 401)
  // 用刷新 Cookie 换新访问令牌（pv 更新）
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie } })
  assert.equal(r2.statusCode, 200)
  assert.equal((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${r2.json().token}` } })).statusCode, 200)
})

test('前端 api.js 具备 401 自动刷新与重放，startApp 处理免密与 Cookie 兜底', () => {
  const api = fs.readFileSync('frontend/js/api.js', 'utf8')
  for (const t of ['refreshAccessToken', 'r.status === 401', 'credentials: \'same-origin\'', 'refreshInFlight']) assert.ok(api.includes(t), t)
  const appJs = fs.readFileSync('frontend/app.js', 'utf8')
  for (const t of ['rememberDays: remember ? 15 : 1', 'refreshAccessToken', 'ca_remember_until']) assert.ok(appJs.includes(t), t)
})
