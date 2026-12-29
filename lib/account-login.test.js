// 账号授权登录（设备码/授权链接模式）单元测试：全部网络请求由测试内 stub 提供，不访问外网。
import test from 'node:test';
import assert from 'node:assert/strict';
import { startWorkBuddyLogin, startTraeLogin, pollLogin, cancelLogin, getLogin, resetLogins, submitLoginCode } from './account-login.js';

const jsonResponse = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

test('WorkBuddy 授权链接登录：生成链接 → 轮询待授权 → 授权完成返回令牌与账号', async t => {
  resetLogins();
  t.after(resetLogins);
  let tokenPolls = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/v2/plugin/auth/state')) {
      return jsonResponse({ code: 0, data: { state: 'st-test-123', authUrl: 'https://www.codebuddy.cn/login?platform=workbuddy&state=st-test-123' } });
    }
    if (u.includes('/v2/plugin/auth/token')) {
      tokenPolls += 1;
      if (tokenPolls === 1) return jsonResponse({ code: 11217, msg: 'login ing...' });
      return jsonResponse({ code: 0, data: { accessToken: 'wb-access-token', refreshToken: 'wb-refresh-token', expiresIn: 3600, domain: 'www.codebuddy.cn' } });
    }
    if (u.includes('/v2/plugin/account')) {
      return jsonResponse({ code: 0, data: { uid: 'uid-wb-001', nickname: '测试WorkBuddy', uin: 'uin-1' } });
    }
    throw new Error('未预期的请求：' + u);
  };
  const started = await startWorkBuddyLogin({ fetchImpl });
  assert.equal(started.ok, true);
  assert.equal(started.platform, 'WorkBuddy');
  assert.equal(started.authUrl, 'https://www.codebuddy.cn/login?platform=workbuddy&state=st-test-123');
  assert.ok(started.loginId.startsWith('wb_'));
  // 第一次轮询：待授权
  const p1 = await pollLogin(started.loginId, { fetchImpl });
  assert.equal(p1.state, 'pending');
  // 第二次轮询：授权完成
  const p2 = await pollLogin(started.loginId, { fetchImpl });
  assert.equal(p2.state, 'done');
  assert.equal(p2.account.accessToken, 'wb-access-token');
  assert.equal(p2.account.refreshToken, 'wb-refresh-token');
  assert.equal(p2.account.uid, 'uid-wb-001');
  assert.equal(p2.account.nickname, '测试WorkBuddy');
  // 会话完成后再次轮询仍返回完成态（幂等）
  const p3 = await pollLogin(started.loginId, { fetchImpl });
  assert.equal(p3.state, 'done');
  assert.equal(p3.account.uid, 'uid-wb-001');
});

test('Trae 授权链接登录：生成 PKCE 授权链接 → 提交授权码 → 轮询换取令牌与账号', async t => {
  resetLogins();
  t.after(resetLogins);
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/cloudide/api/v3/trae/oauth/ExchangeToken')) {
      const body = JSON.parse(init.body || '{}');
      assert.equal(body.ClientID, 'ono9krqynydwx5');
      assert.equal(body.AuthCode, 'auth-code-xyz');
      assert.ok(body.CodeVerifier && body.CodeVerifier.length >= 40, '必须携带 PKCE code_verifier');
      assert.equal(body.DeviceInfo.PlatformCode, 'TRAE_CLI');
      return jsonResponse({ Result: { Token: 'trae-access-token', RefreshToken: 'trae-refresh-token', TokenExpireAt: Date.now() + 86400000 } });
    }
    if (u.includes('/cloudide/api/v3/trae/GetUserInfo')) {
      return jsonResponse({ Result: { UserID: 4056568110776816, ScreenName: 'Fireabyss' } });
    }
    throw new Error('未预期的请求：' + u);
  };
  const started = await startTraeLogin();
  assert.equal(started.ok, true);
  assert.equal(started.platform, 'Trae');
  assert.equal(started.authMode, 'code');
  const authUrl = new URL(started.authUrl);
  assert.equal(authUrl.origin + authUrl.pathname, 'https://www.trae.cn/authorization');
  assert.equal(authUrl.searchParams.get('client_id'), 'ono9krqynydwx5');
  assert.equal(authUrl.searchParams.get('auth_from'), 'traecli');
  assert.equal(authUrl.searchParams.get('auth_type'), 'code');
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authUrl.searchParams.get('code_challenge'));
  assert.equal(authUrl.searchParams.get('loginScope'), 'toc');
  // Trae 授权页只接受 http://127.0.0.1:<port>/authorize 形态的回调地址；任何 LAN/公网地址都会直接显示「登录失败 / 网络错误」
  assert.match(authUrl.searchParams.get('auth_callback_url'), /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/authorize$/);
  // 未提交授权码时轮询为等待
  const p1 = await pollLogin(started.loginId, { fetchImpl });
  assert.equal(p1.state, 'pending');
  // 提交授权码
  assert.equal(submitLoginCode(started.loginId, '').ok, false);
  assert.equal(submitLoginCode(started.loginId, 'auth-code-xyz').ok, true);
  assert.equal(getLogin(started.loginId).codeSubmitted, true);
  // 轮询完成并换取令牌
  const p2 = await pollLogin(started.loginId, { fetchImpl });
  assert.equal(p2.state, 'done', JSON.stringify(p2));
  assert.equal(p2.account.accessToken, 'trae-access-token');
  assert.equal(p2.account.refreshToken, 'trae-refresh-token');
  assert.equal(p2.account.userId, '4056568110776816');
  assert.equal(p2.account.accountName, 'Fireabyss');
});

test('授权会话取消与查询：取消后不可再完成，未知会话返回错误', async t => {
  resetLogins();
  t.after(resetLogins);
  const fetchImpl = async () => jsonResponse({ code: 0, data: { state: 'st-cancel', authUrl: 'https://www.codebuddy.cn/login?state=st-cancel' } });
  const started = await startWorkBuddyLogin({ fetchImpl });
  assert.equal(getLogin(started.loginId).platform, 'WorkBuddy');
  assert.equal(cancelLogin(started.loginId).ok, true);
  assert.equal(getLogin(started.loginId), null);
  const unknown = await pollLogin('not-exist');
  assert.equal(unknown.state, 'error');
});
