// 凭据自动刷新：容器内独立完成，不依赖任何外部主机
// 三平台刷新端点（均已实测 200）：
//   WorkBuddy: POST {base}/v2/plugin/auth/token/refresh      头 X-Refresh-Token
//   Trae:      POST {host}/cloudide/api/v3/trae/oauth/ExchangeToken  body RefreshToken（请求体字段 RefreshToken）
//   MiniMax:   POST https://account.minimax.cn/oauth2/token   form grant_type=refresh_token
//
// 重要：Trae / MiniMax 刷新后会**轮换 refresh token**，新值必须立刻原子写回，
// 否则旧 refresh token 失效、下次刷新永久失败。
// 因此每次刷新成功后立即持久化，并保留 .bak 以便异常时回滚。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const credDir = () => process.env.CRED_DIR || '/app/credentials';
// 提前多少毫秒刷新：默认提前 30 分钟，避免采集过程中恰好过期
const REFRESH_AHEAD_MS = Number(process.env.REFRESH_AHEAD_MS || 30 * 60 * 1000);
// WorkBuddy 的令牌寿命约 28 天，刷新一次就重新签发完整 28 天，
// 但只有「到期前 30 分钟」这一个刷新窗口：万一那半小时容器恰好没跑，
// 整条链就断了（之后只能重新登录）。这里改成提前 7 天刷，
// 留足缓冲，刷新链可以一直续下去。
const WB_REFRESH_AHEAD_MS = Number(process.env.WB_REFRESH_AHEAD_MS || 7 * 86400 * 1000);
const CLIENT_UA = 'WorkBuddy';
const MINIMAX_AUTH = process.env.MINIMAX_AUTH_HOST || 'https://account.minimax.cn';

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

// ---------------- WorkBuddy 凭据刷新 ----------------
async function refreshWorkBuddy({ force = false, aheadMs } = {}) {
  const dir = path.join(credDir(), 'workbuddy-vault/cn');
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
    const ahead = aheadMs !== undefined ? Number(aheadMs) : WB_REFRESH_AHEAD_MS;
    if (!force && exp && exp - now > ahead) continue;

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
        // 平台明确判定 refresh token 已吊销（invalid_grant / revoked）：标记为不可续期，
        // 直到重新授权写入新凭据为止，避免「有 refreshToken 字段＝可续期」的误判。
        const revoked = /revoked|invalid_grant/i.test(String(r.json?.msg || '')) || Number(r.json?.code) === 12153;
        if (revoked) {
          au.refreshRevoked = true;
          au.refreshRevokedAt = new Date().toISOString();
          atomicWrite(file, JSON.stringify(d, null, 2));
        }
        results.push({ platform: 'WorkBuddy', account: d.account?.nickname, ok: false,
          status: r.status, code: r.json?.code,
          error: revoked ? 'refresh token 已失效（revoked），请点「重新授权」重新登录'
            : `刷新失败 HTTP ${r.status}${r.json?.code ? ' code=' + r.json.code : ''}${r.json?.msg ? ' · ' + String(r.json.msg).slice(0, 80) : ''}` });
        log(`WorkBuddy ${d.account?.nickname} 刷新失败 HTTP ${r.status} code=${r.json?.code}${revoked ? '（refresh token 已失效，需重新授权）' : ''}`);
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
      delete au.refreshRevoked;
      delete au.refreshRevokedAt;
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

// ---------------- Trae 凭据刷新 ----------------
async function refreshTrae({ force = false, aheadMs } = {}) {
  const file = path.join(credDir(), '.trae-auth.cn.json');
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
    const ahead = aheadMs !== undefined ? Number(aheadMs) : REFRESH_AHEAD_MS;
    if (!force && exp && exp - now > ahead) continue;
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
        const errMsg = String(r.json?.ResponseMetadata?.Error?.Message || r.json?.message || '');
        const revoked = r.status === 401 || r.status === 403 || /invalid_grant|revoked|expired/i.test(errMsg);
        if (revoked) {
          for (const x of pool.credentials) {
            if (x.accountName !== name) continue;
            x.refreshRevoked = true;
            x.refreshRevokedAt = new Date().toISOString();
          }
          dirty = true;
        }
        results.push({ platform: 'Trae', account: name, ok: false, status: r.status,
          code: r.json?.ResponseMetadata?.Error?.Code,
          error: revoked ? 'refresh token 已失效，请点「重新授权」重新登录' : `刷新失败 HTTP ${r.status}` });
        log(`Trae ${name} 刷新失败 HTTP ${r.status}${revoked ? '（refresh token 已失效，需重新授权）' : ''}`);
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
        delete x.refreshRevoked;
        delete x.refreshRevokedAt;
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


// ---------------- MiniMax ----------------
export async function refreshMiniMax({ force = false } = {}) {
  const file = path.join(credDir(), '.minimax-code-pool.json');
  if (!fs.existsSync(file)) return [];
  const pool = readJson(file);
  const now = Date.now();
  const results = [];
  let dirty = false;
  for (const a of pool.accounts || []) {
    const c = a.credential;
    if (!c?.refreshToken) continue;
    const exp = Number(c.expiresAtMs || 0);
    // MiniMax accessToken 寿命仅 12 小时，提前 7 天刷新（已过期也刷新），
    // 避免 30 分钟窗口错过后整条刷新链断裂。
    const mmAhead = Number(process.env.MM_REFRESH_AHEAD_MS || 7 * 86400000);
    if (!force && exp && exp - now > mmAhead) continue;
    try {
      const form = new URLSearchParams({
        grant_type: 'refresh_token', refresh_token: c.refreshToken,
        client_id: c.clientId || 'mcode-public',
        scope: (c.scopes || ['agent.default']).join(' '),
        audience: c.audience || 'agent-backend',
      });
      const r = await fetch(`${MINIMAX_AUTH}/oauth2/token`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: form, signal: AbortSignal.timeout(30000),
      });
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        results.push({ platform: 'MiniMax', account: a.label, ok: false, status: r.status, error: `HTTP ${r.status} ${t.slice(0, 120)}` });
        log(`MiniMax ${a.label} 刷新失败 HTTP ${r.status} ${t.slice(0, 120)}`);
        continue;
      }
      const j = await r.json().catch(() => ({}));
      if (!j.access_token) { results.push({ platform: 'MiniMax', account: a.label, ok: false, error: 'no access_token' }); continue; }
      c.accessToken = j.access_token;
      if (j.refresh_token) c.refreshToken = j.refresh_token;
      if (typeof j.expires_in === 'number') c.expiresAtMs = now + j.expires_in * 1000;
      c.obtainedAtMs = now; c.updatedAtMs = now;
      dirty = true;
      log(`MiniMax ${a.label} 刷新成功，到期 ${new Date(c.expiresAtMs).toISOString()}，轮换 ${!!j.refresh_token}`);
      results.push({ platform: 'MiniMax', account: a.label, ok: true, expiresAtMs: c.expiresAtMs, rotated: !!j.refresh_token });
    } catch (e) {
      results.push({ platform: 'MiniMax', account: a.label, ok: false, error: String(e).slice(0, 80) });
    }
  }
  if (dirty) atomicWrite(file, JSON.stringify(pool, null, 2));
  return results;
}
/** 刷新所有平台中临近过期的凭据。返回逐账号结果。 */
export async function refreshAllCredentials({ force = false, aheadMs } = {}) {
  const started = Date.now();
  const out = [];
  const wbAhead = aheadMs !== undefined ? Number(aheadMs) : Number(process.env.WB_REFRESH_AHEAD_MS || 7 * 86400000);
  const traeAhead = aheadMs !== undefined ? Number(aheadMs) : Number(process.env.REFRESH_AHEAD_MS || 30 * 60000);
  for (const [fn, ahead] of [[refreshWorkBuddy, wbAhead], [refreshTrae, traeAhead]]) {
    try { out.push(...await fn({ force, aheadMs: ahead })); } catch (e) { log('平台刷新异常:', String(e).slice(0, 100)); }
  }
  try { out.push(...await refreshMiniMax({ force })); } catch (e) { log('MiniMax刷新异常:', String(e).slice(0, 100)); }
  return { results: out, elapsedMs: Date.now() - started };
}


/**
 * 采集前 / 手动续期的凭据刷新：本服务自行刷新并原子写回凭据文件。
 * @param {{force?: boolean}} opts force=true 时忽略提前窗口，所有可刷新账号立即续期
 */
export async function prepareCredentials({ force = false } = {}) {
  const started = Date.now();
  const refreshed = await refreshAllCredentials({ force });
  return { mode: 'self-refresh', ...refreshed, elapsedMs: Date.now() - started };
}
