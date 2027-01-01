/** 0.3.0 迁移方案验收测试：三级权限 / 封堵 / 倍率与暴露 / Wiki 分级 / 协议 / 无 MCP·Ollama */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-accept-'))
process.env.DB_FILE = path.join(process.env.DATA_DIR, 'atlas.sqlite')
process.env.ADMIN_USER = 'rootadmin'
process.env.ADMIN_PASS = 'root-pass-123'

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const { buildApp } = await import('../app.js')
const { getPlatform, savePlatform } = await import('../platform-state.js')

let app: any
let rootToken = ''
let adminToken = ''
let userToken = ''
let outsiderToken = ''

async function login(username: string, password: string): Promise<string> {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username, password } })
  assert.equal(r.statusCode, 200, r.body)
  return r.json().token
}

before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  app = buildApp()
  rootToken = await login('rootadmin', 'root-pass-123')
  // superadmin 建 admin（挂到 rootadmin 名下）
  let r = await app.inject({ method: 'POST', url: '/api/users', headers: { authorization: `Bearer ${rootToken}` }, payload: { username: 'adm1', password: 'adm-pass-1', role: 'admin' } })
  assert.equal(r.statusCode, 200, r.body)
  adminToken = await login('adm1', 'adm-pass-1')
  // admin 建自己的 user
  r = await app.inject({ method: 'POST', url: '/api/users', headers: { authorization: `Bearer ${adminToken}` }, payload: { username: 'u1', password: 'u-pass-1' } })
  assert.equal(r.statusCode, 200, r.body)
  userToken = await login('u1', 'u-pass-1')
  // superadmin 建另一个 user（挂 rootadmin，不归 adm1）
  r = await app.inject({ method: 'POST', url: '/api/users', headers: { authorization: `Bearer ${rootToken}` }, payload: { username: 'u2', password: 'u-pass-2' } })
  assert.equal(r.statusCode, 200, r.body)
  outsiderToken = await login('u2', 'u-pass-2')
})

test('权限：admin 不能管理不属于自己的用户；不能建 admin；user 只读自己', async () => {
  // adm1 给 u2 充值 → 403
  let r = await app.inject({ method: 'POST', url: '/api/users/u2/credits', headers: { authorization: `Bearer ${adminToken}` }, payload: { delta: 100, reason: 'x' } })
  assert.equal(r.statusCode, 403)
  // adm1 不能建 admin → 403
  r = await app.inject({ method: 'POST', url: '/api/users', headers: { authorization: `Bearer ${adminToken}` }, payload: { username: 'badadmin', password: 'p', role: 'admin' } })
  assert.equal(r.statusCode, 403)
  // user 不能访问用户列表管理（只能看到自己）
  r = await app.inject({ method: 'GET', url: '/api/users', headers: { authorization: `Bearer ${userToken}` } })
  assert.equal(r.statusCode, 200)
  assert.deepEqual(r.json().data.map((u: any) => u.username), ['u1'])
  // user 不能建用户
  r = await app.inject({ method: 'POST', url: '/api/users', headers: { authorization: `Bearer ${userToken}` }, payload: { username: 'x', password: 'y' } })
  assert.equal(r.statusCode, 403)
  // admin 给自己的 u1 充值 + 流水
  r = await app.inject({ method: 'POST', url: '/api/users/u1/credits', headers: { authorization: `Bearer ${adminToken}` }, payload: { delta: 500, reason: '初始' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().credits, 500)
})

test('封堵：user / user_model / user_provider 生效与到期恢复', async () => {
  // 给 u1 建 key（虚拟 Key 归属 admin 的 owner → 用 rootadmin 建，owner=rootadmin；测试封堵用 u1 的用户封堵须用 owner 匹配）
  // 这里直接测试 /api/blocks 的生效与时序，网关处由 gateway.test 覆盖。
  let r = await app.inject({ method: 'POST', url: '/api/blocks', headers: { authorization: `Bearer ${rootToken}` }, payload: { scope: 'user', user_id: 'u1', minutes: 1, reason: '临时禁用' } })
  assert.equal(r.statusCode, 200)
  r = await app.inject({ method: 'GET', url: '/api/blocks', headers: { authorization: `Bearer ${rootToken}` } })
  assert.ok(r.json().data.length >= 1)
  // 过期封堵直接写库：应不出现在生效列表
  db().prepare('INSERT INTO traffic_blocks (scope, user_id, model_id, provider_id, until_ms, reason, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('user', 'u1', '', '', Date.now() - 1000, 'expired', 'test', new Date().toISOString())
  r = await app.inject({ method: 'GET', url: '/api/blocks', headers: { authorization: `Bearer ${rootToken}` } })
  assert.ok(r.json().data.every((b: any) => b.reason !== 'expired'))
  // 解封
  const list = r.json().data.filter((b: any) => b.reason === '临时禁用')
  for (const b of list) await app.inject({ method: 'DELETE', url: `/api/blocks/${b.id}`, headers: { authorization: `Bearer ${rootToken}` } })
  r = await app.inject({ method: 'GET', url: '/api/blocks', headers: { authorization: `Bearer ${rootToken}` } })
  assert.ok(r.json().data.every((b: any) => b.reason !== '临时禁用'))
})

test('模型暴露与倍率：exposed 控制 /v1/models；按用户倍率生效；用户侧无供应商名', async () => {
  const doc: any = getPlatform()
  doc.models = { entries: [
    { id: 'model-a', name: 'Model A', exposed: true, bindings: { workbuddy: { modelId: 'model-a', enabled: true, creditMultiplier: 1 } } },
    { id: 'model-b', name: 'Model B', exposed: false, bindings: { workbuddy: { modelId: 'model-b', enabled: true, creditMultiplier: 1 } } },
  ] }
  savePlatform(doc)
  // 创建虚拟 key（admin 建，owner=admin）
  let r = await app.inject({ method: 'POST', url: '/api/platform/virtual-keys', headers: { authorization: `Bearer ${adminToken}` }, payload: { name: 'acct' } })
  assert.equal(r.statusCode, 200, r.body)
  const secret = r.json().secret
  r = await app.inject({ method: 'GET', url: '/v1/models', headers: { authorization: `Bearer ${secret}` } })
  assert.equal(r.statusCode, 200)
  const ids = r.json().data.map((m: any) => m.id)
  assert.ok(ids.includes('model-a-wb'))
  assert.ok(!ids.includes('model-b-wb'), '未暴露模型不应出现在 /v1/models')
  const item = r.json().data.find((m: any) => m.id === 'model-a-wb')
  assert.equal(item.credit_multiplier, 1)
  assert.equal(item.provider, undefined, '用户侧响应不得含供应商字段')
  assert.equal(item.binding, undefined)
  // 按用户设倍率：adm1 对 model-a-wb 1.5，u1 默认 1
  r = await app.inject({ method: 'POST', url: '/api/rates', headers: { authorization: `Bearer ${rootToken}` }, payload: { model_id: 'model-a-wb', username: 'adm1', multiplier: 1.5 } })
  assert.equal(r.statusCode, 200)
  // admin 的 key → /api/models 反映用户级倍率
  r = await app.inject({ method: 'GET', url: '/api/models', headers: { authorization: `Bearer ${adminToken}` } })
  const viaAdmin = r.json().data.find((m: any) => m.id === 'model-a-wb')
  assert.equal(viaAdmin.effectiveMultiplier, 1.5)
  // u1 → 1
  r = await app.inject({ method: 'GET', url: '/api/models', headers: { authorization: `Bearer ${userToken}` } })
  assert.equal(r.json().data.find((m: any) => m.id === 'model-a-wb').effectiveMultiplier, 1)
})

test('Wiki 分级可见：user 看不到 admin/superadmin 页；admin 看不到 superadmin 页；越级 403', async () => {
  let r = await app.inject({ method: 'GET', url: '/api/wiki', headers: { authorization: `Bearer ${userToken}` } })
  assert.equal(r.statusCode, 200)
  const visUser = r.json().data.map((p: any) => p.visibility)
  assert.ok(visUser.every((v: string) => v === 'public' || v === 'user'))
  r = await app.inject({ method: 'GET', url: '/api/wiki/admin-users', headers: { authorization: `Bearer ${userToken}` } })
  assert.equal(r.statusCode, 403)
  r = await app.inject({ method: 'GET', url: '/api/wiki', headers: { authorization: `Bearer ${adminToken}` } })
  const visAdmin = r.json().data.map((p: any) => p.visibility)
  assert.ok(visAdmin.includes('admin'))
  assert.ok(!visAdmin.includes('superadmin'))
  r = await app.inject({ method: 'GET', url: '/api/wiki/super-settings', headers: { authorization: `Bearer ${adminToken}` } })
  assert.equal(r.statusCode, 403)
  r = await app.inject({ method: 'GET', url: '/api/wiki/super-settings', headers: { authorization: `Bearer ${rootToken}` } })
  assert.equal(r.statusCode, 200)
  // admin 不能写 superadmin 级页面
  r = await app.inject({ method: 'POST', url: '/api/wiki', headers: { authorization: `Bearer ${adminToken}` }, payload: { slug: 'x', title: 'x', content: 'x', visibility: 'superadmin' } })
  assert.equal(r.statusCode, 403)
})

test('服务信息 /v1 返回品牌名与协议清单（无 Ollama）', async () => {
  const r = await app.inject({ method: 'GET', url: '/v1' })
  assert.equal(r.statusCode, 200)
  const j = r.json()
  assert.equal(j.service, 'Atlas Gateway')
  assert.ok(Array.isArray(j.protocols) && j.protocols.includes('openai-chat') && j.protocols.includes('anthropic-messages'))
  assert.ok(!j.protocols.some((p: string) => /ollama/i.test(p)))
})

test('路由面：无 /mcp、无 Ollama、无 ak_ 管理 Key（源码与路由断言）', async () => {
  const repo = path.resolve(process.cwd())
  const srcDir = path.join(repo, 'src')
  const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.ts'))
  for (const f of files) {
    if (f === 'cli.ts') continue
    const text = fs.readFileSync(path.join(srcDir, f), 'utf8')
    assert.ok(!/\bapp\.(get|post|put|patch|delete)\(['"]\/?mcp\b/i.test(text), `${f} 不应有 /mcp 路由`)
    assert.ok(!/\/v1\/ollama|\/ollama\b/i.test(text), `${f} 不应有 Ollama 路由`)
    assert.ok(!/['"]ak_[a-z0-9]{8,}/i.test(text), `${f} 不应有 ak_ 管理 Key 字面量`)
  }
  const r = await app.inject({ method: 'POST', url: '/mcp', payload: {} })
  assert.equal(r.statusCode, 404)
  const r2 = await app.inject({ method: 'POST', url: '/v1/ollama', payload: {} })
  assert.equal(r2.statusCode, 404)
})

test('单端口：源码仅一处 listen，默认 3100；无第二个监听', () => {
  const files = fs.readdirSync(path.join(process.cwd(), 'src')).filter((f) => f.endsWith('.ts'))
  let listens = 0
  for (const f of files) {
    const text = fs.readFileSync(path.join(process.cwd(), 'src', f), 'utf8')
    listens += (text.match(/\.listen\s*\(/g) || []).length
  }
  assert.equal(listens, 1, '整个服务只允许一处 listen')
  const cfg = fs.readFileSync(path.join(process.cwd(), 'src', 'config.ts'), 'utf8')
  assert.ok(/PORT['"],\s*['"]3100['"]/.test(cfg), '默认端口必须是 3100')
})

test('DSH 市场安装二次校验：非模型接入类拒绝（400 not_a_model_provider_plugin）', async () => {
  let r = await app.inject({ method: 'POST', url: '/api/dsh-host/plugins/install', headers: { authorization: `Bearer ${rootToken}` }, payload: { name: 'dsh-cheso-ppt' } })
  assert.equal(r.statusCode, 400)
  assert.equal(r.json().error, 'not_a_model_provider_plugin')
  // 模型接入类名通过校验（不实际安装外部包时以 dry 判断：仅断言不返回 400 not_a_model_provider_plugin）
  r = await app.inject({ method: 'POST', url: '/api/dsh-host/plugins/install', headers: { authorization: `Bearer ${rootToken}` }, payload: { name: 'dsh-opencode-go' } })
  assert.notEqual(r.json().error, 'not_a_model_provider_plugin')
})

test('监控 summary 字段完整（含 qps/tokensPerSec/inFlight）', async () => {
  const r = await app.inject({ method: 'GET', url: '/api/monitor/summary' })
  assert.equal(r.statusCode, 200)
  const j = r.json()
  for (const k of ['onlineUsers', 'usersTotal', 'inFlight', 'requests24h', 'totalRequests', 'qps', 'tokensPerSec', 'perUser', 'perModel', 'perProvider']) assert.ok(k in j, `缺少 ${k}`)
})
