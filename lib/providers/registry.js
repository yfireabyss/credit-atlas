// 供应商插件注册表（可插拔）：借鉴 One API Pro 的「register() + 统一 Adaptor 接口」设计。
// 核心运行体（调度、存储、网关、控制台）只依赖本注册表与 ProviderPlugin 契约。
// 供应商支持「UI 管理」：启用/停用、新增自定义供应商、删除，状态持久化到 DATA_DIR/providers.json；
// 增加/删除供应商不再需要改代码。
import fs from 'node:fs';
import path from 'node:path';
import { workbuddyProvider } from './workbuddy.js';
import { traeProvider } from './trae.js';
import { minimaxProvider } from './minimax.js';
import { createCustomProvider } from './custom.js';
import { deepseekWebProvider } from './deepseek-web.js';

const builtin = new Map();
const custom = new Map();
const disabled = new Set();

function storeFilePath() {
  return process.env.PROVIDERS_FILE || path.join(process.env.DATA_DIR || '/app/data', 'providers.json');
}

function loadState() {
  try {
    const doc = JSON.parse(fs.readFileSync(storeFilePath(), 'utf8')); 
    for (const id of Array.isArray(doc.disabled) ? doc.disabled : []) disabled.add(String(id).toLowerCase());
    for (const spec of Array.isArray(doc.custom) ? doc.custom : []) {
      const plugin = createCustomProvider(spec);
      if (plugin) custom.set(plugin.id, plugin);
    }
  } catch { /* 首次运行无文件 */ }
}

function saveState() {
  try {
    const file = storeFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      disabled: [...disabled],
      custom: [...custom.values()].map(p => p.spec).filter(Boolean),
    }, null, 2));
  } catch (e) {
    console.error('[providers] 保存供应商配置失败:', String(e?.message || e).slice(0, 120));
  }
}

loadState();

export function reloadState() { disabled.clear(); custom.clear(); loadState(); }

/** 注册内置/测试插件（内存态）。 */
export function registerProvider(plugin) {
  if (!plugin || !plugin.id || !plugin.name) throw new TypeError('插件必须包含 id 与 name');
  builtin.set(String(plugin.id).toLowerCase(), plugin);
  return plugin;
}

/** 注销插件（内存态；测试用）。 */
export function unregisterProvider(id) {
  const key = String(id || '').toLowerCase();
  return builtin.delete(key) || custom.delete(key) || disabled.delete(key);
}

/** 全部插件（内置 + 自定义，含已停用）。 */
export function listAllProviderPlugins() {
  const out = [];
  for (const p of [...builtin.values(), ...custom.values()]) {
    out.push({ ...p, enabled: !disabled.has(String(p.id).toLowerCase()), builtin: builtin.has(String(p.id).toLowerCase()) });
  }
  return out;
}

/** 已启用的插件列表（核心运行体使用）。 */
export function listProviderPlugins() {
  return [...builtin.values(), ...custom.values()]
    .filter(p => !disabled.has(String(p.id).toLowerCase()));
}

/** 解析已启用插件（按 id 或展示名，忽略大小写）；未注册或已停用返回 null。 */
export function getProvider(id) {
  const key = String(id || '').toLowerCase();
  const all = [...builtin.values(), ...custom.values()];
  const hit = all.find(p => String(p.id).toLowerCase() === key || String(p.name || '').toLowerCase() === key);
  if (!hit || disabled.has(String(hit.id).toLowerCase())) return null;
  return hit;
}

/** 平台名 → 规范展示名。 */
export function canonicalPlatform(value) {
  return getProvider(value)?.name || null;
}

/** 已启用平台展示名集合。 */
export function registeredPlatformNames() {
  return new Set(listProviderPlugins().map(p => p.name));
}

/** 启停内置/自定义插件（持久化）。 */
export function setProviderEnabled(id, enabled) {
  const key = String(id || '').toLowerCase();
  const all = [...builtin.values(), ...custom.values()];
  if (!all.some(p => String(p.id).toLowerCase() === key)) throw new Error(`供应商插件 ${id} 不存在`);
  if (enabled) disabled.delete(key); else disabled.add(key);
  saveState();
  return true;
}

/** 在 UI 中新增自定义供应商插件（持久化）。 */
export function addCustomProvider(spec) {
  const plugin = createCustomProvider(spec);
  if (!plugin) throw new Error('供应商配置不完整：需要 id 与 name');
  const key = String(plugin.id).toLowerCase();
  if (builtin.has(key) || custom.has(key)) throw new Error(`供应商 ${plugin.id} 已存在`);
  custom.set(key, plugin);
  disabled.delete(key);
  saveState();
  return plugin;
}

/** 删除自定义供应商（内置插件只能停用，不能删除）。 */
export function removeCustomProvider(id) {
  const key = String(id || '').toLowerCase();
  if (builtin.has(key)) throw new Error('内置供应商插件不支持物理删除，请停用');
  const ok = custom.delete(key);
  if (ok) { disabled.delete(key); saveState(); }
  return ok;
}

/**
 * 插件契约（可选能力按需实现，核心按能力探测调用）：
 * {
 *   id, name, color, glyph, checkinInfo?,
 *   credentials: { list, verify, import, delete, update? },
 *   collectUsage(ctx), collectBalances(ctx), collectAccountUsage({...}),
 *   checkin(account), refresh({force}),
 *   login?: { start, poll, cancel, get, submitCode, acceptCallback?, platformName, accountFromResult },
 *   relay?: { directEnabledKey, scopeKey?, chat(...), invokeChat(...), search?, deriveStableConversationId?, readCredentials? },
 *   // invokeChat 为 web-upstream.js 通用运行时契约；chat 为 WorkBuddy/Trae 既有直连兼容契约。
 *   rateRefresh?(opts), webSearch?, freeQuotaWindow?,
 *   deriveDeviceIdentity?(accountId, salt, overrides),
 *   noteFreeModelWindow?(...), freeQuotaTick?(...),
 *   probe?(account), settings?: [...]
 * }
 * 约定：供应商的全部协议（授权、凭据、采集、签到、刷新、模型直连、缓存亲和键、联网搜索、费率刷新）
 * 都封装在插件文件内；核心只按能力探测调用，不写死平台协议。
 */
for (const plugin of [workbuddyProvider, traeProvider, minimaxProvider, deepseekWebProvider]) registerProvider(plugin);
