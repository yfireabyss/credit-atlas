/**
 * 认证与安全：PBKDF2 口令（兼容旧 users.json 的 salt/hash/pbkdf2Iterations 与 pbkdf2$salt$hash）、
 * HS256 JWT、HttpOnly 刷新 Cookie、会话表。
 */
import crypto from 'node:crypto'
import { db, nowIso } from './db.js'
import { settings } from './config.js'

export const ACCESS_TTL_SECONDS = 900
export const REFRESH_COOKIE = 'ct_refresh'
const PBKDF2_ITERATIONS = 120000

export function hashPassword(password: string, salt?: string, iterations = PBKDF2_ITERATIONS): string {
  salt = salt || crypto.randomBytes(16).toString('hex')
  const digest = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256').toString('hex')
  return `pbkdf2$${salt}$${digest}`
}

export function verifyPassword(password: string, stored: string | { salt?: string; hash?: string; pbkdf2Iterations?: number } | null | undefined): boolean {
  if (!stored) return false
  if (typeof stored === 'object') {
    const salt = stored.salt || ''
    const expected = stored.hash || ''
    if (!salt || !expected) return false
    const iters = Number(stored.pbkdf2Iterations || PBKDF2_ITERATIONS)
    const actual = crypto.pbkdf2Sync(password, salt, iters, 32, 'sha256').toString('hex')
    return timingSafeEqualHex(actual, expected)
  }
  const text = String(stored)
  if (text.startsWith('pbkdf2$')) {
    const parts = text.split('$')
    if (parts.length !== 3) return false
    const actual = crypto.pbkdf2Sync(password, parts[1], PBKDF2_ITERATIONS, 32, 'sha256').toString('hex')
    return timingSafeEqualHex(actual, parts[2])
  }
  return false
}

function timingSafeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(String(text)).digest('hex')
}

function b64url(data: Buffer | string): string {
  return Buffer.from(data).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function b64urlDecode(text: string): Buffer {
  const s = text.replace(/-/g, '+').replace(/_/g, '/')
  return Buffer.from(s + '='.repeat((4 - (s.length % 4)) % 4), 'base64')
}

export function signJwt(payload: Record<string, unknown>, ttlSeconds = ACCESS_TTL_SECONDS): string {
  const header = { alg: 'HS256', typ: 'JWT' }
  const now = Math.floor(Date.now() / 1000)
  const body = { ...payload, iat: now, exp: now + ttlSeconds }
  const h = b64url(JSON.stringify(header))
  const p = b64url(JSON.stringify(body))
  const sig = crypto.createHmac('sha256', settings.jwtSecret).update(`${h}.${p}`).digest()
  return `${h}.${p}.${b64url(sig)}`
}

export function verifyJwt(token: string): Record<string, unknown> | null {
  const parts = String(token || '').split('.')
  if (parts.length !== 3) return null
  const sig = b64url(crypto.createHmac('sha256', settings.jwtSecret).update(`${parts[0]}.${parts[1]}`).digest())
  if (sig !== parts[2]) return null
  try {
    const payload = JSON.parse(b64urlDecode(parts[1]).toString('utf8'))
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null
    return payload
  } catch {
    return null
  }
}

export interface UserRow {
  username: string
  role: string
  parent_admin?: string
  disabled?: number
  credits?: number
  total_credits?: number
  used_credits?: number
  salt?: string
  hash?: string
  pbkdf2_iterations?: number
  allow_web_login?: number
  created_at?: string
}

export function getUser(username: string): UserRow | null {
  const row = db().prepare('SELECT * FROM users WHERE username = ?').get(username) as unknown as UserRow | undefined
  return row || null
}

export function listUsers(): UserRow[] {
  return db().prepare('SELECT * FROM users ORDER BY created_at ASC').all() as unknown as UserRow[]
}

export function createUser(username: string, password: string, role = 'user', parentAdmin = ''): UserRow {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256').toString('hex')
  const now = nowIso()
  db().prepare(
    `INSERT INTO users (username, salt, hash, pbkdf2_iterations, role, parent_admin, disabled, allow_web_login, credits, total_credits, used_credits, created_at, updated_at)
     VALUES (?,?,?,?,?,?,0,1,0,0,0,?,?)`,
  ).run(username, salt, hash, PBKDF2_ITERATIONS, role, parentAdmin, now, now)
  return getUser(username) as UserRow
}

export function setPassword(username: string, password: string): void {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256').toString('hex')
  // 改密：记录时刻并递增 token 版本号 —— 改密前签发的 token 立即失效
  db().prepare('UPDATE users SET salt=?, hash=?, updated_at=?, password_changed_at=?, password_version=COALESCE(password_version,0)+1 WHERE username=?')
    .run(salt, hash, nowIso(), Math.floor(Date.now() / 1000), username)
}

export interface Session {
  id: string
  username: string
  expires_at: number
}

export function createSession(username: string, ip = '', ua = '', ttlDays = 7): { session: Session; refreshToken: string } {
  const sid = 'sess_' + crypto.randomBytes(12).toString('hex')
  const refresh = crypto.randomBytes(32).toString('hex')
  const now = Date.now()
  const days = Math.min(30, Math.max(1, Number(ttlDays) || 7))
  const expiresAt = now + days * 86400 * 1000
  db().prepare(
    `INSERT INTO auth_sessions (id, username, created_at, last_active_at, expires_at, revoked, refresh_hash, ip, user_agent)
     VALUES (?,?,?,?,?,0,?,?,?)`,
  ).run(sid, username, nowIso(), nowIso(), expiresAt, sha256Hex(refresh), ip, ua.slice(0, 300))
  return { session: { id: sid, username, expires_at: expiresAt }, refreshToken: refresh }
}

export function findSessionByRefresh(refresh: string): Session | null {
  const row = db().prepare('SELECT * FROM auth_sessions WHERE refresh_hash = ? AND revoked = 0').get(sha256Hex(refresh)) as (Session & Record<string, unknown>) | undefined
  if (!row) return null
  if (Number(row.expires_at) < Date.now()) return null
  return row as Session
}

/** 滑动续期：延长已有会话的过期时间（刷新令牌时调用，免密窗口随之滑动） */
export function extendSession(sid: string, ttlDays = 15): number {
  const days = Math.min(30, Math.max(1, Number(ttlDays) || 15))
  const expiresAt = Date.now() + days * 86400 * 1000
  db().prepare('UPDATE auth_sessions SET expires_at = ?, last_active_at = ? WHERE id = ?').run(expiresAt, nowIso(), sid)
  return expiresAt
}

export function revokeSession(sid: string): void {
  db().prepare('UPDATE auth_sessions SET revoked = 1 WHERE id = ?').run(sid)
}

export function revokeByRefresh(refresh: string): Session | null {
  const s = findSessionByRefresh(refresh)
  if (s) revokeSession(s.id)
  return s
}

export function issueToken(user: UserRow): string {
  return signJwt({ sub: user.username, username: user.username, role: user.role, sid: '', pv: Number((user as any).password_version || 0) })
}

export function refreshCookieHeader(refresh: string, maxAge = 7 * 86400): string {
  return `${REFRESH_COOKIE}=${refresh}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`
}

export function clearRefreshCookieHeader(): string {
  return `${REFRESH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

export interface Identity {
  username: string
  role: string
  userId?: string
  /** 首次登录未改默认口令：只允许走改密流程。 */
  mustChangePassword?: boolean
}

export function identify(headers: Record<string, any>): Identity | null {
  const auth = String(headers['authorization'] || '')
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
  if (!token) return null
  const payload = verifyJwt(token)
  if (!payload) return null
  const username = String(payload.username || payload.sub || '')
  if (!username) return null
  const u = getUser(username)
  if (!u) return { username, role: String(payload.role || 'user') }
  if (Number(u.disabled)) return null
  // 改密后旧 token 立即失效：token 里的 pv 必须等于用户当前 password_version
  const pv = Number((payload as any).pv ?? 0)
  const cur = Number((u as any).password_version || 0)
  if (pv !== cur) return null
  const must = Number((u as any).must_change_password ?? 0) === 1
  return { username: u.username, role: u.role, mustChangePassword: must }
}
