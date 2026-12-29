// 签到适配器（WorkBuddy / Trae）。
// 这里只负责平台协议；签到调度、历史与账号状态由 PlatformService 统一管理。
// 所有领取前先读状态，已领取不再次发送写入请求；任何明文 token 都不进入返回日志。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CRED_DIR = process.env.CRED_DIR || '/app/credentials';

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
const md5 = (value) => crypto.createHash('md5').update(value).digest('hex');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
function atomicWrite(file, value) {
  const tmp = `${file}.tmp-${crypto.randomBytes(5).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(options.timeoutMs || 30000),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应仅保留状态码 */ }
  return { response, json, text };
}

function workBuddyDocument(account) {
  const dir = path.join(CRED_DIR, 'workbuddy-vault/cn');
  for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.json'))) {
    const doc = readJson(path.join(dir, file));
    if (String(doc.account?.uid) === String(account.accountId)) return doc;
  }
  throw new Error('找不到 WorkBuddy 账号凭据');
}

function workBuddyBase(doc) {
  return String(doc.auth?.domain || '').includes('.workbuddy.ai')
    ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
}

function workBuddyHeaders(doc, account) {
  const base = workBuddyBase(doc);
  return {
    Authorization: `Bearer ${doc.auth.accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'WorkBuddy',
    'X-Requested-With': 'XMLHttpRequest',
    'X-CodeBuddy-Request': '1',
    Origin: base,
    Referer: `${base}/`,
    ...(doc.account?.uid ? { 'X-User-Id': String(doc.account.uid) } : {}),
    ...(doc.auth?.domain ? { 'X-Domain': doc.auth.domain } : {}),
    ...(account.device?.machineId ? { 'X-Machine-ID': account.device.machineId } : {}),
    ...(account.device?.sessionId ? { 'X-Session-ID': account.device.sessionId } : {}),
  };
}

export async function checkinWorkBuddy(account) {
  const doc = workBuddyDocument(account);
  const base = workBuddyBase(doc);
  const headers = workBuddyHeaders(doc, account);
  const status = await request(`${base}/v2/billing/meter/checkin-activity-status`, {
    method: 'POST', headers, body: '{}',
  });
  if (!status.response.ok || status.json?.code !== 0) {
    return { ok: false, status: 'failed', message: `状态查询失败 HTTP ${status.response.status} code=${status.json?.code ?? 'unknown'}` };
  }
  const data = status.json.data || {};
  if (data.today_checked_in === true) {
    return { ok: true, status: 'already', credit: Number(data.today_credit || 0), message: '今天已领取' };
  }
  if (data.active === false) return { ok: false, status: 'failed', message: '当前账号签到活动未启用' };
  const claimed = await request(`${base}/v2/billing/meter/daily-checkin`, {
    method: 'POST', headers, body: '{}',
  });
  if (!claimed.response.ok || claimed.json?.code !== 0) {
    return { ok: false, status: 'failed', message: `领取失败 HTTP ${claimed.response.status} code=${claimed.json?.code ?? 'unknown'}` };
  }
  // 重新读一次状态，避免只依据写接口的 code=0 宣称成功。
  const after = await request(`${base}/v2/billing/meter/checkin-activity-status`, {
    method: 'POST', headers, body: '{}',
  });
  if (after.json?.data?.today_checked_in !== true) {
    return { ok: false, status: 'failed', message: '领取接口已返回，但状态尚未确认到账' };
  }
  return {
    ok: true, status: 'claimed', credit: Number(claimed.json.data?.credit || 0),
    streakDays: Number(claimed.json.data?.streak_days || 0), message: '签到已确认',
  };
}

function traeCredential(account) {
  const pool = readJson(path.join(CRED_DIR, '.trae-auth.cn.json'));
  const credential = (pool.credentials || []).find(item =>
    String(item.userId) === String(account.accountId));
  if (!credential) throw new Error('找不到 Trae 账号凭据');
  return credential;
}

async function traePost(credential, pathname, deviceId) {
  return request(`${credential.host || 'https://api.trae.cn'}${pathname}`, {
    method: 'POST',
    headers: {
      Authorization: `Cloud-IDE-JWT ${credential.accessToken}`,
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0',
      Origin: 'https://www.trae.cn',
      Referer: 'https://www.trae.cn/',
      ...(deviceId ? { 'x-device-id': deviceId } : {}),
    },
    body: '{}',
  });
}

export async function checkinTrae(account) {
  const credential = traeCredential(account);
  const deviceId = account.device?.sessionId || account.device?.machineId;
  const before = await traePost(credential, '/trae/api/v2/ug/checkin_credits/status', deviceId);
  if (!before.response.ok) return { ok: false, status: 'failed', message: `状态查询失败 HTTP ${before.response.status}` };
  if (before.json?.checked_in === true) {
    return { ok: true, status: 'already', credit: Number(before.json.credits || 0), message: '今天已领取' };
  }
  if (before.json?.enable === false) return { ok: false, status: 'failed', message: '当前账号签到活动未启用' };
  const claim = await traePost(credential, '/trae/api/v2/ug/checkin_credits/claim', deviceId);
  const code = Number(claim.json?.code ?? -1);
  if (!claim.response.ok || code !== 0) {
    const suffix = code === 9074 ? '；请稍后重试，勿高频重复领取' : code === 9095 ? '；该设备今日已有领取记录' : '';
    return { ok: false, status: 'failed', code, message: `${claim.json?.message || `领取失败 code=${code}`}${suffix}`.slice(0, 240) };
  }
  const after = await traePost(credential, '/trae/api/v2/ug/checkin_credits/status', deviceId);
  if (after.json?.checked_in !== true) return { ok: false, status: 'failed', message: '领取接口已返回，但状态尚未确认到账' };
  return { ok: true, status: 'claimed', credit: Number(after.json.credits || 0), message: '签到已确认' };
}

function minimaxAccount(account) {
  const file = path.join(CRED_DIR, '.minimax-code-pool.json');
  const pool = readJson(file);
  const target = (pool.accounts || []).find(item => String(item.id) === String(account.accountId));
  if (!target?.credential?.accessToken) throw new Error('找不到 MiniMax 账号凭据');
  return { file, pool, target, credential: target.credential };
}

function minimaxRequest(pathname, body, token, realUserId, nowMs = Date.now()) {
  const url = new URL(`https://agent.minimaxi.com${pathname}`);
  url.search = new URLSearchParams({
    device_platform: 'web', biz_id: '3', app_id: '3001', version_code: '22201',
    is_desktop: '1', desktop_version: '0.8.5', unix: String(nowMs),
    timezone_offset: String(new Date().getTimezoneOffset() * -60), sys_language: 'zh', lang: 'zh',
    device_id: '0', os_name: process.platform, browser_name: 'mcode',
    user_id: String(realUserId || ''), client: 'mcode', timezone_id: 'Asia/Shanghai',
  }).toString();
  const pathWithSearch = `${url.pathname}${url.search}`;
  const second = Math.floor(nowMs / 1000);
  const yyBody = body ?? '{}';
  return {
    url: url.toString(), body,
    headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'MiniMaxCode',
      Authorization: `Bearer ${token}`,
      yy: md5(`${encodeURIComponent(pathWithSearch)}_${yyBody}${md5(String(nowMs))}ooui`),
      'x-timestamp': String(second),
      'x-signature': md5(`${second}I*7Cf%WZ#S&%1RlZJ&C2${body ?? ''}`),
    },
  };
}

async function minimaxRealUserId(token) {
  const req = minimaxRequest('/v1/api/user/info', undefined, token, '');
  const result = await request(req.url, { headers: req.headers });
  if (!result.response.ok) throw new Error(`user/info HTTP ${result.response.status}`);
  const info = result.json?.data?.userInfo || result.json?.data?.user_info || result.json?.userInfo || {};
  return String(info.realUserID || info.real_user_id || '');
}

async function minimaxBalance(token) {
  const result = await request('https://agent.minimax.cn/minimax-cloud/api/v1/credit/details?page_number=1&page_size=100', {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!result.response.ok) throw new Error(`credit/details HTTP ${result.response.status}`);
  return (result.json?.details || []).reduce((sum, row) => sum + Number(row.remaining_amount || 0), 0);
}

async function refreshMiniMaxForCheckin(ctx) {
  const { credential } = ctx;
  if (!credential.refreshToken) throw new Error('没有 refreshToken，请重新登录');
  const result = await request('https://account.minimax.cn/oauth2/token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: credential.refreshToken,
      client_id: credential.clientId || 'mcode-public',
      scope: (credential.scopes || ['agent.default']).join(' '),
      audience: credential.audience || 'agent-backend',
    }),
  });
  if (!result.response.ok || !result.json?.access_token) throw new Error(`续期失败 HTTP ${result.response.status}`);
  ctx.target.credential = {
    ...credential,
    accessToken: result.json.access_token,
    refreshToken: result.json.refresh_token || credential.refreshToken,
    expiresAtMs: result.json.expires_in ? Date.now() + Number(result.json.expires_in) * 1000 : credential.expiresAtMs,
    obtainedAtMs: Date.now(), updatedAtMs: Date.now(),
  };
  atomicWrite(ctx.file, ctx.pool);
}

export async function checkinMiniMax(account) {
  const ctx = minimaxAccount(account);
  if (ctx.credential.expiresAtMs && ctx.credential.expiresAtMs - Date.now() < 5 * 60_000) {
    await refreshMiniMaxForCheckin(ctx);
  }
  let realUserId;
  try { realUserId = await minimaxRealUserId(ctx.target.credential.accessToken); }
  catch (error) {
    if (!String(error).includes('401') || !ctx.target.credential.refreshToken) throw error;
    await refreshMiniMaxForCheckin(ctx);
    realUserId = await minimaxRealUserId(ctx.target.credential.accessToken);
  }
  const token = ctx.target.credential.accessToken;
  const statusReq = minimaxRequest('/minimax-cloud/api/v1/signin/status', undefined, token, realUserId);
  const status = await request(statusReq.url, { headers: statusReq.headers });
  const today = (status.json?.data?.days || []).find(day => day.is_today);
  if (today?.status === 3) return { ok: true, status: 'already', credit: Number(today.points || 0), message: '今天已领取' };
  if (today?.status !== 2) return { ok: false, status: 'failed', message: `今天不可领取 status=${today?.status ?? 'unknown'}` };
  const before = await minimaxBalance(token);
  const claimReq = minimaxRequest('/minimax-cloud/api/v1/signin/claim', '{}', token, realUserId);
  const claim = await request(claimReq.url, { method: 'POST', headers: claimReq.headers, body: '{}' });
  if (!claim.response.ok) return { ok: false, status: 'failed', message: `领取失败 HTTP ${claim.response.status}` };
  await sleep(5000);
  const gained = Math.round((await minimaxBalance(token) - before) * 100) / 100;
  if (!(gained > 0)) return { ok: false, status: 'failed', message: '领取接口已返回，但账本未确认到账' };
  ctx.target.lastClaimDay = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  ctx.target.lastClaimAtMs = Date.now();
  ctx.target.lastClaimPoints = gained;
  atomicWrite(ctx.file, ctx.pool);
  return { ok: true, status: 'claimed', credit: gained, message: `签到已到账 +${gained}` };
}

/** 领取单个账号；异常只返回脱敏错误，不把 token 或响应原文写进历史。 */
export async function checkinAccount(account) {
  try {
    if (account.platform === 'WorkBuddy') return await checkinWorkBuddy(account);
    if (account.platform === 'Trae') return await checkinTrae(account);
    if (account.platform === 'MiniMax') return await checkinMiniMax(account);
    return { ok: false, status: 'unsupported', message: '该平台暂无签到适配器' };
  } catch (error) {
    return { ok: false, status: 'failed', message: String(error?.message || error).slice(0, 220) };
  }
}
