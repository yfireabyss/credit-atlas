// 积分查询 MCP 服务
// - 定时并发采集（账号级并发 + MySQL 批量写）
// - REST API：按天/小时/周/月/会话/模型查询、余额与到期
// - MCP (SSE + JSON-RPC)：暴露查询工具给 DSH/Claude
// - Web 管理界面：用户名密码登录 + 移动端自适应
// - 鉴权：用户名密码登录（PBKDF2 存储）+ API Key（可吊销、可设权限）+ 调用审计 + 限流
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { Store } from './lib/store.js';
import { collectAll, collectAccountUsage, setCollectPlugins } from './lib/collectors.js';
import { PlatformService } from './lib/platform.js';
import { initMysqlStore, mysqlConfigured } from './lib/mysql-store.js';
import { handlePlatformApi } from './lib/platform-api.js';
import { checkinAccount } from './lib/checkins.js';
import { getProvider, listProviderPlugins } from './lib/providers/registry.js';
import * as auth from './lib/auth.js';
import * as creds from './lib/credentials.js';
import { refreshAllCredentials, prepareCredentials } from './lib/refresh.js';
import * as coeffs from './lib/coefficients.js';
import crypto from 'node:crypto';
import { signJwt, verifyJwt, totpGenerate, totpVerify, totpUri, base32Encode, webauthnGenerateChallenge, webauthnVerifyRegistration, pkceChallenge, Rbac, CacheStore } from './lib/security.js';
import { Db } from './lib/db.js';
import { TaskPluginRuntime } from './lib/task-plugin.js';
import { getLocale, saveLocale, locales } from './lib/i18n.js';
import { createBillingHooks } from './lib/billing-hooks.js';
import { PluginManager } from './lib/plugin-manager.js';
import { checkAndApply, startHotReload, setHotReloadHooks } from './lib/hot-reload.js';

// ---------- 计费 session → 主机·会话名 映射 ----------
// 采集层拿不到「是哪个主机/会话在消费」，这份映射由各主机的 DSH 会话日志
// 扫描后离线生成（build_session_map.py → data/session-map.json）。
// 映射缺失时前端回退显示账号名，不会丢信息。
const SESSION_MAP_FILE = process.env.SESSION_MAP_FILE || '/app/data/session-map.json';
let sessionMapCache = { at: 0, data: {} };
function loadSessionMap() {
  const now = Date.now();
  if (now - sessionMapCache.at < 60000) return sessionMapCache.data;
  try {
    const raw = JSON.parse(fs.readFileSync(SESSION_MAP_FILE, 'utf8'));
    sessionMapCache = { at: now, data: raw || {} };
  } catch {
    sessionMapCache = { at: now, data: {} };
  }
  return sessionMapCache.data;
}

// 各主机 session 日志按小时聚合的 token 消耗。
// 数据由 T430 侧 fetch_hosts.sh 每小时 SSH 抓取，写入 data/tokens/<host>.json，
// 容器只读文件并自行合并 + 全部计算（不依赖任何外部推送接口）。
const TOKEN_DIR = process.env.TOKEN_DIR || '/app/data/tokens';
let tokenHourlyCache = { at: 0, data: null };
function loadTokenHourly() {
  const now = Date.now();
  if (now - tokenHourlyCache.at < 60000) return tokenHourlyCache.data;
  const hours = {};
  const hosts = {};
  try {
    for (const f of fs.readdirSync(TOKEN_DIR)) {
      if (!f.endsWith('.json')) continue;
      let j;
      try { j = JSON.parse(fs.readFileSync(`${TOKEN_DIR}/${f}`, 'utf8')); } catch { continue; }
      const host = String(j.host || f.replace(/\.json$/, '')).replace(/[^a-zA-Z0-9._-]/g, '_');
      hosts[host] = { receivedAt: j.receivedAt || null, keys: Object.keys(j.hours || {}).length };
      for (const [k, v] of Object.entries(j.hours || {})) {
        const a = hours[k] || (hours[k] = [0, 0, 0, 0]);
        for (let i = 0; i < 4; i++) a[i] += Number(v?.[i]) || 0;
      }
    }
  } catch { /* 目录不存在 = 还没有主机推送过 */ }
  tokenHourlyCache = { at: now, data: Object.keys(hours).length ? { hours, hosts } : null };
  return tokenHourlyCache.data;
}

/**
 * 把「按请求 session_id 聚合」的行，重组为「按主机·会话名聚合」。
 *
 * 上游 Trae/WorkBuddy 的 session_id 其实是每次请求的 id（一天上千个），
 * 直接按它排序只会得到「单次调用排行榜」（最高才 20 多分），
 * 真正该看的是「哪个对话花了最多积分」。
 *
 * 做法：先用 session-map 把每个 session_id 映射到「主机·会话名」，
 * 再按 display 聚合 credit/calls；映射不到的按账号名聚合（仍是个位/几十次）。
 */
function withSessionLabels(rows) {
  const map = loadSessionMap();
  const g = new Map();
  for (const r of rows) {
    const m = (map[r.platform] || {})[r.session];
    const display = m || r.account || r.platform;
    let e = g.get(display);
    if (!e) {
      e = { platform: r.platform, display, account: r.account,
            credit: 0, calls: 0, first_ts: r.first_ts, last_ts: r.last_ts,
            prompt: r.prompt, sessions: 0, byModel: new Map() };
      g.set(display, e);
    }
    const credit = Number(r.credit) || 0;
    const calls = Number(r.calls) || 0;
    e.credit += credit;
    e.calls += calls;
    e.sessions += 1;
    if (r.first_ts < e.first_ts) e.first_ts = r.first_ts;
    if (r.last_ts > e.last_ts) { e.last_ts = r.last_ts; if (r.prompt) e.prompt = r.prompt; }
    const model = r.model || '';
    const bm = e.byModel.get(model) || { model, calls: 0, credit: 0 };
    bm.calls += calls;
    bm.credit += credit;
    e.byModel.set(model, bm);
  }
  return [...g.values()]
    .map(e => {
      const models = [...e.byModel.values()]
        .map(m => ({ ...m, credit: Math.round(m.credit * 100) / 100 }))
        .sort((a, b) => (b.credit - a.credit) || (b.calls - a.calls) || String(a.model).localeCompare(String(b.model)));
      const top = models.find(m => m.credit > 0) || models[0] || { model: '', calls: 0, credit: 0 };
      const { byModel, ...rest } = e;
      return { ...rest, credit: Math.round(e.credit * 100) / 100, model: top.model, models };
    })
    .sort((a, b) => b.credit - a.credit);
}

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 3100);
const ADMIN_USER = process.env.ADMIN_USER || 'fireabyss';
const ADMIN_PASS = process.env.ADMIN_PASS || 'change-me-please';
const POLL_MS = Number(process.env.POLL_MS || 600000);   // 默认 10 分钟
const DAYS = Number(process.env.DAYS || 30);
const CRED_DIR = process.env.CRED_DIR || '/app/credentials';

fs.mkdirSync(DATA, { recursive: true });
if (mysqlConfigured()) {
  await initMysqlStore({ dataDir: DATA, credDir: CRED_DIR });
}
auth.seedUser(ADMIN_USER, ADMIN_PASS);
if (process.env.SUPERADMIN_USER && process.env.SUPERADMIN_PASS) {
  auth.seedUser(process.env.SUPERADMIN_USER, process.env.SUPERADMIN_PASS, { role: 'superadmin', allowWebLogin: process.env.SUPERADMIN_WEB_LOGIN === 'true' });
}
// 首次升级：若系统里还没有超级管理员，将环境变量管理员提升为超级管理员（保留Web登录）
try {
  const hasSuper = auth.listUsers().some(u => u.role === 'superadmin');
  const adminRec = auth.getUser(ADMIN_USER);
  if (!hasSuper && adminRec && auth.normalizeRole(adminRec.role) !== 'superadmin') {
    auth.updateUser(ADMIN_USER, { role: 'superadmin', allowWebLogin: true });
  }
} catch { /* ignore */ }

setCollectPlugins(listProviderPlugins());
const store = new Store(path.join(DATA, 'usage.sqlite'));
const platform = new PlatformService({
  dataDir: DATA,
  credDir: CRED_DIR,
  credentials: creds,
  refreshAllCredentials,
  checkinHandler: account => (getProvider(account.platform)?.checkin || checkinAccount)(account),
  // 轮换策略「按积分包到期时间优先 / 按余额优先」需要积分与到期数据：从账本库最新余额 + 30 天内到期积分包计算
  // 多用户积分：预扣费 hold → 结算多退少补 → 失败退款（见 lib/billing-hooks.js）
  userHooks: createBillingHooks({
    auth,
    db: { prepare: (...args) => platform.db.prepare(...args) },
    audit: (event) => auth.audit(event),
  }),
  balanceLookup: () => {
    try {
      // 以「仍有剩余额度的到期积分包」为准（store.expiring 已按 expire_lots 聚合 amount>0 的包并按到期时间升序）
      const balances = store.latestBalances();
      const lots = store.expiring(36500);
      const nearestByKey = new Map();
      for (const lot of lots) {
        const key = `${lot.platform}\u0000${lot.account}`;
        if (!nearestByKey.has(key)) nearestByKey.set(key, Number(lot.nearest_expiry_ms) || null);
      }
      return balances.map(b => {
        const key = `${b.platform}\u0000${b.account}`;
        return {
          platform: b.platform, account: b.account, account_id: b.account_id, balance: Number(b.balance) || 0,
          nearest_expiry_ms: nearestByKey.get(key) || null,
        };
      });
    } catch { return []; }
  },
  audit: (event) => auth.audit({ actor: 'platform', kind: 'platform', action: event.action, ok: event.ok, detail: event.detail }),
  // 新增账号 / 重新授权后：自动拉取该账号积分消耗明细并写入 credits_detail
  accountUsageImporter: async ({ platform: platformName, accountId, accountName }) => {
    const startedAt = new Date().toISOString();
    try {
      const out = await collectAccountUsage({ platform: platformName, accountId, accountName, days: 120 });
      if (out.ok && out.rows?.length) {
        store.writeRows(out.rows, startedAt);
        auth.audit({ actor: 'system', kind: 'credits', action: 'credits.detail.import', ok: true, detail: `${platformName}:${accountName} rows=${out.rows.length}` });
      }
      return out;
    } catch (e) {
      auth.audit({ actor: 'system', kind: 'credits', action: 'credits.detail.import', ok: false, detail: String(e).slice(0, 160) });
      return { ok: false, error: String(e) };
    }
  },
}).start();
await platform.ready;
await store.ready;
// 热插拔后端插件框架：DSH Cordis 风格清单 + 启停/安装/配置持久化
const pluginConfigStore = (await import('./lib/plugin-config.js')).pluginConfigStore || new (await import('./lib/plugin-config.js')).PluginConfigStore();
const pluginManager = new PluginManager({ configStore: pluginConfigStore });
let pluginRoutes = new Map();
let pluginManifests = [];
let pluginErrors = {};
async function loadBackendPlugins() {
  const loaded = await pluginManager.load({ platform, auth, cache, store, rbac, taskPlugins, logger: console });
  pluginRoutes = loaded.routes;
  pluginManifests = loaded.manifests;
  pluginErrors = loaded.errors;
}

// 生产热加载：在线更新代码后动态 reload 各子系统，避免每次更新重启容器
try {
  const reg = await import('./lib/providers/registry.js');
  setHotReloadHooks({
    providers: () => { reg.reloadState(); setCollectPlugins(reg.listProviderPlugins()); platform.reloadAccounts(); },
    taskPlugins: () => taskPlugins.load(),
    // 页面由 credit-frontend 按挂载文件 mtime 动态加载，此处仅保留版本戳以兼容历史部署
    console: () => { process.env.HOT_RELOAD_VERSION = String(Date.now()); },
    plugins: () => loadBackendPlugins(),
    collectPlugins: () => setCollectPlugins(reg.listProviderPlugins()),
    accounts: () => platform.reloadAccounts(),
  });
  startHotReload();
} catch (e) { console.error('[hot-reload] start failed', String(e?.message || e).slice(0, 160)); }


// 平台效率系数（由 analyze_efficiency.py 从真实 session 日志 + 账单生成）。
// 每次 dashboard 请求时读取，避免改系数后要重启容器。
const EFFICIENCY_FILE = process.env.EFFICIENCY_FILE || path.join(DATA, 'efficiency.json');
function loadEfficiency() {
  try {
    const j = JSON.parse(fs.readFileSync(EFFICIENCY_FILE, 'utf8'));
    return j && j.platforms ? j : null;
  } catch { return null; }
}

const cfg = {
  traePool: process.env.TRAE_POOL || path.join(CRED_DIR, '.trae-auth.cn.json'),
  wbVault: process.env.WB_VAULT || path.join(CRED_DIR, 'workbuddy-vault/cn'),
  mmPool: process.env.MM_POOL || path.join(CRED_DIR, '.minimax-code-pool.json'),
  mmAuth: process.env.MM_AUTH || path.join(CRED_DIR, '.minimaxcode-auth.json'),
  days: DAYS,
};

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
}

// ---------- 定时轮询 ----------
let polling = false;
let pollingSince = 0;   // 本轮开始时间，看门狗用它判断是否卡死
let lastPoll = null;
let lastErrors = [];

async function pollOnce() {
  if (polling) {
    // 2026-12-17 修：polling 标志一旦因为上游挂住而卡死，后续每轮都会被静默跳过，
    // 采集看起来「停了」但容器仍 healthy。这里加超时保护：超过 10 分钟还在跑
    // 就强制复位标志并记一笔，让下一轮能继续。
    const age = Date.now() - (pollingSince || 0);
    if (age > 10 * 60 * 1000) {
      console.error(`[poll] 上一轮已卡住 ${Math.round(age / 60000)} 分钟，强制复位 polling 标志`);
      auth.audit({ actor: 'system', kind: 'poll', action: 'watchdog-reset', ok: false, detail: `stuck ${Math.round(age / 60000)}min` });
      polling = false;
    } else {
      return { skipped: true };
    }
  }
  polling = true;
  pollingSince = Date.now();
  const started = new Date().toISOString();
  const t0 = Date.now();
  const rows = [], balances = [], expireLots = [], grantedLots = [];
  let refreshReport = null;
  try {
    // 采集前刷新临近过期的凭据（本服务自行刷新并原子写回，不再依赖任何外部同步方）。
    try {
      refreshReport = await prepareCredentials();
      const okN = refreshReport.results.filter(r => r.ok).length;
      console.log(`[refresh] 凭据续期 ${okN}/${refreshReport.results.length} 成功，${refreshReport.elapsedMs}ms`);
    } catch (e) {
      console.error('[creds] 准备失败', String(e).slice(0, 120));
    }

    const result = await collectAll(cfg,
      r => rows.push(...r),
      (b, lots, granted) => {
        balances.push(...b);
        expireLots.push(...(lots || []));
        grantedLots.push(...(granted || []));
      },
    );
    store.writeRows(rows, started);
    // 上游账单回填：按 1:1 把采集到的每题积分扣到对应用户账号
    try { platform.reconcileCredits(rows); } catch (e) { console.error('[credits] reconcile failed', String(e?.message || e).slice(0, 120)); }
    store.writeBalances(balances, started);
    // MiniMax 官方只给额度包累计消耗，按相邻余额快照推导时间分摊增量
    const todayCst = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    store.deriveMiniMaxDeltas(started, todayCst);
    // 本轮有余额数据的平台才做全量同步（清旧写新），采集失败的平台保留旧行
    const activePlatforms = [...new Set(balances.map(b => b.platform))];
    store.writeExpireLots(expireLots, started, activePlatforms);
    store.writeGrantedLots(grantedLots, started);
    const elapsed = Date.now() - t0;
    store.logPoll(started, new Date().toISOString(), elapsed, result.counts);
    lastErrors = result.stats?.errors ?? [];
    lastPoll = { at: started, elapsed, counts: result.counts, rows: rows.length,
      errors: lastErrors, refresh: refreshReport?.results ?? [] };
    console.log(`[poll] ${started} ${elapsed}ms rows=${rows.length} balances=${balances.length}` +
      (lastErrors.length ? ` errors=${lastErrors.length}` : ''));
    return lastPoll;
  } catch (e) {
    console.error('[poll error]', e);
    auth.audit({ actor: 'system', kind: 'poll', action: 'error', ok: false, detail: String(e).slice(0, 160) });
    return { error: String(e) };
  } finally { polling = false; }
}
setInterval(pollOnce, POLL_MS);
setTimeout(pollOnce, 3000);

// ---------- 鉴权辅助 ----------
/**
 * 解析请求身份：
 *  - Authorization: Bearer <apiKey>   → API Key 身份
 *  - Authorization: Bearer <session>  → 登录会话身份
 * 返回 {actor, scopes, kind} 或 null
 */
function identify(req, url) {
  const h = req.headers.authorization || '';
  const m = h.match(/^Bearer\s+(.+)$/);
  const queryToken = !m && url ? String(url.searchParams.get('token') || '') : '';
  if (!m && !queryToken) return null;
  const secret = (m ? m[1] : queryToken).trim();
  const jwt = verifyJwt(secret);
  if (jwt && jwt.sub) {
    const u = auth.getUser(jwt.sub);
    if (!u || u.disabled || u.allowWebLogin === false) return null;
    if (u.auth_version && u.auth_version !== jwt.av) return null;
    return { actor: jwt.sub, scopes: ['read', 'write'], kind: 'session', role: auth.normalizeRole(u.role), sid: jwt.sid };
  }
  const sess = auth.verifySession(secret);
  if (sess) {
    const u = auth.getUser(sess.user);
    if (!u || u.disabled || u.allowWebLogin === false) return null;
    return { actor: sess.user, scopes: ['read', 'write'], kind: 'session', role: auth.normalizeRole(u.role) };
  }
  const key = auth.verifyApiKey(secret);
  if (key) {
    const u = auth.getUser(key.user);
    if (u && u.disabled) return null;
    return { actor: `${key.user}:${key.name}`, scopes: key.scopes, kind: 'apikey', keyId: key.id, owner: key.user, role: auth.normalizeRole(u?.role) };
  }
  return null;
}

async function readBody(req) {
  let body = '';
  for await (const c of req) body += c;
  try { return JSON.parse(body || '{}'); } catch { return {}; }
}

async function issueLogin(req, res, user, method = 'password', remember = false) {
  const uinfo = auth.getUserPublic(user);
  const ttlMs = remember ? 15 * 86400000 : 7 * 86400000;
  const sid = crypto.randomUUID();
  platform.db.prepare(`INSERT INTO auth_sessions (sid, username, ip, user_agent, login_method, created_at, last_active_at, expires_at, revoked)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(sid, user, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 300), method, Date.now(), Date.now(), Date.now() + ttlMs);
  const accessToken = signJwt({ sub: user, role: uinfo?.role || 'user', sid, av: auth.getUser(user)?.auth_version || 0 }, 900);
  const refreshRaw = crypto.randomBytes(32).toString('hex');
  const refreshHash = crypto.createHash('sha256').update(refreshRaw).digest('hex');
  const refreshTtl = remember ? 30 * 86400000 : 7 * 86400000;
  await cache.set('refresh:' + refreshHash, JSON.stringify({ user, sid, exp: Date.now() + refreshTtl }), refreshTtl);
  res.setHeader('Set-Cookie', `ct_refresh=${refreshRaw}; Path=/api/auth; HttpOnly; SameSite=${process.env.FRONTEND_ORIGIN ? 'Lax' : 'Strict'}; Max-Age=${Math.floor(refreshTtl / 1000)}; new_api_has_session=1; Path=/`);
  auth.recordLogin(user);
  return sendJson(res, 200, { token: accessToken, access_token: accessToken, token_type: 'Bearer', access_expires_at: Math.floor(Date.now() / 1000) + 900,
    user: uinfo, role: uinfo?.role || 'user', session: { sid, current: true, login_method: method, ip: clientIp(req), expires_at: Date.now() + ttlMs }, expiresAt: Date.now() + 900 * 1000 });
}

function upsertMfa(owner, fields) {
  const row = platform.db.prepare('SELECT * FROM auth_mfa WHERE username = ?').get(owner);
  if (row) {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    platform.db.prepare(`UPDATE auth_mfa SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE username = ?`).run(...keys.map(k => fields[k]), owner);
  } else {
    const keys = ['username', ...Object.keys(fields)];
    platform.db.prepare(`INSERT INTO auth_mfa (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(owner, ...Object.keys(fields).map(k => fields[k]));
  }
}

// ---------- REST API：管理、查询与鉴权入口 ----------
async function handleApi(req, res, url) {
  const p = url.pathname;

  // 登录：接受 user/pass，也兼容 u/p（早期前端用的字段名）
  if (p === '/api/login' && req.method === 'POST') {
    // 登录爆破防护（OWASP ASVS）：按 IP 与账号双维度限流，失败审计不含口令
    const loginRl = auth.rateLimit('login:ip:' + clientIp(req), 20, 60000);
    if (!loginRl.ok) return sendJson(res, 429, { error: '登录尝试过于频繁，请稍后再试' });
    const body = await readBody(req);
    const user = String(body.user ?? body.u ?? '').trim();
    const pass = String(body.pass ?? body.p ?? '');
    if (user) {
      const userRl = auth.rateLimit('login:user:' + user.toLowerCase(), 10, 60000);
      if (!userRl.ok) return sendJson(res, 429, { error: '登录尝试过于频繁，请稍后再试' });
    }
    const ok = user && pass && auth.checkPassword(user, pass);
    if (ok) {
      const u = auth.getUser(user);
      if (u && u.allowWebLogin === false) {
        auth.audit({ actor: user, kind: 'login', action: 'login', ok: false, ip: clientIp(req), detail: 'web_login_disabled' });
        return sendJson(res, 403, { error: '该账号不允许从 Web 端登录（超级管理员默认关闭，如需登录请在账号设置中开启「允许 Web 登录」）' });
      }
    }
    auth.audit({ actor: user || '(空)', kind: 'login', action: 'login', ok, ip: clientIp(req) });
    if (!ok) return sendJson(res, 401, { error: '用户名或密码错误' });
    // TOTP 二次验证：已启用 TOTP 的账号必须提交有效 6 位码
    let mfa = null;
    try { mfa = platform.db.prepare('SELECT totp_secret, totp_enabled FROM auth_mfa WHERE username = ?').get(user); } catch { mfa = null; }
    if (mfa?.totp_enabled) {
      if (!totpVerify(mfa.totp_secret, body.totp)) {
        return sendJson(res, 401, { error: '请输入有效的 TOTP 验证码', totpRequired: true });
      }
    }
    const remember = body.remember === true || body.remember === 'true' || body.remember === 1;
    return await issueLogin(req, res, user, mfa?.totp_enabled ? 'password+totp' : 'password', remember);
  }

  // Access Token 刷新（HttpOnly Refresh Cookie，单次轮换）
  if (p === '/api/auth/refresh' && req.method === 'POST') {
    const raw = String(req.headers.cookie || '').match(/(?:^|;\s*)ct_refresh=([^;]+)/)?.[1] || '';
    if (!raw) return sendJson(res, 401, { error: '缺少刷新凭据' });
    const h = crypto.createHash('sha256').update(raw).digest('hex');
    const recStr = await cache.get('refresh:' + h);
    let rec = null; try { rec = JSON.parse(recStr || 'null'); } catch { /* ignore */ }
    if (!rec || rec.exp < Date.now()) return sendJson(res, 401, { error: '刷新凭据已过期' });
    const u = auth.getUser(rec.user);
    if (!u || u.disabled || u.allowWebLogin === false) return sendJson(res, 401, { error: '账号不可用' });
    const sid = crypto.randomUUID();
    platform.db.prepare(`INSERT INTO auth_sessions (sid, username, ip, user_agent, login_method, created_at, last_active_at, expires_at, revoked)
      VALUES (?, ?, ?, ?, 'refresh', ?, ?, ?, 0)`).run(sid, rec.user, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 300), Date.now(), Date.now(), Date.now() + 7 * 86400000);
    await cache.del('refresh:' + h);
    const nr = crypto.randomBytes(32).toString('hex');
    const nh = crypto.createHash('sha256').update(nr).digest('hex');
    await cache.set('refresh:' + nh, JSON.stringify({ user: rec.user, sid, exp: Date.now() + 7 * 86400000 }), 7 * 86400000);
    res.setHeader('Set-Cookie', `ct_refresh=${nr}; Path=/api/auth; HttpOnly; SameSite=${process.env.FRONTEND_ORIGIN ? 'Lax' : 'Strict'}; Max-Age=${7 * 86400}; new_api_has_session=1; Path=/`);
    const accessToken = signJwt({ sub: rec.user, role: u.role, sid, av: u.auth_version || 0 }, 900);
    return sendJson(res, 200, { token: accessToken, access_token: accessToken, session: { sid, current: true } });
  }
  if (p === '/api/auth/logout' && req.method === 'POST') {
    const raw = String(req.headers.cookie || '').match(/(?:^|;\s*)ct_refresh=([^;]+)/)?.[1] || '';
    if (raw) await cache.del('refresh:' + crypto.createHash('sha256').update(raw).digest('hex'));
    const id = identify(req, url);
    if (id?.sid) platform.db.prepare('UPDATE auth_sessions SET revoked = 1 WHERE sid = ?').run(id.sid);
    res.setHeader('Set-Cookie', 'ct_refresh=; Path=/api/auth; HttpOnly; Max-Age=0; new_api_has_session=; Path=/; Max-Age=0');
    return sendJson(res, 200, { ok: true });
  }

  // Passkey 登录（无密码）：先取挑战，再用断言验证
  if (p === '/api/auth/passkey/login/options' && req.method === 'POST') {
    const b = await readBody(req);
    const uname = String(b.user || '').trim();
    if (!uname) return sendJson(res, 400, { error: '缺少用户名' });
    const ch = webauthnGenerateChallenge();
    await cache.set('webauthn-login:' + uname, ch, 300000);
    let creds = [];
    try { const m = platform.db.prepare('SELECT passkeys FROM auth_mfa WHERE username = ?').get(uname); creds = m?.passkeys ? JSON.parse(m.passkeys).map(x => x.credentialId) : []; } catch { /* ignore */ }
    return sendJson(res, 200, { challenge: ch, allowCredentials: creds });
  }
  if (p === '/api/auth/passkey/login/verify' && req.method === 'POST') {
    const b = await readBody(req);
    const uname = String(b.user || '').trim();
    const ch = await cache.get('webauthn-login:' + uname);
    const u = auth.getUser(uname);
    if (!ch || !u || u.disabled || u.allowWebLogin === false) return sendJson(res, 401, { error: 'Passkey 验证失败' });
    let rec = null; try { rec = platform.db.prepare('SELECT passkeys FROM auth_mfa WHERE username = ?').get(uname); } catch { /* ignore */ }
    const list = rec?.passkeys ? JSON.parse(rec.passkeys) : [];
    const pk = list.find(x => x.credentialId === String(b.credentialId || ''));
    if (!pk || !webauthnVerifyAssertion({ challenge: ch, clientDataJSON: b.clientDataJSON, authenticatorData: b.authenticatorData, signature: b.signature, publicKeyJwk: pk.publicKeyJwk, storedCounter: pk.counter || 0 })) {
      return sendJson(res, 401, { error: 'Passkey 验证失败' });
    }
    await cache.del('webauthn-login:' + uname);
    return await issueLogin(req, res, uname, 'passkey', b.remember === true);
  }

  // OAuth/OIDC 授权码回调：校验 state，带 PKCE verifier 交换 token，绑定 subject
  if (p === '/api/auth/oauth/callback' && (req.method === 'GET' || req.method === 'POST')) {
    let q = {};
    if (req.method === 'GET') q = { code: url.searchParams.get('code') || '', state: url.searchParams.get('state') || '' };
    else { const b = await readBody(req); q = { code: b.code || '', state: b.state || '' }; }
    const recStr = await cache.get('oauth:' + q.state);
    if (!recStr) return sendJson(res, 400, { error: 'OAuth state 无效或已过期' });
    const rec = JSON.parse(recStr);
    await cache.del('oauth:' + q.state);
    const tokenUrl = String(process.env.OAUTH_TOKEN_URL || '');
    if (!tokenUrl) return sendJson(res, 200, { ok: true, state: q.state, linked: false, user: rec.user, codeReceived: Boolean(q.code), message: '未配置 OAUTH_TOKEN_URL，已完成 state/授权码接收' });
    try {
      const clientId = process.env.OAUTH_CLIENT_ID || '';
      const redirectUri = process.env.OAUTH_REDIRECT_URI || '';
      const resp = await fetch(tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: q.code, client_id: clientId, redirect_uri: redirectUri, code_verifier: rec.verifier }) });
      const tok = await resp.json().catch(() => ({}));
      if (!resp.ok) return sendJson(res, 400, { error: 'OAuth token 交换失败' });
      const subject = String(tok.sub || tok.id_token || tok.email || '');
      upsertMfa(rec.user, { oauth_subject: subject.slice(0, 200), oauth_provider: String(rec.provider || 'oidc').slice(0, 40) });
      return sendJson(res, 200, { ok: true, linked: true, user: rec.user });
    } catch (e) { return sendJson(res, 500, { error: 'OAuth 回调处理失败' }); }
  }
  // 安全控制面：TOTP / WebAuthn / OAuth / RBAC / 会话 / 任务插件 / i18n / 多数据库
  if (p === '/api/security/status' && req.method === 'GET') {
    const id = identify(req, url);
    if (!id) return sendJson(res, 401, { error: '未授权' });
    return sendJson(res, 200, { cacheMode: cache.mode(), rbacRules: rbac.rules(), dbDriver: altDb ? altDb.driver : 'sqlite',
      taskPlugins: taskPlugins.list(), locales: locales(), sessions: platform.db.prepare('SELECT sid, username, ip, login_method, created_at, last_active_at, expires_at, revoked FROM auth_sessions ORDER BY created_at DESC LIMIT 30').all(),
      reservations: platform.db.prepare('SELECT * FROM billing_reservations ORDER BY created_at DESC LIMIT 30').all() });
  }
  if (p.startsWith('/api/security/') && req.method === 'POST') {
    const id = identify(req, url);
    if (!id) return sendJson(res, 401, { error: '未授权' });
    const b = await readBody(req);
    const owner = id.kind === 'session' ? id.actor : (id.owner || id.actor.split(':')[0]);
    if (p === '/api/security/totp/setup') {
      const secret = base32Encode(crypto.randomBytes(20));
      upsertMfa(owner, { totp_secret: secret, totp_enabled: 0 });
      return sendJson(res, 200, { secret, uri: totpUri(owner, secret), code: totpGenerate(secret) });
    }
    if (p === '/api/security/totp/enable') {
      const rec = platform.db.prepare('SELECT totp_secret FROM auth_mfa WHERE username = ?').get(owner);
      if (!rec || !totpVerify(rec.totp_secret, b.code)) return sendJson(res, 400, { error: 'TOTP 验证码错误' });
      platform.db.prepare('UPDATE auth_mfa SET totp_enabled = 1 WHERE username = ?').run(owner);
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/security/passkey/challenge') {
      const ch = webauthnGenerateChallenge();
      await cache.set('webauthn:' + owner, ch, 300000);
      return sendJson(res, 200, { challenge: ch, rp: { name: 'Credit Atlas' }, user: owner });
    }
    if (p === '/api/security/passkey/register') {
      const ch = await cache.get('webauthn:' + owner);
      const cred = webauthnVerifyRegistration({ challenge: ch, clientDataJSON: b.clientDataJSON, attestationObject: b.attestationObject, credentialId: b.credentialId });
      if (!cred) return sendJson(res, 400, { error: 'Passkey 注册验证失败' });
      const rec = platform.db.prepare('SELECT passkeys FROM auth_mfa WHERE username = ?').get(owner);
      const list = rec?.passkeys ? JSON.parse(rec.passkeys) : [];
      list.push(cred);
      upsertMfa(owner, { passkeys: JSON.stringify(list) });
      return sendJson(res, 200, { ok: true, credentialId: cred.credentialId });
    }
    if (p === '/api/security/oauth/start') {
      const state = b.state || crypto.randomBytes(16).toString('hex');
      const verifier = b.codeVerifier || crypto.randomBytes(32).toString('base64url');
      await cache.set('oauth:' + state, JSON.stringify({ user: owner, verifier, provider: b.provider || 'oidc' }), 600000);
      const authorize = String(b.authorizeUrl || process.env.OAUTH_AUTHORIZE_URL || '');
      if (!authorize) return sendJson(res, 200, { ok: true, state, codeChallenge: pkceChallenge(verifier) });
      const u = new URL(authorize); u.searchParams.set('state', state); u.searchParams.set('code_challenge', pkceChallenge(verifier)); u.searchParams.set('code_challenge_method', 'S256');
      return sendJson(res, 200, { ok: true, state, authUrl: u.toString() });
    }
    if (p === '/api/security/rbac') {
      if (!rbac.allow(id.role, 'rbac', 'write')) return sendJson(res, 403, { error: '需要 RBAC 管理权限' });
      if (b.action === 'add') rbac.addRule(String(b.subject), String(b.resource), String(b.actionName || 'read'));
      else if (b.action === 'remove') rbac.removeRule(String(b.subject), String(b.resource), String(b.actionName || 'read'));
      return sendJson(res, 200, { ok: true, rules: rbac.rules() });
    }
    if (p === '/api/security/task-plugins/execute') {
      const r = await taskPlugins.execute(String(b.method || 'POST'), String(b.path || ''), b.body || {});
      if (!r) return sendJson(res, 404, { error: '没有匹配的插件路由' });
      return sendJson(res, 200, r);
    }
    if (p === '/api/security/task-plugins/install') {
      const iRole = auth.normalizeRole(id.role);
      if (iRole !== 'superadmin' && !rbac.allow(iRole, 'platform', 'write')) return sendJson(res, 403, { error: '需要平台管理权限' });
      const key = String(b.key || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
      if (!key || !b.code) return sendJson(res, 400, { error: '需要 key 与 code' });
      const fsLocal = await import('node:fs'); const dir = process.env.TASK_PLUGIN_DIR || '/app/data/task-plugins';
      fsLocal.mkdirSync(dir, { recursive: true });
      fsLocal.writeFileSync(dir + '/' + key + '.js', String(b.code).slice(0, 200000), { mode: 0o600 });
      taskPlugins.load();
      return sendJson(res, 200, { ok: true, plugins: taskPlugins.list() });
    }

    if (p === '/api/security/i18n/save') {
      saveLocale(String(b.lang || 'zh'), b.dict || {});
      return sendJson(res, 200, { ok: true, locales: locales() });
    }
  }
  if (p === '/api/security/i18n' && req.method === 'GET') {
    const lang = String(url.searchParams.get('lang') || 'zh');
    return sendJson(res, 200, getLocale(lang));
  }
  if (p.startsWith('/api/security/task-plugins/') && req.method === 'DELETE') {
    const id = identify(req, url);
    if (!id) return sendJson(res, 401, { error: '未授权' });
    const dRole = auth.normalizeRole(id.role);
    if (dRole !== 'superadmin' && !rbac.allow(dRole, 'platform', 'write')) return sendJson(res, 403, { error: '需要平台管理权限' });
    const key = p.split('/').pop().replace(/[^a-zA-Z0-9_-]/g, '');
    const fsLocal = await import('node:fs'); const dir = process.env.TASK_PLUGIN_DIR || '/app/data/task-plugins';
    try { fsLocal.unlinkSync(dir + '/' + key + '.js'); } catch { /* ignore */ }
    taskPlugins.plugins.delete(key);
    taskPlugins.load();
    return sendJson(res, 200, { ok: true, plugins: taskPlugins.list() });
  }
  if (p.startsWith('/api/security/') && req.method === 'GET' && !p.startsWith('/api/security/status') && !p.startsWith('/api/security/i18n')) {
    const id = identify(req, url);
    if (!id) return sendJson(res, 401, { error: '未授权' });
    if (p === '/api/security/rbac') return sendJson(res, 200, { rules: rbac.rules() });
    if (p === '/api/security/task-plugins') return sendJson(res, 200, { plugins: taskPlugins.list() });
    if (p === '/api/security/sessions') return sendJson(res, 200, { data: platform.db.prepare('SELECT * FROM auth_sessions ORDER BY created_at DESC LIMIT 50').all() });
    if (p === '/api/security/reservations') return sendJson(res, 200, { data: platform.db.prepare('SELECT * FROM billing_reservations ORDER BY created_at DESC LIMIT 50').all() });
  }

  // 生产热加载（管理员）：在线拉取最新代码/配置并触发各子系统 reload，不重启容器
  if (p === '/api/hot-reload/status' && req.method === 'GET') {
    const id = identify(req, url);
    if (!id || !['admin', 'superadmin'].includes(auth.normalizeRole(id.role))) return sendJson(res, 403, { error: '需要管理员权限' });
    try { const fs = await import('node:fs'); const st = JSON.parse(fs.readFileSync(process.env.HOT_RELOAD_STATE || '/app/data/hot-reload.json', 'utf8')); return sendJson(res, 200, { ...st, enabled: process.env.HOT_RELOAD !== 'false', mode: 'local', sourceDir: process.env.HOT_RELOAD_SOURCE_DIR || '', watchFiles: ['lib/console.js','lib/i18n.js'], intervalMs: Number(process.env.HOT_RELOAD_INTERVAL_MS || 60000) }); }
    catch { return sendJson(res, 200, { enabled: process.env.HOT_RELOAD !== 'false', intervalMs: Number(process.env.HOT_RELOAD_INTERVAL_MS || 60000) }); }
  }
  if (p === '/api/hot-reload/apply' && req.method === 'POST') {
    const id = identify(req, url);
    if (!id || !['admin', 'superadmin'].includes(auth.normalizeRole(id.role))) return sendJson(res, 403, { error: '需要管理员权限' });
    const hb = await readBody(req);
    try { return sendJson(res, 200, await checkAndApply({ dryRun: hb.dryRun === true })); }
    catch (e) { return sendJson(res, 500, { error: String(e?.message || e) }); }
  }

  // 自助注册（需管理员开启）
  if (p === '/api/register' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      const created = auth.registerUser({ name: body.user ?? body.name, pass: body.pass ?? body.password });
      auth.audit({ actor: String(body.user ?? body.name ?? ''), kind: 'login', action: 'register', ok: true, ip: clientIp(req) });
      return sendJson(res, 200, { ok: true, user: created });
    } catch (error) {
      auth.audit({ actor: String(body.user ?? body.name ?? ''), kind: 'login', action: 'register', ok: false, ip: clientIp(req), detail: String(error?.message || error) });
      return sendJson(res, 400, { error: String(error?.message || error) });
    }
  }
  // 注册开关与欢迎积分（公开只读）
  if (p === '/api/auth/settings' && req.method === 'GET') {
    return sendJson(res, 200, auth.getAuthSettings());
  }

  // Trae 授权回调（浏览器授权后跳转，公开可达；按会话 state 校验，不暴露任何账号数据）
  if (p === '/api/platform/trae/callback' && (req.method === 'GET' || req.method === 'POST')) {
    const handled = await handlePlatformApi({
      req, res, url, platform,
      body: () => readBody(req),
      canWrite: () => true,
      actor: 'trae-callback',
      audit: (action, detail, ok = true) => auth.audit({ actor: 'trae-callback', kind: 'platform', action, detail, ok, ip: clientIp(req) }),
    });
    if (handled) return;
  }

  // 受保护接口
  const id = identify(req, url);
  if (!id) {
    auth.audit({ actor: '(匿名)', kind: 'api', action: p, ok: false, ip: clientIp(req) });
    return sendJson(res, 401, { error: '未授权：请登录或提供 API Key' });
  }
  const rl = auth.rateLimit(id.kind + ':' + id.actor, 300, 60000);
  if (!rl.ok) return sendJson(res, 429, { error: `请求过于频繁（${rl.count}/${rl.max} 每分钟）` });

  const role = auth.normalizeRole(id.role);
  const isSuper = role === 'superadmin';
  const isAdmin = role === 'admin' || isSuper;

  if (p === '/api/plugins' && req.method === 'GET') {
    return sendJson(res, 200, pluginManager.summary());
  }
  if (p === '/api/ui/plugins' && req.method === 'GET') {
    return sendJson(res, 200, { plugins: pluginManifests.filter(m => m.enabled !== false && m.ui && m.ui.module).map(m => ({ id: m.id, ...m.ui })) });
  }
  if (p === '/api/plugins' && req.method === 'POST') {
    if (!isAdmin) return sendJson(res, 403, { error: '需要管理员权限' });
    const b = await readBody(req);
    try {
      const r = pluginManager.install(b);
      if (r.ok) await loadBackendPlugins();
      return sendJson(res, r.ok ? 200 : 400, r);
    } catch (e) { return sendJson(res, 400, { error: String(e?.message || e) }); }
  }
  let pm = p.match(/^\/api\/plugins\/([^/]+)\/(enable|disable|config)$/);
  if (pm && req.method === (pm[2] === 'config' ? 'PUT' : 'POST')) {
    if (!isAdmin) return sendJson(res, 403, { error: '需要管理员权限' });
    const pid = decodeURIComponent(pm[1]);
    const b = await readBody(req);
    if (pm[2] === 'config') {
      if (!pluginConfigStore) return sendJson(res, 400, { error: '插件配置存储未启用（PLUGIN_CONFIG_STORE=1）' });
      const manifest = pluginManifests.find(m => m.id === pid);
      if (!manifest) return sendJson(res, 404, { error: '插件不存在' });
      const r = pluginConfigStore.set(pid, manifest.configSchema || { type: 'object', properties: {} }, b.config || {});
      if (r.ok) await loadBackendPlugins();
      return sendJson(res, r.ok ? 200 : 400, r);
    }
    const r = pluginManager.setEnabled(pid, pm[2] === 'enable');
    if (r.ok) await loadBackendPlugins();
    return sendJson(res, r.ok ? 200 : 400, r);
  }
  pm = p.match(/^\/api\/plugins\/([^/]+)$/);
  if (pm && req.method === 'DELETE') {
    if (!isAdmin) return sendJson(res, 403, { error: '需要管理员权限' });
    const r = pluginManager.uninstall(decodeURIComponent(pm[1]));
    if (r.ok) await loadBackendPlugins();
    return sendJson(res, r.ok ? 200 : 400, r);
  }

  const rbacResource = (pathName) => {
    if (pathName.startsWith('/api/users')) return 'users';
    if (pathName.startsWith('/api/platform/providers')) return 'provider';
    if (pathName.startsWith('/api/platform')) return 'platform';
    if (pathName.startsWith('/api/monitor')) return 'monitor';
    if (pathName.startsWith('/api/usage')) return 'usage';
    if (pathName.startsWith('/api/security/rbac')) return 'rbac';
    if (pathName.startsWith('/api/security')) return 'security';
    if (pathName.startsWith('/api/keys')) return 'keys';
    if (pathName.startsWith('/api/credentials')) return 'credentials';
    if (pathName.startsWith('/api/audit')) return 'audit';
    if (pathName.startsWith('/api/settings')) return 'settings';
    if (pathName.startsWith('/v1/') || ['/models','/chat/completions','/responses','/messages','/search','/web_search'].includes(pathName)) return 'relay';
    return 'data';
  };
  const rbacAction = req.method === 'GET' ? 'read' : 'write';
  const needAdmin = (action) => {
    if (isAdmin && rbac.allow(role, rbacResource(p), rbacAction)) return true;
    if (isAdmin) {
      auth.audit({ actor: id.actor, kind: id.kind, action, ok: false, ip: clientIp(req), detail: 'RBAC 拒绝' });
      return false;
    }
    auth.audit({ actor: id.actor, kind: id.kind, action, ok: false, ip: clientIp(req), detail: '需要管理员权限' });
    return false;
  };
  const needWrite = (action) => {
    if (id.scopes.includes('write')) return true;
    auth.audit({ actor: id.actor, kind: id.kind, action, ok: false, ip: clientIp(req),
      detail: 'scope 不足' });
    return false;
  };

  // 实时监控：快照（最近 60 秒 + 最近请求流）
  const monitorSnapshot = () => {
    const now = Date.now();
    const iso = ms => new Date(ms).toISOString();
    const db = platform.db;
    const q = (sql, ...args) => { try { return db.prepare(sql).get(...args) || {}; } catch { return {}; } };
    const since60 = iso(now - 60 * 1000), since5m = iso(now - 5 * 60 * 1000);
    const a60 = q(`SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens,
      COALESCE(SUM(cache_read),0) AS cacheRead, COALESCE(SUM(credit),0) AS credit FROM requests WHERE created_at >= ?`, since60);
    const a5 = q(`SELECT COUNT(DISTINCT owner) AS onlineAccounts, COUNT(DISTINCT key_id) AS onlineKeys, COUNT(*) AS calls FROM requests WHERE created_at >= ?`, since5m);
    const pending = q(`SELECT COUNT(*) AS pendingRequests, COALESCE(SUM(input_tokens + output_tokens),0) AS pendingTokens FROM requests WHERE charged = 0 AND owner IS NOT NULL`);
    let recent = [];
    try {
      recent = db.prepare(`SELECT id, owner, key_id AS keyId, provider, model, upstream_model AS upstreamModel, status, latency_ms AS latencyMs,
        input_tokens AS inputTokens, output_tokens AS outputTokens, credit, created_at AS createdAt, account_name AS accountName
        FROM requests ORDER BY id DESC LIMIT 40`).all() || [];
    } catch { /* ignore */ }
    let keys = [];
    try { keys = platform.listVirtualKeys().map(k => ({ id: k.id, name: k.name, owner: k.owner, enabled: k.enabled !== false && !k.revoked })); } catch { /* ignore */ }
    const keyName = new Map(keys.map(k => [k.id, k.name]));
    recent = recent.map(r => ({ ...r, keyName: keyName.get(r.keyId) || r.keyId || '' }));
    return {
      ts: now,
      windowSec: 60,
      callsPerMin: Number(a60.calls) || 0,
      inputTokensPerMin: Number(a60.inputTokens) || 0,
      outputTokensPerMin: Number(a60.outputTokens) || 0,
      cacheReadPerMin: Number(a60.cacheRead) || 0,
      creditPerMin: Math.round((Number(a60.credit) || 0) * 10000) / 10000,
      pendingBillCount: Number(pending.pendingRequests) || 0,
      pendingTokens: Number(pending.pendingTokens) || 0,
      onlineAccounts: Number(a5.onlineAccounts) || 0,
      onlineKeys: Number(a5.onlineKeys) || 0,
      callsLast5Min: Number(a5.calls) || 0,
      recent,
    };
  };

  // 实时监控 SSE（EventSource，?token= 鉴权；仅管理员）
  if (p === '/api/monitor/stream' && req.method === 'GET') {
    if (!isAdmin) return sendJson(res, 403, { error: '需要管理员权限' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const push = () => { try { res.write(`data: ${JSON.stringify(monitorSnapshot())}\n\n`); } catch { /* ignore */ } };
    push();
    const timer = setInterval(push, 1500);
    const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 15000);
    req.on('close', () => { clearInterval(timer); clearInterval(hb); });
    return;
  }

  // 当前用户信息与自己的用量/积分
  if (p === '/api/me' && req.method === 'GET') {
    const owner = id.kind === 'session' ? id.actor : (id.owner || id.actor.split(':')[0]);
    const me = auth.getUserPublic(owner);
    const isAdmin = me && (me.role === 'admin' || me.role === 'superadmin');
    let usage = { requests: 0, inputTokens: 0, outputTokens: 0, credit: 0 };
    try {
      // 普通用户按 owner 归属统计；管理员看到全平台（含管理员自用、owner 为空的历史密钥与请求）
      const r = (isAdmin
        ? platform.db.prepare("SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens, COALESCE(SUM(credit),0) AS credit FROM requests").get()
        : platform.db.prepare("SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens, COALESCE(SUM(credit),0) AS credit FROM requests WHERE owner = ?").get(owner)) || {};
      usage = { requests: Number(r.requests) || 0, inputTokens: Number(r.inputTokens) || 0, outputTokens: Number(r.outputTokens) || 0, credit: Math.round((Number(r.credit) || 0) * 10000) / 10000 };
    } catch { /* ignore */ }
    // 该用户的网关虚拟密钥（不含明文与哈希）与最近请求
    let keys = [];
    try { keys = isAdmin ? platform.listVirtualKeys() : platform.listVirtualKeys().filter(k => k.owner === owner); } catch { /* ignore */ }
    let recent = [];
    try {
      const r = (isAdmin
        ? platform.db.prepare(`SELECT id, provider, model, status, latency_ms AS latencyMs, input_tokens AS inputTokens, output_tokens AS outputTokens, created_at AS createdAt FROM requests ORDER BY id DESC LIMIT 20`).all()
        : platform.db.prepare(`SELECT id, provider, model, status, latency_ms AS latencyMs, input_tokens AS inputTokens, output_tokens AS outputTokens, created_at AS createdAt FROM requests WHERE owner = ? ORDER BY id DESC LIMIT 20`).all(owner)) || [];
      recent = r || [];
    } catch { /* ignore */ }
    if (isAdmin && me) {
      try {
        const users = auth.listUsers();
        me.credits = users.reduce((sum, u) => sum + (Number(u.credits) || 0), 0);
        me.totalCredits = users.reduce((sum, u) => sum + (Number(u.totalCredits) || 0), 0);
        me.usedCredits = users.reduce((sum, u) => sum + (Number(u.usedCredits) || 0), 0);
      } catch { /* ignore */ }
    }
    return sendJson(res, 200, { user: me, usage, keys, recent, authSettings: auth.getAuthSettings() });
  }

  // 普通用户自建网关密钥（仅 relay、绑定自己 owner；管理员代建走 /api/platform/virtual-keys）
  if (p === '/api/me/keys' && req.method === 'POST') {
    if (!needWrite('me.keys.create')) return sendJson(res, 403, { error: '需要 write 权限' });
    const owner = id.kind === 'session' ? id.actor : (id.owner || id.actor.split(':')[0]);
    const u = auth.getUser(owner);
    if (!u || u.disabled) return sendJson(res, 403, { error: '用户不存在或已被禁用' });
    if (!['admin', 'superadmin'].includes(u.role) && (Number(u.credits) || 0) <= 0) return sendJson(res, 402, { error: '积分余额为 0，暂时无法创建新的调用密钥；请联系管理员充值' });
    const mine = platform.listVirtualKeys().filter(k => k.owner === owner);
    if (mine.length >= 10) return sendJson(res, 400, { error: '每个用户最多创建 10 把密钥，请先删除不用的密钥' });
    const body = await readBody(req);
    const created = platform.createVirtualKey({ name: String(body.name || 'my-key').slice(0, 60), scopes: ['relay'], rateLimit: Number(body.rateLimit || 0) || 0, budgetTokens: Number(body.budgetTokens || 0) || 0, owner });
    auth.audit({ actor: id.actor, kind: id.kind, action: 'me.keys.create', ok: true, ip: clientIp(req), detail: created.id });
    return sendJson(res, 200, created);
  }
  if (p === '/api/me/keys' && req.method === 'GET') {
    const owner = id.kind === 'session' ? id.actor : (id.owner || id.actor.split(':')[0]);
    return sendJson(res, 200, { data: platform.listVirtualKeys().filter(k => k.owner === owner) });
  }

  let meKeyMatch = p.match(/^\/api\/me\/keys\/([^/]+)(?:\/(restore|permanent))?$/);
  if (meKeyMatch) {
    const owner = id.kind === 'session' ? id.actor : (id.owner || id.actor.split(':')[0]);
    const keyId = decodeURIComponent(meKeyMatch[1]);
    const k = platform.listVirtualKeys().find(x => x.id === keyId);
    if (!k || k.owner !== owner) return sendJson(res, 404, { error: '密钥不存在' });
    if (!needWrite('me.keys')) return sendJson(res, 403, { error: '需要 write 权限' });
    if (meKeyMatch[2] === 'restore') { platform.restoreVirtualKey(keyId); return sendJson(res, 200, { ok: true }); }
    if (meKeyMatch[2] === 'permanent') { platform.deleteVirtualKey(keyId); return sendJson(res, 200, { ok: true }); }
    if (req.method === 'DELETE') { platform.revokeVirtualKey(keyId); return sendJson(res, 200, { ok: true }); }
  }

  // API 连接与用量总览（管理员）：按账号 + Key + 模型汇总 token 与积分
  if (p === '/api/usage/apiconnections' && req.method === 'GET') {
    if (!needAdmin('usage.apiconnections')) return sendJson(res, 403, { error: '需要管理员权限' });
    try {
      const users = auth.listUsers().filter(u => isSuper || auth.roleRank(u.role) <= 2);
      const keys = platform.listVirtualKeys();
      const keyRows = platform.db.prepare(`SELECT key_id AS keyId, owner,
          COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens,
          COALESCE(SUM(cache_read),0) AS cacheRead, COALESCE(SUM(cache_write),0) AS cacheWrite,
          COALESCE(SUM(credit),0) AS credit, MAX(created_at) AS lastUsedAt
        FROM requests WHERE key_id IS NOT NULL GROUP BY key_id`).all();
      const keyById = new Map(keyRows.map(r => [String(r.keyId), r]));
      const modelRows = platform.db.prepare(`SELECT key_id AS keyId, provider, model, upstream_model AS upstreamModel,
          COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens,
          COALESCE(SUM(cache_read),0) AS cacheRead, COALESCE(SUM(credit),0) AS credit, MAX(created_at) AS lastUsedAt
        FROM requests WHERE key_id IS NOT NULL GROUP BY key_id, provider, model, upstream_model`).all();
      const modelsByKey = new Map();
      for (const m of modelRows) {
        const k = String(m.keyId);
        if (!modelsByKey.has(k)) modelsByKey.set(k, []);
        modelsByKey.get(k).push({ ...m, credit: Math.round((Number(m.credit) || 0) * 10000) / 10000 });
      }
      const keyList = keys.map(k => {
        const u = keyById.get(String(k.id)) || {};
        return { ...k, requests: Number(u.requests) || 0, inputTokens: Number(u.inputTokens) || 0, outputTokens: Number(u.outputTokens) || 0,
          cacheRead: Number(u.cacheRead) || 0, cacheWrite: Number(u.cacheWrite) || 0, credit: Math.round((Number(u.credit) || 0) * 10000) / 10000,
          lastUsedAt: u.lastUsedAt || k.lastUsedAt || null, models: modelsByKey.get(String(k.id)) || [] };
      });
      const onlineSince = Date.now() - 24 * 3600 * 1000;
      const accountList = users.map(u => {
        const own = keyList.filter(k => k.owner === u.name);
        const isOnline = own.some(k => k.lastUsedAt && (!k.revoked) && (Date.parse(k.lastUsedAt) || 0) >= onlineSince);
        return { name: u.name, role: u.role, credits: u.credits, totalCredits: u.totalCredits, usedCredits: u.usedCredits,
          keyCount: own.length, activeKeyCount: own.filter(k => !k.revoked && k.enabled !== false).length,
          connected: isOnline, keys: own.length,
          requests: own.reduce((a, k) => a + k.requests, 0), inputTokens: own.reduce((a, k) => a + k.inputTokens, 0),
          outputTokens: own.reduce((a, k) => a + k.outputTokens, 0), credit: Math.round(own.reduce((a, k) => a + k.credit, 0) * 10000) / 10000 };
      });
      return sendJson(res, 200, { accounts: accountList, keys: keyList,
        onlineAccountCount: accountList.filter(a => a.connected).length,
        totalAccountCount: accountList.length, totalKeyCount: keyList.length,
        activeKeyCount: keyList.filter(k => !k.revoked && k.enabled !== false).length });
    } catch (e) { return sendJson(res, 500, { error: String(e?.message || e) }); }
  }

  // 用户管理：超级管理员可管理普通管理员与普通用户；普通管理员仅可管理普通用户
  if (p === '/api/users' && req.method === 'GET') {
    if (!needAdmin('users.list')) return sendJson(res, 403, { error: '需要管理员权限' });
    let data = auth.listUsers();
    if (!isSuper) data = data.filter(u => u.role !== 'superadmin');
    return sendJson(res, 200, { data, authSettings: auth.getAuthSettings(), actorRole: role });
  }
  if (p === '/api/users' && req.method === 'POST') {
    if (!needAdmin('users.create')) return sendJson(res, 403, { error: '需要管理员权限' });
    const body = await readBody(req);
    try {
      if (role !== 'superadmin' && body.role === 'superadmin') throw new Error('只有超级管理员可以创建超级管理员');
      const user = auth.createUser({ name: body.name ?? body.user, pass: body.pass ?? body.password, role: body.role || 'user', credits: Number(body.credits ?? body.initialCredits ?? 0) || 0, allowWebLogin: body.allowWebLogin });
      auth.audit({ actor: id.actor, kind: 'admin', action: 'users.create', ok: true, ip: clientIp(req), detail: user.user });
      return sendJson(res, 200, { ok: true, user });
    } catch (error) { return sendJson(res, 400, { error: String(error?.message || error) }); }
  }
  if (p === '/api/auth/settings' && req.method === 'PATCH') {
    if (!needAdmin('auth.settings')) return sendJson(res, 403, { error: '需要管理员权限' });
    const body = await readBody(req);
    return sendJson(res, 200, { ok: true, authSettings: auth.updateAuthSettings(body) });
  }
  let userMatch = p.match(/^\/api\/users\/([^/]+)$/);
  if (userMatch) {
    if (!needAdmin('users.' + req.method.toLowerCase())) return sendJson(res, 403, { error: '需要管理员权限' });
    const uname = decodeURIComponent(userMatch[1]);
    const target = auth.getUser(uname);
    if (!target) return sendJson(res, 404, { error: '用户不存在' });
    const targetRole = auth.normalizeRole(target.role);
    const allowed = isSuper ? true : targetRole !== 'superadmin';
    if (!allowed) return sendJson(res, 403, { error: '无权管理该角色账号' });
    if (req.method === 'PATCH') {
      const body = await readBody(req);
      if (!isSuper && body.role === 'superadmin') return sendJson(res, 403, { error: '普通管理员不能设置超级管理员角色' });
      try { const user = auth.updateUser(uname, body); auth.audit({ actor: id.actor, kind: 'admin', action: 'users.update', ok: true, ip: clientIp(req), detail: uname }); return sendJson(res, 200, { ok: true, user }); }
      catch (error) { return sendJson(res, 400, { error: String(error?.message || error) }); }
    }
    if (req.method === 'DELETE') {
      if (uname === id.actor) return sendJson(res, 400, { error: '不能删除当前登录账号' });
      try { auth.deleteUser(uname); auth.audit({ actor: id.actor, kind: 'admin', action: 'users.delete', ok: true, ip: clientIp(req), detail: uname }); return sendJson(res, 200, { ok: true }); }
      catch (error) { return sendJson(res, 400, { error: String(error?.message || error) }); }
    }
  }

  // 管理接口仅管理员可访问（普通用户只能用网关中转与查看自己）
  if (!isAdmin && (p.startsWith('/api/platform/') || p === '/api/dashboard' || p === '/api/query' || p === '/api/accounts' || p === '/api/balances' || p === '/api/credentials' || p === '/api/audit' || p === '/api/keys' || p.startsWith('/api/keys/') || p === '/api/poll/status' || p === '/api/poll/history' || p === '/api/poll/now' || p === '/api/expiring' || p === '/api/credits/detail')) {
    return sendJson(res, 403, { error: '需要管理员权限' });
  }

  if (p.startsWith('/api/platform/')) {
    const handled = await handlePlatformApi({
      req, res, url, platform,
      body: () => readBody(req),
      canWrite: () => needWrite(p),
      actor: id.actor,
      audit: Object.assign((action, detail, ok = true) => auth.audit({ actor: id.actor, kind: id.kind, action, detail, ok, ip: clientIp(req) }), { read: auth.readAudit }),
    });
    if (handled) return;
  }

  if (p === '/api/query') {
    const g = url.searchParams;
    const data = store.query({
      group: g.get('group') || 'day',
      platform: g.get('platform') || undefined,
      account: g.get('account') || undefined,
      model: g.get('model') || undefined,
      from: g.get('from') || undefined,
      to: g.get('to') || undefined,
      limit: Number(g.get('limit') || 5000),
    });
    auth.audit({ actor: id.actor, kind: id.kind, action: 'query', ok: true, ip: clientIp(req),
      detail: `group=${g.get('group')}` });
    return sendJson(res, 200, { data });
  }
  if (p === '/api/balances') return sendJson(res, 200, { data: store.latestBalances() });
  // 积分消耗明细（专用表 credits_detail）：?platform=&accountId=&month=YYYY-MM&from=&to=&limit=
  if (p === '/api/credits/detail') {
    const g = url.searchParams;
    return sendJson(res, 200, store.queryCreditsDetail({
      platform: g.get('platform') || undefined,
      accountId: g.get('accountId') || undefined,
      month: g.get('month') || undefined,
      from: g.get('from') || undefined,
      to: g.get('to') || undefined,
      limit: Number(g.get('limit') || 500),
    }));
  }

  // 今日看板：一次返回首页所需的全部汇总（避免前端多次往返）
  if (p === '/api/dashboard') {
    const cstDate = ms => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const today = cstDate(Date.now());
    const yday = cstDate(Date.now() - 86400000);
    const q = (date, extra = {}) => store.query({ group: 'day', from: date, to: date, ...extra });
    const dayRows = q(today);
    const total = dayRows.reduce((a, b) => a + (b.credit || 0), 0);
    const calls = dayRows.reduce((a, b) => a + (b.calls || 0), 0);
    const yRows = q(yday);
    const yTotal = yRows.reduce((a, b) => a + (b.credit || 0), 0);
    const yCalls = yRows.reduce((a, b) => a + (b.calls || 0), 0);

    const byPlatform = [];
    for (const plat of ['WorkBuddy', 'Trae', 'MiniMax']) {
      const rows = q(today, { platform: plat });
      byPlatform.push({
        platform: plat,
        credit: rows.reduce((a, b) => a + (b.credit || 0), 0),
        calls: rows.reduce((a, b) => a + (b.calls || 0), 0),
      });
    }
    const HOUR_EXCLUDE = [];
    const byHour = store.query({ group: 'hour', from: today, to: today, limit: 48, excludePlatforms: HOUR_EXCLUDE })
      .map(r => ({ hour: parseInt(String(r.key).split(' ').pop(), 10),
                    credit: r.credit, calls: r.calls }))
      .sort((a, b) => a.hour - b.hour);
    // 滚动近 24 小时（跨天连续，按真实时间戳切整点桶）。
    // 与 byHourPlatform 的「今日 0 点起算」不同，这里是「此刻往前 24 小时」。
    const rolling24h = store.rollingHours({ hours: 24, now: Date.now() });
    const rolling24hHalfHours = store.rollingHalfHours({ hours: 24, now: Date.now() });
    const rolling24hMinutes = store.rollingMinutes({ hours: 24, now: Date.now() });
    const rolling24hTotal = Math.round(
      rolling24h.reduce((a, b) => a + b.credit, 0) * 100) / 100;

    // 今日时段分布按平台拆分：每个小时给 WorkBuddy/Trae 各自的消耗。
    const byHourPlatform = store.query({ group: 'hourPlatform', from: today, to: today, limit: 24 * 8, excludePlatforms: HOUR_EXCLUDE })
      .map(r => {
        const parts = String(r.key).split(' ');
        const tail = (parts.pop() || '').split('/');
        return { hour: parseInt(tail[0], 10), platform: tail.slice(1).join('/') || parts.join(' '), credit: r.credit };
      })
      .filter(r => Number.isFinite(r.hour))
      .sort((a, b) => a.hour - b.hour);
    // 分钟级明细：悬停 30 分钟区间时，列出该区间内每个有消耗的具体时刻。
    const byMinutePlatform = store.query({ group: 'minutePlatform', from: today, to: today, limit: 24 * 60 * 8, excludePlatforms: HOUR_EXCLUDE })
      .map(r => {
        const tail = (String(r.key).split(' ').pop() || '').split('/');
        const hm = (tail[0] || '').split(':');
        return {
          hour: parseInt(hm[0], 10),
          minute: parseInt(hm[1], 10),
          platform: tail.slice(1).join('/'),
          credit: r.credit,
          calls: r.calls,
        };
      })
      .filter(r => Number.isFinite(r.hour) && Number.isFinite(r.minute))
      .sort((a, b) => (a.hour - b.hour) || (a.minute - b.minute));

    // 30 分钟区间的明细：时段分布的最小分辨区间。
    // key 形如 '2026-12-11 14:30/Trae'
    const byHalfHourPlatform = store.query({ group: 'halfHourPlatform', from: today, to: today, limit: 48 * 8, excludePlatforms: HOUR_EXCLUDE })
      .map(r => {
        const tail = (String(r.key).split(' ').pop() || '').split('/');
        const hm = (tail[0] || '').split(':');
        return {
          hour: parseInt(hm[0], 10),
          half: parseInt(hm[1], 10) === 30 ? 1 : 0,   // 0 = 前半小时, 1 = 后半小时
          platform: tail.slice(1).join('/'),
          credit: r.credit,
          calls: r.calls,
        };
      })
      .filter(r => Number.isFinite(r.hour))
      .sort((a, b) => (a.hour - b.hour) || (a.half - b.half));
    const byModel = store.query({ group: 'model', from: today, to: today, limit: 8 });
    const byAccount = store.query({ group: 'account', from: today, to: today, limit: 30 });
    // 今日「按会话」消费排行：定位是哪个对话在花积分（prompt 列是平台侧记录的提问摘要）
    const topSessions = withSessionLabels(store.topSessions({ from: today, to: today, limit: 100000 })).slice(0, 12);

    // 近 N 天趋势序列（按天 × 平台），用于首页趋势看板
    const trendDays = Math.min(Number(url.searchParams.get('days') || 30), 90);
    // 发放明细按天聚合（额度开始时间归属）
    const gFrom = Date.now() - 90 * 86400000;
    const grantedRows = store.grantedBetween(gFrom, Date.now() + 86400000);
    const grantedByDay = new Map();
    for (const r of grantedRows) {
      const d = cstDate(r.granted_at_ms);
      const cur = grantedByDay.get(d) ?? { WorkBuddy: 0, Trae: 0, total: 0 };
      const v = Number(r.granted) || 0;
      cur[r.platform] = (cur[r.platform] || 0) + v;
      cur.total += v;
      grantedByDay.set(d, cur);
    }

    const trend = [];
    for (let i = trendDays - 1; i >= 0; i--) {
      const d = cstDate(Date.now() - i * 86400000);
      const rec = { date: d, total: 0, calls: 0, WorkBuddy: 0, Trae: 0,
                    granted: 0, gWorkBuddy: 0, gTrae: 0 };
      for (const plat of ['WorkBuddy', 'Trae', 'MiniMax']) {
        const rows = q(d, { platform: plat });
        rec[plat] = Math.round(rows.reduce((a, b) => a + (b.credit || 0), 0) * 100) / 100;
      }
      rec.total = Math.round((rec.WorkBuddy + rec.Trae) * 100) / 100;
      rec.calls = q(d).reduce((a, b) => a + (b.calls || 0), 0);
      const g = grantedByDay.get(d);
      if (g) {
        rec.gWorkBuddy = Math.round(g.WorkBuddy * 100) / 100;
        rec.gTrae = Math.round(g.Trae * 100) / 100;
        rec.granted = Math.round(g.total * 100) / 100;
      }
      trend.push(rec);
    }
    const activeDays = trend.filter(t => t.total > 0).length;
    const sumTrend = trend.reduce((a, b) => a + b.total, 0);
    const avg = activeDays ? sumTrend / activeDays : 0;
    const peak = trend.reduce((m, t) => (t.total > (m?.total ?? -1) ? t : m), null);

    // 今日 vs 昨日（分平台）
    const compare = [];
    for (const plat of ['WorkBuddy', 'Trae', 'MiniMax']) {
      const t = q(today, { platform: plat }).reduce((a, b) => a + (b.credit || 0), 0);
      const y = q(yday, { platform: plat }).reduce((a, b) => a + (b.credit || 0), 0);
      compare.push({ platform: plat,
        today: Math.round(t * 100) / 100,
        yesterday: Math.round(y * 100) / 100,
        diff: Math.round((t - y) * 100) / 100 });
    }

    // 到期计划：按到期日期聚合
    const lots = store.expirySchedule(90);
    const byDate = new Map();
    for (const l of lots) {
      const d = cstDate(l.expire_at_ms);
      const cur = byDate.get(d) ?? { date: d, amount: 0, count: 0, platforms: {} };
      cur.amount += Number(l.amount) || 0;
      cur.count += 1;
      cur.platforms[l.platform] = (cur.platforms[l.platform] || 0) + (Number(l.amount) || 0);
      byDate.set(d, cur);
    }
    const expiry = [...byDate.values()]
      .map(x => ({ ...x, amount: Math.round(x.amount * 100) / 100 }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const expiryTotal = Math.round(expiry.reduce((a, b) => a + b.amount, 0) * 100) / 100;

    // ---- 额度获取（发放）统计 ----
    const dayStartMs = Date.parse(today + 'T00:00:00Z') - 8 * 3600 * 1000;
    const yStartMs = dayStartMs - 86400000;
    const todayGranted = store.grantedBetween(dayStartMs, dayStartMs + 86400000);
    const yGranted = store.grantedBetween(yStartMs, yStartMs + 86400000);
    const sumBy = (rows, key) => {
      const m = {};
      for (const r of rows) m[r[key]] = (m[r[key]] || 0) + (Number(r.granted) || 0);
      return m;
    };
    const gToday = sumBy(todayGranted, 'platform');
    const gYest = sumBy(yGranted, 'platform');
    const acquire = [];
    for (const plat of ['WorkBuddy', 'Trae', 'MiniMax']) {
      const g = Math.round((gToday[plat] || 0) * 100) / 100;
      const gy = Math.round((gYest[plat] || 0) * 100) / 100;
      const used = Math.round((byPlatform.find(x => x.platform === plat)?.credit || 0) * 100) / 100;
      const usedY = Math.round((compare.find(x => x.platform === plat)?.yesterday || 0) * 100) / 100;
      acquire.push({ platform: plat, granted: g, grantedYesterday: gy,
        consumed: used, consumedYesterday: usedY });
    }
    const grantedTotal = Math.round(acquire.reduce((a, b) => a + b.granted, 0) * 100) / 100;

    const balances = store.latestBalances();
    const balanceTotal = balances.reduce((a, b) => a + (Number(b.balance) || 0), 0);
    const balanceByPlatform = {};
    for (const b of balances) {
      balanceByPlatform[b.platform] = Math.round(
        ((balanceByPlatform[b.platform] || 0) + (Number(b.balance) || 0)) * 100) / 100;
    }
    const balanceByAccount = balances
      .map(b => ({ platform: b.platform, account: b.account, balance: Math.round((Number(b.balance) || 0) * 100) / 100 }))
      .sort((a, b) => b.balance - a.balance);

    // ---- 等效能力（会员口径换算，系数全部来自受控实测）----
    // 余额区要回答的是「这个平台还剩多少等效能力」，
    // 而不是「按日均消耗还能用几天」——用户是多平台接力跑的，
    // 单平台的日均消耗不构成任何承诺。
    // 这里给出：剩余积分 → 折合 DeepSeek 官方等值（元） + 折合可交付 token。
    const equivalent = coeffs.equivalentView(balanceByPlatform);
    // ---- 近 30 天（720 小时）滚动窗口 ----
    // 日均 = 窗口内总消耗 ÷ 窗口内该平台的「活跃天数」（当天有消耗的天数）：
    // 服务上线不足 30 天时若直接除以 30 会严重低估消耗速度。窗口随时间滑动，每小时都有新数据进入。
    const winDays = trend.length;                       // 窗口日历天数（默认 30）
    const winActive = trend.filter(t => t.total > 0).length;
    const burnWin = trend.reduce((a, b) => a + b.total, 0);
    const dailyBurn = winActive ? burnWin / winActive : 0;
    const runwayDays = dailyBurn > 0 ? Math.round(balanceTotal / dailyBurn) : null;

    // ---- 分平台：同一 30 天窗口内各自活跃天数的日均 ----
    const PLATS = ['WorkBuddy', 'Trae'];
    const perPlatform = {};
    for (const plat of PLATS) {
      const bal = balanceByPlatform[plat] || 0;
      const burn = trend.reduce((a, b) => a + (b[plat] || 0), 0);
      const active = trend.filter(t => (t[plat] || 0) > 0).length;
      const daily = active ? burn / active : 0;
      perPlatform[plat] = {
        balance: Math.round(bal * 100) / 100,
        dailyBurn: Math.round(daily * 100) / 100,
        runwayDays: daily > 0 ? Math.round(bal / daily) : null,
        activeDays: active,
        windowDays: winDays,
      };
    }
    // 效率系数 + 等效 token（供趋势参考，明确标注口径局限）
    const eff = loadEfficiency();
    const efficiency = eff ? {
      generatedAt: eff.generatedAt,
      note: eff.note,
      platforms: Object.fromEntries(PLATS.map(p => {
        const c = eff.platforms[p];
        if (!c) return [p, null];
        const pp = perPlatform[p];
        return [p, {
          creditPerMillionTokens: c.credit_per_million_tokens,
          tokensPerCredit: c.tokens_per_credit,
          reliable: c.reliable,
          samples: c.days,
          models: c.models,
          // 等效：把该平台余额与日均消耗都折算成「百万 token」
          balanceEquivMTokens: c.credit_per_million_tokens > 0
            ? Math.round(pp.balance / c.credit_per_million_tokens * 100) / 100 : null,
          dailyBurnEquivMTokens: c.credit_per_million_tokens > 0
            ? Math.round(pp.dailyBurn / c.credit_per_million_tokens * 100) / 100 : null,
        }];
      })),
    } : null;

    // ---- 720 小时滚动窗口实测系数（直接聚合，不用逐日中位数）----
    // 消耗侧 = usage.credit 毛消耗：WorkBuddy/Trae 是官方账单付费行；
    //   发放/签到从不进入 credit，只走 granted_lots（新积分不参与系数）。
    // token 侧 = token-hourly.json（各主机 session 日志按小时聚合）。
    // 窗口 = [max(now−720h, 最早消耗小时, 最早token小时), now]：
    //   数据不足 720 小时按实际跨度算，攒满后自动固定为 720 小时。
    // 计费口径按 analyze_efficiency.py 的逐日 CV 判定固化：
    //   Trae/WorkBuddy 计缓存读取（WorkBuddy B 口径 CV 0.24 最优；Trae 实测 cache=0，A≡B）。
    const th = loadTokenHourly();
    const winRates = {};
    let winInfo = { windowHours: 0, start: null, source: 'none', generatedAt: th?.generatedAt || null };
    if (th) {
      let t0 = Infinity;
      for (const k of Object.keys(th.hours)) {
        const p = k.split('|'); // 平台|YYYY-MM-DD|小时
        const ms = Date.parse(`${p[1]}T${String(p[2]).padStart(2, '0')}:00:00+08:00`);
        if (Number.isFinite(ms) && ms < t0) t0 = ms;
      }
      let start = Date.now() - 720 * 3600 * 1000;
      const fc = store.firstCreditHour();
      if (fc) {
        const fms = Date.parse(`${fc.date}T${String(fc.hour).padStart(2, '0')}:00:00+08:00`);
        if (Number.isFinite(fms)) start = Math.max(start, fms);
      }
      if (Number.isFinite(t0)) start = Math.max(start, t0);
      const startDate = cstDate(start);
      const startHour = new Date(start + 8 * 3600 * 1000).getUTCHours();
      const creditBy = {};
      for (const r of store.creditWindowTotals(startDate, startHour)) {
        creditBy[r.platform] = Number(r.credit) || 0;
      }
      const tokBy = {};
      for (const [k, v] of Object.entries(th.hours)) {
        const p = k.split('|');
        if (p[1] < startDate || (p[1] === startDate && Number(p[2]) < startHour)) continue;
        const a = tokBy[p[0]] || (tokBy[p[0]] = { c: 0, i: 0, o: 0, k: 0 });
        a.c += Number(v[0]) || 0; a.i += Number(v[1]) || 0;
        a.o += Number(v[2]) || 0; a.k += Number(v[3]) || 0;
      }
      winInfo = {
        windowHours: Math.max(1, Math.round((Date.now() - start) / 3600000)),
        start: `${startDate} ${String(startHour).padStart(2, '0')}:00`,
        source: 'token-hourly',
        hosts: th.hosts || {},
      };
      for (const plat of PLATS) {
        const cr = creditBy[plat] || 0;
        const t = tokBy[plat];
        if (!(cr > 0.01) || !t) continue;
        const withCache = true;
        const billable = t.i + t.o + (withCache ? t.k : 0);
        if (!(billable > 0)) continue;
        winRates[plat] = {
          creditPerMillionTokens: Math.round(cr / (billable / 1e6) * 100) / 100,
          inPerCredit: Math.round((t.i + (withCache ? t.k : 0)) / cr),
          outPerCredit: Math.round(t.o / cr),
          credit: Math.round(cr * 100) / 100,
          tokens: billable,
          calls: t.c,
        };
      }
    }

    // ---- 加权等效（用户要求的统合口径）----
    // 各平台积分不等值，不能直接相加；按各自单价折算成「百万 token 等效」后合并：
    //   等效余额 = Σ(平台余额 ÷ 平台单价)
    //   等效日均 = Σ(平台日均消耗 ÷ 平台单价)
    //   加权可用天数 = 等效余额 ÷ 等效日均
    // 单价优先用上面的 720h 窗口直接聚合值；窗口缺 token 数据时
    // 才退回旧系数文件（efficiency.json），并标注来源。
    let wBal = 0, wBurn = 0;
    const wMissing = [];
    const wRates = {};
    for (const plat of PLATS) {
      let rate = winRates[plat] && winRates[plat].creditPerMillionTokens;
      let source = 'window' + (winInfo.windowHours || '') + 'h';
      if (!(rate > 0)) {
        const c = eff && eff.platforms && eff.platforms[plat];
        if (c && Number(c.credit_per_million_tokens) > 0) {
          rate = Number(c.credit_per_million_tokens);
          source = 'efficiency.json(旧系数兜底)';
        }
      }
      if (!(rate > 0)) { wMissing.push(plat); continue; }
      wRates[plat] = Object.assign({ rate, source }, winRates[plat] || {});
      wBal += perPlatform[plat].balance / rate;
      wBurn += perPlatform[plat].dailyBurn / rate;
    }
    const weighted = {
      balanceEquivMTokens: Math.round(wBal * 100) / 100,
      dailyBurnEquivMTokens: Math.round(wBurn * 100) / 100,
      runwayDays: wBurn > 0 ? Math.round(wBal / wBurn) : null,
      missingRate: wMissing,
      window: winInfo,
      rates: wRates,
    };

    // 「即将到期」口径与明细表一致：统计 7 天内到期、且仍有剩余额度的积分包（按包计数与合计），
    // 不按账号的 nearest_expiry_ms 计数（后者会被已用光的包/无额度上限的包误触发）。
    const expiring = store.expiringLots(7);
    const expiringSoonAmount = Math.round(expiring.reduce((a, b) => a + (Number(b.amount) || 0), 0) * 100) / 100;
    return sendJson(res, 200, {
      date: today,
      total: Math.round(total * 100) / 100,
      calls,
      yesterday: { total: Math.round(yTotal * 100) / 100, calls: yCalls },
      byPlatform, byHour, byHourPlatform, byHalfHourPlatform, byMinutePlatform, byModel, byAccount, compare, topSessions,
      rolling24h, rolling24hTotal, rolling24hHalfHours, rolling24hMinutes,
      acquire, grantedTotal,
      balanceByPlatform, balanceByAccount, runwayDays, dailyBurn,
      perPlatform, efficiency, weighted, equivalent,
      expiry, expiryTotal, expiryCount: lots.length,
      trend, trendDays, activeDays,
      avgPerActiveDay: Math.round(avg * 100) / 100,
      peakDay: peak ? { date: peak.date, total: peak.total } : null,
      balanceTotal: Math.round(balanceTotal * 100) / 100,
      accountCount: balances.length,
      expiringSoon: expiring.length,
      expiringSoonAmount,
      expiringSoonLots: expiring,
      lastPoll,
    });
  }

  if (p === '/api/expiring') return sendJson(res, 200, { data: store.expiring(Number(url.searchParams.get('days') || 30)) });
  if (p === '/api/poll/status') return sendJson(res, 200, { polling, lastPoll, intervalMs: POLL_MS, days: DAYS });
  if (p === '/api/poll/history') return sendJson(res, 200, { data: store.pollHistory() });
  if (p === '/api/accounts') {
    const accounts = new Map();
    for (const b of store.latestBalances()) {
      accounts.set(`${b.platform}/${b.account}`, {
        platform: b.platform, account: b.account, accountId: b.account_id,
        balance: b.balance, expiry: b.nearest_expiry_ms, status: b.status });
    }
    return sendJson(res, 200, { data: [...accounts.values()] });
  }

  // 手动触发凭据刷新（写权限）
  if (p === '/api/credentials/refresh' && req.method === 'POST') {
    if (!needWrite('credentials.refresh')) return sendJson(res, 403, { error: '需要 write 权限' });
    const r = await refreshAllCredentials();
    auth.audit({ actor: id.actor, kind: id.kind, action: 'credentials.refresh', ok: true,
      ip: clientIp(req), detail: `${r.results.filter(x => x.ok).length}/${r.results.length}` });
    return sendJson(res, 200, r);
  }

  // 凭据到期概览：哪些账号快过期了
  if (p === '/api/credentials/expiry') {
    const now = Date.now();
    const rows = [];
    for (const c of creds.listCredentials()) {
      if (!c.expiresAtMs) continue;
      const ms = Number(c.expiresAtMs);
      const at = ms < 1e12 ? ms * 1000 : ms;   // 兼容秒/毫秒
      rows.push({ platform: c.platform, account: c.account, expiresAt: at,
        remainingHours: Math.round((at - now) / 3600000 * 10) / 10,
        expired: at < now });
    }
    rows.sort((a, b) => a.expiresAt - b.expiresAt);
    return sendJson(res, 200, { data: rows, autoRefreshAheadMin: 30 });
  }

  // 凭据
  if (p === '/api/credentials') return sendJson(res, 200, { data: creds.listCredentials() });
  if (p === '/api/credentials/verify' && req.method === 'POST') {
    if (!needWrite('credentials.verify')) return sendJson(res, 403, { error: '需要 write 权限' });
    const body = await readBody(req);
    const r = await creds.verifyCredential(body.platform, body);
    auth.audit({ actor: id.actor, kind: id.kind, action: 'credentials.verify', ok: r.ok, ip: clientIp(req),
      detail: `${body.platform}` });
    return sendJson(res, 200, r);
  }
  if (p === '/api/credentials/update' && req.method === 'POST') {
    if (!needWrite('credentials.update')) return sendJson(res, 403, { error: '需要 write 权限' });
    const body = await readBody(req);
    let r;
    if (body.platform === 'WorkBuddy') r = creds.updateWorkBuddyCredential(body);
    else if (body.platform === 'Trae') r = creds.updateTraeCredential(body);
    else r = { ok: false, error: '不支持的平台' };
    auth.audit({ actor: id.actor, kind: id.kind, action: 'credentials.update', ok: !!r.ok, ip: clientIp(req),
      detail: `${body.platform}:${body.account || body.accountId || ''}` });
    return sendJson(res, r.ok ? 200 : 400, r);
  }

  // API Key 管理
  if (p === '/api/keys') {
    if (req.method === 'GET') return sendJson(res, 200, { data: auth.listApiKeys(id.kind === 'session' ? id.actor : undefined) });
    if (req.method === 'POST') {
      if (!needWrite('keys.create')) return sendJson(res, 403, { error: '需要 write 权限' });
      const body = await readBody(req);
      const created = auth.createApiKey({
        user: id.kind === 'session' ? id.actor : id.actor.split(':')[0],
        name: String(body.name || 'key').slice(0, 60),
        scopes: Array.isArray(body.scopes) && body.scopes.length ? body.scopes : ['read'],
      });
      auth.audit({ actor: id.actor, kind: id.kind, action: 'keys.create', ok: true, ip: clientIp(req),
        detail: created.id });
      return sendJson(res, 200, created);
    }
  }
  if (p.startsWith('/api/keys/') && p.endsWith('/restore') && req.method === 'POST') {
    if (!needWrite('keys.restore')) return sendJson(res, 403, { error: '需要 write 权限' });
    const keyId = p.split('/').slice(-2)[0];
    const ok = auth.restoreApiKey(keyId);
    auth.audit({ actor: id.actor, kind: id.kind, action: 'keys.restore', ok, ip: clientIp(req), detail: keyId });
    return sendJson(res, ok ? 200 : 404, { ok });
  }
  if (p.startsWith('/api/keys/') && p.endsWith('/permanent') && req.method === 'DELETE') {
    if (!needWrite('keys.delete')) return sendJson(res, 403, { error: '需要 write 权限' });
    const keyId = p.split('/').slice(-2)[0];
    const ok = auth.deleteApiKey(keyId);
    auth.audit({ actor: id.actor, kind: id.kind, action: 'keys.delete', ok, ip: clientIp(req), detail: keyId });
    return sendJson(res, ok ? 200 : 404, { ok });
  }
  if (p.startsWith('/api/keys/') && req.method === 'DELETE') {
    if (!needWrite('keys.revoke')) return sendJson(res, 403, { error: '需要 write 权限' });
    const keyId = p.split('/').pop();
    const ok = auth.revokeApiKey(keyId);
    auth.audit({ actor: id.actor, kind: id.kind, action: 'keys.revoke', ok, ip: clientIp(req), detail: keyId });
    return sendJson(res, ok ? 200 : 404, { ok });
  }

  // 审计
  if (p === '/api/audit') return sendJson(res, 200, { data: auth.readAudit(Number(url.searchParams.get('limit') || 100)) });

  // 手动触发轮询（写权限）
  if (p === '/api/poll/now' && req.method === 'POST') {
    if (!needWrite('poll.now')) return sendJson(res, 403, { error: '需要 write 权限' });
    const r = await pollOnce();
    auth.audit({ actor: id.actor, kind: id.kind, action: 'poll.now', ok: !r.error, ip: clientIp(req) });
    return sendJson(res, 200, r);
  }

  return sendJson(res, 404, { error: 'not found' });
}

// ---------- MCP（基于 SSE 的 JSON-RPC 服务） ----------
const sseClients = new Set();

function mcpTools() {
  return [
    { name: 'query_credits', description: '按天/小时/周/月/会话/模型/账号查询积分消耗',
      inputSchema: { type: 'object', properties: {
        group: { type: 'string', enum: ['day', 'hour', 'week', 'month', 'session', 'model', 'account'] },
        platform: { type: 'string' }, account: { type: 'string' }, model: { type: 'string' },
        from: { type: 'string' }, to: { type: 'string' }, limit: { type: 'integer' },
      } } },
    { name: 'get_balances', description: '查询各平台各账号当前积分余额',
      inputSchema: { type: 'object', properties: {} } },
    { name: 'get_expiring', description: '查询即将到期的积分',
      inputSchema: { type: 'object', properties: { days: { type: 'integer' } } } },
    { name: 'get_poll_status', description: '查询轮询状态与配置',
      inputSchema: { type: 'object', properties: {} } },
    { name: 'list_credentials', description: '列出各平台账号凭据状态（脱敏，含过期时间）',
      inputSchema: { type: 'object', properties: {} } },
    { name: 'update_credential', description: '更新某账号的凭据（签到方式变更/token 刷新后写回）',
      inputSchema: { type: 'object', required: ['platform', 'accessToken'], properties: {
        platform: { type: 'string', enum: ['WorkBuddy', 'Trae'] },
        account: { type: 'string' }, accountId: { type: 'string' },
        accessToken: { type: 'string' }, refreshToken: { type: 'string' },
        expiresAtMs: { type: 'number' },
      } } },
  ];
}

function callTool(name, args = {}, identity) {
  switch (name) {
    case 'query_credits': return { data: store.query({
      group: args.group || 'day', platform: args.platform, account: args.account,
      model: args.model, from: args.from, to: args.to, limit: args.limit || 5000,
    }) };
    case 'get_balances': return { data: store.latestBalances() };
    case 'get_expiring': return { data: store.expiring(args.days || 30) };
    case 'get_poll_status': return { polling, lastPoll, intervalMs: POLL_MS, days: DAYS };
    case 'list_credentials': return { data: creds.listCredentials() };
    case 'update_credential': {
      if (!identity.scopes.includes('write')) return { error: '需要 write 权限' };
      let r;
      if (args.platform === 'WorkBuddy') r = creds.updateWorkBuddyCredential(args);
      else if (args.platform === 'Trae') r = creds.updateTraeCredential(args);
      else r = { ok: false, error: '不支持的平台' };
      auth.audit({ actor: identity.actor, kind: identity.kind, action: 'update_credential',
        ok: !!r.ok, detail: `${args.platform}` });
      return r;
    }
    default: return { error: `unknown tool ${name}` };
  }
}

async function handleMcp(req, res, url) {
  // SSE 入口：需要鉴权（API Key 走 Authorization 头，或 ?key= 查询参数以便 EventSource 使用）
  const keyParam = url.searchParams.get('key');
  const identity = identify(req) || (keyParam ? (() => {
    const k = auth.verifyApiKey(keyParam);
    return k ? { actor: `${k.user}:${k.name}`, scopes: k.scopes, kind: 'apikey' } : null;
  })() : null);
  if (!identity) {
    auth.audit({ actor: '(匿名)', kind: 'mcp', action: url.pathname, ok: false, ip: clientIp(req) });
    return sendJson(res, 401, { error: '未授权：请提供 API Key' });
  }

  if (url.pathname === '/mcp/sse') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache',
      Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*',
    });
    const id = Math.random().toString(36).slice(2, 10);
    res.write(`event: endpoint\ndata: /mcp/message?sessionId=${id}\n\n`);
    sseClients.add(res);
    const hb = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { clearInterval(hb); sseClients.delete(res); });
    auth.audit({ actor: identity.actor, kind: identity.kind, action: 'mcp.sse', ok: true, ip: clientIp(req) });
    return;
  }
  if (url.pathname === '/mcp/message' && req.method === 'POST') {
    const msg = await readBody(req);
    let out;
    if (msg.method === 'initialize') {
      out = { jsonrpc: '2.0', id: msg.id, result: {
        protocolVersion: '2024-11-05', capabilities: { tools: {} },
        serverInfo: { name: 'credit-mcp', version: '2.0.0' },
      } };
    } else if (msg.method === 'tools/list') {
      out = { jsonrpc: '2.0', id: msg.id, result: { tools: mcpTools() } };
    } else if (msg.method === 'tools/call') {
      const r = callTool(msg.params?.name, msg.params?.arguments || {}, identity);
      out = { jsonrpc: '2.0', id: msg.id, result: {
        content: [{ type: 'text', text: JSON.stringify(r, null, 2) }],
      } };
    } else if (msg.method === 'ping') {
      out = { jsonrpc: '2.0', id: msg.id, result: {} };
    } else {
      out = { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } };
    }
    return sendJson(res, 200, out);
  }
  return sendJson(res, 404, { error: 'not found' });
}

// ---------- HTTP 服务 ----------
const ALLOWED_ORIGINS = String(process.env.CORS_ORIGINS || process.env.FRONTEND_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
function applyCors(req, res) {
  const origin = String(req.headers.origin || '');
  if (!origin) return;
  if (ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, accept, x-api-key, anthropic-version');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  }
}
const server = http.createServer(async (req, res) => {
  applyCors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    // OpenAI 兼容路径：/v1/* 为标准，同时允许不带 /v1 的根路径别名（Base URL 直接填 http://host:18080 即可）
    if (url.pathname.startsWith('/v1/')) return await platform.handleRelay(req, res, null, url.pathname + url.search);
    const rootRelayPaths = ['/models', '/chat/completions', '/responses', '/messages', '/messages/count_tokens', '/search', '/web_search', '/audio/speech', '/audio/transcriptions'];
    if (rootRelayPaths.includes(url.pathname)) {
      return await platform.handleRelay(req, res, null, '/v1' + url.pathname + url.search);
    }
    const uiModule = url.pathname.match(/^\/api\/ui\/plugins\/([a-zA-Z0-9_-]+)\/module$/);
    if (uiModule && req.method === 'GET') {
      const file = pluginManager.uiModulePath(uiModule[1]);
      try { const src = fs.readFileSync(file, 'utf8'); res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }); return res.end(src); }
      catch { return sendJson(res, 404, { error: 'UI 插件模块不存在' }); }
    }
    const pluginHandler = pluginRoutes.get(`${req.method} ${url.pathname}`);
    if (pluginHandler) {
      const pid = String(url.pathname.split('/').pop() || '');
      if (pid !== 'framework-status' && pid !== 'provider-registry' && pid !== 'monitor' && pid !== 'analytics' && pid !== 'user-management' && pid !== 'relay') {
        const ident = identify(req, url);
        if (!ident || !['admin', 'superadmin'].includes(auth.normalizeRole(ident.role))) return sendJson(res, 403, { error: '需要管理员权限' });
      }
      const body = req.method === 'GET' ? {} : await readBody(req);
      return sendJson(res, 200, await pluginHandler({ req, url, body }));
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (url.pathname.startsWith('/mcp/')) return await handleMcp(req, res, url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      // 3100 只提供 API / 网关；控制台页面统一由 credit-frontend（18080）提供
      const ui = process.env.FRONTEND_ORIGIN || '/';
      res.writeHead(302, { Location: ui, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (url.pathname === '/health') return sendJson(res, 200, { ok: true, lastPoll, errors: lastErrors.length, platform: platform.getStats() });
    // 任务插件路由（manifest routes 声明的路径，如 /demo/v1/jobs）
    try {
      const hit = taskPlugins.match(req.method, url.pathname);
      if (hit) {
        let b = {};
        if (req.method !== 'GET' && req.method !== 'HEAD') b = await readBody(req);
        const out = await taskPlugins.execute(req.method, url.pathname, b);
        return sendJson(res, out?.ok === false ? 400 : 200, out || { error: '插件未返回结果' });
      }
    } catch (pe) { return sendJson(res, 500, { error: '任务插件执行失败: ' + String(pe?.message || pe).slice(0, 160) }); }
    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    sendJson(res, 500, { error: String(e) });
  }
});

try { platform.assignOwnerlessKeys(ADMIN_USER); } catch { /* ignore */ }
// 认证安全与多数据库兼容组件
const cache = new CacheStore(process.env.REDIS_URL || '');
const rbac = new Rbac(String(process.env.RBAC_POLICY_FILE || path.join(DATA, 'rbac.json')));
const altDb = process.env.DB_DRIVER && process.env.DB_DRIVER !== 'sqlite'
  ? await new Db({ driver: process.env.DB_DRIVER, sqlitePath: path.join(DATA, 'platform.sqlite') }).init().then(d => d.migrate().then(() => d)).catch(e => { console.error('[db] 多数据库初始化失败', String(e?.message || e).slice(0, 120)); return null; })
  : null;
const taskPlugins = new TaskPluginRuntime();
await loadBackendPlugins();


server.listen(PORT, '0.0.0.0', () => {
  console.log(`credit-mcp v2 listening on :${PORT} (poll every ${POLL_MS / 60000} min, days=${DAYS})`);
});
