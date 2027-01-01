/**
 * 可用模型清单 / 不可用模型清单（模型 × 平台 级别）。
 *
 * 设计原则（与上游插件的分工）：
 *  - 本清单只回答「该模型在这个平台上现在能不能取到流量」。
 *    至于该平台内部用哪个账号、如何轮换、如何签到 —— 交给上游插件自己处理。
 *  - 转发失败 → 标记该 (provider, model) 不可用，同时记录恢复时间（next_retry_at）与原因分类（kind）。
 *    请求侧继续换下一个平台（换平台线）；恢复侧并行等待到期（或周期探活）自动放回可用清单（恢复时间线）。
 *  - 到期自动放回：reapExpired() 在任何读取/选路前惰性执行；同时由 setInterval 周期执行（见 startRecoveryScheduler）。
 */
import { db, nowIso } from './db.js'
import { classifyFailure, type FailKind } from './recovery.js'

export type AvailState = 'available' | 'unavailable'

export interface ModelAvailRow {
  provider: string
  model_id: string
  state: AvailState
  reason: string
  latency_ms: number
  updated_at: string
  kind: string
  unavailable_since: string
  next_retry_at: number
  retry_note: string
  fail_count: number
}
export interface AccountAvailRow { platform: string; account_id: string; state: AvailState; reason: string; updated_at: string }

export function setModelAvailability(provider: string, modelId: string, state: AvailState, reason = '', latencyMs = 0): void {
  try {
    db().prepare(`INSERT INTO model_availability (provider, model_id, state, reason, latency_ms, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(provider, model_id) DO UPDATE SET state=excluded.state, reason=excluded.reason, latency_ms=excluded.latency_ms, updated_at=excluded.updated_at`)
      .run(provider, modelId, state, String(reason || '').slice(0, 300), Math.max(0, Number(latencyMs) || 0), nowIso())
    if (state === 'available') {
      // 恢复：清掉失败元信息
      db().prepare('UPDATE model_availability SET kind=?, unavailable_since=?, next_retry_at=0, retry_note=?, fail_count=0 WHERE provider=? AND model_id=?')
        .run('', '', '', provider, modelId)
    }
  } catch { /* ignore */ }
}

/**
 * 失败回写：标记 (provider, model) 不可用 + 分类 + 恢复时间 + 失败计数递增。
 * 返回本次分类结果（kind/recoverAt/note），供日志与响应体使用。
 */
export function markModelFailure(provider: string, modelId: string, error: { message?: string; status?: number; code?: string } | string, latencyMs = 0): { kind: FailKind; recoverAt: number; note: string; failCount: number } {
  const e = typeof error === 'string' ? { message: error } : (error || {})
  const cur = getModelAvailability(provider, modelId)
  const failCount = Number(cur?.fail_count || 0) + 1
  const cls = classifyFailure(e, failCount)
  try {
    db().prepare(`INSERT INTO model_availability (provider, model_id, state, reason, latency_ms, updated_at, kind, unavailable_since, next_retry_at, retry_note, fail_count)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(provider, model_id) DO UPDATE SET state='unavailable', reason=excluded.reason, latency_ms=excluded.latency_ms, updated_at=excluded.updated_at,
        kind=excluded.kind, unavailable_since=CASE WHEN model_availability.state='unavailable' AND model_availability.unavailable_since<>'' THEN model_availability.unavailable_since ELSE excluded.unavailable_since END,
        next_retry_at=excluded.next_retry_at, retry_note=excluded.retry_note, fail_count=excluded.fail_count`)
      .run(provider, modelId, 'unavailable', String(e.message || '上游失败').slice(0, 300), Math.max(0, Number(latencyMs) || 0), nowIso(), cls.kind, nowIso(), cls.recoverAt, cls.note, failCount)
  } catch { /* ignore */ }
  return { kind: cls.kind, recoverAt: cls.recoverAt, note: cls.note, failCount }
}

/** 到期自动放回：next_retry_at <= now 且 state='unavailable' 的行 → available（清空失败元信息）。返回放回条数。 */
export function reapExpired(now = Date.now()): number {
  try {
    const rows = db().prepare("SELECT provider, model_id, retry_note FROM model_availability WHERE state='unavailable' AND next_retry_at > 0 AND next_retry_at <= ?").all(now) as any[]
    if (!rows.length) return 0
    const upd = db().prepare("UPDATE model_availability SET state='available', reason='', kind='', unavailable_since='', next_retry_at=0, retry_note=?, fail_count=0, updated_at=? WHERE provider=? AND model_id=?")
    const nowStr = nowIso()
    for (const r of rows) upd.run('恢复时间已到，自动放回可用清单', nowStr, r.provider, r.model_id)
    return rows.length
  } catch { return 0 }
}

export function getModelAvailability(provider: string, modelId: string): ModelAvailRow | null {
  try {
    reapExpired()
    const r = db().prepare('SELECT * FROM model_availability WHERE provider = ? AND model_id = ?').get(provider, modelId) as any
    return r || null
  } catch { return null }
}

/** 候选是否可用：未知状态按可用处理；显式 unavailable 则跳过（到期自动放回）。 */
export function isModelAvailable(provider: string, modelId: string): boolean {
  const r = getModelAvailability(provider, modelId)
  if (!r) return true
  return String(r.state) !== 'unavailable'
}

export function listModelAvailability(): ModelAvailRow[] {
  try { reapExpired(); return db().prepare('SELECT * FROM model_availability ORDER BY provider, model_id').all() as any[] } catch { return [] }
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
 * 成功：该 provider 列出的模型标 available（同时清除恢复时间）；
 * 失败：该 provider 下已知模型标 unavailable 并按失败原因给出恢复时间。
 */
export async function probeAvailability(llm: any, providers: any[], knownModels: any[] = []): Promise<AvailProbeResult> {
  reapExpired()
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
      for (const mid of ids) if (mid) markModelFailure(pid, mid, { message: reason, status: Number(e?.failure?.status || 0), code: String(e?.failure?.code || '') }, Date.now() - t0)
      out.ok = false
      out.providers.push({ provider: pid, ok: false, models: 0, error: reason, ms: Date.now() - t0 })
    }
  }
  return out
}

/** 并行恢复线：定时执行 reapExpired（到期自动放回），可传副作用回调用于观测。 */
let recoveryTimer: any = null
export function startRecoveryScheduler(intervalMs = 30_000, onReap?: (n: number) => void): void {
  if (recoveryTimer) return
  recoveryTimer = setInterval(() => {
    try { const n = reapExpired(); if (n > 0 && onReap) onReap(n) } catch { /* ignore */ }
  }, Math.max(5000, Number(intervalMs) || 30000))
  if (typeof recoveryTimer.unref === 'function') recoveryTimer.unref()
}
export function stopRecoveryScheduler(): void {
  if (recoveryTimer) { clearInterval(recoveryTimer); recoveryTimer = null }
}

/** 可用性总览：账号 + 模型两个维度（可用 / 不可用两组）；不可用行额外给出「预计恢复时间」与「恢复正常」标记。 */
export function availabilityOverview(now = Date.now()): any {
  reapExpired(now)
  const models = listModelAvailability()
  const accounts = listAccountAvailability()
  const nowStr = new Date(now).toISOString()
  return {
    now: nowStr,
    accounts: {
      available: accounts.filter((a) => a.state === 'available'),
      unavailable: accounts.filter((a) => a.state === 'unavailable'),
    },
    models: {
      available: models.filter((m) => m.state === 'available'),
      unavailable: models.filter((m) => m.state === 'unavailable').map((m) => ({
        ...m,
        recoverable: Number(m.next_retry_at || 0) > 0,
        remaining_ms: Math.max(0, Number(m.next_retry_at || 0) - now),
      })),
    },
    totals: { models: models.length, accounts: accounts.length },
  }
}
