// MiniMax 设备码 OAuth 登录协议（account.minimax.cn，PKCE S256）。
// 参考本仓库 .tmp/research/repos/free-llm-router/src/providers/minimax.ts 已验证常量。
import crypto from 'node:crypto';

const ACCOUNT_HOST = 'https://account.minimax.cn';
const DEVICE_CODE_PATH = '/oauth2/device/code';
const TOKEN_PATH = '/oauth2/token';
const CLIENT_ID = 'mcode-public';
const AUDIENCE = 'agent-backend';
const SCOPE = 'agent.default';

const sessions = new Map();   // loginId -> 设备码会话

function b64url(buf) { return Buffer.from(buf).toString('base64url'); }
function newId() { return 'mm_' + crypto.randomBytes(12).toString('hex'); }
function cleanup() {
  const now = Date.now();
  for (const [k, v] of sessions) if ((v.expiresAtMs || 0) < now) sessions.delete(k);
}
export function getMiniMaxLogin(id) { cleanup(); return sessions.get(id) || null; }
export function cancelMiniMaxLogin(id) { return sessions.delete(id); }

export async function startMiniMaxLogin({ region = 'cn' } = {}) {
  cleanup();
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const body = new URLSearchParams({
    client_id: CLIENT_ID, scope: SCOPE, audience: AUDIENCE,
    code_challenge: challenge, code_challenge_method: 'S256',
  });
  try {
    const res = await fetch(`${ACCOUNT_HOST}${DEVICE_CODE_PATH}`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return { ok: false, error: `MiniMax 设备码申请失败（HTTP ${res.status}）` };
    const d = await res.json();
    const deviceCode = String(d.device_code || '');
    const userCode = String(d.user_code || '');
    const verificationUri = String(d.verification_uri || d.verification_url || '');
    const expiresInSec = Number(d.expires_in) || 600;
    if (!deviceCode || !userCode || !verificationUri) return { ok: false, error: 'MiniMax 设备码响应缺少必要字段' };
    const loginId = newId();
    const authUrl = String(d.verification_uri_complete || verificationUri);
    sessions.set(loginId, {
      platform: 'MiniMax', deviceCode, userCode, codeVerifier: verifier,
      intervalSec: Number(d.interval) || 5, nextPollMs: Date.now() + (Number(d.interval) || 5) * 1000,
      expiresAtMs: Date.now() + expiresInSec * 1000, authUrl,
    });
    return { ok: true, loginId, platform: 'MiniMax', authUrl, userCode, expiresInSec,
      instruction: `请在浏览器打开 MiniMax 授权页并输入用户码 ${userCode}，完成后回到这里点「我已完成授权」。` };
  } catch (e) {
    return { ok: false, error: `MiniMax 授权请求失败：${String(e?.message || e).slice(0, 120)}` };
  }
}

export async function pollMiniMaxLogin(id) {
  cleanup();
  const s = sessions.get(id);
  if (!s) return { state: 'error', error: '授权会话不存在或已过期' };
  if (Date.now() < s.nextPollMs) return { state: 'pending', pendingMessage: '等待 MiniMax 授权，请稍候…' };
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    device_code: s.deviceCode, client_id: CLIENT_ID, code_verifier: s.codeVerifier,
  });
  try {
    const res = await fetch(`${ACCOUNT_HOST}${TOKEN_PATH}`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(20000),
    });
    const d = await res.json().catch(() => ({}));
    const status = String(d.status || '');
    const err = String(d.error || '');
    if ((res.ok && status === 'pending') || (!res.ok && err === 'authorization_pending')) {
      return { state: 'pending', pendingMessage: '等待 MiniMax 授权…' };
    }
    if (status === 'slow_down' || err === 'slow_down') {
      s.intervalSec += 5;
      s.nextPollMs = Date.now() + s.intervalSec * 1000;
      return { state: 'pending', pendingMessage: 'MiniMax 要求放慢轮询，继续等待…' };
    }
    if (status === 'denied' || status === 'access_denied' || err === 'access_denied') {
      sessions.delete(id);
      return { state: 'error', error: '用户拒绝了 MiniMax 授权' };
    }
    if (!res.ok || !d.access_token) {
      return { state: 'error', error: d.error_description || d.error || `MiniMax token 交换失败（HTTP ${res.status}）` };
    }
    sessions.delete(id);
    return { state: 'done', account: {
      platform: 'MiniMax', nickname: d.nickname || d.account || `MiniMax-${String(d.user_id || '').slice(0, 8)}`,
      accountName: d.nickname || d.account || `MiniMax-${String(d.user_id || '').slice(0, 8)}`,
      userId: String(d.user_id || d.sub || ''),
      accessToken: d.access_token, refreshToken: d.refresh_token || '',
      expiresAtMs: d.expires_in ? Date.now() + Number(d.expires_in) * 1000 : null,
    } };
  } catch (e) {
    return { state: 'pending', pendingMessage: '网络抖动，继续等待授权…' };
  }
}
