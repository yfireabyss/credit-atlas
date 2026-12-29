// 供应商插件注册表：借鉴 One API Pro 的「register() + 统一 Adaptor 接口」设计。
// 核心运行体（调度、存储、网关、控制台）只依赖本注册表与这里的 ProviderPlugin 契约，
// 增加/删除一个模型供应商只需在 lib/providers/<id>.js 增减一个插件模块并在此注册/注销。
import { workbuddyProvider } from './workbuddy.js';
import { traeProvider } from './trae.js';
import { minimaxProvider } from './minimax.js';

const plugins = new Map();

/** 注册一个供应商插件；同 id 覆盖，便于热替换/测试注入。 */
export function registerProvider(plugin) {
  if (!plugin || !plugin.id || !plugin.name) throw new TypeError('插件必须包含 id 与 name');
  plugins.set(String(plugin.id).toLowerCase(), plugin);
  return plugin;
}

/** 注销一个供应商插件；核心运行体立即不再看到该供应商。 */
export function unregisterProvider(id) {
  return plugins.delete(String(id || '').toLowerCase());
}

/** 按 id / 展示名解析插件，未注册返回 null。 */
export function getProvider(id) {
  const key = String(id || '').toLowerCase();
  return plugins.get(key) || [...plugins.values()].find(p => String(p.name || '').toLowerCase() === key) || null;
}

/** 列出全部已注册插件（按注册顺序）。 */
export function listProviderPlugins() {
  return [...plugins.values()];
}

/** 平台名 → 规范展示名（由注册表提供，核心不再维护硬编码表）。 */
export function canonicalPlatform(value) {
  const key = String(value || '').toLowerCase();
  return getProvider(key)?.name || null;
}

/** 所有已注册平台展示名集合（签到/统计/控制台共用）。 */
export function registeredPlatformNames() {
  return new Set(listProviderPlugins().map(p => p.name));
}

/**
 * 插件契约（可选能力按需实现，核心按能力探测调用）：
 * {
 *   id, name, color, glyph,
 *   credentials: { list, verify, import, delete, update? },
 *   collectUsage(ctx), collectBalances(ctx), collectAccountUsage({...}),
 *   checkin(account), refresh({force}), login?, relay?: { directEnabledKey, chat(...) },
 *   deriveDeviceIdentity?(accountId, salt, overrides),
 *   noteFreeModelWindow?(...), freeQuotaTick?(...),
 *   probe?(account), settings?: [...]
 * }
 */
for (const plugin of [workbuddyProvider, traeProvider, minimaxProvider]) {
  registerProvider(plugin);
}
