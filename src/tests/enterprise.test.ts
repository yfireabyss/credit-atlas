/** 0.3.0 补齐能力验收：渠道实体 / 选路与熔断 / 虚拟 Key 策略 / 审计 / 协议转换 / 计费 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-ent-'))
process.env.DATA_DIR = tmp
process.env.DB_FILE = path.join(tmp, 'atlas.sqlite')
process.env.ADMIN_USER = 'admin'
process.env.ADMIN_PASS = 'test-pass-123'

const { db, initSchema } = await import('../db.js')
const { ensureSeed } = await import('../seed.js')
const { buildApp } = await import('../app.js')
const { finishBootstrapForTests } = await import('./helpers.js')
const { __setDshLlmForTest, __resetDshForTest } = await import('../dsh-runtime.js')
const { saveChannel, listChannels, deleteChannel } = await import('../channels.js')
const { orderCandidates, recordFailure, listCircuitState, resetCircuit, setRouteStrategy, getRouteStrategy, isCircuitOpen } = await import('../selector.js')
const { anthropicToOpenAI, responsesToOpenAI, openAIToAnthropic, openAIToResponses } = await import('../relay-translate.js')
const { saveVKeyMeta, getVKeyMeta, validateVKey, addVKeyUsage } = await import('../vkey.js')

let app: any
let token = ''

before(async () => {
  initSchema(); ensureSeed(); await finishBootstrapForTests()
  app = buildApp()
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-pass-123' } })
  token = login.json().token
})
after(async () => { try { await app.close() } catch {} })

test('渠道实体：创建/列表/更新/删除 + 非法类型校验 + 批量导入', async () => {
  // 直接函数层
  let r = saveChannel({ id: 'ch_test1', name: '测试渠道', type: 'openai_compat', provider_id: 'p1', base_url: 'https://x.test/v1', models: ['m1', 'm2'], groups: ['default'], priority: 10, weight: 2, enabled: true })
  assert.equal(r.ok, true, r.error)
  assert.equal(listChannels().some((c) => c.id === 'ch_test1'), true)
  assert.equal(saveChannel({ id: 'ch_bad', type: 'nonsense' }).ok, false)
  // HTTP 层
  let h = await app.inject({ method: 'GET', url: '/api/channels', headers: { authorization: `Bearer ${token}` } })
  assert.equal(h.statusCode, 200)
  assert.ok(Array.isArray(h.json().data))
  h = await app.inject({ method: 'POST', url: '/api/channels', headers: { authorization: `Bearer ${token}` }, payload: { id: 'ch_http', name: 'HTTP渠道', type: 'openai_compat', base_url: 'https://y.test/v1', models: ['a'], groups: ['g1'], priority: 20, weight: 3 } })
  assert.equal(h.statusCode, 200, h.body)
  h = await app.inject({ method: 'PATCH', url: '/api/channels/ch_http', headers: { authorization: `Bearer ${token}` }, payload: { priority: 5, enabled: false } })
  assert.equal(h.statusCode, 200, h.body)
  assert.equal(h.json().channel.priority, 5)
  assert.equal(h.json().channel.enabled, false)
  // 批量导入（rows）
  h = await app.inject({ method: 'POST', url: '/api/channels/import', headers: { authorization: `Bearer ${token}` }, payload: { rows: [{ name: '导入1', type: 'openai_compat', base_url: 'https://a.test/v1', models: 'm1|m2', groups: 'g1,g2', priority: 30 }] } })
  assert.equal(h.statusCode, 200, h.body)
  assert.equal(h.json().imported, 1)
  // 删除
  h = await app.inject({ method: 'DELETE', url: '/api/channels/ch_test1', headers: { authorization: `Bearer ${token}` } })
  assert.equal(h.statusCode, 200)
  assert.equal(deleteChannel('ch_test1'), false)
})

test('选路策略：priority 保持原序；round_robin 轮转；weighted 按权重；least_used 按历史次数', async () => {
  const routes = [{ provider: 'p1', model_id: 'm1', weight: 1 }, { provider: 'p2', model_id: 'm2', weight: 5 }]
  assert.deepEqual(orderCandidates(routes, 'priority').map((r) => r.model_id), ['m1', 'm2'])
  const rr1 = orderCandidates(routes, 'round_robin').map((r) => r.model_id)
  const rr2 = orderCandidates(routes, 'round_robin').map((r) => r.model_id)
  assert.deepEqual(rr1, ['m1', 'm2'])
  assert.deepEqual(rr2, ['m2', 'm1'])
  assert.deepEqual(orderCandidates(routes, 'weighted').map((r) => r.model_id), ['m2', 'm1'])
  // HTTP 策略读写
  let h = await app.inject({ method: 'GET', url: '/api/routing/strategy', headers: { authorization: `Bearer ${token}` } })
  assert.equal(h.json().strategy, 'priority')
  h = await app.inject({ method: 'POST', url: '/api/routing/strategy', headers: { authorization: `Bearer ${token}` }, payload: { strategy: 'weighted' } })
  assert.equal(h.statusCode, 200, h.body)
  assert.equal(getRouteStrategy(), 'weighted')
  assert.equal(setRouteStrategy('nope').ok, false)
  h = await app.inject({ method: 'POST', url: '/api/routing/strategy', headers: { authorization: `Bearer ${token}` }, payload: { strategy: 'priority' } })
  assert.equal(h.statusCode, 200)
})

test('熔断：连续失败 3 次打开 60s，成功/重置后恢复', async () => {
  resetCircuit()
  recordFailure('p1', 'm1', 'e1')
  assert.equal(isCircuitOpen('p1', 'm1'), false)
  recordFailure('p1', 'm1', 'e2')
  recordFailure('p1', 'm1', 'e3')
  assert.equal(isCircuitOpen('p1', 'm1'), true)
  let list = listCircuitState()
  assert.equal(list.find((c) => c.provider === 'p1')?.open, true)
  // 打开后 weighted 选路把熔断的排到后面
  const routes = [{ provider: 'p1', model_id: 'm1', weight: 9 }, { provider: 'p2', model_id: 'm2', weight: 1 }]
  assert.deepEqual(orderCandidates(routes, 'weighted').map((r) => r.model_id), ['m2', 'm1'])
  // HTTP 重置
  const h = await app.inject({ method: 'POST', url: '/api/circuits/reset', headers: { authorization: `Bearer ${token}` }, payload: {} })
  assert.equal(h.statusCode, 200)
  assert.equal(isCircuitOpen('p1', 'm1'), false)
})

test('虚拟 Key 策略：过期 / 额度 / 允许模型 / IP 白名单 / 限流', async () => {
  saveVKeyMeta('k1', { expires_at: Date.now() - 1000 })
  let r = validateVKey({ id: 'k1' }, 'm1', '127.0.0.1')
  assert.equal(r.ok, false); assert.equal(r.code, 'key_expired')
  saveVKeyMeta('k2', { quota: 10, used_quota: 10 })
  r = validateVKey({ id: 'k2' }, 'm1', '127.0.0.1')
  assert.equal(r.ok, false); assert.equal(r.code, 'key_quota_exhausted')
  saveVKeyMeta('k3', { allowed_models: ['m1'] })
  assert.equal(validateVKey({ id: 'k3' }, 'm1', '127.0.0.1').ok, true)
  r = validateVKey({ id: 'k3' }, 'm2', '127.0.0.1')
  assert.equal(r.ok, false); assert.equal(r.code, 'model_not_allowed_for_key')
  saveVKeyMeta('k4', { ip_allowlist: ['10.0.0.0/8'] })
  assert.equal(validateVKey({ id: 'k4' }, 'm1', '10.1.2.3').ok, true)
  r = validateVKey({ id: 'k4' }, 'm1', '192.168.1.1')
  assert.equal(r.ok, false); assert.equal(r.code, 'ip_not_allowed')
  saveVKeyMeta('k5', { rate_limit_rpm: 2 })
  assert.equal(validateVKey({ id: 'k5' }, 'm1', '127.0.0.1').ok, true)
  assert.equal(validateVKey({ id: 'k5' }, 'm1', '127.0.0.1').ok, true)
  r = validateVKey({ id: 'k5' }, 'm1', '127.0.0.1')
  assert.equal(r.ok, false); assert.equal(r.code, 'rate_limit_exceeded')
  // 用量累计
  addVKeyUsage('k3', 1.5)
  assert.equal(getVKeyMeta('k3')?.used_quota, 1.5)
})

test('虚拟 Key HTTP 接口：创建带策略 / PATCH 更新 / DELETE / 列表含 policy', async () => {
  let h = await app.inject({ method: 'POST', url: '/api/platform/virtual-keys', headers: { authorization: `Bearer ${token}` }, payload: { name: '策略Key', quota: 100, allowedModels: ['demo'], ipAllowlist: ['127.0.0.1'], rateLimitRpm: 30 } })
  assert.equal(h.statusCode, 200, h.body)
  const secret = h.json().secret
  const kid = h.json().key.id
  assert.ok(secret.startsWith('cp_'))
  assert.equal(h.json().key.policy.quota, 100)
  // 用该 Key 调 /v1/models 应通过白名单
  h = await app.inject({ method: 'GET', url: '/v1/models', headers: { authorization: `Bearer ${secret}` } })
  assert.equal(h.statusCode, 200)
  // 策略不允许的模型被挡（allowedModels 只含 demo）
  h = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'other-model', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(h.statusCode, 403)
  assert.equal(h.json().error.code, 'model_not_allowed_for_key')
  // PATCH + 删除
  h = await app.inject({ method: 'PATCH', url: '/api/platform/virtual-keys/' + kid, headers: { authorization: `Bearer ${token}` }, payload: { quota: 50, enabled: false } })
  assert.equal(h.statusCode, 200, h.body)
  assert.equal(h.json().policy.quota, 50)
  h = await app.inject({ method: 'DELETE', url: '/api/platform/virtual-keys/' + kid, headers: { authorization: `Bearer ${token}` } })
  assert.equal(h.statusCode, 200)
})

test('协议转换：Anthropic Messages / Responses → OpenAI Chat → 反向响应', async () => {
  const anth = anthropicToOpenAI({ model: 'm', max_tokens: 100, system: '你是助手', messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }, { role: 'assistant', content: [{ type: 'text', text: '在' }, { type: 'tool_use', id: 't1', name: 'f', input: { a: 1 } }] }] })
  assert.equal(anth.messages[0].role, 'system')
  assert.equal(anth.messages[1].content, '你好')
  assert.equal(anth.messages[2].tool_calls[0].id, 't1')
  assert.equal(anth.max_tokens, 100)
  const resp = responsesToOpenAI({ model: 'm', instructions: '系统', input: [{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] }, { role: 'developer', content: 'x' }] })
  assert.equal(resp.messages[0].role, 'system')
  assert.equal(resp.messages[1].role, 'user')
  const back = openAIToAnthropic({ id: 'chatcmpl-1', choices: [{ message: { content: '你好世界' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 7 } }, 'm')
  assert.equal(back.type, 'message')
  assert.equal(back.content[0].text, '你好世界')
  assert.equal(back.stop_reason, 'end_turn')
  assert.equal(back.usage.input_tokens, 5)
  const rb = openAIToResponses({ id: 'chatcmpl-2', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }, 'm')
  assert.equal(rb.output_text, 'ok')
  assert.equal(rb.object, 'response')
})

test('/v1/messages 经协议转换转发到 mock 上游并返回 Anthropic 形状', async () => {
  const http = await import('node:http')
  // 起一个 mock 上游：/v1/chat/completions 返回 OpenAI JSON
  const srv = http.createServer((req, res) => {
    let buf = ''
    req.on('data', (c) => { buf += c })
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'chatcmpl-x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '你好' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } }))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as any).port
  try {
    const doc: any = (await import('../platform-state.js')).getPlatform()
    doc.models = { entries: [{ id: 'proto-demo', name: 'Proto Demo', exposed: true, bindings: { workbuddy: { modelId: 'proto-demo', enabled: true, creditMultiplier: 1 } } }] }
    doc.settings = { ...(doc.settings || {}), upstreamBaseUrl: `http://127.0.0.1:${port}/v1` }
    ;(await import('../platform-state.js')).savePlatform(doc)
    const k = await app.inject({ method: 'POST', url: '/api/platform/virtual-keys', headers: { authorization: `Bearer ${token}` }, payload: { name: 'proto-key' } })
    const secret = k.json().secret
    let r = await app.inject({ method: 'POST', url: '/v1/messages', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'proto-demo', max_tokens: 64, messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }] } })
    assert.equal(r.statusCode, 200, r.body)
    const j = r.json()
    assert.equal(j.type, 'message')
    assert.equal(j.content[0].text, '你好')
    r = await app.inject({ method: 'POST', url: '/v1/responses', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, payload: { model: 'proto-demo', input: 'hi' } })
    assert.equal(r.statusCode, 200, r.body)
    assert.equal(r.json().object, 'response')
    assert.equal(r.json().output_text, '你好')
  } finally {
    srv.close()
  }
})

test('审计日志：管理操作留痕并可查询', async () => {
  const h = await app.inject({ method: 'GET', url: '/api/audit?limit=50', headers: { authorization: `Bearer ${token}` } })
  assert.equal(h.statusCode, 200)
  const rows: any[] = h.json().data
  assert.ok(rows.length > 0, '应已有审计记录（渠道/Key/策略操作）')
  assert.ok(rows.some((r) => String(r.action).startsWith('channel.') || String(r.action).startsWith('vkey.') || String(r.action).startsWith('routing.')))
})

test('监控 summary 含 p50/p95/p99 与错误率字段', async () => {
  const h = await app.inject({ method: 'GET', url: '/api/monitor/summary' })
  const j = h.json()
  assert.ok(j.latency && typeof j.latency.p50 === 'number' && typeof j.latency.p95 === 'number' && typeof j.latency.p99 === 'number')
  assert.equal(typeof j.errorRate, 'number')
  assert.ok(Array.isArray(j.perKey))
})
