// DeepSeek web 端供应商插件（2026 协议，真机实测通过）。
// 协议封装在插件内：登录态凭据池、会话创建、DeepSeekHashV1 PoW、SSE 片段归一化、token 判活。
// 核心只按能力探测调用 relay.invokeChat；账号池轮换/冷却/冻结/计费由主体通用运行时负责。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire as _createRequire } from 'node:module';
const _require = _createRequire(import.meta.url);
const require = _require;
import {
  DEFAULT_WEB_TIMEOUT_MS, DEFAULT_SSE_IDLE_MS, WebUpstreamError,
  webFetch, consumeSseStream, openAiChunk, openAiCompletion, estimateWebUsage,
  readCredentialPool, writeCredentialPoolAtomic, maskSecret, deriveWebDeviceId,
} from '../web-upstream.js';

const API = 'https://chat.deepseek.com';
const WASM = path.join(path.dirname(new URL(import.meta.url).pathname), 'assets/sha3_wasm_bg.7b9ca65ddd.wasm');
const HEADERS = {
  'accept': '*/*',
  'accept-language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
  'origin': API,
  'referer': `${API}/`,
  'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"macOS"',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-origin',
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
  'x-app-version': '20241129.1',
  'x-client-locale': 'zh-CN',
  'x-client-platform': 'web',
  'x-client-version': '1.6.1',
};

const credFile = () => path.join(process.env.CRED_DIR || '/app/credentials', 'deepseek-web.json');

// ---------- PoW 求解（DeepSeekHashV1 / WASM） ----------
let wasmExports = null;
async function getWasm() {
  if (wasmExports) return wasmExports;
  const buf = fs.readFileSync(WASM);
  const { instance } = await WebAssembly.instantiate(buf, { wbg: {} });
  wasmExports = instance.exports;
  return wasmExports;
}
function encodeWasmString(wasm, text, allocate, reallocate) {
  const enc = new TextEncoder();
  const strLen = text.length;
  let ptr = allocate(strLen, 1) >>> 0;
  let mem = new Uint8Array(wasm.memory.buffer);
  let ascii = 0;
  for (; ascii < strLen; ascii++) {
    const c = text.charCodeAt(ascii);
    if (c > 127) break;
    mem[ptr + ascii] = c;
  }
  if (ascii !== strLen) {
    let tail = text;
    if (ascii > 0) tail = text.slice(ascii);
    ptr = reallocate(ptr, strLen, ascii + tail.length * 3, 1) >>> 0;
    mem = new Uint8Array(wasm.memory.buffer);
    const r = enc.encodeInto(tail, mem.subarray(ptr + ascii, ptr + ascii + tail.length * 3));
    ascii += r.written;
    ptr = reallocate(ptr, ascii + tail.length * 3, ascii, 1) >>> 0;
  }
  return { ptr, len: ascii };
}
export function solveDeepSeekChallenge(challenge, wasm) {
  const { algorithm, challenge: ch, salt, difficulty, expire_at } = challenge;
  if (algorithm !== 'DeepSeekHashV1') throw new WebUpstreamError(`不支持的挑战算法 ${algorithm}`, { status: 502 });
  const prefix = `${salt}_${expire_at}_`;
  const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
  try {
    const a = encodeWasmString(wasm, ch, wasm.__wbindgen_export_0, wasm.__wbindgen_export_1);
    const b = encodeWasmString(wasm, prefix, wasm.__wbindgen_export_0, wasm.__wbindgen_export_1);
    wasm.wasm_solve(retptr, a.ptr, a.len, b.ptr, b.len, difficulty);
    const dv = new DataView(wasm.memory.buffer);
    const status = dv.getInt32(retptr + 0, true);
    const value = dv.getFloat64(retptr + 8, true);
    if (!status) throw new WebUpstreamError('PoW 求解失败', { status: 502 });
    return Buffer.from(JSON.stringify({
      algorithm, challenge: ch, salt, answer: value, signature: challenge.signature,
      target_path: challenge.target_path || '/api/v0/chat/completion',
    })).toString('base64');
  } finally {
    wasm.__wbindgen_add_to_stack_pointer(16);
  }
}

// ---------- 底层协议 ----------
function authHeaders(credential, extra = {}) {
  const token = String(credential?.credential?.accessToken || credential?.accessToken || '').trim();
  const deviceId = String(credential?.credential?.deviceId || credential?.deviceId || '').trim()
    || deriveWebDeviceId(credential?.accountId || credential?.id || token);
  return {
    ...HEADERS,
    'x-device-id': deviceId,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

async function apiPost(credential, endpoint, body, { fetchImpl = fetch, timeoutMs = DEFAULT_WEB_TIMEOUT_MS, signal } = {}) {
  const res = await webFetch(`${API}${endpoint}`, {
    fetchImpl, timeoutMs, signal, method: 'POST',
    headers: authHeaders(credential, { 'content-type': 'application/json' }),
    body: JSON.stringify(body),
  });
  const text = await res.text().catch(() => '');
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  if (!res.ok || (json && json.code !== 0)) {
    const msg = json?.msg || json?.error?.message || text.slice(0, 200) || `HTTP ${res.status}`;
    throw new WebUpstreamError(`[请求deepseek失败]: ${msg}`, {
      status: res.status || 502, code: json?.data?.biz_code ?? json?.code, body: text.slice(0, 500),
      authFailure: json?.data?.biz_code === 40003 || json?.code === 40003 || res.status === 401,
      paramError: res.status === 400,
    });
  }
  return json;
}

async function createSession(credential, opts) {
  const j = await apiPost(credential, '/api/v0/chat_session/create', {}, opts);
  // 2026 协议：biz_data.chat_session.id（旧版为 biz_data.id）
  const id = j?.data?.biz_data?.chat_session?.id || j?.data?.biz_data?.id;
  if (!id) throw new WebUpstreamError('创建会话失败：未取得 chat_session_id', { status: 502, body: JSON.stringify(j).slice(0, 300) });
  return id;
}

async function createPowHeader(credential, opts) {
  const j = await apiPost(credential, '/api/v0/chat/create_pow_challenge', { target_path: '/api/v0/chat/completion' }, opts);
  const ch = j?.data?.biz_data?.challenge;
  if (!ch) throw new WebUpstreamError('创建 PoW 挑战失败', { status: 502, body: JSON.stringify(j).slice(0, 300) });
  const wasm = await getWasm();
  return solveDeepSeekChallenge(ch, wasm);
}

function promptOf(parsedBody) {
  const msgs = Array.isArray(parsedBody?.messages) ? parsedBody.messages : [];
  const user = [...msgs].reverse().find(m => m?.role === 'user');
  if (!user) return '';
  return typeof user.content === 'string' ? user.content
    : Array.isArray(user.content) ? user.content.filter(x => x?.type === 'text').map(x => x.text || '').join('\n') : '';
}

/** 从 2026 SSE 事件提取文本/推理增量。 */
export function extractDeltaFromEvent(ev) {
  if (!ev?.data || ev.data === '[DONE]') return null;
  let chunk;
  try { chunk = JSON.parse(ev.data); } catch { return null; }
  if (chunk?.error || chunk?.code === 40300 || chunk?.code === 40003) {
    throw new WebUpstreamError(`[请求deepseek失败]: ${chunk.msg || chunk.error?.message || JSON.stringify(chunk).slice(0, 200)}`, {
      status: chunk.code === 40003 ? 401 : 502, code: chunk.code,
      body: ev.data.slice(0, 400), authFailure: chunk.code === 40003,
    });
  }
  const frags = chunk?.v?.response?.fragments;
  if (!Array.isArray(frags) || !frags.length) return null;
  const thinking = chunk?.v?.response?.thinking_enabled === true;
  const content = frags.map(f => f?.content || '').join('');
  if (!content) return null;
  return thinking ? { reasoning_content: content } : { content };
}

/** 一次完整 chat：创建会话 → PoW → SSE 流 → OpenAI 输出。 */
export async function chatWithDeepSeekWeb({
  credential, modelId = 'deepseek-chat', parsedBody = {}, onChunk,
  signal, timeoutMs = DEFAULT_WEB_TIMEOUT_MS, idleTimeoutMs = DEFAULT_SSE_IDLE_MS,
  fetchImpl = fetch,
} = {}) {
  const opts = { fetchImpl, timeoutMs, signal };
  const isThink = /think|r1/i.test(String(modelId || '')) || parsedBody?.thinking_enabled === true;
  const isSearch = /search/i.test(String(modelId || '')) || parsedBody?.search_enabled === true;
  const prompt = promptOf(parsedBody);
  const [sessionId, pow] = await Promise.all([createSession(credential, opts), createPowHeader(credential, opts)]);

  const res = await webFetch(`${API}/api/v0/chat/completion`, {
    ...opts, method: 'POST',
    headers: authHeaders(credential, { 'content-type': 'application/json', 'x-ds-pow-response': pow }),
    body: JSON.stringify({
      chat_session_id: sessionId,
      parent_message_id: null,
      model_type: 'default',
      prompt,
      ref_file_ids: [],
      thinking_enabled: isThink,
      search_enabled: isSearch,
      action: null,
      preempt: false,
    }),
  });
  const ct = res.headers.get('content-type') || '';
  if (!res.ok || !ct.includes('text/event-stream')) {
    const text = await res.text().catch(() => '');
    throw new WebUpstreamError(`[请求deepseek失败]: HTTP ${res.status} ${text.slice(0, 200)}`, {
      status: res.status, body: text.slice(0, 500), authFailure: res.status === 401,
    });
  }
  const id = `${sessionId}@2`;
  const created = Math.floor(Date.now() / 1000);
  let full = '', reasoning = '', finished = false, sentRole = false;
  const emit = (delta, finishReason = null) => {
    if (!onChunk) return;
    const chunk = openAiChunk(delta, { id, model: modelId, created, finishReason });
    onChunk(chunk);
  };
  await consumeSseStream(res.body, {
    idleTimeoutMs, signal,
    onEvent: (ev) => {
      if (ev.event === 'close' || ev.data === '[DONE]') { finished = true; return false; }
      const d = extractDeltaFromEvent(ev);
      if (!d) return true;
      if (d.reasoning_content) {
        reasoning += d.reasoning_content;
        if (!sentRole) { emit({ role: 'assistant' }); sentRole = true; }
        emit({ reasoning_content: d.reasoning_content });
      } else {
        full += d.content;
        if (!sentRole) { emit({ role: 'assistant' }); sentRole = true; }
        emit({ content: d.content });
      }
      return true;
    },
  });
  const usage = estimateWebUsage({ input: prompt, output: full + reasoning });
  const json = openAiCompletion(full, { id, model: modelId, reasoning, usage, finishReason: 'stop' });
  if (!onChunk) return { ok: true, status: 200, json, usage };
  emit({}, 'stop');
  return { ok: true, status: 200, json, usage };
}

// ---------- 凭据池 ----------
function normalizeCredential(input = {}) {
  const token = String(input.accessToken || input.credential?.accessToken || '').trim();
  if (!token) return null;
  const account = String(input.account || input.accountName || '').trim();
  const accountId = String(input.accountId || '').trim() || crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
  const deviceId = String(input.deviceId || '').trim() || deriveWebDeviceId(accountId);
  return {
    id: accountId,
    label: account || `DeepSeek web端 · ${accountId.slice(0, 8)}`,
    credential: {
      accessToken: token,
      loginPassword: String(input.loginPassword || ''),
      deviceId,
      cookies: input.cookies || [],
      source: 'DeepSeek web端',
      relayUrl: input.relayUrl || 'http://127.0.0.1:8000',
      updatedAt: new Date().toISOString(),
    },
  };
}

export const deepseekWebProvider = {
  id: 'deepseek-web',
  name: 'DeepSeek web端',
  color: '#4d6bfe',
  glyph: 'DS',
  checkinInfo: '不支持（网页端额度自动重置）',
  ui: {
    manualToken: true,
    region: false,
    authCode: false,
    loginHint: 'DeepSeek web端：推荐使用「添加账号」直接粘贴 web 端 userToken；如需密码登录请在账号字段填手机号、手动 token 字段填登录密码，本插件会引导浏览器授权。',
  },
  credentials: {
    list() {
      const pool = readCredentialPool(credFile());
      return (pool.accounts || []).map(a => ({
        platform: 'DeepSeek web端',
        account: a.label || a.id,
        accountId: a.id,
        file: 'deepseek-web.json',
        masked: maskSecret(a.credential?.accessToken),
        refreshable: Boolean(a.credential?.loginPassword),
        status: 'active',
      }));
    },
    verify: async ({ accessToken, deviceId }) => {
      try {
        const r = await webFetch(`${API}/api/v0/users/current`, {
          headers: authHeaders({ credential: { accessToken, deviceId } }), timeoutMs: 15000,
        });
        const j = await r.json().catch(() => null);
        const ok = r.ok && j?.code === 0 && Boolean(j?.data?.biz_data?.token);
        return { ok, status: r.status, error: ok ? '' : (j?.msg || '鉴权失败') };
      } catch (e) { return { ok: false, error: String(e?.message || e).slice(0, 120) }; }
    },
    import: async (input = {}) => {
      const rec = normalizeCredential(input);
      if (!rec) return { ok: false, error: '缺少 accessToken（web 端 userToken）' };
      const pool = readCredentialPool(credFile());
      if (!Array.isArray(pool.accounts)) pool.accounts = [];
      const i = pool.accounts.findIndex(a => String(a.id) === rec.id || a.label === rec.label);
      if (i >= 0) {
        rec.credential = { ...pool.accounts[i].credential, ...rec.credential };
        pool.accounts[i] = rec;
      } else pool.accounts.push(rec);
      writeCredentialPoolAtomic(credFile(), pool);
      return { ok: true, platform: 'DeepSeek web端', account: rec.label, accountId: rec.id, file: 'deepseek-web.json', masked: maskSecret(rec.credential.accessToken) };
    },
    delete: async ({ account, accountId }) => {
      const pool = readCredentialPool(credFile());
      const before = (pool.accounts || []).length;
      pool.accounts = (pool.accounts || []).filter(a => !(
        (accountId && String(a.id) === String(accountId)) || (account && a.label === account)
      ));
      if (pool.accounts.length === before) return { ok: false, error: '账号不存在' };
      writeCredentialPoolAtomic(credFile(), pool);
      return { ok: true, platform: 'DeepSeek web端', removed: before - pool.accounts.length };
    },
    update: async (input = {}) => deepseekWebProvider.credentials.import(input),
  },
  relay: {
    directEnabledKey: 'deepseekWebDirectEnabled',
    scopeKey: 'deepseekWebDirectScope',
    invokeChat: chatWithDeepSeekWeb,
    readCredentials(credDir, account) {
      const pool = readCredentialPool(path.join(credDir, 'deepseek-web.json'));
      const target = String(account?.accountId || account?.id || '');
      const hit = (pool.accounts || []).find(a => String(a.id) === target || a.label === account?.account);
      if (hit) return hit;
      return (pool.accounts || [])[0] || null;
    },
  },
  login: {
    platformName: 'DeepSeek web端',
    start: async ({ mobile, password, captchaScript } = {}) => {
      const { startDeepSeekWebLogin } = await import('../deepseek-web-login.js');
      return startDeepSeekWebLogin({ mobile, password, captchaScript });
    },
    poll: async (loginId, opts = {}) => {
      const { pollDeepSeekWebLogin } = await import('../deepseek-web-login.js');
      return pollDeepSeekWebLogin(loginId, opts);
    },
    cancel: async (loginId) => {
      const { cancelDeepSeekWebLogin } = await import('../deepseek-web-login.js');
      return cancelDeepSeekWebLogin(loginId);
    },
    get: (loginId) => {
      const { getDeepSeekWebLogin } = require('../deepseek-web-login.js');
      return getDeepSeekWebLogin(loginId);
    },
    accountFromResult: acc => ({
      platform: 'DeepSeek web端',
      account: acc.mobile || 'DeepSeek web端',
      accountId: acc.userId || acc.mobile,
      accessToken: acc.accessToken,
      loginPassword: acc.loginPassword,
      deviceId: acc.deviceId,
      cookies: acc.cookies,
    }),
  },
  probe: async (account) => {
    const cred = deepseekWebProvider.relay.readCredentials(process.env.CRED_DIR || '/app/credentials', account);
    const r = await deepseekWebProvider.credentials.verify({ accessToken: cred?.credential?.accessToken, deviceId: cred?.credential?.deviceId });
    return { ok: r.ok, status: r.status, error: r.error || '' };
  },
};
