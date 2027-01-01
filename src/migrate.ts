/** MySQL(credit_mcp) → SQLite 一次性数据迁移（幂等：INSERT OR REPLACE）。 */
import { db, initSchema, nowIso } from './db.js'

export interface MysqlConfig {
  host?: string
  port?: number
  user?: string
  password?: string
  database?: string
}

function mysqlCfg(o: MysqlConfig = {}): Required<MysqlConfig> {
  return {
    host: o.host || process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(o.port || process.env.MYSQL_PORT || 3306),
    user: o.user || process.env.MYSQL_USER || 'credit',
    password: o.password ?? process.env.MYSQL_PASSWORD ?? '',
    database: o.database || process.env.MYSQL_DATABASE || 'credit_mcp',
  }
}

function toIso(v: any): string {
  if (v == null) return ''
  if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)) return v
  const n = Number(v)
  if (Number.isFinite(n) && n > 0) {
    const ms = n < 1e12 ? n * 1000 : n
    return new Date(ms).toISOString()
  }
  return String(v)
}

function jsonText(v: any): string {
  if (v == null) return '{}'
  if (typeof v === 'string') return v
  if (Buffer.isBuffer(v)) return v.toString('utf8')
  try { return JSON.stringify(v) } catch { return '{}' }
}

export async function migrateFromMysql(opts: MysqlConfig = {}): Promise<{ ok: boolean; migrated: Record<string, number>; error?: string }> {
  initSchema()
  const cfg = mysqlCfg(opts)
  const migrated: Record<string, number> = {}
  let conn: any
  try {
    const mysql = await import('mysql2/promise')
    conn = await mysql.createConnection(cfg)
  } catch (e: any) {
    return { ok: false, migrated, error: `MySQL 连接失败: ${e.message}` }
  }
  const d = db()
  try {
    const [accRows] = await conn.query('SELECT platform, row_id, account_id, account, data, updated_at_ms FROM account_state')
    const insAcc = d.prepare('INSERT OR REPLACE INTO account_state (platform, row_id, data, updated_at_ms) VALUES (?,?,?,?)')
    for (const r of accRows as any[]) insAcc.run(String(r.platform || ''), String(r.row_id || ''), jsonText(r.data), Number(r.updated_at_ms || 0))
    migrated.account_state = (accRows as any[]).length

    const [entryRows] = await conn.query('SELECT section, entry_key, data, updated_at_ms FROM state_entries')
    const insEntry = d.prepare('INSERT OR REPLACE INTO state_entries (section, entry_key, data, updated_at_ms) VALUES (?,?,?,?)')
    for (const r of entryRows as any[]) insEntry.run(String(r.section || ''), String(r.entry_key || ''), jsonText(r.data), Number(r.updated_at_ms || 0))
    migrated.state_entries = (entryRows as any[]).length

    const [sessRows] = await conn.query('SELECT sid, username, ip, user_agent, created_at, last_active_at, expires_at, revoked, refresh_hash FROM auth_sessions')
    const insSess = d.prepare('INSERT OR REPLACE INTO auth_sessions (id, username, created_at, last_active_at, expires_at, revoked, refresh_hash, ip, user_agent) VALUES (?,?,?,?,?,?,?,?,?)')
    for (const r of sessRows as any[]) {
      insSess.run(String(r.sid || ''), String(r.username || ''), toIso(r.created_at), toIso(r.last_active_at), Number(r.expires_at || 0), Number(r.revoked || 0), String(r.refresh_hash || ''), String(r.ip || ''), String(r.user_agent || ''))
    }
    migrated.auth_sessions = (sessRows as any[]).length

    const [reqRows] = await conn.query('SELECT * FROM requests')
    const insReq = d.prepare('INSERT OR REPLACE INTO requests (id, key_id, provider, model, status, latency_ms, input_tokens, output_tokens, path, error, owner, credit, created_at, cache_read, cache_write) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    for (const r of reqRows as any[]) {
      insReq.run(Number(r.id || 0) || null as any, String(r.key_id || ''), String(r.provider || ''), String(r.model || ''), Number(r.status || 0), Number(r.latency_ms || 0), Number(r.input_tokens || 0), Number(r.output_tokens || 0), String(r.path || ''), String(r.error || ''), String(r.owner || ''), Number(r.credit || 0), toIso(r.created_at), Number(r.cache_read || 0), Number(r.cache_write || 0))
    }
    migrated.requests = (reqRows as any[]).length

    // credits_detail（旧表结构：credits / amount / kind）
    try {
      const [cdRows] = await conn.query('SELECT * FROM credits_detail')
      const insCd = d.prepare('INSERT OR REPLACE INTO credits_detail (username, delta, balance_after, reason, actor, created_at) VALUES (?,?,?,?,?,?)')
      for (const r of cdRows as any[]) {
        insCd.run(String(r.account || r.username || ''), Number(r.amount || r.credits || 0), 0, String(r.kind || r.note || ''), 'migrate', toIso(r.created_at || r.ts))
      }
      migrated.credits_detail = (cdRows as any[]).length
    } catch { migrated.credits_detail = 0 }
  } catch (e: any) {
    return { ok: false, migrated, error: `迁移失败: ${e.message}` }
  } finally {
    try { await conn.end() } catch { /* ignore */ }
  }
  return { ok: true, migrated }
}
