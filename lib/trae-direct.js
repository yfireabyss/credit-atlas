// Trae 官方 agent-v3 直连客户端（不经过 DSH 聚合网关）。
// 协议依据：dsh-connect-trae 插件的 agent-v3 实现，实测 2026-12-28：
//   POST https://api5-normal.mchost.guru/api/agent/v3/create_agent_task
//   请求体 AES-256-GCM 加密（X-Request-Pin=saltHex、X-Requested-At），响应为 text/event-stream。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ORIGIN = 'https://api5-normal.mchost.guru';
const CREATE_PATH = '/api/agent/v3/create_agent_task';
const DEFAULT_BASE_KEY_HEX = '6195f24ca4d430f8a4833de7db8dac37d148a084e7464a351ffa68585c16b955';
const TRAE_VERSION = '3.4.38';
const TRAE_VERSION_CODE = '20261124';
const TRAE_APP_ID = '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8';
const AVAILABLE_TERMINAL_TEXT = '<available_terminal>\nNo available terminals. Running command will automatically create a new terminal.\n</available_terminal>';

function hexOf(seed, len = 32) {
  return crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, len);
}

/** 读取 Trae 凭据池（只读，不打印）。 */
export function readTraeDirectCredentials(credDir) {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(credDir, '.trae-auth.cn.json'), 'utf8'));
    return (Array.isArray(doc?.credentials) ? doc.credentials : []).filter(c => c && c.accessToken);
  } catch { return []; }
}

/** AES-256-GCM 加密 agent-v3 请求体：baseKey 前 8 字节 XOR salt，AAD=requestedAt。 */
export function encryptAgentV3Body(plaintext) {
  const raw = process.env.TRAE_AGENT_V3_BASE_KEY || DEFAULT_BASE_KEY_HEX;
  const base = Buffer.from(String(raw).trim(), 'hex');
  const salt = crypto.randomBytes(8);
  const nonce = crypto.randomBytes(12);
  const requestedAt = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(base);
  for (let i = 0; i < 8; i += 1) key[i] ^= salt[i];
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(requestedAt, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const blob = Buffer.concat([nonce, ct, cipher.getAuthTag()]);
  return { body: blob.toString('base64'), pin: salt.toString('hex'), requestedAt };
}

/** 把 OpenAI messages 展开成 agent-v3 的 prompt / systemPrompt（文本版）。 */
export function flattenTraeMessages(messages) {
  const systemTexts = [];
  const blocks = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue;
    const role = String(m.role || '').trim().toLowerCase();
    const text = typeof m.content === 'string'
      ? m.content
      : Array.isArray(m.content)
        ? m.content.map(p => (p && typeof p === 'object' ? String(p.text ?? '') : String(p ?? ''))).join('')
        : '';
    if (role === 'system' || role === 'developer') { if (text) systemTexts.push(text); continue; }
    if (role === 'user') blocks.push('User: ' + text);
    else if (role === 'assistant') {
      let block = 'Assistant: ' + text;
      for (const call of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
        const fn = call?.function || {};
        block += `\n[Assistant called tool ${fn.name || ''} (call_id=${call.id || ''}) with arguments: ${typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {})}]`;
      }
      blocks.push(block);
    } else if (role === 'tool' || role === 'function') {
      blocks.push(`Tool result (call_id=${m.tool_call_id || m.call_id || ''}${m.name ? `, name=${m.name}` : ''}):\n${text}`);
    } else blocks.push(`${role || 'user'}: ${text}`);
  }
  if (!blocks.length) throw new Error('messages must contain a non-system message');
  return { prompt: blocks.join('\n\n'), systemPrompt: systemTexts.join('\n\n') };
}

/**
 * 从 OpenAI messages 派生 Trae agent-v3 的稳定 conversation_id（对齐 dsh-connect-trae 的 firstUserBasis / deriveConversationId）。
 * 官方实测：Trae 服务端存在跨进程、跨会话存活的前缀缓存；conversation_id 固定为
 * 「首个非空 user 消息全文」的域隔离 SHA-256 摘要（v4 形状 UUID）时，同一前缀的
 * 多轮请求会命中 cache_read_input_tokens。以前本实现每请求随机 conversation_id，
 * 导致服务端前缀缓存无法复用。
 */
export function deriveTraeConversationId(messages, uid) {
  const scope = String(uid || '');
  let first = '';
  for (const raw of Array.isArray(messages) ? messages : []) {
    if (!raw || typeof raw !== 'object') continue;
    if (String(raw.role || '').trim().toLowerCase() !== 'user') continue;
    const content = raw.content;
    if (typeof content === 'string' && content.trim() !== '') { first = content.trim(); break; }
    if (Array.isArray(content)) {
      const parts = [];
      for (const part of content) {
        if (typeof part === 'string') { parts.push(part); continue; }
        if (part && typeof part === 'object') {
          if (typeof part.text === 'string' && part.text !== '') parts.push(part.text);
          else if (part.image_url?.url || part.image?.url) {
            const url = String(part.image_url?.url || part.image?.url);
            parts.push(`[image:${crypto.createHash('sha256').update(url).digest('hex').slice(0, 16)}]`);
          }
        }
      }
      first = parts.join('\n').trim();
      if (first !== '') break;
    }
  }
  if (first === '') return crypto.randomUUID();
  const basis = `agent-v3-first|${scope}|${first}`;
  const raw = Buffer.from(crypto.createHash('sha256').update(basis, 'utf8').digest().subarray(0, 16));
  raw[6] = ((raw[6] ?? 0) & 0x0f) | 0x40;
  raw[8] = ((raw[8] ?? 0) & 0x3f) | 0x80;
  const hex = raw.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** OpenAI tools → agent-v3 mcp_tool_list / mcp_tool_name / available_tool_list。 */
function toolSpecsOf(payload) {
  const tools = Array.isArray(payload?.tools) ? payload.tools : [];
  const names = [];
  const specs = [];
  for (const t of tools) {
    const fn = t?.function || t || {};
    const name = String(fn.name || '').trim();
    if (!name || names.includes(name)) continue;
    let schema = '{"type":"object","properties":{}}';
    if (typeof fn.parameters === 'string') { try { schema = JSON.stringify(JSON.parse(fn.parameters)); } catch { /* 保留空 schema */ } }
    else if (fn.parameters && typeof fn.parameters === 'object') schema = JSON.stringify(fn.parameters);
    specs.push({ name, label: name, full_label: 'client_' + name, description: String(fn.description || ''), input_schema: schema });
    names.push(name);
  }
  return {
    servers: specs.length ? [{ server_name: 'client', server_label: 'client', defer_loading: false, defer_loading_server_name: 'client', tools: specs }] : [],
    names: specs.length ? { client: names } : {},
    available: names.map(n => 'client_' + n),
  };
}

function availableToolListForUpstream(available) {
  const list = [...available];
  while (list.length < 16) list.push('');
  return list;
}

/** 构造 agent-v3 create_agent_task 请求体。 */
export function buildTraeAgentV3Body({ payload, model, credential, deviceId }) {
  const uid = String(credential.userId || '');
  if (!uid) throw new Error('Trae credential has no userId');
  const { prompt, systemPrompt } = flattenTraeMessages(payload.messages);
  const toolInfo = toolSpecsOf(payload);
  const conversationId = deriveTraeConversationId(payload.messages, uid);
  const now = new Date();
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', weekday: 'long' }).format(now);
  const variables = {
    agent_name: 'Agent', agent_type: 'solo_agent', is_solo_mode: true, is_in_chat_mode: false, is_in_plan_v2: true, finish_tool_name: 'finish',
    response_can_be_text: true, native_function_call: true, is_auto_mode: false, powered_by: model, date,
    current_time: date.replace(/-/g, '') + ' 00:00:00, ' + weekday, user_timezone: 'Asia/Shanghai', workspace_folder: '', workspace_folders: '',
    workspace_rule: '', global_rule: '', left_turns: null, enable_multi_agent_reader: false, sub_agents: null, parent_agent_instruction: null,
    user_auto_run_prompt: null, custom_agent_prompt: systemPrompt || null, system_type: 'Linux', locale: 'zh-cn', language_settings: 'zh-cn',
    environment_context: '', os_version: 'Linux', available_commands: null, actived_environments: '', supported_environments: '',
    init_env_enabled: 'true', has_terminal_info: true, max_terminals_count: 5, available_terminals_count: 0,
    available_terminals: AVAILABLE_TERMINAL_TEXT, terminal_shell_type: 'bash', memory_info: null, project_chat_memory_folder: '',
    chat_memory_folder: '', project_id_for_chat_memory: '', enable_chat_memory_with_history: false, enable_todo_list: true, empty_todo_list: true,
    current_filename: '', brand: 'Trae', hash_workspace: false, hash_code: 0, hash_file: 0, hash_folder: 0, is_command: false, identifier: '',
    is_inline_chat: false, badge_clickable: true, workspace_path: '', file_path: null, is_workspace_folder_changed: false, is_worktree: false,
    home_dir: '', unique_user_id: deviceId || uid, workspace_id: '', user_data_dir: '', skills_dir: null, vm_session_base_dir: null, work_dir: null,
    upload_dir: null, design_libraries_dir: null, enable_terminal_tool: null, enable_plan_mode: null, language: '', raw_input: prompt,
    input: prompt, user_input: prompt, doc_type: '', sandbox_mode_enabled: 'true', sandbox_filesystem_config: '', sandbox_network_config: null,
    ralph_loop_context: null, is_scheduled_task: null,
  };
  const query = JSON.stringify([{ type: 'text', data: { content: prompt } }]);
  const body = {
    agent_id: null, tunnel_id: null, is_custom_model: false, provider: '', conversation_id: conversationId, session_id: crypto.randomBytes(12).toString('hex'),
    user_id: uid, device_id: deviceId, ide_version: TRAE_VERSION, plugin_channel: 'stable_cn', agent_type: 'solo_agent', function: 'solo_agent',
    config_name: model, model_name: model, config_source: 1, agent_version: 'v3', mode_type: 2, is_solo_mode: true, session_type: 'side_chat',
    permission_profile_id: 'auto_approval', extra: { auth_token: credential.accessToken, user_scope: 'marscode' },
    query, user_input: { id: crypto.randomBytes(12).toString('hex'), messages: [{ type: 'text', text_content: prompt }], query },
    history_id_list: [], missing_history: null, available_tool_list: availableToolListForUpstream(toolInfo.available),
    mcp_tool_list: toolInfo.servers, mcp_tool_name: toolInfo.names,
    render_context: { variables: JSON.stringify(variables), references: {} },
    request_seq: 1, queue_id: null, custom_agent_list: [], custom_subagent_info: {},
    extra_config: {
      disable_parallel_agent: true, enable_todo_list: true, enable_core_memory: false, enable_ask_user_question_tool_user_config: true,
      enable_init_command_user_config: false, enable_chat_memory_user_config: false, enable_cloud_memory_client_config: false,
      disable_exit_plan_mode_tool: true, visible_session_ids: null, hooks_configured: false,
    },
    skill_list: [], skill_list_changed: false, access_type: 0, is_remote_req: false, mcp_folder_base_path: '', enable_decouple_model_extra_config: true,
    history_message_limit: 600, raw_rules: systemPrompt ? [{ file_path: 'SYSTEM_INSTRUCTIONS.md', content: systemPrompt, rule_type: 'always_apply' }] : [],
  };
  if (typeof payload.reasoning_effort === 'string' && payload.reasoning_effort !== '') body.reasoning_effort_level = payload.reasoning_effort;
  return body;
}

/** 构造 agent-v3 请求头。 */
export function buildTraeAgentV3Headers({ credential, deviceId, machineId, encrypted }) {
  const uid = String(credential.userId || '');
  const reqId = crypto.randomUUID();
  const trace = reqId.replace(/-/g, '').slice(0, 32);
  return {
    Authorization: `Cloud-IDE-JWT ${credential.accessToken}`,
    'X-Ide-Token': credential.accessToken,
    'x-plugin-channel': 'stable_cn',
    'User-Agent': 'TraeClient/TTNet',
    'x-app-id': TRAE_APP_ID,
    'Package-Type': 'stable_cn',
    'x-device-cpu': 'Intel',
    'x-device-brand': encodeURIComponent('All Series'),
    'x-os-version': encodeURIComponent('Linux'),
    'x-app-version': TRAE_VERSION,
    'x-ide-version': TRAE_VERSION,
    'x-app-version-code': TRAE_VERSION_CODE,
    'x-ide-version-code': TRAE_VERSION_CODE,
    'x-ide-version-type': 'stable',
    'App-Version': TRAE_VERSION,
    'X-User-Region': 'CN',
    'X-Harness': '1',
    'X-Bridge-Transport': 'aha',
    'X-Agent-Host-Type': '0',
    'X-Lgw-Req-Sdk-Type': '3',
    'x-machine-id': machineId,
    'x-device-id': deviceId,
    'x-device-type': 'linux',
    'x-custom-trace-id': trace,
    'x-flow-traceparent': `04-${trace}-${trace.slice(0, 16)}-01`,
    Traceparent: `00-${trace}-${trace.slice(0, 16)}-01`,
    'request-traffic-type': 'prod',
    'Content-Type': 'application/json',
    'X-Cloudide-Token': credential.accessToken,
    'x-uid': uid,
    'x-request-id': reqId,
    'x-trae-request-id': reqId,
    Accept: 'text/event-stream',
    'X-Request-Pin': encrypted.pin,
    'X-Requested-At': encrypted.requestedAt,
    'X-Requested-At-Ms': String(Date.now()),
  };
}

function parseSseEvents(text) {
  const out = [];
  const blocks = String(text || '').split(/\n\n+/);
  for (const block of blocks) {
    let name = '';
    const dataLines = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (!name && !dataLines.length) continue;
    const raw = dataLines.join('\n');
    let data = raw;
    try { data = JSON.parse(raw); } catch { /* 保留原文字符串 */ }
    out.push({ name, data });
  }
  return out;
}

/**
 * 直连调用 Trae agent-v3（非工具调用路径为主；工具调用事件做尽力解析）。
 * 返回 { ok, status, error, content, reasoning, toolCalls, usage, finishReason }。
 */
export async function chatWithTraeAccount({ credential, model, payload, deviceId, machineId, timeoutMs = 180000 }) {
  const uid = String(credential.userId || '');
  const devId = deviceId || hexOf('trae-device:' + uid, 32);
  const machId = machineId || hexOf(uid, 64);
  let bodyObj;
  try { bodyObj = buildTraeAgentV3Body({ payload, model, credential, deviceId: devId }); }
  catch (e) { return { ok: false, status: 400, error: String(e?.message || e) }; }
  const encrypted = encryptAgentV3Body(JSON.stringify(bodyObj));
  const headers = buildTraeAgentV3Headers({ credential, deviceId: devId, machineId: machId, encrypted });
  // 与官方 Trae 插件一致的 300s 空闲超时：只有整条流连续 300s 无数据才中止
  const idleMs = Math.max(1000, Number(timeoutMs) || 300000);
  const controller = new AbortController();
  let idleTimer = null;
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { try { controller.abort(new Error('idle timeout')); } catch {} }, idleMs);
    if (idleTimer?.unref) idleTimer.unref();
  };
  resetIdle();
  let res;
  let text = '';
  try {
    res = await fetch(ORIGIN + CREATE_PATH, { method: 'POST', headers, body: encrypted.body, signal: controller.signal });
    const reader = res.body?.getReader?.();
    if (reader) {
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetIdle();
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } else {
      text = await res.text().catch(() => '');
    }
  } catch (e) {
    if (idleTimer) clearTimeout(idleTimer);
    return { ok: false, status: 0, error: `Trae 直连请求失败：${String(e?.message || e).slice(0, 160)}` };
  }
  if (idleTimer) clearTimeout(idleTimer);
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try { const j = JSON.parse(text); if (j?.message || j?.error) msg = `code=${j.code ?? ''} ${j.message || JSON.stringify(j.error)}`; } catch { /* 原文 */ }
    return { ok: false, status: res.status, error: msg };
  }
  const events = parseSseEvents(text);
  let content = '', reasoning = '';
  const toolCalls = [];
  const allowedNames = new Set((Array.isArray(payload?.tools) ? payload.tools : [])
    .map(t => String(t?.function?.name || t?.name || '').trim()).filter(Boolean));
  const unwrapToolCall = (name, argsStr) => {
    let parsed = {};
    try { parsed = JSON.parse(argsStr || '{}'); } catch { return { name, args: argsStr || '{}' }; }
    if (name === 'run_mcp' || name === '' || /^mcp/i.test(name)) {
      const real = String(parsed.tool_name || parsed.name || '');
      if (real && (allowedNames.size === 0 || allowedNames.has(real))) {
        const inner = parsed.args ?? parsed.arguments ?? {};
        return { name: real, args: typeof inner === 'string' ? inner : JSON.stringify(inner) };
      }
    }
    return { name, args: argsStr || '{}' };
  };
  let usage = { input: 0, output: 0 };
  let finishReason = 'stop';
  for (const ev of events) {
    const d = ev.data && typeof ev.data === 'object' ? ev.data : {};
    if (ev.name === 'thought' || ev.name === 'output' || ev.name === 'message') {
      const t = String(d.thought ?? d.response ?? d.content ?? d.message ?? '');
      const r = String(d.reasoning_content ?? d.reasoning ?? '');
      if (t) content += t;
      if (r) reasoning += r;
    } else if (ev.name === 'tool_call') {
      const id = String(d.toolcall_id ?? d.tool_call_id ?? d.call_id ?? '');
      const name = String(d.tool_name ?? d.name ?? '');
      let args = d.arguments ?? d.args ?? d.parameters ?? '';
      if (typeof args !== 'string') args = JSON.stringify(args);
      if (name || id) {
        const u = unwrapToolCall(name, typeof args === 'string' ? args : JSON.stringify(args));
        toolCalls.push({ id: id || `call_${crypto.randomBytes(9).toString('hex')}`, type: 'function', function: { name: u.name, arguments: u.args } });
      }
    } else if (ev.name === 'token_usage') {
      // Trae 原生字段：cache_read_input_tokens / cache_creation_input_tokens；
      // prompt_tokens 为 OpenAI 口径（含缓存读取量），按 prompt_tokens_details.cached_tokens 映射给下游。
      const promptTokens = Number(d.prompt_tokens ?? d.input_tokens ?? 0) || 0;
      const cacheRead = Number(d.cache_read_input_tokens ?? d.prompt_cache_hit_tokens ?? d.cached_tokens ?? d.prompt_tokens_details?.cached_tokens ?? 0) || 0;
      const cacheWrite = Number(d.cache_creation_input_tokens ?? d.prompt_tokens_details?.cache_write_tokens ?? 0) || 0;
      const credit = Number(d.credits ?? d.credit ?? d.original_credits ?? 0) || 0;
      usage = {
        input: promptTokens,
        output: Number(d.completion_tokens ?? d.output_tokens ?? 0) || 0,
        cacheRead,
        cacheWrite,
        credit,
        prompt_tokens_details: { cached_tokens: cacheRead, cache_write_tokens: cacheWrite },
      };
    } else if (ev.name === 'history') {
      // history 里的 raw_messages 含最终 assistant 文本；仅当 thought 没有任何内容时兜底
      try {
        const raw = JSON.parse(String(d?.history_data?.messages || '{}'));
        const msgs = Array.isArray(raw.raw_messages) ? raw.raw_messages : [];
        if (!content && msgs.length) {
          for (const m of msgs) {
            if (m?.role !== 'assistant') continue;
            if (Array.isArray(m.content)) for (const p of m.content) if (p?.type === 'text' && p.text) content += String(p.text);
            else if (typeof m.content === 'string') content += m.content;
          }
        }
      } catch { /* 忽略 */ }
    } else if (ev.name === 'turn_completion') {
      const fr = d.finish_reason || d.finishReason;
      if (fr) finishReason = String(fr);
    } else if (ev.name === 'error') {
      return { ok: false, status: 502, error: `Trae agent-v3 流内错误：${JSON.stringify(d).slice(0, 200)}` };
    }
  }
  if (!content && !toolCalls.length) return { ok: false, status: 502, error: 'Trae agent-v3 未返回内容' };
  return { ok: true, status: 200, content, reasoning, toolCalls, usage, finishReason: toolCalls.length ? 'tool_calls' : finishReason };
}
