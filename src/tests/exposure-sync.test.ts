/** 对外声明与上游暴露单一事实源联动 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-exposure-'))
process.env.DATA_DIR = tmp
process.env.DB_FILE = path.join(tmp, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'
const { initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { buildApp } = await import('../app.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const pm = await import('../public-models.js')

let app: any, token = ''
before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  app = buildApp()
  token = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })).json().token
})
after(async () => { try { await app.close() } catch {} })

test('取消声明后 /api/models/available 的 exposed 同步为 false', async () => {
  await app.inject({ method: 'POST', url: '/api/public-models', headers: { authorization: `Bearer ${token}` }, payload: { id: 'demo-x', name: 'Demo X', exposed: true, routes: [{ provider: 'workbuddy', model_id: 'demo-x' }] } })
  assert.equal(pm.isModelDeclared('workbuddy', 'demo-x'), true)
  assert.equal(pm.isModelDeclared('workbuddy', 'other-x'), false)
  await app.inject({ method: 'POST', url: '/api/public-models', headers: { authorization: `Bearer ${token}` }, payload: { id: 'demo-x', name: 'Demo X', exposed: false, routes: [{ provider: 'workbuddy', model_id: 'demo-x' }] } })
  assert.equal(pm.isModelDeclared('workbuddy', 'demo-x'), false)
  await app.inject({ method: 'DELETE', url: '/api/public-models/demo-x', headers: { authorization: `Bearer ${token}` } })
})
