/**
 * 虚拟 Key 生命周期 / 策略（0.3.0 补齐）：
 * virtual_keys_meta(id, expires_at, quota, used_quota, allowed_models_json, grp, ip_allowlist_json, rate_limit_rpm)
 * 网关在鉴权后执行：启用状态、过期、额度、允许模型、IP 白名单、每分钟限流。
 */
import { db, nowIso } from './db.js'

export interface VKeyMeta {
  id: string
  expires_at: number
  quota: number
  used_quota: number
  allowed_models: string[]
  grp: string
  ip_allowlist: string[]
  rate_limit_rpm: number
  updated_at: string
}

function parseArr(v: any): string[] {
  try { const a = JSON.parse(String(v || '[]')); return Array.isArray(a) ? a.map(String) : [] } catch { return [] }
}

export function getVKeyMeta(id: string): VKeyMeta | null {
  try {
    const r = db().prepare('SELECT * FROM virtual_keys_meta WHERE id = ?').get(id) as any
    if (!r) return null
    return {
      id: r.id, expires_at: Number(r.expires_at || 0), quota: Number(r.quota || 0), used_quota: Number(r.used_quota || 0),
      allowed_models: parseArr(r.allowed_models_json), grp: r.grp || 'default', ip_allowlist: parseArr(r.ip_allowlist_json),
      rate_limit_rpm: Number(r.rate_limit_rpm || 0), updated_at: r.updated_at || '',
    }
  } catch { return null }
}

export function saveVKeyMeta(id: string, patch: Partial<VKeyMeta>): VKeyMeta | null {
  const cur = getVKeyMeta(id) || { id, expires_at: 0, quota: 0, used_quota: 0, allowed_models: [], grp: 'default', ip_allowlist: [], rate_limit_rpm: 0, updated_at: '' }
  const next: VKeyMeta = {
    id,
    expires_at: patch.expires_at !== undefined ? Number(patch.expires_at) || 0 : cur.expires_at,
    quota: patch.quota !== undefined ? Number(patch.quota) || 0 : cur.quota,
    used_quota: patch.used_quota !== undefined ? Number(patch.used_quota) || 0 : cur.used_quota,
    allowed_models: patch.allowed_models !== undefined ? (patch.allowed_models || []).map(String) : cur.allowed_models,
    grp: patch.grp !== undefined ? String(patch.grp || 'default') : cur.grp,
    ip_allowlist: patch.ip_allowlist !== undefined ? (patch.ip_allowlist || []).map(String) : cur.ip_allowlist,
    rate_limit_rpm: patch.rate_limit_rpm !== undefined ? Number(patch.rate_limit_rpm) || 0 : cur.rate_limit_rpm,
    updated_at: nowIso(),
  }
  db().prepare(`INSERT INTO virtual_keys_meta (id, expires_at, quota, used_quota, allowed_models_json, grp, ip_allowlist_json, rate_limit_rpm, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET expires_at=excluded.expires_at, quota=excluded.quota, used_quota=excluded.used_quota,
      allowed_models_json=excluded.allowed_models_json, grp=excluded.grp, ip_allowlist_json=excluded.ip_allowlist_json,
      rate_limit_rpm=excluded.rate_limit_rpm, updated_at=excluded.updated_at`)
    .run(next.id, next.expires_at, next.quota, next.used_quota, JSON.stringify(next.allowed_models), next.grp, JSON.stringify(next.ip_allowlist), next.rate_limit_rpm, next.updated_at)
  return getVKeyMeta(id)
}

export function addVKeyUsage(id: string, delta: number): void {
  try {
    if (!getVKeyMeta(id)) saveVKeyMeta(id, {})
    db().prepare('UPDATE virtual_keys_meta SET used_quota = used_quota + ?, updated_at = ? WHERE id = ?').run(Math.max(0, Number(delta) || 0), nowIso(), id)
  } catch { /* ignore */ }
}

// 内存滑动窗口限流（每 Key 每分钟）
const rateHits = new Map<string, number[]>()
export function checkRateLimit(keyId: string, rpm: number): boolean {
  if (!rpm || rpm <= 0) return true
  const now = Date.now()
  const arr = (rateHits.get(keyId) || []).filter((t) => now - t < 60_000)
  if (arr.length >= rpm) { rateHits.set(keyId, arr); return false }
  arr.push(now); rateHits.set(keyId, arr)
  return true
}

export interface KeyAuthResult { ok: boolean; code?: string; message?: string; meta?: VKeyMeta; status?: number }

/** 校验虚拟 Key 的策略（在虚拟 Key 本体有效后调用）。 */
export function validateVKey(vkey: any, model: string, ip: string): KeyAuthResult {
  const meta = getVKeyMeta(String(vkey?.id || ''))
  if (!meta) return { ok: true } // 未设置策略 → 不限制
  if (meta.expires_at && Date.now() > meta.expires_at) return { ok: false, code: 'key_expired', message: '虚拟 Key 已过期', status: 401, meta }
  if (meta.quota > 0 && meta.used_quota >= meta.quota) return { ok: false, code: 'key_quota_exhausted', message: '虚拟 Key 额度已用尽', status: 402, meta }
  if (meta.allowed_models.length && model && !meta.allowed_models.includes(model) && !meta.allowed_models.includes('*')) {
    return { ok: false, code: 'model_not_allowed_for_key', message: `该 Key 不允许访问模型 ${model}`, status: 403, meta }
  }
  if (meta.ip_allowlist.length) {
    const cidrOk = (rule: string, addr: string): boolean => {
      if (!rule.includes('/')) return rule === addr
      const [base, bitsRaw] = rule.split('/')
      const bits = Number(bitsRaw)
      const toInt = (s: string) => s.split('.').reduce((acc, p) => (acc << 8) + (Number(p) & 255), 0) >>> 0
      if (bits < 0 || bits > 32) return false
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
      return (toInt(base) & mask) === (toInt(addr) & mask)
    }
    const ipClean = String(ip || '').replace(/^::ffff:/, '')
    if (!meta.ip_allowlist.some((r) => cidrOk(r, ipClean))) return { ok: false, code: 'ip_not_allowed', message: '来源 IP 不在该 Key 的白名单内', status: 403, meta }
  }
  if (meta.rate_limit_rpm > 0 && !checkRateLimit(String(vkey.id || ''), meta.rate_limit_rpm)) {
    return { ok: false, code: 'rate_limit_exceeded', message: '虚拟 Key 请求过于频繁', status: 429, meta }
  }
  return { ok: true, meta }
}
