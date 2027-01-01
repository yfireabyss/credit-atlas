/**
 * 初始引导（0.3.0）：
 *
 * 首次部署只有默认超级管理员 `admin` / `admin@123`（口令在 README 明示）。
 * - 引导未完成前：除 `admin` 外不得创建任何用户（其它 API 也仅放行引导相关端点）。
 * - `admin` 首次登录后必须改密：改密成功后 `admin@123` 立即失效（哈希被替换），引导完成。
 */
import { db, nowIso } from './db.js'
import { settings } from './config.js'

export const BOOTSTRAP_ID = 'bootstrap'
export const DEFAULT_ADMIN_USER = 'admin'
export const DEFAULT_ADMIN_PASS = 'admin@123'

/** 初始超级管理员用户名：默认 admin，可用 ADMIN_USER 覆盖。 */
export function initialAdminUser(): string {
  return String(settings.adminUser || '').trim() || DEFAULT_ADMIN_USER
}

/** 初始超级管理员口令：默认 admin@123，可用 ADMIN_PASS 覆盖（首次登录后强制修改）。 */
export function initialAdminPass(): string {
  return String(settings.adminPass || '') || DEFAULT_ADMIN_PASS
}

/** 默认口令是否仍是初始值（用于判断是否必须引导改密）。 */
export function isDefaultAdminPassword(password: string): boolean {
  return String(password || '') === DEFAULT_ADMIN_PASS
}

export interface BootstrapState {
  done: boolean
  adminUsername: string
  completedAt: string
}

export function bootstrapState(): BootstrapState {
  try {
    const row = db().prepare('SELECT done, admin_username, completed_at FROM bootstrap_state WHERE id = ?').get(BOOTSTRAP_ID) as any
    if (!row) return { done: false, adminUsername: '', completedAt: '' }
    return { done: !!Number(row.done), adminUsername: String(row.admin_username || ''), completedAt: String(row.completed_at || '') }
  } catch {
    return { done: false, adminUsername: '', completedAt: '' }
  }
}

export function isBootstrapDone(): boolean {
  return bootstrapState().done
}

/** 引导完成：记录管理员与完成时间。 */
export function markBootstrapDone(adminUsername: string): void {
  const now = nowIso()
  db().prepare(
    `INSERT INTO bootstrap_state (id, done, admin_username, completed_at, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET done=excluded.done, admin_username=excluded.admin_username,
       completed_at=excluded.completed_at, updated_at=excluded.updated_at`,
  ).run(BOOTSTRAP_ID, 1, adminUsername, now, now)
}

export function setMustChangePassword(username: string, must: boolean): void {
  db().prepare('UPDATE users SET must_change_password=?, updated_at=? WHERE username=?').run(must ? 1 : 0, nowIso(), username)
}

export function mustChangePassword(username: string): boolean {
  try {
    const row = db().prepare('SELECT must_change_password FROM users WHERE username=?').get(username) as any
    return !!(row && Number(row.must_change_password) === 1)
  } catch {
    return false
  }
}
