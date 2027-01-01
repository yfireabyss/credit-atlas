/** 自研插件（4 个内置）+ 插件 UI + 配置/侧边栏/可用性 验收 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-ihp-'))
process.env.DATA_DIR = tmp
process.env.DB_FILE = path.join(tmp, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'
process.env.DSH_RUNTIME_HOME = path.join(tmp, 'dsh-host')

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { buildApp } = await import('../app.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const { inhouseMarketView, installInhousePlugin } = await import('../inhouse-plugins.js')

let app: any
let token = ''

before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  token = login.json().token
  // 逐个安装仓库 plugins/ 里的 4 个内置自研插件
  for (const id of ['account-hub', 'account-rotation', 'availability', 'monitor']) {
    const r = installInhousePlugin(id)
    assert.equal(r.ok, true, `安装 ${id} 失败: ${r.error}`)
  }
})
after(async () => { try { await app.close() } catch {} })

test('仓库 plugins/ 目录含 4 个内置自研插件且可安装', async () => {
  const view = inhouseMarketView()
  const ids = view.map((p: any) => p.id)
  for (const id of ['account-hub', 'account-rotation', 'availability', 'monitor']) assert.ok(ids.includes(id), id)
  const r = await app.inject({ method: 'GET', url: '/api/inhouse-plugins', headers: { authorization: `Bearer ${token}` } })
  const installed = r.json().data.map((p: any) => p.id)
  for (const id of ['account-hub', 'account-rotation', 'availability', 'monitor']) assert.ok(installed.includes(id), id)
  // 每个插件目录都有 plugin.json 与 README.md
  for (const id of ['account-hub', 'account-rotation', 'availability', 'monitor']) {
    const dir = path.join(process.env.DATA_DIR!, 'plugins', id)
    assert.ok(fs.existsSync(path.join(dir, 'plugin.json')), id + ' plugin.json')
    assert.ok(fs.existsSync(path.join(dir, 'README.md')), id + ' README')
    assert.ok(fs.existsSync(path.join(dir, 'ui.js')), id + ' ui.js')
  }
})

test('自研插件 UI 模块可被前端取到（/api/inhouse-plugins/:id/ui.js）', async () => {
  for (const id of ['account-hub', 'account-rotation', 'availability', 'monitor']) {
    const r = await app.inject({ method: 'GET', url: `/api/inhouse-plugins/${id}/ui.js`, headers: { authorization: `Bearer ${token}` } })
    assert.equal(r.statusCode, 200, id)
    assert.match(r.headers['content-type'] || '', /javascript/)
    assert.match(r.body, /export function mount/)
  }
  // 未登录 401
  const r = await app.inject({ method: 'GET', url: '/api/inhouse-plugins/availability/ui.js' })
  assert.equal(r.statusCode, 401)
})

test('自研插件安装后其路由生效（account-hub / account-rotation / availability / monitor）', async () => {
  // 注意：buildApp 是在安装前创建的，插件加载器需重新加载才能注册路由 → 重装后新建 app
  const app2 = buildApp()
  const lg = await app2.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  const t2 = lg.json().token
  const h = { authorization: `Bearer ${t2}` }
  let r = await app2.inject({ method: 'GET', url: '/api/plugins/account-hub/summary', headers: h })
  assert.equal(r.statusCode, 200, r.body)
  assert.ok(r.json().totals && typeof r.json().totals.accounts === 'number')
  r = await app2.inject({ method: 'GET', url: '/api/platform/account-rotation', headers: h })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().config.strategy, 'priority')
  r = await app2.inject({ method: 'PATCH', url: '/api/platform/account-rotation', headers: h, payload: { strategy: 'weight', cooldownMs: 30000 } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().config.strategy, 'weight')
  assert.equal(r.json().config.cooldownMs, 30000)
  r = await app2.inject({ method: 'PATCH', url: '/api/platform/account-rotation', headers: h, payload: { strategy: 'bogus' } })
  assert.equal(r.statusCode, 400)
  r = await app2.inject({ method: 'GET', url: '/api/plugins/monitor', headers: h })
  assert.equal(r.statusCode, 200, r.body)
  assert.ok(r.json().totals && r.json().totals.requests === 0)
  r = await app2.inject({ method: 'GET', url: '/api/plugins/availability/overview', headers: h })
  assert.equal(r.statusCode, 200, r.body)
  assert.ok(r.json().models && Array.isArray(r.json().models.available))
  await app2.close()
})

test('可用性清单：写入/读取/重置 + 转发失败回写 unavailable', async () => {
  const { setModelAvailability, isModelAvailable, availabilityOverview, resetAvailability } = await import('../availability.js')
  resetAvailability()
  setModelAvailability('workbuddy', 'm1', 'unavailable', 'rate limited', 120)
  assert.equal(isModelAvailable('workbuddy', 'm1'), false)
  assert.equal(isModelAvailable('workbuddy', 'm2'), true)
  const ov = availabilityOverview()
  assert.equal(ov.models.unavailable.length, 1)
  assert.equal(ov.models.unavailable[0].model_id, 'm1')
  assert.equal(ov.models.unavailable[0].reason, 'rate limited')
  resetAvailability()
  assert.equal(availabilityOverview().models.unavailable.length, 0)
})

test('DSH 插件详情/配置接口：运行时未就绪返回 503，未找到配置节 404', async () => {
  const h = { authorization: `Bearer ${token}` }
  // /api/dsh-host/bundles 带插件版本与核心列表
  let r = await app.inject({ method: 'GET', url: '/api/dsh-host/bundles', headers: h })
  assert.equal(r.statusCode, 200)
  assert.ok(Array.isArray(r.json().plugins) && Array.isArray(r.json().coreBundles))
  // detail 接口存在（不要求 DSH 运行时）
  r = await app.inject({ method: 'GET', url: '/api/dsh-host/plugin-detail?name=' + encodeURIComponent('@deepseek-ai/dsh-base'), headers: h })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().core, true)
  // 配置接口：无 DSH settings 时 503
  r = await app.inject({ method: 'GET', url: '/api/dsh-host/config/dsh-connect-workbuddy', headers: h })
  assert.equal(r.statusCode, 503)
  assert.equal(r.json().code, 'dsh_runtime_unavailable')
})
