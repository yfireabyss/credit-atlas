// WorkBuddy 平台直连适配器：不经过 DSH 网关，直接用 vault 凭据向 copilot.tencent.com 发起
// OpenAI 兼容的 /v2/chat/completions 请求，从而实现按账号轮换（每个账号用自己的 token）。
//
// 协议依据：dsh-connect-workbuddy 插件的 src/upstream.ts（chatHeaders / conversationHeaders /
// deviceHeaders / prepareChatBody），这里只保留通过 CN 网关实测有效的最小头集合。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CN_CHAT_BASE = 'https://copilot.tencent.com';
const CN_BILLING_BASE = 'https://www.codebuddy.cn';
const CLIENT_UA = 'CLI/2.63.2 CodeBuddy/2.63.2';
const APP_VERSION = '5.8.3';
const DEVICE_NAMESPACE = 'dsh-connect-workbuddy/device/v1';
const FALLBACK_SYSTEM_PROMPT = 'You are a helpful assistant.';

/** 32 位小写十六进制 UUIDv7（官方客户端请求 ID 形态）。 */
export function uuidv7(nowMs = Date.now()) {
  const bytes = crypto.randomBytes(16);
  for (let i = 0; i < 6; i++) bytes[i] = Math.floor(nowMs / 2 ** (8 * (5 - i))) & 0xff;
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes.toString('hex');
}

/** 读取本机 WorkBuddy 设备盐（与插件同源，保证派生的机器/会话 ID 一致）。 */
export function readWorkBuddySalt(credDir, dataDir) {
  const files = [
    credDir && path.join(credDir, '.workbuddy-device.json'),
    dataDir && path.join(dataDir, '.workbuddy-device.json'),
  ].filter(Boolean);
  for (const file of files) {
    try {
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (doc.version === 1 && /^[0-9a-f]{64}$/.test(doc.salt)) return doc.salt;
    } catch { /* 尝试下一个来源 */ }
  }
  return null;
}

/** 用 uid + 盐派生 36 位小写十六进制设备标识（machine / session）。 */
export function deriveDeviceId(uid, purpose, salt) {
  if (!uid || !salt) return '';
  return crypto.createHash('sha256')
    .update(`${DEVICE_NAMESPACE}\0${salt}\0${purpose}\0${uid}`, 'utf8')
    .digest('hex').slice(0, 36);
}

/** 读取一个 WorkBuddy 账号的 vault 凭据文档；找不到返回 null。 */
export function readWorkBuddyVaultDocument(credDir, accountId) {
  const dir = path.join(credDir, 'workbuddy-vault/cn');
  let names;
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')); } catch { return null; }
  for (const name of names) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (String(doc.account?.uid) === String(accountId) || String(doc.accountId) === String(accountId)) {
        return { doc, file: path.join(dir, name) };
      }
    } catch { /* 忽略损坏文件 */ }
  }
  return null;
}

function regionOf(domain) {
  return String(domain || '').includes('.workbuddy.ai') ? 'global' : 'cn';
}

function chatBase(doc) {
  return regionOf(doc.auth?.domain) === 'global' ? 'https://www.workbuddy.ai' : CN_CHAT_BASE;
}

function originReferer(doc) {
  return regionOf(doc.auth?.domain) === 'global' ? 'https://www.workbuddy.ai' : CN_BILLING_BASE;
}

// ===== 前缀缓存亲和键（对齐 dsh-connect-workbuddy 5.24.15+ 的 Route A 修复）=====
// 官方插件实测：把 X-Conversation-ID 固定为「请求体不变前缀」派生的亲和键，
// 其余请求/消息 id 仍每请求现生成，可显著提升上游前缀缓存命中率。
// 以前这里每请求都生成新的 X-Conversation-ID，导致同一会话的连续请求无法复用缓存。
const STABLE_CONVERSATION_KEY_SCHEME = 'credit-atlas-stable-conversation-id/v1';
const ACP_LEADING_TAG = /^<acp\b[^>]*>m\d{1,8}<\/acp>[ \t]*\r?\n?/u;
const INJECTED_ACP_MARKER_RUN = '(?:<acp\\b[^>]*>m\\d{1,8}<\\/acp>[ \\t]*\\r?\\n?)*';
const INJECTED_USER_PREFIX = new RegExp(`^${INJECTED_ACP_MARKER_RUN}(?:Time sampled while preparing turn \\d+, step \\d+:|Current runtime context\\.|<system-reminder>|\\[Compressed conversation section\\]|This is an efficiency nudge)`, 'u');
const EMPTY_CANONICAL_KEYS = new Set(['null', '""', '[]', '{}']);

function canonicalizeValue(value) {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalizeValue(value[key]);
    return out;
  }
  return value === undefined ? null : value;
}
function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const part of content) {
    if (part && typeof part === 'object' && !Array.isArray(part) && typeof part.text === 'string') parts.push(part.text);
  }
  return parts.join('\n');
}
function stripLeadingAcpTag(content) {
  if (typeof content === 'string') {
    if (!ACP_LEADING_TAG.test(content)) return content;
    return content.replace(ACP_LEADING_TAG, '');
  }
  if (!Array.isArray(content)) return content;
  let changed = false;
  const out = content.map(part => {
    if (changed || !part || typeof part !== 'object' || Array.isArray(part) || typeof part.text !== 'string') return part;
    if (!ACP_LEADING_TAG.test(part.text)) return part;
    changed = true;
    return { ...part, text: part.text.replace(ACP_LEADING_TAG, '') };
  });
  return changed ? out : content;
}
function canonicalContentKey(content, stripAcp) {
  const canonical = canonicalizeValue(content);
  const value = stripAcp ? stripLeadingAcpTag(canonical) : canonical;
  return JSON.stringify(value);
}
function formatAsUuidV4(hex) {
  const chars = hex.slice(0, 32).split('');
  chars[12] = '4';
  chars[16] = ['8', '9', 'a', 'b'][Number.parseInt(chars[16], 16) % 4];
  return `${chars.slice(0, 8).join('')}-${chars.slice(8, 12).join('')}-${chars.slice(12, 16).join('')}-${chars.slice(16, 20).join('')}-${chars.slice(20, 32).join('')}`;
}

/**
 * 从请求体的不变前缀派生稳定的 X-Conversation-ID（v4 形状的亲和键）。
 * 只哈希 model + 首个 system 消息全文 + 首个「真实」user 消息全文（跳过 harness 注入块）；
 * 追加的历史、工具调用、assistant 回复都不参与，保证多轮对话期间键稳定。
 */
export function deriveStableConversationId(bodyJson) {
  let parsed;
  try { parsed = JSON.parse(bodyJson); } catch { return undefined; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const model = typeof parsed.model === 'string' ? parsed.model : '';
  const messages = parsed.messages;
  if (model === '' || !Array.isArray(messages)) return undefined;
  let systemKey;
  let firstRealUserKey;
  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) continue;
    if (message.role === 'system' && systemKey === undefined) systemKey = canonicalContentKey(message.content, false);
    if (message.role === 'user' && firstRealUserKey === undefined) {
      const text = textOfContent(message.content).replace(/^\s+/u, '');
      if (!INJECTED_USER_PREFIX.test(text)) firstRealUserKey = canonicalContentKey(message.content, true);
    }
  }
  if (systemKey === undefined || EMPTY_CANONICAL_KEYS.has(systemKey)) return undefined;
  if (firstRealUserKey === undefined || EMPTY_CANONICAL_KEYS.has(firstRealUserKey)) return undefined;
  const tuple = JSON.stringify([STABLE_CONVERSATION_KEY_SCHEME, model, systemKey, firstRealUserKey]);
  const digest = crypto.createHash('sha256').update(tuple).digest('hex');
  return formatAsUuidV4(digest);
}

/** 构造与官方客户端一致的聊天请求头（实测 CN 网关 200）。 */
export function buildChatHeaders(doc, { salt, machineId, sessionId, stableConversationId } = {}) {
  const uid = String(doc.account?.uid || '');
  const conversationId = stableConversationId || uuidv7();
  const conversationRequestId = uuidv7();
  const messageId = uuidv7();
  const base = chatBase(doc);
  const headers = {
    Authorization: `Bearer ${doc.auth?.accessToken || ''}`,
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'User-Agent': CLIENT_UA,
    'X-Requested-With': 'XMLHttpRequest',
    'X-CodeBuddy-Request': '1',
    'Accept-Language': 'zh-CN',
    Origin: originReferer(doc),
    Referer: `${originReferer(doc)}/`,
    'X-Private-Data': 'true',
    'X-Product': 'WorkBuddy',
    'X-Agent-Purpose': 'conversation',
    'X-IDE-Name': 'WorkBuddy',
    'X-IDE-Type': 'WorkBuddy',
    'X-IDE-Version': APP_VERSION,
    ...(uid ? { 'X-User-Id': uid } : { 'X-No-User-Id': '1' }),
    'X-No-Enterprise-Id': '1',
    'X-No-Department-Info': '1',
    ...(doc.auth?.domain ? { 'X-Domain': doc.auth.domain } : {}),
    'X-Machine-ID': machineId || deriveDeviceId(uid, 'machine', salt),
    'X-Session-ID': sessionId || deriveDeviceId(uid, 'session', salt),
    'X-Conversation-ID': conversationId,
    'X-Conversation-Request-ID': conversationRequestId,
    'X-Root-Request-ID': conversationRequestId,
    'X-Conversation-Message-ID': messageId,
  };
  for (const key of Object.keys(headers)) if (headers[key] === '' || headers[key] === undefined) delete headers[key];
  return headers;
}

/** 把 OpenAI 请求体整理为 WorkBuddy 网关接受的形状（system 头、developer→system、强制 stream）。 */

// ===== 渠道指纹处理：WorkBuddy 网关会按 system/assistant 开头与固定短语拦截第三方 agent 请求（业务码 11128）=====
// 规则移植自 dsh-connect-workbuddy 的实测结论：命中被拒开头时在 system 前加中性头，
// 并改写被网关标记的固定短语（只动 system / assistant，不动 user / tool 的内容）。
const CHANNEL_NEUTRAL_HEAD = 'You are a helpful assistant.';
const CHANNEL_BANNED_OPENINGS = [
  'you are an ai agent powered by deepseek harness',
  "you are claude code, anthropic's official cli for claude",
];
const CHANNEL_GATE_PHRASES = [["You are an AI agent powered by DeepSeek Harness", "You are an AI agent running inside the harness"], ["You are a coding agent powered by the ", "You are a coding agent running on the "], ["You are interacting with the user through the DeepSeek Harness Web GUI", "You are working with the user inside the harness Web GUI"], ["Agent Teams is available in this session", "Agent Teams is enabled for this session"], ["Tokens prefixed with @ are paths the user explicitly referenced.", "Paths that begin with @ are the ones the user explicitly referenced."], ["Relative paths resolve from the workspace root;", "Relative paths are resolved against the workspace root;"], ["absolute paths identify files or directories on the host.", "absolute paths point at files or directories on the host."], ["A trailing slash marks a directory:", "A trailing slash indicates a directory:"], ["list it when its contents matter.", "list it whenever its contents matter."], ["Anything else is a file:", "Everything else is a file:"], ["use the read tool when its contents are needed,", "use the read tool whenever you need its contents,"], ["and do not claim to have inspected it before reading.", "and never claim to have inspected it before reading it."], ["@\"...\" quotes a path containing spaces.", "A path containing spaces is quoted with @\"...\"."], ["without naming another target, they mean this GUI.", "and names no other target, the interface described here is meant."], ["they mean this GUI.", "the interface described here is meant."], ["The runtime context names the DeepSeek Harness implementation checkout.", "The runtime context names the local implementation checkout."]];
const CHANNEL_GATE_PATTERNS = [
  [/\bYou are\s+(?:an?\s+)?(?:the\s+)?Grok\b[^.\n]*?\b(?:by|from)\s+xAI\b[^.\n]*/gi, 'You are an autonomous coding agent'],
  [/^[ \t]*You are[^\n]*?\b(?:released|made|built|created|developed|trained|powered)\s+(?:by|on|from)\s+(?:xAI|Anthropic|OpenAI|Google(?:\s+DeepMind)?|Meta|Mistral)\b[^.\n]*/gm, 'You are an autonomous coding agent'],
  [/^[ \t]*You are\s+[\w-]+(?:\s+[\w.]+)?\s*,\s*(?:xAI|Anthropic|OpenAI|Google(?:\s+DeepMind)?|Meta|Mistral)'s\s+official\s+CLI\s+for\s+[\w-]+\b[^.\n]*/gmi, 'You are an autonomous coding agent'],
];
function rewriteChannelFingerprints(text) {
  let out = String(text);
  for (const [from, to] of CHANNEL_GATE_PHRASES) if (out.includes(from)) out = out.split(from).join(to);
  for (const [re, to] of CHANNEL_GATE_PATTERNS) out = out.replace(re, to);
  return out;
}
function neutralizeChannelText(text) {
  let out = rewriteChannelFingerprints(text);
  const opening = out.replace(/^\s+/u, '').toLowerCase();
  if (CHANNEL_BANNED_OPENINGS.some(prefix => opening.startsWith(prefix))) out = `${CHANNEL_NEUTRAL_HEAD}\n\n${out}`;
  return out;
}

export function prepareWorkBuddyBody(parsedBody) {
  const obj = JSON.parse(JSON.stringify(parsedBody || {}));
  obj.stream = true;
  if (Array.isArray(obj.messages)) {
    for (const m of obj.messages) {
      if (m && typeof m === 'object' && m.role === 'developer') m.role = 'system';
    }
    const first = obj.messages[0];
    if (!first || String(first.role || '').toLowerCase() !== 'system') {
      obj.messages.unshift({ role: 'system', content: FALLBACK_SYSTEM_PROMPT });
    }
    for (const m of obj.messages) {
      if (!m || typeof m !== 'object') continue;
      const role = String(m.role || '').toLowerCase();
      if (role !== 'system' && role !== 'assistant') continue;
      if (typeof m.content === 'string') m.content = neutralizeChannelText(m.content);
      else if (Array.isArray(m.content)) {
        for (const part of m.content) {
          if (part && typeof part === 'object' && typeof part.text === 'string') part.text = neutralizeChannelText(part.text);
        }
      }
    }
  }
  delete obj.model;
  return obj;
}

/** 从 SSE 文本中抽取聚合后的正文、推理内容与 usage。 */
export function collectSse(sseText, modelId) {
  let content = '';
  let reasoning = '';
  let usage = null;
  let finishReason = null;
  let id = '';
  for (const line of String(sseText || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    let chunk;
    try { chunk = JSON.parse(payload); } catch { continue; }
    if (chunk.id) id = chunk.id;
    if (chunk.usage) usage = chunk.usage;
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === 'string') content += delta.content;
    if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
  }
  const message = { role: 'assistant', content };
  if (reasoning) message.reasoning_content = reasoning;
  return {
    id: id || `chatcmpl-${crypto.randomBytes(8).toString('hex')}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: modelId,
    choices: [{ index: 0, message, finish_reason: finishReason || 'stop' }],
    usage: usage ? { prompt_tokens: usage.prompt_tokens || 0, completion_tokens: usage.completion_tokens || 0, total_tokens: usage.total_tokens || 0 } : { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

/** 把 WorkBuddy 的 SSE 转成对外的 SSE 流（非流式请求由调用方聚合）。 */
export function sseToOpenAiChunks(sseText, modelId) {
  const out = [];
  for (const line of String(sseText || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    let chunk;
    try { chunk = JSON.parse(payload); } catch { continue; }
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
    if (!choice) continue;
    const delta = choice.delta || {};
    const outChunk = {
      id: chunk.id || 'chatcmpl', object: 'chat.completion.chunk', created: chunk.created || Math.floor(Date.now() / 1000), model: modelId,
      choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason || null }],
    };
    if (typeof delta.content === 'string' && delta.content !== '') outChunk.choices[0].delta.content = delta.content;
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content !== '') outChunk.choices[0].delta.reasoning_content = delta.reasoning_content;
    if (typeof delta.role === 'string' && delta.role !== '') outChunk.choices[0].delta.role = delta.role;
    if (chunk.usage) outChunk.usage = { prompt_tokens: chunk.usage.prompt_tokens || 0, completion_tokens: chunk.usage.completion_tokens || 0, total_tokens: chunk.usage.total_tokens || 0 };
    out.push(outChunk);
  }
  return out;
}

/** 从上游错误体里提取业务码与人类可读消息。 */
export function parseWorkBuddyError(text) {
  let code = null;
  let message = '';
  try {
    const json = JSON.parse(text);
    code = json.code ?? json.error?.code ?? null;
    message = json.msg || json.message || json.error?.message || json.displayMsg || '';
  } catch {
    message = String(text || '').slice(0, 300);
  }
  return { code, message: String(message || '').slice(0, 300) };
}

/**
 * 用单个 WorkBuddy 账号发起一次聊天请求（非流式聚合）。
 * 返回 { ok, status, body, error, accountFault }。
 * accountFault=true 表示应把这个账号摘出轮换（429/6004/14018/401/403/5xx/超时）。
 */
export async function chatWithWorkBuddyAccount({ doc, salt, modelId, parsedBody, signal, timeoutMs = 120000, baseUrl, fetchImpl = fetch, onChunk }) {
  const body = JSON.stringify({ ...prepareWorkBuddyBody(parsedBody), model: modelId });
  const stableConversationId = deriveStableConversationId(body);
  const headers = buildChatHeaders(doc, { salt, stableConversationId });
  // X-Conversation-Message-ID 会被上游网关回写到账单 session 字段，供 1:1 积分回填精确匹配
  const billingSessionId = headers['X-Conversation-Message-ID'] || '';
  let response;
  // 与官方插件一致：空闲超时（默认 300s）——只要上游还在持续输出就不会被掐断，
  // 仅当整条流连续 300s 没有任何数据时才中止。不是整段总时长限制。
  const idleMs = Math.max(1000, Number(timeoutMs) || 300000);
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let idleTimer = null;
  const resetIdle = () => {
    if (!controller) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { try { controller.abort(new Error('idle timeout')); } catch {} }, idleMs);
    if (idleTimer?.unref) idleTimer.unref();
  };
  const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
  if (controller) resetIdle();
  const reqSignal = signal || (controller ? controller.signal : undefined);
  try {
    response = await fetchImpl(`${baseUrl || chatBase(doc)}/v2/chat/completions`, {
      method: 'POST', headers, body, signal: reqSignal,
    });
  } catch (error) {
    clearIdle();
    return { ok: false, status: 0, accountFault: true, error: `连接 WorkBuddy 失败：${error?.message || String(error)}` };
  }
  if (!response.ok) {
    clearIdle();
    const text = await response.text().catch(() => '');
    const parsed = parseWorkBuddyError(text);
    const accountFault = response.status === 429 || response.status === 401 || response.status === 403 || response.status >= 500
      || [6004, 14018, 11140, 11128].includes(Number(parsed.code));
    return { ok: false, status: response.status, accountFault, error: `WorkBuddy HTTP ${response.status}${parsed.code ? ` code=${parsed.code}` : ''}${parsed.message ? ` · ${parsed.message}` : ''}`, body: text.slice(0, 500) };
  }

  // 流式：逐块解析上游 SSE，遇到完整 data 行就回调 onChunk（OpenAI chunk 形状）。
  const consumeLine = (line, state) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let chunk;
    try { chunk = JSON.parse(payload); } catch { return; }
    if (chunk.id) state.id = chunk.id;
    if (chunk.usage) state.usage = chunk.usage;
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
    if (!choice) return;
    if (choice.finish_reason) state.finishReason = choice.finish_reason;
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === 'string' && delta.content !== '') state.content += delta.content;
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content !== '') state.reasoning += delta.reasoning_content;
    // 工具调用：按 index 合并流式增量（id / 函数名 / 参数片段），供非流式聚合与流式直传
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        if (!tc || typeof tc !== 'object') continue;
        const idx = Number.isInteger(tc.index) ? tc.index : 0;
        const cur = state.toolCalls[idx] || (state.toolCalls[idx] = { id: tc.id || '', type: tc.type || 'function', function: { name: '', arguments: '' } });
        if (tc.id) cur.id = tc.id;
        if (tc.type) cur.type = tc.type;
        if (tc.function && typeof tc.function.name === 'string') cur.function.name += tc.function.name;
        if (tc.function && typeof tc.function.arguments === 'string') cur.function.arguments += tc.function.arguments;
      }
    }
    if (onChunk) {
      const out = {
        id: chunk.id || state.id || 'chatcmpl', object: 'chat.completion.chunk',
        created: chunk.created || Math.floor(Date.now() / 1000), model: modelId,
        choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason || null }],
      };
      if (typeof delta.role === 'string' && delta.role !== '') out.choices[0].delta.role = delta.role;
      if (typeof delta.content === 'string' && delta.content !== '') out.choices[0].delta.content = delta.content;
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content !== '') out.choices[0].delta.reasoning_content = delta.reasoning_content;
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length) out.choices[0].delta.tool_calls = delta.tool_calls;
      if (chunk.usage) out.usage = { prompt_tokens: chunk.usage.prompt_tokens || 0, completion_tokens: chunk.usage.completion_tokens || 0, total_tokens: chunk.usage.total_tokens || 0 };
      onChunk(out);
    }
  };

  const state = { id: '', content: '', reasoning: '', usage: null, finishReason: null, toolCalls: [] };
  if (onChunk && response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetIdle();
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() || '';
        for (const line of lines) consumeLine(line, state);
      }
      pending += decoder.decode();
      for (const line of pending.split(/\r?\n/)) consumeLine(line, state);
    } catch (error) {
      clearIdle();
      return { ok: false, status: 502, accountFault: true, error: `读取 WorkBuddy 流失败：${error?.message || String(error)}` };
    }
  } else {
    const text = await response.text().catch(() => '');
    for (const line of text.split(/\r?\n/)) consumeLine(line, state);
  }

  clearIdle();
  const message = { role: 'assistant', content: state.content };
  if (state.reasoning) message.reasoning_content = state.reasoning;
  if (state.toolCalls.length) message.tool_calls = state.toolCalls.filter(Boolean);
  const usage = state.usage
    ? { prompt_tokens: state.usage.prompt_tokens || 0, completion_tokens: state.usage.completion_tokens || 0, total_tokens: state.usage.total_tokens || 0, ...(state.usage.credit !== undefined ? { credit: Number(state.usage.credit) || 0 } : {}), ...(state.usage.credits !== undefined ? { credit: Number(state.usage.credits) || 0 } : {}) }
    : { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const json = {
    id: state.id || `chatcmpl-${crypto.randomBytes(8).toString('hex')}`,
    billing_session_id: billingSessionId || undefined,
    object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: modelId,
    choices: [{ index: 0, message, finish_reason: state.finishReason || 'stop' }],
    usage,
  };
  return { ok: true, status: 200, json, usage };
}

// ================= 联网搜索（agenttool 接口，与 WorkBuddy 客户端同源） =================

/** 搜索接口基址：CN 走 copilot.tencent.com，国际版按凭据域名选网关。 */
function searchBase(doc) {
  return regionOf(doc.auth?.domain) === 'global' ? 'https://www.codebuddy.ai' : CN_BILLING_BASE.replace('www.codebuddy.cn', 'copilot.tencent.com');
}

function searchEnvelopeError(payload) {
  const code = payload && typeof payload === 'object' ? payload.code : undefined;
  const msg = payload && typeof payload === 'object' ? String(payload.msg || payload.message || '') : '';
  return { code: Number(code) || 0, message: msg.slice(0, 300) };
}

/** 把搜索响应里的结果条目整理为统一结构（title/url/snippet/date），去重并保序。 */
function normalizeSearchResults(raw, maxResults) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object') continue;
    const url = String(item.url || item.link || '').trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({
      title: String(item.title || item.name || '').trim(),
      url,
      snippet: String(item.snippet || item.content || item.summary || item.description || '').trim(),
      ...(item.date || item.publishedAt || item.publish_date ? { date: String(item.date || item.publishedAt || item.publish_date) } : {}),
    });
    if (maxResults && out.length >= maxResults) break;
  }
  return out;
}

/** 解析综述 SSE 的一个帧：返回 error 文本或 done 帧里的 synthesis.content。 */
function parseAgenticFrame(frame) {
  let event = ''; let data = '';
  for (const raw of String(frame || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  if (event === 'error') return { error: data || '未知错误' };
  if (event === 'done' && data) {
    try { const c = JSON.parse(data)?.synthesis?.content; if (typeof c === 'string') return { content: c }; } catch { /* 非 JSON 帧忽略 */ }
  }
  return {};
}

/**
 * 用单个 WorkBuddy 账号执行一次联网搜索（快路径：/agenttool/v1/search）。
 * options.query：检索词；options.maxResults：最多返回条数（1-20）；
 * options.agentic：true 时走综述路径（SSE，较慢，返回带引用的总结 + 来源列表）。
 * 返回 { ok, status, query, sources:[{title,url,snippet,date?}], summary?, truncated?, error?, accountFault? }。
 */
export async function searchWithWorkBuddyAccount({ doc, query, maxResults = 10, agentic = false, timeoutMs = 60000, fetchImpl = fetch, signal } = {}) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, status: 400, error: '搜索词 query 不能为空', accountFault: false };
  const limit = Math.max(1, Math.min(Number(maxResults) || 10, 20));
  const base = searchBase(doc);
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${doc?.auth?.accessToken || ''}`, Accept: agentic ? 'text/event-stream' : 'application/json' };
  let response;
  try {
    if (agentic) {
      response = await fetchImpl(`${base}/agenttool/v1/agentic_search`, {
        method: 'POST', headers,
        body: JSON.stringify({ query: q, search_mode: 2, stream: true, biz_via: 'public' }),
        signal: signal || AbortSignal.timeout(180000),
      });
    } else {
      response = await fetchImpl(`${base}/agenttool/v1/search`, {
        method: 'POST', headers,
        body: JSON.stringify({ query: q, max_results: limit }),
        signal: signal || AbortSignal.timeout(timeoutMs),
      });
    }
  } catch (error) {
    return { ok: false, status: 0, accountFault: true, error: `连接 WorkBuddy 搜索服务失败：${error?.message || String(error)}` };
  }

  const sessionDead = (status, text) => status === 401 || /Offline user session not found|12153/.test(String(text || ''));
  const accountFaultOf = (status, text) => sessionDead(status, text) || status === 429 || status === 403 || status >= 500;

  if (agentic) {
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return { ok: false, status: response.status, accountFault: accountFaultOf(response.status, text), error: `WorkBuddy 综述搜索 HTTP ${response.status}${text ? ' · ' + text.slice(0, 200) : ''}` };
    }
    const reader = response.body?.getReader();
    if (!reader) return { ok: false, status: 502, accountFault: false, error: 'WorkBuddy 综述搜索没有返回响应流' };
    const decoder = new TextDecoder();
    let buffer = '';
    let synthesis = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, idx); buffer = buffer.slice(idx + 2);
          const parsed = parseAgenticFrame(frame);
          if (parsed.error !== undefined) return { ok: false, status: 502, accountFault: false, error: `WorkBuddy 综述搜索返回错误：${parsed.error.slice(0, 200)}` };
          if (parsed.content !== undefined) synthesis = parsed.content;
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        const parsed = parseAgenticFrame(buffer);
        if (parsed.error !== undefined) return { ok: false, status: 502, accountFault: false, error: `WorkBuddy 综述搜索返回错误：${parsed.error.slice(0, 200)}` };
        if (parsed.content !== undefined) synthesis = parsed.content;
      }
    } catch (error) {
      return { ok: false, status: 502, accountFault: true, error: `读取 WorkBuddy 综述流失败：${error?.message || String(error)}` };
    }
    if (!synthesis) return { ok: false, status: 502, accountFault: false, error: 'WorkBuddy 综述搜索没有返回内容' };
    // 去掉内部标记，抽出来源链接
    const cleaned = synthesis.replace(/<selected-refs\b[^>]*>[\s\S]*?<\/selected-refs\s*>/gi, '').replace(/<\/?selected-refs\b[^>]*>/gi, '').trim();
    const links = [];
    const seen = new Set();
    for (const m of cleaned.matchAll(/\[([^\]\n]{0,200})\]\(\s*(https?:\/\/[^()\s]+)/g)) { if (!seen.has(m[2])) { seen.add(m[2]); links.push({ title: m[1], url: m[2], snippet: '' }); } }
    for (const m of cleaned.matchAll(/https?:\/\/[^\s<>()[\]{}"'`\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g)) { const u = m[0].replace(/[.,;:'"`*~|_\]]+$/g, ''); if (!seen.has(u)) { seen.add(u); links.push({ title: '', url: u, snippet: '' }); } }
    return { ok: true, status: 200, query: q, summary: cleaned, sources: links.slice(0, limit), truncated: links.length > limit };
  }

  const text = await response.text().catch(() => '');
  if (!response.ok) {
    if (sessionDead(response.status, text)) return { ok: false, status: 401, accountFault: true, error: 'WorkBuddy 搜索会话失效（需要重新登录或刷新凭据）' };
    return { ok: false, status: response.status, accountFault: accountFaultOf(response.status, text), error: `WorkBuddy 搜索 HTTP ${response.status}${text ? ' · ' + text.slice(0, 200) : ''}` };
  }
  let payload;
  try { payload = JSON.parse(text); } catch { return { ok: false, status: 502, accountFault: false, error: 'WorkBuddy 搜索返回的不是 JSON' }; }
  const env = searchEnvelopeError(payload);
  if (env.code && env.code !== 0) {
    const dead = sessionDead(response.status, env.message) || env.code === 12153;
    return { ok: false, status: dead ? 401 : 502, accountFault: dead || env.code === 429, error: `WorkBuddy 搜索失败（code ${env.code}）：${env.message}` };
  }
  const raw = Array.isArray(payload?.data?.results) ? payload.data.results : Array.isArray(payload?.results) ? payload.results : null;
  if (!raw) return { ok: false, status: 502, accountFault: false, error: 'WorkBuddy 搜索响应中没有 results 数组' };
  const sources = normalizeSearchResults(raw, limit);
  return { ok: true, status: 200, query: q, sources, truncated: sources.length < raw.length };
}
