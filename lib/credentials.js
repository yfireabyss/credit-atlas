// 凭据管理：查看状态、更新凭据、验证可用性
// 凭据文件位于 CRED_DIR（挂载的凭据目录），更新为原子写入。
// 明文 token 永不通过接口返回。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CRED_DIR = process.env.CRED_DIR || '/app/credentials';

function atomicWrite(file, content) {
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

/** 列出所有凭据条目（脱敏），并标注是否可用 */
export function listCredentials() {
  const out = [];
  // Trae
  try {
    const pool = readJson(path.join(CRED_DIR, '.trae-auth.cn.json'));
    const seen = new Set();
    for (const c of pool.credentials || []) {
      const key = String(c.accountName);
      const dup = seen.has(key);
      seen.add(key);
      out.push({
        platform: 'Trae', account: c.accountName, accountId: c.userId,
        file: '.trae-auth.cn.json', masked: mask(c.accessToken),
        expiresAtMs: c.expiresAtMs, duplicated: dup,
      });
    }
  } catch (e) { out.push({ platform: 'Trae', error: String(e).slice(0, 80) }); }
  // WorkBuddy
  try {
    const dir = path.join(CRED_DIR, 'workbuddy-vault/cn');
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
      const d = readJson(path.join(dir, f));
      out.push({
        platform: 'WorkBuddy', account: d.account?.nickname || f.replace('.json', ''),
        accountId: d.account?.uid || '', file: `workbuddy-vault/cn/${f}`,
        masked: mask(d.auth?.accessToken), expiresAtMs: d.auth?.expiresAt,
        domain: d.auth?.domain,
      });
    }
  } catch (e) { out.push({ platform: 'WorkBuddy', error: String(e).slice(0, 80) }); }
  return out;
}

function mask(v) {
  if (!v || typeof v !== 'string') return '';
  return v.length <= 12 ? '****' : `${v.slice(0, 6)}…${v.slice(-4)}(len=${v.length})`;
}

/** 用候选 token 实际调用平台接口验证可用性 */
export async function verifyCredential(platform, { accessToken, refreshToken, label }) {
  try {
    if (platform === 'Trae') {
      const r = await fetch('https://api.trae.cn/trae/api/v1/pay/query_user_usage_group_by_session', {
        method: 'POST',
        headers: {
          Authorization: `Cloud-IDE-JWT ${accessToken}`, 'X-Ide-Token': accessToken,
          'x-plugin-channel': 'icube-ai', 'User-Agent': 'Trae/0.1.51',
          'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
          'x-app-version-code': '0.1.51', 'x-ide-version-code': '0.1.51',
          'x-custom-trace-id': crypto.randomBytes(16).toString('hex'),
          'request-traffic-type': 'prod', 'Content-Type': 'application/json',
          Origin: 'https://www.trae.cn', Referer: 'https://www.trae.cn/',
        },
        body: JSON.stringify({
          start_time: Math.floor(Date.now() / 1000) - 86400,
          end_time: Math.floor(Date.now() / 1000),
          page_size: 1, page_num: 1, usage_type: [7],
        }),
      });
      if (!r.ok) return { ok: false, status: r.status, error: '鉴权失败' };
      const j = await r.json();
      return { ok: true, status: 200, totalRecords: j.total ?? null };
    }
    return { ok: false, error: '不支持的平台' };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 120) };
  }
}

export function updateWorkBuddyCredential(payload) {
  const { accountId, account, accessToken, expiresAt } = payload;
  const dir = path.join(CRED_DIR, 'workbuddy-vault/cn');
  const files = fs.readdirSync(dir).filter(x => x.endsWith('.json'));
  let target = null;
  for (const f of files) {
    const d = readJson(path.join(dir, f));
    if ((accountId && d.account?.uid === accountId) || (account && d.account?.nickname === account)) {
      target = { f, d };
      break;
    }
  }
  if (!target) return { ok: false, error: '账号不存在' };
  target.d.auth.accessToken = accessToken;
  if (expiresAt) target.d.auth.expiresAt = expiresAt;
  atomicWrite(path.join(dir, target.f), JSON.stringify(target.d, null, 2));
  return { ok: true, account: target.d.account?.nickname, file: target.f,
    masked: mask(accessToken) };
}

/** 更新 Trae 池中某账号的 accessToken */
export function updateTraeCredential(payload) {
  const { accountId, account, accessToken, expiresAtMs } = payload;
  const file = path.join(CRED_DIR, '.trae-auth.cn.json');
  const pool = readJson(file);
  const accts = pool.credentials || [];
  const idx = accts.findIndex(c =>
    (accountId && String(c.userId) === String(accountId)) || (account && c.accountName === account));
  if (idx < 0) return { ok: false, error: '账号不存在' };
  accts[idx].accessToken = accessToken;
  if (expiresAtMs) accts[idx].expiresAtMs = expiresAtMs;
  // 同步所有同账号的旧条目，避免残留过期 token
  let synced = 0;
  for (const c of accts) {
    if (c.accountName === accts[idx].accountName && c !== accts[idx]) {
      c.accessToken = accessToken;
      if (expiresAtMs) c.expiresAtMs = expiresAtMs;
      synced++;
    }
  }
  atomicWrite(file, JSON.stringify(pool, null, 2));
  return { ok: true, account: accts[idx].accountName, synced, masked: mask(accessToken) };
}
