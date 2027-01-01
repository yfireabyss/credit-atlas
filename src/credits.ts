/** 用户积分：充值/扣减流水、封堵检查。 */
import { db, nowIso } from './db.js'

/** 超级管理员余额无限：不设余额上限、不做余额校验；只累计已用积分。 */
export const UNLIMITED_BALANCE = Infinity

export function isUnlimitedRole(role: string | undefined | null): boolean {
  return String(role || '') === 'superadmin'
}

export interface User { username: string; role: string; parent_admin?: string; disabled?: number; credits?: number }

export function addCredits(username: string, delta: number, reason: string, actor: string): number {
  const row = db().prepare('SELECT credits, total_credits, used_credits FROM users WHERE username = ?').get(username) as any
  if (!row) throw new Error('用户不存在')
  const balance = Number(row.credits || 0) + Number(delta)
  const total = Number(row.total_credits || 0) + (delta > 0 ? delta : 0)
  const used = Number(row.used_credits || 0) + (delta < 0 ? -delta : 0)
  db().prepare('UPDATE users SET credits=?, total_credits=?, used_credits=?, updated_at=? WHERE username=?').run(balance, total, used, nowIso(), username)
  db().prepare('INSERT INTO credits_detail (username, delta, balance_after, reason, actor, created_at) VALUES (?,?,?,?,?,?)').run(username, delta, balance, reason, actor, nowIso())
  return balance
}

export function creditsLedger(username?: string, limit = 100): any[] {
  if (username) {
    return db().prepare('SELECT * FROM credits_detail WHERE username = ? ORDER BY id DESC LIMIT ?').all(username, limit) as any[]
  }
  return db().prepare('SELECT * FROM credits_detail ORDER BY id DESC LIMIT ?').all(limit) as any[]
}

export function chargeUser(username: string, amount: number, model: string): boolean {
  if (!username || amount <= 0) return true
  const row = db().prepare('SELECT role, credits FROM users WHERE username = ?').get(username) as any
  if (!row) return false
  if (isUnlimitedRole(row.role)) {
    // 超级管理员：余额无限，只累计已用积分，不扣减余额
    db().prepare('UPDATE users SET used_credits = used_credits + ?, updated_at = ? WHERE username = ?').run(amount, nowIso(), username)
    return true
  }
  if (Number(row.credits || 0) < amount) return false
  db().prepare('UPDATE users SET credits = credits - ?, used_credits = used_credits + ?, updated_at = ? WHERE username = ?').run(amount, amount, nowIso(), username)
  return true
}
