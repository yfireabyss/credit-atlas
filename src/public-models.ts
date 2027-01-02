/**
 * 对外声明模型（public models）与内部上游候选取向：
 * - 对外 id / 显示名可自定义；一个对外模型可挂 1..N 个内部候选（provider + model_id），按 ord 顺序故障转移。
 */
import { db, nowIso } from './db.js'

export interface PublicRoute { provider: string; model_id: string }
export interface PublicModel { id: string; name: string; exposed: boolean; routes: PublicRoute[]; updated_at?: string; auto_source?: string; manual_override?: boolean; note?: string }

/**
 * 模型显示名清洗：插件把倍率拼进名字（`名字 · x0.11 · x0.11 …`），
 * 上游目录刷新会一层层叠加，甚至粘在 `-free` 后缀前面。
 * 这里统一剥掉所有 `· x<数字>` 段，保留 `-free` 后缀与真实名字。
 */
export function cleanModelName(input: unknown): string {
  const raw = String(input ?? '').trim()
  if (!raw) return ''
  const freeSuffix = /-free$/i.test(raw) ? raw.slice(-5) : ''
  let base = freeSuffix ? raw.slice(0, -5) : raw
  base = base.replace(/(\s*·\s*x[0-9.]+)+\s*$/g, '').trim()
  if (!base) base = raw.replace(/(\s*·\s*x[0-9.]+)+\s*$/g, '').trim() || raw
  return base + freeSuffix
}

function routesOf(id: string): PublicRoute[] {
  return db().prepare('SELECT provider, model_id FROM public_model_routes WHERE public_id = ? ORDER BY ord ASC').all(id) as any[]
}

export function listPublicModels(): PublicModel[] {
  const rows = db().prepare('SELECT id, name, exposed, updated_at, auto_source, manual_override, note FROM public_models ORDER BY id ASC').all() as any[]
  return rows.map((r) => ({ id: r.id, name: r.name || r.id, exposed: !!Number(r.exposed), updated_at: r.updated_at, auto_source: r.auto_source || '', manual_override: !!Number(r.manual_override), note: r.note || '', routes: routesOf(r.id) }))
}

export function getPublicModel(id: string): PublicModel | null {
  const r = db().prepare('SELECT id, name, exposed, updated_at, auto_source, manual_override, note FROM public_models WHERE id = ?').get(id) as any
  if (!r) return null
  return { id: r.id, name: r.name || r.id, exposed: !!Number(r.exposed), updated_at: r.updated_at, auto_source: r.auto_source || '', manual_override: !!Number(r.manual_override), note: r.note || '', routes: routesOf(r.id) }
}

export function savePublicModel(input: { id: string; name?: string; exposed?: boolean; routes?: PublicRoute[] }, by = ''): PublicModel {
  const id = String(input.id || '').trim()
  if (!id) throw new Error('缺少对外模型 id')
  const d = db()
  const now = nowIso()
  const existing = getPublicModel(id)
  const name = cleanModelName(input.name !== undefined ? String(input.name) : (existing?.name || id)) || id
  const exposed = input.exposed !== undefined ? input.exposed : (existing?.exposed ?? true)
  const autoSource = (input as any).auto_source !== undefined ? String((input as any).auto_source || '') : (existing?.auto_source || '')
  const note = (input as any).note !== undefined ? String((input as any).note || '') : (existing?.note || '')
  const manual = (input as any).manual_override !== undefined ? ((input as any).manual_override ? 1 : 0) : (existing?.manual_override ? 1 : 0)
  d.prepare(`INSERT INTO public_models (id, name, exposed, updated_by, updated_at, auto_source, manual_override, note) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, exposed=excluded.exposed, updated_by=excluded.updated_by, updated_at=excluded.updated_at,
      auto_source=excluded.auto_source, manual_override=excluded.manual_override, note=excluded.note`)
    .run(id, name, exposed ? 1 : 0, by, now, autoSource, manual, note)
  if (input.routes !== undefined) {
    d.prepare('DELETE FROM public_model_routes WHERE public_id = ?').run(id)
    const seen = new Set<string>()
    let ord = 0
    for (const r of input.routes || []) {
      const provider = String(r.provider || '')
      const modelId = String(r.model_id || '')
      if (!provider || !modelId) continue
      const key = provider + '\u0000' + modelId
      if (seen.has(key)) continue
      seen.add(key)
      d.prepare('INSERT INTO public_model_routes (public_id, ord, provider, model_id) VALUES (?,?,?,?)').run(id, ord++, provider, modelId)
    }
  }
  return getPublicModel(id) as PublicModel
}

/**
 * 启动时清理：库里已存的带倍率后缀的模型名统一剥干净。
 * 幂等，只更新名字变化的行；返回清理条数。
 */
export function cleanStoredPublicModelNames(): number {
  const rows = db().prepare('SELECT id, name FROM public_models').all() as any[]
  let n = 0
  for (const r of rows) {
    const clean = cleanModelName(r.name) || r.id
    if (clean !== r.name) {
      db().prepare('UPDATE public_models SET name=? WHERE id=?').run(clean, r.id)
      n++
    }
  }
  return n
}

export function deletePublicModel(id: string): boolean {
  db().prepare('DELETE FROM public_model_routes WHERE public_id = ?').run(id)
  const r = db().prepare('DELETE FROM public_models WHERE id = ?').run(id)
  return Number((r as any).changes || 0) > 0
}

/** 自动挡：把 DSH 运行时所有上游模型对外声明；同 id 多 provider 合并为一条候选链（按 provider 顺序）。 */
export function autoDeclareDshModels(models: any[], by = ''): { created: number; total: number } {
  const groups = new Map<string, { name: string; routes: PublicRoute[] }>()
  for (const m of models || []) {
    const id = String(m?.id || m?.model || '')
    const provider = String(m?.provider || '')
    if (!id || !provider || !isDomesticProvider(provider)) continue
    let g = groups.get(id)
    if (!g) { g = { name: cleanModelName(m?.name || m?.title || id) || id, routes: [] }; groups.set(id, g) }
    if (!g.routes.some((r) => r.provider === provider && r.model_id === id)) g.routes.push({ provider, model_id: id })
  }
  let created = 0
  for (const [id, g] of groups) {
    const existing = getPublicModel(id)
    if (existing) continue
    savePublicModel({ id, name: g.name, exposed: true, routes: g.routes }, by)
    created++
  }
  return { created, total: groups.size }
}


// ---------------- 免费模型自动声明与动态同步（0.3.0 补齐） ----------------
export interface FreeModel { provider: string; modelId: string; name: string; creditMultiplier: number }

/** 从运行时模型清单提取免费模型：creditMultiplier 严格等于 0 才算免费（WB 插件口径）。 */
/** 国内 provider 才可对外声明（部署账号是国内版；国际版模型不可用，误声明只会浪费一次失败请求）。 */
export function isDomesticProvider(provider: string): boolean {
  return !/-global$|-ai$|-sg$/i.test(String(provider || ''))
}

export function freeModelsOf(models: any[]): FreeModel[] {
  const out: FreeModel[] = []
  const seen = new Set<string>()
  for (const m of models || []) {
    if (!isDomesticProvider(String(m?.provider || ''))) continue
    const cm = m && (m.creditMultiplier !== undefined ? m.creditMultiplier : m.credit_multiplier)
    if (cm === undefined || cm === null) continue
    if (Number(cm) !== 0) continue
    const provider = String(m?.provider || '')
    const modelId = String(m?.id || m?.model || '')
    if (!provider || !modelId) continue
    const key = provider + '\u0000' + modelId
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ provider, modelId, name: String(m?.name || m?.title || modelId), creditMultiplier: 0 })
  }
  return out
}

export function freePublicId(modelId: string): string {
  const base = String(modelId || '').replace(/-free$/i, '')
  return `${base}-free`
}

/**
 * 同步免费模型到对外声明：
 * - 新出现的免费模型 → 自动声明 `<模型ID>-free`，名称带「（免费）」，备注「免费模型，自动同步」
 * - 不再免费的自动声明 → 取消声明（exposed=false），保留记录以便后续恢复
 * - 用户手动改过的（manual_override=1）→ 不动
 * - 同名手工声明（auto_source=''）→ 不覆盖
 */
export function syncFreeModels(runtimeModels: any[], by = ''): { freeCount: number; created: number; updated: number; revoked: number; skipped: number; free: FreeModel[] } {
  const free = freeModelsOf(runtimeModels)
  const freeByPublicId = new Map<string, FreeModel>()
  for (const f of free) {
    // 同一模型 ID 多平台都免费时合并为候选链；以外层公开 ID 为主键
    const pid = freePublicId(f.modelId)
    if (!freeByPublicId.has(pid)) freeByPublicId.set(pid, f)
  }
  // 按 publicId 聚合全部免费平台
  const groups = new Map<string, FreeModel[]>()
  for (const f of free) {
    const pid = freePublicId(f.modelId)
    if (!groups.has(pid)) groups.set(pid, [])
    groups.get(pid)!.push(f)
  }
  let created = 0, updated = 0, revoked = 0, skipped = 0
  const now = nowIso()
  const all = listPublicModels()
  // 1) 新出现 / 仍需的免费模型
  for (const [pid, fs] of groups) {
    const existing = getPublicModel(pid)
    const routes = fs.map((f) => ({ provider: f.provider, model_id: f.modelId }))
    if (existing) {
      if (existing.auto_source !== 'free') { skipped++; continue }
      if (existing.manual_override) { skipped++; continue }
      const sameRoutes = existing.routes.length === routes.length && existing.routes.every((r, i) => r.provider === routes[i].provider && r.model_id === routes[i].model_id)
      if (existing.exposed === true && sameRoutes) continue
      savePublicModel({ id: pid, name: cleanModelName(existing.name) || existing.name, exposed: true, routes, auto_source: 'free', manual_override: false, note: existing.note || '免费模型（creditMultiplier=0），自动同步' } as any, by)
      updated++
    } else {
      savePublicModel({ id: pid, name: cleanModelName((fs[0].name || fs[0].modelId)) + '-free', exposed: true, routes, auto_source: 'free', manual_override: false, note: '免费模型（creditMultiplier=0），自动同步' } as any, by)
      created++
    }
  }
  // 2) 不再免费的自动声明 → 取消声明
  for (const pm of all) {
    if (pm.auto_source !== 'free') continue
    if (pm.manual_override) { skipped++; continue }
    if (freeByPublicId.has(pm.id)) continue
    if (pm.exposed === false) continue
    savePublicModel({ id: pm.id, name: pm.name, exposed: false, routes: pm.routes, auto_source: 'free', manual_override: false, note: '已不再免费，自动撤销声明' } as any, by)
    revoked++
  }
  return { freeCount: free.length, created, updated, revoked, skipped, free }
}

/** 单一事实源：某 provider:model_id 是否有任一已声明的对外模型引用它。 */
export function isModelDeclared(provider: string, modelId: string): boolean {
  try {
    const row = db().prepare(`SELECT 1 FROM public_model_routes r JOIN public_models p ON p.id = r.public_id
      WHERE r.provider = ? AND r.model_id = ? AND p.exposed = 1 LIMIT 1`).get(provider, modelId)
    return !!row
  } catch { return false }
}

/** 将对外声明表的 exposed 状态全量同步到 dsh_model_exposure，供网关/上游视图共用。 */
export function syncExposedFromPublicModels(by = ''): void {
  const rows = db().prepare(`SELECT r.provider, r.model_id, MAX(p.exposed) AS exposed
    FROM public_model_routes r JOIN public_models p ON p.id = r.public_id
    GROUP BY r.provider, r.model_id`).all() as any[]
  const now = nowIso()
  const stmt = db().prepare(`INSERT INTO dsh_model_exposure (provider, model_id, exposed, updated_by, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(provider, model_id) DO UPDATE SET exposed=excluded.exposed, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
  for (const r of rows) stmt.run(String(r.provider), String(r.model_id), Number(r.exposed) ? 1 : 0, by, now)
}
