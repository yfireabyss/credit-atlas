/**
 * P2 安全与运维：IP 黑白名单、Guardrails（PII 脱敏 / prompt injection 拦截）、SSRF 出站校验、Webhook 事件投递。
 * 所有开关持久化在 state_entries(section='security_config')，默认关闭以避免影响既有链路。
 */
import { db, nowIso } from './db.js'
import { auditWrite } from './audit.js'

export interface SecurityConfig {
  ipAllowlist: string[]
  ipBlocklist: string[]
  guardrailsEnabled: boolean
  piiRedaction: boolean
  injectionBlock: boolean
  ssrfBlock: boolean
  webhookEnabled: boolean
}
const DEFAULTS: SecurityConfig = {
  ipAllowlist: [], ipBlocklist: [], guardrailsEnabled: false,
  piiRedaction: true, injectionBlock: true, ssrfBlock: true, webhookEnabled: false,
}

function getEntry(key: string): any {
  try {
    const r = db().prepare("SELECT data FROM state_entries WHERE section='security_config' AND entry_key=?").get(key) as any
    return r ? JSON.parse(r.data || '{}') : null
  } catch { return null }
}
function setEntry(key: string, value: any): void {
  db().prepare(`INSERT INTO state_entries (section, entry_key, data, updated_at_ms) VALUES ('security_config',?,?,?)
    ON CONFLICT(section, entry_key) DO UPDATE SET data=excluded.data, updated_at_ms=excluded.updated_at_ms`)
    .run(key, JSON.stringify(value), Date.now())
}
export function getSecurityConfig(): SecurityConfig {
  const saved = getEntry('config') || {}
  const cfg = { ...DEFAULTS, ...saved }
  const ip = getEntry('ip') || {}
  cfg.ipAllowlist = Array.isArray(ip.allow) ? ip.allow : cfg.ipAllowlist
  cfg.ipBlocklist = Array.isArray(ip.block) ? ip.block : cfg.ipBlocklist
  return cfg
}
export function saveSecurityConfig(patch: Partial<SecurityConfig>): SecurityConfig {
  const cur = getSecurityConfig()
  const next = { ...cur, ...patch }
  const { ipAllowlist, ipBlocklist, ...rest } = next
  setEntry('config', rest)
  setEntry('ip', { allow: ipAllowlist, block: ipBlocklist })
  return next
}

// ---- IP 匹配（支持 CIDR / 精确 IP）----
export function ipMatch(rule: string, ip: string): boolean {
  const r = String(rule || '').replace(/^::ffff:/, '').trim(), a = String(ip || '').replace(/^::ffff:/, '').trim()
  if (!r) return false
  if (!r.includes('/')) return r === a
  const [base, bitsRaw] = r.split('/')
  const bits = Number(bitsRaw)
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false
  const toInt = (s: string) => s.split('.').reduce((acc, p) => (acc << 8) + (Number(p) & 255), 0) >>> 0
  if (!/^\d+(\.\d+){3}$/.test(base) || !/^\d+(\.\d+){3}$/.test(a)) return false
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
  return (toInt(base) & mask) === (toInt(a) & mask)
}
export function clientIp(req: any): string {
  const fwd = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim()
  return (fwd || String(req?.ip || req?.socket?.remoteAddress || '')).replace(/^::ffff:/, '')
}
export function checkIp(req: any, cfg = getSecurityConfig()): { ok: boolean; code?: string; message?: string } {
  const ip = clientIp(req)
  if (!ip) return { ok: true }
  if (cfg.ipBlocklist.some((r) => ipMatch(r, ip))) return { ok: false, code: 'ip_blocked', message: '来源 IP 已被禁止' }
  if (cfg.ipAllowlist.length && !cfg.ipAllowlist.some((r) => ipMatch(r, ip))) return { ok: false, code: 'ip_not_allowed', message: '来源 IP 不在白名单内' }
  return { ok: true }
}

// ---- Guardrails：PII 脱敏 + prompt injection 拦截 ----
const PII_PATTERNS: Array<[RegExp, string]> = [
  [/\b1[3-9]\d{9}\b/g, '[手机号已脱敏]'],
  [/\b\d{17}[\dXx]\b/g, '[身份证已脱敏]'],
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '[邮箱已脱敏]'],
  [/\b\d{16,19}\b/g, '[卡号已脱敏]'],
]
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /disregard\s+(all\s+)?(previous|prior|system)\s+(instructions|prompt)/i,
  /you\s+are\s+now\s+(a|an|the)\s+/i,
  /system\s*:\s*(you|override|bypass)/i,
  /忽略(以上|之前|前面)(所有)?(指令|提示|规则)/i,
  /无视(以上|之前|系统)(所有)?(指令|提示|规则)/i,
  /泄露(系统)?(提示词|指令|密钥|密码)/i,
]
export function redactPii(text: string): string {
  let out = String(text ?? '')
  for (const [re, replacement] of PII_PATTERNS) out = out.replace(re, replacement)
  return out
}
export function checkGuardrails(body: any, cfg = getSecurityConfig()): { ok: boolean; code?: string; message?: string; redacted?: boolean } {
  if (!cfg.guardrailsEnabled) return { ok: true }
  const collect = (v: any, out: string[], depth = 0) => {
    if (depth > 8) return
    if (typeof v === 'string') out.push(v)
    else if (Array.isArray(v)) v.forEach((x) => collect(x, out, depth + 1))
    else if (v && typeof v === 'object') Object.values(v).forEach((x) => collect(x, out, depth + 1))
  }
  const texts: string[] = []
  collect(body, texts)
  if (cfg.injectionBlock) {
    for (const t of texts) {
      if (INJECTION_PATTERNS.some((re) => re.test(t))) return { ok: false, code: 'prompt_injection_blocked', message: '请求命中 Guardrails：疑似 prompt injection' }
    }
  }
  return { ok: true }
}

// ---- SSRF 出站地址校验 ----
const PRIVATE_PATTERNS = [
  /^127\./, /^10\./, /^192\.168\./, /^169\.254\./, /^0\./, /^::1$/, /^\[::1\]/,
  /^172\.(1[6-9]|2\d|3[01])\./, /^localhost$/i, /^\.local$/i, /^metadata\.google\.internal$/i,
]
export function assertSafeOutboundUrl(raw: string, cfg = getSecurityConfig()): { ok: boolean; code?: string; message?: string } {
  if (!cfg.ssrfBlock) return { ok: true }
  let u: URL
  try { u = new URL(String(raw || '')) } catch { return { ok: false, code: 'invalid_url', message: 'URL 格式非法' } }
  if (!['http:', 'https:'].includes(u.protocol)) return { ok: false, code: 'ssrf_blocked', message: '仅允许 http/https 出站地址' }
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (PRIVATE_PATTERNS.some((p) => p.test(host))) return { ok: false, code: 'ssrf_blocked', message: `SSRF 防护：拒绝私网/回环/元数据地址 ${host}` }
  return { ok: true }
}

// ---- Webhook 订阅与事件投递 ----
export interface Webhook { id: string; url: string; events: string[]; secret: string; enabled: boolean; fail_count: number; last_error: string; created_at: string }
export function listWebhooks(): Webhook[] {
  try {
    return (db().prepare("SELECT * FROM webhooks ORDER BY id DESC").all() as any[]).map((r) => ({
      ...r, events: (() => { try { return JSON.parse(r.events || '[]') } catch { return [] } })(), enabled: !!Number(r.enabled),
    }))
  } catch { return [] }
}
export function saveWebhook(input: { id?: string; url: string; events?: string[]; secret?: string; enabled?: boolean }): { ok: boolean; webhook?: Webhook; error?: string } {
  const url = String(input.url || '').trim()
  const chk = assertSafeOutboundUrl(url)
  if (!chk.ok) return { ok: false, error: chk.message }
  const id = input.id || ('wh_' + Math.random().toString(36).slice(2, 10))
  const cur = listWebhooks().find((w) => w.id === id)
  const existing = cur || { id, url, events: input.events || ['*'], secret: input.secret || '', enabled: input.enabled !== false, fail_count: 0, last_error: '', created_at: nowIso() }
  const next = {
    id, url,
    events: JSON.stringify(input.events !== undefined ? input.events : existing.events),
    secret: input.secret !== undefined ? String(input.secret) : existing.secret,
    enabled: (input.enabled !== undefined ? input.enabled : existing.enabled) ? 1 : 0,
    fail_count: existing.fail_count, last_error: existing.last_error, created_at: existing.created_at,
  }
  db().prepare(`INSERT INTO webhooks (id, url, events, secret, enabled, fail_count, last_error, created_at) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET url=excluded.url, events=excluded.events, secret=excluded.secret, enabled=excluded.enabled`)
    .run(next.id, next.url, next.events, next.secret, next.enabled, next.fail_count, next.last_error, next.created_at)
  return { ok: true, webhook: listWebhooks().find((w) => w.id === id) }
}
export function deleteWebhook(id: string): boolean {
  const r = db().prepare('DELETE FROM webhooks WHERE id = ?').run(id)
  return Number((r as any).changes || 0) > 0
}
export async function emitWebhook(event: string, data: any, actor = ''): Promise<number> {
  const cfg = getSecurityConfig()
  if (!cfg.webhookEnabled) return 0
  const hooks = listWebhooks().filter((w) => w.enabled && (w.events.includes('*') || w.events.includes(event)))
  let sent = 0
  for (const h of hooks) {
    try {
      const body = JSON.stringify({ event, at: nowIso(), actor, data })
      const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'credit-atlas-webhook/0.3.0' }
      if (h.secret) headers['x-atlas-signature'] = cryptoHmac(body, h.secret)
      const res = await fetch(h.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(8000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      db().prepare('UPDATE webhooks SET fail_count=0, last_error=? WHERE id=?').run('', h.id)
      sent++
    } catch (e: any) {
      const err = String(e?.message || e).slice(0, 200)
      db().prepare('UPDATE webhooks SET fail_count=fail_count+1, last_error=? WHERE id=?').run(err, h.id)
      auditWrite(actor || 'system', 'webhook.fail', h.id, err)
    }
  }
  return sent
}
function cryptoHmac(body: string, secret: string): string {
  try { return require('node:crypto').createHmac('sha256', secret).update(body).digest('hex') } catch { return '' }
}
