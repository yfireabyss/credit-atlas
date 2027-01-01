/** 对外声明模型：自动挡、自定义名、多候选取向按序故障转移、全失败 503 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-public-'))
process.env.DB_FILE = path.join(process.env.DATA_DIR, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const { buildApp } = await import('../app.js')
const { __setDshLlmForTest, __resetDshForTest } = await import('../dsh-runtime.js')

let calls: string[] = []
function installLlm(handler: (opts: any) => AsyncIterable<any>) {
  __setDshLlmForTest(
    { stream: (opts: any) => { calls.push(String(opts.provider) + '/' + String(opts.model)); return handler(opts) } },
    { status: 'ready', providers: [{ id: 'workbuddy', name: 'WorkBuddy' }, { id: 'workbuddy-global', name: 'WorkBuddy Global' }], models: [
      { provider: 'workbuddy', id: 'glm-5.4', name: 'GLM-5.4', contextWindow: 8000, maxTokens: 1000 },
      { provider: 'workbuddy-global', id: 'glm-5.4', name: 'GLM-5.4', contextWindow: 8000, maxTokens: 1000 },
      { provider: 'workbuddy', id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', contextWindow: 8000, maxTokens: 1000 },
    ] },
  )
}
const okStream = async function* () {
  yield { type: 'text-delta', index: 0, text: '成功回复' }
  yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 20 } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

before(async () => { initSchema(); ensureSeed(); await finishBootstrapForTests(); db().prepare("UPDATE users SET credits = 10000 WHERE username='admin'").run() })
after(() => { __resetDshForTest() })

async function tokens(app: any) {
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  const token = login.json().token
  const k = await app.inject({ method: 'POST', url: '/api/platform/virtual-keys', headers: { authorization: `Bearer ${token}` }, payload: { name: 'pm' } })
  return { token, secret: k.json().secret }
}

test('自动挡：一键声明全部上游模型，同 id 多 provider 合并为候选链', async () => {
  installLlm(okStream)
  db().prepare('DELETE FROM public_models').run(); db().prepare('DELETE FROM public_model_routes').run()
  const app = buildApp()
  const { token } = await tokens(app)
  let r = await app.inject({ method: 'POST', url: '/api/public-models/auto', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().created, 2)
  r = await app.inject({ method: 'GET', url: '/api/public-models', headers: { authorization: `Bearer ${token}` } })
  const models = r.json().data
  const glm = models.find((m: any) => m.id === 'glm-5.4')
  assert.ok(glm)
  assert.deepEqual(glm.routes, [{ provider: 'workbuddy', model_id: 'glm-5.4' }, { provider: 'workbuddy-global', model_id: 'glm-5.4' }])
  // 删除其中一个对外声明
  r = await app.inject({ method: 'DELETE', url: '/api/public-models/deepseek-v4-pro', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200)
  await app.close()
})

test('自定义对外名与多候选：第一候选失败自动调用第二候选；全失败返回 503 model_unavailable', async () => {
  calls = []
  // 第一候选抛错，第二候选成功
  installLlm((opts) => {
    if (opts.model === 'glm-5.4') return (async function* () { throw new Error('第一候选不可用') })()
    return okStream()
  })
  const app = buildApp()
  const { token, secret } = await tokens(app)
  db().prepare('DELETE FROM public_models').run(); db().prepare('DELETE FROM public_model_routes').run()
  let r = await app.inject({ method: 'POST', url: '/api/public-models', headers: { authorization: `Bearer ${token}` }, payload: { id: 'my-deepseek', name: '我的 DeepSeek', routes: [{ provider: 'workbuddy', model_id: 'glm-5.4' }, { provider: 'workbuddy', model_id: 'deepseek-v4-pro' }] } })
  assert.equal(r.statusCode, 200, r.body)
  r = await app.inject({ method: 'GET', url: '/v1/models', headers: { authorization: `Bearer ${secret}` } })
  const m = r.json().data.find((x: any) => x.id === 'my-deepseek')
  assert.ok(m, '对外模型应出现在 /v1/models')
  assert.equal(m.name, '我的 DeepSeek')
  assert.equal(m.provider, undefined)
  r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'my-deepseek', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().choices[0].message.content, '成功回复')
  assert.deepEqual(calls, ['workbuddy/glm-5.4', 'workbuddy/deepseek-v4-pro'])
  // 全部候选失败 → 503
  calls = []
  installLlm(() => (async function* () { throw new Error('全部不可用') })())
  r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'my-deepseek', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 503)
  assert.equal(r.json().error.code, 'model_unavailable')
  assert.equal(r.json().error.message, '模型暂时无法使用')
  assert.deepEqual(calls, ['workbuddy/glm-5.4', 'workbuddy/deepseek-v4-pro'])
  await app.close()
})
