// Web 上游通用运行时：网页端/客户端逆向协议插件共用的传输、SSE、风控分类与凭据池能力。
// 站点专属协议（端点、鉴权字段、签名算法、模型目录）一律留在 lib/providers/*.js；
// 本模块只提供跨站可复用的骨架，不写死任何平台协议。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 网页端上游单次请求默认超时：长于 PoW+首帧（实测 0.74–2.4s），短于平台 300s 兜底。 */
export const DEFAULT_WEB_TIMEOUT_MS = 45000;
/** SSE 流空闲超时：上游偶发不发 close 也不发数据（实测 120s 挂起），超过即判账号故障。 */
export const DEFAULT_SSE_IDLE_MS = 30000;

export class WebUpstreamError extends Error {
  constructor(message, { status = 0, code = null, accountFault = true, authFailure = false, quotaExhausted = false, paramError = false, body = '' } = {}) {
    super(message);
    this.name = 'WebUpstreamError';
    this.status = status;
    this.code = code;
    this.accountFault = accountFault;
    this.authFailure = authFailure;
    this.quotaExhausted = quotaExhausted;
    this.paramError = paramError;
    this.body = body;
  }
}

/**
 * 把各网页站的失败响应归一成平台轮换/冷却需要的分类。
 * 覆盖实测到的码：DeepSeek 40003（鉴权失效）、豆包 710022004（风控）、429、401/403、400 参数错误。
 */
export function classifyWebFailure({ status = 0, body = '', code = null, errorMessage = '' } = {}) {
  const text = `${errorMessage} ${body}`.slice(0, 2000);
  let parsedCode = code;
  if (parsedCode === null) {
    const m = text.match(/(?:"code"\s*:\s*|code=)(-?\d{4,})/);
    if (m) parsedCode = Number(m[1]);
  }
  const authFailure = status === 401 || status === 403 || parsedCode === 40003 || parsedCode === 40002
    || /Authorization Failed|Missing Token|signed out|token expired|登录已过期/i.test(text);
  const paramError = status === 400 && !authFailure && !/rate.limit|risk|verify/i.test(text);
  const riskControl = parsedCode === 710022004 || /rate limited|semantic_reasoning|verify|人机验证|滑块/i.test(text);
  const quotaExhausted = status === 429 || riskControl
    || /quota|insufficient|额度不足|次数已用完|rate.limit/i.test(text);
  const accountFault = !paramError && (authFailure || quotaExhausted || status === 408 || status === 409
    || status === 425 || status >= 500 || status === 0);
  return {
    status: status || (authFailure ? 401 : quotaExhausted ? 429 : 502),
    code: parsedCode,
    authFailure,
    paramError,
    quotaExhausted,
    accountFault,
    reason: text.trim().slice(0, 240) || 'web upstream failed',
  };
}

/** 带超时的 fetch；不吞 AbortError，交给调用方做账号故障归类。 */
export async function webFetch(url, { fetchImpl = fetch, timeoutMs = DEFAULT_WEB_TIMEOUT_MS, signal, ...init } = {}) {
  const timer = signal ? null : AbortSignal.timeout(timeoutMs);
  const mergedSignal = signal ? (timeoutMs ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : signal) : timer;
  return fetchImpl(url, { ...init, signal: mergedSignal, redirect: 'error' });
}

/** 解析 SSE 文本帧（不依赖第三方 eventsource-parser）；返回 { event, data } 数组。 */
export function splitSseFrames(text) {
  const out = [];
  if (!text) return out;
  const blocks = String(text).replace(/\r\n/g, '\n').split(/\n\n+/);
  for (const block of blocks) {
    let event = 'message';
    const dataLines = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length) out.push({ event, data: dataLines.join('\n') });
  }
  return out;
}

/**
 * 逐帧消费 SSE ReadableStream，带空闲超时（修复上游不关流导致的挂起）。
 * onEvent({ event, data }) 返回 false 可提前终止。
 */
export async function consumeSseStream(stream, { onEvent, idleTimeoutMs = DEFAULT_SSE_IDLE_MS, signal } = {}) {
  if (!stream || typeof stream.getReader !== 'function') {
    throw new WebUpstreamError('上游未返回可读流', { status: 502 });
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lastActivity = Date.now();
  let frames = 0;
  try {
    while (true) {
      const wait = Math.max(1, idleTimeoutMs - (Date.now() - lastActivity));
      let raceTimer;
      const readPromise = reader.read();
      const timeoutPromise = new Promise((_, reject) => {
        raceTimer = setTimeout(() => reject(new WebUpstreamError(`SSE 空闲超时 ${idleTimeoutMs}ms`, { status: 504, accountFault: true })), wait);
        if (signal) signal.addEventListener('abort', () => reject(new WebUpstreamError('请求已取消', { status: 499, accountFault: false })), { once: true });
      });
      let chunk;
      try { chunk = await Promise.race([readPromise, timeoutPromise]); }
      finally { clearTimeout(raceTimer); }
      if (chunk.done) break;
      lastActivity = Date.now();
      buffer += decoder.decode(chunk.value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const ev of splitSseFrames(frame)) {
          frames++;
          if (onEvent && onEvent(ev) === false) return { frames, stopped: true };
        }
      }
    }
    if (buffer.trim()) {
      for (const ev of splitSseFrames(buffer)) {
        frames++;
        if (onEvent && onEvent(ev) === false) return { frames, stopped: true };
      }
    }
    if (!frames) throw new WebUpstreamError('上游 SSE 未返回任何事件', { status: 502, accountFault: true });
    return { frames, stopped: false };
  } finally {
    try { reader.releaseLock(); } catch { /* 已释放 */ }
  }
}

/** 构造 OpenAI 流式 chunk。 */
export function openAiChunk(delta, { id = 'chatcmpl-web', model = 'web', created = Math.floor(Date.now() / 1000), finishReason = null, usage } = {}) {
  const chunk = { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finishReason }] };
  if (usage) chunk.usage = usage;
  return chunk;
}

/** 构造 OpenAI 非流式补全（网页端上游通常不回 usage，用估算兜底）。 */
export function openAiCompletion(content, { id = 'chatcmpl-web', model = 'web', reasoning = '', usage, finishReason = 'stop' } = {}) {
  const message = { role: 'assistant', content: String(content || '') };
  if (reasoning) message.reasoning_content = String(reasoning);
  return {
    id, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

/** 由累计输出字符估算 usage，供计费/回填。 */
export function estimateWebUsage({ input = '', output = '', json = null } = {}) {
  const u = json?.usage || {};
  const inputTokens = Number(u.prompt_tokens ?? u.input_tokens ?? 0) || Math.max(1, Math.ceil(Buffer.byteLength(String(input || ''), 'utf8') / 3));
  const outputChars = Number.isFinite(Number(output)) ? Number(output) : String(output || '').length;
  const outputTokens = Number(u.completion_tokens ?? u.output_tokens ?? 0) || Math.max(1, Math.ceil(outputChars / 3));
  return { input: inputTokens, output: outputTokens, input_tokens: inputTokens, output_tokens: outputTokens, total_tokens: inputTokens + outputTokens };
}

/** 凭据池：0600 原子写，目录不存在自动创建。 */
export function readCredentialPool(file) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(d) ? { accounts: d } : (d && typeof d === 'object' ? d : { accounts: [] });
  } catch { return { accounts: [] }; }
}

export function writeCredentialPoolAtomic(file, pool) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(pool, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

export function maskSecret(value) {
  const s = String(value || '');
  if (!s) return '';
  return s.length <= 12 ? '****' : `${s.slice(0, 6)}…${s.slice(-4)}(len=${s.length})`;
}

/** 每账号确定性派生的设备 UUID（与凭据稳定绑定，跨重启不变）。 */
export function deriveWebDeviceId(accountKey, salt = 'web-upstream/device/v1') {
  const hex = crypto.createHash('sha256').update(`${salt}\0${accountKey}`, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * 统一调用入口：插件实现 relay.invokeChat（新契约）或 relay.chat（兼容既有 workbuddy/trae）。
 * 返回归一化的 { ok, status, json, body, error, usage, accountFault, authFailure, quotaExhausted, paramError, code }。
 */
export async function runWebChat({
  plugin, credential, account, modelId, parsedBody, onChunk, signal,
  timeoutMs = DEFAULT_WEB_TIMEOUT_MS, idleTimeoutMs = DEFAULT_SSE_IDLE_MS, fetchImpl = fetch,
} = {}) {
  const relay = plugin?.relay;
  if (!relay || (typeof relay.invokeChat !== 'function' && typeof relay.chat !== 'function')) {
    throw new WebUpstreamError(`供应商 ${plugin?.id || '未知'} 未提供 relay 能力`, { status: 503, accountFault: false });
  }
  const ctx = { credential, account, modelId, parsedBody, onChunk, signal, timeoutMs, idleTimeoutMs, fetchImpl };
  try {
    const raw = relay.invokeChat
      ? await relay.invokeChat(ctx)
      : await adaptLegacyRelayChat(relay.chat, ctx, plugin);
    if (raw && raw.ok === false) {
      const c = classifyWebFailure({ status: raw.status, body: raw.body, code: raw.code, errorMessage: raw.error });
      return { ...raw, ...c, ok: false };
    }
    if (!raw || !raw.json) {
      throw new WebUpstreamError('relay 未返回有效 chat.completion', { status: 502, accountFault: true });
    }
    return { ok: true, status: 200, json: raw.json, usage: raw.usage || extractUsageSafe(raw.json), accountFault: false, authFailure: false, quotaExhausted: false, paramError: false };
  } catch (err) {
    if (err instanceof WebUpstreamError) {
      const c = classifyWebFailure({ status: err.status, body: err.body, code: err.code, errorMessage: err.message });
      return { ok: false, status: c.status, error: err.message, body: err.body, ...c };
    }
    const c = classifyWebFailure({ errorMessage: err?.message || String(err) });
    return { ok: false, status: c.status, error: err?.message || String(err), ...c };
  }
}

function extractUsageSafe(json) {
  const u = json?.usage || {};
  return {
    input: Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0,
    output: Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0,
  };
}

/** 兼容既有 workbuddy / trae 两套 relay.chat 签名，不改动它们的调用逻辑。 */
async function adaptLegacyRelayChat(fn, ctx, plugin) {
  const { credential, account, modelId, parsedBody, onChunk, signal, timeoutMs } = ctx;
  if (plugin.id === 'workbuddy') {
    return fn({
      doc: credential?.doc || credential,
      salt: credential?.salt,
      modelId,
      parsedBody,
      signal,
      timeoutMs,
      onChunk,
    });
  }
  if (plugin.id === 'trae') {
    return fn({ credential, model: modelId, payload: parsedBody, timeoutMs, signal });
  }
  return fn(ctx);
}
