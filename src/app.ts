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
  ACCESS_TTL_SECONDS, REFRESH_COOKIE, createSession, extendSession, findSessionByRefresh, getUser, hashPassword,
  identify, issueToken, listUsers, refreshCookieHeader, revokeByRefresh, revokeSession, setPassword, verifyPassword,
} from './security.js'
import { getPlatform, updatePlatform, findVirtualKey, savePlatform, type PlatformDoc } from './platform-state.js'
import { addCredits, chargeUser, creditsLedger, isUnlimitedRole } from './credits.js'
import { listChannels, getChannel, saveChannel, deleteChannel, testChannel, syncChannelsFromDsh, importChannels, CHANNEL_TYPES } from './channels.js'
import { getRouteStrategy, setRouteStrategy, orderCandidates, listCircuitState, resetCircuit, recordFailure, recordSuccess, ROUTE_STRATEGIES } from './selector.js'
import { getVKeyMeta, saveVKeyMeta, addVKeyUsage, validateVKey } from './vkey.js'
import { auditWrite, listAudit } from './audit.js'
import { listChannelKeys, saveChannelKey, deleteChannelKey, syncModelMetadata, getAffinity, setAffinity } from './relay-enhance.js'
import { passkeyBeginRegister, passkeyFinishRegister, listPasskeys, deletePasskey, passkeyBeginLogin, passkeyFinishLogin, listOidcProviders, saveOidcProvider, deleteOidcProvider, oidcStart, oidcCallback, listOidcBindings } from './auth-passkey-oidc.js'
import { enroll2fa, verify2faEnroll, disable2fa, is2faEnabled, listRequestPolicies, saveRequestPolicy, deleteRequestPolicy, aggregateMetrics, createBackup, listBackups, restoreBackup } from './security-extra.js'
import { listSubscriptions, createSubscription, walletTransactions, topupWallet, listUserGroups, saveUserGroup, usageRankings } from './commerce-extra.js'
import { createRedemptionCodes, listRedemptionCodes, redeemCode, listNotifications, createNotification, markNotificationRead, createSystemTask, listSystemTasks, runSystemTasks } from './ops-Commerce.js'
import { parsePageQuery, paginate } from './pagination.js'
import { handlePluginRoute, getShimRoutes } from './webserver-shim.js'
import { startTraeOAuth, pollTraeOAuth } from './trae-oauth.js'
import { getSecurityConfig, saveSecurityConfig, checkIp, checkGuardrails, redactPii, assertSafeOutboundUrl, listWebhooks, saveWebhook, deleteWebhook, emitWebhook } from './guard.js'
import { bumpDaily, latencyPercentiles, requestId } from './usage.js'
import { anthropicToOpenAI, responsesToOpenAI, openAIToAnthropic, openAIToResponses } from './relay-translate.js'
import { effectiveMultiplier, entriesOf, exposedCatalog, findCatalogItem, setModelRate } from './rates.js'
import { enterInFlight, inFlight, leaveInFlight } from './metrics.js'
import { relayViaDsh } from './dsh-relay.js'
import { availabilityOverview, isModelAvailable, probeAvailability, resetAvailability, setModelAvailability, setAccountAvailability, markModelFailure, reapExpired, startRecoveryScheduler } from './availability.js'
import { isDshModelExposed, setDshModelExposed } from './dsh-exposure.js'
import { autoDeclareDshModels, deletePublicModel, getPublicModel, listPublicModels, savePublicModel, syncFreeModels, freeModelsOf, isModelDeclared, syncExposedFromPublicModels } from './public-models.js'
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
  // 并行恢复线：每 30s 把「恢复时间已到」的不可用模型自动放回可用清单
  try { reapExpired(); startRecoveryScheduler(30_000) } catch { /* ignore */ }
  // 启动时清理历史遗留的「名字 · xN」倍率污染（幂等）
  try { import('./public-models.js').then((m) => m.cleanStoredPublicModelNames()).catch(() => {}) } catch { /* ignore */ }
  // 启动时同步一次免费模型（插件设置目录里 creditMultiplier=0 的模型 → 自动声明 <id>-free）
  try { import('./dsh-runtime.js').then((m) => { const f = m.freeModelInputs(); if (f.length) syncFreeModels(f, 'startup') }).catch(() => {}) } catch { /* ignore */ }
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
  app.get('/health', async (req, reply) => {
    reply.header('cache-control', 'no-store')
    return {
      ok: true,
      version: readVersion(),
      build: readVersion(),
      git: gitInfo(),
      pid: process.pid,
      startedAt: new Date(Date.now() - Math.floor(process.uptime() * 1000)).toISOString(),
      db: 'sqlite',
      users: (db().prepare('SELECT COUNT(*) AS n FROM users').get() as any).n,
      bootstrapDone: isBootstrapDone(),
    }
  })

  // ---- 系统信息（地址自适应：前端显示的对外地址/端口以此为准） ----
  app.get('/api/system/info', async (req) => {
    const headers = req.headers as any
    const pub = derivePublicBaseUrl(headers)
    let needBootstrap = false
    try { needBootstrap = !isBootstrapDone() } catch { /* ignore */ }
    return {
      version: readVersion(),
      git: gitInfo(),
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
    if (!url.startsWith('/api/') && !url.startsWith('/v1/')) return
    const ipCheck = checkIp(req)
    if (!ipCheck.ok) { reply.code(403).send({ error: ipCheck.message, code: ipCheck.code }); return }
    if (url.startsWith('/v1/')) {
      const g = checkGuardrails(req.body)
      if (!g.ok) { reply.code(400).send({ error: { message: g.message, type: 'invalid_request_error', code: g.code } }); return }
    }
    if (isBootstrapDone()) return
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
    const rememberDays = Math.min(30, Math.max(1, Number(b.rememberDays || 7)))
    const { session, refreshToken } = createSession(username, String((req as any).ip || ''), String(req.headers['user-agent'] || ''), rememberDays)
    reply.header('set-cookie', refreshCookieHeader(refreshToken, rememberDays * 86400))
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
    // 滑动续期：同一 refresh 令牌续 15 天，免密窗口随活跃访问顺延
    const days = 15
    extendSession(s.id, days)
    reply.header('set-cookie', refreshCookieHeader(raw, days * 86400))
    return { ok: true, token: issueToken(u), access_token: issueToken(u), expires_in: ACCESS_TTL_SECONDS, refresh_max_age: days * 86400 }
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
    const mapped = rows.map((u) => ({ username: u.username, role: u.role, email: String((u as any).email || ''), unlimitedCredits: isUnlimitedRole(u.role), parent_admin: u.parent_admin, disabled: !!u.disabled, credits: Number(u.credits || 0), total_credits: Number(u.total_credits || 0), used_credits: Number(u.used_credits || 0), created_at: u.created_at }))
    return paginate(mapped, parsePageQuery(req.query as any), (u) => [u.username, u.email, u.role, u.parent_admin || ''])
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
    const keys = (getPlatform().virtualKeys || []).map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, enabled: k.enabled !== false, revokedAt: k.revokedAt || null, owner: k.owner || '', createdAt: k.createdAt, policy: getVKeyMeta(String(k.id)) }))
    return { ...paginate(keys, parsePageQuery(req.query as any), (k) => [k.name, k.prefix, k.owner, k.id]), keys }
  })

  app.post('/api/platform/virtual-keys', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const secret = 'cp_' + (await import('node:crypto')).randomBytes(24).toString('hex')
    const digest = (await import('./security.js')).sha256Hex(secret)
    const keyId = 'key_' + (await import('node:crypto')).randomBytes(10).toString('hex')
    const key = { id: keyId, name: String(b.name || '默认'), prefix: secret.slice(0, 10), hash: digest, enabled: true, revokedAt: null, owner: id.username, createdAt: nowIso() }
    updatePlatform((doc) => { doc.virtualKeys = [...(doc.virtualKeys || []), key]; return doc })
    // 策略字段：expires_at / quota / allowed_models / ip_allowlist / rate_limit_rpm / grp
    try {
      saveVKeyMeta(keyId, {
        expires_at: b.expiresAt ? Number(b.expiresAt) : (b.expiresInDays ? Date.now() + Number(b.expiresInDays) * 86400e3 : 0),
        quota: Number(b.quota || 0), allowed_models: Array.isArray(b.allowedModels) ? b.allowedModels : (Array.isArray(b.allowed_models) ? b.allowed_models : []),
        ip_allowlist: Array.isArray(b.ipAllowlist) ? b.ipAllowlist : (Array.isArray(b.ip_allowlist) ? b.ip_allowlist : []),
        rate_limit_rpm: Number(b.rateLimitRpm || b.rate_limit_rpm || 0), grp: String(b.grp || b.group || 'default'),
      })
    } catch { /* ignore */ }
    auditWrite(id.username, 'vkey.create', keyId, key.name)
    return { ok: true, secret, key: { ...key, hash: undefined, policy: getVKeyMeta(keyId) } }
  })
  app.patch('/api/platform/virtual-keys/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const kid = String((req.params as any).id)
    const b = (req.body || {}) as any
    let found = false
    updatePlatform((doc) => {
      const arr = doc.virtualKeys || []
      for (const k of arr) {
        if (String(k.id) !== kid) continue
        found = true
        if (b.name !== undefined) k.name = String(b.name)
        if (b.enabled !== undefined) k.enabled = b.enabled !== false
        if (b.revoke === true) k.revokedAt = nowIso()
        if (b.revoke === false) k.revokedAt = null
      }
      doc.virtualKeys = arr
      return doc
    })
    if (!found) { reply.code(404); return { error: '虚拟 Key 不存在' } }
    const patch: any = {}
    if (b.expiresAt !== undefined) patch.expires_at = Number(b.expiresAt) || 0
    if (b.expiresInDays !== undefined) patch.expires_at = b.expiresInDays ? Date.now() + Number(b.expiresInDays) * 86400e3 : 0
    if (b.quota !== undefined) patch.quota = Number(b.quota) || 0
    if (b.allowedModels !== undefined) patch.allowed_models = Array.isArray(b.allowedModels) ? b.allowedModels : []
    if (b.allowed_models !== undefined) patch.allowed_models = Array.isArray(b.allowed_models) ? b.allowed_models : []
    if (b.ipAllowlist !== undefined) patch.ip_allowlist = Array.isArray(b.ipAllowlist) ? b.ipAllowlist : []
    if (b.ip_allowlist !== undefined) patch.ip_allowlist = Array.isArray(b.ip_allowlist) ? b.ip_allowlist : []
    if (b.rateLimitRpm !== undefined) patch.rate_limit_rpm = Number(b.rateLimitRpm) || 0
    if (b.rate_limit_rpm !== undefined) patch.rate_limit_rpm = Number(b.rate_limit_rpm) || 0
    if (b.grp !== undefined) patch.grp = String(b.grp || 'default')
    if (b.group !== undefined) patch.grp = String(b.group || 'default')
    if (b.resetQuota === true) patch.used_quota = 0
    if (Object.keys(patch).length) saveVKeyMeta(kid, patch)
    auditWrite(id.username, 'vkey.update', kid, JSON.stringify(Object.keys(patch)))
    return { ok: true, policy: getVKeyMeta(kid) }
  })
  app.delete('/api/platform/virtual-keys/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const kid = String((req.params as any).id)
    let removed = false
    updatePlatform((doc) => { doc.virtualKeys = (doc.virtualKeys || []).filter((k: any) => { if (String(k.id) === kid) { removed = true; return false } return true }); return doc })
    try { db().prepare('DELETE FROM virtual_keys_meta WHERE id = ?').run(kid) } catch {}
    if (!removed) { reply.code(404); return { error: '虚拟 Key 不存在' } }
    auditWrite(id.username, 'vkey.delete', kid)
    return { ok: true }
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
    let latency: any = { p50: 0, p95: 0, p99: 0, count: 0 }
    let errorRate = 0
    let perKey: any[] = []
    try {
      const latRows = d.prepare("SELECT latency_ms AS v FROM requests WHERE created_at >= ? ORDER BY id DESC LIMIT 2000").all(new Date(Date.now() - 86400e3).toISOString()) as any[]
      latency = latencyPercentiles(latRows.map((r) => Number(r.v || 0)))
      const errRow = d.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN status >= 400 OR status = 0 THEN 1 ELSE 0 END) AS bad FROM requests WHERE created_at >= ?").get(new Date(Date.now() - 86400e3).toISOString()) as any
      errorRate = Number(errRow?.n || 0) > 0 ? Math.round((Number(errRow.bad || 0) / Number(errRow.n)) * 10000) / 100 : 0
      perKey = d.prepare("SELECT key_id, COUNT(*) AS n, COALESCE(SUM(credit),0) AS credit FROM requests WHERE created_at >= ? AND key_id <> '' GROUP BY key_id ORDER BY n DESC LIMIT 20").all(new Date(Date.now() - 86400e3).toISOString()) as any[]
    } catch { /* ignore */ }
    return { onlineUsers: usersWithKey, usersTotal, inFlight: inFlight(), requests24h, totalRequests, qps, tokensPerSec, perUser, perModel, perProvider, latency, errorRate, perKey }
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
        dsh = st.models.map((m: any) => ({ kind: 'dsh', id: String(m.id || m.model || ''), name: String(m.name || m.title || m.id), provider: String(m.provider || ''), exposed: isModelDeclared(String(m.provider || ''), String(m.id || m.model || '')), multiplier: 1, contextWindow: Number(m.contextWindow || m.context_length || 128000), maxTokens: Number(m.maxTokens || 8192) }))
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
    return paginate(listPublicModels(), parsePageQuery(req.query as any), (m: any) => [m.id, m.name, ...(m.routes || []).map((r: any) => r.provider + ':' + r.model_id)])
  })
  // ---- 免费模型自动同步（WB 等平台 creditMultiplier===0 的模型自动声明为 `<id>-free`）----
  app.get('/api/models/free', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { dshRuntimeStatus, freeModelInputs } = await import('./dsh-runtime.js')
    const st = dshRuntimeStatus()
    const free = freeModelsOf(freeModelInputs())
    return { free, count: free.length, refreshedAt: (st as any).refreshedAt || '', models: (st.models || []).length }
  })
  app.post('/api/public-models/sync-free', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const { dshRuntimeStatus, refreshAndSyncFree } = await import('./dsh-runtime.js')
    // 刷新运行时模型后重新同步（若运行时未就绪则用已有模型）
    let r: any
    try { r = await refreshAndSyncFree(id.username) } catch { r = null }
    if (!r) {
      const { freeModelInputs } = await import('./dsh-runtime.js')
      r = syncFreeModels(freeModelInputs(), id.username)
    }
    auditWrite(id.username, 'models.sync_free', '', JSON.stringify({ freeCount: r.freeCount, created: r.created, revoked: r.revoked }))
    return { ok: true, ...r }
  })
  app.post('/api/public-models', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    try {
      const routes = Array.isArray(b.routes) ? b.routes.map((r: any) => ({ provider: String(r.provider || ''), model_id: String(r.model_id || '') })) : undefined
      const prev = getPublicModel(String(b.id || ''))
      const manual = prev && prev.auto_source === 'free' ? true : undefined
      const model = savePublicModel({ id: String(b.id || ''), name: b.name !== undefined ? String(b.name) : undefined, exposed: b.exposed !== undefined ? b.exposed === true : undefined, routes, manual_override: manual } as any, id.username)
      // 单一事实源：对外声明变更后同步 dsh_model_exposure，杜绝「上游页仍显示已声明」
      syncExposedFromPublicModels(id.username)
      // 若本次为声明开/关，同步所有候选 provider:model_id 的放行态
      if (b.exposed !== undefined && model?.routes) {
        for (const r of model.routes) setDshModelExposed(String(r.provider || ''), String(r.model_id || ''), b.exposed === true, id.username)
      }
      return { ok: true, model }
    } catch (e: any) { reply.code(400); return { error: e.message } }
  })
  app.delete('/api/public-models/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const ok = deletePublicModel(String((req.params as any).id))
    if (!ok) { reply.code(404); return { error: '对外模型不存在' } }
    syncExposedFromPublicModels(id.username)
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
    return { status: st.status, models: (st.models || []).map((m: any) => ({ ...m, exposed: isModelDeclared(String(m.provider || ''), String(m.id || m.model || '')) })) }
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
        else if (manifest?.dsh?.bundle?.patch) {
        // 插件通过 bundle patch 注册了配置节（如 dsh-model），按其 patch 里的 id 找 settings ns
        try {
          const patchPath = path.join(dshProfileDir(), 'node_modules', name, manifest.dsh.bundle.patch)
          if (fs.existsSync(patchPath)) {
            const text = fs.readFileSync(patchPath, 'utf8')
            for (const d of list) {
              const ns = String(d.ns || '')
              if (text.includes(ns) && (ns.includes(short) || ns === name || ns.includes('dsh-model'))) {
                config = { ns, value: d.value, schema: d.schema, revision: d.revision, autoGenerate: d.autoGenerate, writable: d.autoGenerate !== false }
                break
              }
            }
          }
        } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
    return { name, core: isCoreBundle(name), enabled: info?.enabled !== false, version: info?.version || manifest?.version || '', description: manifest?.description || '', manifest: manifest ? { name: manifest.name, version: manifest.version, description: manifest.description, dependencies: manifest.dependencies, dsh: manifest.dsh } : null, config }
  }
  // ---- 插件卡片状态（对齐 DSH Web 的 /plugins/<ns>/usage 数据源，内嵌运行时无 webServer 时由此提供） ----
  app.get('/api/dsh-host/plugin-status', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const ns = String((req.query as any).ns || '')
    const { getDshSettings } = await import('./dsh-runtime.js')
    const st: any = getDshSettings()
    const desc = st?.describe ? (st.describe() || []).find((d: any) => String(d.ns) === ns) : null
    const val: any = desc?.value || {}
    const regions: any = val.regions || {}
    const out: any = { ns, status: desc ? 'signed-in' : 'unsigned', regions: {}, accounts: [], settings: val }
    for (const [rk, rv] of Object.entries(regions)) {
      const reg: any = rv || {}
      const cat: any[] = Array.isArray(reg.lastCatalog) ? reg.lastCatalog : []
      out.regions[rk] = {
        enabled: reg.enabled !== false,
        models: cat.map((m: any) => ({
          id: m.id, name: m.name || m.id,
          creditMultiplier: m.creditMultiplier === undefined ? null : Number(m.creditMultiplier),
          contextWindow: m.contextWindow, maxTokens: m.maxTokens,
          enabled: (reg.enabledModelIds || []).length === 0 || (reg.enabledModelIds || []).includes(m.id),
          image: (reg.imageModelIds || []).includes(m.id),
          free: Number(m.creditMultiplier) === 0,
        })),
        freeCount: cat.filter((m: any) => Number(m.creditMultiplier) === 0).length,
        autoRefreshMultipliers: reg.autoRefreshMultipliers !== false,
        multiplierRefreshHours: reg.multiplierRefreshHours ?? 6,
        pool: reg.pool || {},
        enabledModelIds: reg.enabledModelIds || [],
        imageModelIds: reg.imageModelIds || [],
      }
    }
    // 账号摘要（脱敏，仅昵称/uid/有效期，绝不返回令牌）
    try {
      const fs = await import('node:fs')
      const pathMod = await import('node:path')
      const { settings } = await import('./config.js')
      const credDir = settings.credDir
      if (ns === 'dsh-connect-workbuddy') {
        const vdir = pathMod.join(credDir, 'workbuddy-vault', 'cn')
        if (fs.existsSync(vdir)) {
          for (const f of fs.readdirSync(vdir).filter((x: string) => x.endsWith('.json') && !x.includes('.bak'))) {
            try {
              const d = JSON.parse(fs.readFileSync(pathMod.join(vdir, f), 'utf8'))
              const a = d.account || {}, au = d.auth || {}
              out.accounts.push({ id: d.accountId || f.replace(/\.json$/, ''), name: a.nickname || '', uid: a.uid || '', tokenExpiresAt: au.expiresAt || 0, refreshExpiresAt: au.refreshExpiresAt || 0 })
            } catch { /* ignore */ }
          }
        }
        const poolFile = pathMod.join(credDir, '.workbuddy-pool.cn.json')
        if (fs.existsSync(poolFile)) {
          try { const p = JSON.parse(fs.readFileSync(poolFile, 'utf8')); out.pool = { probes: p.probes || {}, rotation: p.rotation || {}, creditsCount: Object.keys(p.credits || {}).length } } catch { /* ignore */ }
        }
      } else if (ns === 'dsh-connect-trae') {
        const authFile = pathMod.join(credDir, '.trae-auth.cn.json')
        if (fs.existsSync(authFile)) {
          try { const d = JSON.parse(fs.readFileSync(authFile, 'utf8')); out.accounts = (d.credentials || []).map((c: any, i: number) => ({ id: c.userId || String(i), name: c.accountName || '', edition: c.edition || '', host: c.host || '', expiresAtMs: c.expiresAtMs || 0 })) } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
    return out
  })

  // ---- 刷新 Trae 上游真实模型目录：复用插件自身 discoverModels 的权威结果落 lastCatalog ----
  app.post('/api/dsh-host/trae-discover', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const region = String((req.body as any)?.region || 'cn')
    try {
      const { getShimRoutes } = await import('./webserver-shim.js')
      const entry = getShimRoutes().find((r: any) => r.path === '/plugins/dsh-connect-trae/models/refresh')
      if (!entry) { reply.code(503).send({ error: 'Trae 模型目录刷新路由未注册' }); return }
      const { Readable } = await import('node:stream')
      const fakeReq: any = new Readable({ read() {} })
      fakeReq.method = 'POST'
      fakeReq.url = `/plugins/dsh-connect-trae/models/refresh?region=${region}`
      fakeReq.headers = { host: '127.0.0.1:3100', 'content-type': 'application/json' }
      fakeReq.socket = { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' }
      setImmediate(() => { fakeReq.push(Buffer.from('{}')); fakeReq.push(null) })
      const chunks: Buffer[] = []
      let status = 200
      const listeners = new Map<string, Function[]>()
      const fakeRes: any = {
        writeHead(code: number) { status = code },
        setHeader() {}, getHeader() { return '' },
        write(c: any) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))) },
        end(c?: any) { if (c !== undefined) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); fakeRes.headersSent = true; fakeRes.emit('finish') },
        on(ev: string, fn: Function) { const a = listeners.get(ev) || []; a.push(fn); listeners.set(ev, a); return fakeRes },
        once(ev: string, fn: Function) { return fakeRes.on(ev, fn) },
        emit(ev: string, ...args: any[]) { for (const fn of listeners.get(ev) || []) fn(...args) },
        headersSent: false,
      }
      let done: () => void
      const finished = new Promise<void>((r) => { done = r })
      fakeRes.on('finish', () => done())
      await Promise.race([Promise.resolve(entry.handler(fakeReq, fakeRes)), finished])
      const j = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      const rows: any[] = Array.isArray(j?.models) ? j.models : []
      if (!rows.length) { reply.code(400).send({ error: j?.error || '上游目录无可用模型' }); return }
      const { getDshSettings } = await import('./dsh-runtime.js')
      const st: any = getDshSettings()
      try { await st.update('dsh-connect-trae', { regions: { [region]: { lastCatalog: rows } } }) }
      catch (e: any) { return reply.code(400).send({ error: '目录写入失败：' + String(e?.message || e).slice(0, 200) }) }
      return { ok: true, count: rows.length, models: rows }
    } catch (e: any) { reply.code(400).send({ error: String(e?.message || e).slice(0, 300) }) }
  })

  // ---- Trae 原生 PKCE 登录（弥补内嵌运行时无 Trae OAuth 路由） ----
  app.post('/api/dsh-host/trae-oauth/start', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return startTraeOAuth(String((req.body as any)?.region || 'cn'))
  })
  app.post('/api/dsh-host/trae-oauth/poll', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    try {
      const { getDshRuntimeHome } = await import('./dsh-runtime.js')
      return await pollTraeOAuth(String(b.loginId || ''), String(b.callbackUrl || ''), getDshRuntimeHome())
    } catch (e: any) { return { state: 'error', error: String(e?.message || e).slice(0, 300) } }
  })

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

  // ================= 0.3.0 补齐：渠道管理 / 选路策略 / 熔断 / Key 生命周期 / 审计 =================
  // ---- 渠道管理 ----
  app.get('/api/channels', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    try { syncChannelsFromDsh() } catch { /* ignore */ }
    return paginate(listChannels(), parsePageQuery(req.query as any), (c: any) => [c.id, c.name, c.type, c.provider_id, c.base_url, ...(c.models || [])])
  })
  app.post('/api/channels', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    if (b.base_url) { const ssrf = assertSafeOutboundUrl(String(b.base_url)); if (!ssrf.ok) { reply.code(400).send({ error: ssrf.message, code: ssrf.code }); return } }
    const r = saveChannel({ id: b.id, name: b.name, type: b.type, provider_id: b.provider_id, base_url: b.base_url, credentials_ref: b.credentials_ref, models: Array.isArray(b.models) ? b.models : undefined, groups: Array.isArray(b.groups) ? b.groups : undefined, priority: b.priority, weight: b.weight, enabled: b.enabled }, id.username)
    if (!r.ok) { reply.code(400); return { error: r.error } }
    auditWrite(id.username, 'channel.create', r.channel!.id, JSON.stringify({ name: r.channel!.name, type: r.channel!.type }))
    return { ok: true, channel: r.channel }
  })
  app.patch('/api/channels/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const cur = getChannel(String((req.params as any).id))
    if (!cur) { reply.code(404); return { error: '渠道不存在' } }
    const r = saveChannel({ id: cur.id, name: b.name, type: b.type, provider_id: b.provider_id, base_url: b.base_url, credentials_ref: b.credentials_ref, models: Array.isArray(b.models) ? b.models : undefined, groups: Array.isArray(b.groups) ? b.groups : undefined, priority: b.priority, weight: b.weight, enabled: b.enabled }, id.username)
    if (!r.ok) { reply.code(400); return { error: r.error } }
    auditWrite(id.username, 'channel.update', cur.id, JSON.stringify(b).slice(0, 300))
    return { ok: true, channel: r.channel }
  })
  app.delete('/api/channels/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const cid = String((req.params as any).id)
    const ok = deleteChannel(cid)
    if (!ok) { reply.code(404); return { error: '渠道不存在' } }
    auditWrite(id.username, 'channel.delete', cid)
    return { ok: true }
  })
  app.post('/api/channels/:id/test', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const r = await testChannel(String((req.params as any).id))
    auditWrite(id.username, 'channel.test', String((req.params as any).id), r.status)
    return r
  })
  app.post('/api/channels/sync', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return { ok: true, ...syncChannelsFromDsh() }
  })
  // 探测上游模型（OpenAI 兼容 /models，凭据仅从 env:XXX 读取，不落库不回显）
  app.post('/api/channels/probe-models', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const base = String(b.base_url || '').trim().replace(/\/$/, '')
    const ssrf = assertSafeOutboundUrl(base)
    if (!ssrf.ok) { reply.code(400).send({ error: ssrf.message, code: ssrf.code }); return }
    let apiKey = ''
    const ref = String(b.credentials_ref || '')
    if (ref.startsWith('env:')) apiKey = process.env[ref.slice(4)] || ''
    const url = base + (/\/v\d+$/.test(base) ? '/models' : '/v1/models')
    try {
      const r = await fetch(url, { headers: { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) }, signal: AbortSignal.timeout(10000) })
      if (!r.ok) { reply.code(400).send({ error: `上游返回 HTTP ${r.status}` }); return }
      const j = await r.json() as any
      const models = (Array.isArray(j?.data) ? j.data : []).map((m: any) => String(m?.id || '')).filter(Boolean)
      return { ok: true, models, count: models.length }
    } catch (e: any) { reply.code(400).send({ error: String(e?.message || e).slice(0, 200) }) }
  })

  app.post('/api/channels/import', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    let rows: any[] = []
    if (Array.isArray(b.rows)) rows = b.rows
    else if (typeof b.csv === 'string') {
      const lines = b.csv.split(/\r?\n/).map((x: string) => x.trim()).filter(Boolean)
      if (!lines.length) return { ok: false, imported: 0, errors: ['CSV 为空'] }
      const header = lines[0].split(',').map((c: string) => c.trim())
      for (const line of lines.slice(1)) {
        const cells = line.split(',').map((c: string) => c.trim())
        const row: any = {}
        header.forEach((h: string, i: number) => { row[h] = cells[i] ?? '' })
        if (row.models) row.models = String(row.models).split(/[|;]/).map((x: string) => x.trim()).filter(Boolean)
        if (row.groups) row.groups = String(row.groups).split(/[|;]/).map((x: string) => x.trim()).filter(Boolean)
        rows.push(row)
      }
    } else if (typeof b.json === 'string') {
      try { const j = JSON.parse(b.json); rows = Array.isArray(j) ? j : (j.channels || j.data || []) } catch { reply.code(400); return { error: 'JSON 解析失败' } }
    }
    if (!rows.length) { reply.code(400); return { error: '没有可导入的渠道行' } }
    const r = importChannels(rows, id.username)
    auditWrite(id.username, 'channel.import', '', `imported=${r.imported}`)
    return r
  })

  // ---- 选路策略与熔断 ----
  app.get('/api/routing/strategy', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return { strategy: getRouteStrategy(), strategies: ROUTE_STRATEGIES }
  })
  app.post('/api/routing/strategy', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const r = setRouteStrategy(String(b.strategy || ''))
    if (!r.ok) { reply.code(400); return { error: r.error } }
    auditWrite(id.username, 'routing.strategy', String(b.strategy))
    return { ok: true, strategy: getRouteStrategy() }
  })
  app.get('/api/circuits', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return { data: listCircuitState() }
  })
  app.post('/api/circuits/reset', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const n = resetCircuit(b.provider ? String(b.provider) : undefined, b.model_id ? String(b.model_id) : undefined)
    auditWrite(id.username, 'circuit.reset', String(b.provider || 'all'))
    return { ok: true, cleared: n, data: listCircuitState() }
  })

  // ---- 使用日志（requests 明细） ----
  app.get('/api/logs', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const q = req.query as any
    const limit = Math.max(1, Math.min(1000, Number(q.limit || 300)))
    const where: string[] = []; const args: any[] = []
    if (q.model) { where.push('model LIKE ?'); args.push('%' + String(q.model) + '%') }
    if (q.owner) { where.push('owner = ?'); args.push(String(q.owner)) }
    if (q.provider) { where.push('provider = ?'); args.push(String(q.provider)) }
    if (q.status) { where.push('status = ?'); args.push(Number(q.status)) }
    if (q.request_id) { where.push('request_id = ?'); args.push(String(q.request_id)) }
    try {
      const baseSql = `SELECT * FROM requests ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC`
      const all = db().prepare(baseSql).all(...args) as any[]
      const pq = parsePageQuery(q)
      const filtered = pq.q ? all.filter((r: any) => [r.model, r.provider, r.owner, r.error, r.key_id, r.path].join(' ').toLowerCase().includes(pq.q)) : all
      const total = Math.min(filtered.length, limit)
      const pageRows = q.page ? filtered.slice((pq.page - 1) * pq.pageSize, Math.min(pq.page * pq.pageSize, limit)) : filtered.slice(0, limit)
      return { data: pageRows, total, page: q.page ? pq.page : 1, pageSize: q.page ? pq.pageSize : limit, pages: Math.max(1, Math.ceil(total / (q.page ? pq.pageSize : limit))) }
    } catch (e: any) { return { data: [], error: e.message } }
  })

  // ---- 0.4.0 Sprint-2：渠道多 Key / 亲和缓存 / 模型元数据 ----
  app.get('/api/channels/:id/keys', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return { data: listChannelKeys(String((req.params as any).id)) }
  })
  app.post('/api/channels/:id/keys', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    const b = (req.body || {}) as any
    if (!b.key_ref) { reply.code(400).send({ error: '缺少 key_ref' }); return }
    return { ok: true, key: saveChannelKey({ channel_id: String((req.params as any).id), key_ref: String(b.key_ref), weight: b.weight, enabled: b.enabled }) }
  })
  app.delete('/api/channels/:id/keys/:keyId', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return { ok: deleteChannelKey(String((req.params as any).keyId)) }
  })
  app.get('/api/model-metadata', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    const rows = db().prepare('SELECT * FROM model_metadata ORDER BY provider, model_id').all() as any[]
    return paginate(rows, parsePageQuery(req.query as any), (r) => [r.provider, r.model_id])
  })
  app.post('/api/model-metadata/sync', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return { ok: true, ...(await syncModelMetadata()) }
  })
  app.patch('/api/model-metadata/:provider/:modelId', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    const b = (req.body || {}) as any
    const { provider, modelId } = req.params as any
    db().prepare(`INSERT INTO model_metadata (provider, model_id, context_window, max_context_window, max_tokens, multimodal, supports_images, input_price, output_price, pricing_source, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(provider, model_id) DO UPDATE SET
      context_window=COALESCE(excluded.context_window, context_window), max_context_window=COALESCE(excluded.max_context_window, max_context_window),
      max_tokens=COALESCE(excluded.max_tokens, max_tokens), input_price=excluded.input_price, output_price=excluded.output_price, pricing_source='manual', updated_at=excluded.updated_at`)
      .run(provider, modelId, b.context_window ?? null, b.max_context_window ?? null, b.max_tokens ?? null,
        b.multimodal ? 1 : 0, b.supports_images ? 1 : 0, Number(b.input_price || 0), Number(b.output_price || 0), nowIso())
    return { ok: true }
  })
  app.get('/api/channel-affinity/:tokenId/:model', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    const { tokenId, model } = req.params as any
    return { channel_id: getAffinity(String(tokenId), String(model)) }
  })
  app.post('/api/channel-affinity', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    const b = (req.body || {}) as any
    setAffinity(String(b.token_id || ''), String(b.model || ''), String(b.channel_id || ''), Number(b.ttl_ms || 300000))
    return { ok: true }
  })

  // ---- 0.4.0：Passkey(WebAuthn) / OIDC ----
  app.get('/api/auth/passkeys', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    return { data: listPasskeys(id.username) }
  })
  app.post('/api/auth/passkeys/register/begin', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    return passkeyBeginRegister(id.username, String((req.body as any)?.origin || ''))
  })
  app.post('/api/auth/passkeys/register/finish', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    const r = passkeyFinishRegister(id.username, req.body || {}, String((req.body as any)?.origin || ''))
    if (!r.ok) { reply.code(400).send(r); return }
    return r
  })
  app.post('/api/auth/passkeys/login/begin', async (req, reply) => {
    return passkeyBeginLogin(String((req.body as any)?.username || ''))
  })
  app.post('/api/auth/passkeys/login/finish', async (req, reply) => {
    const r = passkeyFinishLogin(req.body || {})
    if (!r.ok) { reply.code(400).send(r); return }
    const u = getUser(r.username!) as any
    if (!u || Number(u.disabled)) { reply.code(403).send({ error: '账号不可用' }); return }
    const { createSession } = await import('./security.js')
    const { refreshCookieHeader } = await import('./security.js')
    const s = createSession(u.username)
    reply.header('set-cookie', refreshCookieHeader(s.refreshToken))
    return { ok: true, token: issueToken(u), user: { username: u.username, role: u.role } }
  })
  app.delete('/api/auth/passkeys/:id', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    return { ok: deletePasskey(id.username, String((req.params as any).id)) }
  })
  app.get('/api/oidc/providers', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return { data: listOidcProviders() }
  })
  app.post('/api/oidc/providers', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return saveOidcProvider(req.body || {})
  })
  app.delete('/api/oidc/providers/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return { ok: deleteOidcProvider(String((req.params as any).id)) }
  })
  app.get('/api/oidc/bindings', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    return { data: listOidcBindings(id.username) }
  })
  app.post('/api/oidc/start', async (req, reply) => {
    try { return await oidcStart(String((req.body as any)?.provider || ''), String((req.body as any)?.redirect || '/')) }
    catch (e: any) { reply.code(400).send({ error: String(e?.message || e).slice(0, 300) }) }
  })
  app.post('/api/oidc/callback', async (req, reply) => {
    try {
      const id = identify(req.headers as any)
      const r = await oidcCallback(req.body || {}, id?.username || '')
      if (r.bound) return r
      const u = getUser(r.username!) as any
      if (!u) { reply.code(403).send({ error: '账号不存在' }); return }
      const { createSession, refreshCookieHeader } = await import('./security.js')
      const s = createSession(u.username)
      reply.header('set-cookie', refreshCookieHeader(s.refreshToken))
      return { ...r, token: issueToken(u) }
    } catch (e: any) { reply.code(400).send({ error: String(e?.message || e).slice(0, 300) }) }
  })

  // ---- 0.4.0 Sprint-4：2FA / 请求策略 / 性能监控 / 备份 ----
  app.get('/api/auth/2fa/status', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    return { enabled: is2faEnabled(id.username) }
  })
  app.post('/api/auth/2fa/enroll', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    return enroll2fa(id.username)
  })
  app.post('/api/auth/2fa/verify', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    return verify2faEnroll(id.username, String((req.body as any)?.code || ''))
  })
  app.post('/api/auth/2fa/disable', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    return disable2fa(id.username, String((req.body as any)?.code || ''))
  })
  app.get('/api/request-policies', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return paginate(listRequestPolicies(), parsePageQuery(req.query as any))
  })
  app.post('/api/request-policies', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return saveRequestPolicy(req.body || {}, id.username)
  })
  app.delete('/api/request-policies/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return { ok: deleteRequestPolicy(String((req.params as any).id)) }
  })
  app.get('/api/performance/metrics', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return { data: aggregateMetrics(Number((req.query as any).minutes || 60)) }
  })
  app.get('/api/backup', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return { data: listBackups() }
  })
  app.post('/api/backup', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return createBackup(String((req.body as any)?.note || ''))
  })
  app.post('/api/backup/restore', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return restoreBackup(String((req.body as any)?.id || ''))
  })

  // ---- 0.4.0 Sprint-3：订阅 / 钱包 / 用户组 / 排行 ----
  app.get('/api/subscriptions', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return paginate(listSubscriptions(), parsePageQuery(req.query as any))
  })
  app.post('/api/subscriptions', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return createSubscription(req.body || {})
  })
  app.get('/api/wallet/transactions', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    const username = id.role === 'superadmin' ? String((req.query as any).username || '') : id.username
    return paginate(walletTransactions(username), parsePageQuery(req.query as any))
  })
  app.post('/api/wallet/topup', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    const b = (req.body || {}) as any
    return topupWallet(String(b.username || ''), Number(b.delta || 0), String(b.reason || ''), id.username)
  })
  app.get('/api/user-groups', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return paginate(listUserGroups(), parsePageQuery(req.query as any))
  })
  app.post('/api/user-groups', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    const b = (req.body || {}) as any
    return saveUserGroup(String(b.grp || ''), String(b.model_id || ''), Number(b.multiplier || 1))
  })
  app.get('/api/analytics/rankings', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return usageRankings(Number((req.query as any).days || 7))
  })

  // ---- 0.4.0 Sprint-3/4：兑换码 / 通知 / 系统任务 ----
  app.get('/api/redemption-codes', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return paginate(listRedemptionCodes(), parsePageQuery(req.query as any))
  })
  app.post('/api/redemption-codes', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return createRedemptionCodes(req.body || {}, id.username)
  })
  app.post('/api/redemption-codes/redeem', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    const r = redeemCode(String((req.body as any)?.code || ''), id.username)
    if (!r.ok) { reply.code(400).send(r); return }
    return r
  })
  app.get('/api/notifications', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    return paginate(listNotifications(), parsePageQuery(req.query as any))
  })
  app.post('/api/notifications', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return createNotification(req.body || {})
  })
  app.post('/api/notifications/:id/read', async (req, reply) => {
    const id = requireAuth(req, reply) as any; if (!id) return
    return markNotificationRead(String((req.params as any).id), id.username)
  })
  app.get('/api/system-tasks', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return paginate(listSystemTasks(), parsePageQuery(req.query as any))
  })
  app.post('/api/system-tasks', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    const b = (req.body || {}) as any
    return createSystemTask(String(b.kind || ''), b.payload || {}, Number(b.run_at_ms || 0))
  })
  app.post('/api/system-tasks/run', async (req, reply) => {
    const id = requireAdmin(req, reply) as any; if (!id) return
    return runSystemTasks(Number((req.body as any)?.limit || 10))
  })

  // ---- 配置导入导出（渠道 + 选路策略 + 分组倍率，不含凭据明文） ----
  app.get('/api/config/export', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return {
      exported_at: nowIso(), version: '0.3.0',
      routing: { strategy: getRouteStrategy() },
      channels: listChannels().map((c) => ({ id: c.id, name: c.name, type: c.type, provider_id: c.provider_id, base_url: c.base_url, credentials_ref: c.credentials_ref, models: c.models, groups: c.groups, priority: c.priority, weight: c.weight, enabled: c.enabled })),
      group_rates: (() => { try { return db().prepare('SELECT grp, model_id, multiplier FROM group_rates').all() } catch { return [] } })(),
      public_models: listPublicModels(),
    }
  })
  app.post('/api/config/import', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const out: any = { ok: true, channels: 0, group_rates: 0, public_models: 0, strategy: '' }
    try {
      if (b.routing?.strategy) { const r = setRouteStrategy(String(b.routing.strategy)); if (r.ok) out.strategy = String(b.routing.strategy) }
      if (Array.isArray(b.channels)) out.channels = importChannels(b.channels, id.username).imported
      if (Array.isArray(b.group_rates)) {
        for (const g of b.group_rates) {
          db().prepare(`INSERT INTO group_rates (grp, model_id, multiplier, updated_at) VALUES (?,?,?,?)
            ON CONFLICT(grp, model_id) DO UPDATE SET multiplier=excluded.multiplier, updated_at=excluded.updated_at`).run(String(g.grp || 'default'), String(g.model_id || '*'), Number(g.multiplier ?? 1), nowIso())
          out.group_rates++
        }
      }
      if (Array.isArray(b.public_models)) {
        const { savePublicModel } = await import('./public-models.js')
        for (const pm of b.public_models) {
          try { savePublicModel({ id: String(pm.id || ''), name: pm.name, exposed: pm.exposed !== false, routes: Array.isArray(pm.routes) ? pm.routes.map((r: any) => ({ provider: String(r.provider), model_id: String(r.model_id) })) : undefined }, id.username); out.public_models++ } catch { /* skip */ }
        }
      }
      auditWrite(id.username, 'config.import', '', JSON.stringify(out))
      return out
    } catch (e: any) { reply.code(400); return { error: e.message } }
  })

  // ---- P2 安全配置（IP 黑白名单 / Guardrails / SSRF）与 Webhook ----
  app.get('/api/security/config', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return { data: getSecurityConfig() }
  })
  app.post('/api/security/config', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const next = saveSecurityConfig({
      ipAllowlist: Array.isArray(b.ipAllowlist) ? b.ipAllowlist.map(String) : undefined,
      ipBlocklist: Array.isArray(b.ipBlocklist) ? b.ipBlocklist.map(String) : undefined,
      guardrailsEnabled: typeof b.guardrailsEnabled === 'boolean' ? b.guardrailsEnabled : undefined,
      piiRedaction: typeof b.piiRedaction === 'boolean' ? b.piiRedaction : undefined,
      injectionBlock: typeof b.injectionBlock === 'boolean' ? b.injectionBlock : undefined,
      ssrfBlock: typeof b.ssrfBlock === 'boolean' ? b.ssrfBlock : undefined,
      webhookEnabled: typeof b.webhookEnabled === 'boolean' ? b.webhookEnabled : undefined,
    })
    auditWrite(id.username, 'security.config', '', JSON.stringify(b).slice(0, 300))
    return { ok: true, data: next }
  })
  app.get('/api/security/webhooks', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return { data: listWebhooks() }
  })
  app.post('/api/security/webhooks', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const r = saveWebhook({ id: b.id ? String(b.id) : undefined, url: b.url, events: Array.isArray(b.events) ? b.events.map(String) : undefined, secret: b.secret !== undefined ? String(b.secret) : undefined, enabled: b.enabled !== undefined ? b.enabled === true : undefined })
    if (!r.ok) { reply.code(400).send({ error: r.error, code: 'invalid_url' }); return }
    auditWrite(id.username, 'webhook.save', r.webhook!.id, r.webhook!.url)
    return { ok: true, webhook: r.webhook }
  })
  app.delete('/api/security/webhooks/:id', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const wid = String((req.params as any).id)
    if (!deleteWebhook(wid)) { reply.code(404).send({ error: 'Webhook 不存在' }); return }
    auditWrite(id.username, 'webhook.delete', wid)
    return { ok: true }
  })
  app.post('/api/security/webhooks/test', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const n = await emitWebhook('test', { message: redactPii(String(b.message || 'Atlas webhook test')) }, id.username)
    return { ok: true, sent: n }
  })

  // ---- 审计日志 ----
  app.get('/api/audit', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const q = req.query as any
    const all = listAudit(Number(q.limit || 1000), { actor: q.actor ? String(q.actor) : undefined, action: q.action ? String(q.action) : undefined, target: q.target ? String(q.target) : undefined })
    const pq = parsePageQuery(q)
    const filtered = pq.q ? all.filter((x: any) => [x.actor, x.action, x.target, x.detail].join(' ').toLowerCase().includes(pq.q)) : all
    return { data: filtered.slice((pq.page - 1) * pq.pageSize, pq.page * pq.pageSize), total: filtered.length, page: pq.page, pageSize: pq.pageSize, pages: Math.max(1, Math.ceil(filtered.length / pq.pageSize)) }
  })

  // ---- 账单 / 计费 / 分组 ----
  app.get('/api/billing/usage', async (req, reply) => {
    const id = requireAuth(req, reply) as any
    if (!id) return
    const q = req.query as any
    const days = Math.max(1, Math.min(90, Number(q.days || 7)))
    const since = new Date(Date.now() - days * 86400e3).toISOString()
    try {
      const rows = db().prepare(`SELECT substr(created_at,1,10) AS day, owner AS username, model, COUNT(*) AS requests,
        COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(credit),0) AS credits
        FROM requests WHERE created_at >= ? GROUP BY day, owner, model ORDER BY day DESC, credits DESC LIMIT 500`).all(since) as any[]
      return { data: id.role === 'user' ? rows.filter((r) => r.username === id.username) : rows, days }
    } catch { return { data: [], days } }
  })
  app.get('/api/billing/plans', async (req, reply) => {
    const id = requireAuth(req, reply) as any
    if (!id) return
    try { return { data: db().prepare('SELECT * FROM billing_plans ORDER BY price ASC').all() } } catch { return { data: [] } }
  })
  app.post('/api/billing/plans', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const pid = String(b.id || ('plan_' + Math.random().toString(36).slice(2, 8)))
    const name = String(b.name || pid), price = Number(b.price || 0), quota = Number(b.quota || 0), days = Number(b.days || 30)
    if (!name) { reply.code(400); return { error: '缺少套餐名称' } }
    db().prepare(`INSERT INTO billing_plans (id, name, price, quota, days, enabled, created_at) VALUES (?,?,?,?,?,1,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, price=excluded.price, quota=excluded.quota, days=excluded.days`).run(pid, name, price, quota, days, nowIso())
    auditWrite(id.username, 'billing.plan.save', pid)
    return { ok: true, id: pid }
  })
  app.get('/api/groups/rates', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    try { return { data: db().prepare('SELECT * FROM group_rates ORDER BY grp, model_id').all() } } catch { return { data: [] } }
  })
  app.post('/api/groups/rates', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    const b = (req.body || {}) as any
    const grp = String(b.grp || 'default'), modelId = String(b.model_id || '*'), mult = Number(b.multiplier ?? 1)
    db().prepare(`INSERT INTO group_rates (grp, model_id, multiplier, updated_at) VALUES (?,?,?,?)
      ON CONFLICT(grp, model_id) DO UPDATE SET multiplier=excluded.multiplier, updated_at=excluded.updated_at`).run(grp, modelId, mult, nowIso())
    auditWrite(id.username, 'group.rate', grp + '/' + modelId, String(mult))
    return { ok: true }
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
    const vkCheck = validateVKey(vkey, model, String((req as any).ip || ''))
    if (!vkCheck.ok) { reply.code(vkCheck.status || 403); return { error: { message: vkCheck.message || '虚拟 Key 不可用', type: 'permission_error', code: vkCheck.code } } }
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
      // 选路策略（priority 默认保持原 routes 顺序；其余按权重/轮询/最少使用/成本）+ 熔断（连续失败 3 次打开 60s）
      const ordered = orderCandidates(pub.routes.map((r) => ({ provider: r.provider, model_id: r.model_id })), getRouteStrategy())
      for (const cand of ordered) {
        const blockCand = blockCheck(owner, model, cand.provider) || blockCheck(owner, cand.model_id, cand.provider)
        if (blockCand) { blockCode = blockCand; continue }
        if (st.status !== 'ready' || !llm || !registered.has(cand.provider)) continue
        const tCand = Date.now()
        const res = await relayViaDsh({ req, reply, llm, route: { provider: cand.provider, model: cand.model_id, platform: cand.provider }, model, body, mult: multPub, owner, vkey, pathname: '/v1/chat/completions', soft: true })
        if (res && res.ok === false) {
          recordFailure(cand.provider, cand.model_id, String(res.error?.message || '上游失败'))
          markModelFailure(cand.provider, cand.model_id, { message: String(res.error?.message || '上游失败'), status: Number(res.status || 0), code: String(res.error?.code || '') }, Date.now() - tCand)
          continue
        }
        recordSuccess(cand.provider, cand.model_id)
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
        if (out && out.ok === false) {
          recordFailure(dshRoute.provider, dshRoute.model, String(out.error?.message || '上游失败'))
          markModelFailure(dshRoute.provider, dshRoute.model, { message: String(out.error?.message || '上游失败'), status: Number(out.status || 0), code: String(out.error?.code || '') }, Date.now() - tSingle)
        } else {
          recordSuccess(dshRoute.provider, dshRoute.model)
          setModelAvailability(dshRoute.provider, dshRoute.model, 'available', '', Date.now() - tSingle)
        }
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
    // 动态构建号：把 app.js 的 mtime 作为版本号在响应时注入 index.html（不写磁盘，避免污染 git 工作区）
    let buildTag = ''
    try { buildTag = String(Math.floor(fs.statSync(path.join(feDir, 'app.js')).mtimeMs)) } catch { /* ignore */ }
    app.addHook('onSend', async (req, reply, payload) => {
      const u = String(req.url || '').split('?')[0]
      if (/\.(html|js|css)$/.test(u)) reply.header('cache-control', 'no-cache, must-revalidate')
      return payload
    })
    // 首页由自定义路由返回（index.html 磁盘内容不改写，响应里动态替换 ?v= 构建号）
    app.get('/', async (req, reply) => {
      try {
        const raw = fs.readFileSync(path.join(feDir, 'index.html'), 'utf8')
        reply.type('text/html; charset=utf-8').header('cache-control', 'no-cache, must-revalidate')
        return buildTag ? raw.replace(/\?v=\d+|\?v=__BUILD__/g, '?v=' + buildTag) : raw
      } catch { reply.code(404); return { error: 'index.html not found' } }
    })
    app.register(fastifyStatic as any, { root: feDir, prefix: '/', wildcard: false, index: false })
  }

  // API 404
  // ---- DSH 兼容插件原生 Web 卡片路由（webServer shim：只读/写由插件自身 loopback 校验 + 管理员鉴权） ----
  app.all('/plugins/*', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return handlePluginRoute(req, reply)
  })
  app.get('/api/dsh-host/plugin-routes', async (req, reply) => {
    const id = requireAdmin(req, reply) as any
    if (!id) return
    return { data: getShimRoutes().map((r) => ({ path: r.path, method: r.method || 'GET' })) }
  })

  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ error: 'not_found', path: req.url })
  })

  return app
}

function readVersion(): string {
  try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim() || '0.3.0' } catch { return '0.3.0' }
}

/** 运行中的代码版本：读取部署时写入的提交号（dist/../.atlas-build.json），便于确认线上是否已是最新 */
function gitInfo(): { commit: string; branch: string; deployedAt: string; tag: string; version: string; builtAt: string; runtimeKey: string } {
  const empty = { commit: '', branch: '', deployedAt: '', tag: '', version: '', builtAt: '', runtimeKey: '' }
  let j: any = {}
  try { j = JSON.parse(fs.readFileSync(path.join(ROOT, '.atlas-build.json'), 'utf8')) || {} } catch { return empty }
  return {
    commit: String(j.commit || ''),
    branch: String(j.branch || j.ref || ''),
    deployedAt: String(j.deployedAt || process.env.ATLAS_DEPLOYED_AT || ''),
    tag: String(j.tag || (j.version ? 'v' + j.version : '')),
    version: String(j.version || ''),
    builtAt: String(j.builtAt || ''),
    runtimeKey: String(j.runtimeKey || ''),
  }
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
  const vkCheck = validateVKey(vkey, model, String((req as any).ip || ''))
  if (!vkCheck.ok) { reply.code(vkCheck.status || 403); return { error: { message: vkCheck.message || '虚拟 Key 不可用', type: 'permission_error', code: vkCheck.code } } }
  const doc = getPlatform()
  const item = findCatalogItem(model, doc)
  if (!item) { reply.code(404); return { error: { message: `模型不存在: ${model}`, type: 'invalid_request_error', code: 'model_not_found' } } }
  const blocked = blockCheck(owner, model, item.provider)
  if (blocked) { reply.code(403); return { error: { message: `访问被禁止: ${blocked}`, type: 'permission_error', code: blocked } } }
  const mult = effectiveMultiplier(model, owner, doc)
  // 协议转换：Anthropic / Responses → OpenAI Chat，转发后反向转换响应
  if (proto === 'messages' || proto === 'responses') {
    const openBody = proto === 'messages' ? anthropicToOpenAI(body) : responsesToOpenAI(body)
    const r: any = await relayToUpstream(req, reply, doc, item, model, openBody, mult, owner, vkey, `/v1/${proto}`, 'chat', true)
    if (r && r.__openaiJson) {
      const out = proto === 'messages' ? openAIToAnthropic(r.__openaiJson, model) : openAIToResponses(r.__openaiJson, model)
      return out
    }
    return r
  }
  return relayToUpstream(req, reply, doc, item, model, body, mult, owner, vkey, `/v1/${proto}`, proto)
}

async function relayToUpstream(req: any, reply: FastifyReply, doc: PlatformDoc, item: any, model: string, body: any, mult: number, owner: string, vkey: any, pathname: string, proto: string, collectJson = false) {
  const upstream = upstreamOf(doc)
  const d = db()
  const started = Date.now()
  const rid = requestId()
  const logRow = (status: number, inputTokens: number, outputTokens: number, err: string, credit: number) => {
    try {
      d.prepare('INSERT INTO requests (key_id, provider, model, status, latency_ms, input_tokens, output_tokens, path, error, owner, credit, created_at, request_id, error_code) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(String(vkey.id || ''), item.provider, model, status, Date.now() - started, inputTokens, outputTokens, pathname, err, owner, credit, nowIso(), rid, err ? 'upstream_error' : '')
      bumpDaily(owner, model, inputTokens, outputTokens, credit)
      addVKeyUsage(String(vkey.id || ''), credit)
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
    let parsed: any = null
    try {
      parsed = JSON.parse(text)
      usageIn = Number(parsed?.usage?.prompt_tokens || parsed?.usage?.input_tokens || 0)
      usageOut = Number(parsed?.usage?.completion_tokens || parsed?.usage?.output_tokens || 0)
    } catch { /* ignore */ }
    const credit = ((usageIn + usageOut) / 1000) * mult
    if (owner && credit > 0) { try { chargeUser(owner, credit, model) } catch { /* ignore */ } }
    logRow(200, usageIn, usageOut, '', credit)
    if (collectJson) return { status: 200, __openaiJson: parsed || {} }
    reply.code(200).type('application/json').send(text)
  } catch (e: any) {
    logRow(502, 0, 0, e.message, 0)
    reply.code(502).send({ error: { message: `上游请求失败: ${e.message}`, type: 'server_error', code: 'upstream_failed' } })
  } finally {
    leaveInFlight()
  }
}
