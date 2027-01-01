/** 免费模型自动识别与动态同步（creditMultiplier === 0 → `<id>-free` 自动声明） */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-free-'))
process.env.DATA_DIR = tmp
process.env.DB_FILE = path.join(tmp, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { buildApp } = await import('../app.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const pm = await import('../public-models.js')
const { effectiveMultiplier } = await import('../rates.js')

let app: any
let token = ''

before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  token = login.json().token
})
after(async () => { try { await app.close() } catch {} })

const mkModels = () => ([
  { provider: 'workbuddy', id: 'wb-free-a', name: 'WB Free A', creditMultiplier: 0 },
  { provider: 'workbuddy', id: 'wb-free-b', name: 'WB Free B', creditMultiplier: 0 },
  { provider: 'workbuddy', id: 'wb-free-c', name: 'WB Free C', creditMultiplier: 0 },
  { provider: 'workbuddy', id: 'wb-paid', name: 'WB Paid', creditMultiplier: 1 },
  { provider: 'workbuddy', id: 'wb-nomult', name: 'WB NoMult' },
  { provider: 'trae-global', id: 'gemini-3.1-pro', name: 'Gemini', creditMultiplier: 2 },
])

test('freeModelsOf：只认 creditMultiplier 严格等于 0；缺失倍率不算免费', () => {
  const free = pm.freeModelsOf(mkModels())
  assert.deepEqual(free.map((f) => f.modelId).sort(), ['wb-free-a', 'wb-free-b', 'wb-free-c'])
  assert.equal(free.every((f) => f.creditMultiplier === 0), true)
})

test('syncFreeModels：首次自动声明 3 个 -free，名称带 -free、备注为免费模型、倍率 0', () => {
  db().prepare('DELETE FROM public_models').run()
  const r = pm.syncFreeModels(mkModels(), 'test')
  assert.equal(r.freeCount, 3)
  assert.equal(r.created, 3)
  const a = pm.getPublicModel('wb-free-a-free')
  assert.ok(a, '应创建 wb-free-a-free')
  assert.equal(a!.exposed, true)
  assert.equal(a!.auto_source, 'free')
  assert.ok(String(a!.name).endsWith('-free'))
  assert.ok(a!.note.includes('免费'))
  assert.deepEqual(a!.routes.map((r) => ({ provider: r.provider, model_id: r.model_id })), [{ provider: 'workbuddy', model_id: 'wb-free-a' }])
  assert.equal(effectiveMultiplier('wb-free-a-free', 'admin'), 0, '对外模型名倍率应为 0')
  assert.equal(pm.getPublicModel('wb-paid-free'), null, '付费模型不应自动声明')
})

test('syncFreeModels：再次同步幂等（无新增）', () => {
  const r = pm.syncFreeModels(mkModels(), 'test')
  assert.equal(r.created, 0)
  assert.equal(r.updated, 0)
  assert.equal(r.revoked, 0)
  assert.equal(r.freeCount, 3)
})

test('syncFreeModels：免费政策变化后自动新增/撤销', () => {
  // 政策变化：b、c 不再免费，新增 d 免费
  const next = [
    { provider: 'workbuddy', id: 'wb-free-a', name: 'WB Free A', creditMultiplier: 0 },
    { provider: 'workbuddy', id: 'wb-free-b', name: 'WB Free B', creditMultiplier: 1 },
    { provider: 'workbuddy', id: 'wb-free-c', name: 'WB Free C', creditMultiplier: 2 },
    { provider: 'workbuddy', id: 'wb-free-d', name: 'WB Free D', creditMultiplier: 0 },
  ]
  const r = pm.syncFreeModels(next, 'test')
  assert.equal(r.freeCount, 2)
  assert.equal(r.created, 1, '新增 wb-free-d-free')
  assert.equal(r.revoked, 2, '撤回 b、c 的自动声明')
  assert.ok(pm.getPublicModel('wb-free-d-free')?.exposed)
  assert.equal(pm.getPublicModel('wb-free-b-free')?.exposed, false)
  assert.equal(pm.getPublicModel('wb-free-c-free')?.exposed, false)
  assert.equal(pm.getPublicModel('wb-free-a-free')?.exposed, true)
})

test('syncFreeModels：手动改过的自动声明（manual_override）不被自动撤销', () => {
  // 用户手动把 wb-free-a-free 取消声明（经 HTTP POST 带 exposed=false）
  return app.inject({ method: 'POST', url: '/api/public-models', headers: { authorization: `Bearer ${token}` }, payload: { id: 'wb-free-a-free', name: 'WB Free A-free', exposed: false, routes: [{ provider: 'workbuddy', model_id: 'wb-free-a' }] } }).then((r) => {
    assert.equal(r.statusCode, 200, r.body)
    const after = pm.getPublicModel('wb-free-a-free')
    assert.equal(after?.manual_override, true)
    // 再同步：免费政策不变，不应把用户的手动取消声明改回可用
    const r2 = pm.syncFreeModels([
      { provider: 'workbuddy', id: 'wb-free-a', name: 'WB Free A', creditMultiplier: 0 },
      { provider: 'workbuddy', id: 'wb-free-d', name: 'WB Free D', creditMultiplier: 0 },
    ], 'test')
    assert.equal(pm.getPublicModel('wb-free-a-free')?.exposed, false, '用户手动改动应被尊重')
    assert.ok(r2.skipped >= 1)
  })
})

test('syncFreeModels：不覆盖用户手工声明的同名模型（auto_source 为空）', () => {
  pm.savePublicModel({ id: 'my-manual', name: '手工模型', exposed: true, routes: [{ provider: 'openai', model_id: 'x' }] }, 'admin')
  const r = pm.syncFreeModels([{ provider: 'workbuddy', id: 'my-manual-free', name: 'm', creditMultiplier: 0 }], 'test')
  // 手工模型是 my-manual，不是 my-manual-free → 应正常创建 my-manual-free…… 因此先手工声明同名
  pm.savePublicModel({ id: 'conflict-free', name: '手工声明', exposed: true, routes: [{ provider: 'openai', model_id: 'c' }] }, 'admin')
  const r2 = pm.syncFreeModels([{ provider: 'workbuddy', id: 'conflict', name: 'Conflict', creditMultiplier: 0 }], 'test')
  const cur = pm.getPublicModel('conflict-free')
  assert.equal(cur?.auto_source, '', '手工声明不应被标记为自动')
  assert.deepEqual((cur?.routes || []).map((r) => ({ provider: r.provider, model_id: r.model_id })), [{ provider: 'openai', model_id: 'c' }], '手工声明的路由不应被覆盖')
  assert.ok(r2.skipped >= 1)
})

test('HTTP：/api/models/free 与 /api/public-models/sync-free 正常；public-models 返回 auto_source', async () => {
  let r = await app.inject({ method: 'GET', url: '/api/models/free', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200, r.body)
  assert.ok(Array.isArray(r.json().free))
  r = await app.inject({ method: 'POST', url: '/api/public-models/sync-free', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200, r.body)
  r = await app.inject({ method: 'GET', url: '/api/public-models', headers: { authorization: `Bearer ${token}` } })
  const rows = r.json().data
  const auto = rows.find((p: any) => p.auto_source === 'free')
  assert.ok(rows.every((p: any) => 'auto_source' in p))
})

test('freePublicId：已带 -free 后缀的 ID 不重复叠加', () => {
  assert.equal(pm.freePublicId('glm-4.7-free'), 'glm-4.7-free')
  assert.equal(pm.freePublicId('glm-4.7'), 'glm-4.7-free')
})

test('freeModelInputs：从插件 settings 的 lastCatalog 读取 creditMultiplier=0 并映射到 provider', async () => {
  const dr = await import('../dsh-runtime.js')
  dr.__setDshSettingsForTest({
    describe: () => ([
      { ns: 'dsh-connect-workbuddy', value: { regions: {
        cn: { lastCatalog: [{ id: 'hy4.1-flash', name: 'Hy4.1 Flash', creditMultiplier: 0 }, { id: 'hy4std', creditMultiplier: 0.29 }] },
        global: { lastCatalog: [{ id: 'hy4flash-free', name: 'Hy4 flash', creditMultiplier: 0 }] },
      } } },
      { ns: 'other-plugin', value: { foo: 1 } },
    ]),
  })
  dr.__setDshLlmForTest(null, { models: [] })
  const inputs = dr.freeModelInputs()
  const ids = inputs.map((x: any) => `${x.provider}/${x.id}`).sort()
  assert.deepEqual(ids, ['workbuddy-global/hy4flash-free', 'workbuddy/hy4.1-flash'])
  const r = pm.syncFreeModels(inputs, 'test')
  assert.equal(r.freeCount, 2)
  assert.ok(pm.getPublicModel('hy4.1-flash-free'))
  assert.ok(pm.getPublicModel('hy4flash-free'), '已带 -free 后缀的模型不应重复叠加')
  dr.__resetDshForTest()
})
