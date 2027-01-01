/** 自研插件管理器：上游=仓库 plugins/ 目录；安装/启停/更新/卸载；权限 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-inhouse-'))
const dataDir = path.join(tmpRoot, 'data')
const srcDir = path.join(tmpRoot, 'plugins')
fs.mkdirSync(dataDir, { recursive: true })
fs.mkdirSync(srcDir, { recursive: true })
fs.mkdirSync(path.join(srcDir, 'demo-plugin'), { recursive: true })
fs.writeFileSync(path.join(srcDir, 'demo-plugin', 'plugin.json'), JSON.stringify({ id: 'demo-plugin', name: '示例插件', version: '1.0.0', description: '自研插件测试' }))
fs.writeFileSync(path.join(srcDir, 'demo-plugin', 'index.js'), 'export default {}\n')

process.env.DATA_DIR = dataDir
process.env.DB_FILE = path.join(dataDir, 'atlas.sqlite')
process.env.INHOUSE_PLUGINS_DIR = srcDir
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const { buildApp } = await import('../app.js')

let app: any
let token = ''
let userToken = ''

async function login(username: string, password: string) {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username, password } })
  return r.json().token
}

before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  app = buildApp()
  token = await login('admin', 'test-pass-123')
  // 建一个普通 user
  await app.inject({ method: 'POST', url: '/api/users', headers: { authorization: `Bearer ${token}` }, payload: { username: 'u1', password: 'u-pass' } })
  userToken = await login('u1', 'u-pass')
})
after(async () => { try { await app.close() } catch {} })

test('自研插件市场扫描：列出 plugins/<id>/plugin.json', async () => {
  let r = await app.inject({ method: 'GET', url: '/api/inhouse-market', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200)
  const list = r.json().data
  const p = list.find((x: any) => x.id === 'demo-plugin')
  assert.ok(p, JSON.stringify(list))
  assert.equal(p.version, '1.0.0')
  assert.equal(p.installed, false)
  // 普通用户不可访问
  r = await app.inject({ method: 'GET', url: '/api/inhouse-market', headers: { authorization: `Bearer ${userToken}` } })
  assert.equal(r.statusCode, 403)
})

test('自研插件：安装 → 启用/停用 → 更新版本 → 卸载', async () => {
  let r = await app.inject({ method: 'POST', url: '/api/inhouse-plugins/install', headers: { authorization: `Bearer ${token}` }, payload: { id: 'demo-plugin' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().version, '1.0.0')
  const installedPath = path.join(dataDir, 'plugins', 'demo-plugin', 'plugin.json')
  assert.ok(fs.existsSync(installedPath), '安装副本应落在 DATA_DIR/plugins/<id>/')
  r = await app.inject({ method: 'GET', url: '/api/inhouse-plugins', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.json().data[0].enabled, true)
  // 停用
  r = await app.inject({ method: 'POST', url: '/api/inhouse-plugins/toggle', headers: { authorization: `Bearer ${token}` }, payload: { id: 'demo-plugin', enabled: false } })
  assert.equal(r.statusCode, 200)
  r = await app.inject({ method: 'GET', url: '/api/inhouse-plugins', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.json().data[0].enabled, false)
  // 上游市场发布新版本（改 repo 源文件）→ /api/inhouse-market 标记 updatable
  fs.writeFileSync(path.join(srcDir, 'demo-plugin', 'plugin.json'), JSON.stringify({ id: 'demo-plugin', name: '示例插件', version: '1.1.0', description: '新版本' }))
  r = await app.inject({ method: 'GET', url: '/api/inhouse-market', headers: { authorization: `Bearer ${token}` } })
  let m = r.json().data.find((x: any) => x.id === 'demo-plugin')
  assert.equal(m.updatable, true)
  // 更新
  r = await app.inject({ method: 'POST', url: '/api/inhouse-plugins/update', headers: { authorization: `Bearer ${token}` }, payload: { id: 'demo-plugin' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().version, '1.1.0')
  r = await app.inject({ method: 'GET', url: '/api/inhouse-plugins', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.json().data[0].version, '1.1.0')
  // 卸载
  r = await app.inject({ method: 'POST', url: '/api/inhouse-plugins/remove', headers: { authorization: `Bearer ${token}` }, payload: { id: 'demo-plugin' } })
  assert.equal(r.statusCode, 200)
  assert.equal(fs.existsSync(path.join(dataDir, 'plugins', 'demo-plugin')), false)
  r = await app.inject({ method: 'GET', url: '/api/inhouse-plugins', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.json().data.length, 0)
})

test('普通用户不能安装/更新自研插件（403）', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/inhouse-plugins/install', headers: { authorization: `Bearer ${userToken}` }, payload: { id: 'demo-plugin' } })
  assert.equal(r.statusCode, 403)
})
