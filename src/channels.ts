/**
 * 渠道（Channel）实体 —— 中转平台的核心抽象。
 * 渠道描述「上游怎么连」：类型（dsh_plugin / openai_compat / anthropic_compat / gemini_compat）、
 * 上游地址、凭据引用、可用模型、分组、优先级、权重、健康检查结果。
 * DSH 兼容插件安装后自动同步为一条 dsh_plugin 渠道（provider_id = provider 或插件自定义）。
 */
import { db, nowIso } from './db.js'
import { dshRuntimeStatus } from './dsh-runtime.js'
import { listBundleInfos } from './dsh-host.js'
import { listPublicModels } from './public-models.js'

export type ChannelType = 'dsh_plugin' | 'openai_compat' | 'anthropic_compat' | 'gemini_compat'
export const CHANNEL_TYPES: ChannelType[] = ['dsh_plugin', 'openai_compat', 'anthropic_compat', 'gemini_compat']

export interface Channel {
  id: string
  name: string
  type: ChannelType
  provider_id: string
  base_url: string
  credentials_ref: string
  models: string[]
  groups: string[]
  priority: number
  weight: number
  enabled: boolean
  health: { status: string; latency_ms: number; last_probe_at: string; last_error: string }
  created_at: string
  updated_at: string
}

function parseArr(text: any): string[] {
  try { const a = JSON.parse(String(text || '[]')); return Array.isArray(a) ? a.map(String) : [] } catch { return [] }
}

function rowToChannel(r: any): Channel {
  return {
    id: r.id, name: r.name, type: r.type as ChannelType, provider_id: r.provider_id, base_url: r.base_url,
    credentials_ref: r.credentials_ref, models: parseArr(r.models_json), groups: parseArr(r.groups_json),
    priority: Number(r.priority || 100), weight: Number(r.weight || 1), enabled: !!Number(r.enabled),
    health: { status: r.health_status || 'unknown', latency_ms: Number(r.health_latency_ms || 0), last_probe_at: r.last_probe_at || '', last_error: r.last_error || '' },
    created_at: r.created_at, updated_at: r.updated_at,
  }
}

export function listChannels(): Channel[] {
  try {
    return (db().prepare('SELECT * FROM channels ORDER BY priority ASC, name ASC').all() as any[]).map(rowToChannel)
  } catch { return [] }
}

export function getChannel(id: string): Channel | null {
  const r = db().prepare('SELECT * FROM channels WHERE id = ?').get(id) as any
  return r ? rowToChannel(r) : null
}

export function findChannelByProvider(providerId: string): Channel | null {
  const r = db().prepare("SELECT * FROM channels WHERE provider_id = ? ORDER BY priority ASC LIMIT 1").get(providerId) as any
  return r ? rowToChannel(r) : null
}

export interface ChannelInput {
  id?: string; name?: string; type?: string; provider_id?: string; base_url?: string; credentials_ref?: string
  models?: string[]; groups?: string[]; priority?: number; weight?: number; enabled?: boolean
}

export function saveChannel(input: ChannelInput, actor = ''): { ok: boolean; channel?: Channel; error?: string } {
  const id = String(input.id || ('ch_' + Math.random().toString(36).slice(2, 10))).trim()
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(id)) return { ok: false, error: '渠道 ID 只能包含字母数字下划线点横线' }
  const existing = getChannel(id)
  const type = String(input.type || existing?.type || 'openai_compat') as ChannelType
  if (!CHANNEL_TYPES.includes(type)) return { ok: false, error: '非法渠道类型：' + type }
  const name = input.name !== undefined ? String(input.name) : (existing?.name || id)
  const providerId = input.provider_id !== undefined ? String(input.provider_id) : (existing?.provider_id || '')
  const baseUrl = input.base_url !== undefined ? String(input.base_url) : (existing?.base_url || '')
  const credRef = input.credentials_ref !== undefined ? String(input.credentials_ref) : (existing?.credentials_ref || '')
  const models = input.models !== undefined ? (input.models || []).map(String) : (existing?.models || [])
  const groups = input.groups !== undefined ? (input.groups || []).map(String) : (existing?.groups || ['default'])
  const priority = input.priority !== undefined ? Math.max(0, Math.min(9999, Number(input.priority) || 100)) : (existing?.priority ?? 100)
  const weight = input.weight !== undefined ? Math.max(0, Number(input.weight) || 1) : (existing?.weight ?? 1)
  const enabled = input.enabled !== undefined ? (input.enabled === true ? 1 : 0) : (existing ? (existing.enabled ? 1 : 0) : 1)
  const now = nowIso()
  const d = db()
  if (existing) {
    d.prepare(`UPDATE channels SET name=?, type=?, provider_id=?, base_url=?, credentials_ref=?, models_json=?, groups_json=?, priority=?, weight=?, enabled=?, updated_at=? WHERE id=?`)
      .run(name, type, providerId, baseUrl, credRef, JSON.stringify(models), JSON.stringify(groups), priority, weight, enabled, now, id)
  } else {
    d.prepare(`INSERT INTO channels (id, name, type, provider_id, base_url, credentials_ref, models_json, groups_json, priority, weight, enabled, health_status, health_latency_ms, last_probe_at, last_error, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, name, type, providerId, baseUrl, credRef, JSON.stringify(models), JSON.stringify(groups), priority, weight, enabled, 'unknown', 0, '', '', now, now)
  }
  return { ok: true, channel: getChannel(id) as Channel }
}

export function deleteChannel(id: string): boolean {
  const r = db().prepare('DELETE FROM channels WHERE id = ?').run(id)
  return Number((r as any).changes || 0) > 0
}

/** 连通性测试：dsh_plugin 用运行时 provider 模型列表；兼容型渠道用 base_url 探测（只发 HEAD 式列表请求，不附带平台自定义头）。 */
export async function testChannel(id: string): Promise<{ ok: boolean; status: string; latency_ms: number; models?: string[]; error?: string }> {
  const ch = getChannel(id)
  if (!ch) return { ok: false, status: 'not_found', latency_ms: 0, error: '渠道不存在' }
  const t0 = Date.now()
  let status = 'unhealthy', error = '', models: string[] = []
  try {
    if (ch.type === 'dsh_plugin') {
      const st = dshRuntimeStatus()
      if (st.status !== 'ready') throw new Error('DSH 运行时未就绪：' + (st.error || st.status))
      const pid = ch.provider_id || ''
      const hit = (st.models || []).filter((m: any) => String(m.provider || '') === pid).map((m: any) => String(m.id || m.model || ''))
      models = hit
      if (!(st.providers || []).some((p: any) => String(p.id || '') === pid)) throw new Error('运行时不存在的 provider：' + pid)
      status = hit.length ? 'healthy' : 'degraded'
      if (!hit.length) error = 'provider 已注册但未列出模型'
    } else {
      if (!ch.base_url) throw new Error('未配置 base_url')
      const url = ch.base_url.replace(/\/$/, '') + (ch.type === 'openai_compat' || ch.type === 'gemini_compat' ? '/models' : '/v1/models')
      const r = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(8000) })
      status = r.ok ? 'healthy' : 'unhealthy'
      if (!r.ok) error = `HTTP ${r.status}`
    }
  } catch (e: any) {
    status = 'unhealthy'
    error = String(e?.message || e).slice(0, 300)
  }
  const ms = Date.now() - t0
  try {
    db().prepare('UPDATE channels SET health_status=?, health_latency_ms=?, last_probe_at=?, last_error=?, models_json=CASE WHEN ? <> \'\' THEN ? ELSE models_json END, updated_at=? WHERE id=?')
      .run(status, ms, nowIso(), error, models.length ? JSON.stringify(models) : '', models.length ? JSON.stringify(models) : '', nowIso(), id)
  } catch { /* ignore */ }
  return { ok: status === 'healthy', status, latency_ms: ms, models, error }
}

/** 从 DSH 运行时与已声明模型同步渠道（幂等，不覆盖用户已改的 name/priority/weight/groups）。 */
export function syncChannelsFromDsh(): { created: number; updated: number; total: number } {
  let created = 0, updated = 0
  const st = dshRuntimeStatus()
  const providers = new Map<string, { name: string; models: string[] }>()
  for (const p of (st.providers || [])) {
    const pid = String((p as any).id || (p as any).provider || '')
    if (pid) providers.set(pid, { name: String((p as any).name || pid), models: [] })
  }
  for (const m of (st.models || [])) {
    const pid = String((m as any).provider || '')
    const mid = String((m as any).id || (m as any).model || '')
    if (!pid || !mid) continue
    if (!providers.has(pid)) providers.set(pid, { name: pid, models: [] })
    const entry = providers.get(pid)!
    if (!entry.models.includes(mid)) entry.models.push(mid)
  }
  // 已声明对外模型的候选 provider 也纳入
  for (const pm of listPublicModels()) {
    for (const r of pm.routes) {
      if (!providers.has(r.provider)) providers.set(r.provider, { name: r.provider, models: [] })
    }
  }
  const existing = new Map(listChannels().map((c) => [c.provider_id, c]))
  for (const [pid, info] of providers) {
    const cur = existing.get(pid)
    const id = cur ? cur.id : 'dsh_' + pid.replace(/[^a-zA-Z0-9._-]/g, '_')
    if (!cur) {
      saveChannel({ id, name: 'DSH · ' + info.name, type: 'dsh_plugin', provider_id: pid, models: info.models, groups: ['default'], priority: 100, weight: 1, enabled: true })
      created++
    } else {
      const merged = Array.from(new Set([...(cur.models || []), ...info.models]))
      if (merged.length !== cur.models.length) {
        saveChannel({ id: cur.id, provider_id: pid, models: merged })
        updated++
      }
    }
  }
  return { created, updated, total: providers.size }
}

export interface ChannelImportRow { name?: string; type?: string; provider_id?: string; base_url?: string; credentials_ref?: string; models?: string[] | string; groups?: string[] | string; priority?: number; weight?: number; enabled?: boolean }
export function importChannels(rows: ChannelImportRow[], actor = ''): { ok: boolean; imported: number; errors: string[] } {
  let imported = 0; const errors: string[] = []
  for (let i = 0; i < (rows || []).length; i++) {
    const r = rows[i] || {}
    const norm = (v: any) => Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? v.split(/[|,;]/).map((x) => x.trim()).filter(Boolean) : []
    const res = saveChannel({ name: r.name, type: r.type, provider_id: r.provider_id, base_url: r.base_url, credentials_ref: r.credentials_ref, models: norm(r.models), groups: norm(r.groups).length ? norm(r.groups) : undefined, priority: r.priority, weight: r.weight, enabled: r.enabled }, actor)
    if (res.ok) imported++; else errors.push(`第 ${i + 1} 行：${res.error}`)
  }
  return { ok: errors.length === 0, imported, errors }
}
