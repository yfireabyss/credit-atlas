/**
 * 对外声明模型（public models）与内部上游候选取向：
 * - 对外 id / 显示名可自定义；一个对外模型可挂 1..N 个内部候选（provider + model_id），按 ord 顺序故障转移。
 */
import { db, nowIso } from './db.js'

export interface PublicRoute { provider: string; model_id: string }
export interface PublicModel { id: string; name: string; exposed: boolean; routes: PublicRoute[]; updated_at?: string }

function routesOf(id: string): PublicRoute[] {
  return db().prepare('SELECT provider, model_id FROM public_model_routes WHERE public_id = ? ORDER BY ord ASC').all(id) as any[]
}

export function listPublicModels(): PublicModel[] {
  const rows = db().prepare('SELECT id, name, exposed, updated_at FROM public_models ORDER BY id ASC').all() as any[]
  return rows.map((r) => ({ id: r.id, name: r.name || r.id, exposed: !!Number(r.exposed), updated_at: r.updated_at, routes: routesOf(r.id) }))
}

export function getPublicModel(id: string): PublicModel | null {
  const r = db().prepare('SELECT id, name, exposed, updated_at FROM public_models WHERE id = ?').get(id) as any
  if (!r) return null
  return { id: r.id, name: r.name || r.id, exposed: !!Number(r.exposed), updated_at: r.updated_at, routes: routesOf(r.id) }
}

export function savePublicModel(input: { id: string; name?: string; exposed?: boolean; routes?: PublicRoute[] }, by = ''): PublicModel {
  const id = String(input.id || '').trim()
  if (!id) throw new Error('缺少对外模型 id')
  const d = db()
  const now = nowIso()
  const existing = getPublicModel(id)
  const name = input.name !== undefined ? String(input.name) : (existing?.name || id)
  const exposed = input.exposed !== undefined ? input.exposed : (existing?.exposed ?? true)
  d.prepare(`INSERT INTO public_models (id, name, exposed, updated_by, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, exposed=excluded.exposed, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .run(id, name, exposed ? 1 : 0, by, now)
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
    if (!id || !provider) continue
    let g = groups.get(id)
    if (!g) { g = { name: String(m?.name || m?.title || id), routes: [] }; groups.set(id, g) }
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
