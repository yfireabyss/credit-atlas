/**
 * Credit Atlas 0.3.0 HTTP 应用（Fastify）：控制面 /api/*、兼容网关 /v1/*、静态前端。
 * 单端口（默认 3100）同时提供前端与 API。
 */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import fastifyStatic from '@fastify/static'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { derivePublicBaseUrl, settings } from './config.js'
import { db, initSchema, nowIso } from './db.js'
import {
  ACCESS_TTL_SECONDS, REFRESH_COOKIE, createSession, findSessionByRefresh, getUser, hashPassword,
  identify, issueToken, listUsers, refreshCookieHeader, revokeByRefresh, revokeSession, setPassword, verifyPassword,
} from './security.js'
import { getPlatform, updatePlatform, findVirtualKey, savePlatform, type PlatformDoc } from './platform-state.js'
import { addCredits, chargeUser, creditsLedger, isUnlimitedRole } from './credits.js'
import { effectiveMultiplier, entriesOf, exposedCatalog, findCatalogItem, setModelRate } from './rates.js'
import { enterInFlight, inFlight, leaveInFlight } from './metrics.js'
import { relayViaDsh } from './dsh-relay.js'
import { availabilityOverview, isModelAvailable, probeAvailability, resetAvailability, setModelAvailability, setAccountAvailability } from './availability.js'
import { isDshModelExposed, setDshModelExposed } from './dsh-exposure.js'
import { autoDeclareDshModels, deletePublicModel, getPublicModel, listPublicModels, savePublicModel } from './public-models.js'
import { inhouseMarketView, installInhousePlugin, listInstalledInhouse, removeInhousePlugin, toggleInhousePlugin, updateInhousePlugin } from './inhouse-plugins.js'
import { DEFAULT_ADMIN_PASS, bootstrapState, isBootstrapDone, setMustChangePassword } from './bootstrap.js'
import { completeBootstrap } from './seed.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

interface Block {
  id: number
  scope: string
  user_id: string
  model_id: string
  provider_id: string
  until_ms: number
  reason: string
}

function isAdmin(role: string): boolean {
  return role === 'superadmin' || role === 'admin'
}

function canManage(actor: { username: string; role: string }, target: { username: string; role: string; parent_admin?: string }): boolean {
  if (actor.role === 'superadmin') return true
  if (actor.role !== 'admin') return false
  if (target.role !== 'user') return false
  return String(target.parent_admin || '') === actor.username
}

export function blockCheck(username: string, modelId: string, provider: string): string | null {
  const now = Date.now()
  const rows = (db().prepare('SELECT * FROM traffic_blocks WHERE until_ms = 0 OR until_ms > ?').all(now) as any[])
  for (const b of rows) {
    if (b.scope === 'user' && b.user_id === username) return 'user_suspended'
    if (b.scope === 'user_model' && b.user_id === username && (b.model_id === modelId || b.model_id === '*')) return 'model_forbidden_for_user'
    if (b.scope === 'user_provider' && b.user_id === username && b.provider_id === provider) return 'provider_forbidden_for_user'
  }
  return null
}

export function buildApp(): FastifyInstance {
  initSchema()
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024 * 1024 })
  // 自研插件：异步注册（Fastify 在 ready 前完成），从 DATA_DIR/plugins 加载已启用的插件
  app.register(async (instance: any) => {
    try {
      const { loadInhousePlugins } = await import('./inhouse-loader.js')
      await loadInhousePlugins(instance)
    } catch (e: any) {
      console.error('[inhouse] 插件加载异常:', String(e?.message || e).slice(0, 200))
    }
  })

  // ---- 健康检查 ----
  app.get('/health', async () => ({
    ok: true,
    version: readVersion(),
    build: readVersion(),
    db: 'sqlite',
    users: (db().prepare('SELECT COUNT(*) AS n FROM users').get() as any).n,
    bootstrapDone: isBootstrapDone(),
  }))

  // ---- 系统信息（地址自适应：前端显示的对外地址/端口以此为准） ----
  app.get('/api/system/info', async (req) => {
    const headers = req.headers as any
    const pub = derivePublicBaseUrl(headers)
    let needBootstrap = false
    try { needBootstrap = !isBootstrapDone() } catch { /* ignore */ }
    return {
      version: readVersion(),
      brandName: settings.brandName,
      brandTagline: settings.brandTagline,
      publicBaseUrl: pub,
      publicHost: (() => { try { const u = new URL(pub); return u.hostname } catch { return '' } })(),
      publicPort: (() => { try { const u = new URL(pub); return Number(u.port || (u.protocol === 'https:' ? 443 : 80)) } catch { return settings.port } })(),
      listenHost: settings.host,
      listenPort: settings.port,
      configuredBaseUrl: settings.publicBaseUrl || '',
      bootstrapDone: !needBootstrap,
    }
  })

  // ---- 鉴权辅助 ----
  const authOf = (req: FastifyRequest) => identify(req.headers as any)
  // 初始引导门禁：引导完成前只放行登录、改密、引导状态查询
  const BOOTSTRAP_ALLOW = new Set(['/api/login', '/api/auth/refresh', '/api/auth/logout', '/api/auth/change-password', '/api/bootstrap/status', '/api/system/info'])
  const isBootstrapAllowed = (url: string) => BOOTSTRAP_ALLOW.has(String(url || '').split('?')[0])

  const requireAuth = (req: FastifyRequest, reply: FastifyReply) => {
    const id = authOf(req)
    if (!id) { reply.code(401).send({ error: '未登录或登录已过期' }); return null }
    // 首次登录强制改密：未改密前只允许改密接口
    if (id.mustChangePassword && !String(req.url || '').startsWith('/api/auth/change-password')) {
      reply.code(403).send({ error: '必须先修改初始口令', code: 'must_change_password' }); return null
    }
    return id
  }
  const requireAdmin = (req: FastifyRequest, reply: FastifyReply) => {
    const id = requireAuth(req, reply)
    if (!id) return null
    if (!isAdmin(id.role)) { reply.code(403).send({ error: '需要管理员权限' }); return null }
    return id
  }
  // 引导完成前：除白名单外的 /api/* 一律 403 bootstrap_required（包含所有写操作）
  app.addHook('preHandler', async (req, reply) => {
    const url = String((req as any).raw?.url || req.url || '')
    if (!url.startsWith('/api/')) return
    if (isBootstrapDone()) return
    if (isBootstrapAllowed(url)) return
    reply.code(403).send({ error: '系统尚未完成初始引导：请先用默认管理员登录并修改初始口令', code: 'bootstrap_required' })
  })

  // ---- 登录 / 会话 ----
  app.post('/api/login', async (req, reply) => {
    const b = (req.body || {}) as any
    const username = String(b.username || b.user || b.u || '').trim()
    const password = String(b.password || b.pass || b.p || '')
    if (!username || !password) { reply.code(401); return { error: '用户名或密码错误' } }
    const u = getUser(username)
    if (!u || Number(u.disabled) || !verifyPassword(password, u as any)) { reply.code(401); return { error: '用户名或密码错误' } }
    const { session, refreshToken } = createSession(username, String((req as any).ip || ''), String(req.headers['user-agent'] || ''))
    reply.header('set-cookie', refreshCookieHeader(refreshToken))
    const must = Number((u as any).must_change_password ?? 0) === 1
    return { ok: true, token: issueToken(u), access_token: issueToken(u), session: { id: session.id, username }, mustChangePassword: must, bootstrapDone: isBootstrapDone() }
  })

  // ---- 初始引导：状态查询 ----
  app.get('/api/bootstrap/status', async () => {
    const st = bootstrapState()
    return { done: st.done, adminUsername: st.adminUsername, completedAt: st.completedAt }
  })

  // ---- 首次登录强制改密：成功后 admin@123 立即失效，引导完成 ----
  app.post('/api/auth/change-password', async (req, reply) => {
    const id = authOf(req)
    if (!id) { reply.code(401); return { error: '未登录或登录已过期' } }
    if (!id.mustChangePassword) { reply.code(400); return { error: '当前账号不需要修改初始口令', code: 'not_required' } }
    const b = (req.body || {}) as any
    const newPassword = String(b.newPassword || b.password || b.new_pass || '')
    if (newPassword.length < 8) { reply.code(400); return { error: '新口令至少 8 位', code: 'password_too_short' } }
    if (newPassword === DEFAULT_ADMIN_PASS) { reply.code(400); return { error: '不得继续使用初始口令 admin@123', code: 'password_is_default' } }
    setPassword(id.username, newPassword)
    setMustChangePassword(id.username, false)
    completeBootstrap(id.username)
    return { ok: true, bootstrapDone: true }
  })

  app.post('/api/auth/refresh', async (req, reply) => {
    const raw = extractCookie(req.headers.cookie, REFRESH_COOKIE) || ''
    const s = findSessionByRefresh(raw)
    if (!s) { reply.code(401); return { error: '刷新令牌无效' } }
    const u = getUser(s.username)
    if (!u || Number(u.disabled)) { reply.code(401); return { error: '账号不可用' } }
    const { refreshToken } = createSession(u.username)
    reply.header('set-cookie', refreshCookieHeader(refreshToken))
    return { ok: true, token: issueToken(u), access_token: issueToken(u) }
  })

  app.post('/api/auth/logout', async (req, reply) => {
    const raw = extractCookie(req.headers.cookie, REFRESH_COOKIE) || ''
    if (raw) revokeByRefresh(raw)
    reply.header('set-cookie', 'ct_refresh=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0')
    return { ok: true }
  })

  app.get('/api/me', async (req, reply) => {
    const id = requireAuth(req, reply) as any
    if (!id) return
    const u = getUser(id.username) as any
    const usage = db().prepare('SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens, COALESCE(SUM(credit),0) AS credit FROM requests WHERE owner = ?').get(id.username) as any
    return { user: { name: id.username, username: id.username, role: id.role, email: String((u as any)?.email || ''), unlimitedCredits: isUnlimitedRole(id.role), credits: Number(u?.credits || 0), mustChangePassword: !!id.mustChangePassword }, usage, credits: Number(u?.credits || 0), bootstrapDone: isBootstrapDone() }
  })

  // ---- 用户与积分（三级：superadmin / admin / user） ----
  app.get('/api/users', async (req, reply) => {
    const id = requireAuth(req, reply) as any
    if (!id) return
    let rows = listUsers()
    if (id.role === 'admin') rows = rows.filter((u) => u.role === 'user' && u.parent_admin === id.username)
    if (id.role === 'user') rows = rows.filter((u) => u.username === id.username)
    return { data: rows.map((u) => ({ username: u.username, role: u.role, email: String((u as any).email || ''), unlimitedCredits: isUnlimitedRole(u.role), parent_admin: u.parent_admin, disabled: !!u.disabled, credits: Number(u.credits || 0), total_credits: Number(u.total_credits || 0), used_credits: Number(u.used_credits || 0), created_at: u.created_at })) }
  })

  app.post('/api/users', async (req, reply) => {
    if (!isBootstrapDone()) { reply.code(403); return { error: '系统尚未完成初始引导，不能创建用户', code: 'bootstrap_required' } }
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const username = String(b.username || '').trim()
    const password = String(b.password || '')
    const role = String(b.role || 'user')
    if (!username || !password) { reply.code(400); return { error: '缺少用户名或密码' } }
    if (getUser(username)) { reply.code(409); return { error: '用户已存在' } }
    if (id.role !== 'superadmin' && role !== 'user') { reply.code(403); return { error: '只有超级管理员可以创建管理员' } }
    const parent = id.role === 'admin' ? id.username : String(b.parent_admin || '')
    const salt = (await import('node:crypto')).randomBytes(16).toString('hex')
    const hash = (await import('node:crypto')).pbkdf2Sync(password, salt, 120000, 32, 'sha256').toString('hex')
    db().prepare(`INSERT INTO users (username, salt, hash, pbkdf2_iterations, role, parent_admin, disabled, allow_web_login, credits, total_credits, used_credits, created_at, updated_at, email) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(username, salt, hash, 120000, role, parent, 0, 1, Number(b.credits || 0), Number(b.credits || 0), 0, nowIso(), nowIso(), String(b.email || '').trim())
    return { ok: true, user: { username, role, parent_admin: parent } }
  })

  app.patch('/api/users/:name', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const target = getUser((req.params as any).name)
    if (!target) { reply.code(404); return { error: '用户不存在' } }
    if (!canManage(id, target)) { reply.code(403); return { error: '无权管理该用户' } }
    const b = (req.body || {}) as any
    if (typeof b.disabled === 'boolean') db().prepare('UPDATE users SET disabled=? WHERE username=?').run(b.disabled ? 1 : 0, target.username)
    if (typeof b.role === 'string' && id.role === 'superadmin' && ['user', 'admin', 'superadmin'].includes(b.role)) db().prepare('UPDATE users SET role=? WHERE username=?').run(b.role, target.username)
    if (typeof b.parent_admin === 'string') db().prepare('UPDATE users SET parent_admin=? WHERE username=?').run(b.parent_admin, target.username)
    if (typeof b.password === 'string' && b.password) setPassword(target.username, b.password)
    if (typeof b.email === 'string') db().prepare('UPDATE users SET email=? WHERE username=?').run(b.email.trim(), target.username)
    return { ok: true }
  })

  app.delete('/api/users/:name', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const target = getUser((req.params as any).name)
    if (!target) { reply.code(404); return { error: '用户不存在' } }
    if (!canManage(id, target) || target.role === 'superadmin') { reply.code(403); return { error: '无权删除该用户' } }
    db().prepare('DELETE FROM users WHERE username=?').run(target.username)
    return { ok: true }
  })

  app.post('/api/users/:name/credits', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const target = getUser((req.params as any).name)
    if (!target) { reply.code(404); return { error: '用户不存在' } }
    if (!canManage(id, target)) { reply.code(403); return { error: '无权管理该用户积分' } }
    if (isUnlimitedRole(target.role)) { reply.code(400); return { error: '超级管理员余额无限，只记录已用积分，不可充值或扣减', code: 'unlimited_credits' } }
    const b = (req.body || {}) as any
    const delta = Number(b.delta ?? b.amount ?? 0)
    try { const balance = addCredits(target.username, delta, String(b.reason || '管理员调整'), id.username); return { ok: true, credits: balance } } catch (e: any) { reply.code(400); return { error: e.message } }
  })

  app.get('/api/users/:name/credits', async (req, reply) => {
    const id = requireAuth(req, reply) as any
    if (!id) return
    const target = getUser((req.params as any).name)
    if (!target) { reply.code(404); return { error: '用户不存在' } }
    if (id.username !== target.username && !canManage(id, target)) { reply.code(403); return { error: '无权查看' } }
    return { data: creditsLedger(target.username) }
  })

  // ---------------- 个人设置：邮箱与自助改密 ----------------
  app.patch('/api/me/profile', async (req, reply) => {
    const id = requireAuth(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    if (b.email !== undefined) {
      const email = String(b.email || '').trim()
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { reply.code(400); return { error: '邮箱格式不正确', code: 'invalid_email' } }
      db().prepare('UPDATE users SET email=? WHERE username=?').run(email, id.username)
    }
    const u = getUser(id.username) as any
    return { ok: true, email: String(u?.email || '') }
  })

  app.post('/api/me/change-password', async (req, reply) => {
    const id = requireAuth(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const oldPassword = String(b.oldPassword || b.old_password || '')
    const newPassword = String(b.newPassword || b.new_password || '')
    if (newPassword.length < 8) { reply.code(400); return { error: '新密码至少 8 位', code: 'password_too_short' } }
    const u = getUser(id.username) as any
    const { verifyPassword } = await import('./security.js')
    if (!u || !verifyPassword(oldPassword, { salt: u.salt, hash: u.hash, pbkdf2Iterations: u.pbkdf2_iterations })) {
      reply.code(400); return { error: '当前密码不正确', code: 'wrong_password' }
    }
    setPassword(id.username, newPassword)
    return { ok: true }
  })

  app.get('/api/me/credits', async (req, reply) => {
    const id = requireAuth(req, reply) as any
    if (!id) return
    return { data: creditsLedger(id.username) }
  })

  // ---- 封堵（traffic_blocks） ----
  const activeBlocks = (now = Date.now()): Block[] =>
    (db().prepare('SELECT * FROM traffic_blocks WHERE until_ms = 0 OR until_ms > ?').all(now) as any[]) as Block[]


  app.get('/api/blocks', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return { data: activeBlocks() }
  })

  app.post('/api/blocks', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const scope = String(b.scope || (b.model_id ? 'user_model' : 'user'))
    if (!['user', 'user_model', 'user_provider'].includes(scope)) { reply.code(400); return { error: 'scope 非法' } }
    const untilMs = b.until_ms ? Number(b.until_ms) : (b.minutes ? Date.now() + Number(b.minutes) * 60000 : 0)
    db().prepare('INSERT INTO traffic_blocks (scope, user_id, model_id, provider_id, until_ms, reason, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)').run(scope, String(b.user_id || ''), String(b.model_id || ''), String(b.provider_id || ''), untilMs, String(b.reason || ''), id.username, nowIso())
    return { ok: true }
  })

  app.delete('/api/blocks/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    db().prepare('DELETE FROM traffic_blocks WHERE id = ?').run(Number((req.params as any).id))
    return { ok: true }
  })

  // ---- Wiki（按角色分级可见） ----
  const visRank: Record<string, number> = { public: 0, user: 0, admin: 1, superadmin: 2 }
  const roleRank = (r: string) => (r === 'superadmin' ? 2 : r === 'admin' ? 1 : 0)
  const canSee = (vis: string, role: string) => roleRank(role) >= (visRank[vis] ?? 0)

  app.get('/api/wiki', async (req, reply) => {
    const id = authOf(req)
    const rows = db().prepare('SELECT slug, title, visibility, ord, updated_at FROM wiki_pages ORDER BY ord ASC').all() as any[]
    return { data: rows.filter((r) => canSee(r.visibility, id?.role || 'user')) }
  })

  app.get('/api/wiki/:slug', async (req, reply) => {
    const id = authOf(req)
    const row = db().prepare('SELECT * FROM wiki_pages WHERE slug = ?').get((req.params as any).slug) as any
    if (!row) { reply.code(404); return { error: '页面不存在' } }
    if (!canSee(row.visibility, id?.role || 'user')) { reply.code(403); return { error: '无权查看' } }
    return { page: row }
  })

  app.post('/api/wiki', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const visibility = String(b.visibility || 'public')
    if (id.role !== 'superadmin' && visibility !== 'admin') { reply.code(403); return { error: '只有超级管理员可编辑该级别页面' } }
    db().prepare(`INSERT INTO wiki_pages (slug, title, content, visibility, ord, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(slug) DO UPDATE SET title=excluded.title, content=excluded.content, visibility=excluded.visibility, ord=excluded.ord, updated_at=excluded.updated_at`)
      .run(String(b.slug || ''), String(b.title || ''), String(b.content || ''), visibility, Number(b.ord || 0), nowIso())
    return { ok: true }
  })

  // ---- 模型目录与倍率 ----
  app.get('/api/models', async (req, reply) => {
    const id = authOf(req)
    const doc = getPlatform()
    return { data: exposedCatalog(doc).map((m) => ({ id: m.id, name: m.name, displayName: m.displayName, exposed: m.exposed, multiplier: m.multiplier, effectiveMultiplier: effectiveMultiplier(m.id, id?.username, doc), contextWindow: m.contextWindow, maxTokens: m.maxTokens, tools: m.tools, input: m.input, output: m.output })) }
  })

  app.patch('/api/models/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const mid = String((req.params as any).id)
    updatePlatform((doc) => {
      const e = (doc.models as any).entries.find((x: any) => x.id === mid || x.alias === mid)
      if (e) {
        if (typeof b.exposed === 'boolean') e.exposed = b.exposed
        if (typeof b.alias === 'string') e.alias = b.alias || undefined
        if (typeof b.multiplier === 'number') e.multiplier = b.multiplier
        if (typeof b.displayName === 'string') e.customName = b.displayName
      }
      return doc
    })
    if (typeof b.multiplier === 'number') setModelRate(mid, b.multiplier, String(b.username || ''), id.username)
    return { ok: true }
  })

  app.get('/api/rates', async () => ({ data: db().prepare('SELECT * FROM model_rates ORDER BY model_id ASC').all() }))
  app.post('/api/rates', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    setModelRate(String(b.model_id || ''), Number(b.multiplier ?? 1), String(b.username || ''), id.username)
    return { ok: true }
  })

  // ---- 虚拟 Key ----
  app.get('/api/platform/virtual-keys', async (req, reply) => {
    const id = requireAuth(req, reply) as any
    if (!id) return
    const keys = (getPlatform().virtualKeys || []).map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, enabled: k.enabled !== false, revokedAt: k.revokedAt || null, owner: k.owner || '', createdAt: k.createdAt }))
    return { data: keys, keys }
  })

  app.post('/api/platform/virtual-keys', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const secret = 'cp_' + (await import('node:crypto')).randomBytes(24).toString('hex')
    const digest = (await import('./security.js')).sha256Hex(secret)
    const key = { id: 'key_' + (await import('node:crypto')).randomBytes(10).toString('hex'), name: String(b.name || '默认'), prefix: secret.slice(0, 10), hash: digest, enabled: true, revokedAt: null, owner: id.username, createdAt: nowIso() }
    updatePlatform((doc) => { doc.virtualKeys = [...(doc.virtualKeys || []), key]; return doc })
    return { ok: true, secret, key: { ...key, hash: undefined } }
  })

  // ---- 监控 ----
  app.get('/api/monitor/summary', async () => {
    const d = db()
    const requests24h = (d.prepare("SELECT COUNT(*) AS n FROM requests WHERE created_at >= ?").get(new Date(Date.now() - 86400e3).toISOString()) as any).n
    const perUser = d.prepare('SELECT owner AS user, COUNT(*) AS n, COALESCE(SUM(input_tokens+output_tokens),0) AS tokens FROM requests WHERE created_at >= ? GROUP BY owner ORDER BY n DESC LIMIT 10').all(new Date(Date.now() - 86400e3).toISOString())
    const perModel = d.prepare('SELECT model, COUNT(*) AS n, COALESCE(SUM(input_tokens+output_tokens),0) AS tokens, COALESCE(SUM(credit),0) AS credit FROM requests WHERE created_at >= ? GROUP BY model ORDER BY n DESC LIMIT 10').all(new Date(Date.now() - 86400e3).toISOString())
    const perProvider = d.prepare('SELECT provider, COUNT(*) AS n FROM requests WHERE created_at >= ? GROUP BY provider ORDER BY n DESC LIMIT 10').all(new Date(Date.now() - 86400e3).toISOString())
    const usersTotal = (d.prepare('SELECT COUNT(*) AS n FROM users').get() as any).n
    const usersWithKey = (d.prepare('SELECT COUNT(DISTINCT owner) AS n FROM requests WHERE owner != ?').get('') as any).n
    const totalRequests = (d.prepare('SELECT COUNT(*) AS n FROM requests').get() as any).n
    const since = new Date(Date.now() - 60000).toISOString()
    const recent = d.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(input_tokens+output_tokens),0) AS tokens FROM requests WHERE created_at >= ?').get(since) as any
    const qps = Math.round(Number(recent.n || 0) / 60 * 100) / 100
    const tokensPerSec = Math.round(Number(recent.tokens || 0) / 60 * 100) / 100
    return { onlineUsers: usersWithKey, usersTotal, inFlight: inFlight(), requests24h, totalRequests, qps, tokensPerSec, perUser, perModel, perProvider }
  })

  // ---- DSH 宿主与插件市场 ----
  // ---- 模型对外声明（模型管理） ----
  app.get('/api/models/available', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const doc = getPlatform()
    const platform = entriesOf(doc).map((e: any) => {
      const bindings = e.bindings || {}
      const p = Object.keys(bindings).find((k) => bindings[k] && bindings[k].enabled !== false) || Object.keys(bindings)[0] || ''
      return { kind: 'platform', id: String(e.id), name: String(e.customName || e.name || e.id), provider: p, exposed: e.exposed !== false, multiplier: Number(e.multiplier ?? bindings[p]?.creditMultiplier ?? 1), contextWindow: bindings[p]?.contextWindow, maxTokens: bindings[p]?.maxTokens }
    })
    let dsh: any[] = []
    try {
      const { dshRuntimeStatus } = await import('./dsh-runtime.js')
      const st = dshRuntimeStatus()
      if (st.status === 'ready' && Array.isArray(st.models)) {
        dsh = st.models.map((m: any) => ({ kind: 'dsh', id: String(m.id || m.model || ''), name: String(m.name || m.title || m.id), provider: String(m.provider || ''), exposed: isDshModelExposed(String(m.provider || ''), String(m.id || m.model || '')), multiplier: 1, contextWindow: Number(m.contextWindow || m.context_length || 128000), maxTokens: Number(m.maxTokens || 8192) }))
      }
    } catch { /* ignore */ }
    return { platform, dsh }
  })

  app.post('/api/models/exposure', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const kind = String(b.kind || 'dsh')
    const exposed = b.exposed === true
    if (kind === 'platform') {
      const mid = String(b.id || '')
      let found = false
      updatePlatform((doc) => {
        const e = (doc.models as any).entries.find((x: any) => x.id === mid || x.alias === mid)
        if (e) { e.exposed = exposed; found = true }
        return doc
      })
      if (!found) { reply.code(404); return { error: '模型不存在' } }
      return { ok: true }
    }
    const provider = String(b.provider || '')
    const model = String(b.id || '')
    if (!provider || !model) { reply.code(400); return { error: '缺少 provider 或模型 id' } }
    setDshModelExposed(provider, model, exposed, id.username)
    return { ok: true }
  })

  // ---- 对外声明模型（可自定义名、映射多候选并按序故障转移） ----
  app.get('/api/public-models', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return { data: listPublicModels() }
  })
  app.post('/api/public-models', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    try {
      const routes = Array.isArray(b.routes) ? b.routes.map((r: any) => ({ provider: String(r.provider || ''), model_id: String(r.model_id || '') })) : undefined
      const model = savePublicModel({ id: String(b.id || ''), name: b.name !== undefined ? String(b.name) : undefined, exposed: b.exposed !== undefined ? b.exposed === true : undefined, routes }, id.username)
      return { ok: true, model }
    } catch (e: any) { reply.code(400); return { error: e.message } }
  })
  app.delete('/api/public-models/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const ok = deletePublicModel(String((req.params as any).id))
    if (!ok) { reply.code(404); return { error: '对外模型不存在' } }
    return { ok: true }
  })
  app.post('/api/public-models/auto', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { dshRuntimeStatus } = await import('./dsh-runtime.js')
    const st = dshRuntimeStatus()
    if (st.status !== 'ready') { reply.code(503); return { error: 'DSH 运行时未就绪' } }
    const r = autoDeclareDshModels(st.models || [], id.username)
    return { ok: true, ...r }
  })

  app.get('/api/dsh-host/bundles', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { listBundles, listBundleInfos, DSH_CORE_BUNDLES } = await import('./dsh-host.js')
    return { bundles: listBundles(), plugins: listBundleInfos(), coreBundles: [...DSH_CORE_BUNDLES] }
  })
  app.get('/api/dsh-host/plugins', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { listBundles } = await import('./dsh-host.js')
    return { plugins: listBundles(), bundles: listBundles() }
  })
  app.post('/api/dsh-host/install', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const { installBundle } = await import('./dsh-host.js')
    const r = installBundle(String(b.name || ''), b.spec ? String(b.spec) : undefined)
    if (!r.ok) { reply.code(400); return { error: r.error || '安装失败' } }
    return { ok: true }
  })
  app.post('/api/dsh-host/plugins/install', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const name = String(b.name || '')
    // 市场已展示全量插件（按分类），故全量允许安装；核心组件与非法包名仍由 installBundle 拒绝
    const { installBundle, isCoreBundle } = await import('./dsh-host.js')
    if (isCoreBundle(name)) { reply.code(400); return { error: '核心组件随系统镜像发布，不可通过市场安装', code: 'core_plugin_protected' } }
    const r = installBundle(name, b.spec ? String(b.spec) : undefined)
    if (!r.ok) { reply.code(400); return { error: r.error || '安装失败' } }
    return { ok: true }
  })
  const removeDshBundle = async (req: any, reply: any) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const { removeBundle } = await import('./dsh-host.js')
    const r: any = removeBundle(String(b.name || ''))
    if (!r.ok) { reply.code(r.code === 'core_plugin_protected' ? 400 : 400); return { error: r.error || '卸载失败', code: r.code || 'remove_failed' } }
    return { ok: true }
  }
  app.post('/api/dsh-host/remove', removeDshBundle)
  app.post('/api/dsh-host/plugins/remove', removeDshBundle)
  app.post('/api/dsh-host/plugins/toggle', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const { toggleBundle } = await import('./dsh-host.js')
    const r: any = toggleBundle(String(b.name || ''), b.enabled === true)
    if (!r.ok) { reply.code(400); return { error: r.error || '操作失败', code: r.code || 'toggle_failed' } }
    return { ok: true }
  })
  app.get('/api/dsh-host/status', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { dshRuntimeStatus } = await import('./dsh-runtime.js')
    return dshRuntimeStatus()
  })
  app.post('/api/dsh-host/start', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { startDshRuntime } = await import('./dsh-runtime.js')
    return startDshRuntime()
  })
  app.get('/api/dsh-host/providers', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { dshRuntimeStatus } = await import('./dsh-runtime.js')
    const st = dshRuntimeStatus()
    return { status: st.status, providers: st.providers || [] }
  })
  app.get('/api/dsh-host/models', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { dshRuntimeStatus } = await import('./dsh-runtime.js')
    const st = dshRuntimeStatus()
    return { status: st.status, models: (st.models || []).map((m: any) => ({ ...m, exposed: isDshModelExposed(String(m.provider || ''), String(m.id || m.model || '')) })) }
  })
  app.get('/api/dsh-market', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const q = req.query as any
    try {
      const { searchMarket } = await import('./dsh-market-index.js')
      return await searchMarket({ q: q.q ? String(q.q) : '', page: Number(q.page || 1), pageSize: Number(q.pageSize || 50), refresh: String(q.refresh || '') === '1', category: q.category ? String(q.category) : '', modelOnly: String(q.modelOnly || '') === '1' })
    } catch (e: any) {
      reply.code(502); return { error: '插件市场索引不可达: ' + e.message }
    }
  })
  app.get('/api/dsh-market/status', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { marketIndexStatus } = await import('./dsh-market-index.js')
    return marketIndexStatus()
  })

  // ---- 自研插件管理器（上游 = 仓库 plugins/ 目录） ----
  app.get('/api/inhouse-market', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return { data: inhouseMarketView() }
  })
  app.get('/api/inhouse-market/remote', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { listRemoteInhouse } = await import('./inhouse-plugins.js')
    const q = req.query as any
    const r = listRemoteInhouse(String(q.refresh || '') === '1')
    const installed = new Map(listInstalledInhouse().map((p) => [p.id, p]))
    const data = r.data.map((p) => {
      const inst = installed.get(p.id)
      return { ...p, installed: !!inst, installedVersion: inst?.version, updatable: !!inst && inst.version !== p.version }
    })
    if (!r.ok) { reply.code(502); return { error: r.error, data: [], repo: 'https://github.com/yfireabyss/credit-atlas' } }
    return { ok: true, data, fetchedAt: r.fetchedAt, repo: 'https://github.com/yfireabyss/credit-atlas' }
  })
  app.get('/api/inhouse-plugins', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return { data: listInstalledInhouse() }
  })
  app.post('/api/inhouse-plugins/install', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const r = installInhousePlugin(String(b.id || ''), b.fromRemote === true)
    if (!r.ok) { reply.code(400); return { error: r.error || '安装失败' } }
    return { ok: true, version: r.version }
  })
  app.post('/api/inhouse-plugins/update', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const r = updateInhousePlugin(String(b.id || ''), b.fromRemote === true)
    if (!r.ok) { reply.code(400); return { error: r.error || '更新失败' } }
    return { ok: true, version: r.version }
  })
  app.post('/api/inhouse-plugins/remove', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const r = removeInhousePlugin(String(b.id || ''))
    if (!r.ok) { reply.code(400); return { error: r.error || '卸载失败' } }
    return { ok: true }
  })
  app.post('/api/inhouse-plugins/toggle', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const r = toggleInhousePlugin(String(b.id || ''), b.enabled === true)
    if (!r.ok) { reply.code(400); return { error: r.error || '操作失败' } }
    return { ok: true }
  })

  // ---- DSH 插件配置（settings 表单）与侧边栏 ----
  const settingsUnavailable = (reply: any) => {
    reply.code(503)
    return { error: 'DSH 运行时未就绪或未提供 settings 服务', code: 'dsh_runtime_unavailable' }
  }
  const pluginDetail = async (name: string) => {
    const { isCoreBundle, listBundleInfos, dshProfileDir } = await import('./dsh-host.js')
    const info = listBundleInfos().find((b) => b.name === name) || null
    let manifest: any = null
    try {
      const mf = path.join(dshProfileDir(), 'node_modules', name, 'package.json')
      if (fs.existsSync(mf)) manifest = JSON.parse(fs.readFileSync(mf, 'utf8'))
    } catch { /* ignore */ }
    let config: any = null
    try {
      const { getDshSettings } = await import('./dsh-runtime.js')
      const st = getDshSettings()
      if (st?.describe) {
        const list = st.describe() || []
        const short = name.replace(/^@[^/]+\//, '')
        const hit = list.find((d: any) => String(d.ns) === name) || list.find((d: any) => String(d.ns || '').includes(short))
        if (hit) config = { ns: hit.ns, value: hit.value, schema: hit.schema, revision: hit.revision, autoGenerate: hit.autoGenerate, writable: hit.autoGenerate !== false }
      }
    } catch { /* ignore */ }
    return { name, core: isCoreBundle(name), enabled: info?.enabled !== false, version: info?.version || manifest?.version || '', description: manifest?.description || '', manifest: manifest ? { name: manifest.name, version: manifest.version, description: manifest.description, dependencies: manifest.dependencies, dsh: manifest.dsh } : null, config }
  }
  app.get('/api/dsh-host/plugin-detail', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return pluginDetail(String((req.query as any).name || ''))
  })
  app.get('/api/dsh-host/plugins/:name/detail', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return pluginDetail(String((req.params as any).name || (req.query as any).name || ''))
  })
  const sidebarState = async (name: string, reply: any) => {
    const { getDshSettings } = await import('./dsh-runtime.js')
    const st = getDshSettings()
    if (!st?.describe) return settingsUnavailable(reply)
    try {
      const list = st.describe() || []
      const hit = list.find((d: any) => String(d.ns) === name)
      if (!hit) return { supported: false, value: false, reason: 'no_settings_section' }
      const val = hit.value || {}
      const supported = Object.prototype.hasOwnProperty.call(val, 'sidebarPanel')
      return { supported, value: supported ? val.sidebarPanel === true : false }
    } catch (e: any) { reply.code(500); return { error: String(e?.message || e) } }
  }
  app.get('/api/dsh-host/plugin-sidebar', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return sidebarState(String((req.query as any).name || ''), reply)
  })
  app.get('/api/dsh-host/plugins/:name/sidebar', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return sidebarState(String((req.params as any).name || ''), reply)
  })

  app.get('/api/dsh-host/config/:ns', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const ns = String((req.params as any).ns || '')
    const { getDshSettings } = await import('./dsh-runtime.js')
    const st = getDshSettings()
    if (!st?.describe) return settingsUnavailable(reply)
    try {
      const list = st.describe() || []
      const hit = list.find((d: any) => String(d.ns) === ns) || list.find((d: any) => String(d.ns || '').toLowerCase() === ns.toLowerCase())
      if (!hit) { reply.code(404); return { error: `未找到配置节 ${ns}`, code: 'config_not_found' } }
      return { ns: hit.ns, value: hit.value, schema: hit.schema, revision: hit.revision, autoGenerate: hit.autoGenerate }
    } catch (e: any) { reply.code(500); return { error: String(e?.message || e) } }
  })

  const configUpdate = async (ns: string, b: any, reply: any) => {
    const { getDshSettings } = await import('./dsh-runtime.js')
    const st = getDshSettings()
    if (!st?.update) return settingsUnavailable(reply)
    try {
      const patch = (b.patch && typeof b.patch === 'object') ? b.patch : {}
      const rev = b.expectedRevision !== undefined ? Number(b.expectedRevision) : undefined
      await st.update(ns, patch, rev)
      let next: any = null
      try {
        const list = st.describe() || []
        const hit = list.find((d: any) => String(d.ns) === ns)
        if (hit) next = { value: hit.value, revision: hit.revision }
      } catch { /* ignore */ }
      return { ok: true, ...(next || {}) }
    } catch (e: any) {
      const msg = String(e?.message || e)
      reply.code(/conflict/i.test(msg) || e?.code === 'SETTINGS_CONFLICT' ? 409 : 400)
      return { error: msg.slice(0, 400), code: e?.code || 'config_update_failed' }
    }
  }
  app.post('/api/dsh-host/config/:ns', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return configUpdate(String((req.params as any).ns || ''), (req.body || {}) as any, reply)
  })
  // 查询参数形式（包名含 / 的配置节如 @scope/pkg 用这个更稳）
  app.get('/api/dsh-host/config', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const ns = String((req.query as any).ns || '')
    const { getDshSettings } = await import('./dsh-runtime.js')
    const st = getDshSettings()
    if (!st?.describe) return settingsUnavailable(reply)
    try {
      const list = st.describe() || []
      const hit = list.find((d: any) => String(d.ns) === ns)
      if (!hit) { reply.code(404); return { error: `未找到配置节 ${ns}`, code: 'config_not_found' } }
      return { ns: hit.ns, value: hit.value, schema: hit.schema, revision: hit.revision, autoGenerate: hit.autoGenerate }
    } catch (e: any) { reply.code(500); return { error: String(e?.message || e) } }
  })
  app.post('/api/dsh-host/config', async (req, reply) => {
    const bb: any = req.body || {}
    return configUpdate(String(bb.ns || ''), bb, reply)
  })

  // ---- 可用性清单（自研插件 availability 的核心实现，插件启用时也注册同一组路由） ----
  app.get('/api/availability/overview', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return availabilityOverview()
  })
  app.post('/api/availability/probe', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { getDshLlm, dshRuntimeStatus } = await import('./dsh-runtime.js')
    const llm = getDshLlm()
    const st = dshRuntimeStatus()
    if (!llm || st.status !== 'ready') { reply.code(503); return { error: 'DSH 运行时未就绪', code: 'dsh_runtime_unavailable' } }
    const r = await probeAvailability(llm, st.providers || [], st.models || [])
    return { ...r, overview: availabilityOverview() }
  })
  app.post('/api/availability/reset', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    resetAvailability()
    return { ok: true, overview: availabilityOverview() }
  })

  // ---- 自研插件 UI 模块（供前端动态 import 渲染插件自己的面板） ----
  app.get('/api/inhouse-plugins/:id/ui.js', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const pid = String((req.params as any).id || '').replace(/[^a-zA-Z0-9._-]/g, '')
    const dir = path.join(settings.dataDir, 'plugins', pid)
    const ui = path.join(dir, 'ui.js')
    if (!fs.existsSync(ui)) { reply.code(404); return { error: '该插件没有 ui.js', code: 'ui_not_found' } }
    return reply.type('text/javascript; charset=utf-8').send(fs.readFileSync(ui, 'utf8'))
  })

  // ---- /v1 网关 ----
  app.get('/v1', async (req) => ({
    service: settings.brandName,
    tagline: settings.brandTagline,
    baseUrl: derivePublicBaseUrl(req.headers as any),
    protocols: ['openai-chat', 'openai-responses', 'openai-models', 'anthropic-messages', 'openai-search', 'openai-audio'],
  }))
  app.get('/v1/health', async () => ({ ok: true, service: settings.brandName }))

  app.get('/v1/models', async (req, reply) => {
    const key = virtualKeyFrom(req)
    const vkey = key ? findVirtualKey(key) : null
    if (!vkey) { reply.code(401); return { error: { message: '虚拟 Key 无效或已冻结', type: 'invalid_request_error', code: 'invalid_api_key' } } }
    const owner = String(vkey.owner || '')
    const doc = getPlatform()
    const data: any[] = []
    const seenIds = new Set<string>()
    try {
      const { dshRuntimeStatus } = await import('./dsh-runtime.js')
      const st = dshRuntimeStatus()
      const runtimeModels: any[] = st.status === 'ready' && Array.isArray(st.models) ? st.models : []
      for (const pm of listPublicModels()) {
        if (!pm.exposed || !pm.routes.length) continue
        const first = pm.routes[0]
        if (blockCheck(owner, pm.id, first.provider)) continue
        const rt = runtimeModels.find((m: any) => String(m.provider || '') === first.provider && String(m.id || '') === first.model_id)
        seenIds.add(pm.id)
        data.push({ id: pm.id, object: 'model', created: 1700000000, owned_by: settings.brandName, name: pm.name || pm.id, credit_multiplier: effectiveMultiplier(pm.id, owner, doc), context_length: Number(rt?.contextWindow || 128000), max_output_tokens: Number(rt?.maxTokens || 8192), input_modalities: ['text', 'image'], output_modalities: ['text'], vision: true })
      }
    } catch { /* ignore */ }
    for (const m of exposedCatalog(doc)) {
      if (seenIds.has(m.id)) continue
      if (blockCheck(owner, m.id, m.provider)) continue
      data.push({ id: m.id, object: 'model', created: 1700000000, owned_by: settings.brandName, name: m.displayName, credit_multiplier: effectiveMultiplier(m.id, owner, doc), context_length: m.contextWindow || 128000, max_output_tokens: m.maxTokens || 8192, input_modalities: Array.isArray(m.input) && m.input.length ? m.input : ['text', 'image'], output_modalities: ['text'], vision: true })
    }
    // 合并内嵌 DSH 运行时已注册的模型（只暴露模型名与倍率，不带供应商字段）
    try {
      const { dshRuntimeStatus } = await import('./dsh-runtime.js')
      const st = dshRuntimeStatus()
      if (st.status === 'ready' && Array.isArray(st.models)) {
        const seen = new Set(data.map((x: any) => x.id))
        for (const m of st.models) {
          const id = String(m.id || m.model || '')
          const provider = String(m.provider || '')
          if (!id || seen.has(id)) continue
          if (!isDshModelExposed(provider, id)) continue
          seen.add(id)
          data.push({ id, object: 'model', created: 1700000000, owned_by: settings.brandName, name: String(m.name || m.title || id), credit_multiplier: effectiveMultiplier(id, owner, doc), context_length: Number(m.contextWindow || m.context_length || 128000), max_output_tokens: Number(m.maxTokens || 8192), input_modalities: Array.isArray(m.input) && m.input.length ? m.input : ['text', 'image'], output_modalities: ['text'], vision: true })
        }
      }
    } catch { /* DSH 运行时不可用不影响 */ }
    return { object: 'list', data }
  })

  app.post('/v1/chat/completions', async (req, reply) => {
    const key = virtualKeyFrom(req)
    const vkey = key ? findVirtualKey(key) : null
    if (!vkey) { reply.code(401); return { error: { message: '虚拟 Key 无效或已冻结', type: 'invalid_request_error', code: 'invalid_api_key' } } }
    const owner = String(vkey.owner || '')
    const body = (req.body || {}) as any
    const model = String(body.model || '')
    const doc = getPlatform()
    // 1) 对外声明模型（可对应多个内部候选，按顺序故障转移）
    const pub = getPublicModel(model)
    if (pub && pub.exposed) {
      if (!pub.routes.length) { reply.code(503); return { error: { message: '模型暂时无法使用', type: 'server_error', code: 'model_unavailable' } } }
      const multPub = effectiveMultiplier(model, owner, doc)
      if (owner) {
        const u0 = getUser(owner)
        if (u0 && !isUnlimitedRole((u0 as any).role) && Number((u0 as any).credits ?? 0) <= 0) { reply.code(402); return { error: { message: '积分不足', type: 'insufficient_quota', code: 'insufficient_credits' } } }
      }
      const { dshRuntimeStatus, getDshLlm } = await import('./dsh-runtime.js')
      const st = dshRuntimeStatus()
      const llm = getDshLlm()
      const registered = new Set((st.providers || []).map((p: any) => String(p.id || p.provider || '')))
      let blockCode: string | null = null
      // 严格按 routes 顺序从上往下尝试（可用性清单用于展示/探活记录；某候选失败即标 unavailable 并换下一个）
      const ordered = [...pub.routes]
      for (const cand of ordered) {
        const blockCand = blockCheck(owner, model, cand.provider) || blockCheck(owner, cand.model_id, cand.provider)
        if (blockCand) { blockCode = blockCand; continue }
        if (st.status !== 'ready' || !llm || !registered.has(cand.provider)) continue
        const tCand = Date.now()
        const res = await relayViaDsh({ req, reply, llm, route: { provider: cand.provider, model: cand.model_id, platform: cand.provider }, model, body, mult: multPub, owner, vkey, pathname: '/v1/chat/completions', soft: true })
        if (res && res.ok === false) { setModelAvailability(cand.provider, cand.model_id, 'unavailable', String(res.error?.message || '上游失败'), Date.now() - tCand); continue }
        setModelAvailability(cand.provider, cand.model_id, 'available', '', Date.now() - tCand)
        return res
      }
      if (blockCode) { reply.code(403); return { error: { message: `访问被禁止: ${blockCode}`, type: 'permission_error', code: blockCode } } }
      reply.code(503)
      return { error: { message: '模型暂时无法使用', type: 'server_error', code: 'model_unavailable' } }
    }
    // 2) 旧式：平台绑定 / 单模型 DSH
    let item: any = findCatalogItem(model, doc)
    const { resolveDshRoute, getDshLlm } = await import('./dsh-runtime.js')
    let dshRoute: any = null
    if (item) dshRoute = resolveDshRoute(model, item)
    else {
      dshRoute = resolveDshRoute(model, undefined)
      if (dshRoute && !isDshModelExposed(dshRoute.provider, dshRoute.model)) dshRoute = null
      if (dshRoute) item = { id: model, name: model, displayName: model, provider: dshRoute.platform || dshRoute.provider, upstreamModel: dshRoute.model, multiplier: 1 }
    }
    if (!item) { reply.code(404); return { error: { message: `模型不存在: ${model}`, type: 'invalid_request_error', code: 'model_not_found' } } }
    const block = blockCheck(owner, model, item.provider) || (dshRoute ? blockCheck(owner, model, dshRoute.provider) : null)
    if (block) { reply.code(403); return { error: { message: `访问被禁止: ${block}`, type: 'permission_error', code: block } } }
    const mult = effectiveMultiplier(model, owner, doc)
    if (owner) {
      const u = getUser(owner)
      if (u && !isUnlimitedRole((u as any).role) && Number((u as any).credits ?? 0) <= 0) { reply.code(402); return { error: { message: '积分不足', type: 'insufficient_quota', code: 'insufficient_credits' } } }
    }
    if (dshRoute) {
      const llm = getDshLlm()
      if (llm) {
        const tSingle = Date.now()
        const out = await relayViaDsh({ req, reply, llm, route: dshRoute, model, body, mult, owner, vkey, pathname: '/v1/chat/completions', soft: true })
        if (out && out.ok === false) setModelAvailability(dshRoute.provider, dshRoute.model, 'unavailable', String(out.error?.message || '上游失败'), Date.now() - tSingle)
        else setModelAvailability(dshRoute.provider, dshRoute.model, 'available', '', Date.now() - tSingle)
        if (out && out.ok === false) {
          // 单模型转发：按原样回错误（保持既有行为）
          reply.code(out.status || 502)
          return { error: { message: out.error?.message || 'DSH 上游调用失败', type: 'server_error', code: out.error?.code || 'upstream_failed' } }
        }
        return out
      }
    }
    return relayToUpstream(req as any, reply, doc, item, model, body, mult, owner, vkey, '/v1/chat/completions', 'chat')
  })

  app.post('/v1/responses', async (req, reply) => {
    return relayByProtocol(req as any, reply, 'responses')
  })
  app.post('/v1/messages', async (req, reply) => {
    return relayByProtocol(req as any, reply, 'messages')
  })
  app.post('/v1/search', async (req, reply) => {
    return relayByProtocol(req as any, reply, 'search')
  })

  // ---- 静态前端（0.3.0 新前端） ----
  const feDir = path.join(ROOT, 'frontend')
  if (fs.existsSync(feDir)) {
    app.register(fastifyStatic as any, { root: feDir, prefix: '/', wildcard: false })
  }

  // API 404
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ error: 'not_found', path: req.url })
  })

  return app
}

function readVersion(): string {
  try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim() || '0.3.0' } catch { return '0.3.0' }
}

function extractCookie(cookie: string | undefined, name: string): string | null {
  if (!cookie) return null
  const m = cookie.match(new RegExp(`${name}=([^;]+)`))
  return m ? m[1] : null
}

function virtualKeyFrom(req: FastifyRequest): string {
  const auth = String(req.headers['authorization'] || '')
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  const x = req.headers['x-api-key']
  return x ? String(x) : ''
}

function upstreamOf(doc: PlatformDoc): string {
  return String((doc.settings && (doc.settings as any).upstreamBaseUrl) || process.env.UPSTREAM_BASE_URL || '')
}

async function relayByProtocol(req: any, reply: FastifyReply, proto: 'responses' | 'messages' | 'search') {
  const key = virtualKeyFrom(req)
  const vkey = key ? findVirtualKey(key) : null
  if (!vkey) { reply.code(401); return { error: { message: '虚拟 Key 无效或已冻结', type: 'invalid_request_error', code: 'invalid_api_key' } } }
  const owner = String(vkey.owner || '')
  const body = (req.body || {}) as any
  const model = String(body.model || '')
  const doc = getPlatform()
  const item = findCatalogItem(model, doc)
  if (!item) { reply.code(404); return { error: { message: `模型不存在: ${model}`, type: 'invalid_request_error', code: 'model_not_found' } } }
  const blocked = blockCheck(owner, model, item.provider)
  if (blocked) { reply.code(403); return { error: { message: `访问被禁止: ${blocked}`, type: 'permission_error', code: blocked } } }
  const mult = effectiveMultiplier(model, owner, doc)
  return relayToUpstream(req, reply, doc, item, model, body, mult, owner, vkey, `/v1/${proto}`, proto)
}

async function relayToUpstream(req: any, reply: FastifyReply, doc: PlatformDoc, item: any, model: string, body: any, mult: number, owner: string, vkey: any, pathname: string, proto: string) {
  const upstream = upstreamOf(doc)
  const d = db()
  const started = Date.now()
  const logRow = (status: number, inputTokens: number, outputTokens: number, err: string, credit: number) => {
    try {
      d.prepare('INSERT INTO requests (key_id, provider, model, status, latency_ms, input_tokens, output_tokens, path, error, owner, credit, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(String(vkey.id || ''), item.provider, model, status, Date.now() - started, inputTokens, outputTokens, pathname, err, owner, credit, nowIso())
    } catch { /* ignore */ }
  }
  if (!upstream) {
    logRow(503, 0, 0, 'upstream_not_configured', 0)
    reply.code(503)
    return { error: { message: '上游模型供应商未就绪（尚未配置上游转发）', type: 'server_error', code: 'upstream_not_configured' } }
  }
  const base = upstream.replace(/\/$/, '')
  const url = proto === 'chat' ? `${base}/chat/completions` : proto === 'responses' ? `${base}/responses` : proto === 'messages' ? `${base}/messages` : `${base}/search`
  const streaming = body.stream === true
  enterInFlight()
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) {
      const text = await res.text()
      logRow(res.status, 0, 0, text.slice(0, 300), 0)
      reply.code(res.status).type('application/json').send(text)
      return
    }
    if (streaming && res.body) {
      reply.hijack()
      reply.raw.writeHead(200, { 'content-type': res.headers.get('content-type') || 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      const reader = (res.body as any).getReader()
      let usageIn = 0, usageOut = 0, buf = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = Buffer.from(value)
        reply.raw.write(chunk)
        try {
          buf += chunk.toString('utf8')
          const m = buf.match(/"prompt_tokens"\s*:\s*(\d+)[\s\S]*?"completion_tokens"\s*:\s*(\d+)/)
          if (m) { usageIn = Number(m[1]); usageOut = Number(m[2]) }
        } catch { /* ignore */ }
      }
      reply.raw.end()
      const credit = ((usageIn + usageOut) / 1000) * mult
      if (owner && credit > 0) { try { chargeUser(owner, credit, model) } catch { /* ignore */ } }
      logRow(200, usageIn, usageOut, '', credit)
      return
    }
    const text = await res.text()
    let usageIn = 0, usageOut = 0
    try {
      const j = JSON.parse(text)
      usageIn = Number(j.usage?.prompt_tokens || j.usage?.input_tokens || 0)
      usageOut = Number(j.usage?.completion_tokens || j.usage?.output_tokens || 0)
    } catch { /* ignore */ }
    const credit = ((usageIn + usageOut) / 1000) * mult
    if (owner && credit > 0) { try { chargeUser(owner, credit, model) } catch { /* ignore */ } }
    logRow(200, usageIn, usageOut, '', credit)
    reply.code(200).type('application/json').send(text)
  } catch (e: any) {
    logRow(502, 0, 0, e.message, 0)
    reply.code(502).send({ error: { message: `上游请求失败: ${e.message}`, type: 'server_error', code: 'upstream_failed' } })
  } finally {
    leaveInFlight()
  }
}
