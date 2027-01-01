/** 审计日志（0.3.0 补齐）：管理操作留痕。 */
import { db, nowIso } from './db.js'

export function auditWrite(actor: string, action: string, target = '', detail = '', ip = ''): void {
  try {
    db().prepare('INSERT INTO audit_logs (actor, action, target, detail, ip, created_at) VALUES (?,?,?,?,?,?)')
      .run(String(actor || ''), String(action || ''), String(target || ''), String(detail || '').slice(0, 500), String(ip || ''), nowIso())
  } catch { /* ignore */ }
}

export function listAudit(limit = 200, filters: { actor?: string; action?: string; target?: string } = {}): any[] {
  try {
    const where: string[] = []; const args: any[] = []
    if (filters.actor) { where.push('actor = ?'); args.push(filters.actor) }
    if (filters.action) { where.push('action LIKE ?'); args.push('%' + filters.action + '%') }
    if (filters.target) { where.push('target LIKE ?'); args.push('%' + filters.target + '%') }
    const sql = `SELECT * FROM audit_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`
    return db().prepare(sql).all(...args, Math.max(1, Math.min(1000, Number(limit) || 200))) as any[]
  } catch { return [] }
}
