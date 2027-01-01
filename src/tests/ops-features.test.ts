/** 部署地址自适应 + DSH 核心保护 + 停用/启用 + 市场搜索/缓存 验收 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-ops-'))
process.env.DATA_DIR = tmp
process.env.DB_FILE = path.join(tmp, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'
process.env.DSH_RUNTIME_HOME = path.join(tmp, 'dsh-host')
process.env.PUBLIC_BASE_URL = ''
delete process.env.PUBLIC_HOST
delete process.env.PUBLIC_PORT

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { buildApp } = await import('../app.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const { dshProfileDir, listBundles, listBundleInfos, removeBundle, toggleBundle, isCoreBundle, installBundle } = await import('../dsh-host.js')

let app: any
let token = ''

before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  token = login.json().token
})
after(async () => { try { await app.close() } catch {} })

test('地址自适应：/api/system/info 按请求 Host 推导（换访问地址就换显示地址）', async () => {
  let r = await app.inject({ method: 'GET', url: '/api/system/info', headers: { host: '192.168.188.11:3100' } })
  assert.equal(r.statusCode, 200)
  assert.equal(r.json().publicBaseUrl, 'http://192.168.188.11:3100')
  assert.equal(r.json().publicHost, '192.168.188.11')
  assert.equal(r.json().publicPort, 3100)
  // 换一个访问地址（另一种部署 IP/端口）
  r = await app.inject({ method: 'GET', url: '/api/system/info', headers: { host: '10.0.0.5:3200' } })
  assert.equal(r.json().publicBaseUrl, 'http://10.0.0.5:3200')
  assert.equal(r.json().publicPort, 3200)
  // 反代场景：X-Forwarded-Host / Proto
  r = await app.inject({ method: 'GET', url: '/api/system/info', headers: { host: '127.0.0.1:3100', 'x-forwarded-host': 'atlas.example.com', 'x-forwarded-proto': 'https' } })
  assert.equal(r.json().publicBaseUrl, 'https://atlas.example.com')
  // /v1 也带 baseUrl
  r = await app.inject({ method: 'GET', url: '/v1', headers: { host: '192.168.188.11:3100' } })
  assert.equal(r.json().baseUrl, 'http://192.168.188.11:3100')
})

test('DSH 核心组件保护：@deepseek-ai/dsh-base 不可卸载、不可停用、不可被市场覆盖安装', async () => {
  assert.equal(isCoreBundle('@deepseek-ai/dsh-base'), true)
  assert.equal(isCoreBundle('dsh-connect-workbuddy'), false)
  // 直接函数层
  const rm = removeBundle('@deepseek-ai/dsh-base')
  assert.equal(rm.ok, false)
  assert.equal((rm as any).code, 'core_plugin_protected')
  const tg = toggleBundle('@deepseek-ai/dsh-base', false)
  assert.equal(tg.ok, false)
  assert.equal((tg as any).code, 'core_plugin_protected')
  const ins = installBundle('@deepseek-ai/dsh-base')
  assert.equal(ins.ok, false)
  // HTTP 层
  let r = await app.inject({ method: 'POST', url: '/api/dsh-host/plugins/remove', headers: { authorization: `Bearer ${token}` }, payload: { name: '@deepseek-ai/dsh-base' } })
  assert.equal(r.statusCode, 400)
  assert.equal(r.json().code, 'core_plugin_protected')
  r = await app.inject({ method: 'POST', url: '/api/dsh-host/plugins/toggle', headers: { authorization: `Bearer ${token}` }, payload: { name: '@deepseek-ai/dsh-base', enabled: false } })
  assert.equal(r.statusCode, 400)
  assert.equal(r.json().code, 'core_plugin_protected')
  // 已装列表标记 core=true
  r = await app.inject({ method: 'GET', url: '/api/dsh-host/bundles', headers: { authorization: `Bearer ${token}` } })
  const core = r.json().plugins.find((p: any) => p.name === '@deepseek-ai/dsh-base')
  assert.ok(core && core.core === true && core.enabled === true)
  assert.deepEqual(r.json().coreBundles, ['@deepseek-ai/dsh-base'])
  // 核心仍在 profile bundles 里（卸载失败没有破坏它）
  assert.ok(listBundles().includes('@deepseek-ai/dsh-base') || listBundleInfos().some((b) => b.name === '@deepseek-ai/dsh-base'))
})

test('普通插件可停用/启用：写入 disabledBundles 且从 bundles 移出/恢复', async () => {
  // 伪造一个已装普通插件（只写 profile 清单，不跑 npm install）
  const pkgPath = path.join(dshProfileDir(), 'package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  pkg.dependencies = pkg.dependencies || {}
  pkg.dependencies['dsh-demo-plugin'] = '1.0.0'
  pkg.dsh = pkg.dsh || {}; pkg.dsh.profile = pkg.dsh.profile || {}
  pkg.dsh.profile.bundles = [...(pkg.dsh.profile.bundles || []), 'dsh-demo-plugin']
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2))
  let r = await app.inject({ method: 'POST', url: '/api/dsh-host/plugins/toggle', headers: { authorization: `Bearer ${token}` }, payload: { name: 'dsh-demo-plugin', enabled: false } })
  assert.equal(r.statusCode, 200, r.body)
  let info = listBundleInfos().find((b) => b.name === 'dsh-demo-plugin')
  assert.ok(info && info.enabled === false)
  r = await app.inject({ method: 'GET', url: '/api/dsh-host/bundles', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.json().plugins.find((p: any) => p.name === 'dsh-demo-plugin').enabled, false)
  // 卸载该普通插件（成功）
  r = await app.inject({ method: 'POST', url: '/api/dsh-host/plugins/remove', headers: { authorization: `Bearer ${token}` }, payload: { name: 'dsh-demo-plugin' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(listBundleInfos().some((b) => b.name === 'dsh-demo-plugin'), false)
})

test('DSH 市场：全量展示 + 分类统计 + 搜索 + 分页 + 落盘缓存（本地缓存驱动）', async () => {
  const { searchMarket, marketIndexStatus, loadMarketIndex } = await import('../dsh-market-index.js')
  const cachePath = path.join(tmp, 'cache', 'dsh-market-index.json')
  fs.mkdirSync(path.dirname(cachePath), { recursive: true })
  const mk = (name: string, cat: string, zh: string) => ({
    name, title: name, description: { zh, en: name }, metadata: { category: cat, keywords: [] },
    versions: [{ version: '1.0.0' }], category: cat,
    modelProvider: cat === 'model',
  })
  const plugins = [
    mk('dsh-connect-workbuddy', 'model', '接入 WorkBuddy 模型'),
    mk('dsh-connect-minimax', 'model', '接入 MiniMax 模型'),
    mk('dsh-cheso-ppt', 'tools', '做 PPT 的工具'),
    mk('dsh-theme-holo', 'theme', '界面主题'),
  ]
  fs.writeFileSync(cachePath, JSON.stringify({ fetchedAt: Date.now(), source: 'test-cache', count: plugins.length, plugins }))
  // 全量：4 个插件全部可见（不再限制仅模型接入类）
  const all = await searchMarket({ pageSize: 50 })
  assert.equal(all.total, 4)
  assert.equal(all.totalAll, 4)
  // 分类统计（按市场分类）
  const cats = Object.fromEntries(all.categories.map((c: any) => [c.id, c.count]))
  assert.equal(cats.model, 2)
  assert.equal(cats.tools, 1)
  assert.equal(cats.theme, 1)
  // 按分类过滤
  const tools = await searchMarket({ category: 'tools' })
  assert.equal(tools.total, 1)
  assert.equal(tools.data[0].name, 'dsh-cheso-ppt')
  assert.equal(tools.data[0].categoryLabel, '工具')
  // 搜索
  const q = await searchMarket({ q: 'minimax' })
  assert.equal(q.total, 1)
  assert.equal(q.data[0].name, 'dsh-connect-minimax')
  // 分页
  const p1 = await searchMarket({ page: 1, pageSize: 2 })
  assert.equal(p1.data.length, 2)
  assert.equal(p1.total, 4)
  // 模型接入类标记（按当前规则实时算）
  const modelOnly = await searchMarket({ modelOnly: true })
  assert.equal(modelOnly.total, 2)
  assert.ok(modelOnly.data.every((p: any) => p.modelProvider === true))
  // 状态 + 缓存 TTL 内不再抓网
  const st = marketIndexStatus()
  assert.equal(st.cached, true)
  assert.equal(st.modelProviders, 2)
  const [s1, s2] = await Promise.all([loadMarketIndex(false), loadMarketIndex(false)])
  assert.equal(s1.fetchedAt, s2.fetchedAt)
})
