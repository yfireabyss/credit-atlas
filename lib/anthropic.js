// Anthropic Messages API ⇄ OpenAI Chat Completions 转换层。
// 让 /v1/messages 客户端（Claude Code / Anthropic SDK / 支持 Anthropic 格式的客户端）
// 能直接调用本服务的模型目录、自动模式与账号轮换；内部依然走 OpenAI 形状的上游。
//
// 转换只覆盖文本/图片/工具调用/思考块/流式事件这些 Messages API 常用能力，
// 未知块原样降级为文本，避免丢内容。

/** Anthropic Messages 请求 → OpenAI Chat Completions 请求体。 */
export function anthropicToOpenAiRequest(body, modelOverride) {
  const src = body && typeof body === 'object' ? body : {};
  const out = {
    model: String(modelOverride || src.model || ''),
    messages: [],
    stream: src.stream === true,
  };
  if (src.max_tokens !== undefined) out.max_tokens = Number(src.max_tokens);
  if (src.temperature !== undefined) out.temperature = Number(src.temperature);
  if (src.top_p !== undefined) out.top_p = Number(src.top_p);
  if (src.stop_sequences !== undefined) out.stop = src.stop_sequences;
  if (src.metadata !== undefined) out.metadata = src.metadata;
  // 思考等级 / 推理强度：Anthropic 侧用 thinking（budget_tokens）表达，转成 OpenAI 形状的 thinking 字段交给平台的档位归一化处理
  if (src.thinking && typeof src.thinking === 'object') out.thinking = src.thinking;
  if (src.reasoning_effort !== undefined) out.reasoning_effort = src.reasoning_effort;

  // system：Anthropic 允许字符串或内容块数组
  if (src.system !== undefined) {
    const text = contentToText(src.system);
    if (text) out.messages.push({ role: 'system', content: text });
  }
  for (const msg of Array.isArray(src.messages) ? src.messages : []) {
    if (!msg || typeof msg !== 'object') continue;
    const role = msg.role === 'assistant' ? 'assistant' : 'user';
    const blocks = Array.isArray(msg.content) ? msg.content : [{ type: 'text', text: String(msg.content ?? '') }];
    // tool_result 需要拆成独立的 tool 消息（OpenAI 用 role=tool + tool_call_id）
    const toolResults = blocks.filter(b => b && b.type === 'tool_result');
    for (const tr of toolResults) {
      const content = typeof tr.content === 'string' ? tr.content : contentToText(tr.content);
      out.messages.push({ role: 'tool', tool_call_id: String(tr.tool_use_id || ''), content: content || '' });
    }
    const rest = blocks.filter(b => !(b && b.type === 'tool_result'));
    if (rest.length) out.messages.push({ role, content: openAiContent(rest) });
  }

  // 工具定义：Anthropic tools → OpenAI tools（function 类型）
  if (Array.isArray(src.tools) && src.tools.length) {
    out.tools = src.tools.map(t => ({
      type: 'function',
      function: {
        name: String(t.name || ''),
        ...(t.description ? { description: String(t.description) } : {}),
        parameters: t.input_schema || { type: 'object', properties: {} },
      },
    }));
  }
  if (src.tool_choice) {
    if (src.tool_choice.type === 'auto') out.tool_choice = 'auto';
    else if (src.tool_choice.type === 'any') out.tool_choice = 'required';
    else if (src.tool_choice.type === 'tool') out.tool_choice = { type: 'function', function: { name: String(src.tool_choice.name || '') } };
    else if (src.tool_choice.type === 'none') out.tool_choice = 'none';
  }
  return out;
}

function contentToText(content) {
  if (content === undefined || content === null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(b => typeof b === 'string' ? b : (b?.text || '')).join('\n');
  return String(content);
}

/** 把 Anthropic 的 user content 块数组压成 OpenAI 的 content（字符串或 part 数组）。 */
function openAiContent(blocks) {
  const parts = [];
  let hasImage = false;
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text') { parts.push(String(b.text ?? '')); continue; }
    if (b.type === 'image') {
      hasImage = true;
      const source = b.source || {};
      const url = source.type === 'base64'
        ? `data:${source.media_type || 'image/png'};base64,${source.data || ''}`
        : String(source.url || '');
      if (url) parts.push({ __image: url });
      continue;
    }
    if (b.type === 'tool_use') {
      // 历史里的 tool_use 作为助手工具调用：这里只在 assistant 消息里会被映射，单独出现时降级为文本
      parts.push(`[tool_use ${b.name || ''}]`);
      continue;
    }
    if (b.type === 'thinking') { parts.push(String(b.thinking || '')); continue; }
    if (b.type === 'document') { parts.push(String(b.title || b.name || '')); continue; }
    if (typeof b.text === 'string') parts.push(b.text);
  }
  if (!hasImage) return parts.join('');
  return parts.map(p => typeof p === 'string'
    ? { type: 'text', text: p }
    : { type: 'image_url', image_url: { url: p.__image } });
}

/** OpenAI Chat Completions 非流式响应 → Anthropic Message。 */
export function openAiToAnthropicMessage(json, model) {
  const choice = Array.isArray(json?.choices) ? json.choices[0] : null;
  const msg = choice?.message || {};
  const content = [];
  if (typeof msg.reasoning_content === 'string' && msg.reasoning_content) {
    content.push({ type: 'thinking', thinking: msg.reasoning_content });
  }
  if (typeof msg.content === 'string' && msg.content) {
    content.push({ type: 'text', text: msg.content });
  }
  for (const call of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
    let input = {};
    try { input = call?.function?.arguments ? JSON.parse(call.function.arguments) : {}; } catch { input = { raw: call?.function?.arguments || '' }; }
    content.push({ type: 'tool_use', id: String(call.id || 'toolu_' + Math.random().toString(36).slice(2)), name: String(call?.function?.name || ''), input });
  }
  if (!content.length) content.push({ type: 'text', text: '' });
  const finish = choice?.finish_reason;
  const stopReason = finish === 'tool_calls' ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn';
  const usage = { input_tokens: Number(json?.usage?.prompt_tokens || 0), output_tokens: Number(json?.usage?.completion_tokens || 0) };
  return {
    id: String(json?.id || 'msg_' + Math.random().toString(36).slice(2)),
    type: 'message', role: 'assistant', model: String(model || json?.model || ''),
    content, stop_reason: stopReason, stop_sequence: null,
    usage: { ...usage, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  };
}

/**
 * 把一组 OpenAI SSE chunk 文本/对象转换为 Anthropic SSE 事件文本。
 * 状态机：message_start → content_block_start/delta/stop → message_delta → message_stop。
 */
export function createAnthropicStreamWriter(model) {
  let started = false, blockIndex = -1, textOpen = false, thinkingOpen = false, toolOpen = false, toolIndex = -1;
  let usage = { input: 0, output: 0 };
  const events = [];
  const emit = (event, data) => events.push(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const messageId = 'msg_' + Math.random().toString(36).slice(2);
  const start = () => {
    if (started) return;
    started = true;
    emit('message_start', { type: 'message_start', message: { id: messageId, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
  };
  const openText = () => {
    if (textOpen) return;
    if (thinkingOpen) { emit('content_block_stop', { type: 'content_block_stop', index: blockIndex }); thinkingOpen = false; }
    blockIndex += 1; textOpen = true;
    emit('content_block_start', { type: 'content_block_start', index: blockIndex, content_block: { type: 'text', text: '' } });
  };
  const openThinking = () => {
    if (thinkingOpen) return;
    if (textOpen) { emit('content_block_stop', { type: 'content_block_stop', index: blockIndex }); textOpen = false; }
    blockIndex += 1; thinkingOpen = true;
    emit('content_block_start', { type: 'content_block_start', index: blockIndex, content_block: { type: 'thinking', thinking: '' } });
  };
  return {
    pushChunk(chunk) {
      if (!chunk || typeof chunk !== 'object') return;
      start();
      if (chunk.usage) usage = { input: Number(chunk.usage.prompt_tokens || usage.input || 0), output: Number(chunk.usage.completion_tokens || usage.output || 0) };
      const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
      if (!choice) return;
      const delta = choice.delta || {};
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        openThinking();
        emit('content_block_delta', { type: 'content_block_delta', index: blockIndex, delta: { type: 'thinking_delta', thinking: delta.reasoning_content } });
      }
      if (typeof delta.content === 'string' && delta.content) {
        openText();
        emit('content_block_delta', { type: 'content_block_delta', index: blockIndex, delta: { type: 'text_delta', text: delta.content } });
      }
      for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        if (!toolOpen) {
          if (textOpen) { emit('content_block_stop', { type: 'content_block_stop', index: blockIndex }); textOpen = false; }
          if (thinkingOpen) { emit('content_block_stop', { type: 'content_block_stop', index: blockIndex }); thinkingOpen = false; }
          blockIndex += 1; toolOpen = true; toolIndex = blockIndex;
          emit('content_block_start', { type: 'content_block_start', index: blockIndex, content_block: { type: 'tool_use', id: String(call.id || 'toolu_' + Math.random().toString(36).slice(2)), name: String(call?.function?.name || ''), input: {} } });
        }
        const args = call?.function?.arguments;
        if (typeof args === 'string' && args) emit('content_block_delta', { type: 'content_block_delta', index: blockIndex, delta: { type: 'input_json_delta', partial_json: args } });
      }
      if (choice.finish_reason) this._finishReason = choice.finish_reason;
    },
    finish() {
      start();
      if (textOpen) { emit('content_block_stop', { type: 'content_block_stop', index: blockIndex }); textOpen = false; }
      if (thinkingOpen) { emit('content_block_stop', { type: 'content_block_stop', index: blockIndex }); thinkingOpen = false; }
      if (toolOpen) { emit('content_block_stop', { type: 'content_block_stop', index: blockIndex }); toolOpen = false; }
      const finish = this._finishReason;
      const stopReason = finish === 'tool_calls' || toolOpen ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn';
      emit('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: usage.output } });
      emit('message_stop', { type: 'message_stop' });
      return events.splice(0).join('');
    },
    flush() { return events.splice(0).join(''); },
    get usage() { return usage; },
  };
}

/** 由最终非流式 OpenAI 响应生成 Anthropic 非流式响应（供无法增量解析的兜底路径）。 */
export function openAiToAnthropicMessageFromSse(sseText, model) {
  let content = '', reasoning = '';
  const toolCalls = [];
  let finish = null;
  let usage = { prompt_tokens: 0, completion_tokens: 0 };
  for (const line of String(sseText || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const payload = t.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    let chunk; try { chunk = JSON.parse(payload); } catch { continue; }
    if (chunk.usage) usage = { prompt_tokens: chunk.usage.prompt_tokens || 0, completion_tokens: chunk.usage.completion_tokens || 0 };
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
    if (!choice) continue;
    if (choice.finish_reason) finish = choice.finish_reason;
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === 'string') content += delta.content;
    if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
    for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const idx = Number(call.index || 0);
      if (!toolCalls[idx]) toolCalls[idx] = { id: call.id || '', name: '', arguments: '' };
      if (call.id) toolCalls[idx].id = call.id;
      if (call?.function?.name) toolCalls[idx].name += call.function.name;
      if (call?.function?.arguments) toolCalls[idx].arguments += call.function.arguments;
    }
  }
  const message = { role: 'assistant', content };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.length) message.tool_calls = toolCalls.filter(Boolean).map((c, i) => ({ id: c.id || `toolu_${i}`, type: 'function', function: { name: c.name, arguments: c.arguments } }));
  return openAiToAnthropicMessage({ id: 'msg_' + Math.random().toString(36).slice(2), object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish || 'stop' }], usage }, model);
}


/** 粗略估算 Messages 请求的 input_tokens（官方端点不支持时的兜底；按字符数/2 估算，上限不保证精确）。 */
export function estimateAnthropicTokens(body) {
  const text = JSON.stringify(body ?? {});
  return Math.max(1, Math.ceil(String(text).length / 2));
}
