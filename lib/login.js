// 账号独立登录（device code）
//
// 为什么需要它：
//   MiniMax / Trae 的 OAuth 刷新是**单活**的——同一账号同一 grant family，
//   谁刷新都会把对方手里的 refresh token 与（MiniMax 还会）access token 作废。
//   实测：T430 刷新后，本机 5 个 MiniMax 账号的 access token 立刻全部 401。
//
//   所以「多端同时登录」的正确解法不是共享一个 refresh token，
//   而是**每台机器各自做一次 device code 登录**，拿到互相独立的 grant。
//   本服务即代表 T430 这一端，自己申请 grant，与本机 DSH 互不干扰。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CRED_DIR = process.env.CRED_DIR || '/app/credentials';
const AUTH_HOST = process.env.MINIMAX_AUTH_HOST || 'https://account.minimax.cn';
const CLIENT_ID = 'mcode-public';
const SCOPES = ['agent.default'];
const AUDIENCE = 'agent-backend';
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

// 等待中的登录会话：sessionId -> { deviceCode, verifier, expiresAtMs, label }
const sessions = new Map();

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function atomicWrite(file, content) {
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 发起一次设备码登录，返回给用户去浏览器确认 */
export async function startDeviceLogin(label = '') {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const r = await fetch(`${AUTH_HOST}/oauth2/device/code`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      scope: SCOPES.join(' '),
      audience: AUDIENCE,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`申请设备码失败: HTTP ${r.status}`);
  const d = await r.json();
  if (!d.device_code) throw new Error('设备码响应里没有 device_code');
  const id = 'login_' + crypto.randomBytes(8).toString('hex');
  const now = Date.now();
  sessions.set(id, {
    deviceCode: d.device_code,
    verifier,
    label,
    expiresAtMs: now + (Number(d.expires_in) || 300) * 1000,
    createdAtMs: now,
  });
  return {
    sessionId: id,
    userCode: d.user_code || '',
    verificationUri: d.verification_uri || '',
    verificationUriComplete: d.verification_uri_complete || '',
    expiresInSec: Number(d.expires_in) || 300,
    intervalSec: Number(d.interval) || 3,
  };
}

/**
 * 轮询登录结果。授权完成后把凭据写入本机（T430）的凭据池。
 * @returns { state: 'pending'|'signed-in'|'expired'|'denied'|'error', ... }
 */
export async function pollDeviceLogin(sessionId) {
  const s = sessions.get(sessionId);
  if (!s) return { state: 'error', message: '登录会话不存在，请重新发起' };
  if (s.expiresAtMs <= Date.now()) {
    sessions.delete(sessionId);
    return { state: 'expired', message: '设备码已过期，请重新发起登录' };
  }
  const r = await fetch(`${AUTH_HOST}/oauth2/token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      grant_type: DEVICE_CODE_GRANT,
      device_code: s.deviceCode,
      code_verifier: s.verifier,
    }),
    signal: AbortSignal.timeout(20000),
  });
  const text = await r.text();
  let d;
  try { d = JSON.parse(text); } catch { d = undefined; }
  if (r.ok && d?.access_token) {
    sessions.delete(sessionId);
    const now = Date.now();
    const cred = {
      schemaVersion: 1,
      clientId: CLIENT_ID,
      scopes: [...SCOPES],
      audience: AUDIENCE,
      accessToken: d.access_token,
      refreshToken: d.refresh_token,
      expiresAtMs: d.expires_in ? now + Number(d.expires_in) * 1000 : undefined,
      obtainedAtMs: now,
    };
    // 确认这个 grant 到底属于哪个账号（用新 token 查一次 membership）
    let accountLabel = s.label;
    try {
      const mr = await fetch('https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info', {
        method: 'POST',
        headers: { authorization: `Bearer ${cred.accessToken}`, 'content-type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(15000),
      });
      if (mr.ok) {
        const mj = await mr.json();
        const summary = mj.op_credit_summary || {};
        const free = Number(summary.free_remaining_amount ?? 0);
        accountLabel = s.label || `mcode-${free ? '' : ''}${now.toString(36).slice(-5)}`;
      }
    } catch { /* 账号名可稍后由用户改 */ }
    const saved = saveMiniMaxAccount(accountLabel, cred);
    return { state: 'signed-in', account: accountLabel, saved, masked: mask(cred.accessToken) };
  }
  const code = d?.error || d?.code || '';
  if (code === 'authorization_pending' || r.status === 400) {
    return { state: 'pending', message: '等待用户在浏览器确认…' };
  }
  if (code === 'access_denied' || code === 'expired_token') {
    sessions.delete(sessionId);
    return { state: 'denied', message: `授权被拒绝或已过期（${code}）` };
  }
  return { state: 'pending', message: `等待确认…（${r.status} ${code}）` };
}

function mask(v) {
  if (!v) return '';
  return v.length <= 12 ? '****' : `${v.slice(0, 6)}…${v.slice(-4)}`;
}

/** 把新凭据写入 MiniMax 账号池（独立 grant，与本机互不影响） */
function saveMiniMaxAccount(label, cred) {
  const file = path.join(CRED_DIR, '.minimax-code-pool.json');
  let pool = { schemaVersion: 1, enabled: true, accounts: [] };
  try { pool = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 新建 */ }
  if (!Array.isArray(pool.accounts)) pool.accounts = [];
  const id = 'acc_' + crypto.randomBytes(4).toString('hex');
  pool.accounts.push({
    id, label, region: 'cn', credential: cred,
    addedAtMs: Date.now(),
    lastClaimDay: null, lastClaimAtMs: null, lastClaimPoints: 0,
  });
  atomicWrite(file, JSON.stringify(pool, null, 2));
  return { id, label, accounts: pool.accounts.length };
}
