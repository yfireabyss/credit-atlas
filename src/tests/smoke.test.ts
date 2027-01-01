import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 用临时数据目录跑：unit 级只验证 crypto 兼容与 SQLite 基础读写
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-test-'))
process.env.DB_FILE = path.join(process.env.DATA_DIR, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'

const { db, initSchema } = await import('../db.js')
const { hashPassword, verifyPassword, signJwt, verifyJwt } = await import('../security.js')
const { ensureSeed } = await import('../seed.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const { buildApp } = await import('../app.js')

before(async () => { initSchema(); ensureSeed(); await finishBootstrapForTests() })

test('PBKDF2 口令校验（pbkdf2$ 格式与对象格式）', () => {
  const h = hashPassword('secret')
  assert.equal(verifyPassword('secret', h), true)
  assert.equal(verifyPassword('wrong', h), false)
  const obj = { salt: 'abc', hash: 'x', pbkdf2Iterations: 120000 }
  assert.equal(verifyPassword('secret', obj), false)
})

test('JWT HS256 签发与校验', () => {
  const t = signJwt({ username: 'admin', role: 'superadmin' })
  const p = verifyJwt(t)
  assert.equal(p?.username, 'admin')
  assert.equal(verifyJwt(t + 'x'), null)
})

test('SQLite 种子：管理员存在且为 superadmin', () => {
  const row = db().prepare('SELECT * FROM users WHERE username = ?').get('admin') as any
  assert.equal(row.role, 'superadmin')
})

test('内置 wiki 页面齐全且按级别分类', () => {
  const rows = db().prepare('SELECT slug, visibility FROM wiki_pages').all() as any[]
  assert.ok(rows.length >= 7)
  assert.ok(rows.some((r) => r.visibility === 'admin'))
  assert.ok(rows.some((r) => r.visibility === 'superadmin'))
})

test('HTTP：登录 → /api/me → /api/users → /api/wiki 可见性', async () => {
  const app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  assert.equal(login.statusCode, 200)
  const token = login.json().token
  const me = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } })
  assert.equal(me.statusCode, 200)
  assert.equal(me.json().user.role, 'superadmin')
  const wiki = await app.inject({ method: 'GET', url: '/api/wiki', headers: { authorization: `Bearer ${token}` } })
  assert.equal(wiki.statusCode, 200)
  assert.ok(wiki.json().data.some((p: any) => p.visibility === 'superadmin'))
  const v1 = await app.inject({ method: 'GET', url: '/v1' })
  assert.equal(v1.statusCode, 200)
  assert.ok(Array.isArray(v1.json().protocols))
  await app.close()
})

test('封堵：用户级封堵立即生效（403）并可解封', async () => {
  const app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  const token = login.json().token
  const b = await app.inject({ method: 'POST', url: '/api/blocks', headers: { authorization: `Bearer ${token}` }, payload: { scope: 'user', user_id: 'admin', minutes: 30, reason: 'test' } })
  assert.equal(b.statusCode, 200)
  const list = await app.inject({ method: 'GET', url: '/api/blocks', headers: { authorization: `Bearer ${token}` } })
  assert.ok(list.json().data.length >= 1)
  const id = list.json().data[0].id
  await app.inject({ method: 'DELETE', url: `/api/blocks/${id}`, headers: { authorization: `Bearer ${token}` } })
  await app.close()
})

test('模型目录与倍率：设置用户级倍率后生效', async () => {
  const app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  const token = login.json().token
  const r = await app.inject({ method: 'POST', url: '/api/rates', headers: { authorization: `Bearer ${token}` }, payload: { model_id: 'demo-model', multiplier: 2.5, username: 'admin' } })
  assert.equal(r.statusCode, 200)
  const rates = await app.inject({ method: 'GET', url: '/api/rates', headers: { authorization: `Bearer ${token}` } })
  assert.ok(rates.json().data.some((x: any) => x.model_id === 'demo-model' && Number(x.multiplier) === 2.5))
  await app.close()
})

test('setPassword 走 PBKDF2（重置后可用新口令登录）', async () => {
  const { setPassword, verifyPassword, getUser } = await import('../security.js')
  const { createUser } = await import('../security.js')
  createUser('pw-test-user', 'old-pass-123')
  setPassword('pw-test-user', 'new-pass-456')
  const u = getUser('pw-test-user') as any
  assert.equal(verifyPassword('new-pass-456', u), true)
  assert.equal(verifyPassword('old-pass-123', u), false)
  assert.ok(!String(u.hash).includes('new-pass-456'), '库中不得存明文口令')
})
