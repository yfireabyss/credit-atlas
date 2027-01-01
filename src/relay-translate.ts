/**
 * 协议转换层（0.3.0 补齐，轻量 RelayKit 风格）：
 * - OpenAI Chat 请求 → OpenAI Chat（直接透传）
 * - Anthropic Messages 请求 → OpenAI Chat 请求（system/角色/tool/图片占位）
 * - OpenAI Responses 请求 → OpenAI Chat 请求（input → messages）
 * - 反向：OpenAI Chat 响应 → Anthropic Messages 响应 / OpenAI Responses 响应
 * 仅做协议结构转换；平台自身不向任何上游添加自定义 HTTP 头。
 */

function txtOf(content: any): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : String(content)
  let out = ''
  for (const p of content) {
    if (typeof p === 'string') { out += p; continue }
    if (!p || typeof p !== 'object') continue
    if (p.type === 'text') out += String(p.text ?? '')
    else if (p.type === 'image_url' || p.type === 'image' || p.type === 'input_image') {
      const url = p.image_url?.url || p.image_url || p.source?.url || p.url || ''
      out += url ? `[用户发送了一张图片: ${String(url).slice(0, 200)}]` : '[用户发送了一张图片]'
    }
  }
  return out
}

/** Anthropic Messages 请求 → OpenAI Chat Completions 请求。 */
export function anthropicToOpenAI(req: any): any {
  const messages: any[] = []
  if (req?.system) {
    const sys = typeof req.system === 'string' ? req.system : txtOf(req.system)
    if (sys) messages.push({ role: 'system', content: sys })
  }
  for (const m of Array.isArray(req?.messages) ? req.messages : []) {
    const role = String(m?.role || 'user')
    if (role === 'assistant') {
      const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content ?? '') }]
      const textParts: string[] = []
      const toolCalls: any[] = []
      for (const b of blocks) {
        if (!b || typeof b !== 'object') continue
        if (b.type === 'text') textParts.push(String(b.text ?? ''))
        else if (b.type === 'tool_use') {
          toolCalls.push({ id: String(b.id || ''), type: 'function', function: { name: String(b.name || ''), arguments: typeof b.input === 'string' ? b.input : JSON.stringify(b.input ?? {}) } })
        }
      }
      const out: any = { role: 'assistant', content: textParts.join('') || '' }
      if (toolCalls.length) out.tool_calls = toolCalls
      messages.push(out)
    } else {
      messages.push({ role: 'user', content: txtOf(m?.content) })
    }
  }
  const out: any = { model: req?.model, messages }
  if (req?.max_tokens !== undefined) out.max_tokens = req.max_tokens
  if (req?.temperature !== undefined) out.temperature = req.temperature
  if (req?.stream !== undefined) out.stream = req.stream
  if (Array.isArray(req?.tools) && req.tools.length) {
    out.tools = req.tools.map((t: any) => ({
      type: 'function',
      function: { name: String(t?.name || t?.function?.name || ''), description: String(t?.description || t?.function?.description || ''), parameters: t?.input_schema || t?.function?.parameters || { type: 'object', properties: {} } },
    }))
  }
  return out
}

/** OpenAI Responses 请求 → OpenAI Chat Completions 请求。 */
export function responsesToOpenAI(req: any): any {
  const messages: any[] = []
  const sys = typeof req?.instructions === 'string' ? req.instructions : ''
  if (sys) messages.push({ role: 'system', content: sys })
  const input = req?.input
  if (typeof input === 'string') messages.push({ role: 'user', content: input })
  else if (Array.isArray(input)) {
    for (const m of input) {
      if (typeof m === 'string') { messages.push({ role: 'user', content: m }); continue }
      const role = String(m?.role || 'user')
      messages.push({ role: role === 'developer' ? 'system' : role, content: txtOf(m?.content ?? '') })
    }
  }
  const out: any = { model: req?.model, messages }
  if (req?.max_output_tokens !== undefined) out.max_tokens = req.max_output_tokens
  if (req?.temperature !== undefined) out.temperature = req.temperature
  if (req?.stream !== undefined) out.stream = req.stream
  return out
}

/** OpenAI Chat Completions 响应 → Anthropic Messages 响应。 */
export function openAIToAnthropic(resp: any, model: string): any {
  const choice = (resp?.choices || [])[0] || {}
  const msg = choice.message || {}
  const content: any[] = []
  if (msg.content) content.push({ type: 'text', text: String(msg.content) })
  for (const tc of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
    content.push({ type: 'tool_use', id: String(tc.id || ''), name: String(tc.function?.name || ''), input: (() => { try { return JSON.parse(tc.function?.arguments || '{}') } catch { return {} } })() })
  }
  const stop = choice.finish_reason === 'stop' ? 'end_turn' : (choice.finish_reason === 'length' ? 'max_tokens' : (choice.finish_reason === 'tool_calls' ? 'tool_use' : 'end_turn'))
  return {
    id: String(resp?.id || 'msg_' + Date.now()), type: 'message', role: 'assistant', model,
    content: content.length ? content : [{ type: 'text', text: '' }],
    stop_reason: stop,
    usage: { input_tokens: Number(resp?.usage?.prompt_tokens || 0), output_tokens: Number(resp?.usage?.completion_tokens || 0) },
  }
}

/** OpenAI Chat Completions 响应 → OpenAI Responses 响应。 */
export function openAIToResponses(resp: any, model: string): any {
  const choice = (resp?.choices || [])[0] || {}
  const text = String(choice.message?.content || '')
  return {
    id: String(resp?.id || 'resp_' + Date.now()), object: 'response', model,
    status: 'completed',
    output: [{ id: 'msg_' + Date.now(), type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] }],
    output_text: text,
    usage: { input_tokens: Number(resp?.usage?.prompt_tokens || 0), output_tokens: Number(resp?.usage?.completion_tokens || 0), total_tokens: Number(resp?.usage?.total_tokens || 0) },
  }
}
