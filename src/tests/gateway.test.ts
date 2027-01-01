import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-gw-'))
process.env.DB_FILE = path.join(process.env.DATA_DIR, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const { buildApp } = await import('../app.js')
const { getPlatform, savePlatform } = await import('../platform-state.js')

let mock: http.Server
let mockPort = 0
let upstreamCalls: any[] = []

before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  // 起一个 mock OpenAI 上游
  mock = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      upstreamCalls.push({ url: req.url, body })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'cmpl', choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 100, completion_tokens: 200 } }))
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => { mockPort = (mock.address() as any).port; r() }))
  mock.unref()
  // 装配平台数据：一个 exposed 模型 + 一个绑定 + upstream
  const doc: any = getPlatform()
  doc.models = { entries: [{ id: 'demo-model', name: 'Demo Model', exposed: true, bindings: { workbuddy: { modelId: 'demo-model', enabled: true, creditMultiplier: 2 } } }] }
  doc.settings = { ...(doc.settings || {}), upstreamBaseUrl: `http://127.0.0.1:${mockPort}/v1` }
  savePlatform(doc)
  // 给 admin 充值（superadmin 余额无限，仍记录已用）
  db().prepare("UPDATE users SET credits = 1000 WHERE username = 'admin'").run()
})

test('虚拟 Key 创建 + /v1/models 返回倍率', async () => {
  const app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  const token = login.json().token
  const k = await app.inject({ method: 'POST', url: '/api/platform/virtual-keys', headers: { authorization: `Bearer ${token}` }, payload: { name: 't' } })
  const secret = k.json().secret
  assert.ok(secret.startsWith('cp_'))
  const m = await app.inject({ method: 'GET', url: '/v1/models', headers: { authorization: `Bearer ${secret}` } })
  assert.equal(m.statusCode, 200)
  const item = m.json().data.find((x: any) => x.id === 'demo-model-wb')
  assert.ok(item, JSON.stringify(m.json()))
  assert.equal(item.credit_multiplier, 2)
  // 请求转发 + 积分扣减
  const before = db().prepare("SELECT used_credits FROM users WHERE username='admin'").get() as any
  const r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'demo-model-wb', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 200, r.body)
  const after = db().prepare("SELECT used_credits FROM users WHERE username='admin'").get() as any
  assert.ok(Number(after.used_credits) > Number(before.used_credits), '超级管理员应累计已用积分')
  await app.close()
})

test('封堵命中返回 403 model_forbidden_for_user', async () => {
  const app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  const token = login.json().token
  const k = await app.inject({ method: 'POST', url: '/api/platform/virtual-keys', headers: { authorization: `Bearer ${token}` }, payload: { name: 't2' } })
  const secret = k.json().secret
  // 找刚创建的 key 的 owner=admin
  await app.inject({ method: 'POST', url: '/api/blocks', headers: { authorization: `Bearer ${token}` }, payload: { scope: 'user_model', user_id: 'admin', model_id: 'demo-model-wb', minutes: 30 } })
  const r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'demo-model-wb', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 403)
  assert.equal(r.json().error.code, 'model_forbidden_for_user')
  await app.close()
})

test('协议面：/v1/responses 与 /v1/messages 经 mock 上游可通', async () => {
  db().prepare('DELETE FROM traffic_blocks').run()
  const app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  const token = login.json().token
  const k = await app.inject({ method: 'POST', url: '/api/platform/virtual-keys', headers: { authorization: `Bearer ${token}` }, payload: { name: 'proto' } })
  const secret = k.json().secret
  let r = await app.inject({ method: 'POST', url: '/v1/responses', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'demo-model-wb', input: 'hi' } })
  assert.equal(r.statusCode, 200, r.body)
  r = await app.inject({ method: 'POST', url: '/v1/messages', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'demo-model-wb', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 200, r.body)
  await app.close()
})

test('封堵：user_provider 命中 403；过期封堵不生效', async () => {
  db().prepare('DELETE FROM traffic_blocks').run()
  const app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  const token = login.json().token
  const k = await app.inject({ method: 'POST', url: '/api/platform/virtual-keys', headers: { authorization: `Bearer ${token}` }, payload: { name: 'prov' } })
  const secret = k.json().secret
  // 过期封堵：不生效
  db().prepare('INSERT INTO traffic_blocks (scope, user_id, model_id, provider_id, until_ms, reason, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('user_provider', 'admin', '', 'workbuddy', Date.now() - 5000, 'expired', 'test', new Date().toISOString())
  let r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'demo-model-wb', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 200, r.body)
  // 生效的 user_provider 封堵
  r = await app.inject({ method: 'POST', url: '/api/blocks', headers: { authorization: `Bearer ${token}` }, payload: { scope: 'user_provider', user_id: 'admin', provider_id: 'workbuddy', minutes: 30, reason: 'prov-block' } })
  assert.equal(r.statusCode, 200)
  r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'demo-model-wb', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 403)
  assert.equal(r.json().error.code, 'provider_forbidden_for_user')
  await app.close()
})
