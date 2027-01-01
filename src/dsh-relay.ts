/**
 * OpenAI Chat Completions ⇄ DSH 运行时 llm.stream 协议转换与转发。
 * 仅当模型映射到已注册 DSH provider 时使用；否则由调用方回退到 upstreamBaseUrl 转发。
 */
import crypto from 'node:crypto'
import type { FastifyReply } from 'fastify'
import { db, nowIso } from './db.js'
import { chargeUser } from './credits.js'
import { enterInFlight, leaveInFlight } from './metrics.js'

export interface DshRoute {
  provider: string
  model: string
  platform?: string
}

interface Converted {
  messages: any[]
  system?: string
  tools?: any[]
  temperature?: number
  maxTokens?: number
  stop?: string[]
  reasoningEffort?: string
  unsupported?: string
}

function textOfPart(p: any): string | null {
  if (typeof p === 'string') return p
  if (!p || typeof p !== 'object') return null
  if (p.type === 'text') return String(p.text ?? '')
  return null
}

function imagePlaceholder(part: any): string {
  const url = part?.image_url?.url || part?.image_url || part?.url || part?.source?.url || ''
  const u = String(url || '')
  if (!u) return '[用户发送了一张图片（未提供可解析地址）]'
  if (u.startsWith('data:')) {
    const mime = (u.match(/^data:([^;]+);/) || [])[1] || 'image'
    return `[用户发送了一张图片（内联 ${mime}，base64 ${Math.round(u.length * 0.75 / 1024)}KB）]`
  }
  return `[用户发送了一张图片: ${u}]`
}

function contentText(content: any): { text: string; hasImage: boolean; unsupported: boolean; imageCount: number } {
  if (typeof content === 'string') return { text: content, hasImage: false, unsupported: false, imageCount: 0 }
  if (!Array.isArray(content)) return { text: content == null ? '' : String(content), hasImage: false, unsupported: false, imageCount: 0 }
  let text = ''
  let hasImage = false
  let unsupported = false
  let imageCount = 0
  for (const part of content) {
    if (part && typeof part === 'object' && (part.type === 'image_url' || part.type === 'image' || part.type === 'input_image')) {
      hasImage = true
      imageCount++
      // 视觉降级：把图片转为可读文本说明，保证带图请求不被拒（默认声明模型带视觉）
      text += imagePlaceholder(part)
      continue
    }
    const t = textOfPart(part)
    if (t !== null) { text += t; continue }
    unsupported = true
  }
  return { text, hasImage, unsupported, imageCount }
}

/** OpenAI messages → DSH RequestMessage[]（同步纯函数，不触碰 llm）。 */
export function convertOpenAiRequest(body: any, route: DshRoute): Converted {
  const messages: any[] = []
  const systems: string[] = []
  let unsupported = ''
  for (const m of Array.isArray(body?.messages) ? body.messages : []) {
    const role = String(m?.role || 'user')
    if (role === 'system' || role === 'developer') {
      const c = contentText(m?.content)
      if (c.text) systems.push(c.text)
      continue
    }
    if (role === 'user') {
      const c = contentText(m?.content)
      messages.push({ role: 'user', content: [{ type: 'text', text: c.text }] })
      continue
    }
    if (role === 'assistant') {
      const c = contentText(m?.content)
      const blocks: any[] = []
      if (m?.reasoning_content) blocks.push({ type: 'reasoning', text: String(m.reasoning_content) })
      if (c.text) blocks.push({ type: 'text', text: c.text })
      for (const tc of Array.isArray(m?.tool_calls) ? m.tool_calls : []) {
        blocks.push({
          type: 'tool-call',
          id: String(tc?.id || ''),
          name: String(tc?.function?.name || tc?.name || ''),
          arguments: typeof tc?.function?.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc?.function?.arguments ?? tc?.arguments ?? {}),
        })
      }
      messages.push({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: blocks.length ? blocks : [{ type: 'text', text: '' }],
        source: { kind: 'model', provider: route.provider, model: route.model },
      })
      continue
    }
    if (role === 'tool') {
      const c = contentText(m?.content)
      const callId = String(m?.tool_call_id || '')
      messages.push({
        id: crypto.randomUUID(),
        role: 'tool',
        content: [{ type: 'text', text: c.text }],
        source: { kind: 'tool', callId },
        toolCallId: callId,
        isError: false,
      })
      continue
    }
    // 未知角色按用户消息处理
    const c = contentText(m?.content)
    messages.push({ role: 'user', content: [{ type: 'text', text: c.text }] })
  }
  const tools: any[] = []
  for (const t of Array.isArray(body?.tools) ? body.tools : []) {
    const fn = t?.function || t
    if (!fn || !fn.name) continue
    tools.push({
      name: String(fn.name),
      description: String(fn.description || ''),
      parameters: fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : { type: 'object', properties: {} },
    })
  }
  const stopRaw = body?.stop
  const stop = typeof stopRaw === 'string' ? [stopRaw] : Array.isArray(stopRaw) ? stopRaw.map(String) : undefined
  const maxTokens = Number(body?.max_completion_tokens ?? body?.max_tokens ?? 0) || undefined
  return {
    messages,
    system: systems.length ? systems.join('\n\n') : undefined,
    tools: tools.length ? tools : undefined,
    temperature: typeof body?.temperature === 'number' ? body.temperature : undefined,
    maxTokens,
    stop,
    reasoningEffort: typeof body?.reasoning_effort === 'string' ? body.reasoning_effort : undefined,
    unsupported: unsupported || undefined,
  }
}

export function buildDshOptions(body: any, route: DshRoute, signal?: AbortSignal): { options?: any; error?: string } {
  const c = convertOpenAiRequest(body, route)
  if (c.unsupported) return { error: c.unsupported }
  if (!c.messages.length) c.messages.push({ role: 'user', content: [{ type: 'text', text: '' }] })
  const options: any = { provider: route.provider, model: route.model, messages: c.messages, signal }
  if (c.system) options.system = c.system
  if (c.tools) options.tools = c.tools
  if (c.temperature !== undefined) options.temperature = c.temperature
  if (c.maxTokens !== undefined) options.maxTokens = c.maxTokens
  if (c.stop) options.stop = c.stop
  if (c.reasoningEffort) options.reasoningEffort = c.reasoningEffort
  return { options }
}

export interface Aggregated {
  content: string
  reasoning: string
  toolCalls: Array<{ index: number; id: string; name: string; arguments: string }>
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number }
  finishKind?: string
  failure?: any
}

function mapFinish(kind?: string): string {
  if (kind === 'tool-calls') return 'tool_calls'
  if (kind === 'max-tokens') return 'length'
  return 'stop'
}

function openaiUsage(u: any): any {
  if (!u) return undefined
  const input = Number(u.inputTokens ?? 0)
  const output = Number(u.outputTokens ?? 0)
  return { prompt_tokens: input, completion_tokens: output, total_tokens: Number(u.totalTokens ?? input + output) }
}

/** 消费 DSH StreamChunk 流并聚合（供非流式使用）。 */
export async function collectDsh(iterable: AsyncIterable<any>): Promise<Aggregated> {
  const agg: Aggregated = { content: '', reasoning: '', toolCalls: [] }
  const toolByIndex = new Map<number, { index: number; id: string; name: string; arguments: string }>()
  for await (const chunk of iterable) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'text-delta') agg.content += String(chunk.text ?? '')
    else if (chunk.type === 'reasoning-delta') agg.reasoning += String(chunk.text ?? '')
    else if (chunk.type === 'tool-call-delta') {
      const idx = Number(chunk.index ?? 0)
      let cur = toolByIndex.get(idx)
      if (!cur) { cur = { index: idx, id: String(chunk.id ?? ''), name: String(chunk.name ?? ''), arguments: '' }; toolByIndex.set(idx, cur) }
      if (chunk.id) cur.id = String(chunk.id)
      if (chunk.name) cur.name = String(chunk.name)
      if (chunk.argumentsDelta) cur.arguments += String(chunk.argumentsDelta)
    } else if (chunk.type === 'block-end') {
      // 某些适配器可能只给完整 block（无 delta）：文本块兜底
      const b = chunk.block
      if (b && b.type === 'text' && !agg.content) agg.content = String(b.text ?? '')
      else if (b && b.type === 'reasoning' && !agg.reasoning) agg.reasoning = String(b.text ?? '')
    } else if (chunk.type === 'usage') {
      agg.usage = chunk.usage || agg.usage
    } else if (chunk.type === 'finish') {
      agg.finishKind = chunk.reason?.kind
      if (chunk.reason?.failure) agg.failure = chunk.reason.failure
    }
  }
  agg.toolCalls = [...toolByIndex.values()].sort((a, b) => a.index - b.index)
  return agg
}

export function errorStatusOf(e: any): number {
  const status = Number(e?.failure?.status)
  if (status >= 400 && status <= 599) return status
  if (e?.failure?.code === 'RATE_LIMIT' || e?.failure?.code === 'ACCOUNT_QUOTA') return 429
  return 502
}

export function openaiError(reply: FastifyReply, status: number, message: string, code = 'upstream_failed') {
  reply.code(status)
  return { error: { message: String(message || '上游请求失败'), type: 'server_error', code } }
}

interface RelayArgs {
  req: any
  reply: FastifyReply
  llm: any
  route: DshRoute
  model: string
  body: any
  mult: number
  owner: string
  vkey: any
  pathname: string
  /** 故障转移用：在未向客户端写出任何内容前失败时不写 reply，返回 {ok:false,status,error} 供调用方换下一个候选。 */
  soft?: boolean
}

/** 直接走 DSH llm.stream 的 /v1/chat/completions 转发（流式 SSE / 非流式 JSON）。 */
export async function relayViaDsh(args: RelayArgs): Promise<any> {
  const { req, reply, llm, route, model, body, mult, owner, vkey, pathname } = args
  const soft = args.soft === true
  const softFail = (status: number, message: string, code = 'upstream_failed') => soft
    ? { ok: false as const, status, error: { message: String(message || '上游请求失败'), code } }
    : openaiError(reply, status, message, code)
  const started = Date.now()
  const d = db()
  const logRow = (status: number, inTok: number, outTok: number, err: string, credit: number) => {
    try {
      d.prepare('INSERT INTO requests (key_id, provider, model, status, latency_ms, input_tokens, output_tokens, path, error, owner, credit, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(String(vkey?.id || ''), route.provider, model, status, Date.now() - started, inTok, outTok, pathname, err, owner, credit, nowIso())
    } catch { /* ignore */ }
  }
  const built = buildDshOptions(body, route, undefined)
  if (built.error) {
    if (soft) return { ok: false as const, status: 400, error: { message: `不支持的请求内容: ${built.error}`, code: built.error } }
    reply.code(400)
    return { error: { message: `不支持的请求内容: ${built.error}`, type: 'invalid_request_error', code: built.error } }
  }
  const ac = new AbortController()
  let closed = false
  try {
    req?.raw?.on?.('close', () => { closed = true; try { ac.abort() } catch { /* ignore */ } })
  } catch { /* ignore */ }
  built.options.signal = ac.signal

  let iterable: AsyncIterable<any>
  try {
    iterable = llm.stream(built.options)
  } catch (e: any) {
    const status = errorStatusOf(e)
    logRow(status, 0, 0, String(e?.message || e).slice(0, 300), 0)
    return softFail(status, e?.failure?.message || e?.message || 'DSH 上游调用失败')
  }
  const it = (iterable as any)[Symbol.asyncIterator] ? (iterable as any)[Symbol.asyncIterator]() : iterable
  const streaming = body?.stream === true
  const id = 'chatcmpl-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24)
  const created = Math.floor(Date.now() / 1000)
  const agg: Aggregated = { content: '', reasoning: '', toolCalls: [] }
  const toolByIndex = new Map<number, { index: number; id: string; name: string; arguments: string }>()
  let sawRole = false
  let wroteHead = false
  let clientClosed = false
  const finishUsage = (u: any) => ({ prompt_tokens: Number(u?.inputTokens ?? 0), completion_tokens: Number(u?.outputTokens ?? 0), total_tokens: Number(u?.totalTokens ?? Number(u?.inputTokens ?? 0) + Number(u?.outputTokens ?? 0)) })
  const finalizeBilling = () => {
    const inTok = Number(agg.usage?.inputTokens ?? 0)
    const outTok = Number(agg.usage?.outputTokens ?? 0)
    const credit = ((inTok + outTok) / 1000) * mult
    if (owner && credit > 0) { try { chargeUser(owner, credit, model) } catch { /* ignore */ } }
    logRow(agg.finishKind === 'error' ? 502 : 200, inTok, outTok, agg.finishKind === 'error' ? String(agg.failure?.message || 'error').slice(0, 200) : '', credit)
  }

  enterInFlight()
  try {
    while (true) {
      let step: IteratorResult<any>
      try {
        step = await it.next()
      } catch (e: any) {
        const status = errorStatusOf(e)
        if (!wroteHead) {
          logRow(status, 0, 0, String(e?.message || e).slice(0, 300), 0)
          return softFail(status, e?.failure?.message || e?.message || 'DSH 上游调用失败')
        }
        try { reply.raw.write(`data: ${JSON.stringify({ error: { message: String(e?.failure?.message || e?.message || '上游失败'), type: 'server_error', code: 'upstream_failed' } })}\n\n`); reply.raw.write('data: [DONE]\n\n'); reply.raw.end() } catch { /* ignore */ }
        logRow(status, 0, 0, String(e?.message || e).slice(0, 300), 0)
        return
      }
      if (step.done) break
      const chunk = step.value
      if (!chunk || typeof chunk !== 'object') continue
      const push = (delta: any) => {
        if (!streaming || clientClosed) return
        if (!wroteHead) {
          reply.hijack()
          reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' })
          wroteHead = true
        }
        const deltaObj = sawRole ? delta : (() => { sawRole = true; return { role: 'assistant', ...delta } })()
        reply.raw.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: deltaObj, finish_reason: null }] })}\n\n`)
      }
      if (chunk.type === 'text-delta') {
        const t = String(chunk.text ?? '')
        agg.content += t
        if (t) push({ content: t })
      } else if (chunk.type === 'reasoning-delta') {
        const t = String(chunk.text ?? '')
        agg.reasoning += t
        if (t) push({ reasoning_content: t })
      } else if (chunk.type === 'tool-call-delta') {
        const idx = Number(chunk.index ?? 0)
        let cur = toolByIndex.get(idx)
        if (!cur) { cur = { index: idx, id: String(chunk.id ?? ''), name: String(chunk.name ?? ''), arguments: '' }; toolByIndex.set(idx, cur) }
        if (chunk.id) cur.id = String(chunk.id)
        if (chunk.name) cur.name = String(chunk.name)
        const argsDelta = String(chunk.argumentsDelta ?? '')
        cur.arguments += argsDelta
        const tc: any = { index: idx, id: cur.id, type: 'function', function: { name: cur.name, arguments: argsDelta } }
        push({ tool_calls: [tc] })
      } else if (chunk.type === 'block-end') {
        const b = chunk.block
        if (b && b.type === 'text' && !agg.content) {
          agg.content = String(b.text ?? '')
          push({ content: agg.content })
        } else if (b && b.type === 'reasoning' && !agg.reasoning) {
          agg.reasoning = String(b.text ?? '')
          push({ reasoning_content: agg.reasoning })
        }
      } else if (chunk.type === 'usage') {
        agg.usage = chunk.usage || agg.usage
      } else if (chunk.type === 'finish') {
        agg.finishKind = chunk.reason?.kind
        agg.failure = chunk.reason?.failure
      }
    }
    agg.toolCalls = [...toolByIndex.values()].sort((a, b) => a.index - b.index)

    if (agg.finishKind === 'error') {
      const msg = String(agg.failure?.message || 'DSH 上游失败')
      if (streaming && wroteHead) {
        try {
          reply.raw.write(`data: ${JSON.stringify({ error: { message: msg, type: 'server_error', code: 'upstream_failed' } })}\n\n`)
          reply.raw.write('data: [DONE]\n\n')
          reply.raw.end()
        } catch { /* ignore */ }
        finalizeBilling()
        return
      }
      finalizeBilling()
      const st = Number(agg.failure?.status) >= 400 ? Number(agg.failure.status) : 502
      if (soft) return { ok: false as const, status: st, error: { message: msg, code: 'upstream_failed' } }
      reply.code(st)
      return { error: { message: msg, type: 'server_error', code: 'upstream_failed' } }
    }

    const finishReason = mapFinish(agg.finishKind)
    if (streaming) {
      if (!wroteHead) {
        // 无任何增量也要给出合法 SSE
        reply.hijack()
        reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' })
        wroteHead = true
        reply.raw.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })}\n\n`)
      }
      reply.raw.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })}\n\n`)
      if (body?.stream_options?.include_usage) {
        reply.raw.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [], usage: finishUsage(agg.usage) })}\n\n`)
      }
      reply.raw.write('data: [DONE]\n\n')
      try { reply.raw.end() } catch { /* ignore */ }
      finalizeBilling()
      return
    }

    finalizeBilling()
    const message: any = { role: 'assistant', content: agg.content || (agg.toolCalls.length ? null : '') }
    if (agg.reasoning) message.reasoning_content = agg.reasoning
    if (agg.toolCalls.length) message.tool_calls = agg.toolCalls
    return {
      id, object: 'chat.completion', created, model,
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage: finishUsage(agg.usage),
    }
  } finally {
    if (closed) clientClosed = true
    leaveInFlight()
  }
}
