/** 0.4.0 Sprint-3/4：兑换码、订阅、任务中心、通知、性能监控 */
import crypto from 'node:crypto'
import { db, nowIso } from './db.js'

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex')

export function createRedemptionCodes(body: any, by: string) {
  const count = Math.max(1, Math.min(200, Number(body.count || 1)))
  const quota = Number(body.quota || 0)
  const maxUses = Math.max(1, Number(body.maxUses || 1))
  const expiresAtMs = body.expiresInDays ? Date.now() + Number(body.expiresInDays) * 86400e3 : 0
  const codes: string[] = []
  const stmt = db().prepare(`INSERT INTO redemption_codes (id, code_hash, quota, max_uses, expires_at_ms, created_by, created_at) VALUES (?,?,?,?,?,?,?)`)
  for (let i = 0; i < count; i++) {
    const code = 'ATLAS-' + crypto.randomBytes(8).toString('hex').toUpperCase()
    stmt.run('rc_' + crypto.randomBytes(8).toString('hex'), sha(code), quota, maxUses, expiresAtMs, by, nowIso())
    codes.push(code)
  }
  return { ok: true, codes, count }
}
export function listRedemptionCodes() {
  return db().prepare('SELECT id, quota, used_quota, max_uses, used_count, expires_at_ms, enabled, created_by, created_at FROM redemption_codes ORDER BY created_at DESC').all() as any[]
}
export function redeemCode(code: string, username: string): { ok: boolean; quota?: number; error?: string } {
  const h = sha(String(code || '').trim().toUpperCase())
  const row = db().prepare('SELECT * FROM redemption_codes WHERE code_hash = ?').get(h) as any
  if (!row) return { ok: false, error: '兑换码不存在' }
  if (!Number(row.enabled)) return { ok: false, error: '兑换码已禁用' }
  if (row.expires_at_ms && Number(row.expires_at_ms) < Date.now()) return { ok: false, error: '兑换码已过期' }
  if (Number(row.used_count) >= Number(row.max_uses)) return { ok: false, error: '兑换码已达使用次数上限' }
  db().prepare('UPDATE redemption_codes SET used_count = used_count + 1, used_quota = used_quota + ? WHERE id = ?').run(Number(row.quota), row.id)
  const { addCredits } = requireCredits()
  addCredits(username, Number(row.quota), '兑换码 ' + String(code).slice(0, 12) + '…', username)
  return { ok: true, quota: Number(row.quota) }
}
function requireCredits() {
  return { addCredits: (u: string, d: number, reason: string, by: string) => {
    db().prepare('UPDATE users SET credits = COALESCE(credits,0) + ?, total_credits = COALESCE(total_credits,0) + ? WHERE username = ?').run(d, Math.max(0, d), u)
    db().prepare('INSERT INTO credits_detail (username, delta, reason, actor, created_at) VALUES (?,?,?,?,?)').run(u, d, reason, by, nowIso())
  } }
}

export function listNotifications() {
  return db().prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 200').all() as any[]
}
export function createNotification(body: any) {
  const id = 'nt_' + crypto.randomBytes(6).toString('hex')
  db().prepare('INSERT INTO notifications (id, title, body, level, target_role, created_at) VALUES (?,?,?,?,?,?)')
    .run(id, String(body.title || ''), String(body.body || ''), String(body.level || 'info'), String(body.target_role || 'all'), nowIso())
  return { ok: true, id }
}
export function markNotificationRead(id: string, username: string) {
  const row = db().prepare('SELECT read_by_json FROM notifications WHERE id = ?').get(id) as any
  if (!row) return { ok: false }
  let arr: string[] = []
  try { arr = JSON.parse(row.read_by_json || '[]') } catch {}
  if (!arr.includes(username)) arr.push(username)
  db().prepare('UPDATE notifications SET read_by_json = ? WHERE id = ?').run(JSON.stringify(arr), id)
  return { ok: true }
}

export function createSystemTask(kind: string, payload: any = {}, runAtMs = 0) {
  const id = 'task_' + crypto.randomBytes(6).toString('hex')
  db().prepare('INSERT INTO system_tasks (id, kind, payload_json, state, run_at_ms, created_at) VALUES (?,?,?,?,?,?)')
    .run(id, kind, JSON.stringify(payload), 'pending', runAtMs, nowIso())
  return { ok: true, id }
}
export function listSystemTasks() {
  return db().prepare('SELECT * FROM system_tasks ORDER BY created_at DESC LIMIT 200').all() as any[]
}
export async function runSystemTasks(limit = 10): Promise<{ ran: number; results: any[] }> {
  const rows = db().prepare("SELECT * FROM system_tasks WHERE state='pending' AND run_at_ms <= ? ORDER BY created_at ASC LIMIT ?").all(Date.now(), limit) as any[]
  const results: any[] = []
  for (const t of rows) {
    try {
      if (t.kind === 'sync_model_metadata') {
        const { syncModelMetadata } = require('./relay-enhance.js') as any
        const r = await syncModelMetadata()
        results.push({ id: t.id, count: r.count })
      } else if (t.kind === 'prune_affinity') {
        const r = db().prepare('DELETE FROM channel_affinity WHERE expires_at_ms <= ?').run(Date.now())
        results.push({ id: t.id, deleted: Number((r as any).changes || 0) })
      } else results.push({ id: t.id, note: 'unknown kind' })
      db().prepare("UPDATE system_tasks SET state='done', attempts=attempts+1, last_error='' WHERE id=?").run(t.id)
    } catch (e: any) {
      db().prepare("UPDATE system_tasks SET state='failed', attempts=attempts+1, last_error=? WHERE id=?").run(String(e?.message || e).slice(0, 300), t.id)
      results.push({ id: t.id, error: String(e?.message || e).slice(0, 200) })
    }
  }
  return { ran: rows.length, results }
}
