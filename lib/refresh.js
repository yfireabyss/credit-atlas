// 凭据自动刷新：容器内独立完成，不依赖任何外部主机
// 三平台刷新端点（均已实测 200）：
//   WorkBuddy: POST {base}/v2/plugin/auth/token/refresh      头 X-Refresh-Token
//   Trae:      POST {host}/cloudide/api/v3/trae/oauth/ExchangeToken  body RefreshToken
//   MiniMax:   POST https://account.minimax.cn/oauth2/token   form grant_type=refresh_token
//
// 重要：MiniMax 与 Trae 刷新后会**轮换 refresh token**，新值必须立刻原子写回，
// 否则旧 refresh token 失效、下次刷新永久失败。
// 因此每次刷新成功后立即持久化，并保留 .bak 以便异常时回滚。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CRED_DIR = process.env.CRED_DIR || '/app/credentials';
// 提前多少毫秒刷新：默认提前 30 分钟，避免采集过程中恰好过期
const REFRESH_AHEAD_MS = Number(process.env.REFRESH_AHEAD_MS || 30 * 60 * 1000);
// WorkBuddy 的令牌寿命约 28 天，刷新一次就重新签发完整 28 天，
// 但只有「到期前 30 分钟」这一个刷新窗口：万一那半小时容器恰好没跑，
// 整条链就断了（之后只能重新登录）。这里改成提前 7 天刷，
// 留足缓冲，刷新链可以一直续下去。
const WB_REFRESH_AHEAD_MS = Number(process.env.WB_REFRESH_AHEAD_MS || 7 * 86400 * 1000);
const MINIMAX_AUTH = process.env.MINIMAX_AUTH_HOST || 'https://account.minimax.cn';
const CLIENT_UA = 'WorkBuddy';

const log = (...a) => console.log('[refresh]', ...a);

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

/** 原子写：先写临时文件再 rename；并保留一份 .bak */
function atomicWrite(file, content) {
  const bak = `${file}.bak`;
  try { fs.copyFileSync(file, bak); } catch { /* 首次无备份可忽略 */ }
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

async function postJson(url, { headers = {}, body } = {}) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await r.text();
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  return { ok: r.ok, status: r.status, json, text };
}

// ---------------- MiniMax ----------------
async function refreshMiniMax() {
  const file = path.join(CRED_DIR, '.minimax-code-pool.json');
  if (!fs.existsSync(file)) return [];
  const pool = readJson(file);
  const now = Date.now();
  const results = [];
  let dirty = false;

  for (const a of pool.accounts || []) {
    const c = a.credential;
    if (!c?.refreshToken) continue;
    const exp = Number(c.expiresAtMs || 0);
    // 未临近过期则跳过
    if (exp && exp - now > REFRESH_AHEAD_MS) continue;

    try {
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: c.refreshToken,
        client_id: c.clientId || 'mcode-public',
        scope: (c.scopes || ['agent.default']).join(' '),
        audience: c.audience || 'agent-backend',
      });
      const r = await fetch(`${MINIMAX_AUTH}/oauth2/token`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(30000),
      });
      if (!r.ok) {
        results.push({ platform: 'MiniMax', account: a.label, ok: false, status: r.status });
        log(`MiniMax ${a.label} 刷新失败 HTTP ${r.status}`);
        continue;
      }
      const j = await r.json();
      if (!j.access_token) {
        results.push({ platform: 'MiniMax', account: a.label, ok: false, error: 'no access_token' });
        continue;
      }
      c.accessToken = j.access_token;
      // 轮换：服务端给了新 refresh token 必须写回
      if (j.refresh_token) c.refreshToken = j.refresh_token;
      if (typeof j.expires_in === 'number') c.expiresAtMs = now + j.expires_in * 1000;
      c.obtainedAtMs = now;
      c.updatedAtMs = now;
      dirty = true;
      results.push({ platform: 'MiniMax', account: a.label, ok: true,
        expiresAtMs: c.expiresAtMs, rotated: !!j.refresh_token });
      log(`MiniMax ${a.label} 刷新成功，exp=${new Date(c.expiresAtMs + 8 * 3600e3).toISOString().slice(0, 19)}`);
    } catch (e) {
      results.push({ platform: 'MiniMax', account: a.label, ok: false, error: String(e).slice(0, 80) });
    }
  }
  if (dirty) atomicWrite(file, JSON.stringify(pool, null, 2));
  return results;
}

// ---------------- WorkBuddy ----------------
async function refreshWorkBuddy() {
  const dir = path.join(CRED_DIR, 'workbuddy-vault/cn');
  if (!fs.existsSync(dir)) return [];
  const now = Date.now();
  const results = [];

  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
    const file = path.join(dir, f);
    let d;
    try { d = readJson(file); } catch { continue; }
    const au = d.auth;
    if (!au?.refreshToken) continue;
    const exp = Number(au.expiresAt || 0) * 1000;   // expiresAt 是秒
    if (exp && exp - now > WB_REFRESH_AHEAD_MS) continue;

    const base = (au.domain || '').includes('.workbuddy.ai')
      ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
    try {
      const r = await postJson(`${base}/v2/plugin/auth/token/refresh`, {
        headers: {
          Accept: 'application/json, text/plain, */*',
          'X-Requested-With': 'XMLHttpRequest',
          Origin: base,
          Referer: `${base}/`,
          'User-Agent': CLIENT_UA,
          'X-Refresh-Token': au.refreshToken,
          'X-Auth-Refresh-Source': 'workbuddy',
        },
      });
      if (!r.ok || !r.json || r.json.code !== 0) {
        results.push({ platform: 'WorkBuddy', account: d.account?.nickname, ok: false,
          status: r.status, code: r.json?.code });
        log(`WorkBuddy ${d.account?.nickname} 刷新失败 HTTP ${r.status} code=${r.json?.code}`);
        continue;
      }
      const data = r.json.data || {};
      if (!data.accessToken) {
        results.push({ platform: 'WorkBuddy', account: d.account?.nickname, ok: false, error: 'no accessToken' });
        continue;
      }
      au.accessToken = data.accessToken;
      if (data.refreshToken) au.refreshToken = data.refreshToken;
      if (typeof data.expiresIn === 'number') au.expiresAt = Math.floor((now + data.expiresIn * 1000) / 1000);
      if (data.domain) au.domain = data.domain;
      d.refreshedAtMs = now;
      atomicWrite(file, JSON.stringify(d, null, 2));
      results.push({ platform: 'WorkBuddy', account: d.account?.nickname, ok: true,
        expiresAt: au.expiresAt });
      log(`WorkBuddy ${d.account?.nickname} 刷新成功`);
    } catch (e) {
      results.push({ platform: 'WorkBuddy', account: d.account?.nickname, ok: false,
        error: String(e).slice(0, 80) });
    }
  }
  return results;
}

// ---------------- Trae ----------------
async function refreshTrae() {
  const file = path.join(CRED_DIR, '.trae-auth.cn.json');
  if (!fs.existsSync(file)) return [];
  const pool = readJson(file);
  const now = Date.now();
  const results = [];
  let dirty = false;

  // 同一账号可能有多条凭据，按账号去重后只刷新一次，再回填全部同账号条目
  const byAccount = new Map();
  for (const c of pool.credentials || []) {
    if (!c.refreshToken) continue;
    const exp = Number(c.expiresAtMs || 0);
    if (exp && exp - now > REFRESH_AHEAD_MS) continue;
    const key = String(c.accountName);
    if (!byAccount.has(key)) byAccount.set(key, c);
  }

  for (const [name, c] of byAccount) {
    try {
      const body = {
        ClientID: 'ono9krqynydwx5',
        ClientSecret: '-',
        RefreshToken: c.refreshToken,
        UserID: c.userId,
      };
      const r = await postJson(`${c.host}/cloudide/api/v3/trae/oauth/ExchangeToken`, { body });
      const result = r.json?.Result;
      if (!r.ok || !result?.Token) {
        results.push({ platform: 'Trae', account: name, ok: false, status: r.status,
          code: r.json?.ResponseMetadata?.Error?.Code });
        log(`Trae ${name} 刷新失败 HTTP ${r.status}`);
        continue;
      }
      const newToken = result.Token;
      const newExp = Number(result.TokenExpireAt) || (now + 86400000);
      const newRefresh = result.RefreshToken || c.refreshToken;
      // 回填该账号的全部条目
      let synced = 0;
      for (const x of pool.credentials) {
        if (x.accountName !== name) continue;
        x.accessToken = newToken;
        x.refreshToken = newRefresh;
        x.expiresAtMs = newExp;
        synced++;
      }
      dirty = true;
      results.push({ platform: 'Trae', account: name, ok: true, synced, expiresAtMs: newExp });
      log(`Trae ${name} 刷新成功（同步 ${synced} 条）`);
    } catch (e) {
      results.push({ platform: 'Trae', account: name, ok: false, error: String(e).slice(0, 80) });
    }
  }
  if (dirty) atomicWrite(file, JSON.stringify(pool, null, 2));
  return results;
}

/** 刷新所有平台中临近过期的凭据。返回逐账号结果。 */
export async function refreshAllCredentials() {
  const started = Date.now();
  const out = [];
  for (const fn of [refreshMiniMax, refreshWorkBuddy, refreshTrae]) {
    try {
      out.push(...await fn());
    } catch (e) {
      log('平台刷新异常:', String(e).slice(0, 100));
    }
  }
  return { results: out, elapsedMs: Date.now() - started };
}

// ============================================================
// 2026-12-09 方案 D：容器只读消费凭据，刷新权归本机唯一持有
//
// 背景：MiniMax 与 Trae 的 refreshToken 都是一次性轮换——谁刷新，
// 另一处手里的旧值立刻作废。容器与本机各自刷新会互相踢，导致两边
// 轮流失效（MiniMax 5 个号曾在 23:09 被容器刷新后本机全部 401）。
//
// 约定：
//   1. 本机 DSH 是唯一刷新方（它有保活脚本，且账号池由插件管理）
//   2. 容器每轮采集前，从本机拉一份只读凭据副本，覆盖本地
//   3. 容器绝不调用任何 /oauth2/token 或 ExchangeToken 刷新接口
//      —— 除非显式设置 CRED_SYNC_URL 为空且 ALLOW_SELF_REFRESH=1
// ============================================================

/**
 * 从本机拉取最新凭据，覆盖容器本地的只读副本。
 *
 * 本机暴露一个只读的凭据快照接口（见 dsh-minimax-connect 的
 * /plugins/dsh-minimax-connect/credential-snapshot），返回三个平台的
 * 当前凭据。容器拿到后原子写入 CRED_DIR。
 *
 * @returns 各平台同步结果
 */
export async function syncCredentialsFromHost() {
  const url = process.env.CRED_SYNC_URL || '';
  if (!url) return { results: [], skipped: 'CRED_SYNC_URL 未设置，跳过同步' };
  const token = process.env.CRED_SYNC_TOKEN || '';
  const started = Date.now();
  const results = [];
  try {
    const r = await fetch(url, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) {
      return { results: [{ platform: 'sync', ok: false, error: `HTTP ${r.status}` }], elapsedMs: Date.now() - started };
    }
    const snapshot = await r.json();
    // 三个平台的落盘位置，与容器既有的读取路径一致
    const files = {
      minimax: path.join(CRED_DIR, '.minimax-code-pool.json'),
      trae: path.join(CRED_DIR, '.trae-auth.cn.json'),
    };
    for (const [platform, file] of Object.entries(files)) {
      const payload = snapshot?.[platform];
      if (payload === undefined || payload === null) {
        results.push({ platform, ok: false, error: '快照中没有该平台数据' });
        continue;
      }
      try {
        atomicWrite(file, JSON.stringify(payload, null, 2));
        const n = Array.isArray(payload?.accounts) ? payload.accounts.length
          : Array.isArray(payload?.credentials) ? payload.credentials.length : '?';
        results.push({ platform, ok: true, accounts: n });
        log(`已从本机同步 ${platform} 凭据（${n} 个账号）`);
      } catch (e) {
        results.push({ platform, ok: false, error: String(e).slice(0, 80) });
      }
    }
    // WorkBuddy 不轮换 refreshToken，容器可继续自行刷新，无需同步
    return { results, elapsedMs: Date.now() - started };
  } catch (e) {
    return { results: [{ platform: 'sync', ok: false, error: String(e).slice(0, 80) }], elapsedMs: Date.now() - started };
  }
}

/**
 * 采集前的凭据准备：优先从本机同步（只读），除非显式允许自刷新。
 *
 * 这样容器永远不会消费 refreshToken，也就不会踢掉本机。
 */
export async function prepareCredentials() {
  const allowSelf = process.env.ALLOW_SELF_REFRESH === '1';
  const hasSync = Boolean(process.env.CRED_SYNC_URL);
  if (hasSync) {
    const synced = await syncCredentialsFromHost();
    if (synced.results.some((r) => r.ok)) return { mode: 'synced', ...synced };
    log('本机同步失败，回退到本地凭据（不刷新）');
  }
  if (allowSelf) return { mode: 'self-refresh', ...await refreshAllCredentials() };
  return { mode: 'read-only', results: [], note: '只读模式：不刷新任何 refreshToken' };
}
