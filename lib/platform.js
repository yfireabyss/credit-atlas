// 平台账号、上游、虚拟密钥与 OpenAI 兼容网关。
// 明文上游密钥只存在于内存和加密字段中，JSON、日志及公开返回值均不保存明文。
import fs from 'node:fs';
import { createRequire as _createRequire } from 'node:module';
const _require = _createRequire(import.meta.url);
import { startWorkBuddyLogin, startTraeLogin } from './account-login.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { seedModelCatalog } from './model-catalog.js';
import { readWorkBuddySalt, readWorkBuddyVaultDocument, chatWithWorkBuddyAccount, searchWithWorkBuddyAccount } from './workbuddy-direct.js';
import { fetchPlatformRates } from './rate-refresh.js';
import { activePromoBadges, selectPromoBadge, selectPromoMultiplier, promoLabelSuffix, effortLabel, normalizePromoFeed, stripInternalNotices, stripInternalNoticesLoose } from './promos.js';
import { anthropicToOpenAiRequest, openAiToAnthropicMessage, openAiToAnthropicMessageFromSse, createAnthropicStreamWriter } from './anthropic.js';
import { synthesizeSpeech, transcribeAudio, parseMultipart } from './audio.js';
import { chatWithTraeAccount, readTraeDirectCredentials } from './trae-direct.js';
import { responsesRequestToChat, chatCompletionToResponses, responsesSseEvents } from './responses-api.js';
import { listProviderPlugins, canonicalPlatform as pluginCanonicalPlatform, registeredPlatformNames, getProvider } from './providers/registry.js';
import { runWebChat, DEFAULT_WEB_TIMEOUT_MS } from './web-upstream.js';

// 对外固定供应商名称：模型列表 owned_by、网关 brand、帮助手册与适配器统一使用这一常量。
export const PROVIDER_NAME = 'Credit Atlas';

const CHECKIN_PLATFORMS = registeredPlatformNames();
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_TOKENS_LIMIT = 2000000;  // 计费乘子上界，防止越界值导致无限扣减
const DEFAULT_SETTINGS = Object.freeze({
  // 默认由本服务自动管理号池：自动签到 + 自动续期（每日/临近过期才真正发请求）
  checkinEnabled: true,
  // 自动签到：每轮按该间隔逐一错峰执行一个待签账号（不是整池同时签到）
  checkinIntervalMs: 5 * 60000,
  refreshEnabled: true,
  // 自动续期：到期前该提前量内才刷新（每个账号按自身 expiresAt 判断）
  refreshAheadMs: 7 * 86400000,
  refreshIntervalMs: 60000,
  gatewayEnabled: true,
  defaultStrategy: 'priority',
  accountRotationEnabled: true,
  accountRotationStrategy: 'priority',
  // priority 策略下的多级排序条件（数组按顺序逐级比较；默认与旧行为一致：先按 priority，再按最久未用、加入时间）
  accountRotationPriorityLevels: [{ field: 'priority', direction: 'asc' }, { field: 'lastUsedAt', direction: 'asc' }, { field: 'createdAt', direction: 'asc' }],
  accountRotationCooldownMs: 1800000,
  accountRotationFailureThreshold: 3,
  workbuddyDirectEnabled: false,
  traeDirectEnabled: false,
  workbuddyDirectScope: 'free',
  webUpstreamTimeoutMs: 45000,
  deepseekWebDirectEnabled: false,
  deepseekWebDirectScope: 'free',
  autoModesEnabled: true,
  autoModeFreeEnabled: true,
  autoModeSpeedEnabled: true,
  autoModePerformanceEnabled: true,
  autoModeMaxAttempts: 8,
  webSearchEnabled: true,
  webSearchDefaultLimit: 10,
  webSearchDefaultAgentic: false,
  rateRefreshEnabled: true,
  rateRefreshIntervalMs: 6 * 3600000,
  // 账号-模型状态自动检测（无 token 消耗：只读目录/配额接口）与冻结
  modelProbeEnabled: true,
  modelProbeIntervalMs: 10 * 60 * 1000,
  accountModelFreezeEnabled: true,
  accountModelCooldownMs: 30 * 60 * 1000,
  accountModelMaxCooldownMs: 24 * 3600 * 1000,
  publicBaseUrl: '',
  allowedOrigins: [],
  // 唯一写入者确认：平台默认接管签到/续期，历史数据未显式关闭确认时视为已确认
  checkinOwnerAcknowledged: true,
  refreshOwnerAcknowledged: true,
});
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length',
]);
const STRATEGIES = new Set(['priority', 'weighted', 'round-robin']);
const ACCOUNT_ROTATION_STRATEGIES = new Set(['priority', 'weighted', 'round-robin', 'least-recently-used']);
// 账号-模型级冻结：只冻结「该账号的该模型」，绝不因一个模型不可用冻结整个账号（同账号其它模型仍可用）
const ACCOUNT_MODEL_FREEZE_DEFAULTS = Object.freeze({ cooldownMs: 30 * 60 * 1000, maxCooldownMs: 24 * 3600 * 1000, enabled: true, intervalMs: 10 * 60 * 1000 });
// 多级优先级可用字段（按顺序逐级比较，前一级相同才看下一级）
const ROTATION_PRIORITY_FIELDS = Object.freeze({
  packageExpiry: { label: '积分包最近到期时间', hint: '剩余积分包中最早到期的先用（升序=越早到期越优先）' },
  balance: { label: '剩余积分余额', hint: '账号剩余积分（升序=少优先，降序=多优先）' },
  priority: { label: '账号优先级数值', hint: '账号编辑里的优先级，数值越小越优先' },
  weight: { label: '账号权重', hint: '账号编辑里的权重' },
  lastUsedAt: { label: '最近使用时间', hint: '最久未用的先上（同层内轮转）' },
  tokenExpiry: { label: '凭据到期时间', hint: '凭据到期早的先用，避免被迫续期' },
  consecutiveFailures: { label: '连续失败次数', hint: '连续失败少的优先' },
  failureCount: { label: '累计失败次数', hint: '累计失败少的优先' },
  successCount: { label: '成功次数', hint: '成功多的优先' },
  createdAt: { label: '加入账号池时间', hint: '先加入的优先' },
});
const DEFAULT_PRIORITY_LEVELS = Object.freeze([
  { field: 'priority', direction: 'asc' },
  { field: 'lastUsedAt', direction: 'asc' },
  { field: 'createdAt', direction: 'asc' },
]);
function sanitizePriorityLevels(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const field = String(item.field || '');
    if (!ROTATION_PRIORITY_FIELDS[field]) continue;
    const direction = item.direction === 'desc' ? 'desc' : 'asc';
    out.push({ field, direction });
    if (out.length >= 8) break;
  }
  return out;
}
// 三档自动模式（参考 WorkBuddy 的 快速 / 均衡 / 极致，但按本平台的费率与能力口径定义）：
//   auto-free        免费优先：0 倍率免费模型按系列只取最新版，再按费率从低到高
//   auto-speed       速度优先：DeepSeek-V4.1-Flash 优先，再按费用从低到高选其它 Flash 模型
//   auto-performance 性能优先：按倍率从高到低
// WorkBuddy 平台内置的三档「模式」模型（快速/均衡/极致）仅平台自用，不对外暴露：
// 即便历史数据或管理员误操作把它们标成 exposed，对外列表与转发入口也会强制隐藏。
const INTERNAL_ONLY_MODELS = Object.freeze(['fast-model', 'balanced-model', 'deep-model']);
const INTERNAL_ONLY_REASON = 'WorkBuddy 平台内置三档模式（快速/均衡/极致），仅平台自用、不对外暴露';

const AUTO_MODES = Object.freeze({
  'auto-free': { mode: 'free', name: '免费优先', description: '优先 0 倍率免费模型（同系列只保留版本最新的，如 hy4.1 取代 4.0），然后按费率从低到高选择。', settingKey: 'autoModeFreeEnabled' },
  'auto-speed': { mode: 'speed', name: '速度优先', description: '优先 DeepSeek-V4.1-Flash，然后选择其他 Flash 模型（费用低的 Flash 优先）。', settingKey: 'autoModeSpeedEnabled' },
  'auto-performance': { mode: 'performance', name: '性能优先', description: '按费率倍率从高到低选择性能最强的模型。', settingKey: 'autoModePerformanceEnabled' },
});


/** 解析模型 id 的「系列 / 版本 / 档位」，例如 hy4.1-flash → {family:'hy', version:[4,1], tier:'flash'}。 */
export function parseModelVersion(id) {
  const s = String(id || '').toLowerCase();
  const m = /^([a-z]+(?:[-_][a-z]+)*?)[-_]?v?(\d+(?:\.\d+)*)(?:[-_.]?([a-z][a-z0-9]*))?/.exec(s);
  if (!m) return null;
  return { family: m[1], version: m[2].split('.').map(Number), tier: m[3] || '' };
}
function compareModelVersions(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d;
  }
  return 0;
}
/** 同一系列同档位只保留版本最新的条目（如 hy4.1-flash 4.1 胜出，hy4flash-free 4.0 移出调用池）。 */
export function keepLatestModelVersions(entries) {
  const best = new Map();
  for (const e of entries) {
    const p = parseModelVersion(e.id);
    if (!p) continue;
    const key = `${p.family}|${p.tier}`;
    const cur = best.get(key);
    if (!cur) { best.set(key, { id: e.id, version: p.version }); continue; }
    const cmp = compareModelVersions(p.version, cur.version);
    if (cmp > 0 || (cmp === 0 && String(e.id).localeCompare(cur.id) < 0)) best.set(key, { id: e.id, version: p.version });
  }
  return entries.filter(e => {
    const p = parseModelVersion(e.id);
    if (!p) return true;
    const b = best.get(`${p.family}|${p.tier}`);
    return b && b.id === e.id;
  });
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function nowIso() {
  return new Date().toISOString();
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function canonicalPlatform(value) {
  return pluginCanonicalPlatform(value);
}

function safeError(error) {
  return String(error?.message || error || '未知错误').slice(0, 300);
}

function finiteNumber(value, fallback, { min = -Infinity, max = Infinity } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new TypeError(`数值必须位于 ${min} 到 ${max} 之间`);
  }
  return number;
}

function normalizeHex(value, name) {
  const text = String(value || '').toLowerCase();
  if (!/^[0-9a-f]{1,128}$/.test(text)) throw new TypeError(`${name} 必须是 1 到 128 位十六进制`);
  return text;
}

function numericDeviceId(seed) {
  const hash = crypto.createHash('sha256').update(seed).digest();
  const value = BigInt(`0x${hash.subarray(0, 8).toString('hex')}`);
  return String(10n ** 15n + value % (9n * 10n ** 15n));
}

function expandHmac(salt, identity, kind, length, seed = '') {
  let output = '';
  for (let counter = 0; output.length < length; counter += 1) {
    output += crypto.createHmac('sha256', String(salt))
      .update(`${identity}\0${kind}\0${seed}\0${counter}`)
      .digest('hex');
  }
  return output.slice(0, length);
}

/**
 * 从设备盐派生稳定身份。Trae 默认 64 位，其余平台默认 36 位。
 * overrides 支持 machineId、sessionId、machineLength、sessionLength、sessionMode、sessionSeed。
 * rotate 模式仍保持纯函数：调用方传入不同的 sessionSeed 才会得到不同会话。
 */
export function deriveDeviceIdentity(platform, accountId, salt, overrides = {}) {
  const normalizedPlatform = canonicalPlatform(platform) || String(platform || 'Unknown');
  if (!accountId) throw new TypeError('accountId 不能为空');
  if (salt === undefined || salt === null || String(salt).length === 0) {
    throw new TypeError('salt 不能为空');
  }
  const longIdentity = normalizedPlatform === 'Trae';
  const machineLength = finiteNumber(overrides.machineLength, longIdentity ? 64 : 36, { min: 2, max: 128 });
  const sessionLength = finiteNumber(overrides.sessionLength, longIdentity ? 64 : 36, { min: 2, max: 128 });
  if (!Number.isInteger(machineLength) || !Number.isInteger(sessionLength)) {
    throw new TypeError('设备标识长度必须是整数');
  }
  const identity = `${normalizedPlatform}:${String(accountId)}`;
  const sessionSeed = overrides.sessionSeed ?? overrides.rotateSeed ?? '';
  return {
    machineId: overrides.machineId
      ? normalizeHex(overrides.machineId, 'machineId')
      : expandHmac(salt, identity, 'machine', machineLength),
    sessionId: overrides.sessionId
      ? normalizeHex(overrides.sessionId, 'sessionId')
      : expandHmac(salt, identity,
        overrides.sessionMode === 'rotate' ? 'rotating-session' : 'session',
        sessionLength, sessionSeed),
  };
}

class RelayError extends Error {
  constructor(status, message, code = 'relay_error', details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function defaultState() {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    upstreams: [],
    models: null,
    accounts: [],
    checkins: [],
    virtualKeys: [],
    accountRotation: {},
    accountModelFreeze: {},
    rotationProfiles: [],
    activeRotationProfileId: '',
    customStrategies: [],
    rateRefresh: null,
    deviceSalt: crypto.randomBytes(32).toString('hex'),
    syncErrors: [],
  };
}

function publicKey(key) {
  if (!key) return null;
  return {
    id: key.id,
    name: key.name,
    prefix: key.prefix,
    scopes: [...key.scopes],
    enabled: key.enabled !== false,
    revokedAt: key.revokedAt || null,
    frozen: !!key.revokedAt,
    rateLimit: key.rateLimit,
    budgetTokens: key.budgetTokens,
    usedTokens: key.usedTokens || 0,
    remainingBudget: key.budgetTokens > 0
      ? Math.max(0, key.budgetTokens - (key.usedTokens || 0))
      : null,
    owner: key.owner || null,
    createdAt: key.createdAt,
    lastUsedAt: key.lastUsedAt || null,
  };
}

function normalizeModels(models) {
  if (models === undefined || models === null) return [];
  if (!Array.isArray(models)) throw new TypeError('models 必须是字符串数组');
  return [...new Set(models.map(item => String(item).trim()).filter(Boolean))].slice(0, 500);
}

function validateBaseUrl(value) {
  let url;
  try { url = new URL(String(value)); } catch { throw new TypeError('baseUrl 必须是有效 URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('baseUrl 仅支持 http/https');
  if (url.username || url.password) throw new TypeError('baseUrl 不得包含用户名或密码');
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

function upstreamEndpoint(baseUrl, endpoint) {
  const base = new URL(baseUrl);
  const target = new URL(endpoint, 'http://relay.local');
  let basePath = base.pathname.replace(/\/$/, '');
  let targetPath = target.pathname;
  if (basePath.endsWith('/v1') && targetPath.startsWith('/v1/')) {
    targetPath = targetPath.slice(3);
  }
  base.pathname = `${basePath}${targetPath}`.replace(/\/{2,}/g, '/');
  base.search = target.search;
  base.hash = '';
  return base;
}

function forwardedHeaders(source, authorization) {
  const headers = {};
  const connection = String(source?.connection || '').toLowerCase();
  const dynamicHops = connection.split(',').map(value => value.trim()).filter(Boolean);
  for (const [rawName, rawValue] of Object.entries(source || {})) {
    const name = rawName.toLowerCase();
    if (HOP_BY_HOP.has(name) || dynamicHops.includes(name) || name === 'authorization') continue;
    if (rawValue !== undefined) headers[name] = Array.isArray(rawValue) ? rawValue.join(', ') : String(rawValue);
  }
  headers.authorization = `Bearer ${authorization}`;
  return headers;
}

function responseHeaders(source, streaming) {
  const headers = {};
  for (const [rawName, value] of source.entries()) {
    const name = rawName.toLowerCase();
    if (HOP_BY_HOP.has(name) || name === 'connection') continue;
    if (streaming && (name === 'content-length' || name === 'content-encoding')) continue;
    headers[name] = value;
  }
  return headers;
}

/** 清洗非流式聊天补全 JSON 中的内部轮换/上游异常提示（原地修改并返回是否改动）。 */
function sanitizeChatCompletionJson(json) {
  if (!json || typeof json !== 'object') return false;
  let changed = false;
  for (const choice of Array.isArray(json.choices) ? json.choices : []) {
    const message = choice && choice.message;
    if (!message || typeof message !== 'object') continue;
    if (typeof message.content === 'string') {
      const cleaned = stripInternalNotices(message.content);
      if (cleaned !== message.content) { message.content = cleaned; changed = true; }
    }
    if (typeof message.reasoning_content === 'string') {
      const cleaned = stripInternalNotices(message.reasoning_content);
      if (cleaned !== message.reasoning_content) { message.reasoning_content = cleaned; changed = true; }
    }
  }
  return changed;
}

/** 清洗流式 chunk（choices[].delta.content / reasoning_content）中的内部提示；返回是否改动。 */
function sanitizeChatChunk(chunk) {
  if (!chunk || typeof chunk !== 'object') return false;
  let changed = false;
  for (const choice of Array.isArray(chunk.choices) ? chunk.choices : []) {
    const delta = choice && choice.delta;
    if (!delta || typeof delta !== 'object') continue;
    if (typeof delta.content === 'string' && delta.content) {
      const cleaned = stripInternalNoticesLoose(delta.content);
      if (cleaned !== delta.content) { delta.content = cleaned; changed = true; }
    }
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      const cleaned = stripInternalNoticesLoose(delta.reasoning_content);
      if (cleaned !== delta.reasoning_content) { delta.reasoning_content = cleaned; changed = true; }
    }
  }
  return changed;
}

function extractUsage(json) {
  if (!json || typeof json !== 'object') return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  // OpenAI Chat Completions / Anthropic / Responses API（response.completed 事件里 usage 在 response.usage）都兼容
  const usage = json.usage || json.response?.usage || json.message?.usage || {};
  const input = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const output = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  const cacheRead = Number(usage.cache_read_input_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0) || 0;
  const cacheWrite = Number(usage.cache_creation_input_tokens ?? usage.prompt_tokens_details?.cache_write_tokens ?? usage.cache_creation_tokens ?? 0) || 0;
  const credit = Number(usage.credit ?? usage.credits ?? usage.original_credits ?? usage.total_credits ?? 0) || 0;
  return { input, output, cacheRead, cacheWrite, credit };
}
/** 估算文本 token 数（上游未回传 usage 时的兜底，约 1 token ≈ 3 字符）。 */
function usageRecordFields(usage, binding, extra = {}) {
  return {
    inputTokens: Number(usage?.input) || 0,
    outputTokens: Number(usage?.output) || 0,
    cacheRead: Number(usage?.cacheRead) || 0,
    cacheWrite: Number(usage?.cacheWrite) || 0,
    credit: Number(usage?.credit) || 0,
    upstreamModel: binding?.modelId || null,
    ...extra,
  };
}
function estimateTokensFromLength(length) {
  const n = Math.max(0, Number(length) || 0);
  if (!n) return 0;
  return Math.max(1, Math.ceil(n / 3));
}
/** 粗略估算请求体 token 数（用于兜底统计）。 */
function estimateInputTokens(rawBody) {
  try {
    const len = Buffer.isBuffer(rawBody) ? rawBody.length : Buffer.byteLength(String(rawBody || ''), 'utf8');
    return estimateTokensFromLength(len);
  } catch { return 0; }
}

function sendJson(res, status, payload) {
  if (res.headersSent || res.destroyed || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
  });
  res.end(body);
}

/** 计费乘子边界校验（new-api billing.md）：拒绝 NaN/Infinity/负数/越界的 max_tokens/n 等 */
function assertBoundedUsageParams(obj) {
  if (!obj || typeof obj !== 'object') return;
  for (const f of ['max_tokens', 'max_completion_tokens', 'max_output_tokens', 'n']) {
    const v = obj[f];
    if (v === undefined || v === null) continue;
    const nv = Number(v);
    if (!Number.isFinite(nv) || nv < 0 || nv > MAX_TOKENS_LIMIT) {
      throw new RelayError(400, `参数 ${f} 超出允许范围`, 'invalid_request');
    }
  }
}

async function readRequestBody(req, limit = MAX_BODY_BYTES) {
  const declared = Number(req.headers?.['content-length'] || 0);
  if (declared > limit) {
    req.resume?.();
    throw new RelayError(413, '请求体超过 10MB 限制', 'body_too_large');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > limit) throw new RelayError(413, '请求体超过 10MB 限制', 'body_too_large');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size);
}

export class PlatformService {
  constructor({
    dataDir,
    credDir,
    credentials,
    refreshAllCredentials,
    audit,
    checkinHandler,
    refreshHandler,
    balanceLookup = null,
    userHooks = null,
    accountUsageImporter = null,
    requestTimeoutMs = Number(process.env.REQUEST_TIMEOUT_MS || 300000),
    modelsTimeoutMs = 10000,
    fetchImpl = fetch,
  } = {}) {
    if (!dataDir) throw new TypeError('dataDir 必填');
    if (!credentials || typeof credentials.listCredentials !== 'function') {
      throw new TypeError('credentials.listCredentials() 必填');
    }
    this.dataDir = path.resolve(dataDir);
    this.credDir = credDir ? path.resolve(credDir) : null;
    this.credentials = credentials;
    this.refreshAllCredentials = refreshAllCredentials || null;
    this.checkinHandler = checkinHandler || null;
    this.refreshHandler = refreshHandler || null;
    this.balanceLookup = typeof balanceLookup === 'function' ? balanceLookup : null;
    // 多用户积分钩子：{ check(owner) => {ok,error}, charge(owner, cost, info) => {ok,credits} }
    this.userHooks = userHooks && typeof userHooks === 'object' ? userHooks : null;
    this.accountUsageImporter = typeof accountUsageImporter === 'function' ? accountUsageImporter : null;
    this.auditSink = audit || null;
    this.phoneMap = this.#loadPhoneMap();
    this.requestTimeoutMs = requestTimeoutMs;
    this.modelsTimeoutMs = modelsTimeoutMs;
    this.fetch = fetchImpl === fetch ? (...args) => globalThis.fetch(...args) : fetchImpl;
    this.file = path.join(this.dataDir, 'platform.json');
    this.secretFile = path.join(this.dataDir, 'secret.key');
    this.dbFile = path.join(this.dataDir, 'platform.sqlite');
    this.timers = new Set();
    this.started = false;
    this.automaticRunning = false;
    this.rrCursor = 0;
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    this.state = this.#loadState();
    this.secretKey = this.#loadSecretKey();
    this.ready = this.initDatabase();
    this.#save();
    // 构造时从凭据文件构建账号视图（仅读取本服务自己的凭据目录，不做任何外部同步）。
    this.reloadAccounts();
    this.#restoreRotationState();
  }

  /** 读取账号→手机号映射：环境变量 PHONE_MAP_FILE 或 dataDir/phone-map.json（平台 key 小写，账号 ID → 手机号）。 */
  #loadPhoneMap() {
    try {
      const file = process.env.PHONE_MAP_FILE || path.join(this.dataDir, 'phone-map.json');
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      return doc && typeof doc === 'object' ? doc : {};
    } catch { return {}; }
  }

  /** 账号的展示名：Trae 用手机号（有映射时），其它平台用原账号名。 */
  #displayAccountName(account) {
    if (!account) return '';
    const phone = this.#phoneOf(account);
    // 所有账号一律以手机号作为显示名；拿不到手机号时回退原账号名
    return phone || account.account || account.accountId || account.id || '';
  }

  #phoneOf(account) {
    const map = this.phoneMap?.[String(account?.platform || '').toLowerCase()] || null;
    if (map) {
      if (account.accountId && map[account.accountId]) return String(map[account.accountId]);
      if (account.account && map[account.account]) return String(map[account.account]);
    }
    // 映射表没有时，用凭据自带的手机号（WorkBuddy accessToken JWT 的 preferred_username）兜底
    if (account.credentialPhone) return String(account.credentialPhone);
    // 账号名本身就是 11 位手机号时直接作为手机号（如 MiniMax 标签）
    if (/^\d{11}$/.test(String(account.account || ''))) return String(account.account);
    return '';
  }

  #loadState() {
    if (!fs.existsSync(this.file)) return defaultState();
    const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    const state = defaultState();
    const merged = {
      ...state,
      ...saved,
      settings: { ...DEFAULT_SETTINGS, ...(saved.settings || {}) },
      upstreams: Array.isArray(saved.upstreams) ? saved.upstreams : [],
      models: saved.models && typeof saved.models === 'object' ? saved.models : null,
      accounts: Array.isArray(saved.accounts) ? saved.accounts : [],
      checkins: Array.isArray(saved.checkins) ? saved.checkins : [],
      virtualKeys: Array.isArray(saved.virtualKeys) ? saved.virtualKeys : [],
      syncErrors: Array.isArray(saved.syncErrors) ? saved.syncErrors : [],
      accountModelFreeze: saved.accountModelFreeze && typeof saved.accountModelFreeze === 'object' ? saved.accountModelFreeze : {},
      rotationProfiles: Array.isArray(saved.rotationProfiles) ? saved.rotationProfiles : [],
      activeRotationProfileId: typeof saved.activeRotationProfileId === 'string' ? saved.activeRotationProfileId : '',
      customStrategies: Array.isArray(saved.customStrategies) ? saved.customStrategies : [],
    };
    if (!/^[0-9a-f]{64}$/.test(merged.deviceSalt || '')) {
      merged.deviceSalt = crypto.randomBytes(32).toString('hex');
    }
    // 迁移：旧版本默认关闭自动签到/自动续期（ack=false）。号池默认由本服务自动管理：
    // 对从未启用过（checkinOwnerAcknowledged 为 false 且开关为 false）的旧状态，一次性升级为默认开启。
    if (!merged.settings.checkinOwnerAcknowledged && merged.settings.checkinEnabled === false) {
      merged.settings.checkinEnabled = true;
      merged.settings.checkinOwnerAcknowledged = true;
    }
    if (!merged.settings.refreshOwnerAcknowledged && merged.settings.refreshEnabled === false) {
      merged.settings.refreshEnabled = true;
      merged.settings.refreshOwnerAcknowledged = true;
    }
    // 迁移：历史版本把 DSH 聚合网关叫「本机 DSH 模型网关」；它是外部可选的普通上游，改名去掉“本机”误导。
    for (const upstream of merged.upstreams) {
      if (upstream && upstream.type === 'local-dsh' && String(upstream.name || '').includes('本机')) {
        upstream.name = 'DSH 模型聚合网关';
      }
    }
    return merged;
  }

  #loadSecretKey() {
    if (fs.existsSync(this.secretFile)) {
      const key = fs.readFileSync(this.secretFile);
      if (key.length !== 32) throw new Error('data/secret.key 必须是 32 字节');
      try { fs.chmodSync(this.secretFile, 0o600); } catch { /* 某些文件系统不支持 chmod */ }
      return key;
    }
    const key = crypto.randomBytes(32);
    const temporary = `${this.secretFile}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(temporary, key, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, this.secretFile);
    return key;
  }

  #save() {
    const temporary = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } catch (error) {
      try { fs.rmSync(temporary, { force: true }); } catch { /* 保留原始异常 */ }
      throw error;
    }
  }

  async initDatabase() {
    if (process.env.STORE_TEST_SQLITE === '1') {
      this.#prepareDatabase();
      return;
    }
    const { MysqlSyncDb } = await import('./mysql-db.js');
    this.db = await MysqlSyncDb.connect({
      host: process.env.MYSQL_HOST || 'mysql',
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD || process.env.MYSQL_ROOT_PASSWORD || '',
      database: process.env.MYSQL_DATABASE || 'credit_mcp',
    });
    this.#prepareDatabase();
    return;
  }

  #prepareDatabase() {
    if (process.env.STORE_TEST_SQLITE === '1') {
      if (!this._testDbModule) this._testDbModule = _require('node:sqlite');
      this.db = new this._testDbModule.DatabaseSync(this.dbFile);
      this.db.exec('PRAGMA journal_mode=WAL');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS requests (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        key_id TEXT,
        provider TEXT,
        model TEXT,
        status INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        upstream_id TEXT,
        account_id TEXT,
        account_name TEXT,
        owner TEXT,
        path TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        upstream_model TEXT,
        cache_read INTEGER NOT NULL DEFAULT 0,
        cache_write INTEGER NOT NULL DEFAULT 0,
        credit REAL NOT NULL DEFAULT 0,
        charged INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_platform_requests_created ON requests(created_at);
      CREATE INDEX IF NOT EXISTS idx_platform_requests_key ON requests(key_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_platform_requests_provider ON requests(provider, created_at);
      CREATE TABLE IF NOT EXISTS billing_reservations (
        id TEXT PRIMARY KEY, key_id TEXT, owner TEXT, model TEXT, provider TEXT,
        reserved REAL NOT NULL DEFAULT 0, settled REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'reserved', created_at INTEGER, settled_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS auth_sessions (
        sid TEXT PRIMARY KEY, username TEXT NOT NULL, ip TEXT, user_agent TEXT,
        login_method TEXT, created_at INTEGER, last_active_at INTEGER, expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS auth_mfa (
        username TEXT PRIMARY KEY, totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0,
        passkeys TEXT, oauth_subject TEXT, oauth_provider TEXT
      );
    `);
    // 迁移：老库的 requests 表可能没有账号列，补上（失败则忽略，说明已存在）
    if (process.env.DB_DRIVER === 'mysql') return;
    try {
      const cols = this.db.prepare("PRAGMA table_info(requests)").all().map(c => c.name);
      if (!cols.includes('account_id')) this.db.exec('ALTER TABLE requests ADD COLUMN account_id TEXT');
      if (!cols.includes('account_name')) this.db.exec('ALTER TABLE requests ADD COLUMN account_name TEXT');
      if (!cols.includes('owner')) this.db.exec('ALTER TABLE requests ADD COLUMN owner TEXT');
      if (!cols.includes('upstream_model')) this.db.exec('ALTER TABLE requests ADD COLUMN upstream_model TEXT');
      if (!cols.includes('cache_read')) this.db.exec('ALTER TABLE requests ADD COLUMN cache_read INTEGER NOT NULL DEFAULT 0');
      if (!cols.includes('cache_write')) this.db.exec('ALTER TABLE requests ADD COLUMN cache_write INTEGER NOT NULL DEFAULT 0');
      if (!cols.includes('credit')) this.db.exec('ALTER TABLE requests ADD COLUMN credit REAL NOT NULL DEFAULT 0');
      if (!cols.includes('charged')) this.db.exec('ALTER TABLE requests ADD COLUMN charged INTEGER NOT NULL DEFAULT 0');
      // 跨库兼容迁移：旧表 user 列是 PostgreSQL 保留字，统一改名为 username
      const sCols = this.db.prepare('PRAGMA table_info(auth_sessions)').all().map(c => c.name);
      if (sCols.includes('user') && !sCols.includes('username')) this.db.exec('ALTER TABLE auth_sessions RENAME COLUMN user TO username');
      const mCols = this.db.prepare('PRAGMA table_info(auth_mfa)').all().map(c => c.name);
      if (mCols.includes('user') && !mCols.includes('username')) this.db.exec('ALTER TABLE auth_mfa RENAME COLUMN user TO username');
    } catch { /* 已存在或并发迁移 */ }
  }

  #audit(action, detail = '', ok = true) {
    if (!this.auditSink) return;
    const event = { action, ok, detail: String(detail).slice(0, 300), at: nowIso() };
    try {
      if (typeof this.auditSink === 'function') this.auditSink(event);
      else if (typeof this.auditSink.audit === 'function') this.auditSink.audit(event);
    } catch { /* 审计故障不破坏主业务 */ }
  }

  #encrypt(secret) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.secretKey, iv);
    const encrypted = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', iv, tag, encrypted].map(part => Buffer.isBuffer(part) ? part.toString('base64') : part).join('.');
  }

  #decrypt(payload) {
    const [version, iv, tag, encrypted] = String(payload || '').split('.');
    if (version !== 'v1' || !iv || !tag || !encrypted) throw new Error('上游密钥密文格式错误');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.secretKey, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(encrypted, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }

  #publicUpstream(upstream) {
    return {
      id: upstream.id,
      name: upstream.name,
      type: upstream.type || 'openai',
      provider: upstream.provider,
      baseUrl: upstream.baseUrl,
      enabled: upstream.enabled !== false,
      priority: upstream.priority,
      weight: upstream.weight,
      models: [...(upstream.models || [])],
      status: upstream.status || 'unknown',
      healthy: upstream.status === 'healthy',
      hasApiKey: Boolean(upstream.apiKeyEncrypted),
      lastCheckedAt: upstream.lastCheckedAt || null,
      latencyMs: upstream.latencyMs ?? null,
      lastError: upstream.lastError || '',
      createdAt: upstream.createdAt,
      updatedAt: upstream.updatedAt,
    };
  }

  listUpstreams() {
    return this.state.upstreams.map(item => this.#publicUpstream(item));
  }

  /**
   * 发现已配置的 DSH 聚合网关（可选上游）：地址来自环境变量 DSH_MODEL_GATEWAY_URL，
   * 密钥来自 DSH_MODEL_GATEWAY_KEY（文件或直读值）。网关部署在哪里与本服务无关，
   * 只要地址可达即可。只做只读探测，不保存密钥到日志。
   */
  getLocalGatewayConfig() {
    const url = String(process.env.DSH_MODEL_GATEWAY_URL || '').trim().replace(/\/+$/, '');
    let key = String(process.env.DSH_MODEL_GATEWAY_KEY || '').trim();
    const keyFile = String(process.env.DSH_MODEL_GATEWAY_KEY_FILE || '').trim();
    if (!key && keyFile) { try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch { /* 读不到则视为未配置 */ } }
    return { url, key, configured: Boolean(url && key) };
  }

  async discoverLocalGatewayModels({ timeoutMs = 15000 } = {}) {
    const cfg = this.getLocalGatewayConfig();
    if (!cfg.configured) return { ok: false, error: '未配置 DSH_MODEL_GATEWAY_URL / DSH_MODEL_GATEWAY_KEY', configured: false, models: [] };
    try {
      const response = await this.fetch(`${cfg.url}/v1/models`, {
        headers: { authorization: `Bearer ${cfg.key}`, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) return { ok: false, error: `HTTP ${response.status}`, configured: true, models: [] };
      const items = Array.isArray(json?.data) ? json.data.filter(m => m && typeof m.id === 'string' && m.id) : [];
      const models = items.map(m => m?.id).filter(Boolean);
      return { ok: true, configured: true, models, items, baseUrl: cfg.url };
    } catch (error) {
      return { ok: false, error: safeError(error), configured: true, models: [] };
    }
  }

  /**
   * 把 DSH 聚合网关注册（或更新）为一个普通 OpenAI 兼容上游，并拉取它的模型清单。
   * 幂等：按 baseUrl + type=local-dsh（历史类型名，保留兼容）找已有上游，更新名称/模型/密钥/启用状态。
   * 名称不再使用「本机」：网关是外部依赖，不是本容器的一部分。
   */
  async syncLocalGatewayUpstream({ timeoutMs = 15000 } = {}) {
    const cfg = this.getLocalGatewayConfig();
    if (!cfg.configured) return { ok: false, error: '未配置 DSH_MODEL_GATEWAY_URL / DSH_MODEL_GATEWAY_KEY' };
    const discovered = await this.discoverLocalGatewayModels({ timeoutMs });
    if (!discovered.ok) return { ok: false, error: discovered.error };
    const models = normalizeModels(discovered.models);
    let upstream = this.state.upstreams.find(u => u.type === 'local-dsh' || u.baseUrl === `${cfg.url}/v1`);
    const at = nowIso();
    if (!upstream) {
      upstream = {
        id: `up_${crypto.randomBytes(12).toString('hex')}`,
        name: 'DSH 模型聚合网关',
        type: 'local-dsh',
        provider: 'local-dsh',
        baseUrl: `${cfg.url}/v1`,
        enabled: true,
        priority: 50,
        weight: 1,
        models,
        status: 'healthy',
        lastCheckedAt: at,
        latencyMs: null,
        lastError: '',
        apiKeyEncrypted: this.#encrypt(cfg.key),
        createdAt: at,
        updatedAt: at,
      };
      this.state.upstreams.push(upstream);
    } else {
      upstream.baseUrl = `${cfg.url}/v1`;
      upstream.type = 'local-dsh';
      upstream.name = 'DSH 模型聚合网关';
      upstream.models = models;
      upstream.enabled = true;
      upstream.status = 'healthy';
      upstream.lastCheckedAt = at;
      upstream.lastError = '';
      upstream.updatedAt = at;
      upstream.apiKeyEncrypted = this.#encrypt(cfg.key);
    }
    this.#save();
    this.#audit('platform.upstream.sync_local_gateway', upstream.id);
    return { ok: true, upstream: this.#publicUpstream(upstream), models };
  }

  // ===================== 统一平台模型目录（WorkBuddy / Trae 合并、暴露配置、轮换） =====================
  /** 取当前统一模型目录；首次调用时用种子数据初始化，并把种子中新增条目补进来（保留已配置暴露/轮换）。 */
  ensureModelCatalog() {
    if (!this.state.models || typeof this.state.models !== 'object') {
      this.state.models = { entries: seedModelCatalog(), updatedAt: nowIso() };
      this.#save();
    }
    if (!Array.isArray(this.state.models.entries)) this.state.models.entries = seedModelCatalog();
    const entries = this.state.models.entries;
    const byId = new Map(entries.map(e => [e.id, e]));
    let changed = false;
    const anyExposed = entries.some(e => e.exposed === true);
    for (const seed of seedModelCatalog()) {
      const old = byId.get(seed.id);
      if (!old) {
        // 种子新增条目：沿用当前目录的整体暴露开关（管理员此前已全量暴露时，新模型同步暴露）
        entries.push({ ...seed, exposed: anyExposed });
        byId.set(seed.id, seed);
        changed = true;
      } else {
        // 合并新出现的平台绑定，不覆盖已有的 enabled/priority/weight/priority 等配置
        const sd = seed.bindings || {};
        if (!old.bindings) old.bindings = {};
        for (const [platform, sb] of Object.entries(sd)) {
          if (!old.bindings[platform]) { old.bindings[platform] = { ...sb }; changed = true; }
        }
      }
    }
    // 内置三档模式（fast-model / balanced-model / deep-model）强制不对外暴露。
    for (const entry of entries) {
      if (INTERNAL_ONLY_MODELS.includes(entry.id)) {
        if (entry.exposed !== false) { entry.exposed = false; changed = true; }
        if (entry.hidden !== true) { entry.hidden = true; changed = true; }
        if (!entry.hiddenReason) entry.hiddenReason = INTERNAL_ONLY_REASON;
      }
    }
    // 自愈：历史数据里同一 id 出现多条（如 mimo-v2.6-pro 两个平台各一条）时合并为一条，合并 bindings 并保留已配置。
    const seenIds = new Map();
    const deduped = [];
    for (const entry of entries) {
      const existing = seenIds.get(entry.id);
      if (!existing) { seenIds.set(entry.id, entry); deduped.push(entry); continue; }
      existing.bindings = { ...(existing.bindings || {}), ...(entry.bindings || {}) };
      existing.exposed = existing.exposed === true || entry.exposed === true;
      changed = true;
    }
    if (deduped.length !== entries.length) this.state.models.entries = deduped;
    if (changed) { this.state.models.updatedAt = nowIso(); this.#save(); }
    return this.state.models;
  }

  #modelRuntime = new Map();

  #modelRuntimeOf(modelId) {
    let rt = this.#modelRuntime.get(modelId);
    if (!rt) {
      rt = { lastAttemptAt: 0, lastSuccessAt: 0, lastError: '', consecutiveFailures: 0, cooldownUntil: 0, requestCount: 0, successCount: 0, failureCount: 0 };
      this.#modelRuntime.set(modelId, rt);
    }
    return rt;
  }

  #publicModelEntry(entry) {
    const rt = this.#modelRuntime.get(entry.id) || null;
    return {
      id: entry.id,
      name: entry.name || entry.id,
      customName: entry.customName || '',
      externalId: entry.customName || entry.id,
      group: entry.group || entry.id,
      exposed: entry.exposed === true,
      ...(entry.hidden === true ? { hidden: true, hiddenReason: entry.hiddenReason || INTERNAL_ONLY_REASON } : {}),
      rotation: { ...(entry.rotation || {}) },
      bindings: entry.bindings || {},
      platforms: Object.keys(entry.bindings || {}).filter(k => entry.bindings[k] && entry.bindings[k].enabled !== false),
      promo: this.#entryPromo(entry),
      reasoning: this.#entryReasoning(entry),
      runtime: rt ? clone(rt) : { lastAttemptAt: 0, lastSuccessAt: 0, lastError: '', consecutiveFailures: 0, cooldownUntil: 0, requestCount: 0, successCount: 0, failureCount: 0 },
      updatedAt: entry.updatedAt || null,
    };
  }

  /** 列出统一模型目录（含合并关系、暴露开关、轮换设置与运行态）。 */
  listModelCatalog() {
    const cat = this.ensureModelCatalog();
    return {
      // 与 /v1/models 保持同一口径：按实时信用倍率由低到高（免费 0 在最前），无倍率排最后。
      entries: [...cat.entries]
        .map(e => ({ entry: e, rate: this.#entryRate(e) }))
        .sort((a, b) => (a.rate - b.rate) || String(a.entry.id).localeCompare(String(b.entry.id)))
        .map(x => this.#publicModelEntry(x.entry)),
      updatedAt: cat.updatedAt || null,
      summary: (() => {
        const byPlatform = {};
        for (const p of ['workbuddy', 'trae', 'minimax']) {
          const list = cat.entries.filter(e => e.bindings && e.bindings[p]);
          byPlatform[p] = {
            total: list.length,
            enabled: list.filter(e => e.exposed === true && !INTERNAL_ONLY_MODELS.includes(e.id) && e.bindings[p].enabled !== false).length,
          };
        }
        return {
          total: cat.entries.length,
          exposed: cat.entries.filter(e => e.exposed === true && !INTERNAL_ONLY_MODELS.includes(e.id) && this.#entryHasEnabledBinding(e)).length,
          merged: cat.entries.filter(e => Object.keys(e.bindings || {}).length > 1).length,
          platforms: [...new Set(cat.entries.flatMap(e => Object.keys(e.bindings || {})))],
          byPlatform,
        };
      })(),
      autoModes: this.listAutoModes(),
    };
  }

  /** 平台绑定的原始模型 ID；用于把统一模型名映射到 DSH 网关的 provider/model。 */
  #bindingRef(platform, binding) {
    return `${platform}/${binding.modelId}`;
  }

  /**
   * 归一化请求里的思考等级（推理强度）：
   *  接受 reasoning_effort / reasoning_effort_level / reasoning.effort / thinking_effort；
   *  统一为小写并映射到上游识别的档位词汇（low / medium / high / xhigh / max / off）。
   *  若模型不支持关闭思考（allowOff=false）而调用方要求 off/none，则删掉该字段让模型用默认档，不报错。
   *  若调用方请求的档位不在模型声明的 supportedEfforts 里，返回 400 并列出可用档位。
   */
  #applyReasoningEffort(entry, parsedBody) {
    if (!parsedBody || typeof parsedBody !== 'object') return parsedBody;
    const body = { ...parsedBody };
    let raw = body.reasoning_effort ?? body.reasoning_effort_level ?? body.thinking_effort ?? (body.reasoning && typeof body.reasoning === 'object' ? body.reasoning.effort : undefined);
    if (raw === undefined && body.thinking && typeof body.thinking === 'object' && body.thinking.type === 'enabled') {
      // Anthropic thinking 的 budget_tokens 粗略映射到档位
      const budget = Number(body.thinking.budget_tokens) || 0;
      raw = budget > 0 && budget < 2048 ? 'low' : budget >= 16384 ? 'max' : budget >= 8192 ? 'high' : 'medium';
    } else if (raw === undefined && body.thinking && typeof body.thinking === 'object' && body.thinking.type === 'disabled') {
      raw = 'off';
    }
    if (raw === undefined || raw === null || raw === '') {
      delete body.reasoning_effort; delete body.reasoning_effort_level; delete body.thinking_effort;
      return body;
    }
    let value = String(raw).trim().toLowerCase();
    if (['none', 'disable', 'disabled', 'off', 'false'].includes(value)) value = 'off';
    if (value === 'minimal') value = 'low';
    const reasoning = this.#entryReasoning(entry);
    if (!reasoning || !reasoning.supported) {
      // 模型没有声明思考能力：不猜测，去掉未知字段避免上游 11133 类错误
      delete body.reasoning_effort; delete body.reasoning_effort_level; delete body.thinking_effort; delete body.thinking; delete body.reasoning;
      return body;
    }
    delete body.thinking; delete body.reasoning;
    const supportedIds = reasoning.efforts.map(e => e.id);
    if (value === 'off') {
      delete body.reasoning_effort; delete body.reasoning_effort_level; delete body.thinking_effort; delete body.thinking; delete body.reasoning;
      if (reasoning.allowOff) body.reasoning_effort = 'off';
      return body;
    }
    if (!supportedIds.includes(value)) {
      throw new RelayError(400, `模型「${entry.name || entry.id}」不支持思考等级「${value}」；可选：${supportedIds.join(' / ')}${reasoning.allowOff ? ' / off' : ''}`, 'invalid_reasoning_effort', {
        model: entry.id, requested: value, supported_efforts: supportedIds, default_effort: reasoning.defaultEffort || null, allow_off: reasoning.allowOff === true,
      });
    }
    body.reasoning_effort = value;
    delete body.reasoning_effort_level; delete body.thinking_effort; delete body.thinking; delete body.reasoning;
    return body;
  }

  #orderedBindings(entry, overrideStrategy, overridePlatforms) {
    const rotation = entry.rotation || {};
    const platforms = Array.isArray(overridePlatforms) && overridePlatforms.length ? overridePlatforms : (Array.isArray(rotation.platformOrder) && rotation.platformOrder.length ? rotation.platformOrder : ['workbuddy', 'trae', 'minimax']);
    const enabled = new Set((rotation.enabledPlatforms && rotation.enabledPlatforms.length) ? rotation.enabledPlatforms : ['workbuddy', 'trae', 'minimax']);
    const strategy = overrideStrategy || rotation.strategy || 'inherit';
    let list = [];
    for (const p of platforms) {
      const b = entry.bindings?.[p];
      if (!b || b.enabled === false || !enabled.has(p)) continue;
      list.push({ platform: p, ...b });
    }
    // 其余未列在 platformOrder 的启用平台补在末尾
    for (const [p, b] of Object.entries(entry.bindings || {})) {
      if (!b || b.enabled === false || !enabled.has(p) || platforms.includes(p)) continue;
      list.push({ platform: p, ...b });
    }
    if (strategy === 'priority') {
      list.sort((a, b) => (Number(a.priority ?? 100) - Number(b.priority ?? 100)) || String(a.platform).localeCompare(String(b.platform)));
    } else if (strategy === 'weighted') {
      const total = list.reduce((sum, x) => sum + Math.max(0, Number(x.weight ?? 1)), 0);
      if (total > 0) {
        let cursor = Math.random() * total;
        const pool = [...list];
        list = [];
        while (pool.length) {
          let idx = pool.length - 1;
          for (let i = 0; i < pool.length; i++) {
            cursor -= Math.max(0, Number(pool[i].weight ?? 1));
            if (cursor < 0) { idx = i; break; }
          }
          list.push(pool.splice(idx, 1)[0]);
          if (!pool.length) break;
          const remain = pool.reduce((s, x) => s + Math.max(0, Number(x.weight ?? 1)), 0);
          cursor = Math.random() * Math.max(remain, 1);
        }
      }
    } else if (strategy === 'round-robin' || strategy === 'least-recently-used') {
      list.sort((a, b) => (Number(this.#modelRuntimeOf(entry.id).lastAttemptAt || 0)) - 0);
      const rt = this.#modelRuntimeOf(entry.id);
      const lastPlatform = rt.lastPlatform || '';
      const idx = list.findIndex(x => x.platform === lastPlatform);
      if (idx >= 0) list = [...list.slice(idx + 1), ...list.slice(0, idx + 1)];
    }
    return list;
  }

  /** 配置某个统一模型：暴露开关、平台启停、轮换策略/平台顺序/优先级/权重。 */
  updateModelCatalogEntry(id, patch = {}) {
    const cat = this.ensureModelCatalog();
    const entry = cat.entries.find(e => e.id === id);
    if (!entry) return null;
    if (patch.exposed !== undefined) {
      // 三档内置模式强制不对外暴露：即使收到 exposed=true 也忽略（静默拒绝，不抛出，避免批量操作中断）。
      entry.exposed = INTERNAL_ONLY_MODELS.includes(entry.id) ? false : Boolean(patch.exposed);
    }
    if (patch.name !== undefined) entry.name = String(patch.name).slice(0, 120);
    if (patch.customName !== undefined) {
      const raw = String(patch.customName || '').trim();
      if (!raw) {
        delete entry.customName;
      } else {
        if (INTERNAL_ONLY_MODELS.includes(entry.id)) throw new TypeError('平台内置三档模式不允许设置自定义模型名称');
        if (raw.length > 80) throw new TypeError('自定义模型名称最长 80 个字符');
        if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(raw)) throw new TypeError('自定义模型名称仅支持字母、数字、点、下划线、冒号与连字符，且须以字母或数字开头');
        const lower = raw.toLowerCase();
        if (AUTO_MODES[lower] || lower.startsWith('auto-') || INTERNAL_ONLY_MODELS.includes(lower)) throw new TypeError(`自定义模型名称「${raw}」是保留名称（自动模式或平台内部模式），请换一个`);
        if (lower !== entry.id.toLowerCase()) {
          const conflict = cat.entries.find(e => e.id !== entry.id && ((e.customName && String(e.customName).toLowerCase() === lower) || String(e.id).toLowerCase() === lower));
          if (conflict) throw new TypeError(`自定义模型名称「${raw}」已被模型「${conflict.customName || conflict.id}」占用`);
          entry.customName = raw;
        } else {
          delete entry.customName;
        }
      }
    }
    if (patch.rotation && typeof patch.rotation === 'object') {
      const rot = { ...(entry.rotation || {}) };
      if (patch.rotation.strategy !== undefined) {
        if (!['inherit', 'priority', 'weighted', 'round-robin', 'least-recently-used'].includes(patch.rotation.strategy)) throw new TypeError('rotation.strategy 仅支持 inherit/priority/weighted/round-robin/least-recently-used');
        rot.strategy = patch.rotation.strategy;
      }
      if (patch.rotation.platformOrder !== undefined) {
        if (!Array.isArray(patch.rotation.platformOrder)) throw new TypeError('rotation.platformOrder 必须是数组');
        rot.platformOrder = patch.rotation.platformOrder.filter(p => ['workbuddy', 'trae', 'minimax'].includes(p));
      }
      if (patch.rotation.enabledPlatforms !== undefined) {
        if (!Array.isArray(patch.rotation.enabledPlatforms)) throw new TypeError('rotation.enabledPlatforms 必须是数组');
        rot.enabledPlatforms = patch.rotation.enabledPlatforms.filter(p => ['workbuddy', 'trae', 'minimax'].includes(p));
      }
      entry.rotation = rot;
    }
    if (patch.bindings && typeof patch.bindings === 'object') {
      for (const [platform, pb] of Object.entries(patch.bindings)) {
        if (!['workbuddy', 'trae', 'minimax'].includes(platform)) continue;
        if (!entry.bindings?.[platform]) throw new TypeError(`该模型没有 ${platform} 平台绑定`);
        if (!pb || typeof pb !== 'object') continue;
        const b = entry.bindings[platform];
        if (pb.enabled !== undefined) {
          b.enabled = Boolean(pb.enabled);
          // 在某个平台启用该模型时，同时打开整条模型的对外暴露（内置三档模式除外）
          if (b.enabled && !INTERNAL_ONLY_MODELS.includes(entry.id)) entry.exposed = true;
        }
        if (pb.priority !== undefined) b.priority = finiteNumber(pb.priority, b.priority ?? 100, { min: 0, max: 1000000 });
        if (pb.weight !== undefined) b.weight = finiteNumber(pb.weight, b.weight ?? 1, { min: 0, max: 1000000 });
        if (Array.isArray(pb.input)) {
          const input = [...new Set(pb.input.map(String).filter(x => x === 'text' || x === 'image'))];
          if (input.length) b.input = input;
        }
      }
      // 所有平台都停用后，该模型整体不再暴露；重新启用任一平台即可恢复
      if (!this.#entryHasEnabledBinding(entry)) entry.exposed = false;
    }
    entry.updatedAt = nowIso();
    cat.updatedAt = nowIso();
    this.#save();
    this.#audit('platform.model_catalog.update', id);
    return this.#publicModelEntry(entry);
  }

  /** 批量暴露/收起模型；只接受已存在于目录的 id。 */
  bulkUpdateModelCatalog(patch = {}) {
    const cat = this.ensureModelCatalog();
    const ids = Array.isArray(patch.ids) ? patch.ids.map(String) : [];
    const platform = ['workbuddy', 'trae', 'minimax'].includes(patch.platform) ? patch.platform : null;
    let entries = ids.length ? cat.entries.filter(e => ids.includes(e.id)) : cat.entries;
    if (platform) entries = entries.filter(e => e.bindings && e.bindings[platform]);
    let skipped = 0;
    for (const entry of entries) {
      if (INTERNAL_ONLY_MODELS.includes(entry.id)) {
        if (patch.exposed === true) { entry.exposed = false; skipped += 1; }
        entry.updatedAt = nowIso();
        continue;
      }
      if (patch.exposed !== undefined) {
        const on = Boolean(patch.exposed);
        if (platform) {
          entry.bindings[platform].enabled = on;
          if (on) entry.exposed = true;
          else if (!this.#entryHasEnabledBinding(entry)) entry.exposed = false;
        } else {
          entry.exposed = on;
        }
      }
      entry.updatedAt = nowIso();
    }
    cat.updatedAt = nowIso();
    this.#save();
    this.#audit('platform.model_catalog.bulk', `${entries.length} entries${platform ? ' · ' + platform : ''}`);
    return { updated: entries.length, skippedInternalOnly: skipped, exposed: cat.entries.filter(e => e.exposed === true && !INTERNAL_ONLY_MODELS.includes(e.id) && this.#entryHasEnabledBinding(e)).length };
  }

  resetModelCatalogRuntime() {
    this.#modelRuntime.clear();
    return { ok: true };
  }

  /** 管理员/同步器可写入完整平台目录（例如从宿主 DSH 配置重新导出）。保留已配置的 exposed/rotation。 */
  importModelCatalog(rawEntries = []) {
    const cat = this.ensureModelCatalog();
    const previous = new Map(cat.entries.map(e => [e.id, e]));
    let added = 0, updated = 0;
    for (const raw of Array.isArray(rawEntries) ? rawEntries : []) {
      if (!raw || !raw.id) continue;
      const old = previous.get(raw.id);
      if (old) {
        old.name = raw.name || old.name;
        old.bindings = { ...(old.bindings || {}), ...(raw.bindings || {}) };
        if (INTERNAL_ONLY_MODELS.includes(old.id)) { old.exposed = false; old.hidden = true; old.hiddenReason = INTERNAL_ONLY_REASON; }
        old.updatedAt = nowIso();
        updated += 1;
      } else {
        const isInternal = INTERNAL_ONLY_MODELS.includes(String(raw.id));
        cat.entries.push({
          ...(isInternal ? { hidden: true, hiddenReason: INTERNAL_ONLY_REASON } : {}),
          id: String(raw.id), name: String(raw.name || raw.id), group: raw.group || String(raw.id),
          exposed: raw.exposed === true, rotation: { strategy: 'inherit', platformOrder: ['workbuddy', 'trae', 'minimax'], ...(raw.rotation || {}) },
          bindings: raw.bindings || {}, updatedAt: nowIso(),
        });
        added += 1;
      }
    }
    cat.updatedAt = nowIso();
    this.#save();
    return { added, updated, total: cat.entries.length };
  }

  /**
   * 同步模型能力（输入模态 / 思考等级）：从 DSH 聚合网关 `/v1/models` 读取
   * `workbuddy/<native>` 与 `trae/<native>` 的 `input` 与 `reasoning` 声明，写回目录 binding。
   * 只补齐缺失的思考能力（不覆盖平台目录 /v3/config 已给的 reasoning），并更新输入模态。
   * 只读请求，不消耗积分；网关不可达时返回 ok:false 不影响其它刷新。
   */
  async refreshModelCapabilities({ timeoutMs = 15000 } = {}) {
    const cfg = this.getLocalGatewayConfig();
    if (!cfg.configured) return { ok: false, skipped: true, reason: '未配置 DSH 聚合网关' };
    try {
      const response = await this.fetch(`${cfg.url}/v1/models`, {
        headers: { authorization: `Bearer ${cfg.key}`, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
      });
      if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
      const json = await response.json().catch(() => null);
      const items = Array.isArray(json?.data) ? json.data : [];
      const cat = this.ensureModelCatalog();
      const LADDER = ['low', 'medium', 'high', 'xhigh', 'max'];
      let updated = 0, reasoningFilled = 0, added = 0;
      // 上游模型库清单（workbuddy/<id>、trae/<id>）：同步新增缺失模型，并清理上月从费率目录误加的未暴露条目
      const seenModels = new Set();
      for (const item of items) {
        const mm = /^(workbuddy|trae)\/(.+)$/i.exec(String(item?.id || ''));
        if (mm) seenModels.add(`${mm[1].toLowerCase()}:${mm[2]}`);
      }
      const seedIds = new Set(seedModelCatalog().map(e => e.id));
      if (seenModels.size) {
        cat.entries = cat.entries.filter(e => {
          if (seedIds.has(e.id) || e.exposed === true) return true;
          const binds = Object.entries(e.bindings || {});
          return binds.length > 0 && binds.some(([p, b]) => seenModels.has(`${p}:${b?.modelId || e.id}`));
        });
        for (const pair of seenModels) {
          const idx = pair.indexOf(':');
          const platform = pair.slice(0, idx), native = pair.slice(idx + 1);
          const has = cat.entries.some(e => e.bindings?.[platform]?.modelId === native || e.id === native);
          if (has) continue;
          let entry = cat.entries.find(e => e.id === native);
          if (!entry) {
            entry = { id: native, name: native, group: '', exposed: false, rotation: { strategy: 'inherit', platformOrder: ['workbuddy', 'trae', 'minimax'] }, bindings: {} };
            cat.entries.push(entry);
          }
          entry.bindings[platform] = { modelId: native };
          added += 1;
        }
      }
      for (const item of items) {
        const id = String(item?.id || '');
        const m = /^(workbuddy|trae)\/(.+)$/i.exec(id);
        if (!m) continue;
        const platform = m[1].toLowerCase(), native = m[2];
        for (const entry of cat.entries) {
          const b = entry.bindings?.[platform];
          if (!b) continue;
          if (b.modelId !== native && entry.id !== native) continue;
          let changed = false;
          if (Array.isArray(item.input) && item.input.length) {
            const input = [...new Set(item.input.map(String).filter(x => x === 'text' || x === 'image'))];
            if (input.length && JSON.stringify(input) !== JSON.stringify(b.input || [])) { b.input = input; changed = true; }
          }
          const r = item.reasoning;
          if (r && typeof r === 'object') {
            const efforts = (Array.isArray(r.efforts) ? r.efforts : []).map(e => typeof e === 'string' ? e : e?.id).filter(Boolean);
            const mapped = [...new Set(efforts.map(x => x === 'minimal' ? 'low' : x).filter(x => LADDER.includes(x)))];
            const off = efforts.includes('off') || (Array.isArray(r.openai_efforts) && r.openai_efforts.map(String).includes('none'));
            const def = LADDER.includes(r.default) ? (r.default === 'minimal' ? 'low' : r.default) : (mapped.includes(r.default) ? r.default : undefined);
            if (mapped.length) {
              const hasPlatformReasoning = b.reasoning && Array.isArray(b.reasoning.supportedEfforts) && b.reasoning.supportedEfforts.length;
              if (!hasPlatformReasoning) {
                b.reasoning = { supportedEfforts: mapped, ...(def ? { defaultEffort: def } : {}), canDisableThinking: off, allowOff: off, source: 'dsh-gateway' };
                changed = true; reasoningFilled += 1;
              }
            }
          }
          if (changed) updated += 1;
        }
      }
      cat.updatedAt = nowIso();
      this.#save();
      this.#audit('platform.model_capabilities.refresh', `${updated} updated, ${reasoningFilled} reasoning filled, ${added} added`);
      return { ok: true, updated, reasoningFilled, added };
    } catch (error) {
      return { ok: false, error: safeError(error) };
    }
  }

  // ===================== 实时费率刷新（跟着平台调整走） =====================
  /**
   * 拉取 WorkBuddy / Trae 官方目录的实时信用倍率并写回目录 bindings.creditMultiplier。
   * 只读；任一平台失败保留该平台原值，不会把费率清零。
   */
  async refreshPlatformRates({ timeoutMs = 20000 } = {}) {
    const started = Date.now();
    const result = await fetchPlatformRates({ credDir: this.credDir, timeoutMs, fetchImpl: this.fetch });
    const cat = this.ensureModelCatalog();
    const updated = [];
    const byPlatform = { workbuddy: result.workbuddy, trae: result.trae };
    for (const [platform, outcome] of Object.entries(byPlatform)) {
      if (!outcome?.ok) continue;
      for (const entry of cat.entries) {
        const binding = entry.bindings?.[platform];
        if (!binding) continue;
        const nativeId = binding.modelId;
        const rate = outcome.rates?.[nativeId] ?? outcome.rates?.[entry.id];
        if (rate === undefined || !Number.isFinite(Number(rate))) continue;
        const next = Number(rate);
        const previous = binding.creditMultiplier;
        if (previous !== next) {
          binding.creditMultiplier = next;
          binding.rateUpdatedAt = nowIso();
          updated.push({ id: entry.id, platform, from: previous ?? null, to: next });
        }
      }
    }
    // 写回促销 / 权益标签（来自 WorkBuddy /v3/config 的 modelPromotions + modelTiers，未按时间解析，展示时再按时钟取当前生效项）
    const wbPromos = result.workbuddy?.ok === true ? (result.workbuddy.promos || {}) : null;
    if (wbPromos) {
      let promoUpdated = 0;
      for (const entry of cat.entries) {
        const binding = entry.bindings?.workbuddy;
        if (!binding) continue;
        const list = wbPromos[binding.modelId] ?? wbPromos[entry.id];
        if (Array.isArray(list) && list.length) {
          binding.promos = list;
          promoUpdated += 1;
        }
      }
      this.state.webPromos = { updatedAt: nowIso(), count: Object.keys(wbPromos).length };
      this._pendingPromoUpdated = promoUpdated;
    }
    // 写回思考等级能力（WorkBuddy 目录 reasoning：supportedEfforts / defaultEffort / canDisableThinking）
    const wbReasoning = result.workbuddy?.ok === true ? (result.workbuddy.reasoning || {}) : null;
    if (wbReasoning) {
      for (const entry of cat.entries) {
        const binding = entry.bindings?.workbuddy;
        if (!binding) continue;
        const r = wbReasoning[binding.modelId] ?? wbReasoning[entry.id];
        if (r) binding.reasoning = r;
      }
    }
    const at = nowIso();
    this.state.rateRefresh = {
      promosUpdated: this._pendingPromoUpdated || 0,
      lastRunAt: at,
      durationMs: Date.now() - started,
      workbuddy: { ok: result.workbuddy?.ok === true, error: result.workbuddy?.ok ? '' : (result.workbuddy?.error || ''), count: Object.keys(result.workbuddy?.rates || {}).length },
      trae: { ok: result.trae?.ok === true, error: result.trae?.ok ? '' : (result.trae?.error || ''), count: Object.keys(result.trae?.rates || {}).length },
      updatedCount: updated.length,
      catalogSyncedAt: at,
      updated: updated.slice(0, 200),
    };
    const caps = await this.refreshModelCapabilities({ timeoutMs }).catch(e => ({ ok: false, error: safeError(e) }));
    cat.updatedAt = at;
    this.#save();
    this.#audit('platform.rates.refresh', `${updated.length} updated`);
    return {
      ok: result.workbuddy?.ok === true || result.trae?.ok === true,
      updated: updated.length,
      workbuddy: this.state.rateRefresh.workbuddy,
      trae: this.state.rateRefresh.trae,
      lastRunAt: at,
    };
  }

  getRateRefreshStatus() {
    const st = this.state.rateRefresh || null;
    const cat = this.ensureModelCatalog();
    const entries = cat.entries.map(e => {
      const rates = Object.values(e.bindings || {}).map(b => Number(b.creditMultiplier)).filter(Number.isFinite);
      return { id: e.id, creditMultiplier: rates.length ? Math.min(...rates) : null };
    });
    return {
      enabled: this.state.settings.rateRefreshEnabled !== false,
      intervalMs: Number(this.state.settings.rateRefreshIntervalMs) || 6 * 3600000,
      lastRunAt: st?.lastRunAt || null,
      durationMs: st?.durationMs ?? null,
      workbuddy: st?.workbuddy || null,
      trae: st?.trae || null,
      updatedCount: st?.updatedCount ?? 0,
      ratesCount: entries.filter(e => e.creditMultiplier !== null).length,
      totalCount: entries.length,
    };
  }

  // ===================== 三档自动模式（auto-free / auto-speed / auto-performance） =====================
  /** 一条目录记录的最优（最低）费率；没有任何倍率数据时返回 Infinity。 */
  /** 汇总目录条目各平台绑定上的思考能力（合并 supportedEfforts、默认档、是否允许关闭思考）。 */
  #entryReasoning(entry) {
    const list = Object.entries(entry.bindings || {})
      .filter(([, b]) => b && b.enabled !== false)
      .map(([platform, b]) => ({ platform, r: b.reasoning }))
      .filter(x => x.r && typeof x.r === 'object');
    if (!list.length) return null;
    const efforts = new Set();
    let defaultEffort = null, allowOff = false;
    for (const { r } of list) {
      for (const e of Array.isArray(r.supportedEfforts) ? r.supportedEfforts : []) efforts.add(e);
      if (!defaultEffort && r.defaultEffort) defaultEffort = r.defaultEffort;
      if (r.canDisableThinking === true || r.allowOff === true) allowOff = true;
    }
    const order = ['low', 'medium', 'high', 'xhigh', 'max'];
    const sorted = [...efforts].sort((a, b) => (order.indexOf(a) === -1 ? 99 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 99 : order.indexOf(b)) || a.localeCompare(b));
    return {
      supported: sorted.length > 0,
      efforts: sorted.map(e => ({ id: e, label: effortLabel(e) })),
      ...(defaultEffort ? { defaultEffort } : {}),
      allowOff,
      platforms: list.map(x => x.platform),
    };
  }

  /**
   * 汇总目录条目当前生效的促销/权益标签（按当前时刻解析），并给出去重后的标签名列表。
   * 约定：只要模型有任一启用绑定的实时倍率为 0（不论是否同时命中「限时免费」促销），
   * 就一定带上「免费」标签，让调用方在模型列表里一眼看出它是免费模型。
   */
  #entryPromo(entry, nowMs = Date.now()) {
    const all = [];
    for (const [platform, b] of Object.entries(entry.bindings || {})) {
      if (!b || b.enabled === false || !Array.isArray(b.promos)) continue;
      for (const p of b.promos) all.push({ ...p, platform });
    }
    const badges = all.length ? activePromoBadges(all, nowMs) : [];
    const current = all.length ? selectPromoBadge(all, nowMs) : null;
    const discountMultiplier = all.length ? selectPromoMultiplier(all, nowMs) : undefined;
    const rate = this.#entryRate(entry);
    const isFreeRate = Number.isFinite(rate) && rate === 0;
    // 0 倍率模型务必带「免费」标识：已有「限时免费」等免费促销时沿用促销标签，避免重复叠加；
    // 无免费促销的 0 倍率模型（如 hy4flash-free）一律加「免费」标签，并排在最前。
    const hasFreeLikePromo = badges.some(b => b.label === '免费' || b.label === '限时免费' || b.label === '夜间免费');
    if (isFreeRate && !hasFreeLikePromo) {
      badges.unshift({ id: 'rate-free', label: '免费', kind: 'free', source: 'rate', running: true, priority: 1000 });
    }
    let currentOut = current ? { id: current.promo.id, label: current.promo.label, ...(current.promo.color ? { color: current.promo.color } : {}), running: current.running, ...(current.running && current.promo.discountMultiplier !== undefined ? { discount_multiplier: current.promo.discountMultiplier } : {}), kind: current.promo.kind, source: current.promo.source } : null;
    if (!currentOut && isFreeRate) currentOut = { id: 'rate-free', label: '免费', kind: 'free', source: 'rate', running: true };
    return { badges, current: currentOut, discountMultiplier };
  }

  /** 对外展示的模型名：原名 + 当前生效标签后缀，例如「Hy4.1 flash · 限时免费」「DeepSeek-V4.1-Flash · 夜间折扣」。 */
  #entryDisplayName(entry, nowMs = Date.now()) {
    let base = entry.customName || entry.name || entry.id;
    const promos = [];
    for (const b of Object.values(entry.bindings || {})) if (b && b.enabled !== false && Array.isArray(b.promos)) promos.push(...b.promos);
    const rate = this.#entryRate(entry);
    const promo = this.#entryPromo(entry, nowMs);
    // 免费模型（0 倍率）在对外展示名后加 -free 后缀，一眼可辨；已有 -free 后缀不重复加
    if (Number.isFinite(rate) && rate === 0 && !String(base).toLowerCase().endsWith('-free')) base = `${base}-free`;
    // 对外展示名：原名 + 所有当前生效的标签（免费 / 限时免费 / 夜间折扣 / 订阅优先…），同类只出现一次。
    const labels = [];
    for (const b of promo.badges) {
      const l = b.label;
      if (!l || labels.includes(l)) continue;
      if (l === '免费' && (labels.includes('限时免费') || labels.includes('夜间免费'))) continue;
      labels.push(l);
    }
    if (Number.isFinite(rate) && rate === 0 && !labels.some(l => l === '免费' || l === '限时免费' || l === '夜间免费')) labels.unshift('免费');
    if (!labels.length) return base;
    if (labels.every(l => base.includes(l))) return base;
    return `${base} · ${labels.join(' · ')}`;
  }

  #entryRate(entry) {
    const rates = Object.values(entry.bindings || {})
      .filter(b => b && b.enabled !== false)
      .map(b => Number(b.creditMultiplier))
      .filter(n => Number.isFinite(n));
    return rates.length ? Math.min(...rates) : Number.POSITIVE_INFINITY;
  }

  #entryHasEnabledBinding(entry) {
    return Object.values(entry.bindings || {}).some(b => b && b.enabled !== false);
  }

  #autoModeEnabled(autoId) {
    const def = AUTO_MODES[autoId];
    if (!def) return false;
    const settings = this.state.settings || {};
    if (settings.autoModesEnabled === false) return false;
    return settings[def.settingKey] !== false;
  }

  /**
   * 解析一档自动模式的候选模型顺序（只取已暴露且至少有一个启用平台的目录条目）。
   * 返回条目数组；不在模式的启用列表里则返回 []。
   */
  resolveAutoMode(autoId) {
    const def = AUTO_MODES[autoId];
    if (!def || !this.#autoModeEnabled(autoId)) return [];
    const cat = this.ensureModelCatalog();
    const pool = cat.entries.filter(e => e.exposed === true && !INTERNAL_ONLY_MODELS.includes(e.id) && this.#entryHasEnabledBinding(e));
    const rate = (e) => this.#entryRate(e);
    const byRateAsc = (a, b) => (rate(a) - rate(b)) || a.id.localeCompare(b.id);
    const byRateDesc = (a, b) => (rate(b) - rate(a)) || a.id.localeCompare(b.id);
    const isFlash = (e) => /flash/i.test(`${e.id} ${e.name || ''}`);
    const isHy4Flash = (e) => /^hy4\.?flash|^hy4flash/i.test(e.id) || /^hy4 ?flash/i.test(String(e.name || ''));
    const isDeepSeekV41Flash = (e) => /^deepseek[-_.]?v?4\.1[-_.]?flash$/i.test(e.id) || /deepseek[-_. ]?v?4\.1[-_. ]?flash/i.test(e.id);

    if (def.mode === 'free') {
      // 免费优先：0 倍率模型按系列只保留版本最新的（4.0 旧版不再进入候选池），hy 系列最优先，
      // 同系列内版本新的在前，然后所有模型按费率由低到高。
      const free = keepLatestModelVersions(pool.filter(e => rate(e) === 0));
      const freeSorted = [...free].sort((a, b) => {
        const ha = Number(isHy4Flash(a)), hb = Number(isHy4Flash(b));
        if (ha !== hb) return hb - ha;
        const pa = parseModelVersion(a.id), pb = parseModelVersion(b.id);
        if (pa && pb && pa.family === pb.family && pa.tier === pb.tier) {
          const cmp = compareModelVersions(pb.version, pa.version);
          if (cmp) return cmp;
        }
        return a.id.localeCompare(b.id);
      });
      const rest = pool.filter(e => { const r = rate(e); return Number.isFinite(r) && r > 0; }).sort(byRateAsc);
      const unknown = pool.filter(e => rate(e) === Number.POSITIVE_INFINITY).sort((a, b) => a.id.localeCompare(b.id));
      return [...freeSorted, ...rest, ...unknown];
    }
    if (def.mode === 'speed') {
      // 速度优先：deepseek-v4.1-flash 最优先，然后其他 Flash 模型（费用低的优先），最后其他模型按费用升序兜底。
      const d41 = pool.filter(isDeepSeekV41Flash).sort(byRateAsc);
      const d41Ids = new Set(d41.map(e => e.id));
      const flash = pool.filter(e => !d41Ids.has(e.id) && isFlash(e)).sort(byRateAsc);
      const flashIds = new Set([...d41Ids, ...flash.map(e => e.id)]);
      const others = pool.filter(e => !flashIds.has(e.id)).sort(byRateAsc);
      return [...d41, ...flash, ...others];
    }
    if (def.mode === 'performance') {
      // 性能优先：按倍率从高到低；没有倍率数据的放最后。
      const known = pool.filter(e => Number.isFinite(rate(e))).sort(byRateDesc);
      const unknown = pool.filter(e => rate(e) === Number.POSITIVE_INFINITY).sort((a, b) => a.id.localeCompare(b.id));
      return [...known, ...unknown];
    }
    return [];
  }

  /** 自动模式对外描述：三档的名称、说明、启用状态与当前候选顺序（用于控制台与文档）。 */
  listAutoModes() {
    return Object.values(AUTO_MODES).map(def => {
      const autoId = Object.keys(AUTO_MODES).find(k => AUTO_MODES[k] === def);
      const candidates = this.resolveAutoMode(autoId).map(e => {
        const rate = this.#entryRate(e);
        return {
          id: e.id, name: e.name || e.id,
          rate: Number.isFinite(rate) ? rate : null,
          platforms: Object.keys(e.bindings || {}).filter(p => e.bindings[p] && e.bindings[p].enabled !== false),
        };
      });
      return {
        id: autoId, mode: def.mode, name: def.name, description: def.description,
        enabled: this.#autoModeEnabled(autoId),
        candidates: candidates.slice(0, 8).map(c => c.id),
        candidateCount: candidates.length,
        model: { id: autoId, object: 'model', created: 0, owned_by: PROVIDER_NAME, name: def.name, auto: true, mode: def.mode, available: candidates.length > 0 },
      };
    });
  }

  /** 自动模式的对外模型清单项（仅启用的档位）；附带候选模型共同支持的输入模态与思考档位。 */
  listAutoModeModels() {
    const LADDER = ['low', 'medium', 'high', 'xhigh', 'max'];
    return this.listAutoModes().filter(m => m.enabled && m.candidateCount > 0)
      .map(m => {
        const candidates = this.resolveAutoMode(m.id);
        // 自动模式按请求过滤候选：支持的能力取候选并集（如图片请求会路由到支持 image 的候选）；
        // 仅列出至少有一个候选具备的模态与档位。
        const inputUnion = new Set();
        for (const e of candidates) {
          for (const [p, b] of Object.entries(e.bindings || {})) {
            if (!b || b.enabled === false) continue;
            for (const im of (Array.isArray(b.input) ? b.input : [])) inputUnion.add(String(im));
          }
        }
        const inputModalities = ['text', ...(inputUnion.has('image') ? ['image'] : [])];
        const rlist = candidates.map(e => this.#entryReasoning(e)).filter(r => r && r.supported);
        let efforts = [], defaultEffort = null, allowOff = false;
        if (rlist.length) {
          const effortIds = rlist[0].efforts.map(x => x.id).filter(id => rlist.every(r => r.efforts.some(e2 => e2.id === id)));
          efforts = LADDER.filter(x => effortIds.includes(x));
          const defs = rlist.map(r => r.defaultEffort).filter(Boolean);
          defaultEffort = defs.length && defs.every(d => d === defs[0]) ? defs[0] : null;
          allowOff = rlist.every(r => r.allowOff === true);
        }
        return {
          id: m.id, object: 'model', created: 0, owned_by: PROVIDER_NAME, name: m.name, auto: true, autoMode: m.mode,
          platforms: [...new Set(candidates.flatMap(e => Object.keys(e.bindings || {}).filter(p => e.bindings[p] && e.bindings[p].enabled !== false)))],
          ...(inputModalities.length ? { input_modalities: inputModalities, input: inputModalities } : {}),
          ...(efforts.length ? { reasoning: { supported: true, efforts: efforts.map(id => ({ id, label: effortLabel(id) })), ...(defaultEffort ? { default_effort: defaultEffort } : {}), allow_off: allowOff }, reasoning_effort: { supported: true, efforts, ...(defaultEffort ? { default: defaultEffort } : {}), allow_off: allowOff } } : {}),
        };
      });
  }

  /** 对外暴露的模型列表：按平台拆分暴露（WorkBuddy → -wb /（wb），Trae → -trae /（trae）），不再跨平台合并。 */
  listExposedModels() {
    const cat = this.ensureModelCatalog();
    const now = Date.now();
    const out = [];
    for (const e of cat.entries) {
      if (e.exposed !== true || INTERNAL_ONLY_MODELS.includes(e.id)) continue;
      const platforms = Object.keys(e.bindings || {}).filter(p => e.bindings[p] && e.bindings[p].enabled !== false);
      if (!platforms.length) continue;
      const rt = this.#modelRuntime.get(e.id);
      const cooling = rt && rt.cooldownUntil > now;
      const base = e.customName || e.id;
      const baseName = e.customName || e.name || e.id;
      for (const p of platforms) {
        const tag = p === 'workbuddy' ? 'wb' : (p === 'trae' ? 'trae' : String(p).toLowerCase());
        out.push({
          id: `${base}-${tag}`, catalogId: e.id, platform: p, object: 'model', created: 0, owned_by: PROVIDER_NAME,
          name: `${baseName}（${tag}）`,
          customName: e.customName || '',
          platforms: [p],
          available: !cooling,
        });
      }
    }
    return out;
  }

  /** 解析带平台后缀的对外模型名（-wb / -trae），返回 { entry, platform }；不是后缀模型则返回 null。 */
  #resolveExposedRequest(modelId) {
    const raw = String(modelId || '').trim();
    const m = /^(.*)-(wb|trae)$/i.exec(raw);
    if (!m) return null;
    const platform = m[2].toLowerCase() === 'wb' ? 'workbuddy' : 'trae';
    const entry = this.#findCatalogEntry(m[1]);
    if (!entry || entry.exposed !== true || INTERNAL_ONLY_MODELS.includes(entry.id)) return null;
    if (!entry.bindings?.[platform] || entry.bindings[platform].enabled === false) return null;
    return { entry, platform };
  }

  getUpstream(id) {
    const upstream = this.state.upstreams.find(item => item.id === id);
    return upstream ? this.#publicUpstream(upstream) : null;
  }

  createUpstream(input = {}) {
    const baseUrl = validateBaseUrl(input.baseUrl);
    // 可信内网中的本机 OFM / shim 可以没有 Key；其它上游仍必须提供。
    const target = new URL(baseUrl);
    const local = ['127.0.0.1', 'localhost', '::1'].includes(target.hostname);
    if ((!local || !['ofm', 'omniroute'].includes(input.type)) &&
        (typeof input.apiKey !== 'string' || !input.apiKey.trim())) throw new TypeError('apiKey 必填');
    const at = nowIso();
    const upstream = {
      id: `up_${crypto.randomBytes(12).toString('hex')}`,
      name: String(input.name || input.provider || '上游').slice(0, 100),
      type: String(input.type || input.provider || 'openai').slice(0, 40),
      provider: String(input.provider || input.name || input.type || 'custom').slice(0, 100),
      baseUrl,
      enabled: input.enabled !== false,
      priority: finiteNumber(input.priority, 100, { min: 0, max: 1000000 }),
      weight: finiteNumber(input.weight, 1, { min: 0, max: 1000000 }),
      models: normalizeModels(input.models),
      status: ['healthy', 'unhealthy', 'unknown'].includes(input.status) ? input.status : 'unknown',
      apiKeyEncrypted: this.#encrypt(input.apiKey || 'credit-atlas-local'),
      createdAt: at,
      updatedAt: at,
    };
    this.state.upstreams.push(upstream);
    this.#save();
    this.#audit('platform.upstream.create', upstream.id);
    return this.#publicUpstream(upstream);
  }

  addUpstream(input) {
    return this.createUpstream(input);
  }

  updateUpstream(id, patch = {}) {
    const upstream = this.state.upstreams.find(item => item.id === id);
    if (!upstream) return null;
    if (patch.baseUrl !== undefined) upstream.baseUrl = validateBaseUrl(patch.baseUrl);
    if (patch.name !== undefined) upstream.name = String(patch.name).slice(0, 100);
    if (patch.provider !== undefined) upstream.provider = String(patch.provider).slice(0, 100);
    if (patch.type !== undefined) upstream.type = String(patch.type).slice(0, 40);
    if (patch.enabled !== undefined) upstream.enabled = Boolean(patch.enabled);
    if (patch.priority !== undefined) upstream.priority = finiteNumber(patch.priority, upstream.priority, { min: 0, max: 1000000 });
    if (patch.weight !== undefined) upstream.weight = finiteNumber(patch.weight, upstream.weight, { min: 0, max: 1000000 });
    if (patch.models !== undefined) upstream.models = normalizeModels(patch.models);
    if (patch.status !== undefined) {
      if (!['healthy', 'unhealthy', 'unknown'].includes(patch.status)) throw new TypeError('非法上游状态');
      upstream.status = patch.status;
    }
    if (patch.apiKey !== undefined) {
      if (typeof patch.apiKey !== 'string' || !patch.apiKey.trim()) throw new TypeError('apiKey 不得为空');
      upstream.apiKeyEncrypted = this.#encrypt(patch.apiKey);
    }
    upstream.updatedAt = nowIso();
    this.#save();
    this.#audit('platform.upstream.update', id);
    return this.#publicUpstream(upstream);
  }

  patchUpstream(id, patch) {
    return this.updateUpstream(id, patch);
  }

  deleteUpstream(id) {
    const index = this.state.upstreams.findIndex(item => item.id === id);
    if (index < 0) return false;
    this.state.upstreams.splice(index, 1);
    this.#save();
    this.#audit('platform.upstream.delete', id);
    return true;
  }

  async testUpstream(id, { timeoutMs = this.modelsTimeoutMs } = {}) {
    const upstream = this.state.upstreams.find(item => item.id === id);
    if (!upstream) return { ok: false, status: 404, error: '上游不存在' };
    const started = Date.now();
    try {
      const response = await this.fetch(upstreamEndpoint(upstream.baseUrl, '/v1/models'), {
        headers: { authorization: `Bearer ${this.#decrypt(upstream.apiKeyEncrypted)}`, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
      const text = await response.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* 非 JSON 时仅报告 HTTP 状态 */ }
      upstream.status = response.ok ? 'healthy' : 'unhealthy';
      upstream.lastCheckedAt = nowIso();
      upstream.latencyMs = Date.now() - started;
      upstream.lastError = response.ok ? '' : `HTTP ${response.status}`;
      if (response.ok && Array.isArray(json?.data) && upstream.models.length === 0) {
        upstream.models = normalizeModels(json.data.map(model => model?.id).filter(Boolean));
      }
      this.#save();
      return {
        ok: response.ok,
        status: response.status,
        latencyMs: upstream.latencyMs,
        models: Array.isArray(json?.data) ? json.data.length : 0,
        error: response.ok ? '' : `HTTP ${response.status}`,
      };
    } catch (error) {
      upstream.status = 'unhealthy';
      upstream.lastCheckedAt = nowIso();
      upstream.latencyMs = Date.now() - started;
      upstream.lastError = safeError(error);
      this.#save();
      return { ok: false, status: 0, latencyMs: upstream.latencyMs, error: upstream.lastError };
    }
  }

  #workBuddySalt() {
    for (const file of [this.credDir && path.join(this.credDir, '.workbuddy-device.json'), path.join(this.dataDir, '.workbuddy-device.json')].filter(Boolean)) {
      try {
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (doc.version === 1 && /^[0-9a-f]{64}$/.test(doc.salt)) return doc.salt;
      } catch { /* 没有原插件盐时使用平台盐 */ }
    }
    return null;
  }

  #applyDevice(account) {
    const config = account.device || {};
    const workBuddySalt = this.#workBuddySalt();
    const derived = account.platform === 'WorkBuddy' && workBuddySalt
      ? {
          machineId: crypto.createHash('sha256').update(`dsh-connect-workbuddy/device/v1\0${workBuddySalt}\0machine\0${account.accountId}`, 'utf8').digest('hex').slice(0, 36),
          sessionId: crypto.createHash('sha256').update(`dsh-connect-workbuddy/device/v1\0${workBuddySalt}\0session\0${account.accountId}`, 'utf8').digest('hex').slice(0, 36),
        }
      : deriveDeviceIdentity(account.platform, account.id, this.state.deviceSalt, {
          machineLength: config.machineLength,
          sessionLength: config.sessionLength,
          sessionMode: config.sessionMode,
          sessionSeed: config.sessionSeed,
        });
    // Trae 签到设备采用官方客户端的 16 位数字形状，按账号稳定隔离。
    if (account.platform === 'Trae') derived.sessionId = numericDeviceId(`trae-checkin\0${derived.machineId}\0${account.accountId}\0${config.sessionSeed || ''}`);
    const identity = {
      machineId: config.sourceMachineId || config.customMachineId || derived.machineId,
      sessionId: config.sourceSessionId || config.customSessionId || derived.sessionId,
    };
    account.device = {
      mode: config.mode || 'derived',
      sessionMode: config.sessionMode || 'stable',
      sessionSeed: config.sessionSeed || '',
      generation: config.generation || 0,
      ...(config.machineLength ? { machineLength: config.machineLength } : {}),
      ...(config.sessionLength ? { sessionLength: config.sessionLength } : {}),
      ...(config.sourceMachineId ? { sourceMachineId: config.sourceMachineId } : {}),
      ...(config.sourceSessionId ? { sourceSessionId: config.sourceSessionId } : {}),
      ...(config.customMachineId ? { customMachineId: config.customMachineId } : {}),
      ...(config.customSessionId ? { customSessionId: config.customSessionId } : {}),
      ...identity,
    };
  }

  /** 从本服务自己的凭据目录重载账号视图（不再从外部主机同步）。 */
  reloadAccounts() {
    let listed;
    try {
      // 测试/自定义注入优先；默认凭据对象由插件提供，核心不读具体平台文件
      listed = typeof this.credentials.listCredentials === 'function'
        ? (this.credentials.listCredentials() || [])
        : listProviderPlugins().filter(p => p.credentials?.list).flatMap(p => p.credentials.list());
      // 内置/自定义供应商的账号由插件自己的凭据文件提供，合并进账号列表
      const pluginCreds = listProviderPlugins().filter(p => p.credentials?.list).flatMap(p => p.credentials.list());
      if (pluginCreds.length) {
        const known = new Set(listed.map(c => `${c.platform}|${c.accountId || ''}|${c.account || ''}|${c.file || ''}`));
        listed = [...listed, ...pluginCreds.filter(c => !known.has(`${c.platform}|${c.accountId || ''}|${c.account || ''}|${c.file || ''}`))];
      }
    } catch (error) {
      this.state.syncErrors = [safeError(error)];
      this.#save();
      return this.listAccounts();
    }
    if (!Array.isArray(listed)) throw new TypeError('listCredentials() 必须返回数组');
    const previous = new Map(this.state.accounts.map(account => [account.id, account]));
    const synced = [];
    const errors = [];
    const at = nowIso();
    for (const credential of listed) {
      const platform = canonicalPlatform(credential?.platform);
      if (!platform) {
        if (credential?.error) errors.push(`${credential.platform || '未知平台'}: ${safeError(credential.error)}`);
        continue;
      }
      if (credential?.error) {
        errors.push(`${platform}: ${safeError(credential.error)}`);
        continue;
      }
      const file = String(credential.file || '');
      const account = String(credential.account || credential.accountId || path.basename(file, '.json') || 'unknown');
      const accountId = String(credential.accountId || account);
      const id = sha256(`${platform}:${accountId}/${account}/${file}`);
      const old = previous.get(id);
      const record = old ? {
        ...old,
        // 账号级自动签到开关默认开启：历史上没有该字段的账号首次重载时补为 enabled:true
        ...(old.checkin && typeof old.checkin.enabled === 'boolean' ? {} : { checkin: { enabled: true, intervalMs: 0, lastRunAt: null, lastStatus: 'never', lastError: '', ...(old.checkin || {}) } }),
        account,
        accountId,
        file,
        masked: String(credential.masked || ''),
        credentialPhone: String(credential.phone || ''),
        expiresAtMs: credential.expiresAtMs && Number(credential.expiresAtMs) < 1e12
          ? Number(credential.expiresAtMs) * 1000 : credential.expiresAtMs ?? null,
        refreshable: credential.refreshable === true,
        refreshRevoked: credential.refreshRevoked === true,
        ...(credential.refreshRevokedAt ? { refreshRevokedAt: credential.refreshRevokedAt } : {}),
        domain: credential.domain || '',
        duplicated: credential.duplicated === true,
        ...(credential.device ? {
          device: {
            ...old.device,
            sourceMachineId: normalizeHex(credential.device.machineId, 'machineId'),
            sourceSessionId: normalizeHex(credential.device.sessionId, 'sessionId'),
          },
        } : {}),
        present: true,
        updatedAt: at,
      } : {
        id,
        platform,
        account,
        accountId,
        file,
        masked: String(credential.masked || ''),
        credentialPhone: String(credential.phone || ''),
        expiresAtMs: credential.expiresAtMs && Number(credential.expiresAtMs) < 1e12
          ? Number(credential.expiresAtMs) * 1000 : credential.expiresAtMs ?? null,
        refreshable: credential.refreshable === true,
        refreshRevoked: credential.refreshRevoked === true,
        ...(credential.refreshRevokedAt ? { refreshRevokedAt: credential.refreshRevokedAt } : {}),
        domain: credential.domain || '',
        duplicated: credential.duplicated === true,
        device: credential.device ? {
          sourceMachineId: normalizeHex(credential.device.machineId, 'machineId'),
          sourceSessionId: normalizeHex(credential.device.sessionId, 'sessionId'),
          mode: 'custom',
          sessionMode: 'source',
        } : undefined,
        present: true,
        enabled: true,
        status: credential.status || 'active',
        priority: 100,
        weight: 1,
        upstreamId: null,
        checkin: { enabled: true, intervalMs: 0, lastRunAt: null, lastStatus: 'never', lastError: '' },
        createdAt: at,
        updatedAt: at,
      };
      record.platform = platform;
      const expiry = Number(record.expiresAtMs || 0);
      record.healthy = record.present !== false && !['disabled', 'invalid', 'expired', 'error'].includes(record.status)
        && (!expiry || expiry > Date.now());
      record.checkinEnabled = record.checkin?.enabled !== false;
      record.lastCheckin = record.checkin?.lastRunAt || null;
      record.lastError = record.checkin?.lastError || '';
      this.#applyDevice(record);
      synced.push(record);
      previous.delete(id);
    }
    // 消失的凭据保留配置但标记 missing，凭据恢复后仍沿用原配置。
    for (const account of previous.values()) {
      account.present = false;
      account.healthy = false;
    }
    this.state.accounts = [...synced, ...[...previous.values()].filter(a => getProvider(a.platform))];
    this.state.syncErrors = errors;
    this.#save();
    return this.listAccounts();
  }

  /**
   * 手动导入账号：由用户在控制台填写凭据（不依赖任何外部同步）。
   * WorkBuddy：按账号写入 workbuddy-vault/cn/<account>.json；
   * Trae：写入 .trae-auth.cn.json 的 credentials 数组。
   * 密码永不回显；返回重载后的账号。
   */
  async importAccount(input = {}) {
    const platform = canonicalPlatform(input.platform);
    if (!platform) throw new TypeError('仅支持 WorkBuddy、Trae 或 MiniMax 账号');
    const provider = getProvider(platform);
    if (!provider?.credentials?.import) throw new TypeError(`平台 ${platform} 未提供凭据导入插件`);
    const result = await provider.credentials.import({ ...input, platform });
    if (!result || result.ok === false) return { ok: false, error: result?.error || '账号导入失败' };
    this.reloadAccounts();
    const account = this.listAccounts().find(a => a.platform === platform && (
      String(a.accountId) === String(result.accountId) || a.account === result.account
    ));
    // 新写入的凭据立即做一次只读探测：重新授权完成后界面马上显示真实状态，不必等下一轮巡检
    if (account) {
      try { await this.#probeOne(this.#findAccount(account.id)); this.#save(); } catch { /* 探测失败不影响导入 */ }
    }
    const fresh = account ? this.getAccount(account.id) : null;
    this.#audit('platform.account.import', `${platform}:${result.account || ''}`);
    // 新增账号 / 重新授权：异步自动拉取该账号自 12 月以来的积分消耗明细并写入 credits_detail
    if (account && this.accountUsageImporter) {
      try {
        const imp = this.accountUsageImporter({ platform, accountId: account.accountId || account.id, accountName: account.account, accountRecordId: account.id });
        if (imp && typeof imp.catch === 'function') imp.catch(() => {});
      } catch { /* 不阻塞导入 */ }
    }
    return { ok: true, account: fresh || null, imported: result };
  }

  /** 从本服务凭据池删除一个账号（凭据文件一并移除，不会恢复）。 */
  async deleteAccount(id) {
    const account = this.#findAccount(id);
    if (!account) return { ok: false, error: '账号不存在' };
    const provider = getProvider(account.platform);
    if (!provider?.credentials?.delete) throw new TypeError(`平台 ${account.platform} 未提供凭据删除插件`);
    const result = await provider.credentials.delete({
      platform: account.platform, account: account.account, accountId: account.accountId,
    });
    if (!result || result.ok === false) return { ok: false, error: result?.error || '删除账号失败' };
    this.state.accounts = this.state.accounts.filter(a => a.id !== account.id);
    this.state.accountRotation && delete this.state.accountRotation[this.#rotationKey(account)];
    this.#save();
    this.#audit('platform.account.delete', account.id);
    return { ok: true, removed: account.id };
  }

  #decorateAccountRecord(account) {
    const out = clone(account);
    out.refreshable = out.refreshable === true && out.refreshRevoked !== true;
    // 凭据到期口径：统一由后端计算（7 天内到期的账号），前后端与巡检共用同一窗口
    const _exp = Number(out.expiresAtMs || 0);
    const _left = _exp ? _exp - Date.now() : null;
    out.expiresInMs = _left;
    out.expiringSoon = _exp > 0 && _left > 0 && _left <= 7 * 86400000;
    out.expired = _exp > 0 && _left <= 0;
    // 完整手机号（来自账号→手机号映射；拿不到时为空串，前端不显示复制按钮）
    out.phone = this.#phoneOf(out) || '';
    if (out.refreshRevoked === true) out.refreshRevokedAt = out.refreshRevokedAt || null;
    else { delete out.refreshRevoked; delete out.refreshRevokedAt; }
    // 账号级自动签到开关默认开启：统一以布尔值对外输出，缺失时按 true 处理
    out.checkinEnabled = out.checkinEnabled !== false && out.checkin?.enabled !== false;
    if (!out.checkin || typeof out.checkin !== 'object') out.checkin = { enabled: true, intervalMs: 0, lastRunAt: null, lastStatus: 'never', lastError: '' };
    else if (out.checkin.enabled === undefined) out.checkin.enabled = true;
    const phone = this.#phoneOf(out);
    out.displayPhone = phone || '';
    // 所有账号统一以手机号作为显示名（拿不到手机号时回退原账号名）
    out.displayName = phone || out.account || out.accountId || out.id;
    return out;
  }

  listAccounts() {
    // 缺失的凭据不进入接口与界面列表；旧占位记录保留在 state 中，
    // 以便账号恢复后沿用原有优先级、权重与设备覆盖配置。
    return this.state.accounts.filter(account => account.present !== false && getProvider(account.platform)).map(account => this.#decorateAccountRecord(account));
  }

  getAccount(id) {
    const account = this.#findAccount(id);
    return account ? this.#decorateAccountRecord(account) : null;
  }

  #findAccount(id) {
    return this.state.accounts.find(account => account.id === id || account.accountId === id);
  }

  updateAccount(id, patch = {}) {
    const account = this.#findAccount(id);
    if (!account) return null;
    if (patch.enabled !== undefined) account.enabled = Boolean(patch.enabled);
    if (patch.status !== undefined) account.status = String(patch.status).slice(0, 100);
    if (patch.priority !== undefined) account.priority = finiteNumber(patch.priority, account.priority, { min: 0, max: 1000000 });
    if (patch.weight !== undefined) account.weight = finiteNumber(patch.weight, account.weight, { min: 0, max: 1000000 });
    if (patch.upstreamId !== undefined) {
      if (patch.upstreamId !== null && !this.state.upstreams.some(item => item.id === patch.upstreamId)) {
        throw new TypeError('绑定上游不存在');
      }
      account.upstreamId = patch.upstreamId || null;
    }
    if (patch.checkinEnabled !== undefined) {
      account.checkin = { ...account.checkin, enabled: Boolean(patch.checkinEnabled) };
      account.checkinEnabled = account.checkin.enabled;
    }
    if (patch.checkin !== undefined) {
      if (!patch.checkin || typeof patch.checkin !== 'object') throw new TypeError('checkin 必须是对象');
      account.checkin = { ...account.checkin };
      if (patch.checkin.enabled !== undefined) account.checkin.enabled = Boolean(patch.checkin.enabled);
      if (patch.checkin.intervalMs !== undefined) {
        account.checkin.intervalMs = finiteNumber(patch.checkin.intervalMs, 0, { min: 0, max: 365 * 86400000 });
      }
    }
    if (patch.device !== undefined) {
      if (!patch.device || typeof patch.device !== 'object') throw new TypeError('device 必须是对象');
      const next = { ...account.device };
      if (patch.device.mode !== undefined) {
        if (!['derived', 'custom'].includes(patch.device.mode)) throw new TypeError('device.mode 仅支持 derived/custom');
        next.mode = patch.device.mode;
      }
      if (patch.device.machineId !== undefined) {
        next.customMachineId = normalizeHex(patch.device.machineId, 'machineId');
        next.mode = 'custom';
      }
      if (patch.device.sessionId !== undefined) {
        next.customSessionId = normalizeHex(patch.device.sessionId, 'sessionId');
        next.mode = 'custom';
        next.sessionMode = 'custom';
      }
      if (patch.device.machineLength !== undefined) next.machineLength = finiteNumber(patch.device.machineLength, 64, { min: 2, max: 128 });
      if (patch.device.sessionLength !== undefined) next.sessionLength = finiteNumber(patch.device.sessionLength, 64, { min: 2, max: 128 });
      account.device = next;
      this.#applyDevice(account);
    }
    account.updatedAt = nowIso();
    this.#save();
    this.#audit('platform.account.update', account.id);
    return clone(account);
  }

  patchAccount(id, patch) {
    return this.updateAccount(id, patch);
  }

  /** 账号轮换运行态：每个账号记录最近使用时间、成功/失败计数、冷却截止时间。 */
  #rotationState = new Map();

  #persistRotationState() {
    try {
      this.state.accountRotation = Object.fromEntries(
        [...this.#rotationState.entries()].map(([key, st]) => [key, clone(st)])
      );
    } catch { /* 持久化失败不阻塞主流程 */ }
  }

  #restoreRotationState() {
    const saved = this.state.accountRotation;
    if (!saved || typeof saved !== 'object') return;
    for (const [key, st] of Object.entries(saved)) {
      if (st && typeof st === 'object') this.#rotationState.set(key, {
        lastUsedAt: Number(st.lastUsedAt) || 0,
        successCount: Number(st.successCount) || 0,
        failureCount: Number(st.failureCount) || 0,
        consecutiveFailures: Number(st.consecutiveFailures) || 0,
        cooldownUntil: Number(st.cooldownUntil) || 0,
      });
    }
  }

  #rotationKey(account) {
    return `${account.platform}:${account.id}`;
  }

  getRotationState(accountId) {
    const account = this.#findAccount(accountId);
    if (!account) return null;
    const st = this.#rotationState.get(this.#rotationKey(account));
    return st ? clone(st) : null;
  }

  #rotationOf(account) {
    const key = this.#rotationKey(account);
    let st = this.#rotationState.get(key);
    if (!st) {
      st = { lastUsedAt: 0, successCount: 0, failureCount: 0, consecutiveFailures: 0, cooldownUntil: 0 };
      this.#rotationState.set(key, st);
    }
    return st;
  }

  /** 记录一次调度/执行结果；失败达到阈值时进入冷却。 */
  /**
   * 上游账号鉴权失败（401/403）统一处理：失效剔除（healthy=false/status=invalid），
   * 被平台吊销的 refresh token 标记 refreshRevoked；未吊销且可刷新的账号触发一次凭据刷新（限频 60s），
   * 刷新成功后由 reloadAccounts 恢复状态并进入下一次候选池。
   */
  async #handleUpstreamAuthFailure(accountId, status, text = '', code = null) {
    const acc = this.#findAccount(accountId);
    if (!acc) return;
    const revoked = Number(code) === 12153 || /invalid_grant|refresh token revoked|revoked/i.test(String(text || ''));
    acc.healthy = false;
    acc.status = 'invalid';
    acc.lastProbeAt = new Date().toISOString();
    acc.lastProbeError = `鉴权失败 HTTP ${status}`;
    if (revoked) acc.refreshRevoked = true;
    this.#save();
    this.#audit('platform.account.auth_evicted', `${acc.platform}:${acc.account || acc.id}${revoked ? ' revoked' : ''}`);
    if (revoked || acc.refreshable === false) return;
    const now = Date.now();
    if (this._lastAuthRefreshAt && now - this._lastAuthRefreshAt < 60_000) return;
    this._lastAuthRefreshAt = now;
    try {
      if (typeof this.refreshAllCredentials === 'function') {
        await this.refreshAllCredentials({ force: true });
        this.reloadAccounts();
      }
    } catch { /* 刷新失败不影响继续轮换池内其它账号 */ }
  }

  /** 记录 WorkBuddy 免费模型的 24h 配额窗口：成功后从此刻起算 24h01m 做一次最小 token 激活；429 带重置时间则按重置时间排期。 */
  #noteFreeModelWindow(accountId, platform, modelId, binding, resetAtMs) {
    if (String(platform || '').toLowerCase() !== 'workbuddy') return;
    if (Number(binding?.creditMultiplier) !== 0) return;
    const wins = (this.state.freeQuotaWindows && typeof this.state.freeQuotaWindows === 'object') ? this.state.freeQuotaWindows : (this.state.freeQuotaWindows = {});
    const key = `${accountId}|${modelId}`;
    const now = Date.now();
    const w = wins[key] || (wins[key] = { accountId, platform: 'workbuddy', modelId });
    if (resetAtMs && resetAtMs > now) {
      // 已被限流：按上游给的重置时间 + 1 分钟重新激活
      w.nextAt = Number(resetAtMs) + 60_000;
    } else {
      w.startedAt = now;
      w.nextAt = now + 24 * 3600 * 1000 + 60_000;
    }
    w.updatedAt = new Date(now).toISOString();
    this.#save();
  }

  /** 到点的免费模型窗口发一次最小 token 请求以重新开始 24h 计时；纯粹读本地状态做倒计时，不额外消耗 token 查询。 */
  async #freeQuotaTick() {
    const wins = this.state.freeQuotaWindows;
    if (!wins || typeof wins !== 'object') return;
    const now = Date.now();
    for (const [key, w] of Object.entries(wins)) {
      if (!w || !w.nextAt || w.nextAt > now || this._freeQuotaBusy === key) continue;
      this._freeQuotaBusy = key;
      try {
        const acc = this.#findAccount(w.accountId);
        if (!acc) { w.nextAt = now + 3600_000; continue; }
        const vault = readWorkBuddyVaultDocument(this.credDir, acc.accountId || acc.id);
        const salt = readWorkBuddySalt(this.credDir, this.dataDir);
        if (!vault?.doc?.auth?.accessToken || !salt) { w.lastResult = 'no vault/salt'; w.nextAt = now + 600_000; continue; }
        const direct = await chatWithWorkBuddyAccount({
          doc: vault.doc, salt, modelId: w.modelId,
          parsedBody: { model: w.modelId, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1, stream: false },
          timeoutMs: 30000,
        });
        w.lastAttemptAt = new Date(now).toISOString();
        if (direct.ok) {
          w.lastResult = 'ok';
          w.startedAt = now;
          w.nextAt = now + 24 * 3600 * 1000 + 60_000;
          w.activatedCount = (Number(w.activatedCount) || 0) + 1;
        } else {
          w.lastResult = String(direct.error || 'failed').slice(0, 160);
          const resetM = /(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})/.exec(`${direct.error || ''} ${direct.body || ''}`);
          let nextAt = now + 30 * 60 * 1000;
          if (resetM) { const t = Date.parse(resetM[1].replace(' ', 'T') + '+08:00'); if (Number.isFinite(t) && t > now) nextAt = t + 60_000; }
          w.nextAt = nextAt;
        }
        this.#save();
        this.#audit('platform.free_quota.activate', `${acc.platform}:${acc.account || acc.id} ${w.modelId} => ${w.lastResult}`);
      } catch { w.nextAt = now + 30 * 60 * 1000; }
      finally { this._freeQuotaBusy = null; }
    }
  }

  recordAccountRotation(accountId, { ok = true, error = '' } = {}) {
    const account = this.#findAccount(accountId);
    if (!account) return null;
    const st = this.#rotationOf(account);
    st.lastUsedAt = Date.now();
    if (ok) {
      st.successCount += 1;
      st.consecutiveFailures = 0;
      st.cooldownUntil = 0;
    } else {
      st.failureCount += 1;
      st.consecutiveFailures += 1;
      const threshold = Math.max(1, Number(this.state.settings.accountRotationFailureThreshold) || 3);
      if (st.consecutiveFailures >= threshold) {
        st.cooldownUntil = Date.now() + Math.max(0, Number(this.state.settings.accountRotationCooldownMs) || 0);
      }
    }
    this.#persistRotationState();
    this.#save();
    return clone(st);
  }

  /** 重置某账号或全部账号的轮换状态（清除冷却与计数）。 */
  resetAccountRotation(accountId) {
    if (accountId) {
      const account = this.#findAccount(accountId);
      if (!account) return false;
      this.#rotationState.delete(this.#rotationKey(account));
      this.#persistRotationState();
      this.#save();
      return true;
    }
    this.#rotationState.clear();
    this.#persistRotationState();
    this.#save();
    return true;
  }

  listAccountRotation() {
    return [...this.#rotationState.entries()].map(([key, st]) => ({ key, ...clone(st) }));
  }

  // ============ 自定义轮换策略（用户可新增 / 编辑 / 删除，策略 = 名称 + 按序条件列表） ============
  listCustomStrategies() {
    return (Array.isArray(this.state.customStrategies) ? this.state.customStrategies : []).map(x => ({ ...x }));
  }

  #findCustomStrategy(id) {
    return (Array.isArray(this.state.customStrategies) ? this.state.customStrategies : []).find(x => x.id === id) || null;
  }

  /** 把 strategyKey 解析为可用策略：内置 strategy 或自定义策略 id（未知则回退 priority）。 */
  resolveStrategyKey(key) {
    if (ACCOUNT_ROTATION_STRATEGIES.has(key)) return { key, builtin: key, levels: null };
    const cs = this.#findCustomStrategy(String(key || ''));
    if (cs) return { key: cs.id, custom: cs, levels: sanitizePriorityLevels(cs.levels) || [...DEFAULT_PRIORITY_LEVELS] };
    return { key: 'priority', builtin: 'priority', levels: sanitizePriorityLevels(this.state.settings?.accountRotationPriorityLevels) || [...DEFAULT_PRIORITY_LEVELS] };
  }

  /** 校验并规范化自定义策略（名称必填且唯一，条件 1-8 级，字段必须在可用字段内）。 */
  #normalizeCustomStrategy(patch = {}, selfId = null) {
    const name = String(patch.name || '').trim();
    if (!name) throw new TypeError('策略名称不能为空');
    if (name.length > 40) throw new TypeError('策略名称最长 40 个字符');
    const all = Array.isArray(this.state.customStrategies) ? this.state.customStrategies : [];
    if (all.some(x => x.name === name && x.id !== selfId)) throw new TypeError(`已存在同名策略「${name}」`);
    const levels = sanitizePriorityLevels(patch.levels);
    if (!levels || !levels.length) throw new TypeError('自定义策略至少需要一级条件');
    const description = String(patch.description || '').slice(0, 200);
    return { name, description, levels };
  }

  createCustomStrategy(patch = {}) {
    const norm = this.#normalizeCustomStrategy(patch);
    const all = Array.isArray(this.state.customStrategies) ? [...this.state.customStrategies] : [];
    const at = nowIso();
    const item = { id: `cs_${crypto.randomBytes(6).toString('hex')}`, name: norm.name, description: norm.description, levels: norm.levels, createdAt: at, updatedAt: at };
    all.push(item);
    this.state.customStrategies = all;
    this.#save();
    this.#audit('platform.custom_strategy.create', item.id);
    return { ...item };
  }

  updateCustomStrategy(id, patch = {}) {
    const all = Array.isArray(this.state.customStrategies) ? this.state.customStrategies : [];
    const idx = all.findIndex(x => x.id === id);
    if (idx < 0) return null;
    const merged = { name: patch.name !== undefined ? patch.name : all[idx].name, description: patch.description !== undefined ? patch.description : all[idx].description, levels: patch.levels !== undefined ? patch.levels : all[idx].levels };
    const norm = this.#normalizeCustomStrategy(merged, id);
    all[idx] = { ...all[idx], ...norm, updatedAt: nowIso() };
    this.state.customStrategies = all;
    this.#save();
    this.#audit('platform.custom_strategy.update', id);
    return { ...all[idx] };
  }

  deleteCustomStrategy(id) {
    const all = Array.isArray(this.state.customStrategies) ? this.state.customStrategies : [];
    const idx = all.findIndex(x => x.id === id);
    if (idx < 0) return false;
    all.splice(idx, 1);
    this.state.customStrategies = all;
    // 若全局或当前方案正在使用该策略，回退到内置 priority 并清理
    const s = this.state.settings;
    if (s.accountRotationStrategy === id) s.accountRotationStrategy = 'priority';
    for (const p of (this.state.rotationProfiles || [])) if (p.strategy === id) p.strategy = 'priority';
    this.#save();
    this.#audit('platform.custom_strategy.delete', id);
    return true;
  }

  /** 校验 strategy 字段是否为合法策略键（内置或已存在自定义策略）。 */
  isValidStrategyKey(key) {
    return ACCOUNT_ROTATION_STRATEGIES.has(key) || !!this.#findCustomStrategy(key);
  }

  getRotationPriorityFields() {
    return Object.entries(ROTATION_PRIORITY_FIELDS).map(([id, meta]) => ({ id, label: meta.label, hint: meta.hint }));
  }

  // ---------- 多轮换策略方案管理（可保存多套规则并按需切换启用） ----------
  listRotationProfiles() {
    const profiles = Array.isArray(this.state.rotationProfiles) ? this.state.rotationProfiles : [];
    const activeId = String(this.state.activeRotationProfileId || '');
    return profiles.map(p => ({ ...p, active: p.id === activeId }));
  }

  #normalizeProfilePatch(patch = {}) {
    const out = {};
    if (patch.name !== undefined) {
      const name = String(patch.name || '').trim();
      if (!name) throw new TypeError('方案名称不能为空');
      if (name.length > 60) throw new TypeError('方案名称最长 60 个字符');
      out.name = name;
    }
    if (patch.description !== undefined) out.description = String(patch.description || '').slice(0, 200);
    if (patch.strategy !== undefined) {
      if (!this.isValidStrategyKey(patch.strategy)) throw new TypeError('strategy 仅支持 priority/weighted/round-robin/least-recently-used 或已创建的自定义策略 id');
      out.strategy = patch.strategy;
    }
    if (patch.priorityLevels !== undefined) {
      const levels = sanitizePriorityLevels(patch.priorityLevels);
      if (!levels.length) throw new TypeError('多级优先级至少需要一级条件');
      out.priorityLevels = levels;
    }
    if (patch.enabled !== undefined) out.enabled = Boolean(patch.enabled);
    if (patch.cooldownMs !== undefined) out.cooldownMs = finiteNumber(patch.cooldownMs, 1800000, { min: 0, max: 7 * 86400000 });
    if (patch.failureThreshold !== undefined) out.failureThreshold = finiteNumber(patch.failureThreshold, 3, { min: 1, max: 100 });
    if (patch.platformScope !== undefined) {
      const scope = Array.isArray(patch.platformScope) ? patch.platformScope.filter(x => canonicalPlatform(x)) : [];
      out.platformScope = [...new Set(scope.map(x => canonicalPlatform(x)))];
    }
    if (patch.purpose && typeof patch.purpose === 'object') {
      const purpose = {};
      for (const key of ['model', 'checkin', 'search']) if (patch.purpose[key] !== undefined) purpose[key] = Boolean(patch.purpose[key]);
      out.purpose = purpose;
    }
    return out;
  }

  createRotationProfile(patch = {}) {
    const name = String(patch.name || '').trim();
    if (!name) throw new TypeError('方案名称不能为空');
    const profiles = Array.isArray(this.state.rotationProfiles) ? [...this.state.rotationProfiles] : [];
    if (profiles.some(p => p.name === name)) throw new TypeError(`已存在同名方案「${name}」`);
    const norm = this.#normalizeProfilePatch({ ...patch, name });
    const at = nowIso();
    const profile = {
      id: `rot_${crypto.randomBytes(6).toString('hex')}`,
      name: norm.name,
      description: norm.description || '',
      strategy: norm.strategy || 'priority',
      priorityLevels: norm.priorityLevels || [...DEFAULT_PRIORITY_LEVELS],
      enabled: norm.enabled !== false,
      cooldownMs: norm.cooldownMs ?? 1800000,
      failureThreshold: norm.failureThreshold ?? 3,
      platformScope: norm.platformScope || [],
      purpose: norm.purpose || { model: true, checkin: true, search: true },
      createdAt: at, updatedAt: at,
    };
    profiles.push(profile);
    this.state.rotationProfiles = profiles;
    this.#save();
    this.#audit('platform.rotation_profile.create', profile.id);
    return { ...profile, active: this.state.activeRotationProfileId === profile.id };
  }

  updateRotationProfile(id, patch = {}) {
    const profiles = Array.isArray(this.state.rotationProfiles) ? this.state.rotationProfiles : [];
    const profile = profiles.find(p => p.id === id);
    if (!profile) return null;
    const norm = this.#normalizeProfilePatch(patch);
    if (norm.name && norm.name !== profile.name && profiles.some(p => p.id !== id && p.name === norm.name)) {
      throw new TypeError(`已存在同名方案「${norm.name}」`);
    }
    Object.assign(profile, norm, { updatedAt: nowIso() });
    this.#save();
    this.#audit('platform.rotation_profile.update', id);
    return { ...profile, active: this.state.activeRotationProfileId === profile.id };
  }

  deleteRotationProfile(id) {
    const profiles = Array.isArray(this.state.rotationProfiles) ? this.state.rotationProfiles : [];
    const idx = profiles.findIndex(p => p.id === id);
    if (idx < 0) return false;
    profiles.splice(idx, 1);
    this.state.rotationProfiles = profiles;
    if (this.state.activeRotationProfileId === id) this.state.activeRotationProfileId = '';
    this.#save();
    this.#audit('platform.rotation_profile.delete', id);
    return true;
  }

  /** 启用某个策略方案：把方案的规则写入全局轮换设置，并记为当前激活方案。 */
  activateRotationProfile(id) {
    const profiles = Array.isArray(this.state.rotationProfiles) ? this.state.rotationProfiles : [];
    const profile = profiles.find(p => p.id === id);
    if (!profile) return null;
    this.updateAccountRotationSettings({
      enabled: profile.enabled !== false,
      strategy: profile.strategy || 'priority',
      priorityLevels: profile.priorityLevels && profile.priorityLevels.length ? profile.priorityLevels : undefined,
      cooldownMs: profile.cooldownMs,
      failureThreshold: profile.failureThreshold,
    });
    this.state.activeRotationProfileId = id;
    this.#save();
    this.#audit('platform.rotation_profile.activate', id);
    return { ...profile, active: true };
  }

  /** 读取某用途（model/checkin/search）生效的轮换规则：优先用于该用途的方案，否则回退全局设置。 */
  effectiveRotationFor({ platform, purpose = 'model' } = {}) {
    const base = this.getAccountRotationSettings();
    const profiles = Array.isArray(this.state.rotationProfiles) ? this.state.rotationProfiles : [];
    const candidates = profiles.filter(p => p.enabled !== false && p.purpose && p.purpose[purpose] !== false);
    let chosen = null;
    // 优先级：当前激活方案（且适用该用途） > 匹配该平台的方案 > 无平台限制的通用方案
    const activeId = String(this.state.activeRotationProfileId || '');
    if (activeId) chosen = candidates.find(p => p.id === activeId) || null;
    if (!chosen && platform) chosen = candidates.find(p => Array.isArray(p.platformScope) && p.platformScope.includes(platform)) || null;
    if (!chosen) chosen = candidates.find(p => !Array.isArray(p.platformScope) || !p.platformScope.length) || null;
    if (!chosen) return base;
    return {
      enabled: chosen.enabled !== false,
      strategy: this.isValidStrategyKey(chosen.strategy) ? chosen.strategy : base.strategy,
      priorityLevels: sanitizePriorityLevels(chosen.priorityLevels) || base.priorityLevels,
      cooldownMs: Number(chosen.cooldownMs) ?? base.cooldownMs,
      failureThreshold: Number(chosen.failureThreshold) || base.failureThreshold,
      profileId: chosen.id,
    };
  }

  /** 读取账号的积分余额与积分包到期时间（由 server 注入 balanceLookup，读不到返回 null）。 */
  #accountBalanceInfo(account) {
    if (!this.balanceLookup) return null;
    try {
      const rows = this.balanceLookup() || [];
      const hit = rows.find(r => r && r.platform === account.platform
        && ((r.account_id && account.accountId && String(r.account_id) === String(account.accountId))
          || (r.account && account.account && String(r.account) === String(account.account))));
      if (!hit) return null;
      return { balance: Number(hit.balance) || 0, nearestExpiryMs: Number(hit.nearest_expiry_ms) || null };
    } catch { return null; }
  }

  #rotationValue(entry, field) {
    const a = entry.account, st = entry.st, bal = entry.balance || {};
    switch (field) {
      case 'packageExpiry': return bal.nearestExpiryMs || Number.POSITIVE_INFINITY;
      case 'balance': return Number.isFinite(bal.balance) ? bal.balance : 0;
      case 'priority': return Number(a.priority) || 0;
      case 'weight': return Number(a.weight) || 0;
      case 'lastUsedAt': return Number(st.lastUsedAt) || 0;
      case 'tokenExpiry': return Number(a.expiresAtMs) || Number.POSITIVE_INFINITY;
      case 'consecutiveFailures': return Number(st.consecutiveFailures) || 0;
      case 'failureCount': return Number(st.failureCount) || 0;
      case 'successCount': return Number(st.successCount) || 0;
      case 'createdAt': return Date.parse(a.createdAt || '') || 0;
      default: return 0;
    }
  }

  #compareByLevels(a, b, levels) {
    for (const lv of levels) {
      const av = this.#rotationValue(a, lv.field), bv = this.#rotationValue(b, lv.field);
      const an = av === Number.POSITIVE_INFINITY, bn = bv === Number.POSITIVE_INFINITY;
      if (an && bn) continue;
      if (an !== bn) return an ? 1 : -1; // 无数据的始终排最后（无论升降序）
      let cmp;
      if (typeof av === 'string' || typeof bv === 'string') cmp = String(av).localeCompare(String(bv));
      else cmp = av - bv;
      if (cmp !== 0) return lv.direction === 'desc' ? -cmp : cmp;
    }
    return 0;
  }

  // ===================== 账号-模型级冻结 =====================
  /** 冻结键：账号 id + 模型 id（目录条目 id 或平台原始 modelId），同一账号不同模型互不影响。 */
  /** 判断错误是否属于“账号积分/额度耗尽”（需要冻结该账号全部非免费模型）。 */
  #isQuotaExhausted(status, text, code) {
    const t = String(text || '');
    if (Number(code) === 14018) return true; // WorkBuddy 额度已用尽
    if (/余额不足|额度已用尽|额度不足|积分不足|积分已用尽|quota exhausted|insufficient (balance|quota|credits)|credit.*(exhausted|insufficient)/i.test(t)) return true;
    return status === 402;
  }

  #freezeKey(accountId, modelId) { return `${accountId}\u0000${String(modelId || '').toLowerCase()}`; }

  #freezeMap() {
    if (!this.state.accountModelFreeze || typeof this.state.accountModelFreeze !== 'object') this.state.accountModelFreeze = {};
    return this.state.accountModelFreeze;
  }

  /** 当前处于冻结中的该账号-模型记录（未到期才算冻结；到期但尚未探测恢复时仍可被可选地保留）。 */
  getAccountModelFreeze(accountId, modelId) {
    const rec = this.#freezeMap()[this.#freezeKey(accountId, modelId)];
    if (!rec) return null;
    return { ...rec, active: Number(rec.frozenUntil || 0) > Date.now() };
  }

  /** 列出全部冻结（可选只看仍在冻结期内的）。 */
  listAccountModelFreezes({ activeOnly = false } = {}) {
    const now = Date.now();
    const out = [];
    for (const [key, rec] of Object.entries(this.#freezeMap())) {
      const until = Number(rec.frozenUntil || 0);
      const active = until > now;
      if (activeOnly && !active) continue;
      out.push({ key, ...rec, active, remainingMs: Math.max(0, until - now) });
    }
    return out.sort((a, b) => Number(a.frozenUntil || 0) - Number(b.frozenUntil || 0));
  }

  /**
   * 账号-模型可用性目录：每个模型（按平台绑定）逐账号列出「可调用」与「暂时冻结」状态。
   * 供调用方/控制台查看哪些账号的哪些模型当前可用、哪些被冻结及冻结恢复时间。
   */
  listAccountModelAvailability() {
    const cat = this.ensureModelCatalog();
    const accounts = this.state.accounts.filter(a => a.present !== false && a.enabled !== false);
    const now = Date.now();
    const out = [];
    for (const entry of cat.entries) {
      for (const [pkey, binding] of Object.entries(entry.bindings || {})) {
        if (!binding || binding.enabled === false) continue;
        const platform = canonicalPlatform(pkey) || 'WorkBuddy';
        const platAccounts = accounts.filter(a => a.platform === platform);
        if (!platAccounts.length) continue;
        const available = [], frozen = [];
        for (const acc of platAccounts) {
          const rec = this.#freezeMap()[this.#freezeKey(acc.id, binding.modelId)] || this.#freezeMap()[this.#freezeKey(acc.id, entry.id)];
          if (rec && Number(rec.frozenUntil || 0) > now) {
            frozen.push({ accountId: acc.id, account: acc.account, accountIdText: acc.accountId, reason: rec.reason, error: rec.error, frozenAt: rec.frozenAt, frozenUntil: rec.frozenUntil });
          } else available.push({ accountId: acc.id, account: acc.account, accountIdText: acc.accountId });
        }
        out.push({
          id: entry.id, name: entry.name || entry.id, platform: pkey, platformName: platform, modelId: binding.modelId,
          creditMultiplier: Number(binding.creditMultiplier) || 0, isFree: Number(binding.creditMultiplier) === 0,
          exposed: entry.exposed === true,
          accounts: platAccounts.length, availableCount: available.length, frozenCount: frozen.length,
          available, frozen,
        });
      }
    }
    return { updatedAt: nowIso(), lastProbe: this.state.modelProbe || null, entries: out };
  }

  /** 该账号是否有任一模型处于冻结（用于总览统计；不影响其它模型）。 */
  accountHasFrozenModel(accountId) {
    return Object.values(this.#freezeMap()).some(r => r.accountId === accountId && Number(r.frozenUntil || 0) > Date.now());
  }

  /**
   * 冻结「某账号的某模型」：按连续冻结次数指数退避（基础 30 分钟，封顶 24 小时）。
   * reason: 'quota'（积分/额度耗尽→该账号非免费模型全部冻结）/ 'rate_limit'（429 限流）/ 'unavailable' / 'model_not_enabled'
   */
  freezeAccountModel(accountId, modelId, { reason = 'unavailable', error = '', platform = '', frozenUntilMs = null } = {}) {
    if (this.state.settings.accountModelFreezeEnabled === false) return null;
    const account = this.#findAccount(accountId);
    if (!account) return null;
    const map = this.#freezeMap();
    const key = this.#freezeKey(accountId, modelId);
    const prev = map[key];
    const now = Date.now();
    // 同一账号-模型的连续冻结次数：上次冻结记录仍存在（无论是否已到期）即递增，用于指数退避
    const consecutive = prev ? (Number(prev.consecutiveFreezes) || 1) + 1 : 1;
    const base = Math.max(60000, Number(this.state.settings.accountModelCooldownMs) || ACCOUNT_MODEL_FREEZE_DEFAULTS.cooldownMs);
    const max = Math.max(base, Number(this.state.settings.accountModelMaxCooldownMs) || ACCOUNT_MODEL_FREEZE_DEFAULTS.maxCooldownMs);
    const until = frozenUntilMs && frozenUntilMs > now ? frozenUntilMs : now + Math.min(max, base * Math.pow(2, Math.min(consecutive - 1, 8)));
    const rec = {
      accountId, platform: platform || account.platform, account: this.#displayAccountName(account), accountIdText: account.accountId,
      modelId: String(modelId), modelKey: String(modelId).toLowerCase(),
      reason, error: String(error || '').slice(0, 300), consecutiveFreezes: consecutive,
      frozenAt: prev && prev.frozenAt && prev.frozenUntil > now ? prev.frozenAt : nowIso(),
      frozenUntil: until,
    };
    map[key] = rec;
    this.#save();
    this.#audit('platform.account_model.freeze', `${account.platform}:${account.account}:${modelId}:${reason}`);
    return { ...rec, active: true };
  }

  /** 解冻该账号的该模型（恢复可用）。 */
  unfreezeAccountModel(accountId, modelId, { reason = 'recovered' } = {}) {
    const map = this.#freezeMap();
    const key = this.#freezeKey(accountId, modelId);
    if (!map[key]) return false;
    delete map[key];
    this.#save();
    this.#audit('platform.account_model.unfreeze', `${accountId}:${modelId}:${reason}`);
    return true;
  }

  /**
   * 账号积分/额度耗尽：冻结该账号的「所有非免费模型」（倍率 > 0 的模型绑定），
   * 免费模型（倍率 = 0 的绑定）不冻结、仍可用；Trae 账号无免费模型则全部冻结。
   * 返回被冻结的模型 id 列表。
   */
  freezeAccountNonFreeModels(accountId, { error = '', frozenUntilMs = null, reason = 'quota' } = {}) {
    const account = this.#findAccount(accountId);
    if (!account) return [];
    const cat = this.ensureModelCatalog();
    const platformKey = account.platform === 'Trae' ? 'trae' : 'workbuddy';
    const frozen = [];
    for (const entry of cat.entries) {
      const binding = entry.bindings?.[platformKey];
      if (!binding || binding.enabled === false) continue;
      const rate = Number(binding.creditMultiplier);
      const isFree = Number.isFinite(rate) && rate === 0;
      if (isFree) continue; // 免费模型不受账号积分耗尽影响
      // 同时冻结目录 id 与平台原始 modelId，确保按任一名称路由都能挡住
      const ids = new Set([entry.id, binding.modelId].filter(Boolean));
      for (const id of ids) {
        const rec = this.freezeAccountModel(accountId, id, { reason, error, platform: account.platform, frozenUntilMs });
        if (rec) frozen.push(id);
      }
    }
    if (frozen.length) this.#audit('platform.account_models.quota_freeze', `${account.platform}:${account.account}:${frozen.length}`);
    return [...new Set(frozen)];
  }

  /** 解冻该账号的全部模型（例如账号重新充值或手动恢复）。 */
  unfreezeAllAccountModels(accountId, { reason = 'manual' } = {}) {
    const map = this.#freezeMap();
    let removed = 0;
    for (const [key, rec] of Object.entries(map)) {
      if (rec.accountId === accountId) { delete map[key]; removed += 1; }
    }
    if (removed) { this.#save(); this.#audit('platform.account_models.unfreeze_all', `${accountId}:${reason}`); }
    return removed;
  }

  /**
   * 模型转发前检查：该账号该模型是否处于冻结期。冻结期内跳过该账号（换同平台其它账号 /
   * 其它平台 / 其它模型继续），绝不影响同账号的其它模型。
   * 到期后放行一次探测请求：成功→自动解冻；仍失败→按新一次冻结继续。
   */
  isAccountModelFrozen(accountId, modelId) {
    const rec = this.#freezeMap()[this.#freezeKey(accountId, modelId)];
    if (!rec) return null;
    if (Number(rec.frozenUntil || 0) > Date.now()) return rec;
    // 到期：尝试恢复（返回 null，允许本次请求探测；结果由 recordAccountModelOutcome 决定）
    return null;
  }

  /** 记录一次实际调用结果（成功则自动解冻该账号该模型；失败则按类型冻结）。 */
  recordAccountModelOutcome(accountId, modelId, { ok = true, status = 200, error = '', platform = '', quotaExhausted = false } = {}) {
    const account = this.#findAccount(accountId);
    if (!account) return null;
    if (ok === true) {
      this.unfreezeAccountModel(accountId, modelId, { reason: 'recovered' });
      return { ok: true };
    }
    if (quotaExhausted) {
      // 积分/额度耗尽：该账号所有非免费模型全部冻结，免费模型保留
      const list = this.freezeAccountNonFreeModels(accountId, { error, platform: account.platform });
      return { ok: false, frozen: list, scope: 'nonFreeModels' };
    }
    const rateLimited = status === 429;
    const rec = this.freezeAccountModel(accountId, modelId, { reason: rateLimited ? 'rate_limit' : 'unavailable', error, platform: account.platform });
    return { ok: false, frozen: [modelId], scope: 'accountModel', record: rec };
  }

  getAccountRotationSettings() {
    const s = this.state.settings || {};
    return {
      enabled: s.accountRotationEnabled !== false,
      strategy: this.isValidStrategyKey(s.accountRotationStrategy) ? s.accountRotationStrategy : 'priority',
      priorityLevels: sanitizePriorityLevels(s.accountRotationPriorityLevels) || [...DEFAULT_PRIORITY_LEVELS],
      cooldownMs: Number(s.accountRotationCooldownMs) || 0,
      failureThreshold: Number(s.accountRotationFailureThreshold) || 3,
    };
  }

  updateAccountRotationSettings(patch = {}) {
    const next = { ...this.state.settings };
    if (patch.enabled !== undefined) next.accountRotationEnabled = Boolean(patch.enabled);
    if (patch.strategy !== undefined) {
      if (!this.isValidStrategyKey(patch.strategy)) throw new TypeError('strategy 仅支持 priority/weighted/round-robin/least-recently-used 或已创建的自定义策略 id');
      next.accountRotationStrategy = patch.strategy;
    }
    if (patch.cooldownMs !== undefined) next.accountRotationCooldownMs = finiteNumber(patch.cooldownMs, next.accountRotationCooldownMs, { min: 0, max: 7 * 86400000 });
    if (patch.failureThreshold !== undefined) next.accountRotationFailureThreshold = finiteNumber(patch.failureThreshold, next.accountRotationFailureThreshold, { min: 1, max: 100 });
    if (patch.priorityLevels !== undefined) {
      const levels = sanitizePriorityLevels(patch.priorityLevels);
      if (!levels.length) throw new TypeError('多级优先级至少需要一级条件');
      next.accountRotationPriorityLevels = levels;
    }
    this.state.settings = next;
    this.#save();
    this.#audit('platform.account.rotation_settings');
    return this.getAccountRotationSettings();
  }

  /**
   * 选择当前轮到的账号（仅返回决策与候选顺序，不执行平台调用）。
   * 过滤：启用、健康（未处于冷却且未到失败阈值）、凭据存在。
   */
  pickNextAccount({ platform, platforms, platformOrder, purpose = 'checkin', strategyOverride = null } = {}) {
    const settings = this.state.settings || {};
    const platformPool = Array.isArray(platforms) && platforms.length ? new Set(platforms.map(p => canonicalPlatform(p)).filter(Boolean)) : null;
    // 平台顺序仅作为同分兜底：合并多平台账号池后，优先级/最近使用等条件全部相同时按配置的平台顺序排
    const orderList = Array.isArray(platformOrder) && platformOrder.length ? platformOrder.map(p => canonicalPlatform(p)).filter(Boolean) : [];
    const rankOf = (entry) => { const i = orderList.indexOf(canonicalPlatform(entry.account.platform)); return i < 0 ? orderList.length : i; };
    const eff = { ...this.effectiveRotationFor({ platform: platformPool ? [...platformPool][0] : platform, purpose }) };
    // 模型级/显式指定的策略覆盖（优先于全局与方案策略）
    if (strategyOverride && strategyOverride !== 'inherit' && this.isValidStrategyKey(strategyOverride)) eff.strategy = strategyOverride;
    const enabled = eff.enabled !== false;
    const resolved = this.resolveStrategyKey(eff.strategy);
    const strategy = resolved.custom ? 'custom' : resolved.builtin;
    const priorityLevels = resolved.custom
      ? (resolved.levels || [...DEFAULT_PRIORITY_LEVELS])
      : (sanitizePriorityLevels(eff.priorityLevels) || sanitizePriorityLevels(settings.accountRotationPriorityLevels) || [...DEFAULT_PRIORITY_LEVELS]);
    const now = Date.now();
    const all = this.state.accounts.filter(a => a.present !== false && a.enabled !== false
      && (platformPool ? platformPool.has(canonicalPlatform(a.platform)) : (!platform || a.platform === platform)));
    const eligible = [];
    for (const account of all) {
      const st = this.#rotationState.get(this.#rotationKey(account));
      const cooling = st && st.cooldownUntil && st.cooldownUntil > now;
      const healthy = account.healthy !== false && account.present !== false && !cooling;
      if (enabled && !healthy) continue;
      eligible.push({
        account,
        st: st || { lastUsedAt: 0, successCount: 0, failureCount: 0, consecutiveFailures: 0, cooldownUntil: 0 },
        balance: this.#accountBalanceInfo(account),
      });
    }
    if (!eligible.length) return { ok: false, reason: enabled ? '没有可用账号（全部冷却或异常）' : '没有启用账号', strategy, enabled, priorityLevels, profileId: eff.profileId || null, candidates: [] };
    let ordered;
    if (strategy === 'round-robin' || strategy === 'least-recently-used') {
      ordered = [...eligible].sort((a, b) => ((a.st.lastUsedAt || 0) - (b.st.lastUsedAt || 0)) || (rankOf(a) - rankOf(b)));
    } else if (strategy === 'weighted') {
      const total = eligible.reduce((sum, x) => sum + Math.max(0, Number(x.account.weight) || 0), 0);
      if (total <= 0) ordered = eligible;
      else {
        let cursor = Math.random() * total;
        ordered = [];
        const pool = [...eligible];
        while (pool.length) {
          let idx = 0;
          for (let i = 0; i < pool.length; i++) {
            cursor -= Math.max(0, Number(pool[i].account.weight) || 0);
            if (cursor < 0) { idx = i; break; }
          }
          ordered.push(pool.splice(idx, 1)[0]);
          if (!pool.length) break;
          const remain = pool.reduce((s, x) => s + Math.max(0, Number(x.account.weight) || 0), 0);
          cursor = Math.random() * Math.max(remain, 1);
        }
      }
    } else {
      // 多级优先级 / 自定义策略：按配置的层级顺序逐级比较（默认 priority 升序 → 最久未用 → 加入时间）。
      ordered = [...eligible].sort((a, b) => (this.#compareByLevels(a, b, priorityLevels) || (rankOf(a) - rankOf(b))));
    }
    const chosen = ordered[0];
    return {
      ok: true, strategy, enabled,
      selected: chosen.account.id,
      account: { id: chosen.account.id, account: chosen.account.account, platform: chosen.account.platform, priority: chosen.account.priority, weight: chosen.account.weight },
      state: clone(chosen.st),
      priorityLevels, profileId: eff.profileId || null,
      candidates: ordered.map(x => ({ id: x.account.id, platform: x.account.platform, account: x.account.account, priority: x.account.priority, weight: x.account.weight, lastUsedAt: x.st.lastUsedAt || 0, consecutiveFailures: x.st.consecutiveFailures || 0, cooldownUntil: x.st.cooldownUntil || 0, balance: x.balance ? x.balance.balance : null, nearestExpiryMs: x.balance ? x.balance.nearestExpiryMs : null })),
      strategyKey: eff.strategy, customStrategyId: resolved.custom ? resolved.key : null,
    };
  }

  /** 在真正执行签到/刷新等账号动作后自动记录轮换结果。 */
  noteAccountResult(accountId, ok, error = '') {
    return this.recordAccountRotation(accountId, { ok, error });
  }

  rotateAccountSession(id) {
    const account = this.#findAccount(id);
    if (!account) return null;
    account.device = {
      ...account.device,
      customSessionId: undefined,
      mode: account.device.mode === 'custom' && account.device.customMachineId ? 'custom' : 'derived',
      sessionMode: 'rotate',
      sessionSeed: crypto.randomBytes(32).toString('hex'),
      generation: (account.device.generation || 0) + 1,
    };
    this.#applyDevice(account);
    account.updatedAt = nowIso();
    this.#save();
    this.#audit('platform.account.rotate_session', account.id);
    return clone(account);
  }

  rotateSession(id) {
    return this.rotateAccountSession(id);
  }

  /** WorkBuddy 直连模式状态：开关、设备盐、各账号 vault 凭据可用性、免费模型清单。 */
  getWorkBuddyDirectStatus() {
    const salt = readWorkBuddySalt(this.credDir, this.dataDir);
    const accounts = this.state.accounts.filter(a => a.platform === 'WorkBuddy' && a.present !== false).map(a => {
      const vault = readWorkBuddyVaultDocument(this.credDir, a.accountId);
      const token = vault?.doc?.auth?.accessToken || '';
      const expRaw = Number(vault?.doc?.auth?.expiresAt || 0);
      const expMs = expRaw ? (expRaw < 1e12 ? expRaw * 1000 : expRaw) : 0;
      return {
        id: a.id, account: a.account, accountId: a.accountId, enabled: a.enabled !== false,
        hasVault: Boolean(vault), hasToken: Boolean(token), tokenExpiresAtMs: expMs || null,
        tokenExpired: Boolean(expMs && expMs < Date.now()),
        file: vault ? path.basename(vault.file) : null,
      };
    });
    const freeModels = this.ensureModelCatalog().entries
      .filter(e => e.bindings?.workbuddy && Number(e.bindings.workbuddy.creditMultiplier) === 0)
      .map(e => ({ id: e.id, nativeId: e.bindings.workbuddy.modelId, name: e.name, exposed: e.exposed === true, creditMultiplier: 0 }));
    return {
      enabled: this.state.settings.workbuddyDirectEnabled === true,
      scope: this.state.settings.workbuddyDirectScope === 'all' ? 'all' : 'free',
      saltAvailable: Boolean(salt),
      accounts,
      accountsReady: accounts.filter(a => a.hasToken && !a.tokenExpired && a.enabled).length,
      freeModels,
    };
  }

  /** 用指定（或第一个可用）WorkBuddy 账号直连测试免费模型；只用于连通性验证。 */
  async testWorkBuddyDirect({ accountId, modelId = 'hy4flash-free', prompt = '只回复两个字：收到' } = {}) {
    const salt = readWorkBuddySalt(this.credDir, this.dataDir);
    const candidates = this.state.accounts.filter(a => a.platform === 'WorkBuddy' && a.present !== false && a.enabled !== false
      && (!accountId || a.id === accountId || a.accountId === accountId));
    const started = Date.now();
    const results = [];
    for (const account of candidates.slice(0, accountId ? 1 : 3)) {
      const vault = readWorkBuddyVaultDocument(this.credDir, account.accountId);
      if (!vault) { results.push({ account: account.account, ok: false, error: '找不到 vault 凭据' }); continue; }
      const res = await chatWithWorkBuddyAccount({
        doc: vault.doc, salt, modelId, parsedBody: { messages: [{ role: 'user', content: prompt }], max_tokens: 64 }, timeoutMs: 30000,
      });
      results.push(res.ok
        ? { account: account.account, ok: true, status: 200, content: res.json.choices[0].message.content, usage: res.json.usage, latencyMs: Date.now() - started }
        : { account: account.account, ok: false, status: res.status, error: res.error });
    }
    return { ok: results.some(r => r.ok), modelId, results };
  }

  getSettings() {
    return clone(this.state.settings);
  }

  updateSettings(patch = {}) {
    const next = { ...this.state.settings };
    for (const key of ['checkinEnabled', 'refreshEnabled', 'gatewayEnabled', 'checkinOwnerAcknowledged', 'refreshOwnerAcknowledged']) {
      if (patch[key] !== undefined) next[key] = Boolean(patch[key]);
    }
    for (const key of ['checkinIntervalMs', 'refreshIntervalMs']) {
      if (patch[key] !== undefined) next[key] = finiteNumber(patch[key], next[key], { min: 10, max: 365 * 86400000 });
    }
    if (patch.refreshAheadMs !== undefined) next.refreshAheadMs = finiteNumber(patch.refreshAheadMs, next.refreshAheadMs, { min: 60000, max: 365 * 86400000 });
    if (patch.defaultStrategy !== undefined) {
      if (!STRATEGIES.has(patch.defaultStrategy)) throw new TypeError('defaultStrategy 仅支持 priority/weighted/round-robin');
      next.defaultStrategy = patch.defaultStrategy;
    }
    if (patch.accountRotationEnabled !== undefined) next.accountRotationEnabled = Boolean(patch.accountRotationEnabled);
    if (patch.accountRotationStrategy !== undefined) {
      if (!this.isValidStrategyKey(patch.accountRotationStrategy)) throw new TypeError('accountRotationStrategy 仅支持 priority/weighted/round-robin/least-recently-used 或已创建的自定义策略 id');
      next.accountRotationStrategy = patch.accountRotationStrategy;
    }
    if (patch.accountRotationCooldownMs !== undefined) next.accountRotationCooldownMs = finiteNumber(patch.accountRotationCooldownMs, next.accountRotationCooldownMs, { min: 0, max: 7 * 86400000 });
    if (patch.accountRotationFailureThreshold !== undefined) next.accountRotationFailureThreshold = finiteNumber(patch.accountRotationFailureThreshold, next.accountRotationFailureThreshold, { min: 1, max: 100 });
    if (patch.workbuddyDirectEnabled !== undefined) next.workbuddyDirectEnabled = Boolean(patch.workbuddyDirectEnabled);
    if (patch.traeDirectEnabled !== undefined) next.traeDirectEnabled = Boolean(patch.traeDirectEnabled);
    if (patch.workbuddyDirectScope !== undefined) {
      if (!['free', 'all'].includes(patch.workbuddyDirectScope)) throw new TypeError('workbuddyDirectScope 仅支持 free/all');
      next.workbuddyDirectScope = patch.workbuddyDirectScope;
    }
    for (const key of ['autoModesEnabled', 'autoModeFreeEnabled', 'autoModeSpeedEnabled', 'autoModePerformanceEnabled']) {
      if (patch[key] !== undefined) next[key] = Boolean(patch[key]);
    }
    if (patch.autoModeMaxAttempts !== undefined) next.autoModeMaxAttempts = finiteNumber(patch.autoModeMaxAttempts, next.autoModeMaxAttempts, { min: 1, max: 50 });
    if (patch.webSearchEnabled !== undefined) next.webSearchEnabled = Boolean(patch.webSearchEnabled);
    if (patch.webSearchDefaultLimit !== undefined) next.webSearchDefaultLimit = finiteNumber(patch.webSearchDefaultLimit, next.webSearchDefaultLimit, { min: 1, max: 20 });
    if (patch.webSearchDefaultAgentic !== undefined) next.webSearchDefaultAgentic = Boolean(patch.webSearchDefaultAgentic);
    if (patch.rateRefreshEnabled !== undefined) next.rateRefreshEnabled = Boolean(patch.rateRefreshEnabled);
    if (patch.rateRefreshIntervalMs !== undefined) next.rateRefreshIntervalMs = finiteNumber(patch.rateRefreshIntervalMs, next.rateRefreshIntervalMs, { min: 60000, max: 7 * 86400000 });
    if (patch.modelProbeEnabled !== undefined) next.modelProbeEnabled = Boolean(patch.modelProbeEnabled);
    if (patch.modelProbeIntervalMs !== undefined) next.modelProbeIntervalMs = finiteNumber(patch.modelProbeIntervalMs, next.modelProbeIntervalMs, { min: 60000, max: 7 * 86400000 });
    if (patch.accountModelFreezeEnabled !== undefined) next.accountModelFreezeEnabled = Boolean(patch.accountModelFreezeEnabled);
    if (patch.accountModelCooldownMs !== undefined) next.accountModelCooldownMs = finiteNumber(patch.accountModelCooldownMs, next.accountModelCooldownMs, { min: 60000, max: 7 * 86400000 });
    if (patch.accountModelMaxCooldownMs !== undefined) next.accountModelMaxCooldownMs = finiteNumber(patch.accountModelMaxCooldownMs, next.accountModelMaxCooldownMs, { min: 60000, max: 7 * 86400000 });
    if (patch.publicBaseUrl !== undefined) {
      next.publicBaseUrl = patch.publicBaseUrl ? validateBaseUrl(patch.publicBaseUrl) : '';
    }
    if (patch.allowedOrigins !== undefined) {
      if (!Array.isArray(patch.allowedOrigins)) throw new TypeError('allowedOrigins 必须是数组');
      next.allowedOrigins = [...new Set(patch.allowedOrigins.map(String))];
    }
    this.state.settings = next;
    if (next.checkinEnabled && !this.state.settings.checkinOwnerAcknowledged) {
      this.state.settings.checkinEnabled = false;
      this.#save();
      throw new TypeError('启用自动签到前须停止其它同账号签到任务，并在设置中确认本服务为唯一签到写入者');
    }
    if (next.refreshEnabled && !this.state.settings.refreshOwnerAcknowledged) {
      this.state.settings.refreshEnabled = false;
      this.#save();
      throw new TypeError('启用自动刷新前须确认本服务为唯一刷新写入者');
    }
    this.#save();
    if (this.started) {
      this.stop();
      this.start();
    }
    this.#audit('platform.settings.update');    return this.getSettings();
  }

  createVirtualKey({ name = 'relay', scopes = ['relay'], rateLimit = 0, budgetTokens = 0, owner = null } = {}) {
    const secret = `cp_${crypto.randomBytes(24).toString('hex')}`;
    const at = nowIso();
    const normalizedScopes = Array.isArray(scopes) ? [...new Set(scopes.map(String))] : ['relay'];
    const key = {
      id: `key_${crypto.randomBytes(12).toString('hex')}`,
      name: String(name).slice(0, 100),
      prefix: secret.slice(0, 11),
      hash: sha256(secret),
      scopes: normalizedScopes,
      enabled: true,
      revokedAt: null,
      rateLimit: finiteNumber(rateLimit, 0, { min: 0, max: 100000000 }),
      budgetTokens: finiteNumber(budgetTokens, 0, { min: 0, max: Number.MAX_SAFE_INTEGER }),
      usedTokens: 0,
      owner: owner ? String(owner).slice(0, 64) : null,
      windowStartedAt: Date.now(),
      windowCount: 0,
      createdAt: at,
      lastUsedAt: null,
    };
    this.state.virtualKeys.push(key);
    this.#save();
    this.#audit('platform.key.create', key.id);
    return { ...publicKey(key), secret };
  }

  createRelayKey(options) {
    return this.createVirtualKey(options);
  }

  /** 历史无归属 API Key 划归到指定账号（系统升级时只有管理员一个账号）。 */
  assignOwnerlessKeys(owner) {
    let n = 0;
    for (const k of this.state.virtualKeys) if (!k.owner) { k.owner = owner; n += 1; }
    if (n) this.#save();
    return n;
  }

  listVirtualKeys() {
    return this.state.virtualKeys.map(publicKey);
  }

  listRelayKeys() {
    return this.listVirtualKeys();
  }

  authenticateRelay(secret) {
    if (typeof secret !== 'string' || !secret.startsWith('cp_')) return null;
    const digest = Buffer.from(sha256(secret), 'hex');
    for (const key of this.state.virtualKeys) {
      const expected = Buffer.from(key.hash, 'hex');
      if (digest.length === expected.length && crypto.timingSafeEqual(digest, expected)) {
        if (key.enabled === false || key.revokedAt) return null;
        return publicKey(key);
      }
    }
    return null;
  }

  /** 冻结一把虚拟 Key：立即失效但保留记录，可通过 restoreVirtualKey 恢复。 */
  revokeVirtualKey(id) {
    const key = this.state.virtualKeys.find(item => item.id === id);
    if (!key) return false;
    key.enabled = false;
    key.revokedAt = key.revokedAt || nowIso();
    this.#save();
    this.#audit('platform.key.freeze', id);
    return true;
  }

  revokeRelayKey(id) {
    return this.revokeVirtualKey(id);
  }

  /** 恢复一把被冻结的虚拟 Key：重新启用并清除冻结时间。未冻结时返回 true（幂等）。 */
  restoreVirtualKey(id) {
    const key = this.state.virtualKeys.find(item => item.id === id);
    if (!key) return false;
    key.enabled = true;
    delete key.revokedAt;
    key.restoredAt = nowIso();
    this.#save();
    this.#audit('platform.key.restore', id);
    return true;
  }

  /** 永久删除一把虚拟 Key（已吊销或不再需要的历史密钥），从持久化列表移除。 */
  deleteVirtualKey(id) {
    const index = this.state.virtualKeys.findIndex(item => item.id === id);
    if (index < 0) return false;
    this.state.virtualKeys.splice(index, 1);
    this.#save();
    this.#audit('platform.key.delete', id);
    return true;
  }

  #resolveRelayKey(identity, req) {
    let candidate = identity;
    if (candidate && typeof candidate === 'object' && candidate.key) candidate = candidate.key;
    if (!candidate && req?.headers?.authorization) candidate = req.headers.authorization.replace(/^Bearer\s+/i, '');
    if (!candidate && req?.headers?.['x-api-key']) candidate = req.headers['x-api-key'];
    if (typeof candidate === 'string') return this.authenticateRelay(candidate);
    const id = candidate?.id || candidate?.keyId;
    if (!id) return null;
    const stored = this.state.virtualKeys.find(key => key.id === id);
    if (!stored || stored.enabled === false || stored.revokedAt) return null;
    return publicKey(stored);
  }

  #consumeRateAndCheckBudget(key, context = null) {
    const stored = this.state.virtualKeys.find(item => item.id === key.id);
    if (!stored || stored.enabled === false || stored.revokedAt) throw new RelayError(401, '虚拟密钥无效', 'invalid_key');
    if (stored.owner && this.userHooks && typeof this.userHooks.check === 'function') {
      const chk = this.userHooks.check(stored.owner);
      if (chk && chk.ok === false) throw new RelayError(402, chk.error || '用户积分不足，请联系管理员充值', 'user_credits_exhausted');
    }
    if (stored.budgetTokens > 0 && stored.usedTokens >= stored.budgetTokens) {
      throw new RelayError(429, '虚拟密钥 token 预算已耗尽', 'budget_exceeded');
    }
    const now = Date.now();
    if (!stored.windowStartedAt || now - stored.windowStartedAt >= 60000) {
      stored.windowStartedAt = now;
      stored.windowCount = 0;
    }
    if (stored.rateLimit > 0 && stored.windowCount >= stored.rateLimit) {
      throw new RelayError(429, '虚拟密钥超过每分钟速率限制', 'rate_limited');
    }
    stored.windowCount += 1;
    stored.lastUsedAt = nowIso();
    // 预扣费 hold：在所有前置校验之后创建，避免预算/限流失败时遗留未退款的预扣
    if (stored.owner && this.userHooks && typeof this.userHooks.preConsume === 'function') {
      const pre = this.userHooks.preConsume(stored.owner, { keyId: stored.id, model: context?.model || null });
      if (pre && pre.ok === false) throw new RelayError(402, pre.error || '预扣费失败', 'user_credits_exhausted');
      if (context) context.reservationId = pre?.reservationId || null;
    }
    this.#save();
  }

  #chargeTokens(keyId, usage, context = null) {
    const key = this.state.virtualKeys.find(item => item.id === keyId);
    if (!key) return 0;
    const tokens = Math.max(0, Number(usage?.input) || 0) + Math.max(0, Number(usage?.output) || 0);
    key.usedTokens = (key.usedTokens || 0) + tokens;
    // 系统积分按上游实际扣费 1:1 扣减：优先 usage.credit（上游返回的积分）；
    // 上游未返回积分时落 0，待采集器回填后由 reconcileCredits 按上游账单 1:1 补扣。
    const creditCost = Number(usage?.credit);
    const cost = Number.isFinite(creditCost) && creditCost > 0 && creditCost <= 1e9
      ? Math.round(creditCost * 10000) / 10000 : 0;
    key.usedCredits = Math.round(((Number(key.usedCredits) || 0) + cost) * 10000) / 10000;
    if (key.owner && context?.reservationId && this.userHooks && typeof this.userHooks.settle === 'function') {
      // 结算：预扣 hold 已先扣，settle 按实际 cost 多退少补（差额结算/退款）
      try { this.userHooks.settle(key.owner, cost, { keyId: key.id, tokens, credit: cost, reservationId: context.reservationId }); } catch { /* ignore */ }
    } else if (cost > 0 && key.owner && this.userHooks && typeof this.userHooks.charge === 'function') {
      try { this.userHooks.charge(key.owner, cost, { keyId: key.id, tokens, credit: cost }); } catch { /* 扣费失败不破坏响应 */ }
    }
    this.#save();
    return cost;
  }

  #recordRequest(context, values = {}) {
    context.attempted = true;
    // 账号信息：优先取显式传入，其次取 context.accountId/accountName（转发成功/失败时由各分支写入）
    const accountId = values.accountId ?? context.accountId ?? null;
    let accountName = values.accountName ?? context.accountName ?? null;
    if (accountName === undefined || accountName === null || accountName === '') {
      // 兜底：由账号 id 反查账号显示名（手机号优先），便于控制台「上游 / 账号」列直接可读
      try {
        if (accountId) {
          const account = this.#findAccount(String(accountId));
          accountName = account ? this.#displayAccountName(account) : null;
        }
      } catch { accountName = null; }
    }
    this.db.prepare(`
      INSERT INTO requests
      (key_id, provider, model, status, latency_ms, input_tokens, output_tokens,
       upstream_id, account_id, account_name, owner, path, error, created_at,
       upstream_model, cache_read, cache_write, credit, charged)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      context.keyId || null,
      values.provider ?? context.provider ?? null,
      values.model ?? context.model ?? null,
      Number(values.status ?? 0),
      Math.max(0, Math.round(values.latencyMs ?? 0)),
      Math.max(0, Number(values.inputTokens || 0)),
      Math.max(0, Number(values.outputTokens || 0)),
      values.upstreamId || null,
      accountId ? String(accountId) : null,
      accountName ? String(accountName) : null,
      context.owner ? String(context.owner) : null,
      context.path || null,
      values.error ? String(values.error).slice(0, 300) : null,
      nowIso(),
      values.upstreamModel ?? null,
      Math.max(0, Number(values.cacheRead || 0)),
      Math.max(0, Number(values.cacheWrite || 0)),
      Math.max(0, Number(values.credit || 0)),
      values.charged === true || Number(values.charged) === 1 ? 1 : 0,
    );
  }

  /**
   * 按上游账单 1:1 回填并扣减系统积分：
   * 采集器拿到的 usage 行（platform/account/session/credit）里，session 等于请求记录里的 upstream_id
   * （WorkBuddy 的 SSE id 即计费 requestId）。命中未结算的 requests 行时补记 credit 并按 1:1 扣用户积分。
   */
  reconcileCredits(rows = []) {
    let settled = 0;
    for (const r of rows) {
      if (!r || !r.session || !(Number(r.credit) > 0)) continue;
      let req;
      try {
        req = this.db.prepare(`SELECT id, key_id, owner, credit, charged FROM requests
          WHERE upstream_id = ? AND charged = 0 AND owner IS NOT NULL LIMIT 1`).get(String(r.session));
      } catch { req = null; }
      if (!req) continue;
      const credit = Math.round(Number(r.credit) * 10000) / 10000;
      try {
        this.db.prepare('UPDATE requests SET credit = ?, charged = 1 WHERE id = ?').run(credit, req.id);
      } catch { continue; }
      const key = this.state.virtualKeys.find(k => k.id === req.key_id);
      if (key) key.usedCredits = Math.round(((Number(key.usedCredits) || 0) + credit) * 10000) / 10000;
      if (this.userHooks && typeof this.userHooks.charge === 'function' && req.owner) {
        try { this.userHooks.charge(req.owner, credit, { keyId: req.key_id, credit, requestId: req.id, source: 'billing-reconcile' }); } catch { /* ignore */ }
      }
      if (key) this.#save();
      settled += 1;
    }
    return settled;
  }

  #eligibleUpstreams(model, excluded) {
    return this.state.upstreams.filter(upstream =>
      upstream.enabled !== false && upstream.status === 'healthy' && !excluded.has(upstream.id)
      && (!model || !upstream.models?.length || upstream.models.includes(model)));
  }

  #pickUpstream(model, excluded, strategy) {
    const candidates = this.#eligibleUpstreams(model, excluded);
    if (!candidates.length) return null;
    if (strategy === 'weighted') {
      const total = candidates.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
      if (total <= 0) return candidates[Math.floor(Math.random() * candidates.length)];
      let cursor = Math.random() * total;
      for (const item of candidates) {
        cursor -= Math.max(0, item.weight);
        if (cursor < 0) return item;
      }
      return candidates.at(-1);
    }
    candidates.sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt));
    if (strategy === 'round-robin') {
      const picked = candidates[this.rrCursor % candidates.length];
      this.rrCursor = (this.rrCursor + 1) % Math.max(candidates.length, 1);
      return picked;
    }
    return candidates[0];
  }

  #markUpstream(upstream, healthy, error = '', latencyMs = null) {
    upstream.status = healthy ? 'healthy' : 'unhealthy';
    upstream.lastCheckedAt = nowIso();
    upstream.lastError = healthy ? '' : String(error).slice(0, 300);
    if (latencyMs !== null) upstream.latencyMs = latencyMs;
    this.#save();
  }

  #shouldFailover(status) {
    return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
  }

  /** 把 OpenAI 形状的 SSE 上游响应转换为 Anthropic Messages SSE。 */
  async #writeAnthropicUpstream(response, res, modelId) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const writer = createAnthropicStreamWriter(modelId);
    let pending = '';
    const decoder = new TextDecoder();
    let outChars = 0;
    const consume = (line) => {
      const t = line.trim();
      if (!t.startsWith('data:')) return;
      const payload = t.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      try {
        const chunk = JSON.parse(payload); sanitizeChatChunk(chunk);
        const d = chunk?.choices?.[0]?.delta || {};
        if (typeof d.content === 'string') outChars += d.content.length;
        if (typeof d.reasoning_content === 'string') outChars += d.reasoning_content.length;
        writer.pushChunk(chunk);
      } catch { /* 忽略非 JSON 行 */ }
      const out = writer.flush();
      if (out) res.write(out);
    };
    for await (const chunk of response.body) {
      pending += decoder.decode(Buffer.from(chunk), { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      for (const line of lines) consume(line);
    }
    pending += decoder.decode();
    for (const line of pending.split(/\r?\n/)) consume(line);
    // 若上游未发任何 chunk，仍要发 message_start / message_delta / message_stop
    const final = writer.finish();
    if (final) res.write(final);
    res.end();
    const u = writer.usage;
    let input = Number(u.input || 0), output = Number(u.output || 0);
    // 上游未回传 usage 时按输出字符数兜底，保证 Anthropic 流式路径也有 token 统计
    if (!input && !output && outChars) { input = 1; output = Math.max(1, Math.ceil(outChars / 3)); }
    return { input, output };
  }

  async #writeUpstreamResponse(response, res, body, streaming, publicModel) {
    if (streaming) {
      res.writeHead(response.status, responseHeaders(response.headers, true));
      let usage = { input: 0, output: 0 };
      let outChars = 0;
      let pending = '';
      const decoder = new TextDecoder();
      const flushLine = async (rawLine) => {
        const line = rawLine.replace(/\r$/, '');
        let out = rawLine + '\n';
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (data === '[DONE]') out = 'data: [DONE]\n\n';
          else if (data.startsWith('{')) {
            try {
              const obj = JSON.parse(data);
              const next = extractUsage(obj);
              if (next.input || next.output) usage = next;
              const dlt = obj?.choices?.[0]?.delta || obj?.delta || {};
              if (typeof dlt.content === 'string') outChars += dlt.content.length;
              if (typeof dlt.reasoning_content === 'string') outChars += dlt.reasoning_content.length;
              if (typeof obj?.response?.output_text === 'string') outChars = Math.max(outChars, obj.response.output_text.length);
              let changed = sanitizeChatChunk(obj);
              if (publicModel && obj && typeof obj === 'object' && obj.model !== undefined && obj.model !== publicModel) { obj.model = publicModel; changed = true; }
              if (changed) out = 'data: ' + JSON.stringify(obj) + '\n\n';
            } catch { /* 非 JSON 的 SSE 数据原样转发 */ }
          }
        }
        if (!res.write(out)) await once(res, 'drain');
      };
      for await (const chunk of response.body) {
        pending += decoder.decode(Buffer.from(chunk), { stream: true });
        let idx;
        while ((idx = pending.indexOf('\n')) >= 0) {
          const rawLine = pending.slice(0, idx);
          pending = pending.slice(idx + 1);
          await flushLine(rawLine);
        }
      }
      pending += decoder.decode();
      if (pending) await flushLine(pending);
      res.end();
      // 上游未回传 usage 时按请求体与输出文本长度兜底估算，保证所有路由请求都有 token 统计
      if (!usage.input && !usage.output) {
        usage = { input: estimateInputTokens(body), output: estimateTokensFromLength(outChars), estimated: true };
      } else {
        if (!usage.input) usage.input = estimateInputTokens(body);
        if (!usage.output && outChars) usage.output = estimateTokensFromLength(outChars);
      }
      return usage;
    }
    const rawData = Buffer.from(await response.arrayBuffer());
    let outData = rawData;
    try {
      const obj = JSON.parse(rawData.toString('utf8'));
      if (sanitizeChatCompletionJson(obj)) outData = Buffer.from(JSON.stringify(obj));
    } catch { /* 非 JSON 原样转发 */ }
    const headers = responseHeaders(response.headers, false);
    headers['content-length'] = outData.length;
    delete headers['content-encoding'];
    res.writeHead(response.status, headers);
    res.end(outData);
    let parsedUsage = { input: 0, output: 0 };
    try { parsedUsage = extractUsage(JSON.parse(outData.toString('utf8'))); } catch { /* 非 JSON */ }
    if (!parsedUsage.input && !parsedUsage.output) {
      parsedUsage = { input: estimateInputTokens(body), output: estimateTokensFromLength(outData.length), estimated: true };
    } else {
      if (!parsedUsage.input) parsedUsage.input = estimateInputTokens(body);
      if (!parsedUsage.output) parsedUsage.output = estimateTokensFromLength(outData.length);
    }
    return parsedUsage;
  }

  // ===================== 统一模型调度：合并模型 → 平台 → 账号轮换 =====================
  #findCatalogEntry(modelId) {
    if (!modelId) return null;
    const cat = this.ensureModelCatalog();
    const lower = String(modelId).toLowerCase();
    return cat.entries.find(e => e.id.toLowerCase() === lower || (e.customName && String(e.customName).toLowerCase() === lower)) || null;
  }

  #recordModelRuntime(modelId, ok, { platform = '', error = '' } = {}) {
    const rt = this.#modelRuntimeOf(modelId);
    const now = Date.now();
    rt.requestCount += 1;
    rt.lastAttemptAt = now;
    if (platform) rt.lastPlatform = platform;
    if (ok) {
      rt.successCount += 1;
      rt.lastSuccessAt = now;
      rt.consecutiveFailures = 0;
      rt.cooldownUntil = 0;
      rt.lastError = '';
    } else {
      rt.failureCount += 1;
      rt.consecutiveFailures += 1;
      rt.lastError = String(error || '').slice(0, 300);
      const threshold = Math.max(1, Number(this.state.settings.accountRotationFailureThreshold) || 3);
      if (rt.consecutiveFailures >= threshold) {
        rt.cooldownUntil = now + Math.max(0, Number(this.state.settings.accountRotationCooldownMs) || 0);
      }
    }
    return rt;
  }

  /**
   * 对外（/v1/* 虚拟 Key 调用方）的错误响应体：
   * 只给「模型/调用方视角」的稳定错误码与可读信息，不携带任何内部调度细节
   * （尝试记录 attempts、账号名/账号 ID、平台归属、冷却与轮换状态、管理端自救建议）。
   * 这些细节只保留在服务端日志（getGatewayLogs）与管理端审计里。
   */
  #relayErrorBody(error) {
    const internalCode = error.code || 'relay_error';
    // 对外只暴露中性错误码：模型在所有平台/账号都不可用时，调用方只需知道「模型暂不可用」；
    // 账号池、平台轮换、冷却等内部状态不进入对外响应。
    const PUBLIC_CODE = {
      all_accounts_exhausted: 'model_unavailable',
      auto_mode_exhausted: 'model_unavailable',
      model_not_enabled: 'model_unavailable',
      model_not_available: 'model_unavailable',
      no_healthy_upstream: 'model_unavailable',
    };
    const code = PUBLIC_CODE[internalCode] || internalCode;
    const body = { message: safeError(error), type: code, code };
    // 参数级错误（例如思考等级不被该模型支持）的 details 只包含模型能力说明，属于调用方可据以修正请求的公开信息；
    // 其它错误（尤其模型全平台耗尽）的 details 含账号/平台/尝试记录等内部轮换信息，一律不对外。
    if (internalCode === 'invalid_reasoning_effort' && error.details && typeof error.details === 'object') {
      const { model, requested, supported_efforts, default_effort, allow_off } = error.details;
      body.details = { model, requested, supported_efforts, default_effort, allow_off };
    }
    // 模型名写错/未暴露：调用方需要知道当前可用的模型清单才能改正请求（公开目录，不含任何账号信息）
    if (internalCode === 'model_not_found' && error.details && Array.isArray(error.details.exposed)) {
      body.details = { model: error.details.model, exposed: error.details.exposed };
    }
    return body;
  }

  /** 统一模型请求：按目录条目的轮换策略在平台与账号之间调度。 */
  /** 三档自动模式入口：按规则生成候选模型链，逐个尝试；全部失败返回明确错误与自救方式。 */
  /** 判断请求体是否携带图片输入（Chat/Responses/Anthropic 转换后的 image_url / input_image / image 块）。 */
  #requestHasImage(body) {
    if (!body || typeof body !== 'object') return false;
    const hasIn = (content) => {
      if (!Array.isArray(content)) return false;
      return content.some(part => {
        if (!part || typeof part !== 'object') return false;
        const t = String(part.type || '');
        if (t === 'image_url' || t === 'input_image' || t === 'image') return true;
        if (part.image_url || part.image || part.source?.data || part.source?.url) return true;
        return false;
      });
    };
    if (Array.isArray(body.messages) && body.messages.some(m => m && hasIn(m.content))) return true;
    if (Array.isArray(body.input)) {
      if (body.input.some(item => item && typeof item === 'object' && (hasIn(item.content) || hasIn(item)))) return true;
    }
    return false;
  }

  /** 目录条目是否至少有一个启用绑定声明支持图片输入。 */
  #entrySupportsImage(entry) {
    for (const b of Object.values(entry.bindings || {})) {
      if (!b || b.enabled === false) continue;
      if (Array.isArray(b.input) && b.input.includes('image')) return true;
    }
    return false;
  }

  async #relayAutoModel(req, res, key, requestPath, context, autoId, parsedBody, rawBody) {
    const def = AUTO_MODES[autoId];
    const started = Date.now();
    if (!this.#autoModeEnabled(autoId)) {
      throw new RelayError(403, `自动模式「${def.name}」当前未启用：请在控制台「模型与路由 → 自动模式」打开它`, 'auto_mode_disabled', {
        model: autoId,
        remediation: ['进入控制台「模型与路由 → 自动模式」', `打开「${def.name}」开关`, '或改用具体模型名（GET /v1/models 可查看当前暴露的模型）'],
      });
    }
    let candidates = this.resolveAutoMode(autoId);
    const wantsImage = this.#requestHasImage(parsedBody);
    if (wantsImage) candidates = candidates.filter(e => this.#entrySupportsImage(e));
    if (!candidates.length) {
      if (wantsImage && this.resolveAutoMode(autoId).length) {
        throw new RelayError(400, `自动模式「${def.name}」当前没有支持图片输入的候选模型，请改用支持识图的模型（GET /v1/models 中 input 含 image 的模型）`, 'model_no_image_input', { model: autoId });
      }
      throw new RelayError(503, `自动模式「${def.name}」没有可用候选模型：需要至少一个已暴露且平台绑定启用的模型`, 'auto_mode_no_candidates', {
        model: autoId,
        remediation: ['在「模型与路由 → 平台模型目录」暴露至少一个模型并启用其平台绑定', '确认 WorkBuddy / Trae 账号可用', '重新调用 GET /v1/models 查看 auto-* 模型是否出现'],
      });
    }
    const maxAttempts = Math.max(1, Math.min(Number(this.state.settings.autoModeMaxAttempts) || 8, candidates.length));
    const attempts = [];
    const isStreaming = parsedBody?.stream === true;
    for (const entry of candidates.slice(0, maxAttempts)) {
      // 复制一份响应对象感知：直接调用 #relayCatalogModel；如果它在写响应前抛出，捕获并试下一个候选。
      const subContext = { ...context, model: entry.id, autoMode: autoId };
      try {
        const result = await this.#relayCatalogModel(req, res, key, requestPath, subContext, entry, { ...parsedBody, model: entry.id }, rawBody);
        // 成功后把对外 model 字段改回 auto-*（流式与非流式都在 #relayCatalogModel 里写好了）
        context.provider = subContext.provider;
        context.model = entry.id;
        if (result?.ok) return { ...result, autoMode: autoId, pickedModel: entry.id, attemptedModels: attempts.map(a => a.model) };
      } catch (error) {
        const message = safeError(error);
        const status = error instanceof RelayError ? error.status : 502;
        attempts.push({ model: entry.id, status, error: message.slice(0, 240), details: error instanceof RelayError ? error.details : undefined });
        // 流式已开始写响应则不能换模型重试
        if (res.headersSent) {
          try { res.end(); } catch { /* 已断开 */ }
          return { ok: true, status: 200, model: autoId, autoMode: autoId, pickedModel: entry.id, attemptedModels: attempts.map(a => a.model) };
        }
        continue;
      }
    }
    const remaining = candidates.slice(maxAttempts).map(e => e.id);
    const status = attempts.some(a => a.status === 429) ? 429 : 503;
    const message = `自动模式「${def.name}」当前暂不可用：可用模型资源暂时耗尽，请稍后重试或改用其他模型`;
    const remediation = [
      '查看各候选的失败详情：常见原因是平台未启用该模型（model_not_enabled）或账号全部冷却（all_accounts_exhausted）',
      '在控制台「模型与路由 → 平台模型目录」确认候选模型已暴露且平台绑定启用',
      '在「轮换策略」确认 WorkBuddy / Trae 账号可用且未全部处于冷却；可在「轮换策略」重置冷却',
      '调大「系统设置 → 自动模式 → 单次最多尝试候选数」，或临时用具体模型名调用（例如 glm-5.3）',
    ];
    context.model = autoId;
    this.#recordRequest(context, { provider: context.provider, upstreamId: null, model: autoId, status, latencyMs: Date.now() - started, error: message });
    throw new RelayError(status, message, 'auto_mode_exhausted', {
      model: autoId, mode: def.mode, attempts,
      remaining, remediation,
    });
  }

  async #relayCatalogModel(req, res, key, requestPath, context, entry, parsedBody, rawBody, opts = {}) {
    const cfg = this.getLocalGatewayConfig();
    const modelId = entry.id;
    // 对外模型名：带平台后缀的请求用请求的 id；否则管理员自定义名优先。
    const publicModelId = context.autoMode ? modelId : (context.publicModel || entry.customName || modelId);
    const started = Date.now();
    const attempts = [];
    const triedAccounts = new Set();
    const triedBindings = new Set();
    const rotation = entry.rotation || {};
    const overrideStrategy = rotation.strategy && rotation.strategy !== 'inherit' ? rotation.strategy : null;
    const platformStrategy = overrideStrategy || (this.isValidStrategyKey(this.state.settings.accountRotationStrategy) ? this.state.settings.accountRotationStrategy : 'priority');
    // 仅当策略可用于账号选择（内置或自定义）时传入覆盖；否则用 effectiveRotationFor
    const strategyOverride = this.isValidStrategyKey(platformStrategy) ? platformStrategy : null;
    let bindings = this.#orderedBindings(entry, overrideStrategy);
    if (opts && opts.platform) bindings = bindings.filter(b => canonicalPlatform(b.platform) === canonicalPlatform(opts.platform));
    if (!bindings.length) {
      throw new RelayError(503, `模型「${entry.name || modelId}」没有可用的平台绑定：请在「模型与路由 → 平台模型目录」启用至少一个平台`, 'model_not_available',
        { model: modelId, remediation: ['在控制台「模型与路由 → 平台模型目录」启用该模型的 WorkBuddy 或 Trae 绑定', '确认对应平台账号在「账号管理」中已启用且健康，并在「轮换策略」确认未处于冷却'] });
    }
    const originalReasoningSummary = parsedBody?.reasoning && typeof parsedBody.reasoning === 'object' ? parsedBody.reasoning.summary : undefined;
    parsedBody = this.#applyReasoningEffort(entry, parsedBody);
    const isResponses = requestPath.startsWith('/v1/responses');
    // Responses API 的思考强度字段是 reasoning.effort（OpenAI Chat 是 reasoning_effort）：按响应格式同步写出
    if (isResponses && parsedBody && typeof parsedBody.reasoning_effort === 'string') {
      const eff = parsedBody.reasoning_effort === 'off' ? 'none' : parsedBody.reasoning_effort;
      const summary = originalReasoningSummary || undefined;
      parsedBody = { ...parsedBody, reasoning: { effort: eff, ...(summary ? { summary } : {}) } };
    }
    const streaming = parsedBody?.stream === true;
    const directEnabled = this.state.settings.workbuddyDirectEnabled === true;
    const directScope = this.state.settings.workbuddyDirectScope === 'all' ? 'all' : 'free';
    // 直连能力由供应商插件的 relay 提供：
    //   relay.invokeChat  → 新通用运行时契约（web-upstream.js），核心不写死平台协议
    //   relay.chat        → 既有 WorkBuddy / Trae 直连兼容
    const relayPluginOf = (key) => {
      const p = getProvider(key);
      return p?.relay?.invokeChat || p?.relay?.chat ? p : null;
    };

    // 轮换池：模型只在一个上游平台存在 → 只在该平台账号内轮换；模型在多个平台都存在 →
    // 把这些平台下的所有账号放进同一个池子，按同一策略排序后一起轮换（不再按平台分批）。
    const candidatePlan = [];
    {
      const activeBindings = bindings.filter(b => canonicalPlatform(b.platform));
      const poolPlatforms = activeBindings.map(b => canonicalPlatform(b.platform));
      const pooled = poolPlatforms.length > 1;
      const bindingByPlatform = new Map(activeBindings.map(b => [canonicalPlatform(b.platform), b]));
      // 平台顺序：模型级 rotation.platformOrder 优先，其次全局 rotation.platformOrder
      const order = Array.isArray(rotation.platformOrder) && rotation.platformOrder.length
        ? rotation.platformOrder
        : (Array.isArray(this.state.settings?.rotation?.platformOrder) ? this.state.settings.rotation.platformOrder : []);
      const pick = pooled
        ? this.pickNextAccount({ platforms: poolPlatforms, platformOrder: order, purpose: 'model', strategyOverride })
        : this.pickNextAccount({ platform: poolPlatforms[0], purpose: 'model', strategyOverride });
      if (!pick.ok || !Array.isArray(pick.candidates) || !pick.candidates.length) {
        attempts.push({ platform: pooled ? poolPlatforms.join('+') : activeBindings[0].platform, account: null, ok: false, error: pick.reason || '没有可用账号' });
      } else {
        for (const candidate of pick.candidates) {
          const binding = bindingByPlatform.get(canonicalPlatform(candidate.platform));
          if (!binding) continue;
          candidatePlan.push({ binding, candidate });
        }
      }
    }
    const disabledPlatforms = new Set();
    for (const planItem of candidatePlan) {
      const binding = planItem.binding;
      const candidate = planItem.candidate;
      const platformName = canonicalPlatform(binding.platform);
      if (disabledPlatforms.has(platformName)) continue;
      if (triedAccounts.has(candidate.id)) continue;
      triedAccounts.add(candidate.id);
        // 账号信息写入请求上下文：本候选账号的所有记录（成功/失败/流式中断）都会带上账号
        try {
          const candAccount = this.#findAccount(candidate.id);
          context.accountId = candidate.id;
          context.accountName = candAccount ? this.#displayAccountName(candAccount) : (candidate.account || null);
        } catch { /* 找不到账号时仅记录 id */ }
        // 账号-模型级冻结：只跳过「该账号的该模型」，同账号其它模型仍可用
        const frozenHit = this.isAccountModelFrozen(candidate.id, modelId) || this.isAccountModelFrozen(candidate.id, binding.modelId);
        if (frozenHit) {
          attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: 423, error: `该账号的模型「${modelId}」冻结中，至 ${new Date(frozenHit.frozenUntil).toLocaleString('zh-CN')}（原因：${frozenHit.reason || '不可用'}）`, frozen: true, frozenUntil: frozenHit.frozenUntil });
          continue;
        }
        const acctStarted = Date.now();
        // 通用 Web 上游直连分支：任何实现 relay.invokeChat 的插件都按统一运行时执行，
        // 复用账号池轮换、冷却/冻结、计费与 #recordRequest 回填，核心不写死平台协议。
        const webPlugin = relayPluginOf(binding.platform);
        if (webPlugin?.relay?.invokeChat && !isResponses && webPlugin.relay.directEnabledKey !== undefined) {
          const enabled = this.state.settings[webPlugin.relay.directEnabledKey] === true;
          const scope = webPlugin.relay.scopeKey
            ? (this.state.settings[webPlugin.relay.scopeKey] === 'all' ? 'all' : 'free')
            : 'all';
          if (enabled && (scope === 'all' || Number(binding.creditMultiplier) === 0)) {
            const accountRec = this.#findAccount(candidate.id);
            let credential = null;
            try {
              credential = webPlugin.relay.readCredentials
                ? webPlugin.relay.readCredentials(this.credDir, accountRec || candidate)
                : (accountRec || candidate);
            } catch (e) {
              credential = null;
            }
            if (!credential) {
              const msg = `找不到 ${webPlugin.name} 账号的凭据`;
              this.recordAccountRotation(candidate.id, { ok: false, error: msg });
              this.#recordModelRuntime(modelId, false, { platform: binding.platform, error: msg });
              attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: 401, error: msg, latencyMs: Date.now() - acctStarted });
              continue;
            }
            let streamStarted = false;
            const anthropicWriter = context.anthropic ? createAnthropicStreamWriter(publicModelId) : null;
            let directOutChars = 0;
            const onChunk = (chunk) => {
              sanitizeChatChunk(chunk);
              const dlt = chunk?.choices?.[0]?.delta || chunk?.choices?.[0]?.message || {};
              if (typeof dlt.content === 'string') directOutChars += dlt.content.length;
              if (typeof dlt.reasoning_content === 'string') directOutChars += dlt.reasoning_content.length;
              if (chunk && typeof chunk === 'object' && chunk.model !== undefined) chunk.model = publicModelId;
              if (!streamStarted) {
                res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
                streamStarted = true;
              }
              if (anthropicWriter) { anthropicWriter.pushChunk(chunk); const out = anthropicWriter.flush(); if (out) res.write(out); }
              else res.write(`data: ${JSON.stringify(chunk)}\n\n`);
            };
            const direct = await runWebChat({
              plugin: webPlugin, credential, account: accountRec || candidate,
              modelId: binding.modelId, parsedBody, onChunk: streaming ? onChunk : undefined,
              timeoutMs: Number(this.state.settings.webUpstreamTimeoutMs) || DEFAULT_WEB_TIMEOUT_MS,
            });
            const dLatency = Date.now() - acctStarted;
            if (!direct.ok) {
              if (streamStarted) { try { res.end(); } catch { /* 已断开 */ } }
              if (direct.authFailure) await this.#handleUpstreamAuthFailure(candidate.id, direct.status, `${direct.error || ''} ${direct.body || ''}`, direct.code);
              if (!direct.paramError) {
                if (direct.accountFault) this.recordAccountRotation(candidate.id, { ok: false, error: direct.error });
                this.#recordModelRuntime(modelId, false, { platform: binding.platform, error: direct.error });
                this.recordAccountModelOutcome(candidate.id, modelId, { ok: false, status: direct.status || 502, error: direct.error, platform: binding.platform, quotaExhausted: direct.quotaExhausted });
              }
              attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: direct.status || 502, error: direct.error, latencyMs: dLatency });
              context.provider = binding.platform;
              this.#recordRequest(context, { provider: binding.platform, upstreamId: null, model: modelId, status: direct.status || 502, latencyMs: dLatency, error: direct.error });
              if (streamStarted) return { ok: true, status: 200, model: modelId, platform: binding.platform, account: candidate.id, usage: { input: 0, output: 0 } };
              continue;
            }
            const directJson = direct.json;
            let usage = direct.usage || extractUsage(directJson);
            if (streaming && !usage.input && !usage.output && directOutChars) {
              usage = { input: estimateInputTokens(rawBody), output: estimateTokensFromLength(directOutChars), estimated: true };
            }
            this.recordAccountRotation(candidate.id, { ok: true });
            this.#recordModelRuntime(modelId, true, { platform: binding.platform });
            this.recordAccountModelOutcome(candidate.id, modelId, { ok: true });
            context.provider = binding.platform;
            context.model = modelId;
            if (anthropicWriter) {
              if (streaming) {
                res.write(anthropicWriter.finish());
                res.end();
              } else {
                const msg = openAiToAnthropicMessage(directJson, publicModelId);
                const data = Buffer.from(JSON.stringify(msg));
                if (!res.headersSent) { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length }); res.end(data); }
              }
            } else if (streaming) {
              if (!streamStarted) {
                res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
                streamStarted = true;
                const full = stripInternalNotices(directJson.choices?.[0]?.message?.content || '');
                if (full) res.write(`data: ${JSON.stringify({ id: directJson.id, object: 'chat.completion.chunk', created: directJson.created, model: publicModelId, choices: [{ index: 0, delta: { role: 'assistant', content: full }, finish_reason: null }] })}\n\n`);
              }
              res.write(`data: ${JSON.stringify({ id: directJson.id, object: 'chat.completion.chunk', created: directJson.created, model: publicModelId, choices: [{ index: 0, delta: {}, finish_reason: directJson.choices?.[0]?.finish_reason || 'stop' }], usage: directJson.usage })}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            } else {
              directJson.model = publicModelId;
              sanitizeChatCompletionJson(directJson);
              const data = Buffer.from(JSON.stringify(directJson));
              if (!res.headersSent) {
                res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length });
                res.end(data);
              }
            }
            const chargedCredit = this.#chargeTokens(key.id, usage, context);
            this.#recordRequest(context, { provider: binding.platform, upstreamId: directJson?.id || null, model: modelId, status: 200, latencyMs: Date.now() - started, ...usageRecordFields(usage, binding, { credit: chargedCredit || Number(usage.credit) || 0, charged: chargedCredit > 0 }) });
            return { ok: true, status: 200, model: modelId, platform: binding.platform, account: candidate.id, usage };
          }
        }
        // WorkBuddy 直连模式：用账号自己的 vault 凭据直连 copilot.tencent.com，实现真正的按账号轮换。
        const directEligible = directEnabled && !isResponses && (directScope === 'all' || Number(binding.creditMultiplier) === 0);
        if (binding.platform === 'workbuddy' && directEligible && relayPluginOf('workbuddy')) {
          const accountRec = this.#findAccount(candidate.id);
          const vault = readWorkBuddyVaultDocument(this.credDir, accountRec?.accountId || candidate.account || candidate.id);
          if (!vault || !vault.doc?.auth?.accessToken) {
            const msg = '找不到该 WorkBuddy 账号的 vault 凭据或 accessToken';
            this.recordAccountRotation(candidate.id, { ok: false, error: msg });
            this.#recordModelRuntime(modelId, false, { platform: binding.platform, error: msg });
            attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: 401, error: msg, latencyMs: Date.now() - acctStarted });
            continue;
          }
          const salt = readWorkBuddySalt(this.credDir, this.dataDir);
          let streamStarted = false;
          const anthropicWriter = context.anthropic ? createAnthropicStreamWriter(publicModelId) : null;
          let directOutChars = 0;
          const onChunk = (chunk) => {
            sanitizeChatChunk(chunk);
            const dlt = chunk?.choices?.[0]?.delta || chunk?.choices?.[0]?.message || {};
            if (typeof dlt.content === 'string') directOutChars += dlt.content.length;
            if (typeof dlt.reasoning_content === 'string') directOutChars += dlt.reasoning_content.length;
            if (chunk && typeof chunk === 'object' && chunk.model !== undefined) chunk.model = publicModelId;
            if (!streamStarted) {
              res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
              streamStarted = true;
            }
            if (anthropicWriter) { anthropicWriter.pushChunk(chunk); const out = anthropicWriter.flush(); if (out) res.write(out); }
            else res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          };
          // WorkBuddy 上游不接受 reasoning_effort="off"（会报 400 code=11133 Invalid request parameters）；
          // 用户选“不思考”时直接省略该字段，走模型默认行为。
          let directParsedBody = parsedBody;
          if (directParsedBody && String(directParsedBody.reasoning_effort || '').toLowerCase() === 'off') {
            directParsedBody = { ...directParsedBody };
            delete directParsedBody.reasoning_effort;
          }
          const direct = await chatWithWorkBuddyAccount({
            doc: vault.doc, salt, modelId: binding.modelId, parsedBody: directParsedBody,
            timeoutMs: this.requestTimeoutMs,
            onChunk: streaming ? onChunk : undefined,
          });
          const dLatency = Date.now() - acctStarted;
          if (!direct.ok) {
            if (streamStarted) { try { res.end(); } catch { /* 已断开 */ } }
            if (direct.status === 401 || direct.status === 403) {
              await this.#handleUpstreamAuthFailure(candidate.id, direct.status, `${direct.error} ${direct.body || ''}`);
            }
            // 400 属于请求参数错误，不是账号/模型故障：不惩罚账号、不冷却冷却、不冻结账号模型
            const paramError = direct.status === 400;
            if (!paramError) {
              if (direct.accountFault) this.recordAccountRotation(candidate.id, { ok: false, error: direct.error });
              this.#recordModelRuntime(modelId, false, { platform: binding.platform, error: direct.error });
              const directCode = (() => { try { return JSON.parse(direct.body || '{}')?.error?.data?.code ?? null; } catch { return null; } })();
              const quotaOut = this.#isQuotaExhausted(direct.status, `${direct.error} ${direct.body || ''}`, directCode);
              this.recordAccountModelOutcome(candidate.id, modelId, { ok: false, status: direct.status || 502, error: direct.error, platform: binding.platform, quotaExhausted: quotaOut });
            }
            attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: direct.status || 502, error: direct.error, latencyMs: dLatency });
            context.provider = binding.platform;
            this.#recordRequest(context, { provider: binding.platform, upstreamId: null, model: modelId, status: direct.status || 502, latencyMs: dLatency, error: direct.error });
            if (streamStarted) return { ok: true, status: 200, model: modelId, platform: binding.platform, account: candidate.id, usage: { input: 0, output: 0 } };
            continue;
          }
          let usage = extractUsage(direct.json);
          if (streaming && !usage.input && !usage.output && directOutChars) {
            usage = { input: estimateInputTokens(rawBody), output: estimateTokensFromLength(directOutChars), estimated: true };
          }
          this.recordAccountRotation(candidate.id, { ok: true });
          this.#recordModelRuntime(modelId, true, { platform: binding.platform });
          this.recordAccountModelOutcome(candidate.id, modelId, { ok: true });
          context.provider = binding.platform;
          context.model = modelId;
          if (anthropicWriter) {
            if (streaming) {
              res.write(anthropicWriter.finish());
              res.end();
            } else {
              const msg = openAiToAnthropicMessage(direct.json, publicModelId);
              const data = Buffer.from(JSON.stringify(msg));
              if (!res.headersSent) { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length }); res.end(data); }
            }
          } else if (streaming) {
            if (!streamStarted) {
              res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
              streamStarted = true;
              const full = stripInternalNotices(direct.json.choices?.[0]?.message?.content || '');
              if (full) res.write(`data: ${JSON.stringify({ id: direct.json.id, object: 'chat.completion.chunk', created: direct.json.created, model: publicModelId, choices: [{ index: 0, delta: { role: 'assistant', content: full }, finish_reason: null }] })}\n\n`);
            }
            res.write(`data: ${JSON.stringify({ id: direct.json.id, object: 'chat.completion.chunk', created: direct.json.created, model: publicModelId, choices: [{ index: 0, delta: {}, finish_reason: direct.json.choices?.[0]?.finish_reason || 'stop' }], usage: direct.json.usage })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
          } else {
            direct.json.model = publicModelId;
            sanitizeChatCompletionJson(direct.json);
            const data = Buffer.from(JSON.stringify(direct.json));
            if (!res.headersSent) {
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length });
              res.end(data);
            }
          }
          const chargedCredit = this.#chargeTokens(key.id, usage, context);
          this.#recordRequest(context, { provider: binding.platform, upstreamId: direct.json?.billing_session_id || direct.json?.id || null, model: modelId, status: 200, latencyMs: Date.now() - started, ...usageRecordFields(usage, binding, { credit: chargedCredit || Number(usage.credit) || 0, charged: chargedCredit > 0 }) });
          return { ok: true, status: 200, model: modelId, platform: binding.platform, account: candidate.id, usage };
        }
        // Trae 直连（agent-v3，不经过 DSH 聚合网关）。开关 traeDirectEnabled 开启后生效。
        if (binding.platform === 'trae' && this.state.settings.traeDirectEnabled === true && relayPluginOf('trae')) {
          const acctRec = this.#findAccount(candidate.id);
          const cred = readTraeDirectCredentials(this.credDir).find(c => String(c.userId) === String(acctRec?.accountId));
          if (!cred) {
            const msg = '找不到该 Trae 账号的凭据';
            attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: 401, error: msg, latencyMs: Date.now() - acctStarted });
            continue;
          }
          let tres;
          try {
            tres = await chatWithTraeAccount({ credential: cred, model: binding.modelId, payload: parsedBody, timeoutMs: this.requestTimeoutMs });
          } catch (e) { tres = { ok: false, status: 502, error: String(e?.message || e) }; }
          if (!tres.ok) {
            const msg = `Trae 直连失败：${String(tres.error || '').slice(0, 200)}`;
            this.recordAccountRotation(candidate.id, { ok: false, error: msg });
            this.#recordModelRuntime(modelId, false, { platform: binding.platform, error: msg });
            attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: tres.status || 502, error: msg, latencyMs: Date.now() - acctStarted });
            continue;
          }
          const usage = {
            input: Number(tres.usage?.input || 0),
            output: Number(tres.usage?.output || 0),
            cacheRead: Number(tres.usage?.cacheRead || 0),
            cacheWrite: Number(tres.usage?.cacheWrite || 0),
            credit: Number(tres.usage?.credit || 0),
          };
          const nowSec = Math.floor(Date.now() / 1000);
          const cid = 'chatcmpl-trae-' + crypto.randomUUID();
          const finish = tres.toolCalls?.length ? 'tool_calls' : 'stop';
          const message = { role: 'assistant', content: tres.content || '' };
          if (tres.reasoning) message.reasoning_content = tres.reasoning;
          if (tres.toolCalls?.length) message.tool_calls = tres.toolCalls;
          this.recordAccountRotation(candidate.id, { ok: true });
          this.#recordModelRuntime(modelId, true, { platform: binding.platform });
          this.recordAccountModelOutcome(candidate.id, modelId, { ok: true });
          context.provider = binding.platform;
          context.model = modelId;
          if (streaming) {
            res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
            const chunk = (delta, fr) => `data: ${JSON.stringify({ id: cid, object: 'chat.completion.chunk', created: nowSec, model: publicModelId, choices: [{ index: 0, delta, finish_reason: fr ?? null }] })}\n\n`;
            res.write(chunk({ role: 'assistant' }));
            if (tres.reasoning) res.write(chunk({ reasoning_content: tres.reasoning }));
            if (tres.content) res.write(chunk({ content: tres.content }));
            if (tres.toolCalls?.length) res.write(chunk({ tool_calls: tres.toolCalls.map((c, i) => ({ index: i, ...c })) }));
            res.write(chunk({}, finish));
            res.write('data: [DONE]\n\n');
            res.end();
          } else {
            const json = {
              id: cid, object: 'chat.completion', created: nowSec, model: publicModelId,
              choices: [{ index: 0, message, finish_reason: finish }],
              usage: { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.input + usage.output },
            };
            const payloadObj = context.anthropic ? openAiToAnthropicMessage(json, publicModelId) : json;
            const data = Buffer.from(JSON.stringify(payloadObj));
            if (!res.headersSent) { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length }); res.end(data); }
          }
          const chargedCredit = this.#chargeTokens(key.id, usage, context);
          this.#recordRequest(context, { provider: binding.platform, upstreamId: null, model: modelId, status: 200, latencyMs: Date.now() - started, ...usageRecordFields(usage, binding, { credit: chargedCredit || Number(usage.credit) || 0, charged: chargedCredit > 0 }) });
          return { ok: true, status: 200, model: modelId, platform: binding.platform, account: candidate.id, usage };
        }
        if (!cfg.configured) {
          const msg = 'DSH 聚合网关未配置（DSH_MODEL_GATEWAY_URL / DSH_MODEL_GATEWAY_KEY）';
          attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: 503, error: msg, latencyMs: Date.now() - acctStarted });
          continue;
        }
        const upstreamModel = `${binding.platform}/${binding.modelId}`;
        const outBody = { ...parsedBody, model: upstreamModel };
        let response;
        try {
          response = await this.fetch(`${cfg.url}${isResponses ? '/v1/responses' : '/v1/chat/completions'}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}`, accept: streaming ? 'text/event-stream' : 'application/json' },
            body: JSON.stringify(outBody),
            redirect: 'error',
            signal: AbortSignal.timeout(this.requestTimeoutMs),
          });
        } catch (error) {
          const msg = safeError(error);
          this.recordAccountRotation(candidate.id, { ok: false, error: msg });
          this.#recordModelRuntime(modelId, false, { platform: binding.platform, error: msg });
          this.recordAccountModelOutcome(candidate.id, modelId, { ok: false, status: 502, error: msg, platform: binding.platform });
          attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: 502, error: msg, latencyMs: Date.now() - acctStarted });
          continue;
        }
        const latency = Date.now() - acctStarted;
        const upstreamType = String(response.headers.get('content-type') || '');
        const isStream = streaming || upstreamType.includes('text/event-stream');
        if (!response.ok) {
          const errText = await response.text().catch(() => '');
          let detail = errText.slice(0, 240);
          let upCode = null;
          try {
            const j = JSON.parse(errText);
            detail = j?.error?.message || j?.error?.data?.msg || j?.message || detail;
            upCode = j?.error?.data?.code ?? j?.error?.code ?? j?.code ?? null;
          } catch { /* 原样展示 */ }
          detail = String(detail);
          const msg = `HTTP ${response.status}${detail ? ' · ' + detail : ''}${upCode !== null ? ` code=${upCode}` : ''}`;
          // 上游账号凭据失效（401/403）：立即标记失效并尝试自动刷新，池内换下一个账号继续，绝不把 401 透传给客户端
          if (response.status === 401 || response.status === 403) {
            await this.#handleUpstreamAuthFailure(candidate.id, response.status, `${detail} ${errText}`, upCode);
          }
          // 配置/参数类错误（模型未在 DSH 启用、请求非法）与账号无关：不惩罚账号、不冷却。
          const noConfiguredModel = response.status === 404 && /no configured model|could not be resolved/i.test(detail || '');
          const accountFault = !noConfiguredModel && (response.status === 401 || response.status === 403 || response.status === 408 || response.status === 409 || response.status === 425 || response.status === 429 || response.status >= 500);
          if (accountFault) this.recordAccountRotation(candidate.id, { ok: false, error: msg });
          this.#recordModelRuntime(modelId, false, { platform: binding.platform, error: msg });
          // 账号-模型级冻结：不分账号级冷却（除非显式账号凭据类错误），仅冻结该账号该模型；
          // 积分/额度耗尽时冻结该账号全部非免费模型；限流（429）只在错误带重置时间时冻结到重置时间
          const quotaOut = this.#isQuotaExhausted(response.status, `${detail} ${errText}`, upCode);
          let frozenUntilMs = null;
          if (response.status === 429) {
            const m = /(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})/.exec(`${detail} ${errText}`);
            if (m) { const t = Date.parse(m[1].replace(' ', 'T') + '+08:00'); if (Number.isFinite(t) && t > Date.now()) frozenUntilMs = t; }
          }
          if (quotaOut) this.freezeAccountNonFreeModels(candidate.id, { error: msg, frozenUntilMs });
          else if (!noConfiguredModel) this.freezeAccountModel(candidate.id, modelId, { reason: response.status === 429 ? 'rate_limit' : 'unavailable', error: msg, platform: binding.platform, frozenUntilMs });
          if (response.status === 429 && frozenUntilMs) this.#noteFreeModelWindow(candidate.id, binding.platform, modelId, binding, frozenUntilMs);
          attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: response.status, error: msg, latencyMs: latency, noConfiguredModel });
          context.provider = binding.platform;
          this.#recordRequest(context, { provider: binding.platform, upstreamId: null, model: modelId, status: response.status, latencyMs: latency, error: msg });
          if (noConfiguredModel) { disabledPlatforms.add(platformName); continue; } // 该平台未启用此模型：跳过该平台剩余候选
          continue;
        }
        // 2xx：流式直接转发；非流式先校验是否含错误体
        if (isStream) {
          this.recordAccountRotation(candidate.id, { ok: true });
          this.#recordModelRuntime(modelId, true, { platform: binding.platform });
          this.recordAccountModelOutcome(candidate.id, modelId, { ok: true });
          context.provider = binding.platform;
          context.model = modelId;
          let usage;
          if (context.anthropic && !streaming) {
            const sseText = await response.text();
            const msg = openAiToAnthropicMessageFromSse(sseText, publicModelId);
            const data = Buffer.from(JSON.stringify(msg));
            if (!res.headersSent) { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length }); res.end(data); }
            usage = { input: Number(msg.usage?.input_tokens || 0), output: Number(msg.usage?.output_tokens || 0) };
          } else {
            usage = context.anthropic
              ? await this.#writeAnthropicUpstream(response, res, publicModelId)
              : await this.#writeUpstreamResponse(response, res, rawBody, true, publicModelId);
          }
          const chargedCredit = this.#chargeTokens(key.id, usage, context);
          this.#recordRequest(context, { provider: binding.platform, upstreamId: null, model: modelId, status: 200, latencyMs: Date.now() - started, ...usageRecordFields(usage, binding, { credit: chargedCredit || Number(usage.credit) || 0, charged: chargedCredit > 0 }) });
          return { ok: true, status: 200, model: modelId, platform: binding.platform, account: candidate.id, usage };
        }
        const text = await response.text().catch(() => '');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON */ }
        if (json && json.error) {
          const msg = String(json.error.message || '上游返回错误对象').slice(0, 240);
          this.recordAccountRotation(candidate.id, { ok: false, error: msg });
          this.#recordModelRuntime(modelId, false, { platform: binding.platform, error: msg });
          const quotaOut = this.#isQuotaExhausted(0, msg);
          if (quotaOut) this.freezeAccountNonFreeModels(candidate.id, { error: msg });
          else this.freezeAccountModel(candidate.id, modelId, { reason: 'unavailable', error: msg, platform: binding.platform });
          attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: 502, error: msg, latencyMs: latency });
          continue;
        }
        if (!json) {
          const msg = '上游返回非 JSON 响应';
          this.recordAccountRotation(candidate.id, { ok: false, error: msg });
          this.#recordModelRuntime(modelId, false, { platform: binding.platform, error: msg });
          this.freezeAccountModel(candidate.id, modelId, { reason: 'unavailable', error: msg, platform: binding.platform });
          attempts.push({ platform: binding.platform, account: candidate.id, accountName: candidate.account, ok: false, status: 502, error: msg, latencyMs: latency });
          continue;
        }
        // 成功：还原对外模型名为合并后的模型 id，并剔除内部轮换/上游异常提示
        json.model = publicModelId;
        sanitizeChatCompletionJson(json);
        const payloadObj = context.anthropic ? openAiToAnthropicMessage(json, publicModelId) : json;
        const data = Buffer.from(JSON.stringify(payloadObj));
        this.#noteFreeModelWindow(candidate.id, binding.platform, modelId, binding);
        this.recordAccountRotation(candidate.id, { ok: true });
        this.#recordModelRuntime(modelId, true, { platform: binding.platform });
        this.recordAccountModelOutcome(candidate.id, modelId, { ok: true });
        context.provider = binding.platform;
        context.model = modelId;
        if (!res.headersSent) {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length });
          res.end(data);
        }
        const usage = extractUsage(json);
        const chargedCredit = this.#chargeTokens(key.id, usage, context);
        this.#recordRequest(context, { provider: binding.platform, upstreamId: null, model: modelId, status: 200, latencyMs: Date.now() - started, ...usageRecordFields(usage, binding, { credit: chargedCredit || Number(usage.credit) || 0, charged: chargedCredit > 0 }) });
        return { ok: true, status: 200, model: modelId, platform: binding.platform, account: candidate.id, usage };
    }

    // 全部平台/账号尝试失败：区分「模型未在网关启用（配置问题）」与「账号全部不可用（轮换问题）」
    const modelNotEnabled = attempts.length > 0 && attempts.every(a => a.noConfiguredModel || a.status === 404);
    const paramError = attempts.length > 0 && attempts.every(a => a.status === 400);
    const status = modelNotEnabled ? 409 : paramError ? 400 : attempts.some(a => a.status === 429) ? 429 : 503;
    const code = modelNotEnabled ? 'model_not_enabled' : paramError ? 'invalid_request' : 'all_accounts_exhausted';
    // 对外文案只描述「这个模型现在不可用」这一件事；不暴露平台归属、账号数量、尝试次数、冷却/轮换状态。
    const message = modelNotEnabled
      ? `模型「${entry.name || modelId}」当前不可用，请稍后重试或改用其他模型`
      : `模型「${entry.name || modelId}」当前暂不可用：服务额度或资源暂时耗尽，请稍后重试或改用其他模型`;
    const remediation = modelNotEnabled ? [
      '在 DSH 的 WorkBuddy / Trae 模型设置中启用该模型（写入对应平台的 enabledModelIds），再回到「模型与路由 → DSH 聚合网关」点「刷新网关模型」刷新',
      '或在「模型与路由 → 平台模型目录」暂时关闭该模型的对外暴露，避免调用方打到尚未启用的模型',
      '启用并刷新后调用 GET /v1/models 确认该模型在网关上已可调用，再重试请求',
    ] : [
      '查看「模型与路由 → 平台模型目录」：确认该模型的平台绑定已启用且至少一个平台在线',
      '查看「轮换策略」：确认对应平台账号没有全部处于冷却或停用；可调低失败阈值或重置冷却',
      '在「模型与路由 → DSH 聚合网关」点「刷新网关模型」确认网关可达；必要时检查网关进程与网络连通性',
      '如果只是瞬时故障，请稍后重试；服务已把失败账号按冷却时间暂时摘除',
    ];
    context.provider = attempts.at(-1)?.platform || context.provider;
    this.#recordRequest(context, { provider: context.provider, upstreamId: null, model: modelId, status, latencyMs: Date.now() - started, error: message });
    throw new RelayError(status, message, code, {
      model: modelId,
      attempts: attempts.map(a => ({ platform: a.platform, account: a.account, accountName: a.accountName, ok: a.ok, status: a.status, error: a.error, latencyMs: a.latencyMs })),
      remediation,
    });
  }

  /** /v1/responses + auto-* 模式：转成 chat 请求走 #relayAutoModel（直连），再转回 Responses 响应。 */
  async #relayResponsesAuto(req, res, key, requestPath, context, autoId, parsed) {
    const chatBody = responsesRequestToChat(parsed);
    const modelStr = String(parsed?.model || autoId);
    const wantStream = parsed?.stream === true;
    const collector = {
      status: 200, headers: {}, chunks: [], headersSent: false, ended: false,
      writeHead(s, h) { this.status = s; this.headers = h || {}; this.headersSent = true; },
      write(c) { if (c) this.chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; },
      end(c) { if (c) this.chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); this.ended = true; },
    };
    await this.#relayAutoModel(req, collector, key, '/v1/chat/completions', context, autoId, chatBody, Buffer.from(JSON.stringify(chatBody)));
    let chat = null;
    try { chat = JSON.parse(Buffer.concat(collector.chunks).toString('utf8')); } catch { /* 非 JSON */ }
    if (!chat || !chat.choices) throw new RelayError(502, '上游返回异常', 'upstream_error');
    const resp = chatCompletionToResponses(chat, modelStr);
    if (wantStream) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.end(responsesSseEvents(resp));
    } else {
      const data = Buffer.from(JSON.stringify(resp));
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length });
      res.end(data);
    }
    return { ok: true, status: 200 };
  }

  /** /v1/responses 直连路径：Responses 请求 → chat 请求（内部走 #relayCatalogModel 直连）→ 转回 Responses 响应。 */
  async #relayResponsesDirect(req, res, key, requestPath, context, entry, platform, parsed) {
    const chatBody = responsesRequestToChat(parsed);
    const modelStr = String(parsed?.model || entry.customName || entry.id);
    const wantStream = parsed?.stream === true;
    const collector = {
      status: 200, headers: {}, chunks: [], headersSent: false, ended: false,
      writeHead(s, h) { this.status = s; this.headers = h || {}; this.headersSent = true; },
      write(c) { if (c) this.chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; },
      end(c) { if (c) this.chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); this.ended = true; },
    };
    await this.#relayCatalogModel(req, collector, key, '/v1/chat/completions', context, entry, chatBody, Buffer.from(JSON.stringify(chatBody)), platform ? { platform } : {});
    let chat = null;
    try { chat = JSON.parse(Buffer.concat(collector.chunks).toString('utf8')); } catch { /* 非 JSON */ }
    if (!chat || !chat.choices) throw new RelayError(502, '上游返回异常', 'upstream_error');
    const resp = chatCompletionToResponses(chat, modelStr);
    if (wantStream) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.end(responsesSseEvents(resp));
    } else {
      const data = Buffer.from(JSON.stringify(resp));
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length });
      res.end(data);
    }
    return { ok: true, status: 200 };
  }

  async #relayCompletion(req, res, key, requestPath, context) {
    const body = await readRequestBody(req);
    let parsed = null;
    if (body.length) {
      try { parsed = JSON.parse(body.toString('utf8')); } catch {
        throw new RelayError(400, '请求体必须是有效 JSON', 'invalid_json');
      }
    }
    const model = String(parsed?.model || '');
    context.model = model;
    // 三档自动模式：模型名形如 auto-free / auto-speed / auto-performance，按规则展开为候选模型链
    const autoId = model.toLowerCase();
    if (AUTO_MODES[autoId]) {
      if (String(requestPath).startsWith('/v1/responses')) {
        return await this.#relayResponsesAuto(req, res, key, requestPath, context, autoId, parsed || {});
      }
      return await this.#relayAutoModel(req, res, key, requestPath, context, autoId, parsed || {}, body);
    }
    if (INTERNAL_ONLY_MODELS.includes(String(model).toLowerCase())) {
      throw new RelayError(404, `模型「${model}」不存在或当前不可用，请调用 GET /v1/models 查看可用模型`, 'model_not_found', {
        model, exposed: this.listExposedModels().map(m => m.id),
      });
    }
    const resolved = this.#resolveExposedRequest(model);
    if (resolved) {
      context.model = resolved.entry.id;
      context.publicModel = model;
      if (String(requestPath).startsWith('/v1/responses')) {
        return await this.#relayResponsesDirect(req, res, key, requestPath, context, resolved.entry, resolved.platform, parsed || {});
      }
      return await this.#relayCatalogModel(req, res, key, requestPath, context, resolved.entry, parsed || {}, body, { platform: resolved.platform });
    }
    const catalogEntry = this.#findCatalogEntry(model);
    if (catalogEntry) {
      context.model = catalogEntry.id;
      if (String(requestPath).startsWith('/v1/responses')) {
        return await this.#relayResponsesDirect(req, res, key, requestPath, context, catalogEntry, null, parsed || {});
      }
      return await this.#relayCatalogModel(req, res, key, requestPath, context, catalogEntry, parsed || {}, body);
    }
    // 目录模式已启用（至少暴露了一个模型）时，未知模型给出明确错误与自救方式。
    // 若尚未暴露任何模型，保留旧的上游透传行为，避免影响已有直连上游。
    const exposed = this.listExposedModels();
    if (exposed.length) {
      const sample = exposed.slice(0, 6).map(m => m.id).join('、');
      throw new RelayError(404, `模型「${model || '(空)'}」不存在或当前不可用，请调用 GET /v1/models 查看可用模型`, 'model_not_found', {
        model,
        exposed: exposed.map(m => m.id),
      });
    }
    const strategy = STRATEGIES.has(this.state.settings.defaultStrategy)
      ? this.state.settings.defaultStrategy : 'priority';
    const excluded = new Set();
    let lastStatus = 502;
    let lastError = '没有可用的健康上游';
    while (true) {
      const upstream = this.#pickUpstream(model, excluded, strategy);
      if (!upstream) break;
      excluded.add(upstream.id);
      context.provider = upstream.provider;
      const started = Date.now();
      let response;
      try {
        const headers = forwardedHeaders(req.headers, this.#decrypt(upstream.apiKeyEncrypted));
        response = await this.fetch(upstreamEndpoint(upstream.baseUrl, requestPath), {
          method: 'POST',
          headers,
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        });
        const latency = Date.now() - started;
        if (!response.ok && this.#shouldFailover(response.status)) {
          await response.arrayBuffer().catch(() => {});
          lastStatus = response.status;
          lastError = `上游 HTTP ${response.status}`;
          this.#markUpstream(upstream, false, lastError, latency);
          this.#recordRequest(context, {
            provider: upstream.provider, upstreamId: upstream.id,
            status: response.status, latencyMs: latency, error: lastError,
          });
          continue;
        }
        this.#markUpstream(upstream, response.ok, response.ok ? '' : `HTTP ${response.status}`, latency);
        const contentType = response.headers.get('content-type') || '';
        const streaming = parsed?.stream === true || contentType.includes('text/event-stream');
        let usage;
        if (context.anthropic) {
          // 非目录模式（直接上游透传）也支持 Anthropic 形状
          if (streaming) {
            usage = await this.#writeAnthropicUpstream(response, res, context.model || '');
          } else {
            const j = await response.json().catch(() => null);
            const msg = j ? openAiToAnthropicMessage(j, context.model || '') : { type: 'message', role: 'assistant', content: [], stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 } };
            const data = Buffer.from(JSON.stringify(msg));
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length }); res.end(data);
            usage = { input: Number(msg.usage?.input_tokens || 0), output: Number(msg.usage?.output_tokens || 0) };
          }
        } else {
          usage = await this.#writeUpstreamResponse(response, res, body, streaming);
        }
        this.#chargeTokens(key.id, usage, context);
        this.#recordRequest(context, {
          provider: upstream.provider, upstreamId: upstream.id,
          status: response.status, latencyMs: Date.now() - started,
          inputTokens: usage.input, outputTokens: usage.output,
        });
        return { ok: response.ok, status: response.status, upstreamId: upstream.id, usage };
      } catch (error) {
        const latency = Date.now() - started;
        // 一旦开始写响应，流中断只能终止连接，不能把两次上游输出拼在一起。
        if (res.headersSent || res.writableEnded) {
          this.#recordRequest(context, {
            provider: upstream.provider, upstreamId: upstream.id,
            status: response?.status || 502, latencyMs: latency, error: safeError(error),
          });
          res.destroy?.(error);
          return { ok: false, status: response?.status || 502, upstreamId: upstream.id, error: safeError(error) };
        }
        lastStatus = 502;
        lastError = safeError(error);
        this.#markUpstream(upstream, false, lastError, latency);
        this.#recordRequest(context, {
          provider: upstream.provider, upstreamId: upstream.id,
          status: 502, latencyMs: latency, error: lastError,
        });
      }
    }
    throw new RelayError(lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502, lastError, 'no_healthy_upstream');
  }

  /** 非目录模式：把已转换为 OpenAI 形状的请求透传给健康上游，并把响应转成 Anthropic 形状。 */
  async #relayToUpstreamsAnthropic(req, res, key, requestPath, context, model, openaiBody, rawBody) {
    const strategy = STRATEGIES.has(this.state.settings.defaultStrategy) ? this.state.settings.defaultStrategy : 'priority';
    const excluded = new Set();
    let lastStatus = 502;
    let lastError = '没有可用的健康上游';
    for (;;) {
      const upstream = this.#pickUpstream(model, excluded, strategy);
      if (!upstream) break;
      excluded.add(upstream.id);
      context.provider = upstream.provider;
      const started = Date.now();
      try {
        const headers = forwardedHeaders(req.headers, this.#decrypt(upstream.apiKeyEncrypted));
        headers['content-type'] = 'application/json';
        delete headers['x-api-key'];
        delete headers['content-length'];
        const response = await this.fetch(upstreamEndpoint(upstream.baseUrl, requestPath), {
          method: 'POST', headers, body: rawBody, redirect: 'error', signal: AbortSignal.timeout(this.requestTimeoutMs),
        });
        const latency = Date.now() - started;
        if (!response.ok && this.#shouldFailover(response.status)) {
          await response.arrayBuffer().catch(() => {});
          lastStatus = response.status; lastError = `上游 HTTP ${response.status}`;
          this.#markUpstream(upstream, false, lastError, latency);
          this.#recordRequest(context, { provider: upstream.provider, upstreamId: upstream.id, status: response.status, latencyMs: latency, error: lastError });
          continue;
        }
        this.#markUpstream(upstream, response.ok, response.ok ? '' : `HTTP ${response.status}`, latency);
        const contentType = response.headers.get('content-type') || '';
        const streaming = openaiBody.stream === true || contentType.includes('text/event-stream');
        let usage;
        if (streaming) {
          usage = await this.#writeAnthropicUpstream(response, res, model);
        } else {
          const j = await response.json().catch(() => null);
          const msg = j ? openAiToAnthropicMessage(j, model) : { id: 'msg_err', type: 'message', role: 'assistant', content: [], stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 } };
          const data = Buffer.from(JSON.stringify(msg));
          res.writeHead(response.ok ? 200 : response.status, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length });
          res.end(data);
          usage = { input: Number(msg.usage?.input_tokens || 0), output: Number(msg.usage?.output_tokens || 0) };
        }
        const chargedCredit = this.#chargeTokens(key.id, usage, context);
        this.#recordRequest(context, { provider: upstream.provider, upstreamId: upstream.id, status: response.status, latencyMs: Date.now() - started, ...usageRecordFields(usage, null, { credit: chargedCredit || Number(usage.credit) || 0, charged: chargedCredit > 0 }) });
        return { ok: response.ok, status: response.status, upstreamId: upstream.id, usage };
      } catch (error) {
        if (res.headersSent || res.writableEnded) { res.destroy?.(error); return { ok: false, status: 502, error: safeError(error) }; }
        lastStatus = 502; lastError = safeError(error);
        this.#markUpstream(upstream, false, lastError, Date.now() - started);
        this.#recordRequest(context, { provider: upstream.provider, upstreamId: upstream.id, status: 502, latencyMs: Date.now() - started, error: lastError });
      }
    }
    throw new RelayError(lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502, lastError, 'no_healthy_upstream');
  }

  /**
   * Anthropic Messages API：/v1/messages（请求/响应与流式事件均转换为 Anthropic 形状）。
   * 请求体先转换为 OpenAI Chat Completions 形状，交给统一的模型调度与账号轮换；
   * 成功路径通过 #relayCatalogModel 的 anthropic 标记直接把上游 OpenAI 流/响应转换成 Anthropic 格式。
   */
  async #relayAnthropicMessages(req, res, key, requestPath, context) {
    const raw = await readRequestBody(req);
    let body; try { body = JSON.parse(raw.toString('utf8')); assertBoundedUsageParams(body); } catch (e) { if (e instanceof RelayError) throw e; throw new RelayError(400, '请求体必须是有效 JSON', 'invalid_json'); }
    context.anthropic = true;
    const openaiBody = anthropicToOpenAiRequest(body, body.model);
    const model = openaiBody.model;
    context.model = model;
    const autoId = model.toLowerCase();
    if (AUTO_MODES[autoId]) {
      return await this.#relayAutoAnthropic(req, res, key, requestPath, context, autoId, openaiBody, raw.toString('utf8'));
    }
    if (INTERNAL_ONLY_MODELS.includes(String(model).toLowerCase())) {
      throw new RelayError(404, `模型「${model}」不存在或当前不可用，请调用 GET /v1/models 查看可用模型`, 'model_not_found', {
        model,
      });
    }
    const resolved = this.#resolveExposedRequest(model);
    if (resolved) {
      context.model = resolved.entry.id;
      context.publicModel = model;
      return await this.#relayCatalogModel(req, res, key, requestPath, context, resolved.entry, openaiBody, Buffer.from(JSON.stringify(openaiBody)), { platform: resolved.platform });
    }
    const entry = this.#findCatalogEntry(model);
    if (entry) {
      context.model = entry.id;
      return await this.#relayCatalogModel(req, res, key, requestPath, context, entry, openaiBody, Buffer.from(JSON.stringify(openaiBody)));
    }
    // 目录模式：返回 Anthropic 风格的错误体
    const exposed = this.listExposedModels();
    if (exposed.length) {
      throw new RelayError(404, `模型「${model || '(空)'}」不存在或当前不可用，请调用 GET /v1/models 查看可用模型`, 'model_not_found', {
        model,
      });
    }
    // 未暴露任何目录模型时，走与 OpenAI 路径相同的健康上游透传，但请求/响应为 Anthropic 形状
    const rawReq = JSON.stringify(openaiBody);
    const ok = await this.#relayToUpstreamsAnthropic(req, res, key, '/v1/chat/completions', context, model, openaiBody, rawReq);
    if (ok) return ok;
  }

  async #relayAutoAnthropic(req, res, key, requestPath, context, autoId, openaiBody, rawText) {
    const def = AUTO_MODES[autoId];
    if (!this.#autoModeEnabled(autoId)) {
      throw new RelayError(403, `自动模式「${def.name}」当前未启用：请在控制台「模型与路由 → 自动模式」打开它`, 'auto_mode_disabled', { model: autoId, remediation: ['进入控制台「模型与路由 → 自动模式」', `打开「${def.name}」开关`, '或改用具体模型名'] });
    }
    let candidates = this.resolveAutoMode(autoId);
    const wantsImage = this.#requestHasImage(openaiBody);
    if (wantsImage) candidates = candidates.filter(e => this.#entrySupportsImage(e));
    if (!candidates.length) {
      if (wantsImage) throw new RelayError(400, `自动模式「${def.name}」当前没有支持图片输入的候选模型，请改用支持识图的模型`, 'model_no_image_input', { model: autoId });
      throw new RelayError(503, `自动模式「${def.name}」没有可用候选模型`, 'auto_mode_no_candidates', { model: autoId });
    }
    const maxAttempts = Math.max(1, Math.min(Number(this.state.settings.autoModeMaxAttempts) || 8, candidates.length));
    const attempts = [];
    for (const entry of candidates.slice(0, maxAttempts)) {
      try {
        const r = await this.#relayCatalogModel(req, res, key, requestPath, { ...context, model: entry.id }, entry, { ...openaiBody, model: entry.id }, Buffer.from(rawText));
        if (r && r.ok) return { ...r, autoMode: autoId, pickedModel: entry.id };
      } catch (error) {
        if (res.headersSent) { try { res.end(); } catch {} return { ok: true, status: 200 }; }
        attempts.push({ model: entry.id, status: error instanceof RelayError ? error.status : 502, error: safeError(error).slice(0, 200) });
      }
    }
    throw new RelayError(503, `自动模式「${def.name}」当前暂不可用：可用模型资源暂时耗尽，请稍后重试或改用其他模型`, 'auto_mode_exhausted', { model: autoId, attempts, remediation: ['查看各候选的失败详情', '在「模型与路由 → 平台模型目录」确认候选模型已暴露且平台绑定启用', '在「轮换策略」确认账号可用且未全部冷却'] });
  }

  /** /v1/search：独立联网搜索入口（虚拟 Key 鉴权、限速、记录用量）。 */
  async #relaySearch(res, key, context, searchBody, started) {
    const query = String(searchBody?.query ?? searchBody?.q ?? '').trim();
    const limit = searchBody?.limit ?? searchBody?.max_results ?? searchBody?.maxResults ?? searchBody?.top_k;
    const agentic = searchBody?.agentic ?? searchBody?.summary;
    const limitNum = limit === undefined ? undefined : Math.max(1, Math.min(Number(limit) || 10, 20));
    try {
      const result = await this.searchWeb({ query, limit: limitNum, agentic: agentic === undefined || agentic === null ? undefined : Boolean(agentic) });
      context.provider = 'WorkBuddy';
      context.model = 'web-search';
      this.#recordRequest(context, { provider: 'WorkBuddy', upstreamId: null, model: 'web-search', status: 200, latencyMs: Date.now() - started, inputTokens: 0, outputTokens: 0 });
      const payload = {
        ok: true, query: result.query, mode: result.mode, limit: result.limit,
        results: result.sources.map(s => ({ title: s.title || '', url: s.url, snippet: s.snippet || '', ...(s.date ? { date: s.date } : {}) })),
        ...(result.summary ? { summary: result.summary } : {}),
        truncated: result.truncated === true,
        latencyMs: result.latencyMs, provider: PROVIDER_NAME,
      };
      sendJson(res, 200, payload);
      return { ok: true, status: 200 };
    } catch (error) {
      const status = error instanceof RelayError ? error.status : 502;
      const code = error instanceof RelayError ? error.code : 'web_search_failed';
      const message = safeError(error);
      this.#recordRequest(context, { provider: 'WorkBuddy', upstreamId: null, model: 'web-search', status, latencyMs: Date.now() - started, error: message });
      const publicSearchMessage = /no_account|没有可用/.test(`${code}${message}`) || /WorkBuddy|账号|冷却|凭据/.test(message) ? '联网搜索服务当前暂不可用，请稍后重试' : message;
      sendJson(res, status, { error: { message: publicSearchMessage, type: 'web_search_error', code: ['web_search_no_account', 'web_search_failed'].includes(code) ? 'search_unavailable' : code } });
      return { ok: false, status };
    }
  }

  async #relayAudio(kind, req, res, key, context, started) {
    try {
      if (kind === 'tts') {
        const raw = await readRequestBody(req, 1024 * 1024);
        let body = {};
        try { body = JSON.parse(raw.toString('utf8') || '{}'); assertBoundedUsageParams(body); } catch (e) { if (e instanceof RelayError) throw e; throw new RelayError(400, '请求体必须是有效 JSON', 'invalid_json'); }
        const input = String(body.input ?? body.text ?? '').trim();
        if (!input) throw new RelayError(400, '缺少 input 文本', 'invalid_request');
        const result = await synthesizeSpeech({ input, voice: body.voice, speed: body.speed ?? body.duration_factor });
        context.provider = 'ComfyFleet';
        context.model = 'kokoro-tts';
        this.#recordRequest(context, { provider: 'ComfyFleet', upstreamId: null, model: 'kokoro-tts', status: 200, latencyMs: Date.now() - started, inputTokens: 0, outputTokens: 0 });
        res.writeHead(200, {
          'Content-Type': result.contentType || 'audio/wav',
          'Content-Length': String(result.buffer.length),
          'Content-Disposition': `inline; filename="${String(result.filename || 'speech.wav').replace(/[^\w.\-]/g, '_')}"`,
        });
        res.end(result.buffer);
        return { ok: true, status: 200 };
      }
      const raw = await readRequestBody(req, 25 * 1024 * 1024);
      const ct = String(req.headers['content-type'] || '');
      let audio = null, filename = 'audio.wav', language = 'zh';
      if (ct.includes('multipart/form-data')) {
        const parsed = parseMultipart(raw, ct);
        if (!parsed) throw new RelayError(400, 'multipart 解析失败', 'invalid_request');
        const f = parsed.files.file || parsed.files.audio || Object.values(parsed.files)[0];
        if (!f) throw new RelayError(400, '缺少 file 字段', 'invalid_request');
        audio = f.data;
        filename = f.filename || 'audio.wav';
        language = String(parsed.fields.language || 'zh');
      } else {
        let body = {};
        try { body = JSON.parse(raw.toString('utf8') || '{}'); assertBoundedUsageParams(body); } catch (e) { if (e instanceof RelayError) throw e; throw new RelayError(400, '请求体必须是有效 JSON', 'invalid_json'); }
        const b64 = typeof body.audio_base64 === 'string' ? body.audio_base64 : (typeof body.audio === 'string' ? body.audio : '');
        if (b64) audio = Buffer.from(b64, 'base64');
        filename = String(body.filename || 'audio.wav');
        language = String(body.language || 'zh');
      }
      if (!audio || !audio.length) throw new RelayError(400, '缺少音频数据', 'invalid_request');
      const result = await transcribeAudio({ audio, filename, language });
      context.provider = 'ComfyFleet';
      context.model = 'sensevoice-asr';
      this.#recordRequest(context, { provider: 'ComfyFleet', upstreamId: null, model: 'sensevoice-asr', status: 200, latencyMs: Date.now() - started, inputTokens: 0, outputTokens: 0 });
      sendJson(res, 200, { text: result.text, task_no: result.taskNo });
      return { ok: true, status: 200 };
    } catch (error) {
      const status = error instanceof RelayError ? error.status : (error?.status || 502);
      const code = error instanceof RelayError ? error.code : (error?.code || 'audio_error');
      const message = safeError(error);
      this.#recordRequest(context, { provider: 'ComfyFleet', upstreamId: null, model: kind === 'tts' ? 'kokoro-tts' : 'sensevoice-asr', status, latencyMs: Date.now() - started, error: message });
      sendJson(res, status, { error: { message, type: code, code } });
      return { ok: false, status };
    }
  }

  async #relayModels(res, key, requestPath, context) {
    // 平台模型目录已暴露模型时，/v1/models 只返回管理员配置暴露的合并模型；
    // 未暴露任何模型时退回旧逻辑（聚合健康上游的模型清单）。
    this.ensureModelCatalog();
    const exposed = this.listExposedModels();
    if (exposed.length) {
      const cat = this.ensureModelCatalog();
      const auto = this.listAutoModeModels();
      const byId = new Map(cat.entries.map(e => [e.id, e]));
      // 排序：三档自动模式固定在最前（免费优先 → 速度优先 → 性能优先），
      // 其后模型按实时信用倍率由低到高（免费 0 倍率在最前）；无倍率数据的排最后。
      const AUTO_ORDER = { 'auto-free': 0, 'auto-speed': 1, 'auto-performance': 2 };
      const autoSorted = [...auto].sort((a, b) => (AUTO_ORDER[a.id] ?? 99) - (AUTO_ORDER[b.id] ?? 99));
      const modelItems = exposed.map(m => {
        const entry = byId.get(m.catalogId || m.id);
        const platformBinding = m.platform ? entry?.bindings?.[m.platform] : null;
        const bindings = platformBinding ? { [m.platform]: platformBinding } : (entry?.bindings || {});
        const ctx = Math.max(0, ...Object.values(bindings).map(b => Number(b?.contextWindow) || 0));
        const maxOut = Math.max(0, ...Object.values(bindings).map(b => Number(b?.maxTokens) || 0));
        const rates = Object.values(bindings).map(b => Number(b?.creditMultiplier)).filter(Number.isFinite);
        const inputSet = new Set();
        for (const b of Object.values(bindings)) for (const im of (Array.isArray(b?.input) ? b.input : [])) inputSet.add(String(im));
        const inputModalities = [...inputSet];
        const promotions = entry ? this.#entryPromo(entry) : { badges: [], current: null, discountMultiplier: undefined };
        const reasoning = entry ? this.#entryReasoning(entry) : null;
        const tagLabel = m.platform === 'workbuddy' ? 'wb' : (m.platform === 'trae' ? 'trae' : String(m.platform || ''));
        const displayName = m.platform ? `[${tagLabel}] ${entry ? this.#entryDisplayName(entry) : String(m.name || '').replace(/（[^）]*）$/, '')}` : (entry ? this.#entryDisplayName(entry) : m.name);
        return {
          id: m.id, object: 'model', created: 0, owned_by: PROVIDER_NAME, name: displayName, display_name: displayName, base_name: entry?.name || m.name,
          platforms: m.platforms, platform: m.platform || null, available: m.available,
          ...(ctx ? { context_length: ctx } : {}),
          ...(maxOut ? { max_output_tokens: maxOut } : {}),
          ...(inputModalities.length ? { input_modalities: inputModalities, input: inputModalities } : {}),
          ...(rates.length ? { credit_multiplier: Math.min(...rates) } : {}),
          ...(promotions.badges.length ? { badges: promotions.badges } : {}),
          ...(promotions.current ? { promotion: promotions.current } : {}),
          ...(promotions.discountMultiplier !== undefined ? { discount_multiplier: promotions.discountMultiplier } : {}),
          ...(reasoning && reasoning.supported ? { reasoning: { supported: true, efforts: reasoning.efforts, default_effort: reasoning.defaultEffort || null, allow_off: reasoning.allowOff === true }, reasoning_effort: { supported: true, efforts: reasoning.efforts.map(e => e.id), default: reasoning.defaultEffort || null, allow_off: reasoning.allowOff === true } } : {}),
        };
      });
      // 排序：三档自动模式 → wb 平台（名称 A-Z）→ trae 平台（名称 A-Z）。
      const PLATFORM_RANK = { workbuddy: 0, trae: 1 };
      const nameOf = (item) => String(item.name || item.id || '').toLowerCase();
      const platformOf = (item) => {
        if (Array.isArray(item.platforms) && item.platforms.length === 1) {
          const p = String(item.platforms[0]);
          if (p === 'workbuddy') return 'workbuddy';
          if (p === 'trae') return 'trae';
          return p;
        }
        return (item.id || '').endsWith('-wb') ? 'workbuddy' : (item.id || '').endsWith('-trae') ? 'trae' : '';
      };
      const modelSorted = [...modelItems].sort((a, b) => {
        const pa = PLATFORM_RANK[platformOf(a)] ?? 99;
        const pb = PLATFORM_RANK[platformOf(b)] ?? 99;
        if (pa !== pb) return pa - pb;
        const na = nameOf(a), nb = nameOf(b);
        if (na !== nb) return na.localeCompare(nb);
        return String(a.id).localeCompare(String(b.id));
      });
      const data = [
        ...autoSorted.map(m => ({ ...m, owned_by: PROVIDER_NAME, available: true })),
        ...modelSorted,
      ];
      sendJson(res, 200, { object: 'list', data });
      return { ok: true, status: 200, count: data.length };
    }
    const candidates = this.state.upstreams.filter(upstream => upstream.enabled !== false && upstream.status === 'healthy');
    if (!candidates.length) throw new RelayError(503, '没有可用的健康上游', 'no_healthy_upstream');
    const models = new Map();
    const results = await Promise.all(candidates.map(async upstream => {
      const started = Date.now();
      try {
        const response = await this.fetch(upstreamEndpoint(upstream.baseUrl, requestPath), {
          headers: {
            authorization: `Bearer ${this.#decrypt(upstream.apiKeyEncrypted)}`,
            accept: 'application/json',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(this.modelsTimeoutMs),
        });
        const json = await response.json();
        if (response.ok && Array.isArray(json?.data)) {
          for (const model of json.data) {
            if (model && typeof model.id === 'string' && !models.has(model.id)) models.set(model.id, model);
          }
        }
        this.#markUpstream(upstream, response.ok, response.ok ? '' : `HTTP ${response.status}`, Date.now() - started);
        this.#recordRequest(context, {
          provider: upstream.provider, upstreamId: upstream.id,
          status: response.status, latencyMs: Date.now() - started,
          error: response.ok ? '' : `HTTP ${response.status}`,
        });
        return response.ok;
      } catch (error) {
        this.#markUpstream(upstream, false, safeError(error), Date.now() - started);
        this.#recordRequest(context, {
          provider: upstream.provider, upstreamId: upstream.id,
          status: 502, latencyMs: Date.now() - started, error: safeError(error),
        });
        return false;
      }
    }));
    const data = [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
    sendJson(res, results.some(Boolean) ? 200 : 502, { object: 'list', data });
    return { ok: results.some(Boolean), status: results.some(Boolean) ? 200 : 502, count: data.length };
  }

  /**
   * 联网搜索：不经过模型对话、不消耗模型 token，直接用 WorkBuddy 账号的登录态调用
   * WorkBuddy 客户端的 agenttool 搜索接口（/agenttool/v1/search 快路径；agentic=true 时为
   * /agenttool/v1/agentic_search 的带引用综述）。按「账号轮换」策略逐账号尝试，账号级
   * 故障（401/429/5xx/会话失效）会记录失败并换下一个账号，成功后清零计数。
   * 返回 { ok, query, mode, sources:[{title,url,snippet,date?}], summary?, truncated?, attempts, latencyMs }。
   */
  async searchWeb({ query, limit, agentic, platformFilter } = {}) {
    const q = String(query || '').trim();
    if (!q) throw new RelayError(400, '搜索词 query 不能为空', 'invalid_query');
    if (this.state.settings.webSearchEnabled === false) {
      throw new RelayError(403, '联网搜索已在控制台关闭：请在「系统设置 → 联网搜索」开启', 'web_search_disabled');
    }
    const started = Date.now();
    const maxResults = Math.max(1, Math.min(Number(limit) || Number(this.state.settings.webSearchDefaultLimit) || 10, 20));
    const useAgentic = agentic === undefined || agentic === null ? this.state.settings.webSearchDefaultAgentic === true : Boolean(agentic);
    const pick = this.pickNextAccount({ platform: 'WorkBuddy', purpose: 'search' });
    if (!pick.ok || !Array.isArray(pick.candidates) || !pick.candidates.length) {
      throw new RelayError(503, `没有可用的 WorkBuddy 账号执行联网搜索：${pick.reason || '账号池为空'}`, 'web_search_no_account', {
        remediation: ['在控制台「账号管理」添加并启用 WorkBuddy 账号', '在「轮换策略」确认账号未全部处于冷却或停用', '如刚重置账号策略，可在「轮换策略 → 重置冷却」恢复'],
      });
    }
    const attempts = [];
    for (const candidate of pick.candidates) {
      const accountRec = this.#findAccount(candidate.id);
      const vault = readWorkBuddyVaultDocument(this.credDir, accountRec?.accountId || candidate.account || candidate.id);
      if (!vault || !vault.doc?.auth?.accessToken) {
        const msg = '找不到该 WorkBuddy 账号的 vault 凭据或 accessToken';
        attempts.push({ account: candidate.id, accountName: candidate.account, ok: false, status: 401, error: msg });
        this.recordAccountRotation(candidate.id, { ok: false, error: msg });
        continue;
      }
      const acctStarted = Date.now();
      const result = await searchWithWorkBuddyAccount({
        doc: vault.doc, query: q, maxResults, agentic: useAgentic,
        timeoutMs: Math.max(this.requestTimeoutMs, 30000),
        fetchImpl: this.fetch,
      });
      const latency = Date.now() - acctStarted;
      if (!result.ok) {
        if (result.accountFault) this.recordAccountRotation(candidate.id, { ok: false, error: result.error });
        attempts.push({ account: candidate.id, accountName: candidate.account, ok: false, status: result.status || 502, error: result.error, latencyMs: latency });
        continue;
      }
      this.recordAccountRotation(candidate.id, { ok: true });
      return {
        ok: true, query: q, mode: useAgentic ? 'agentic' : 'snippet', limit: maxResults,
        sources: result.sources || [], truncated: result.truncated === true,
        ...(result.summary ? { summary: result.summary } : {}),
        account: candidate.id, platform: 'WorkBuddy',
        attempts, latencyMs: Date.now() - started,
      };
    }
    const lastError = attempts.at(-1)?.error || '全部 WorkBuddy 账号均无法执行联网搜索';
    throw new RelayError(attempts.some(a => a.status === 429) ? 429 : 503, `联网搜索失败（已尝试 ${attempts.length} 个 WorkBuddy 账号）：${lastError}`, 'web_search_failed', {
      query: q, attempts, remediation: ['检查「账号管理」中 WorkBuddy 账号凭据是否有效（可点续期）', '查看「轮换策略」账号是否处于冷却', '稍后重试或改用精简模式（不带 agentic）'],
    });
  }

  /** 处理 /v1/models、/v1/chat/completions 与 /v1/responses。 */
  /** 为 /v1/* 响应附加 CORS 头：允许浏览器类客户端（Cherry Studio / 网页端）直接拉取模型与发起请求。 */
  #applyCors(req, res) {
    const origin = String(req?.headers?.origin || '');
    if (origin) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'Origin');
    } else {
      res.setHeader('access-control-allow-origin', '*');
    }
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    res.setHeader('access-control-allow-headers', 'authorization, content-type, accept, x-api-key, anthropic-version');
    res.setHeader('access-control-max-age', '86400');
  }

  async handleRelay(req, res, identity, requestPath) {
    const started = Date.now();
    this.#applyCors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return { ok: true, status: 204 };
    }
    const context = { keyId: null, provider: null, model: null, path: String(requestPath || ''), attempted: false };
    let key = null;
    try {
      if (!this.state.settings.gatewayEnabled) throw new RelayError(403, '网关已关闭', 'gateway_disabled');
      key = this.#resolveRelayKey(identity, req);
      if (!key) throw new RelayError(401, '虚拟密钥无效或已冻结', 'invalid_key');
      context.keyId = key.id;
      context.owner = key.owner || null;
      if (!key.scopes.includes('relay')) throw new RelayError(403, '密钥缺少 relay scope', 'insufficient_scope');
      this.#consumeRateAndCheckBudget(key, context);
      const parsedPath = new URL(String(requestPath || ''), 'http://relay.local');
      if (parsedPath.pathname === '/v1/models') {
        if (req.method !== 'GET') throw new RelayError(405, '模型列表仅支持 GET', 'method_not_allowed');
        return await this.#relayModels(res, key, String(requestPath), context);
      }
      if (parsedPath.pathname === '/v1/messages/count_tokens') {
        if (req.method !== 'POST') throw new RelayError(405, '该接口仅支持 POST', 'method_not_allowed');
        const { estimateAnthropicTokens } = await import('./anthropic.js');
        const b = await readRequestBody(req);
        let obj = {}; try { obj = JSON.parse(b.toString('utf8')); assertBoundedUsageParams(obj); } catch (e) { if (e instanceof RelayError) throw e; throw new RelayError(400, '请求体必须是有效 JSON', 'invalid_json'); }
        sendJson(res, 200, { input_tokens: estimateAnthropicTokens(obj) });
        return { ok: true, status: 200 };
      }
      // 独立联网搜索接口：不经过模型对话，直接调用搜索上游（不消耗模型 token）
      if (parsedPath.pathname === '/v1/search' || parsedPath.pathname === '/v1/web_search') {
        if (req.method !== 'POST' && req.method !== 'GET') throw new RelayError(405, '搜索接口仅支持 POST 或 GET', 'method_not_allowed');
        let searchBody = {};
        if (req.method === 'POST') {
          const raw = await readRequestBody(req);
          if (raw.length) { try { searchBody = JSON.parse(raw.toString('utf8')); } catch { throw new RelayError(400, '请求体必须是有效 JSON', 'invalid_json'); } }
        } else {
          for (const k of ['query', 'q']) if (parsedPath.searchParams.get(k)) searchBody.query = parsedPath.searchParams.get(k);
          if (parsedPath.searchParams.get('limit')) searchBody.limit = Number(parsedPath.searchParams.get('limit'));
          if (parsedPath.searchParams.get('agentic')) searchBody.agentic = ['1', 'true', 'yes'].includes(String(parsedPath.searchParams.get('agentic')).toLowerCase());
        }
        return await this.#relaySearch(res, key, context, searchBody, started);
      }
      if (parsedPath.pathname === '/v1/audio/speech' || parsedPath.pathname === '/v1/audio/transcriptions') {
        if (req.method !== 'POST') throw new RelayError(405, '该接口仅支持 POST', 'method_not_allowed');
        return await this.#relayAudio(parsedPath.pathname === '/v1/audio/speech' ? 'tts' : 'asr', req, res, key, context, started);
      }
      if (!['/v1/chat/completions', '/v1/responses', '/v1/messages'].includes(parsedPath.pathname)) {
        throw new RelayError(404, '不支持的网关路径', 'not_found');
      }
      if (req.method !== 'POST') throw new RelayError(405, '该接口仅支持 POST', 'method_not_allowed');
      if (parsedPath.pathname === '/v1/messages') {
        return await this.#relayAnthropicMessages(req, res, key, String(requestPath), context);
      }
      return await this.#relayCompletion(req, res, key, String(requestPath), context);
    } catch (error) {
      const status = error instanceof RelayError ? error.status : 502;
      const code = error instanceof RelayError ? error.code : 'upstream_error';
      if (!context.attempted) {
        this.#recordRequest(context, { status, latencyMs: Date.now() - started, error: safeError(error) });
      }
      if (context.reservationId && context.owner && this.userHooks && typeof this.userHooks.refund === 'function') {
        try { this.userHooks.refund(context.owner, { keyId: context.keyId, reservationId: context.reservationId, reason: code }); } catch { /* ignore */ }
      }
      const relayErr = error instanceof RelayError ? error : new RelayError(status, safeError(error), code);
      // 对外调用方只看到稳定的错误码与可读信息；内部尝试/账号/平台/冷却等细节只进服务端日志与审计。
      const publicBody = this.#relayErrorBody(relayErr);
      if (context.anthropic || String(requestPath || '').startsWith('/v1/messages')) {
        sendJson(res, status, { type: 'error', error: { type: publicBody.code || 'api_error', message: publicBody.message } });
      } else {
        sendJson(res, status, { error: publicBody });
      }
      return { ok: false, status, error: safeError(error), code };
    }
  }

  async runCheckins(accountId) {
    const explicit = accountId !== undefined && accountId !== null;
    const accounts = this.state.accounts.filter(account =>
      account.present !== false && account.enabled !== false && account.checkin?.enabled !== false
      && (!explicit || account.id === accountId || account.accountId === accountId));
    if (explicit && !this.#findAccount(accountId)) return { ok: false, results: [], error: '账号不存在' };
    const results = [];
    let recorded = false;
    for (const account of accounts) {
      const startedAt = nowIso();
      // 缺少处理器或平台本身不支持时只返回事实，不写历史也不改变签到状态。
      // 未显式注入处理器时视为「无处理器」，由外部调度器决定何时签到（测试/自定义注入语义）
      const pluginCheckin = this.credentials?.usePluginCheckin === true ? getProvider(account.platform)?.checkin : null;
      if (!CHECKIN_PLATFORMS.has(account.platform) || (!this.checkinHandler && !pluginCheckin)) {
        results.push({
          accountId: account.id,
          platform: account.platform,
          ok: false,
          status: 'unsupported',
          message: !CHECKIN_PLATFORMS.has(account.platform) ? '平台不支持签到' : '未配置签到插件',
        });
        continue;
      }
      let result;
      try {
        const returned = this.checkinHandler ? await this.checkinHandler(clone(account)) : await pluginCheckin(clone(account));
        result = {
          accountId: account.id,
          platform: account.platform,
          ok: returned?.ok === true,
          status: String(returned?.status || (returned?.ok === true ? 'success' : 'failed')),
          ...(returned?.credit !== undefined ? { credit: returned.credit } : {}),
          message: String(returned?.message || returned?.reason || '').slice(0, 300),
        };
      } catch (error) {
        result = { accountId: account.id, platform: account.platform, ok: false, status: 'error', message: safeError(error) };
      }
      // 处理器明确报告不支持时，同样不留下看似执行过的签到记录。
      if (result.status === 'unsupported') {
        results.push(result);
        continue;
      }
      const finishedAt = nowIso();
      account.checkin = {
        ...account.checkin,
        lastRunAt: finishedAt,
        lastStatus: result.status,
        lastError: result.ok ? '' : result.message,
      };
      // 轮换运行态：成功清零失败计数并解冷却；失败累计到阈值后进入冷却。
      this.recordAccountRotation(account.id, { ok: result.ok === true, error: result.ok ? '' : result.message });
      this.state.checkins.push({
        id: `chk_${crypto.randomBytes(12).toString('hex')}`,
        ...result,
        account: this.#displayAccountName(account),
        startedAt,
        finishedAt,
      });
      results.push(result);
      recorded = true;
    }
    if (recorded) {
      this.state.checkins = this.state.checkins.slice(-2000);
      this.#save();
      this.#audit('platform.checkins.run', accountId || 'all', results.every(item => item.ok));
    }
    return { ok: results.length > 0 && results.every(item => item.ok), results };
  }

  getCheckinHistory({ accountId, limit = 100 } = {}) {
    const count = Math.min(2000, Math.max(1, Number(limit) || 100));
    return clone(this.state.checkins
      .filter(item => !accountId || item.accountId === accountId)
      .slice(-count)
      .reverse());
  }

  checkinHistory(options) {
    return this.getCheckinHistory(options);
  }

  /**
   * 测试某账号-模型是否已恢复可用：临时解除冻结后发一次最小调用（不消耗 token 的极短请求，max_tokens=1）。
   * 成功 → 保持解冻并返回 ok；失败 → 重新冻结（继续倒计时）并返回错误。
   */
  async testAccountModelRecovery(accountId, modelId) {
    const account = this.#findAccount(accountId);
    if (!account) return { ok: false, error: '账号不存在' };
    const cat = this.ensureModelCatalog();
    const platformKey = account.platform === 'Trae' ? 'trae' : 'workbuddy';
    let binding = null, entry = null;
    for (const e of cat.entries) {
      const b = e.bindings?.[platformKey];
      if (!b) continue;
      if (e.id === modelId || b.modelId === modelId) { binding = b; entry = e; break; }
    }
    if (!binding) return { ok: false, error: '该账号所在平台没有此模型绑定' };
    const wasFrozen = this.getAccountModelFreeze(accountId, modelId);
    const savedFreeze = wasFrozen ? { ...wasFrozen } : null;
    this.unfreezeAccountModel(accountId, modelId, { reason: 'test' });
    const started = Date.now();
    try {
      const nativeId = binding.modelId || entry.id || modelId;
      let ok = false, status = 0, error = '';
      if (account.platform === 'WorkBuddy') {
        const vault = readWorkBuddyVaultDocument(this.credDir, account.accountId || account.account);
        if (!vault?.doc?.auth?.accessToken) { error = '缺少 WorkBuddy 凭据'; }
        else {
          const salt = readWorkBuddySalt(this.credDir, this.dataDir);
          const direct = await chatWithWorkBuddyAccount({
            doc: vault.doc, salt, modelId: nativeId,
            parsedBody: { messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 },
            timeoutMs: Math.max(15000, this.requestTimeoutMs),
          });
          ok = direct.ok === true;
          status = direct.status || 0;
          if (!ok) error = direct.error || '调用失败';
        }
      } else {
        const cfg = this.getLocalGatewayConfig();
        if (!cfg.configured) error = '未配置 DSH 聚合网关，无法测试';
        else {
          const response = await this.fetch(`${cfg.url}/v1/chat/completions`, {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}`, accept: 'application/json' },
            body: JSON.stringify({ model: `${platformKey}/${nativeId}`, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false }),
            redirect: 'error', signal: AbortSignal.timeout(Math.max(15000, this.requestTimeoutMs)),
          });
          status = response.status; ok = response.ok;
          if (!ok) { const t = await response.text().catch(() => ''); error = `HTTP ${response.status}${t ? ' · ' + t.slice(0, 160) : ''}`; }
          else { await response.text().catch(() => ''); }
        }
      }
      if (ok) {
        this.unfreezeAccountModel(accountId, modelId, { reason: 'test-recovered' });
        return { ok: true, status, latencyMs: Date.now() - started };
      }
      if (savedFreeze) { this.#freezeMap()[this.#freezeKey(accountId, modelId)] = { ...savedFreeze }; this.#save(); }
      else this.freezeAccountModel(accountId, modelId, { reason: status === 429 ? 'rate_limit' : 'unavailable', error: error || '测试失败', platform: account.platform });
      return { ok: false, status, error: error || '仍不可用', latencyMs: Date.now() - started };
    } catch (e) {
      if (savedFreeze) { this.#freezeMap()[this.#freezeKey(accountId, modelId)] = { ...savedFreeze }; this.#save(); }
      return { ok: false, error: safeError(e), latencyMs: Date.now() - started };
    }
  }

  /**
   * 账号-模型状态巡检（无 token 消耗：只读平台接口，不发聊天请求、不消耗积分）。
   *  1) 账号级只读探测（复用 #probeOne）→ 账号健康状态；
   *  2) 到恢复时间的账号-模型冻结：账号可用则解冻恢复，重新回到可调用目录；
   *  3) 只读余额接口：余额 <= 0 时冻结该账号所有「非免费」模型（倍率>0），免费模型（倍率=0）保留；余额恢复则解冻因 quota 冻结的模型。
   * 注意：绝不以“平台目录里没看到某模型”来冻结账号-模型——平台目录接口只返回部分内部模型名，
   * 用它判可见性会大量误冻结。模型临时不可用只由真实调用的失败结果来冻结（recordAccountModelOutcome）。
   */
  async probeAccountModels({ timeoutMs = 20000 } = {}) {
    if (this.state.settings.modelProbeEnabled === false) {
      return { ok: true, skipped: true, reason: 'modelProbeEnabled=false', checked: 0, frozen: 0, recovered: 0 };
    }
    const started = Date.now();
    const accounts = this.state.accounts.filter(a => a.present !== false && a.enabled !== false);
    const now = Date.now();
    let frozenCount = 0, recoveredCount = 0, unavailableAccounts = 0;
    const details = [];
    for (const account of accounts) {
      // 1) 账号级只读探测（不发聊天请求、不消耗积分）
      let probe;
      try { probe = await this.#probeOne(account); } catch (e) { probe = { ok: false, status: 'error', error: safeError(e) }; }
      const accountOk = probe && (probe.ok === true || probe.status === 'active');
      if (!accountOk) { unavailableAccounts += 1; details.push({ accountId: account.id, account: account.account, platform: account.platform, ok: false, error: probe?.error || '不可用' }); continue; }

      // 2) 到期解冻：到达恢复时间且账号可用的账号-模型 → 恢复可用
      for (const [key, rec] of Object.entries(this.#freezeMap())) {
        if (rec.accountId !== account.id) continue;
        if (Number(rec.frozenUntil || 0) <= now) {
          delete this.#freezeMap()[key];
          recoveredCount += 1;
        }
      }

      // 3) 余额耗尽检查（只读余额接口）
      let balance = null;
      try { balance = await this.#readAccountBalance(account, timeoutMs); } catch { /* 余额读不到不影响巡检 */ }
      if (balance !== null && Number.isFinite(balance)) {
        if (Number(balance) <= 0) {
          const list = this.freezeAccountNonFreeModels(account.id, { error: '账号积分已耗尽', platform: account.platform });
          frozenCount += list.length;
        } else {
          // 余额恢复：解冻因 quota 冻结的模型
          for (const [key, rec] of Object.entries(this.#freezeMap())) {
            if (rec.accountId === account.id && rec.reason === 'quota') {
              delete this.#freezeMap()[key];
              recoveredCount += 1;
            }
          }
        }
      }
      details.push({ accountId: account.id, account: account.account, platform: account.platform, ok: true, balance });
    }
    this.state.modelProbe = { lastRunAt: nowIso(), durationMs: Date.now() - started, accounts: accounts.length, frozen: frozenCount, recovered: recoveredCount, unavailableAccounts };
    this.#save();
    this.#audit('platform.account_models.probe', `${accounts.length} accounts, frozen ${frozenCount}, recovered ${recoveredCount}`);
    return { ok: true, checked: accounts.length, frozen: frozenCount, recovered: recoveredCount, unavailableAccounts, lastRunAt: this.state.modelProbe.lastRunAt, details };
  }

  /** 只读读取账号积分余额（不消耗积分）。读不到返回 null。 */
  async #readAccountBalance(account, timeoutMs = 20000) {
    try {
      if (account.platform === 'WorkBuddy') {
        const vault = readWorkBuddyVaultDocument(this.credDir, account.accountId || account.account);
        const doc = vault?.doc;
        if (!doc?.auth?.accessToken) return null;
        const global = String(doc.auth?.domain || '').includes('.workbuddy.ai');
        const base = global ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
        const p2 = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
        const now = Date.now();
        const r = await this.fetch(`${base}/v2/billing/meter/get-user-resource`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${doc.auth.accessToken}`, Accept: 'application/json', 'Content-Type': 'application/json',
            'User-Agent': 'WorkBuddy', 'X-Requested-With': 'XMLHttpRequest', 'X-CodeBuddy-Request': '1',
            Origin: base, Referer: `${base}/`,
            ...(doc.account?.uid ? { 'X-User-Id': String(doc.account.uid) } : {}),
            ...(doc.auth?.domain ? { 'X-Domain': doc.auth.domain } : {}),
          },
          body: JSON.stringify({ PageNumber: 1, PageSize: 100, ProductCode: 'p_tcaca', Status: [0, 3], PackageEndTimeRangeBegin: p2(now), PackageEndTimeRangeEnd: p2(now + 365 * 86400000) }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!r.ok) return null;
        const j = await r.json();
        const d = j?.data?.Response?.Data ?? j?.data?.Data ?? {};
        let total = 0, any = false;
        for (const a of (Array.isArray(d.Accounts) ? d.Accounts : [])) {
          any = true;
          const cyc = Number(a.CycleCapacitySizePrecise ?? a.CycleCapacitySize ?? 0);
          const cap = Number(a.CapacitySizePrecise ?? a.CapacitySize ?? 0);
          const remain = (cyc > 0 && cyc < cap) ? Number(a.CycleCapacityRemainPrecise ?? a.CycleCapacityRemain ?? 0) : Number(a.CapacityRemainPrecise ?? a.CapacityRemain ?? 0);
          total += Number.isFinite(remain) ? Math.max(0, remain) : 0;
        }
        return any ? total : null;
      }
      if (account.platform === 'Trae') {
        const file = path.join(this.credDir, '.trae-auth.cn.json');
        const pool = JSON.parse(fs.readFileSync(file, 'utf8'));
        const cred = (pool.credentials || []).find(c => String(c.userId) === String(account.accountId));
        if (!cred?.accessToken) return null;
        const host = String(cred.host || 'https://api.trae.cn');
        const r = await this.fetch(`${host}/trae/api/v2/pay/web_user_ent_usage`, {
          method: 'POST', headers: { Authorization: `Cloud-IDE-JWT ${cred.accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ require_usage: true }), signal: AbortSignal.timeout(timeoutMs),
        });
        if (!r.ok) return null;
        const j = await r.json();
        const v = Number(j?.total_balance);
        return Number.isFinite(v) ? v : null;
      }
    } catch { return null; }
    return null;
  }

  /**
   * 账号可用性检测（单账号 / 全部）：不发模型请求、不消耗积分，用平台只读接口验证凭据是否仍可用。
   *  WorkBuddy：调用 checkin-activity-status（只读）→ HTTP 200 且 code=0 视为可用；401/40x 鉴权失败标记不可用。
   *  Trae：调用 pay/query_user_usage_group_by_session（只读，近 1 天 1 条记录）→ 200 视为可用。
   * 结果写入 account.status / account.lastProbeAt / account.lastProbeError，并同步 healthy。
   */
  async #probeOne(account) {
    const at = nowIso();
    let status = 'active', healthy = true, error = '';
    try {
      if (account.platform === 'WorkBuddy') {
        const doc = readWorkBuddyVaultDocument(this.credDir, account.accountId || account.account);
        const token = doc?.doc?.auth?.accessToken;
        if (!token) { healthy = false; status = 'invalid'; error = '缺少 WorkBuddy accessToken'; }
        else {
          const base = String(doc.doc.auth.domain || '').includes('.workbuddy.ai') ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
          const r = await this.fetch(`${base}/v2/billing/meter/checkin-activity-status`, {
            method: 'POST', headers: {
              Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json',
              'User-Agent': 'WorkBuddy', 'X-Requested-With': 'XMLHttpRequest', 'X-CodeBuddy-Request': '1',
              Origin: base, Referer: `${base}/`, ...(doc.doc.account?.uid ? { 'X-User-Id': String(doc.doc.account.uid) } : {}),
              ...(doc.doc.auth?.domain ? { 'X-Domain': doc.doc.auth.domain } : {}),
            },
            body: '{}', signal: AbortSignal.timeout(15000),
          });
          const j = await r.json().catch(() => null);
          if (r.status === 401 || r.status === 403) { healthy = false; status = 'invalid'; error = `鉴权失败 HTTP ${r.status}`; }
          else if (!r.ok) { healthy = false; status = 'error'; error = `状态查询失败 HTTP ${r.status}`; }
          else if (j && typeof j.code === 'number' && j.code !== 0) { healthy = false; status = 'error'; error = `平台返回 code=${j.code}${j.msg ? ' · ' + String(j.msg).slice(0, 80) : ''}`; }
        }
      } else if (account.platform === 'Trae') {
        const file = path.join(this.credDir, '.trae-auth.cn.json');
        const pool = JSON.parse(fs.readFileSync(file, 'utf8'));
        const cred = (pool.credentials || []).find(c => String(c.userId) === String(account.accountId));
        if (!cred?.accessToken) { healthy = false; status = 'invalid'; error = '缺少 Trae accessToken'; }
        else {
          const r = await this.fetch('https://api.trae.cn/trae/api/v1/pay/query_user_usage_group_by_session', {
            method: 'POST', headers: {
              Authorization: `Cloud-IDE-JWT ${cred.accessToken}`, 'X-Ide-Token': cred.accessToken,
              'x-plugin-channel': 'icube-ai', 'User-Agent': 'Trae/0.1.51', 'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
              'x-app-version-code': '0.1.51', 'x-ide-version-code': '0.1.51', 'x-custom-trace-id': crypto.randomBytes(16).toString('hex'),
              'request-traffic-type': 'prod', 'Content-Type': 'application/json', Origin: 'https://www.trae.cn', Referer: 'https://www.trae.cn/',
            },
            body: JSON.stringify({ start_time: Math.floor(Date.now() / 1000) - 86400, end_time: Math.floor(Date.now() / 1000), page_size: 1, page_num: 1, usage_type: [7] }),
            signal: AbortSignal.timeout(15000),
          });
          if (r.status === 401 || r.status === 403) { healthy = false; status = 'invalid'; error = `鉴权失败 HTTP ${r.status}`; }
          else if (!r.ok) { healthy = false; status = 'error'; error = `状态查询失败 HTTP ${r.status}`; }
        }
      } else if (account.platform === 'MiniMax') {
        const file = path.join(this.credDir, '.minimax-code-pool.json');
        let token = '';
        try {
          const pool = JSON.parse(fs.readFileSync(file, 'utf8'));
          const rec = (pool.accounts || []).find(a =>
            String(a.id) === String(account.accountId) || String(a.label) === String(account.account));
          token = String(rec?.credential?.accessToken || '');
        } catch { /* 凭据文件缺失或解析失败，按缺少凭据处理 */ }
        if (!token) { healthy = false; status = 'invalid'; error = '缺少 MiniMax accessToken'; }
        else {
          const verify = getProvider('MiniMax')?.credentials?.verify;
          if (typeof verify !== 'function') {
            healthy = false; status = 'error'; error = 'MiniMax 凭据校验插件未启用';
          } else {
            const r = await verify({ accessToken: token });
            if (r?.status === 401 || r?.status === 403) { healthy = false; status = 'invalid'; error = `鉴权失败 HTTP ${r.status}`; }
            else if (!r?.ok) { healthy = false; status = 'error'; error = r?.error || `状态查询失败 HTTP ${r?.status ?? 'unknown'}`; }
            else { healthy = true; status = 'active'; }
          }
        }
      } else {
        // 通用：按供应商插件的 probe 能力探测（如 deepseek-web），核心不写死平台协议
        const plugin = getProvider(account.platform);
        if (typeof plugin?.probe === 'function') {
          const r = await plugin.probe(account);
          if (!r?.ok) {
            healthy = false;
            status = r?.status === 401 || r?.status === 403 ? 'invalid' : 'error';
            error = r?.error || `凭据校验失败 HTTP ${r?.status ?? 'unknown'}`;
          }
        } else {
          healthy = false; status = 'error'; error = '不支持的平台';
        }
      }
    } catch (e) {
      healthy = false; status = 'error'; error = String(e?.message || e).slice(0, 160);
    }
    const exp = Number(account.expiresAtMs || 0);
    if (healthy && exp && exp < Date.now()) { healthy = false; status = 'expired'; error = '凭据已过期'; }
    // 7 天内到期：标记 expiring（仍算健康可用，但给出预警，供前端与概览统一展示）
    const expiringSoon = healthy && exp > Date.now() && exp - Date.now() <= 7 * 86400000;
    if (expiringSoon && !error) error = '凭据将在 7 天内到期，请及时续期';
    account.status = healthy ? 'active' : status;
    account.healthy = healthy && account.present !== false;
    account.expiringSoon = expiringSoon;
    account.lastProbeAt = at;
    account.lastProbeError = error;
    return { id: account.id, platform: account.platform, account: account.account, ok: healthy, status, error, expiringSoon, probeAt: at };
  }

  /** 检测单个账号可用性。 */
  async probeAccount(id) {
    const account = this.#findAccount(id);
    if (!account || account.present === false) return null;
    const result = await this.#probeOne(account);
    this.#save();
    this.#audit('platform.account.probe', `${account.id}:${result.ok ? 'ok' : result.error}`);
    return { ...result, accountState: this.getAccount(id) };
  }

  /** 一键检测全部账号可用性（并发 4，避免触发平台频控）。 */
  async probeAllAccounts() {
    const targets = this.state.accounts.filter(a => a.present !== false);
    const results = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        const account = targets[cursor++];
        results.push(await this.#probeOne(account));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, targets.length) }, () => worker()));
    this.#save();
    this.#audit('platform.account.probe_all', `${results.filter(r => r.ok).length}/${results.length}`);
    return { ok: true, total: results.length, available: results.filter(r => r.ok).length, unavailable: results.filter(r => !r.ok).length, results, accounts: this.listAccounts() };
  }

  /** 为某账号重新发起授权登录：WorkBuddy 直接返回授权链接；Trae 返回 PKCE 授权链接。 */
  async reauthorizeAccount(id) {
    const account = this.#findAccount(id);
    if (!account) return { ok: false, error: '账号不存在' };
    const provider = getProvider(account.platform);
    if (provider?.login?.start) {
      const opts = account.platform === 'Trae'
        ? {}
        : { region: String(account.domain || '').includes('.workbuddy.ai') ? 'global' : 'cn' };
      const r = await provider.login.start(opts);
      return r.ok ? { ...r, platform: provider.name, account: account.account, accountId: account.accountId } : r;
    }
    return { ok: false, error: `${provider?.name || account.platform} 插件不提供浏览器授权登录，请使用手动导入 accessToken` };
  }

  async refreshAccount(id) {
    const before = this.#findAccount(id);
    if (!before) return { ok: false, error: '账号不存在', accountState: null };
    let returned;
    try {
      if (this.refreshHandler) returned = await this.refreshHandler(clone(before));
      else if (this.refreshAllCredentials) returned = await this.refreshAllCredentials({ force: true });
      else returned = { ok: false, error: '未配置刷新处理器' };
      this.reloadAccounts();
      const candidates = Array.isArray(returned?.results) ? returned.results : [returned];
      const samePlatform = (a, b) => !a || !b || String(a).toLowerCase() === String(b).toLowerCase();
      const matched = candidates.find(item => item && (
        item.id === before.id
        || (item.accountId && item.accountId === before.accountId && samePlatform(item.platform, before.platform))
        || (item.account && item.account === before.account && samePlatform(item.platform, before.platform))
      )) || (this.refreshHandler && returned ? returned : null);
      let result = matched;
      if (!result) {
        // 该账号没有 refreshToken 或刷新接口没有返回它：给出明确原因，避免误报续期成功
        result = before.refreshable === false
          ? { ok: false, error: '该账号没有 refreshToken（无法自动续期）；请重新导入带 refreshToken 的凭据或重新登录该平台' }
          : { ok: false, error: '刷新结果中未找到该账号；该凭据可能不支持续期，请重新导入凭据' };
      }
      if (result.ok !== true && !result.error) {
        result = { ...result, error: before.refreshRevoked === true ? 'refresh token 已被平台吊销，请点「重新授权」重新登录'
          : before.refreshable === false ? '该账号没有可用的 refreshToken，请点「重新授权」重新登录' : '刷新失败' };
      }
      this.#audit('platform.account.refresh', before.id, result.ok === true);
      return { ...result, accountState: this.getAccount(before.id) };
    } catch (error) {
      this.#audit('platform.account.refresh', before.id, false);
      return { ok: false, error: safeError(error), accountState: this.getAccount(before.id) };
    }
  }

  /**
   * 自动签到：号池内已启用且允许自动签到的账号，每天签一次。
   *  - 今天已经成功（claimed/already）的账号当天不再重复请求；
   *  - 今天失败过的账号按「失败冷却」间隔（默认 1 小时）再试，避免刷接口；
   *  - 跨天后重新开始新一轮。
   */
  /** 自动签到单轮调度（供定时器与测试调用）。 */
  async automaticCheckinTick() {
    return await this.#automaticCheckins();
  }

  async #automaticCheckins() {
    const now = Date.now();
    const day = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
    const interval = Math.max(1000, Number(this.state.settings.checkinIntervalMs) || 5 * 60000);
    const pending = [];
    for (const account of this.state.accounts) {
      if (!account.present || !account.enabled || account.checkin?.enabled === false) continue;
      const ck = account.checkin || {};
      const lastStatus = String(ck.lastStatus || '');
      const lastAt = ck.lastRunAt ? Date.parse(ck.lastRunAt) : 0;
      const lastDay = lastAt ? new Date(lastAt + 8 * 3600_000).toISOString().slice(0, 10) : '';
      if (lastDay === day && (lastStatus === 'claimed' || lastStatus === 'already')) continue;
      if (lastAt && now - lastAt < interval) continue;
      pending.push(account);
    }
    // 每轮只签一个账号；定时器按 checkinIntervalMs 触发，从而实现各账号按设定间隔逐一错峰签到
    if (pending.length) await this.runCheckins(pending[0].id);
  }

  async #automaticRefresh() {
    try {
      if (this.refreshAllCredentials) await this.refreshAllCredentials({ aheadMs: this.state.settings.refreshAheadMs });
      this.reloadAccounts();
    } catch (error) {
      this.#audit('platform.credentials.refresh', safeError(error), false);
    }
  }

  #schedule(callback, intervalMs) {
    const timer = setInterval(async () => {
      if (this.automaticRunning) return;
      this.automaticRunning = true;
      try { await callback(); } catch (error) { this.#audit('platform.timer', safeError(error), false); }
      finally { this.automaticRunning = false; }
    }, intervalMs);
    timer.unref();
    this.timers.add(timer);
  }

  start() {
    if (this.started) return this;
    this.started = true;
    if (this.state.settings.checkinEnabled) {
      // 每 checkinIntervalMs 签一个待签账号，逐一错峰
      this.#schedule(() => this.#automaticCheckins(), Math.max(1000, Number(this.state.settings.checkinIntervalMs) || 5 * 60000));
      const kickCheckin = setTimeout(() => { void this.#automaticCheckins().catch(() => {}); }, 3000);
      kickCheckin.unref();
      this.timers.add(kickCheckin);
    }
    if (this.state.settings.refreshEnabled) {
      // 每分钟检查一次各账号是否进入「到期前 refreshAheadMs」窗口
      this.#schedule(() => this.#automaticRefresh(), Math.max(1000, Number(this.state.settings.refreshIntervalMs) || 60000));
    }
    if (this.state.settings.rateRefreshEnabled !== false) {
      this.#schedule(() => this.refreshPlatformRates(), Number(this.state.settings.rateRefreshIntervalMs) || 6 * 3600000);
      // 启动后延迟 5 秒做一次费率刷新（不阻塞服务启动）
      const kick = setTimeout(() => { void this.refreshPlatformRates().catch(() => {}); }, 5000);
      kick.unref();
      this.timers.add(kick);
    }
    // WorkBuddy 免费模型 24h 配额窗口自动激活：到点（24h01m）用最小 token 发一次请求重新开始计时
    this.#schedule(() => this.#freeQuotaTick(), 60 * 1000);
    const kickFree = setTimeout(() => { void this.#freeQuotaTick().catch(() => {}); }, 20000);
    kickFree.unref();
    this.timers.add(kickFree);
    if (this.state.settings.modelProbeEnabled !== false) {
      this.#schedule(() => this.probeAccountModels(), Number(this.state.settings.modelProbeIntervalMs) || 10 * 60 * 1000);
      const kickProbe = setTimeout(() => { void this.probeAccountModels().catch(() => {}); }, 8000);
      kickProbe.unref();
      this.timers.add(kickProbe);
    }
    return this;
  }

  stop() {
    for (const timer of this.timers) clearInterval(timer);
    this.timers.clear();
    this.started = false;
    return this;
  }

  getGatewayLogs({ limit = 100, keyId, provider, from, to } = {}) {
    const clauses = [];
    const parameters = [];
    if (keyId) { clauses.push('key_id = ?'); parameters.push(keyId); }
    if (provider) { clauses.push('provider = ?'); parameters.push(provider); }
    if (from) { clauses.push('created_at >= ?'); parameters.push(from); }
    if (to) { clauses.push('created_at <= ?'); parameters.push(to); }
    const count = Math.min(2000, Math.max(1, Number(limit) || 100));
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`
      SELECT id, key_id AS keyId, provider, model, status,
             latency_ms AS latencyMs, input_tokens AS inputTokens,
             output_tokens AS outputTokens, upstream_id AS upstreamId,
             account_id AS accountId, account_name AS accountName,
             owner, path, error, created_at AS createdAt
      FROM requests ${where} ORDER BY id DESC LIMIT ?
    `).all(...parameters, count);
  }

  gatewayLogs(options) {
    return this.getGatewayLogs(options);
  }

  getStats() {
    const totals = this.db.prepare(`
      SELECT COUNT(*) AS requests,
             COALESCE(SUM(input_tokens), 0) AS inputTokens,
             COALESCE(SUM(output_tokens), 0) AS outputTokens,
             COALESCE(AVG(latency_ms), 0) AS averageLatencyMs,
             COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
      FROM requests
    `).get();
    const byProvider = this.db.prepare(`
      SELECT provider, COUNT(*) AS requests,
             COALESCE(SUM(input_tokens), 0) AS inputTokens,
             COALESCE(SUM(output_tokens), 0) AS outputTokens
      FROM requests GROUP BY provider ORDER BY requests DESC
    `).all();
    return {
      gateway: totals,
      byProvider,
      accounts: this.state.accounts.length,
      healthyUpstreams: this.state.upstreams.filter(item => item.enabled && item.status === 'healthy').length,
      activeKeys: this.state.virtualKeys.filter(item => item.enabled && !item.revokedAt).length,
    };
  }

  stats() {
    return this.getStats();
  }

  getOverview() {
    const accounts = this.state.accounts.filter(item => item.present !== false);
    const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const todayCheckins = this.state.checkins.filter(item => String(item.finishedAt || '').startsWith(day));
    const since = new Date(Date.now() - 86400_000).toISOString();
    const requests24h = this.db.prepare('SELECT COUNT(*) AS count, SUM(CASE WHEN status < 400 THEN 1 ELSE 0 END) AS ok FROM requests WHERE created_at >= ?').get(since);
    const byPlatform = {};
    for (const account of accounts) {
      const row = byPlatform[account.platform] || (byPlatform[account.platform] = { platform: account.platform, total: 0, healthy: 0, enabled: 0 });
      row.total += 1;
      if (account.healthy) row.healthy += 1;
      if (account.enabled) row.enabled += 1;
    }
    const nowMs = Date.now();
    const expiring7d = accounts.filter(item => {
      const exp = Number(item.expiresAtMs || 0);
      return exp > nowMs && exp - nowMs <= 7 * 86400000;
    }).length;
    const expired = accounts.filter(item => {
      const exp = Number(item.expiresAtMs || 0);
      return exp > 0 && exp <= nowMs;
    }).length;
    return {
      accounts: {
        total: accounts.length,
        healthy: accounts.filter(item => item.healthy).length,
        enabled: accounts.filter(item => item.enabled).length,
        expiring7d,
        expired,
        expiryWindowDays: 7,
        byPlatform: Object.values(byPlatform),
      },
      checkins: (() => {
        const okStatus = (st) => ['claimed', 'success', 'ok', '成功', '成功领取'].includes(String(st || '').toLowerCase());
        const claimedList = todayCheckins.filter(item => item.ok === true && okStatus(item.status));
        const byAccount = new Map();
        for (const item of claimedList) {
          const key = `${item.platform || ''}|${item.accountId || item.account || ''}`;
          const prev = byAccount.get(key) || 0;
          byAccount.set(key, Math.max(prev, Number(item.credit) || 0));
        }
        const gainedToday = [...byAccount.values()].reduce((a, b) => a + b, 0);
        const dailyByPlatform = {};
        for (const [key, credit] of byAccount) {
          const pf = key.split('|')[0] || '未知';
          dailyByPlatform[pf] = (dailyByPlatform[pf] || 0) + credit;
        }
        return {
          today: todayCheckins.length,
          claimed: claimedList.length,
          already: todayCheckins.filter(item => item.status === 'already').length,
          failed: todayCheckins.filter(item => !item.ok && item.status !== 'unsupported').length,
          successAccounts: byAccount.size,
          gainedToday,
          dailyByPlatform,
        };
      })(),
      gateway: {
        requests24h: Number(requests24h.count || 0),
        successRate: requests24h.count ? Math.round(Number(requests24h.ok || 0) / Number(requests24h.count) * 1000) / 10 : 100,
        activeUpstreams: this.state.upstreams.filter(item => item.enabled && item.status === 'healthy').length,
        upstreams: this.listUpstreams(),
        requests: this.getGatewayLogs({ limit: 8 }),
      },
      legacyDashboardUrl: '/?legacy=1',
      adapters: this.getAdapters(),
    };
  }

  getAdapters() {
    const base = this.state.settings.publicBaseUrl || process.env.PUBLIC_BASE_URL || 'http://localhost:3100';
    return [
      { id: 'native', name: `${PROVIDER_NAME} 内置网关`, type: 'openai', baseUrl: `${base}/v1`, enabled: true, description: '直接管理上游连接、流式转发与故障切换。' },
      { id: 'omniroute', name: 'OmniRoute', type: 'omniroute', baseUrl: `${base}/v1`, enabled: false, description: '把本服务注册为 OmniRoute 的 OpenAI-compatible provider。' },
      { id: 'ofm', name: 'Our Free Model', type: 'ofm', baseUrl: `${base}/v1`, enabled: false, description: '在聚合渠道中新增 OpenAI 兼容端点，并填入独立转发 Key。' },
    ];
  }

  overview() {
    return {
      settings: this.getSettings(),
      accounts: this.listAccounts(),
      upstreams: this.listUpstreams(),
      virtualKeys: this.listVirtualKeys(),
      recentCheckins: this.getCheckinHistory({ limit: 20 }),
      syncErrors: [...this.state.syncErrors],
      stats: this.getStats(),
    };
  }

  close() {
    this.stop();
    this.db.close();
  }
}
