// 签到适配器（WorkBuddy / Trae）。
// 这里只负责平台协议；签到调度、历史与账号状态由 PlatformService 统一管理。
// 所有领取前先读状态，已领取不再次发送写入请求；任何明文 token 都不进入返回日志。
import fs from 'node:fs';
import path from 'node:path';

const CRED_DIR = process.env.CRED_DIR || '/app/credentials';

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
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

async function checkinWorkBuddy(account) {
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

async function checkinTrae(account) {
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

/** 领取单个账号；异常只返回脱敏错误，不把 token 或响应原文写进历史。 */
export async function checkinAccount(account) {
  try {
    if (account.platform === 'WorkBuddy') return await checkinWorkBuddy(account);
    if (account.platform === 'Trae') return await checkinTrae(account);
    return { ok: false, status: 'unsupported', message: '该平台暂无签到适配器' };
  } catch (error) {
    return { ok: false, status: 'failed', message: String(error?.message || error).slice(0, 220) };
  }
}
