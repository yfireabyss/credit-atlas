/** 0.4.0 Sprint-4：TOTP 2FA / 统一请求策略 / 性能监控聚合 / 备份 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { db, nowIso } from './db.js'
import { settings } from './config.js'

// ---- TOTP (RFC 6238) ----
const b32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function genTotpSecret(): string {
  const b = crypto.randomBytes(20)
  let bits = '', out = ''
  for (const x of b) bits += x.toString(2).padStart(8, '0')
  for (let i = 0; i + 5 <= bits.length; i += 5) out += b32[parseInt(bits.slice(i, i + 5), 2)]
  return out
}
function totpAt(secret: string, step: number): string {
  let bits = ''
  for (const c of secret.toUpperCase()) { const i = b32.indexOf(c); if (i >= 0) bits += i.toString(2).padStart(5, '0') }
  const key = Buffer.from(bits.slice(0, Math.floor(bits.length / 8) * 8), 'binary')
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(step))
  const h = crypto.createHmac('sha1', key).update(buf).digest()
  const off = h[h.length - 1] & 15
  const code = ((h[off] & 127) << 24 | h[off + 1] << 16 | h[off + 2] << 8 | h[off + 3]) % 1000000
  return String(code).padStart(6, '0')
}
export function verifyTotp(secret: string, code: string): boolean {
  const step = Math.floor(Date.now() / 30000)
  return [-1, 0, 1].some((d) => totpAt(secret, step + d) === String(code || '').trim())
}
export function enroll2fa(username: string) {
  const secret = genTotpSecret()
  const recovery = Array.from({ length: 8 }, () => crypto.randomBytes(5).toString('hex'))
  db().prepare(`INSERT INTO twofa_enrollments (username, secret_enc, enabled, recovery_codes_json, created_at) VALUES (?,?,0,?,?)
    ON CONFLICT(username) DO UPDATE SET secret_enc=excluded.secret_enc, enabled=0, recovery_codes_json=excluded.recovery_codes_json`)
    .run(username, secret, JSON.stringify(recovery), nowIso())
  return { secret, otpauth_uri: `otpauth://totp/Atlas:${encodeURIComponent(username)}?secret=${secret}&issuer=Atlas`, recovery_codes: recovery }
}
export function verify2faEnroll(username: string, code: string) {
  const row = db().prepare('SELECT secret_enc FROM twofa_enrollments WHERE username = ?').get(username) as any
  if (!row || !verifyTotp(row.secret_enc, code)) return { ok: false, error: '验证码不正确' }
  db().prepare('UPDATE twofa_enrollments SET enabled = 1 WHERE username = ?').run(username)
  return { ok: true }
}
export function disable2fa(username: string, code: string) {
  const row = db().prepare('SELECT secret_enc FROM twofa_enrollments WHERE username = ?').get(username) as any
  if (!row || !verifyTotp(row.secret_enc, code)) return { ok: false, error: '验证码不正确' }
  db().prepare('UPDATE twofa_enrollments SET enabled = 0 WHERE username = ?').run(username)
  return { ok: true }
}
export function is2faEnabled(username: string) {
  const row = db().prepare('SELECT enabled FROM twofa_enrollments WHERE username = ?').get(username) as any
  return !!Number(row?.enabled)
}

// ---- 统一请求策略 ----
export function listRequestPolicies() {
  return db().prepare('SELECT * FROM request_policies ORDER BY priority ASC, created_at DESC').all() as any[]
}
export function saveRequestPolicy(body: any, by: string) {
  const id = String(body.id || ('pol_' + crypto.randomBytes(6).toString('hex')))
  const policy = typeof body.policy === 'string' ? body.policy : JSON.stringify(body.policy || {})
  db().prepare(`INSERT INTO request_policies (id, scope, target, policy_json, enabled, priority, updated_by, updated_at)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET scope=excluded.scope, target=excluded.target, policy_json=excluded.policy_json, enabled=excluded.enabled, priority=excluded.priority, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .run(id, String(body.scope || 'global'), String(body.target || '*'), policy, body.enabled === false ? 0 : 1, Number(body.priority || 100), by, nowIso())
  return { ok: true, id }
}
export function deleteRequestPolicy(id: string) {
  return Number((db().prepare('DELETE FROM request_policies WHERE id = ?').run(id) as any).changes || 0) > 0
}

// ---- 性能监控聚合 ----
export function aggregateMetrics(minutes = 60) {
  const since = new Date(Date.now() - minutes * 60000).toISOString()
  const rows = db().prepare(`SELECT provider, model, COUNT(*) AS requests,
    SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS errors,
    SUM(latency_ms) AS latency_sum_ms, SUM(input_tokens) AS input_tokens,
    SUM(output_tokens) AS output_tokens, SUM(credit) AS credit
    FROM requests WHERE created_at >= ? GROUP BY provider, model ORDER BY requests DESC LIMIT 100`).all(since) as any[]
  return rows.map((r) => ({ ...r, avg_latency_ms: r.requests ? Math.round(r.latency_sum_ms / r.requests) : 0, error_rate: r.requests ? Number((r.errors / r.requests).toFixed(4)) : 0 }))
}

// ---- 备份与恢复（绝不覆盖业务数据，只生成副本；恢复需显式确认） ----
export function createBackup(note = '') {
  const dir = path.join(settings.dataDir, 'backups')
  fs.mkdirSync(dir, { recursive: true })
  const id = 'bk_' + new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  const dest = path.join(dir, `${id}.sqlite`)
  const src = settings.dbFile
  if (!fs.existsSync(src)) return { ok: false, error: '数据库文件不存在' }
  fs.copyFileSync(src, dest)
  const bytes = fs.statSync(dest).size
  db().prepare('INSERT INTO backup_records (id, path, bytes, note, created_at) VALUES (?,?,?,?,?)').run(id, dest, bytes, note, nowIso())
  return { ok: true, id, path: dest, bytes }
}
export function listBackups() {
  return db().prepare('SELECT * FROM backup_records ORDER BY created_at DESC LIMIT 50').all() as any[]
}
export function restoreBackup(id: string): { ok: boolean; error?: string } {
  const row = db().prepare('SELECT * FROM backup_records WHERE id = ?').get(id) as any
  if (!row || !fs.existsSync(row.path)) return { ok: false, error: '备份不存在' }
  // 安全检查：仅允许指向 DATA_DIR/backups 内的 sqlite 文件
  const allowed = path.resolve(settings.dataDir, 'backups') + path.sep
  if (!path.resolve(row.path).startsWith(allowed)) return { ok: false, error: '备份路径非法' }
  const tmp = settings.dbFile + '.restore-' + Date.now()
  fs.copyFileSync(row.path, tmp)
  fs.renameSync(tmp, settings.dbFile)
  return { ok: true }
}
