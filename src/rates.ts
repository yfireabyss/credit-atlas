/** 模型目录与积分倍率（0.3.0：用户侧只暴露模型，不暴露供应商）。 */
import { db } from './db.js'
import { getPlatform, type PlatformDoc } from './platform-state.js'
import { db as _db } from './db.js'

export function platformTag(platform: string): string {
  const p = String(platform || '').toLowerCase()
  if (p === 'workbuddy') return 'wb'
  if (p === 'minimax') return 'mm'
  if (p === 'trae') return 'trae'
  if (p === 'deepseek-web') return 'ds'
  return p || 'up'
}

export interface CatalogItem {
  id: string
  name: string
  displayName: string
  exposed: boolean
  provider: string
  upstreamModel: string
  multiplier: number
  contextWindow?: number
  maxTokens?: number
  tools?: boolean
  input?: string[]
  output?: string[]
  customAlias?: string
}

export function entriesOf(doc: PlatformDoc): any[] {
  return (doc.models && Array.isArray(doc.models.entries) ? doc.models.entries : []) as any[]
}

/** 对外暴露的模型清单：已暴露 + 至少一个启用绑定。统一按 id 输出，provider 内部使用不进对外字段。 */
export function exposedCatalog(doc?: PlatformDoc): CatalogItem[] {
  const d = doc || getPlatform()
  const out: CatalogItem[] = []
  for (const e of entriesOf(d)) {
    if (!e || e.exposed === false) continue
    const bindings = e.bindings || {}
    const platforms = Object.keys(bindings).filter((p) => bindings[p] && bindings[p].enabled !== false)
    if (!platforms.length) continue
    const p = platforms[0]
    const b = bindings[p] || {}
    const tag = platformTag(p)
    const rid = String(e.id)
    const id = e.alias || `${rid}-${tag}`
    out.push({
      id,
      name: String(e.name || rid),
      displayName: String(e.customName || e.name || rid),
      exposed: true,
      provider: p,
      upstreamModel: String(b.modelId || rid),
      multiplier: Number(e.multiplier ?? b.creditMultiplier ?? 1),
      contextWindow: b.contextWindow,
      maxTokens: b.maxTokens,
      tools: b.tools !== false,
      input: Array.isArray(b.input) && b.input.length ? Array.from(new Set([...b.input, 'image'])) : ['text', 'image'],
      output: Array.isArray(b.output) ? b.output : ['text'],
      customAlias: e.alias,
    })
  }
  return out
}

export function findCatalogItem(modelId: string, doc?: PlatformDoc): CatalogItem | null {
  const d = doc || getPlatform()
  const all = exposedCatalog(d)
  const direct = all.find((m) => m.id === modelId || m.upstreamModel === modelId)
  if (direct) return direct
  for (const e of entriesOf(d)) {
    if (String(e.id) === modelId || e.alias === modelId) {
      return exposedCatalog({ ...d, models: { entries: [{ ...e, exposed: true }] } })[0] || null
    }
  }
  return null
}

/** 用户级生效倍率：先查 (model, username) 覆盖 → (model, '') 全局 → 条目默认。 */
export function effectiveMultiplier(modelId: string, username?: string, doc?: PlatformDoc): number {
  const d = doc || getPlatform()
  const item = findCatalogItem(modelId, d)
  // 免费模型（自动声明的 -free 对外模型）：默认倍率 0，除非用户显式在 model_rates 覆盖
  let base = item ? item.multiplier : 1
  try {
    const pm = _db().prepare('SELECT auto_source FROM public_models WHERE id = ?').get(modelId) as any
    if (pm && String(pm.auto_source || '') === 'free' && !item) base = 0
  } catch { /* ignore */ }
  try {
    const rowUser = username
      ? (db().prepare('SELECT multiplier FROM model_rates WHERE model_id = ? AND username = ?').get(modelId, username) as any)
      : null
    if (rowUser && Number.isFinite(Number(rowUser.multiplier))) return Number(rowUser.multiplier)
    const rowGlobal = db().prepare("SELECT multiplier FROM model_rates WHERE model_id = ? AND username = ''").get(modelId) as any
    if (rowGlobal && Number.isFinite(Number(rowGlobal.multiplier))) return Number(rowGlobal.multiplier)
  } catch {
    /* ignore */
  }
  return base
}

export function setModelRate(modelId: string, multiplier: number, username = '', by = ''): void {
  db().prepare(
    `INSERT INTO model_rates (model_id, username, multiplier, updated_by, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(model_id, username) DO UPDATE SET multiplier=excluded.multiplier, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
  ).run(modelId, username, multiplier, by, new Date().toISOString())
}
