// 账号授权登录（设备码 / 授权链接模式）：
//   WorkBuddy：POST {billing}/v2/plugin/auth/state 取得 state 与 authUrl，浏览器登录后
//              轮询 GET {billing}/v2/plugin/auth/token?state=... 换取 accessToken/refreshToken，
//              再读取账号资料；成功后写回凭据目录。
//   Trae：生成 PKCE（code_verifier / S256 code_challenge），构造 CLI 授权链接
//         {console}/authorization?...auth_from=traecli&auth_type=code&auth_callback_url=http://127.0.0.1:1/authorize：
//         Trae 授权页对 auth_callback_url 有强校验（必须匹配 http://127.0.0.1:<port>/authorize），
//         且只有 auth_from=traecli + auth_type=code 才会走「页面展示 10 分钟授权码」的流程；
//         用户把授权码粘贴回控制台，后台用 code_verifier 向 /cloudide/api/v3/trae/oauth/ExchangeToken
//         换取 Token/RefreshToken，再调 /cloudide/api/v3/trae/GetUserInfo 获取账号身份。
// 会话只存在于本进程内存，10 分钟过期；不在日志或接口中输出明文 token。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const WB_CN_BASE = 'https://www.codebuddy.cn';
const WB_GLOBAL_BASE = 'https://www.workbuddy.ai';
const WB_API_PREFIX = '/v2/plugin';
const TRAE_CLIENT_ID = 'ono9krqynydwx5';
const TRAE_HOST = 'https://api.trae.cn';
const TRAE_APP_VERSION = '1.107.1';
const TRAE_PLUGIN_VERSION = '2.3.110868';
const TRAE_CALLBACK_URL = 'http://127.0.0.1:1/authorize';
const TRAE_EXCHANGE_PATH = '/cloudide/api/v3/trae/oauth/ExchangeToken';
const LOGIN_TTL_MS = 10 * 60 * 1000;

/** 登录会话表：loginId → 会话状态（仅内存，不落盘）。 */
const sessions = new Map();

function newLoginId(prefix) {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}

function readJsonBody(res) {
  return res.json().catch(() => null);
}

function envOf(document) {
  return document && typeof document.data === 'object' && document.data !== null && !Array.isArray(document.data) ? document.data : {};
}

function firstString(source, keys) {
  for (const key of keys) {
    const value = source?.[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function expiryMs(source, absoluteKeys, ttlKeys) {
  for (const key of absoluteKeys) {
    const v = source?.[key];
    if (typeof v === 'number' && v > 0) return v > 1e12 ? v : v * 1000;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v) > 1e12 ? Number(v) : Number(v) * 1000;
  }
  for (const key of ttlKeys) {
    const v = source?.[key];
    if (typeof v === 'number' && v > 0) return Date.now() + v * 1000;
  }
  return 0;
}

/** 解析 JWT（不验签，仅读取展示用身份声明）。 */
function jwtClaims(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return {};
    const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

// ================= WorkBuddy =================

/** 开始 WorkBuddy 授权：申请 state 并返回授权链接。 */
export async function startWorkBuddyLogin({ region = 'cn', fetchImpl = fetch } = {}) {
  const base = region === 'global' ? WB_GLOBAL_BASE : WB_CN_BASE;
  let response;
  try {
    response = await fetchImpl(`${base}${WB_API_PREFIX}/auth/state?platform=workbuddy`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: '{}', signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    return { ok: false, error: `无法连接 WorkBuddy 授权服务：${String(e.message || e).slice(0, 120)}` };
  }
  const doc = await readJsonBody(response);
  if (!doc) return { ok: false, error: `WorkBuddy 授权服务返回非 JSON（HTTP ${response.status}）` };
  const data = envOf(doc);
  const state = firstString(data, ['state', 'State']);
  if (!state) return { ok: false, error: `WorkBuddy 授权服务未返回 state（HTTP ${response.status} ${firstString(doc, ['msg', 'message'])}）` };
  const authUrl = firstString(data, ['authUrl', 'auth_url', 'url', 'Url']) || `${base}/login?platform=workbuddy&state=${encodeURIComponent(state)}`;
  const loginId = newLoginId('wb');
  sessions.set(loginId, {
    platform: 'WorkBuddy', base, state, region, authUrl,
    createdAtMs: Date.now(), expiresAtMs: Date.now() + LOGIN_TTL_MS, done: false,
  });
  return { ok: true, loginId, platform: 'WorkBuddy', authUrl, expiresInSec: Math.floor(LOGIN_TTL_MS / 1000), instruction: '请在浏览器打开授权链接并登录 WorkBuddy 账号，完成后点击「我已完成授权」。' };
}

async function pollWorkBuddy(session, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(`${session.base}${WB_API_PREFIX}/auth/token?state=${encodeURIComponent(session.state)}`, {
      method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000),
    });
  } catch { return { done: false }; }
  const doc = await readJsonBody(response);
  if (!doc) return { done: false };
  const code = typeof doc.code === 'number' ? doc.code : -1;
  if (code !== 0 && code !== 200) return { done: false, pendingMessage: '等待浏览器完成授权…' };
  const data = envOf(doc);
  const accessToken = firstString(data, ['accessToken', 'access_token', 'AccessToken']);
  if (!accessToken) return { done: false };
  const refreshToken = firstString(data, ['refreshToken', 'refresh_token', 'RefreshToken']);
  const domain = firstString(data, ['domain', 'Domain']) || new URL(session.base).hostname;
  const expiresAtMs = expiryMs(data, ['expiresAt', 'expires_at'], ['expiresIn', 'expires_in']) || 0;
  const jwt = jwtClaims(accessToken);
  // 读账号资料（失败不阻塞登录，用 JWT 声明兜底）
  let profile = {};
  for (const profilePath of [`${WB_API_PREFIX}/account`, `${WB_API_PREFIX}/login/account`]) {
    try {
      const r = await fetchImpl(`${session.base}${profilePath}`, {
        method: 'GET', headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', ...(domain ? { 'X-Domain': domain } : {}) }, signal: AbortSignal.timeout(20000),
      });
      const j = await readJsonBody(r);
      const p = envOf(j);
      if (p && firstString(p, ['uid', 'Uid', 'userId', 'UserID'])) { profile = p; break; }
    } catch { /* 尝试下一个资料接口 */ }
  }
  const uid = firstString(profile, ['uid', 'Uid', 'userId', 'UserID']) || firstString(jwt, ['sub', 'Sub']) || firstString(jwt, ['uid', 'Uid']);
  if (!uid) return { done: true, error: '登录成功但无法识别账号身份（资料接口与令牌均未返回 uid），请重试或改用桌面端登录。' };
  const nickname = firstString(profile, ['nickname', 'NickName']) || firstString(jwt, ['nickname', 'NickName']) || firstString(jwt, ['preferred_username', 'preferredUsername']) || uid;
  const uin = firstString(profile, ['uin', 'Uin']) || firstString(jwt, ['uin', 'Uin']);
  return { done: true, account: { accessToken, refreshToken, expiresAtMs, domain, uid, nickname, uin } };
}

// ================= Trae =================

/**
 * 生成 PKCE 与 Trae 授权链接（官方 auth_type=code 授权码模式）。
 * 用户在浏览器打开链接并登录后，平台页面会显示 10 分钟有效的授权码；
 * 用户把授权码粘贴回控制台，再调用 submitLoginCode() 交给后台换取令牌。
 *
 * 注意：auth_from 必须是 traecli（CLI 授权页），页面才会展示授权码；
 * 且 auth_callback_url 必须是 http://127.0.0.1:<port>/authorize 形态，
 * 否则 Trae 授权页会直接显示「登录失败 / 网络错误，请刷新页面重试。」
 */
export async function startTraeLogin() {
  cleanupExpired();
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const loginId = newLoginId('trae');
  const traceId = crypto.randomUUID();
  const machineId = crypto.createHash('sha256').update(`credit-atlas-login:${loginId}`).digest('hex').slice(0, 32);
  const deviceId = '0';
  const callback = TRAE_CALLBACK_URL;
  const params = new URLSearchParams({
    login_version: '1', auth_from: 'traecli', login_channel: 'native_ide', plugin_version: TRAE_PLUGIN_VERSION,
    auth_type: 'code', client_id: TRAE_CLIENT_ID, redirect: '0', login_trace_id: traceId,
    auth_callback_url: callback, machine_id: machineId, device_id: deviceId,
    x_device_id: deviceId, x_machine_id: machineId, x_device_type: 'linux', x_app_version: TRAE_APP_VERSION, x_app_type: 'stable',
    code_challenge: codeChallenge, code_challenge_method: 'S256', doubao_passport: '1', loginScope: 'toc',
  });
  const authUrl = `https://www.trae.cn/authorization?${params.toString()}`;
  sessions.set(loginId, {
    platform: 'Trae', loginId, codeVerifier, codeChallenge, traceId, machineId, deviceId,
    authUrl, authCode: '', state: loginId, callbackUrl: callback,
    createdAtMs: Date.now(), expiresAtMs: Date.now() + LOGIN_TTL_MS, done: false, error: '', server: null, port: 0,
  });
  return {
    ok: true, loginId, platform: 'Trae', authUrl, callbackUrl: callback, expiresInSec: Math.floor(LOGIN_TTL_MS / 1000), authMode: 'code',
    instruction: '打开授权链接并登录 Trae 账号，页面会显示 10 分钟有效的授权码；复制授权码粘贴到下方输入框，再点击「我已完成授权」。若授权后浏览器跳转到回调地址，页面会自动提交授权码。',
  };
}

/**
 * 处理 Trae 授权回调（浏览器完成授权后跳转携带 code/state）。
 * 平台内按 loginId/state 找回会话，把授权码写入会话；随后正常 pollLogin 即可换 token。
 */
export function acceptTraeCallback({ code, state, loginId } = {}) {
  const value = String(code || '').trim();
  if (!value) return { ok: false, error: '缺少授权码 code' };
  let id = String(loginId || '').trim();
  if (!id && state) {
    const raw = String(state).trim();
    id = raw;
    if (!sessions.has(id)) {
      // 兼容 state 可能是 JSON 或带前缀
      try {
        const parsed = JSON.parse(raw);
        id = String(parsed.loginId || parsed.login_id || parsed.state || raw);
      } catch { /* 原样 */ }
    }
  }
  let session = id ? sessions.get(id) : null;
  if (!session && state) {
    for (const s of sessions.values()) {
      if (s.platform !== 'Trae') continue;
      if (s.state && (s.state === state || s.traceId === state)) { session = s; break; }
    }
  }
  if (!session) return { ok: false, error: '找不到与该回调匹配的登录会话（可能已过期），请重新生成授权链接。' };
  if (session.platform !== 'Trae') return { ok: false, error: '该回调只用于 Trae 登录。' };
  if (session.done) return { ok: false, error: session.error || '该会话已结束，请重新生成授权链接。' };
  const submitted = submitLoginCode(session.loginId, value);
  if (!submitted.ok) return submitted;
  return { ok: true, loginId: session.loginId, state: session.loginId };
}

/** 提交用户在 Trae 授权页复制到的授权码。 */
export function submitLoginCode(loginId, code) {
  const session = sessions.get(loginId);
  if (!session) return { ok: false, error: '登录会话不存在或已过期，请重新生成授权链接。' };
  if (session.platform !== 'Trae') return { ok: false, error: '该平台无需填写授权码，请直接点击「我已完成授权」。' };
  if (session.done) return { ok: false, error: session.error || '该会话已结束，请重新生成授权链接。' };
  const value = String(code || '').trim();
  if (!value) return { ok: false, error: '请粘贴授权码后再提交。' };
  if (!/^[A-Za-z0-9._~+/=-]{8,4096}$/.test(value)) return { ok: false, error: '授权码格式不正确，请确认复制的是 Trae 授权页显示的完整授权码。' };
  session.authCode = value;
  return { ok: true };
}

async function pollTrae(session, fetchImpl) {
  if (!session.authCode) return { done: false, pendingMessage: '请先在浏览器完成授权，并把页面显示的授权码粘贴到输入框，再点「我已完成授权」。' };
  const exchange = async () => {
    const body = {
      ClientID: TRAE_CLIENT_ID, ClientSecret: '-', AuthCode: session.authCode, CodeVerifier: session.codeVerifier,
      DeviceInfo: { DeviceID: session.deviceId || '0', MachineID: session.machineId, PlatformCode: 'TRAE_CLI', DeviceType: 'PC', ClientVersion: TRAE_APP_VERSION },
      IDEVersion: TRAE_APP_VERSION,
    };
    const r = await fetchImpl(`${TRAE_HOST}${TRAE_EXCHANGE_PATH}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
    });
    const j = await readJsonBody(r);
    if (!j) return { ok: false, error: `Trae 换取令牌返回非 JSON（HTTP ${r.status}）` };
    const result = j.Result || j.data || {};
    const token = firstString(result, ['Token', 'token', 'AccessToken', 'access_token']);
    if (!token) {
      const em = j?.ResponseMetadata?.Error || {};
      const raw = em.Message || j?.message || '未返回 Token';
      const code = em.Code ? `（错误码 ${em.Code}）` : '';
      let hint = '';
      if (em.Code === '10101' || /无效参数/.test(raw)) hint = '：授权码可能已过期、已使用过，或与本次授权链接不是同一个会话；请重新生成授权链接并在 10 分钟内完成。';
      else if (em.Code === '20405') hint = '：平台要求设备证明（DeviceProof），请确认使用官方客户端或稍后重试。';
      return { ok: false, error: `Trae 换取令牌失败${code}${raw}${hint}` };
    }
    return { ok: true, result: { ...result, Token: token, RefreshToken: firstString(result, ['RefreshToken', 'refreshToken']), TokenExpireAt: result.TokenExpireAt, RefreshExpireAt: result.RefreshExpireAt } };
  };
  let exchanged;
  try { exchanged = await exchange(); } catch (e) { return { done: true, error: `Trae 换取令牌请求失败：${String(e.message || e).slice(0, 120)}` }; }
  if (!exchanged.ok) {
    // authCode 换 token 可能需要浏览器回调里带 state 之外的参数；若失败给出明确原因并结束
    return { done: true, error: exchanged.error };
  }
  const result = exchanged.result;
  const accessToken = result.Token;
  const refreshToken = result.RefreshToken || '';
  const expiresAtMs = expiryMs(result, ['TokenExpireAt', 'ExpireAt', 'expiresAt'], ['ExpiresIn', 'expiresIn']) || (Date.now() + 86400000);
  // 获取账号资料（GetUserInfo 使用 Cookie 会话或 token；失败则用 JWT 兜底）
  let info = {};
  try {
    const r = await fetchImpl(`${TRAE_HOST}/cloudide/api/v3/trae/GetUserInfo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Cloud-IDE-JWT ${accessToken}`, 'x-cloudide-token': accessToken },
      body: JSON.stringify({ ReqSource: 'IDE', IDEVersion: TRAE_APP_VERSION, GetUIDFusionInfo: true }), signal: AbortSignal.timeout(20000),
    });
    const j = await readJsonBody(r);
    info = j?.Result || j?.data || {};
  } catch { /* 用令牌身份兜底 */ }
  const jwt = jwtClaims(accessToken);
  const accountId = String(firstString(info, ['UserID', 'UserId', 'user_id', 'Uid', 'uid']) || firstString(jwt, ['data', 'id']) || firstString(jwt, ['sub']) || `trae_${Date.now().toString(36)}`);
  const accountName = firstString(info, ['ScreenName', 'Nickname', 'nickname', 'UserName']) || firstString(jwt, ['nickname']) || `Trae-${accountId.slice(-4)}`;
  return { done: true, account: { accessToken, refreshToken, expiresAtMs, userId: accountId, accountName, host: TRAE_HOST } };
}

// ================= 通用会话接口 =================

function cleanupExpired() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.expiresAtMs <= now && !session.done) {
      session.done = true;
      session.error = '授权会话已过期，请重新发起添加账号。';
      try { session.server?.close(); } catch { /* 忽略 */ }
    }
  }
}

/**
 * 轮询一次登录会话状态。
 * 返回 { state: 'pending'|'done'|'error', account?, error?, pendingMessage? }
 */
export async function pollLogin(loginId, { fetchImpl = fetch } = {}) {
  const session = sessions.get(loginId);
  if (!session) return { state: 'error', error: '登录会话不存在或已过期，请重新发起。' };
  if (session.done) {
    if (session.error) return { state: 'error', error: session.error };
    return { state: 'done', account: session.account };
  }
  if (session.expiresAtMs <= Date.now()) {
    session.done = true; session.error = '授权会话已过期，请重新发起。';
    try { session.server?.close(); } catch { /* 忽略 */ }
    return { state: 'error', error: session.error };
  }
  let result;
  try {
    result = session.platform === 'WorkBuddy' ? await pollWorkBuddy(session, fetchImpl) : await pollTrae(session, fetchImpl);
  } catch (e) {
    return { state: 'pending', pendingMessage: `检查授权状态时出错，稍后重试：${String(e.message || e).slice(0, 80)}` };
  }
  if (!result.done) return { state: 'pending', pendingMessage: result.pendingMessage || '等待浏览器完成授权…' };
  if (result.error) {
    session.done = true; session.error = result.error;
    try { session.server?.close(); } catch { /* 忽略 */ }
    return { state: 'error', error: result.error };
  }
  session.done = true; session.account = result.account;
  try { session.server?.close(); } catch { /* 忽略 */ }
  return { state: 'done', account: result.account };
}

/** 取消并清理一个登录会话。 */
export function cancelLogin(loginId) {
  const session = sessions.get(loginId);
  if (!session) return { ok: false, error: '登录会话不存在' };
  session.done = true;
  try { session.server?.close(); } catch { /* 忽略 */ }
  sessions.delete(loginId);
  return { ok: true };
}

/** 获取会话公开信息（不包含内部 verifier/token）。 */
export function getLogin(loginId) {
  const session = sessions.get(loginId);
  if (!session) return null;
  return { loginId, platform: session.platform, authUrl: session.authUrl, expiresAtMs: session.expiresAtMs, done: session.done, error: session.error || '', authMode: session.platform === 'Trae' ? 'code' : 'poll', codeSubmitted: !!session.authCode };
}

/** 测试用：重置所有会话。 */
export function resetLogins() {
  for (const session of sessions.values()) { try { session.server?.close(); } catch { /* 忽略 */ } }
  sessions.clear();
}

/** 测试用：直接注入一个会话。 */
export function seedLogin(loginId, session) {
  sessions.set(loginId, session);
}
