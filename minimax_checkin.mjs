#!/usr/bin/env node
/**
 * MiniMax Code 每日签到（国内版 agent.minimaxi.com 官方协议复刻）
 *
 * 背景（2026-12-19 实测结论）：
 *   MiniMax Code 客户端的签到请求并不是简单的 Bearer + signin/claim。
 *   少任何一个要素，服务端都会「返回成功但不发积分」——
 *   HTTP 200 + base_resp.ok + claim_result=1，但 3 秒后 signin/status 回退成
 *   status=2（可领取），credit/details 账本没有新批次，余额不变。
 *   这就是 12-17 ~ 12-19 连续三天看板「MiniMax 今日获取 0」的真因：
 *   插件以为签成功了（还写了 lastClaimDay），平台根本没发。
 *
 * 完整要素（复刻自 MiniMax-AI/minimax-code 开源仓库
 * packages/tui/src/runtime/public-gateway.ts + packages/tui/src/checkin/http-gateway.ts 的协议实现，以下为请求签名所需字段）：
 *   1. 域名    https://agent.minimaxi.com  （不是 agent.minimax.cn / code.minimax.cn）
 *   2. query   device_platform=browser-free 的一整套客户端指纹参数，其中 user_id 必填
 *   3. yy 头   md5(encodeURIComponent(pathWithQuery) + '_' + body + md5(nowMs) + 'ooui')
 *   4. x-timestamp  秒级时间戳
 *   5. x-signature = md5(second + 'I*7Cf%WZ#S&%1RlZJ&C2' + body)（请求签名）
 *   6. User-Agent 固定为 MiniMaxCode
 *   7. timezone_id 固定为 Asia/Shanghai
 *
 * 用法： node minimax_checkin.mjs [--dry]
 * 退出码：0 = 至少一个账号签到成功或本来就已领；1 = 有账号失败
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const ORIGIN = 'https://agent.minimaxi.com';
const AUTH_HOST = 'https://account.minimax.cn';
const LEDGER_HOST = 'https://agent.minimax.cn';
const TOKEN_PATH = '/oauth2/token';
const CLIENT_ID = 'mcode-public';
const SCOPES = 'agent.default';
const AUDIENCE = 'agent-backend';
const APP_VERSION = '0.8.5';
const TZ = 'Asia/Shanghai';
const DRY = process.argv.includes('--dry');

const HOME = os.homedir();
const POOL_FILE = path.join(HOME, '.dsh', '.minimax-code-pool.json');
const AUTH_FILE = path.join(HOME, '.minimax', 'auth', 'prod', 'cn', 'mcode-public', 'auth.json');

const md5 = (v) => crypto.createHash('md5').update(v).digest('hex');

function log(...a) { console.log(...a); }

/** 按官方 public-gateway.ts 复刻请求构造 */
function buildRequest(pathname, body, token, realUserID, nowMs = Date.now()) {
  const url = new URL(ORIGIN + pathname);
  url.search = new URLSearchParams({
    device_platform: 'web',
    biz_id: '3',
    app_id: '3001',
    version_code: '22201',
    is_desktop: '1',
    desktop_version: APP_VERSION,
    unix: String(nowMs),
    timezone_offset: String(new Date().getTimezoneOffset() * -60),
    sys_language: 'zh',
    lang: 'zh',
    device_id: '0',
    os_name: process.platform,
    browser_name: 'mcode',
    user_id: String(realUserID || ''),
    client: 'mcode',
    timezone_id: TZ,
  }).toString();
  const pathWithSearch = `${url.pathname}${url.search}`;
  const second = Math.floor(nowMs / 1000);
  const yyBody = body ?? '{}';
  const signatureBody = body ?? '';
  return {
    url: url.toString(),
    body,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'MiniMaxCode',
      Authorization: `Bearer ${token}`,
      yy: md5(`${encodeURIComponent(pathWithSearch)}_${yyBody}${md5(String(nowMs))}ooui`),
      'x-timestamp': String(second),
      'x-signature': md5(`${second}I*7Cf%WZ#S&%1RlZJ&C2${signatureBody}`),
    },
  };
}

/** 取账号 realUserID（签到 query 的 user_id 要用） */
async function fetchRealUserID(token) {
  const rq = buildRequest('/v1/api/user/info', undefined, token, '');
  const r = await fetch(rq.url, { method: 'GET', headers: rq.headers, signal: AbortSignal.timeout(25_000) });
  if (!r.ok) throw new Error(`user/info HTTP ${r.status}`);
  const j = await r.json();
  const ui = j?.data?.userInfo || j?.data?.user_info || j?.userInfo || {};
  return String(ui.realUserID || ui.real_user_id || '');
}

/** refreshToken 一次性轮换，刷新后必须写回原处 */
async function refreshCredential(cred) {
  if (!cred.refreshToken) throw new Error('没有 refreshToken，需重新登录');
  const r = await fetch(AUTH_HOST + TOKEN_PATH, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: cred.refreshToken,
      client_id: cred.clientId || CLIENT_ID,
      scope: (cred.scopes || [SCOPES]).join(' '),
      audience: cred.audience || AUDIENCE,
    }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!r.ok) throw new Error(`续期失败 HTTP ${r.status}`);
  const j = await r.json();
  const token = j.access_token || j.accessToken;
  if (!token) throw new Error('续期响应里没有 access_token');
  const now = Date.now();
  return {
    ...cred,
    accessToken: token,
    refreshToken: j.refresh_token || j.refreshToken || cred.refreshToken,
    expiresAtMs: j.expires_in ? now + Number(j.expires_in) * 1000 : undefined,
    obtainedAtMs: now,
  };
}

/** 平台额度包账本（用于确认积分真的到账，而不是只看接口返回） */
async function readLedger(token) {
  const r = await fetch(`${LEDGER_HOST}/minimax-cloud/api/v1/credit/details?page_number=1&page_size=100`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(25_000),
  });
  if (!r.ok) throw new Error(`credit/details HTTP ${r.status}`);
  const j = await r.json();
  return (j.details || []).map((e) => ({
    g: Number(e.granted_at_ms || 0),
    amt: Number(e.granted_amount || 0),
    rem: Number(e.remaining_amount || 0),
  }));
}
const balanceOf = (lots) => lots.reduce((s, x) => s + x.rem, 0);

/** 加载全部账号：号池（多号）+ 一键打卡的单一登录态 */
function loadTargets() {
  const targets = [];
  if (fs.existsSync(POOL_FILE)) {
    const pool = JSON.parse(fs.readFileSync(POOL_FILE, 'utf8'));
    for (const a of pool.accounts || []) {
      if (!a.credential?.accessToken) continue;
      targets.push({
        label: a.label || a.id,
        credential: a.credential,
        save: (c) => { a.credential = c; },
      });
    }
    targets.poolDoc = { file: POOL_FILE, data: pool };
  }
  if (fs.existsSync(AUTH_FILE)) {
    const doc = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
    for (const [key, rec] of Object.entries(doc.records || {})) {
      if (!rec.accessToken) continue;
      targets.push({
        label: 'mcode-auth/' + key.split('\u0000').slice(-1)[0].slice(0, 8),
        credential: rec,
        save: (c) => {
          rec.accessToken = c.accessToken;
          rec.refreshToken = c.refreshToken;
          rec.expiresAtMs = c.expiresAtMs;
          rec.obtainedAtMs = c.obtainedAtMs;
        },
      });
    }
    targets.authDoc = { file: AUTH_FILE, data: doc };
  }
  return targets;
}

async function main() {
  const targets = loadTargets();
  if (!targets.length) {
    log('❌ 没有找到任何 MiniMax 凭据');
    process.exit(1);
  }
  const results = [];
  for (const t of targets) {
    const row = { label: t.label, ok: false, gained: 0, message: '' };
    try {
      let cred = t.credential;
      // token 快到期（剩 5 分钟内）或已过期 → 先续期
      if (cred.expiresAtMs && cred.expiresAtMs - Date.now() < 5 * 60_000) {
        cred = await refreshCredential(cred);
        t.save(cred);
        row.message = '已续期 ';
      }
      // 2026-12-23 修：号池 token 的 expiresAtMs 可能尚未到期，但服务端已 401
      // （refreshToken 被别处轮换 / 服务端提前吊销）。此时必须强制续期再重试，
      // 否则会连着多天报 401 而号池文件看起来「有效」。
      let token = cred.accessToken;
      let realUserID = null;
      try {
        realUserID = await fetchRealUserID(token);
      } catch (e) {
        if (String(e).includes('401')) {
          cred = await refreshCredential(cred);
          t.save(cred);
          token = cred.accessToken;
          realUserID = await fetchRealUserID(token);
          row.message += '401后强制续期 ';
        } else {
          throw e;
        }
      }
      const stReq = buildRequest('/minimax-cloud/api/v1/signin/status', undefined, token, realUserID);
      const stRes = await fetch(stReq.url, { method: 'GET', headers: stReq.headers, signal: AbortSignal.timeout(25_000) });
      const stJson = await stRes.json();
      const today = (stJson?.data?.days || []).find((d) => d.is_today);
      row.dayNo = today?.day_no;
      row.status = today?.status;
      row.points = today?.points;
      if (today?.status === 3) {
        row.ok = true; row.message += '今天已领取';
        results.push(row); continue;
      }
      if (today?.status !== 2) {
        row.message += `今天不可领取(status=${today?.status})`;
        results.push(row); continue;
      }
      if (DRY) {
        row.message += `可领取 ${today?.points} 分（dry-run，未领）`;
        results.push(row); continue;
      }
      const before = await readLedger(token);
      const clReq = buildRequest('/minimax-cloud/api/v1/signin/claim', '{}', token, realUserID);
      const clRes = await fetch(clReq.url, {
        method: 'POST', headers: clReq.headers, body: '{}', signal: AbortSignal.timeout(30_000),
      });
      const clJson = await clRes.json();
      row.claimResult = clJson?.data?.claim_result;
      row.baseResp = clJson?.base_resp?.status_msg;
      // 关键：不看接口返回，看账本有没有真到账
      await new Promise((r) => setTimeout(r, 5000));
      const after = await readLedger(token);
      row.gained = balanceOf(after) - balanceOf(before);
      row.ok = row.gained > 0;
      row.message += row.ok ? `第${today.day_no}天 +${row.gained.toFixed(2)} 分` : '接口返回成功但账本无到账';
    } catch (e) {
      row.message = '异常: ' + String(e).slice(0, 120);
    }
    results.push(row);
  }
  // 写回凭据（refreshToken 一次性轮换，刷新后必须落盘）
  // 用 loadTargets 时读到的内存对象，不能重新读文件，否则会覆盖刚刷新的 token。
  for (const doc of [targets.poolDoc, targets.authDoc]) {
    if (!doc || !doc.file) continue;
    try {
      fs.writeFileSync(doc.file, JSON.stringify(doc.data, null, 2));
    } catch (e) { log('⚠ 凭据写回失败', doc.file, String(e).slice(0, 80)); }
  }
  // 2026-12-23：把权威号池推送到 office 的快照服务权威副本。
  // office 已停用自动刷新/签到，DSH 插件内存态仍可能覆盖它自己的号池文件，
  // 因此快照服务只读这个独立副本，避免旧 token 反向污染 T430 看板。
  if (targets.poolDoc && !DRY) {
    try {
      const { execFileSync } = await import('node:child_process');
      execFileSync('ssh', [
        '-F', path.join(HOME, '.ssh', 'config'), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
        'office', 'mkdir -p ~/.dsh/authoritative && cat > ~/.dsh/authoritative/.minimax-code-pool.json',
      ], { input: JSON.stringify(targets.poolDoc.data, null, 2), timeout: 20_000 });
    } catch (e) { log('⚠ 权威号池推送 office 失败', String(e).slice(0, 100)); }
  }
  for (const r of results) {
    log(`  ${r.ok ? '✅' : '⚠️ '} ${r.label}: ${r.message}`);
  }
  const gained = results.reduce((s, r) => s + r.gained, 0);
  const failed = results.filter((r) => !r.ok && !r.message.includes('已领取')).length;
  log(`\n合计新得 +${gained.toFixed(2)} 分；失败 ${failed} / ${results.length}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error('致命错误', e); process.exit(1); });
