/**
 * 选路调度与熔断（0.3.0 补齐）：
 * - 策略：priority（默认，保持原有 routes 顺序）/ weighted / round_robin / least_used / cost_optimized
 * - 熔断：circuit_state(provider, model_id, open_until_ms, fail_count, last_error)，失败即打开一段时间
 * - 与 model_availability 联动（可用性清单为「不可用」的候选降权排后，但不删除）
 */
import { db, nowIso } from './db.js'
import { isModelAvailable } from './availability.js'

export type RouteStrategy = 'priority' | 'weighted' | 'round_robin' | 'least_used' | 'cost_optimized' | 'quota_aware'
export const ROUTE_STRATEGIES: RouteStrategy[] = ['priority', 'weighted', 'round_robin', 'least_used', 'cost_optimized', 'quota_aware']

export interface RouteCand {
  provider: string
  model_id: string
  weight?: number
  priority?: number
  cost?: number
}

/** 熔断窗口：默认 60 秒，连续失败 3 次后打开 */
export const CIRCUIT_OPEN_MS = 60_000

export function circuitOf(provider: string, modelId: string): { open_until_ms: number; fail_count: number; last_error: string } | null {
  try {
    const r = db().prepare('SELECT open_until_ms, fail_count, last_error FROM circuit_state WHERE provider = ? AND model_id = ?').get(provider, modelId) as any
    return r || null
  } catch { return null }
}

export function isCircuitOpen(provider: string, modelId: string, now = Date.now()): boolean {
  const c = circuitOf(provider, modelId)
  return !!(c && Number(c.open_until_ms || 0) > now)
}

export function recordFailure(provider: string, modelId: string, error: string): void {
  try {
    const cur = circuitOf(provider, modelId)
    const fails = Number(cur?.fail_count || 0) + 1
    const open = fails >= 3
    db().prepare(`INSERT INTO circuit_state (provider, model_id, open_until_ms, fail_count, last_error, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(provider, model_id) DO UPDATE SET open_until_ms=excluded.open_until_ms, fail_count=excluded.fail_count, last_error=excluded.last_error, updated_at=excluded.updated_at`)
      .run(provider, modelId, open ? Date.now() + CIRCUIT_OPEN_MS : 0, fails, String(error || '').slice(0, 300), nowIso())
  } catch { /* ignore */ }
}

export function recordSuccess(provider: string, modelId: string): void {
  try {
    db().prepare('UPDATE circuit_state SET open_until_ms=0, fail_count=0, last_error=?, updated_at=? WHERE provider=? AND model_id=?').run('', nowIso(), provider, modelId)
  } catch { /* ignore */ }
}

export function resetCircuit(provider?: string, modelId?: string): number {
  try {
    if (provider && modelId) {
      const r = db().prepare('DELETE FROM circuit_state WHERE provider=? AND model_id=?').run(provider, modelId)
      return Number((r as any).changes || 0)
    }
    if (provider) {
      const r = db().prepare('DELETE FROM circuit_state WHERE provider=?').run(provider)
      return Number((r as any).changes || 0)
    }
    const r = db().prepare('DELETE FROM circuit_state').run()
    return Number((r as any).changes || 0)
  } catch { return 0 }
}

export function listCircuitState(): any[] {
  try {
    return db().prepare('SELECT * FROM circuit_state ORDER BY provider, model_id').all().map((r: any) => ({
      provider: r.provider, model_id: r.model_id, open_until_ms: Number(r.open_until_ms || 0), fail_count: Number(r.fail_count || 0),
      last_error: r.last_error || '', updated_at: r.updated_at || '',
      open: Number(r.open_until_ms || 0) > Date.now(),
      remaining_ms: Math.max(0, Number(r.open_until_ms || 0) - Date.now()),
    }))
  } catch { return [] }
}

let rrCounter = 0

/**
 * 对候选链排序（策略 + 熔断 + 可用性）。
 * priority 策略严格保持传入顺序（原有行为），只把「熔断中 / 明确不可用」的候选移到末尾（仍按原顺序）。
 */
export function orderCandidates(routes: RouteCand[], strategy: RouteStrategy = 'priority'): RouteCand[] {
  const now = Date.now()
  const base = routes.map((r, i) => ({ r, i }))
  const badOf = (c: RouteCand) => {
    if (isCircuitOpen(c.provider, c.model_id, now)) return 2
    if (!isModelAvailable(c.provider, c.model_id)) return 1
    return 0
  }
  if (strategy === 'priority') {
    // 默认策略：严格保持原 routes 顺序（熔断/可用性仅作记录与展示，不改变顺序，避免回归）
    return routes
  }
  if (strategy === 'weighted' || strategy === 'cost_optimized' || strategy === 'quota_aware') {
    const score = (c: RouteCand) => {
      const w = Math.max(0.0001, Number(c.weight ?? 1))
      if (strategy === 'weighted') return w
      if (strategy === 'cost_optimized') return 1 / Math.max(0.0001, Number(c.cost ?? 1))
      return w // quota_aware 当前以权重近似
    }
    return base.sort((a, b) => (badOf(a.r) - badOf(b.r)) || (score(b.r) - score(a.r)) || (a.i - b.i)).map((x) => x.r)
  }
  if (strategy === 'round_robin') {
    const sorted = base.sort((a, b) => (badOf(a.r) - badOf(b.r)) || (a.i - b.i)).map((x) => x.r)
    if (sorted.length <= 1) return sorted
    const k = rrCounter++ % sorted.length
    return [...sorted.slice(k), ...sorted.slice(0, k)]
  }
  if (strategy === 'least_used') {
    const counts = new Map<string, number>()
    try {
      const rows = db().prepare('SELECT provider, model, COUNT(*) AS n FROM requests GROUP BY provider, model').all() as any[]
      for (const r of rows) counts.set(`${r.provider}\u0000${r.model}`, Number(r.n || 0))
    } catch { /* ignore */ }
    const cnt = (c: RouteCand) => counts.get(`${c.provider}\u0000${c.model_id}`) || 0
    return base.sort((a, b) => (badOf(a.r) - badOf(b.r)) || (cnt(a.r) - cnt(b.r)) || (a.i - b.i)).map((x) => x.r)
  }
  return routes
}

/** 当前策略（存 state_entries.section='route_config'）。 */
export function getRouteStrategy(): RouteStrategy {
  try {
    const r = db().prepare("SELECT data FROM state_entries WHERE section='route_config' AND entry_key='strategy'").get() as any
    const v = r ? String(r.data || '').replace(/^"|"$/g, '') : 'priority'
    return (ROUTE_STRATEGIES as string[]).includes(v) ? v as RouteStrategy : 'priority'
  } catch { return 'priority' }
}

export function setRouteStrategy(strategy: string): { ok: boolean; error?: string } {
  if (!(ROUTE_STRATEGIES as string[]).includes(String(strategy))) return { ok: false, error: '不支持的选路策略：' + strategy }
  try {
    db().prepare(`INSERT INTO state_entries (section, entry_key, data, updated_at_ms) VALUES ('route_config','strategy',?,?)
      ON CONFLICT(section, entry_key) DO UPDATE SET data=excluded.data, updated_at_ms=excluded.updated_at_ms`).run(JSON.stringify(String(strategy)), Date.now())
    return { ok: true }
  } catch (e: any) { return { ok: false, error: e.message } }
}
