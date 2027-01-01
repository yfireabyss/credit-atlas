/** DSH llm.stream 直连验收：协议转换、流式/非流式、计费与记录、封堵/余额/不支持内容分支 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-dsh-relay-'))
process.env.DB_FILE = path.join(process.env.DATA_DIR, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const { buildApp } = await import('../app.js')
const { getPlatform, savePlatform } = await import('../platform-state.js')
const { buildDshOptions, collectDsh } = await import('../dsh-relay.js')
const { __setDshLlmForTest, __resetDshForTest } = await import('../dsh-runtime.js')

function chunks(parts: any[]) {
  return (async function* () { for (const c of parts) yield c })()
}

let calls: any[] = []
function installFakeLlm(parts: any[]) {
  calls = []
  __setDshLlmForTest(
    { stream: (opts: any) => { calls.push(opts); return chunks(parts) } },
    { status: 'ready', providers: [{ id: 'workbuddy', name: 'WorkBuddy' }, { id: 'trae', name: 'Trae' }], models: [{ provider: 'workbuddy', id: 'dsh-model', name: 'DSH Model' }] },
  )
}

before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  const doc: any = getPlatform()
  doc.models = { entries: [
    { id: 'dsh-model', name: 'DSH Model', exposed: true, bindings: { workbuddy: { modelId: 'dsh-model', enabled: true, creditMultiplier: 2 } } },
  ] }
  doc.settings = {}
  savePlatform(doc)
  db().prepare("UPDATE users SET credits = 1000 WHERE username = 'admin'").run()
})

after(() => { __resetDshForTest() })

async function tokenAndKey(app: any) {
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  const token = login.json().token
  const k = await app.inject({ method: 'POST', url: '/api/platform/virtual-keys', headers: { authorization: `Bearer ${token}` }, payload: { name: 'dsh' } })
  return { token, secret: k.json().secret }
}

test('协议转换：system/user/assistant/tool/tools 与参数', () => {
  const { options } = buildDshOptions({
    model: 'x',
    messages: [
      { role: 'system', content: '你是助手' },
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '在', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{"a":1}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: '结果' },
    ],
    tools: [{ type: 'function', function: { name: 'f', description: '工具', parameters: { type: 'object', properties: {} } } }],
    temperature: 0.2, max_tokens: 128, stop: ['END'], reasoning_effort: 'high',
  }, { provider: 'workbuddy', model: 'dsh-model' })
  assert.equal(options.provider, 'workbuddy')
  assert.equal(options.model, 'dsh-model')
  assert.equal(options.system, '你是助手')
  assert.equal(options.temperature, 0.2)
  assert.equal(options.maxTokens, 128)
  assert.deepEqual(options.stop, ['END'])
  assert.equal(options.reasoningEffort, 'high')
  assert.equal(options.tools[0].name, 'f')
  const roles = options.messages.map((m: any) => m.role)
  assert.deepEqual(roles, ['user', 'assistant', 'tool'])
  assert.equal(options.messages[0].content[0].text, '你好')
  assert.equal(options.messages[1].content.some((b: any) => b.type === 'tool-call'), true)
  assert.equal(options.messages[2].toolCallId, 'c1')
})

test('convert: 图片内容不再拒绝（视觉默认开启，图片降级为文本占位）', () => {
  const r = buildDshOptions({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'http://x/a.png' } }] }] }, { provider: 'workbuddy', model: 'm' })
  assert.equal(r.error, undefined)
  const text = r.options!.messages[0].content[0].text
  assert.ok(text.includes('[用户发送了一张图片: http://x/a.png]'), text)
})

test('collectDsh 聚合 text/reasoning/tool_calls/usage/finish', async () => {
  const agg = await collectDsh(chunks([
    { type: 'reasoning-delta', index: 0, text: '想' },
    { type: 'text-delta', index: 0, text: '答' },
    { type: 'tool-call-delta', index: 0, id: 't1', name: 'f', argumentsDelta: '{"a":' },
    { type: 'tool-call-delta', index: 0, id: 't1', argumentsDelta: '1}' },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]))
  assert.equal(agg.content, '答')
  assert.equal(agg.reasoning, '想')
  assert.equal(agg.toolCalls[0].arguments, '{"a":1}')
  assert.equal(agg.usage?.inputTokens, 10)
  assert.equal(agg.finishKind, 'tool-calls')
})

test('路由：/v1/chat/completions 走 DSH llm.stream（非流式），计费与记录落库', async () => {
  installFakeLlm([
    { type: 'text-delta', index: 0, text: '你好，' },
    { type: 'text-delta', index: 0, text: '世界' },
    { type: 'usage', usage: { inputTokens: 100, outputTokens: 200, totalTokens: 300 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  const app = buildApp()
  const { secret } = await tokenAndKey(app)
  db().prepare("DELETE FROM requests").run()
  const before = (db().prepare("SELECT used_credits FROM users WHERE username='admin'").get() as any).used_credits
  const r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'dsh-model-wb', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 200, r.body)
  const j = r.json()
  assert.equal(j.object, 'chat.completion')
  assert.equal(j.choices[0].message.content, '你好，世界')
  assert.equal(j.choices[0].finish_reason, 'stop')
  assert.equal(j.usage.prompt_tokens, 100)
  assert.equal(j.usage.completion_tokens, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].provider, 'workbuddy')
  assert.equal(calls[0].model, 'dsh-model')
  const after = (db().prepare("SELECT used_credits FROM users WHERE username='admin'").get() as any).used_credits
  // 超级管理员余额无限：不扣 credits，只累计已用；(100+200)/1000 * 倍率 2 = 0.6
  assert.ok(Math.abs((Number(after) - Number(before)) - 0.6) < 1e-9, `已用增加 ${Number(after) - Number(before)}`)
  const row = db().prepare('SELECT * FROM requests ORDER BY id DESC LIMIT 1').get() as any
  assert.equal(row.provider, 'workbuddy')
  assert.equal(row.input_tokens, 100)
  assert.equal(row.output_tokens, 200)
  await app.close()
})

test('路由：stream:true 返回 OpenAI SSE（含 [DONE] 与 include_usage）', async () => {
  installFakeLlm([
    { type: 'reasoning-delta', index: 0, text: '思' },
    { type: 'text-delta', index: 0, text: '流式' },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  const app = buildApp()
  const { secret } = await tokenAndKey(app)
  const r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'dsh-model-wb', stream: true, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 200, r.body)
  assert.match(r.headers['content-type'] as string, /text\/event-stream/)
  const body = r.body
  assert.match(body, /"reasoning_content":"思"/)
  assert.match(body, /"content":"流式"/)
  assert.match(body, /"finish_reason":"stop"/)
  assert.match(body, /"usage":\{/)
  assert.match(body, /data: \[DONE\]/)
  await app.close()
})

test('封堵 user_provider 命中返回 403；余额不足 402；图片 400', async () => {
  installFakeLlm([{ type: 'text-delta', index: 0, text: 'x' }, { type: 'finish', reason: { kind: 'stop' } }])
  const app = buildApp()
  const { token, secret } = await tokenAndKey(app)
  db().prepare('DELETE FROM traffic_blocks').run()
  let r = await app.inject({ method: 'POST', url: '/api/blocks', headers: { authorization: `Bearer ${token}` }, payload: { scope: 'user_provider', user_id: 'admin', provider_id: 'workbuddy', minutes: 30, reason: 't' } })
  assert.equal(r.statusCode, 200)
  r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'dsh-model-wb', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 403)
  assert.equal(r.json().error.code, 'provider_forbidden_for_user')
  db().prepare('DELETE FROM traffic_blocks').run()
  // 余额不足（普通用户才有余额限制；临时把 admin 降为 user，测完恢复）
  db().prepare("UPDATE users SET role='user', credits = 0 WHERE username='admin'").run()
  r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'dsh-model-wb', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 402)
  assert.equal(r.json().error.code, 'insufficient_credits')
  db().prepare("UPDATE users SET role='superadmin', credits = 1000 WHERE username='admin'").run()
  // 图片内容：视觉默认开启，不再 400（图片降级为文本占位）
  r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'dsh-model-wb', messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'http://x/a.png' } }] }] } })
  assert.equal(r.statusCode, 200, r.body)
  assert.ok(JSON.stringify(calls[calls.length - 1]).includes('http://x/a.png'))
  // /v1/models 默认带视觉字段
  r = await app.inject({ method: 'GET', url: '/v1/models', headers: { authorization: `Bearer ${secret}` } })
  const vm = r.json().data.find((m: any) => m.id === 'dsh-model-wb')
  assert.equal(vm.vision, true)
  assert.deepEqual(vm.input_modalities, ['text', 'image'])
  await app.close()
})

test('模型对外声明选择：DSH 模型默认不声明；声明后才进 /v1/models 且可调用', async () => {
  __setDshLlmForTest(
    { stream: () => chunks([{ type: 'text-delta', index: 0, text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }]) },
    { status: 'ready', providers: [{ id: 'workbuddy', name: 'WorkBuddy' }], models: [{ provider: 'workbuddy', id: 'hy4.1-flash', name: 'Hy4.1 flash' }] },
  )
  const app = buildApp()
  const { token, secret } = await tokenAndKey(app)
  db().prepare('DELETE FROM dsh_model_exposure').run()
  db().prepare('DELETE FROM traffic_blocks').run()
  db().prepare("UPDATE users SET credits = 1000 WHERE username='admin'").run()
  // 默认不声明：/v1/models 不含，聊天 404
  let r = await app.inject({ method: 'GET', url: '/v1/models', headers: { authorization: `Bearer ${secret}` } })
  assert.ok(!r.json().data.some((m: any) => m.id === 'hy4.1-flash'))
  r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'hy4.1-flash', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 404)
  // 管理员列表能看到且 exposed=false
  r = await app.inject({ method: 'GET', url: '/api/models/available', headers: { authorization: `Bearer ${token}` } })
  assert.equal(r.statusCode, 200)
  const item = r.json().dsh.find((m: any) => m.id === 'hy4.1-flash' && m.provider === 'workbuddy')
  assert.ok(item && item.exposed === false)
  // 声明后 /v1/models 出现且聊天可用
  r = await app.inject({ method: 'POST', url: '/api/models/exposure', headers: { authorization: `Bearer ${token}` }, payload: { kind: 'dsh', provider: 'workbuddy', id: 'hy4.1-flash', exposed: true } })
  assert.equal(r.statusCode, 200)
  r = await app.inject({ method: 'GET', url: '/v1/models', headers: { authorization: `Bearer ${secret}` } })
  const m = r.json().data.find((x: any) => x.id === 'hy4.1-flash')
  assert.ok(m)
  assert.equal(m.provider, undefined)
  r = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'hy4.1-flash', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(r.statusCode, 200, r.body)
  await app.close()
})
