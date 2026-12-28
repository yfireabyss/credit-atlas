// 平台模型费率刷新：从 WorkBuddy / Trae 的官方目录接口读取实时倍率（credit multiplier），
// 写回统一模型目录的 bindings.creditMultiplier，使模型列表排序与自动模式候选顺序
// 跟随平台对倍率的调整而变化。
//
// 只做只读请求，不消耗积分；任何失败都保留目录中原有倍率，不会把费率清空或置 0。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizePromoFeed } from './promos.js';

const PRODUCT_UA = 'WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0';
const TRAE_APP_ID = '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8';
const TRAE_VERSION = '3.4.38';
const TRAE_VERSION_CODE = '20261124';
const TRAE_CN_CHAT_BASE = 'https://trae-api-cn.mchost.guru';
const TRAE_SG_CHAT_BASE = 'https://coresg-normal.trae.ai';
const TRAE_FUNCTIONS = ['solo_work_remote', 'solo_work_lite', 'solo_agent_remote', 'chat_v3', 'solo_coder'];

/**
 * 解析 WorkBuddy 目录里模型的 reasoning 对象（两网关实测的两种写法都接受）：
 *  - 复数写法：{ supportedEfforts:[...], defaultEffort, canDisableThinking }
 *  - 单数写法：{ effort:"medium", summary:"auto" }（只声明默认档，实测这些模型接受完整档位阶梯）
 * 返回 { supportedEfforts, defaultEffort, canDisableThinking } 或 undefined。
 */
export const REASONING_EFFORT_LADDER = ['low', 'medium', 'high', 'xhigh', 'max'];
export function parseWorkBuddyReasoning(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const effort = typeof value.effort === 'string' ? value.effort.trim() : undefined;
  let supported = Array.isArray(value.supportedEfforts) ? value.supportedEfforts.filter(x => typeof x === 'string' && x.trim() !== '') : undefined;
  if (!supported && effort) supported = [...REASONING_EFFORT_LADDER];
  const defaultEffort = typeof value.defaultEffort === 'string' ? value.defaultEffort.trim() : effort;
  const canDisableThinking = typeof value.canDisableThinking === 'boolean' ? value.canDisableThinking : undefined;
  if (!supported && !defaultEffort && canDisableThinking === undefined) return undefined;
  const out = {};
  if (supported && supported.length) out.supportedEfforts = [...new Set(supported)];
  if (defaultEffort) out.defaultEffort = defaultEffort;
  if (canDisableThinking !== undefined) {
    out.canDisableThinking = canDisableThinking;
    out.allowOff = canDisableThinking === true;
  }
  return out;
}

/** 解析 WorkBuddy 目录中的 credits 字符串（形如 "x0.79 credits" / "x0.00"）。 */
export function parseWorkBuddyCredits(value) {
  if (typeof value !== 'string') return undefined;
  const m = /x\s*([0-9]*\.?[0-9]+)/i.exec(value);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** 解析 Trae 的 display_contact_config → consumption_rate.data.rate（已含折扣）。 */
export function parseTraeRate(displayContactConfig) {
  let cc = displayContactConfig;
  if (typeof cc === 'string') {
    try { cc = JSON.parse(cc); } catch { return undefined; }
  }
  if (!cc || typeof cc !== 'object') return undefined;
  const cr = cc.consumption_rate;
  if (!cr || typeof cr !== 'object' || cr.enable !== true) return undefined;
  const rate = Number(cr.data?.rate);
  return Number.isFinite(rate) && rate >= 0 ? rate : undefined;
}

function listWorkBuddyVault(credDir) {
  const dir = path.join(credDir, 'workbuddy-vault/cn');
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')); } catch { return []; }
  const docs = [];
  for (const name of names) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (doc?.auth?.accessToken && doc?.account?.uid) docs.push(doc);
    } catch { /* 忽略损坏文件 */ }
  }
  return docs;
}

/** 读取 WorkBuddy 实时倍率：合并 /v3/config 与 /v2/enterprises/personal/models 两份目录（/v3 优先，旧目录补缺）。 */
export async function fetchWorkBuddyRates({ credDir, timeoutMs = 20000, fetchImpl = fetch } = {}) {
  const docs = listWorkBuddyVault(credDir);
  if (!docs.length) return { ok: false, rates: {}, error: '没有可用的 WorkBuddy vault 凭据' };
  let lastError = '';
  for (const doc of docs) {
    const global = String(doc.auth?.domain || '').includes('.workbuddy.ai');
    const base = global ? 'https://www.workbuddy.ai' : 'https://copilot.tencent.com';
    const headers = {
      Authorization: `Bearer ${doc.auth.accessToken}`,
      Accept: 'application/json',
      'User-Agent': PRODUCT_UA,
      Origin: global ? base : 'https://www.codebuddy.cn',
      Referer: `${global ? base : 'https://www.codebuddy.cn'}/`,
      'X-User-Id': String(doc.account.uid),
      ...(doc.account?.enterpriseId ? { 'X-Enterprise-Id': String(doc.account.enterpriseId), 'X-Tenant-Id': String(doc.account.enterpriseId) } : { 'X-No-Enterprise-Id': '1' }),
      ...(doc.auth?.domain ? { 'X-Domain': doc.auth.domain } : { 'X-No-Department-Info': '1' }),
    };
    let merged = {};
    let reasoning = {};
    let promos = {};
    let anyOk = false;
    let failed = '';
    for (const p of ['/v3/config', '/v2/enterprises/personal/models']) {
      try {
        const res = await fetchImpl(`${base}${p}`, { headers, signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) { failed = `HTTP ${res.status}`; continue; }
        const json = await res.json();
        if (json?.code !== undefined && json.code !== 0) { failed = `code=${json.code}`; continue; }
        anyOk = true;
        // 促销与权益标签只出现在应用通道的 /v3/config 文档里（与 models 同文档，不增加请求）。
        if (p === '/v3/config') {
          const feed = normalizePromoFeed(json?.data?.modelPromotions, json?.data?.modelTiers);
          for (const [mid, list] of Object.entries(feed)) {
            if (!promos[mid]) promos[mid] = list;
          }
          for (const m of (Array.isArray(json?.data?.models) ? json.data.models : [])) {
            const id = m?.id;
            if (typeof id !== 'string' || !id) continue;
            const r = parseWorkBuddyReasoning(m.reasoning);
            if (r && reasoning[id] === undefined) reasoning[id] = r;
          }
        }
        for (const m of (Array.isArray(json?.data?.models) ? json.data.models : [])) {
          const id = m?.id;
          if (typeof id !== 'string' || !id) continue;
          const rate = parseWorkBuddyCredits(m.credits);
          if (rate === undefined) continue;
          if (merged[id] === undefined) merged[id] = rate;
        }
      } catch (error) {
        failed = String(error?.message || error).slice(0, 160);
      }
    }
    if (anyOk && Object.keys(merged).length) return { ok: true, rates: merged, reasoning, promos, error: '' };
    lastError = failed || 'WorkBuddy 目录未返回倍率';
  }
  return { ok: false, rates: {}, error: `WorkBuddy 费率读取失败：${lastError}` };
}

function listTraeCredentials(credDir) {
  const file = path.join(credDir, '.trae-auth.cn.json');
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(doc?.credentials) ? doc.credentials : [];
    return list.filter(c => c && c.accessToken);
  } catch { return []; }
}

function stableHex(seed, len = 32) {
  return crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, len);
}

/** 读取 Trae 实时倍率：调 get_detail_param（只读，不耗积分）汇总各目录函数的 consumption_rate。 */
export async function fetchTraeRates({ credDir, timeoutMs = 20000, fetchImpl = fetch } = {}) {
  const creds = listTraeCredentials(credDir);
  if (!creds.length) return { ok: false, rates: {}, error: '没有可用的 Trae 凭据' };
  let lastError = '';
  for (const cred of creds) {
    const global = /trae\.ai$/i.test(String(cred.host || '').replace(/^https?:\/\//, ''));
    const base = global ? TRAE_SG_CHAT_BASE : TRAE_CN_CHAT_BASE;
    const reqId = crypto.randomUUID();
    const trace = reqId.replace(/-/g, '').slice(0, 32);
    const headers = {
      Authorization: `Cloud-IDE-JWT ${cred.accessToken}`,
      'X-Ide-Token': cred.accessToken,
      'x-plugin-channel': 'icube-ai',
      'User-Agent': `Trae/${TRAE_VERSION}`,
      'x-app-id': TRAE_APP_ID,
      'x-machine-id': stableHex(cred.userId || cred.accessToken, 64),
      'x-device-id': stableHex(`trae-device:${cred.userId || cred.accessToken}`, 32),
      'x-device-type': 'linux',
      'x-app-version': TRAE_VERSION,
      'x-ide-version': TRAE_VERSION,
      'x-app-version-code': TRAE_VERSION_CODE,
      'x-ide-version-code': TRAE_VERSION_CODE,
      'x-ide-version-type': 'stable',
      'x-custom-trace-id': trace,
      'x-flow-traceparent': `04-${trace}-${trace.slice(0, 16)}-01`,
      'request-traffic-type': 'prod',
      'Content-Type': 'application/json',
      'X-Cloudide-Token': cred.accessToken,
      'x-uid': String(cred.userId || ''),
      'x-request-id': reqId,
      'x-trae-request-id': reqId,
      Accept: 'application/json',
    };
    const merged = {};
    let anyOk = false;
    let failed = '';
    for (const fn of TRAE_FUNCTIONS) {
      try {
        const res = await fetchImpl(`${base}/api/ide/v1/get_detail_param`, {
          method: 'POST', headers, signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({ function: fn, config_names: null, need_prompt: false, current_config_info: null, poly_prompt: true, mode_type: null, agent_type: null }),
        });
        if (!res.ok) { failed = `HTTP ${res.status}`; continue; }
        const json = await res.json();
        const list = Array.isArray(json?.config_info_list) ? json.config_info_list : [];
        if (json?.code !== undefined && json.code !== 0) { failed = `code=${json.code}`; continue; }
        anyOk = true;
        for (const row of list) {
          const id = row?.config_name;
          if (typeof id !== 'string' || !id) continue;
          const rate = parseTraeRate(row.display_contact_config);
          if (rate === undefined) continue;
          if (merged[id] === undefined) merged[id] = rate;
        }
      } catch (error) {
        failed = String(error?.message || error).slice(0, 160);
      }
    }
    if (anyOk && Object.keys(merged).length) return { ok: true, rates: merged, error: '' };
    lastError = failed || 'Trae 目录未返回费率';
  }
  return { ok: false, rates: {}, error: `Trae 费率读取失败：${lastError}` };
}

/** 并行读取两平台实时费率；任一平台失败不影响另一平台。 */
export async function fetchPlatformRates(options = {}) {
  const [workbuddy, trae] = await Promise.all([
    fetchWorkBuddyRates(options).catch(e => ({ ok: false, rates: {}, reasoning: {}, promos: {}, error: String(e?.message || e) })),
    fetchTraeRates(options).catch(e => ({ ok: false, rates: {}, error: String(e?.message || e) })),
  ]);
  return { workbuddy, trae };
}
