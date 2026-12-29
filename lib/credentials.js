// 凭据管理：查看状态、更新凭据、验证可用性
// 凭据文件位于 CRED_DIR（挂载的凭据目录），更新为原子写入。
// 明文 token 永不通过接口返回。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire as _createRequire } from 'node:module';
const _require = _createRequire(import.meta.url);
const require = _require;

const credDir = () => process.env.CRED_DIR || '/app/credentials';
const TRAE_FILE = () => path.join(credDir(), '.trae-auth.cn.json');
const WB_VAULT_DIR = () => path.join(credDir(), 'workbuddy-vault/cn');

function atomicWrite(file, content) {
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

/** 从 accessToken（JWT）的 payload 取登录手机号（WorkBuddy 的 preferred_username）。 */
function jwtPhone(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return '';
    const json = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    const v = String(json.preferred_username || json.phone_number || json.phone || '');
    return /^1[3-9]\d{9}$/.test(v) ? v : '';
  } catch { return ''; }
}

/** 列出所有凭据条目（脱敏），并标注是否可用 */
export function listCredentials() {
  const out = [];
  // Trae 凭据池读取（同账号多条历史条目只标记 duplicated）
  try {
    const pool = readJson(path.join(credDir(), '.trae-auth.cn.json'));
    const seen = new Set();
    for (const c of pool.credentials || []) {
      const key = String(c.accountName);
      const dup = seen.has(key);
      seen.add(key);
      out.push({
        platform: 'Trae', account: c.accountName, accountId: c.userId,
        file: '.trae-auth.cn.json', masked: mask(c.accessToken),
        expiresAtMs: c.expiresAtMs, duplicated: dup,
        refreshable: !!c.refreshToken && c.refreshRevoked !== true,
        refreshRevoked: c.refreshRevoked === true,
      });
    }
  } catch (e) { out.push({ platform: 'Trae', error: String(e).slice(0, 80) }); }
  // WorkBuddy vault 目录逐文件读取
  try {
    const dir = WB_VAULT_DIR();
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
      const d = readJson(path.join(dir, f));
      out.push({
        platform: 'WorkBuddy', account: d.account?.nickname || f.replace('.json', ''),
        accountId: d.account?.uid || '', file: `workbuddy-vault/cn/${f}`,
        phone: jwtPhone(d.auth?.accessToken),
        masked: mask(d.auth?.accessToken), expiresAtMs: d.auth?.expiresAt,
        domain: d.auth?.domain,
        refreshable: !!d.auth?.refreshToken && d.auth?.refreshRevoked !== true,
        refreshRevoked: d.auth?.refreshRevoked === true,
      });
    }
  } catch (e) { out.push({ platform: 'WorkBuddy', error: String(e).slice(0, 80) }); }
  // MiniMax
  try {
    const pool = readJson(path.join(credDir(), '.minimax-code-pool.json'));
    for (const a of pool.accounts || []) {
      out.push({
        platform: 'MiniMax', account: a.label || '', accountId: a.id || '',
        file: '.minimax-code-pool.json', masked: mask(a.credential?.accessToken),
        expiresAtMs: a.credential?.expiresAtMs,
        refreshable: !!a.credential?.refreshToken,
      });
    }
  } catch (e) { out.push({ platform: 'MiniMax', error: String(e).slice(0, 80) }); }
  return out;
}

/** 内置插件凭据汇总（供 reloadAccounts 合并；避免核心写死平台名）。 */
export function listProviderCredentials() {
  const out = [];
  try {
    const { listProviderPlugins } = require('./providers/registry.js');
    for (const pl of listProviderPlugins()) {
      if (pl.custom || !pl.credentials?.list || ['workbuddy', 'trae', 'minimax'].includes(pl.id)) continue;
      for (const item of pl.credentials.list() || []) out.push(item);
    }
  } catch { /* 注册表加载失败时忽略 */ }
  return out;
}

function mask(v) {
  if (!v || typeof v !== 'string') return '';
  return v.length <= 12 ? '****' : `${v.slice(0, 6)}…${v.slice(-4)}(len=${v.length})`;
}

/** 用候选 token 实际调用平台接口验证可用性 */
export async function verifyCredential(platform, { accessToken, refreshToken, label }) {
  try {
    if (platform === 'MiniMax') {
      const r = await fetch('https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info', {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: '{}',
      });
      if (!r.ok) return { ok: false, status: r.status, error: '鉴权失败' };
      const j = await r.json();
      const cr = j.op_credit_summary || {};
      return { ok: true, status: 200, hasTokenPlan: j.has_token_plan === true,
        subscriptionType: j.subscription_type,
        free: Number(cr.free_remaining_amount ?? 0),
        purchased: Number(cr.purchased_remaining_amount ?? 0) };
    }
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
  const dir = WB_VAULT_DIR();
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
  const file = TRAE_FILE();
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


// ---------- 手动账号导入 / 删除（控制台账号管理使用，不依赖外部同步） ----------

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function safeFileName(value) {
  return String(value || '').replace(/[^a-zA-Z0-9._-\u4e00-\u9fff]/g, '_').slice(0, 80) || 'account';
}

/** 把用户填写的 WorkBuddy 凭据写入 vault 文件并返回账号信息。 */
export async function importWorkBuddy(input = {}) {
  const token = String(input.accessToken || '').trim();
  if (!token) return { ok: false, error: '请填写 WorkBuddy accessToken' };
  const account = String(input.account || input.nickname || '').trim() || ('wb-' + crypto.randomBytes(3).toString('hex'));
  const accountId = String(input.accountId || input.uid || '').trim() || `manual_${crypto.randomBytes(6).toString('hex')}`;
  const domain = String(input.domain || 'www.codebuddy.cn').trim() || 'www.codebuddy.cn';
  const expiresAtSec = input.expiresAt !== undefined
    ? Number(input.expiresAt)
    : (input.expiresAtMs ? Math.floor(Number(input.expiresAtMs) / 1000) : Math.floor(Date.now() / 1000) + 28 * 86400);
  const dir = WB_VAULT_DIR();
  ensureDir(dir);
  // 按 accountId 找到已有文件则覆盖，否则按安全文件名新建
  let targetFile = null;
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
    try {
      const d = readJson(path.join(dir, f));
      if (String(d.account?.uid) === accountId || String(d.accountId) === accountId) { targetFile = path.join(dir, f); break; }
    } catch { /* 忽略损坏文件 */ }
  }
  if (!targetFile) targetFile = path.join(dir, `${safeFileName(account)}.json`);
  let doc = null;
  try { doc = readJson(targetFile); } catch { doc = null; }
  const next = {
    version: 1,
    accountId: doc?.accountId || accountId,
    refreshedAtMs: Date.now(),
    ...(doc || {}),
    auth: (() => { const a = { ...(doc?.auth || {}) }; delete a.refreshRevoked; delete a.refreshRevokedAt; return { ...a, accessToken: token, expiresAt: expiresAtSec, lastRefreshTime: Date.now(), domain, ...(input.refreshToken ? { refreshToken: String(input.refreshToken) } : {}) }; })(),
    account: { ...(doc?.account || {}), uid: accountId, nickname: account },
  };
  atomicWrite(targetFile, JSON.stringify(next, null, 2));
  return { ok: true, platform: 'WorkBuddy', account, accountId, file: path.basename(targetFile), masked: mask(token) };
}

/** 把用户填写的 Trae 凭据写入 .trae-auth.cn.json（同 userId/accountName 去重覆盖）。 */
export async function importTrae(input = {}) {
  const token = String(input.accessToken || '').trim();
  if (!token) return { ok: false, error: '请填写 Trae accessToken' };
  const account = String(input.account || input.accountName || '').trim() || ('trae-' + crypto.randomBytes(3).toString('hex'));
  const accountId = String(input.accountId || input.userId || '').trim() || `manual_${crypto.randomBytes(6).toString('hex')}`;
  const host = String(input.host || 'https://api.trae.cn').trim() || 'https://api.trae.cn';
  const expiresAtMs = input.expiresAtMs !== undefined
    ? Number(input.expiresAtMs)
    : (input.expiresAt ? Number(input.expiresAt) * (Number(input.expiresAt) < 1e12 ? 1000 : 1) : Date.now() + 86400000);
  const file = TRAE_FILE();
  ensureDir(path.dirname(file));
  let pool = { version: 2, credentials: [] };
  try { pool = readJson(file); } catch { /* 新建 */ }
  if (!Array.isArray(pool.credentials)) pool.credentials = [];
  const idx = pool.credentials.findIndex(c => String(c.userId) === accountId || c.accountName === account);
  const prev = idx >= 0 ? { ...pool.credentials[idx] } : {};
  delete prev.refreshRevoked; delete prev.refreshRevokedAt;
  const record = {
    ...prev,
    accessToken: token,
    userId: accountId,
    accountName: account,
    host,
    expiresAtMs,
    edition: input.edition || 'cn',
    source: 'manual',
    ...(input.refreshToken ? { refreshToken: String(input.refreshToken) } : {}),
  };
  if (idx >= 0) pool.credentials[idx] = record; else pool.credentials.push(record);
  pool.version = pool.version ?? 2;
  atomicWrite(file, JSON.stringify(pool, null, 2));
  return { ok: true, platform: 'Trae', account, accountId, file: '.trae-auth.cn.json', masked: mask(token) };
}

/** 统一入口：按平台导入凭据（控制台手动添加账号）。 */
export async function importCredential(input = {}) {
  const platform = String(input.platform || '').toLowerCase();
  if (platform === 'workbuddy') return importWorkBuddy(input);
  if (platform === 'trae') return importTrae(input);
  if (platform === 'minimax') return importMiniMax(input);
  return { ok: false, error: '仅支持 WorkBuddy、Trae 或 MiniMax 账号' };
}

export function importMiniMax(input = {}) {
  const token = String(input.accessToken || '').trim();
  if (!token) return { ok: false, error: '缺少 accessToken' };
  const file = path.join(credDir(), '.minimax-code-pool.json');
  let pool = { accounts: [] };
  try { pool = readJson(file); } catch { /* 首次创建 */ }
  if (!Array.isArray(pool.accounts)) pool.accounts = [];
  const label = String(input.account || input.accountName || '').trim() || `MiniMax-${Date.now().toString(36)}`;
  const accountId = String(input.accountId || '').trim() || `mm-${crypto.createHash('sha256').update(token).digest('hex').slice(0, 12)}`;
  const cred = {
    schemaVersion: 1,
    clientId: String(input.clientId || 'mcode-public'),
    scopes: Array.isArray(input.scopes) ? input.scopes : ['agent.default'],
    audience: String(input.audience || 'agent-backend'),
    accessToken: token,
    refreshToken: String(input.refreshToken || '').trim(),
    expiresAtMs: input.expiresAtMs || null,
    obtainedAtMs: Date.now(),
  };
  const idx = pool.accounts.findIndex(a => String(a.id) === accountId || String(a.label) === label);
  if (idx >= 0) pool.accounts[idx] = { ...pool.accounts[idx], label, id: accountId, credential: cred, lastClaimDay: null };
  else pool.accounts.push({ id: accountId, label, credential: cred, lastClaimDay: null });
  atomicWrite(file, JSON.stringify(pool, null, 2));
  return { ok: true, platform: 'MiniMax', account: label, accountId, file: '.minimax-code-pool.json', masked: mask(token) };
}

/** 从本服务凭据池删除一个账号（凭据文件一并移除）。 */
export async function deleteCredential({ platform, account, accountId } = {}) {
  const p = String(platform || '').toLowerCase();
  if (p === 'trae') {
    const file = TRAE_FILE();
    let pool;
    try { pool = readJson(file); } catch { return { ok: false, error: '凭据文件不存在' }; }
    const before = (pool.credentials || []).length;
    pool.credentials = (pool.credentials || []).filter(c => !(
      (accountId && String(c.userId) === String(accountId)) || (account && c.accountName === account)
    ));
    if (pool.credentials.length === before) return { ok: false, error: '账号不存在' };
    atomicWrite(file, JSON.stringify(pool, null, 2));
    return { ok: true, platform: 'Trae', removed: before - pool.credentials.length };
  }
  if (p === 'workbuddy') {
    const dir = WB_VAULT_DIR();
    let files = [];
    try { files = fs.readdirSync(dir).filter(x => x.endsWith('.json')); } catch { return { ok: false, error: '凭据目录不存在' }; }
    let removed = 0;
    for (const f of files) {
      const full = path.join(dir, f);
      let d; try { d = readJson(full); } catch { continue; }
      if ((accountId && String(d.account?.uid) === String(accountId)) || (account && d.account?.nickname === account)) {
        fs.rmSync(full, { force: true });
        removed++;
      }
    }
    if (!removed) return { ok: false, error: '账号不存在' };
    return { ok: true, platform: 'WorkBuddy', removed };
  }
  if (p === 'minimax') {
    const file = path.join(credDir(), '.minimax-code-pool.json');
    let pool;
    try { pool = readJson(file); } catch { return { ok: false, error: '凭据文件不存在' }; }
    const before = (pool.accounts || []).length;
    pool.accounts = (pool.accounts || []).filter(a => !(
      (accountId && String(a.id) === String(accountId)) || (account && String(a.label) === String(account))
    ));
    if (pool.accounts.length === before) return { ok: false, error: '账号不存在' };
    atomicWrite(file, JSON.stringify(pool, null, 2));
    return { ok: true, platform: 'MiniMax', removed: before - pool.accounts.length };
  }
  return { ok: false, error: '仅支持 WorkBuddy、Trae 或 MiniMax 账号' };
}
