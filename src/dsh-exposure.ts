/** DSH 模型对外声明选择：默认不声明，管理员逐个放行。 */
import { db, nowIso } from './db.js'

export function isDshModelExposed(provider: string, modelId: string): boolean {
  try {
    const row = db().prepare('SELECT exposed FROM dsh_model_exposure WHERE provider = ? AND model_id = ?').get(provider, modelId) as any
    return !!(row && Number(row.exposed) === 1)
  } catch {
    return false
  }
}

export function setDshModelExposed(provider: string, modelId: string, exposed: boolean, by = ''): void {
  db().prepare(
    `INSERT INTO dsh_model_exposure (provider, model_id, exposed, updated_by, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(provider, model_id) DO UPDATE SET exposed=excluded.exposed, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
  ).run(provider, modelId, exposed ? 1 : 0, by, nowIso())
}

export function listDshExposure(): Array<{ provider: string; model_id: string; exposed: number; updated_by: string; updated_at: string }> {
  return db().prepare('SELECT * FROM dsh_model_exposure ORDER BY provider, model_id').all() as any[]
}
