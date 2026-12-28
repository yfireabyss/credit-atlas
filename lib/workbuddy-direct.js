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

/** 构造与官方客户端一致的聊天请求头（实测 CN 网关 200）。 */
export function buildChatHeaders(doc, { salt, machineId, sessionId } = {}) {
  const uid = String(doc.account?.uid || '');
  const id = uuidv7();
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
    'X-Conversation-ID': id,
    'X-Conversation-Request-ID': id,
    'X-Root-Request-ID': id,
    'X-Conversation-Message-ID': id,
  };
  for (const key of Object.keys(headers)) if (headers[key] === '' || headers[key] === undefined) delete headers[key];
  return headers;
}

/** 把 OpenAI 请求体整理为 WorkBuddy 网关接受的形状（system 头、developer→system、强制 stream）。 */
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
  const headers = buildChatHeaders(doc, { salt });
  const body = JSON.stringify({ ...prepareWorkBuddyBody(parsedBody), model: modelId });
  let response;
  try {
    response = await fetchImpl(`${baseUrl || chatBase(doc)}/v2/chat/completions`, {
      method: 'POST', headers, body, signal: signal || AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, status: 0, accountFault: true, error: `连接 WorkBuddy 失败：${error?.message || String(error)}` };
  }
  if (!response.ok) {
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
    if (onChunk) {
      const out = {
        id: chunk.id || state.id || 'chatcmpl', object: 'chat.completion.chunk',
        created: chunk.created || Math.floor(Date.now() / 1000), model: modelId,
        choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason || null }],
      };
      if (typeof delta.role === 'string' && delta.role !== '') out.choices[0].delta.role = delta.role;
      if (typeof delta.content === 'string' && delta.content !== '') out.choices[0].delta.content = delta.content;
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content !== '') out.choices[0].delta.reasoning_content = delta.reasoning_content;
      if (chunk.usage) out.usage = { prompt_tokens: chunk.usage.prompt_tokens || 0, completion_tokens: chunk.usage.completion_tokens || 0, total_tokens: chunk.usage.total_tokens || 0 };
      onChunk(out);
    }
  };

  const state = { id: '', content: '', reasoning: '', usage: null, finishReason: null };
  if (onChunk && response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() || '';
        for (const line of lines) consumeLine(line, state);
      }
      pending += decoder.decode();
      for (const line of pending.split(/\r?\n/)) consumeLine(line, state);
    } catch (error) {
      return { ok: false, status: 502, accountFault: true, error: `读取 WorkBuddy 流失败：${error?.message || String(error)}` };
    }
  } else {
    const text = await response.text().catch(() => '');
    for (const line of text.split(/\r?\n/)) consumeLine(line, state);
  }

  const message = { role: 'assistant', content: state.content };
  if (state.reasoning) message.reasoning_content = state.reasoning;
  const usage = state.usage
    ? { prompt_tokens: state.usage.prompt_tokens || 0, completion_tokens: state.usage.completion_tokens || 0, total_tokens: state.usage.total_tokens || 0 }
    : { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const json = {
    id: state.id || `chatcmpl-${crypto.randomBytes(8).toString('hex')}`,
    object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: modelId,
    choices: [{ index: 0, message, finish_reason: state.finishReason || 'stop' }],
    usage,
  };
  return { ok: true, status: 200, json, usage };
}
