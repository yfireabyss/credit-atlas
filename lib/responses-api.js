// OpenAI Responses API ↔ Chat Completions 的最小转换：让 /v1/responses 在直连路径上也能工作，
// 不再依赖 DSH 聚合网关转发（支持文本消息、function 工具调用/结果、instructions、reasoning.effort）。
import crypto from 'node:crypto';

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(p => {
      if (typeof p === 'string') return p;
      if (p && typeof p === 'object') return String(p.text ?? p.content ?? '');
      return '';
    }).join('');
  }
  return '';
}

/** Responses 请求体 → Chat Completions 请求体。 */
export function responsesRequestToChat(body = {}) {
  const messages = [];
  if (typeof body.instructions === 'string' && body.instructions) messages.push({ role: 'system', content: body.instructions });
  const input = body.input;
  if (typeof input === 'string') messages.push({ role: 'user', content: input });
  else if (Array.isArray(input)) {
    for (const it of input) {
      if (typeof it === 'string') { messages.push({ role: 'user', content: it }); continue; }
      if (!it || typeof it !== 'object') continue;
      const role = it.role;
      if (role === 'system' || role === 'developer' || role === 'user' || role === 'assistant') {
        messages.push({ role: role === 'developer' ? 'system' : role, content: contentToText(it.content) });
      } else if (it.type === 'function_call') {
        messages.push({ role: 'assistant', content: '', tool_calls: [{ id: String(it.call_id || it.id || ''), type: 'function', function: { name: String(it.name || ''), arguments: typeof it.arguments === 'string' ? it.arguments : JSON.stringify(it.arguments ?? {}) } }] });
      } else if (it.type === 'function_call_output') {
        const out = typeof it.output === 'string' ? it.output : JSON.stringify(it.output ?? '');
        messages.push({ role: 'tool', tool_call_id: String(it.call_id || ''), content: out });
      } else if (it.type === 'message' && it.role) {
        messages.push({ role: it.role === 'developer' ? 'system' : it.role, content: contentToText(it.content) });
      }
    }
  }
  const chat = { model: body.model, messages };
  if (Array.isArray(body.tools) && body.tools.length) {
    chat.tools = body.tools.map(t => {
      if (t && t.type === 'function' && t.function) return t;
      return { type: 'function', function: { name: String(t?.name || ''), description: String(t?.description || ''), parameters: t?.parameters || { type: 'object', properties: {} } } };
    });
  }
  if (body.tool_choice !== undefined) {
    if (typeof body.tool_choice === 'string') chat.tool_choice = body.tool_choice;
    else if (body.tool_choice && typeof body.tool_choice === 'object') {
      if (body.tool_choice.type === 'function' && body.tool_choice.name) chat.tool_choice = { type: 'function', function: { name: body.tool_choice.name } };
    }
  }
  if (body.max_output_tokens !== undefined) chat.max_tokens = body.max_output_tokens;
  if (body.temperature !== undefined) chat.temperature = body.temperature;
  if (body.top_p !== undefined) chat.top_p = body.top_p;
  if (body.reasoning && typeof body.reasoning.effort === 'string') chat.reasoning_effort = body.reasoning.effort;
  chat.stream = false; // 内部先收完整结果再转 Responses 格式
  return chat;
}

/** Chat Completions 响应 → Responses 响应对象。 */
export function chatCompletionToResponses(chat, model) {
  const now = Math.floor(Date.now() / 1000);
  const choice = Array.isArray(chat?.choices) ? chat.choices[0] || {} : {};
  const msg = choice.message || {};
  const output = [];
  const mkId = (p) => p + '_' + crypto.randomBytes(12).toString('hex');
  if (msg.reasoning_content) {
    output.push({ type: 'reasoning', id: mkId('rs'), status: 'completed', summary: [{ type: 'summary_text', text: String(msg.reasoning_content) }] });
  }
  if (msg.content) {
    output.push({ type: 'message', id: mkId('msg'), status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: String(msg.content), annotations: [] }] });
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const c of msg.tool_calls) {
      output.push({ type: 'function_call', id: mkId('fc'), status: 'completed', call_id: c.id || mkId('call'), name: c.function?.name || '', arguments: typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {}) });
    }
  }
  const text = typeof msg.content === 'string' ? msg.content : '';
  const usage = chat?.usage || {};
  return {
    id: mkId('resp'), object: 'response', created_at: chat?.created || now, status: 'completed', model: model || chat?.model || '',
    output, output_text: text,
    usage: { input_tokens: Number(usage.prompt_tokens || 0), output_tokens: Number(usage.completion_tokens || 0), total_tokens: Number(usage.total_tokens || 0) },
  };
}

/** 把 Responses 响应对象写为 OpenAI Responses 风格的 SSE 事件序列。 */
export function responsesSseEvents(resp) {
  const out = [];
  const emit = (event, payload) => out.push(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...payload })}\n\n`);
  emit('response.created', { response: { ...resp, status: 'in_progress', output: [], output_text: '' } });
  let outputIndex = 0;
  for (const item of resp.output || []) {
    if (item.type === 'reasoning') {
      emit('response.output_item.added', { output_index: outputIndex, item: { ...item, summary: [] } });
      emit('response.reasoning_text.delta', { item_id: item.id, output_index: outputIndex, content_index: 0, delta: item.summary?.[0]?.text || '' });
      emit('response.output_item.done', { output_index: outputIndex, item });
      outputIndex += 1;
    } else if (item.type === 'message') {
      const text = item.content?.[0]?.text || '';
      emit('response.output_item.added', { output_index: outputIndex, item: { ...item, content: [] } });
      emit('response.content_part.added', { item_id: item.id, output_index: outputIndex, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
      if (text) emit('response.output_text.delta', { item_id: item.id, output_index: outputIndex, content_index: 0, delta: text });
      emit('response.output_text.done', { item_id: item.id, output_index: outputIndex, content_index: 0, text });
      emit('response.content_part.done', { item_id: item.id, output_index: outputIndex, content_index: 0, part: { type: 'output_text', text, annotations: [] } });
      emit('response.output_item.done', { output_index: outputIndex, item });
      outputIndex += 1;
    } else if (item.type === 'function_call') {
      emit('response.output_item.added', { output_index: outputIndex, item: { ...item, arguments: '' } });
      emit('response.function_call_arguments.delta', { item_id: item.id, output_index: outputIndex, delta: item.arguments || '' });
      emit('response.function_call_arguments.done', { item_id: item.id, output_index: outputIndex, arguments: item.arguments || '' });
      emit('response.output_item.done', { output_index: outputIndex, item });
      outputIndex += 1;
    }
  }
  emit('response.completed', { response: resp });
  return out.join('');
}
