/**
 * 可用模型清单 / 不可用模型清单（自研插件 availability 的数据层）。
 * 转发选路据此跳过不可用候选；成功/失败会回写状态。
 */
import { db, nowIso } from './db.js'

export type AvailState = 'available' | 'unavailable'

export interface ModelAvailRow { provider: string; model_id: string; state: AvailState; reason: string; latency_ms: number; updated_at: string }
export interface AccountAvailRow { platform: string; account_id: string; state: AvailState; reason: string; updated_at: string }

export function setModelAvailability(provider: string, modelId: string, state: AvailState, reason = '', latencyMs = 0): void {
  try {
    db().prepare(`INSERT INTO model_availability (provider, model_id, state, reason, latency_ms, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(provider, model_id) DO UPDATE SET state=excluded.state, reason=excluded.reason, latency_ms=excluded.latency_ms, updated_at=excluded.updated_at`)
      .run(provider, modelId, state, String(reason || '').slice(0, 300), Math.max(0, Number(latencyMs) || 0), nowIso())
  } catch { /* ignore */ }
}

export function getModelAvailability(provider: string, modelId: string): ModelAvailRow | null {
  try {
    const r = db().prepare('SELECT * FROM model_availability WHERE provider = ? AND model_id = ?').get(provider, modelId) as any
    return r || null
  } catch { return null }
}

/** 候选是否可用：未知状态按可用处理；显式 unavailable 则跳过。 */
export function isModelAvailable(provider: string, modelId: string): boolean {
  const r = getModelAvailability(provider, modelId)
  if (!r) return true
  return String(r.state) !== 'unavailable'
}

export function listModelAvailability(): ModelAvailRow[] {
  try { return db().prepare('SELECT * FROM model_availability ORDER BY provider, model_id').all() as any[] } catch { return [] }
}

export function setAccountAvailability(platform: string, accountId: string, state: AvailState, reason = ''): void {
  try {
    db().prepare(`INSERT INTO account_availability (platform, account_id, state, reason, updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(platform, account_id) DO UPDATE SET state=excluded.state, reason=excluded.reason, updated_at=excluded.updated_at`)
      .run(platform, accountId, state, String(reason || '').slice(0, 300), nowIso())
  } catch { /* ignore */ }
}

export function listAccountAvailability(): AccountAvailRow[] {
  try { return db().prepare('SELECT * FROM account_availability ORDER BY platform, account_id').all() as any[] } catch { return [] }
}

export function resetAvailability(): void {
  try {
    db().prepare('DELETE FROM model_availability').run()
    db().prepare('DELETE FROM account_availability').run()
  } catch { /* ignore */ }
}

export interface AvailProbeResult {
  ok: boolean
  probedAt: string
  providers: Array<{ provider: string; ok: boolean; models: number; error?: string; ms: number }>
}

/**
 * 立即检测：对已注册的每个 DSH provider 调 listModels 探活。
 * - 成功：该 provider 列出的模型标 available，未列出但此前标记的保持不动；
 * - 失败：该 provider 下已知模型（运行时模型 / 历史记录）标 unavailable 并记原因。
 */
export async function probeAvailability(llm: any, providers: any[], knownModels: any[] = []): Promise<AvailProbeResult> {
  const out: AvailProbeResult = { ok: true, probedAt: nowIso(), providers: [] }
  for (const p of providers || []) {
    const pid = String(p?.id || p?.provider || '')
    if (!pid) continue
    const t0 = Date.now()
    try {
      const ms = await llm.listModels(pid)
      const arr = Array.isArray(ms) ? ms : []
      for (const m of arr) {
        const mid = String(m?.id || m?.model || '')
        if (mid) setModelAvailability(pid, mid, 'available', '', Date.now() - t0)
      }
      out.providers.push({ provider: pid, ok: true, models: arr.length, ms: Date.now() - t0 })
    } catch (e: any) {
      const reason = String(e?.message || e).slice(0, 200)
      const ids = new Set<string>()
      for (const m of knownModels || []) if (String(m?.provider || '') === pid) ids.add(String(m?.id || m?.model || ''))
      for (const r of listModelAvailability()) if (r.provider === pid) ids.add(r.model_id)
      for (const mid of ids) if (mid) setModelAvailability(pid, mid, 'unavailable', reason, Date.now() - t0)
      out.ok = false
      out.providers.push({ provider: pid, ok: false, models: 0, error: reason, ms: Date.now() - t0 })
    }
  }
  return out
}

/** 可用性总览：账号 + 模型两个维度（可用 / 不可用两组）。 */
export function availabilityOverview(): any {
  const models = listModelAvailability()
  const accounts = listAccountAvailability()
  return {
    accounts: {
      available: accounts.filter((a) => a.state === 'available'),
      unavailable: accounts.filter((a) => a.state === 'unavailable'),
    },
    models: {
      available: models.filter((m) => m.state === 'available'),
      unavailable: models.filter((m) => m.state === 'unavailable'),
    },
    totals: { models: models.length, accounts: accounts.length },
  }
}
