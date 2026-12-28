// 积分查询 MCP 服务
// - 定时并发采集（账号级并发 + SQLite WAL 批量写）
// - REST API：按天/小时/周/月/会话/模型查询、余额与到期
// - MCP (SSE + JSON-RPC)：暴露查询工具给 DSH/Claude
// - Web 管理界面：用户名密码登录 + 移动端自适应
// - 鉴权：用户名密码登录（PBKDF2 存储）+ API Key（可吊销、可设权限）+ 调用审计 + 限流
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { Store } from './lib/store.js';
import { collectAll } from './lib/collectors.js';
import { uiHtml } from './lib/webui.js';
import { consoleHtml } from './lib/console.js';
import { PlatformService } from './lib/platform.js';
import { handlePlatformApi } from './lib/platform-api.js';
import { checkinAccount } from './lib/checkins.js';
import * as auth from './lib/auth.js';
import * as creds from './lib/credentials.js';
import { refreshAllCredentials, prepareCredentials, syncCredentialsFromHost } from './lib/refresh.js';
import * as coeffs from './lib/coefficients.js';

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
    // MiniMax 的调用次数统计行（官方无逐次调用记录，由 DSH 会话日志统计）
    let display = m || r.account || r.platform;
    if (typeof r.session === 'string' && r.session.startsWith('dsh-mm-calls-')) {
      display = 'MiniMax DSH 调用统计';
    }
    let e = g.get(display);
    if (!e) {
      e = { platform: r.platform, display, account: r.account,
            credit: 0, calls: 0, first_ts: r.first_ts, last_ts: r.last_ts,
            model: r.model, prompt: r.prompt, sessions: 0 };
      g.set(display, e);
    }
    e.credit += Number(r.credit) || 0;
    e.calls += Number(r.calls) || 0;
    e.sessions += 1;
    if (r.first_ts < e.first_ts) e.first_ts = r.first_ts;
    if (r.last_ts > e.last_ts) { e.last_ts = r.last_ts; e.model = r.model; }
  }
  return [...g.values()]
    .map(e => ({ ...e, credit: Math.round(e.credit * 100) / 100 }))
    .sort((a, b) => b.credit - a.credit);
}
import { startDeviceLogin, pollDeviceLogin } from './lib/login.js';

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 3100);
const ADMIN_USER = process.env.ADMIN_USER || 'fireabyss';
const ADMIN_PASS = process.env.ADMIN_PASS || 'change-me-please';
const POLL_MS = Number(process.env.POLL_MS || 600000);   // 默认 10 分钟
const DAYS = Number(process.env.DAYS || 30);
const CRED_DIR = process.env.CRED_DIR || '/app/credentials';

fs.mkdirSync(DATA, { recursive: true });
auth.seedUser(ADMIN_USER, ADMIN_PASS);

const store = new Store(path.join(DATA, 'usage.sqlite'));
const platform = new PlatformService({
  dataDir: DATA,
  credDir: CRED_DIR,
  credentials: creds,
  refreshAllCredentials,
  syncCredentialsFromHost,
  checkinHandler: checkinAccount,
  audit: (event) => auth.audit({ actor: 'platform', kind: 'platform', action: event.action, ok: event.ok, detail: event.detail }),
}).start();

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
    // 采集前准备凭据。
    // 2026-12-09 方案 D：默认「从本机只读同步」，绝不自行刷新——
    // MiniMax / Trae 的 refreshToken 一次性轮换，两处各自刷新会互相踢。
    // 只有显式设置 ALLOW_SELF_REFRESH=1 时才保留旧的自行刷新行为。
    try {
      refreshReport = await prepareCredentials();
      if (refreshReport.mode === 'synced') {
        const okN = refreshReport.results.filter(r => r.ok).length;
        console.log(`[sync] 从本机同步 ${okN}/${refreshReport.results.length} 个平台`);
      } else if (refreshReport.mode === 'self-refresh') {
        const n = refreshReport.results.length;
        const okN = refreshReport.results.filter(r => r.ok).length;
        console.log(`[refresh] 自刷新 ${okN}/${n} 成功，${refreshReport.elapsedMs}ms`);
      } else {
        console.log(`[creds] ${refreshReport.mode}：${refreshReport.note || ''}`);
      }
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
    store.writeBalances(balances, started);
    // MiniMax 的时间分摊：官方只有包级累计消耗，用 balances 的相邻两轮差分
    // 推出「这段时间消耗了多少」，才能落到真实的时间段上（也能回溯当天早些时候）。
    try {
      // 当天日期用 store 内部的 CST 口径换算，避免依赖局部作用域的 cstDate
      const mmToday = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
      const n = store.deriveMiniMaxDeltas(started, mmToday);
      if (n) console.log(`[minimax] 从余额差分推导出 ${n} 条时间分摊增量`);
    } catch (e) {
      console.error('[minimax] 余额差分推导失败', String(e).slice(0, 160));
    }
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
function identify(req) {
  const h = req.headers.authorization || '';
  const m = h.match(/^Bearer\s+(.+)$/);
  if (!m) return null;
  const secret = m[1].trim();
  const sess = auth.verifySession(secret);
  if (sess) return { actor: sess.user, scopes: ['read', 'write'], kind: 'session' };
  const key = auth.verifyApiKey(secret);
  if (key) return { actor: `${key.user}:${key.name}`, scopes: key.scopes, kind: 'apikey', keyId: key.id };
  return null;
}

async function readBody(req) {
  let body = '';
  for await (const c of req) body += c;
  try { return JSON.parse(body || '{}'); } catch { return {}; }
}

// ---------- REST API ----------
async function handleApi(req, res, url) {
  const p = url.pathname;

  // 登录：接受 user/pass，也兼容 u/p（早期前端用的字段名）
  if (p === '/api/login' && req.method === 'POST') {
    const body = await readBody(req);
    const user = String(body.user ?? body.u ?? '').trim();
    const pass = String(body.pass ?? body.p ?? '');
    const ok = user && pass && auth.checkPassword(user, pass);
    auth.audit({ actor: user || '(空)', kind: 'login', action: 'login', ok, ip: clientIp(req) });
    if (!ok) return sendJson(res, 401, { error: '用户名或密码错误' });
    // 15 日免登录：勾选后服务端 session 也延长到 15 天；不勾则用默认 7 天。
    // 前端另存一份带时间戳的本地记录，超时后不再尝试自动登录。
    const remember = body.remember === true || body.remember === 'true' || body.remember === 1;
    const ttlMs = remember ? 15 * 86400000 : 7 * 86400000;
    const token = auth.issueSession(user, ttlMs);
    return sendJson(res, 200, { token, user, expiresAt: Date.now() + ttlMs });
  }

  // 受保护接口
  const id = identify(req);
  if (!id) {
    auth.audit({ actor: '(匿名)', kind: 'api', action: p, ok: false, ip: clientIp(req) });
    return sendJson(res, 401, { error: '未授权：请登录或提供 API Key' });
  }
  const rl = auth.rateLimit(id.kind + ':' + id.actor, 300, 60000);
  if (!rl.ok) return sendJson(res, 429, { error: `请求过于频繁（${rl.count}/${rl.max} 每分钟）` });

  const needWrite = (action) => {
    if (id.scopes.includes('write')) return true;
    auth.audit({ actor: id.actor, kind: id.kind, action, ok: false, ip: clientIp(req),
      detail: 'scope 不足' });
    return false;
  };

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
    // MiniMax 现在按「轮间差分增量行」记录，每行带真实 ts（轮询时刻，
    // 精度 = 轮询间隔约 10 分钟），因此可以参与小时/分钟分布。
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

    // 今日时段分布按平台拆分：每个小时给 WorkBuddy/Trae/MiniMax 各自的消耗，
    // 前端用三平台颜色堆叠显示。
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
    // key 形如 '2026-12-11 14:30/MiniMax'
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
    const topSessions = withSessionLabels(store.topSessions({ from: today, to: today, limit: 2000 })).slice(0, 12);

    // 近 N 天趋势序列（按天 × 平台），用于首页趋势看板
    const trendDays = Math.min(Number(url.searchParams.get('days') || 30), 90);
    // 发放明细按天聚合（额度开始时间归属）
    const gFrom = Date.now() - 90 * 86400000;
    const grantedRows = store.grantedBetween(gFrom, Date.now() + 86400000);
    const grantedByDay = new Map();
    for (const r of grantedRows) {
      const d = cstDate(r.granted_at_ms);
      const cur = grantedByDay.get(d) ?? { WorkBuddy: 0, Trae: 0, MiniMax: 0, total: 0 };
      const v = Number(r.granted) || 0;
      cur[r.platform] = (cur[r.platform] || 0) + v;
      cur.total += v;
      grantedByDay.set(d, cur);
    }

    const trend = [];
    for (let i = trendDays - 1; i >= 0; i--) {
      const d = cstDate(Date.now() - i * 86400000);
      const rec = { date: d, total: 0, calls: 0, WorkBuddy: 0, Trae: 0, MiniMax: 0,
                    granted: 0, gWorkBuddy: 0, gTrae: 0, gMiniMax: 0 };
      for (const plat of ['WorkBuddy', 'Trae', 'MiniMax']) {
        const rows = q(d, { platform: plat });
        rec[plat] = Math.round(rows.reduce((a, b) => a + (b.credit || 0), 0) * 100) / 100;
      }
      rec.total = Math.round((rec.WorkBuddy + rec.Trae + rec.MiniMax) * 100) / 100;
      rec.calls = q(d).reduce((a, b) => a + (b.calls || 0), 0);
      const g = grantedByDay.get(d);
      if (g) {
        rec.gWorkBuddy = Math.round(g.WorkBuddy * 100) / 100;
        rec.gTrae = Math.round(g.Trae * 100) / 100;
        rec.gMiniMax = Math.round(g.MiniMax * 100) / 100;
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
    // 而不是「按日均消耗还能用几天」——用户是三平台接力跑的，
    // 单平台的日均消耗不构成任何承诺。
    // 这里给出：剩余积分 → 折合 DeepSeek 官方等值（元） + 折合可交付 token。
    const equivalent = coeffs.equivalentView(balanceByPlatform);
    // ---- 近 30 天（720 小时）滚动窗口 ----
    // 日均 = 窗口内总消耗 ÷ 窗口内该平台的「活跃天数」（当天有消耗的天数）：
    // 服务上线不足 30 天时若直接除以 30 会严重低估消耗速度（如 MiniMax 仅
    // 有 2 天数据）。窗口随时间滑动，每小时都有新数据进入，结果随之滚动更新。
    const winDays = trend.length;                       // 窗口日历天数（默认 30）
    const winActive = trend.filter(t => t.total > 0).length;
    const burnWin = trend.reduce((a, b) => a + b.total, 0);
    const dailyBurn = winActive ? burnWin / winActive : 0;
    const runwayDays = dailyBurn > 0 ? Math.round(balanceTotal / dailyBurn) : null;

    // ---- 分平台：同一 30 天窗口内各自活跃天数的日均 ----
    const PLATS = ['WorkBuddy', 'Trae', 'MiniMax'];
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
      officialMiniMax: eff.officialMiniMax || null,
    } : null;

    // ---- 720 小时滚动窗口实测系数（直接聚合，不用逐日中位数）----
    // 消耗侧 = usage.credit 毛消耗：WorkBuddy/Trae 是官方账单付费行，
    //   MiniMax 是余额差分还原（消耗 = 期初 − 期末 + 期间发放），
    //   发放/签到从不进入 credit，只走 granted_lots（新积分不参与系数）。
    // token 侧 = token-hourly.json（各主机 session 日志按小时聚合）。
    // 窗口 = [max(now−720h, 最早消耗小时, 最早token小时), now]：
    //   数据不足 720 小时按实际跨度算，攒满后自动固定为 720 小时。
    // 计费口径按 analyze_efficiency.py 的逐日 CV 判定固化：
    //   Trae/WorkBuddy 计缓存读取（WorkBuddy B 口径 CV 0.24 最优；
    //   Trae 实测 cache=0，A≡B），MiniMax 不计缓存（实测缓存不扣积分，
    //   2.8B 缓存计入会把单价稀释 40 倍）。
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
        const withCache = plat !== 'MiniMax';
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

  // 账号独立登录（device code）：让本服务获得与本机互不干扰的独立 grant
  if (p === '/api/login/minimax/start' && req.method === 'POST') {
    if (!needWrite('login.minimax.start')) return sendJson(res, 403, { error: '需要 write 权限' });
    const body = await readBody(req);
    try {
      const r = await startDeviceLogin(String(body.label || ''));
      auth.audit({ actor: id.actor, kind: id.kind, action: 'login.minimax.start', ok: true, ip: clientIp(req) });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 500, { error: String(e.message || e).slice(0, 160) });
    }
  }
  if (p === '/api/login/minimax/poll' && req.method === 'POST') {
    if (!needWrite('login.minimax.poll')) return sendJson(res, 403, { error: '需要 write 权限' });
    const body = await readBody(req);
    const r = await pollDeviceLogin(String(body.sessionId || ''));
    auth.audit({ actor: id.actor, kind: id.kind, action: 'login.minimax.poll', ok: r.state === 'signed-in', ip: clientIp(req) });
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
    if (body.platform === 'MiniMax') r = creds.updateMiniMaxCredential(body);
    else if (body.platform === 'WorkBuddy') r = creds.updateWorkBuddyCredential(body);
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

// ---------- MCP (JSON-RPC over SSE) ----------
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
        platform: { type: 'string', enum: ['MiniMax', 'WorkBuddy', 'Trae'] },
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
      if (args.platform === 'MiniMax') r = creds.updateMiniMaxCredential(args);
      else if (args.platform === 'WorkBuddy') r = creds.updateWorkBuddyCredential(args);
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
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/v1/')) return await platform.handleRelay(req, res, null, url.pathname + url.search);
    // 兼容部分客户端只填 Base URL 后直接请求 /models 的情况（标准 OpenAI 路径是 /v1/models）
    if (url.pathname === '/models' || url.pathname === '/chat/completions') {
      return await platform.handleRelay(req, res, null, '/v1' + url.pathname + url.search);
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (url.pathname.startsWith('/mcp/')) return await handleMcp(req, res, url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        // 避免手机/代理缓存到旧版界面
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'Pragma': 'no-cache',
      });
      return res.end(url.searchParams.get('legacy') === '1' ? uiHtml() : consoleHtml({ adminUser: ADMIN_USER }));
    }
    if (url.pathname === '/health') return sendJson(res, 200, { ok: true, lastPoll, errors: lastErrors.length, platform: platform.getStats() });
    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    sendJson(res, 500, { error: String(e) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`credit-mcp v2 listening on :${PORT} (poll every ${POLL_MS / 60000} min, days=${DAYS})`);
});
