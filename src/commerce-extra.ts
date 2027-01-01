/** 0.4.0 Sprint-3：订阅 / 钱包流水 / 用户组 / 用量排行 */
import crypto from 'node:crypto'
import { db, nowIso } from './db.js'

export function listSubscriptions() {
  try { return db().prepare('SELECT * FROM subscriptions ORDER BY created_at DESC').all() as any[] } catch { return db().prepare('SELECT * FROM subscriptions').all() as any[] }
}
export function createSubscription(body: any) {
  const username = String(body.username || '').trim()
  if (!username) return { ok: false, error: '缺少用户名' }
  const planId = String(body.plan_id || '')
  const plan = db().prepare('SELECT * FROM billing_plans WHERE id = ?').get(planId) as any
  const quota = Number(body.quota ?? plan?.quota ?? 0)
  const days = Number(body.days ?? plan?.days ?? 30)
  const start = new Date(), end = new Date(start.getTime() + days * 86400e3)
  const id = 'sub_' + crypto.randomBytes(6).toString('hex')
  db().prepare(`INSERT INTO subscriptions (id, username, plan_id, quota, used_quota, starts_at, ends_at, status, reset_cycle, created_at)
    VALUES (?,?,?,?,0,?,?,'active',?,?)`)
    .run(id, username, planId, quota, start.toISOString(), end.toISOString(), String(body.reset_cycle || 'monthly'), nowIso())
  const { addCredits } = requireCredits()
  if (quota > 0) addCredits(username, quota, '订阅套餐 ' + (plan?.name || planId || id), 'system')
  return { ok: true, id, quota, ends_at: end.toISOString() }
}
function requireCredits() {
  return { addCredits: (u: string, d: number, reason: string, by: string) => {
    db().prepare('UPDATE users SET credits = COALESCE(credits,0) + ?, total_credits = COALESCE(total_credits,0) + ? WHERE username = ?').run(d, Math.max(0, d), u)
    db().prepare('INSERT INTO credits_detail (username, delta, reason, actor, created_at) VALUES (?,?,?,?,?)').run(u, d, reason, by, nowIso())
  } }
}

export function walletTransactions(username = '') {
  const rows = db().prepare(`SELECT username, delta, balance_after, reason, actor, created_at FROM credits_detail
    ${username ? 'WHERE username = ?' : ''} ORDER BY created_at DESC LIMIT 500`).all(...(username ? [username] : [])) as any[]
  return rows
}
export function topupWallet(username: string, delta: number, reason: string, by: string) {
  if (!username || !Number.isFinite(delta) || !delta) return { ok: false, error: '参数不合法' }
  const { addCredits } = requireCredits()
  addCredits(username, delta, reason || '管理员调整', by)
  return { ok: true }
}

export function listUserGroups() {
  return db().prepare('SELECT grp, COUNT(*) AS rates, AVG(multiplier) AS avg_multiplier FROM group_rates GROUP BY grp ORDER BY grp').all() as any[]
}
export function saveUserGroup(grp: string, modelId: string, multiplier: number) {
  db().prepare(`INSERT INTO group_rates (grp, model_id, multiplier, updated_at) VALUES (?,?,?,?)
    ON CONFLICT(grp, model_id) DO UPDATE SET multiplier=excluded.multiplier, updated_at=excluded.updated_at`)
    .run(grp || 'default', modelId || '*', Number(multiplier || 1), nowIso())
  return { ok: true }
}

export function usageRankings(days = 7) {
  const since = new Date(Date.now() - days * 86400e3).toISOString()
  return {
    users: db().prepare(`SELECT owner AS name, COUNT(*) AS requests, COALESCE(SUM(input_tokens+output_tokens),0) AS tokens, COALESCE(SUM(credit),0) AS credit
      FROM requests WHERE created_at >= ? GROUP BY owner ORDER BY requests DESC LIMIT 20`).all(since),
    models: db().prepare(`SELECT model AS name, COUNT(*) AS requests, COALESCE(SUM(input_tokens+output_tokens),0) AS tokens, COALESCE(SUM(credit),0) AS credit
      FROM requests WHERE created_at >= ? GROUP BY model ORDER BY requests DESC LIMIT 20`).all(since),
    providers: db().prepare(`SELECT provider AS name, COUNT(*) AS requests, COALESCE(SUM(credit),0) AS credit
      FROM requests WHERE created_at >= ? GROUP BY provider ORDER BY requests DESC LIMIT 20`).all(since),
  }
}
