// 鉴权与凭据管理
// - 多用户：用户名/密码（口令哈希存储，明文只在环境变量种子中）
// - API Key：可创建/冻结/恢复/设作用域，用于 MCP 客户端（DSH / Claude 等）免登录调用
// - 审计：每次 API/MCP 调用留痕（谁、何时、调用了什么）
// - 限流：按 token 的滑动窗口计数，防滥用
import fs from 'node:fs';
import crypto from 'node:crypto';

const USERS_FILE = process.env.USERS_FILE || '/app/data/users.json';
const KEYS_FILE = process.env.KEYS_FILE || '/app/data/apikeys.json';
const AUDIT_FILE = process.env.AUDIT_FILE || '/app/data/audit.log';
const SESSIONS_FILE = process.env.SESSIONS_FILE || '/app/data/sessions.json';

function hashPassword(pw, salt) {
  return crypto.pbkdf2Sync(pw, salt, 120000, 32, 'sha256').toString('hex');
}

function ensureFiles() {
  for (const f of [USERS_FILE, KEYS_FILE, SESSIONS_FILE]) {
    if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({}, null, 1), { mode: 0o600 });
  }
  if (!fs.existsSync(AUDIT_FILE)) fs.writeFileSync(AUDIT_FILE, '');
}

/** 初始化管理员用户（来自环境变量），口令用 PBKDF2 存储 */
export function seedUser(user, pass) {
  ensureFiles();
  const users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
  if (users[user]) return;                  // 已存在，不覆盖
  const salt = crypto.randomBytes(16).toString('hex');
  users[user] = {
    salt, hash: hashPassword(pass, salt),
    role: 'admin', createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 1), { mode: 0o600 });
}

export function checkPassword(user, pass) {
  ensureFiles();
  const users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
  const u = users[user];
  if (!u) return false;
  const h = hashPassword(pass, u.salt);
  // 定长比较，避免时序侧信道
  return h.length === u.hash.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(u.hash));
}

// ---------- API Key：管理用 API Key（ak_ 前缀）创建、校验、冻结/恢复 ----------
export function createApiKey({ user, name, scopes = ['read'] }) {
  ensureFiles();
  const keys = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
  const id = 'ak_' + crypto.randomBytes(8).toString('hex');
  const secret = crypto.randomBytes(32).toString('hex');
  keys[id] = {
    id, user, name, scopes,
    // 只存哈希；明文仅在创建时返回一次
    hash: hashPassword(secret, id),
    prefix: secret.slice(0, 8),
    createdAt: new Date().toISOString(),
    lastUsedAt: null, revoked: false,
  };
  fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 1), { mode: 0o600 });
  return { id, secret, prefix: keys[id].prefix, scopes };
}

export function listApiKeys(user) {
  ensureFiles();
  const keys = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
  return Object.values(keys)
    .filter(k => !user || k.user === user)
    .map(k => ({ id: k.id, user: k.user, name: k.name, scopes: k.scopes,
      prefix: k.prefix, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, revoked: k.revoked, revokedAt: k.revokedAt || null }));
}

export function revokeApiKey(id) {
  ensureFiles();
  const keys = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
  if (!keys[id]) return false;
  keys[id].revoked = true;
  keys[id].revokedAt = new Date().toISOString();
  fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 1), { mode: 0o600 });
  return true;
}

/** 恢复被冻结的 API Key：重新生效并清除冻结时间。未冻结时返回 true（幂等）。 */
export function restoreApiKey(id) {
  ensureFiles();
  const keys = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
  if (!keys[id]) return false;
  keys[id].revoked = false;
  delete keys[id].revokedAt;
  keys[id].restoredAt = new Date().toISOString();
  fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 1), { mode: 0o600 });
  return true;
}

export function deleteApiKey(id) {
  ensureFiles();
  const keys = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
  if (!keys[id]) return false;
  delete keys[id];
  fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 1), { mode: 0o600 });
  return true;
}

export function verifyApiKey(secret) {
  ensureFiles();
  const keys = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
  for (const k of Object.values(keys)) {
    if (k.revoked) continue;
    const h = hashPassword(secret, k.id);
    if (h.length === k.hash.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(k.hash))) {
      k.lastUsedAt = new Date().toISOString();
      fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 1), { mode: 0o600 });
      return { id: k.id, user: k.user, scopes: k.scopes, name: k.name };
    }
  }
  return null;
}

// ---------- 会话 token ----------
// 持久化到磁盘：容器重启（改代码/重建）后登录态不丢。
// 只存 token 哈希，不存明文，降低文件泄露风险。
const sessions = new Map();   // sha256(token) -> { user, exp }

function loadSessions() {
  try {
    const doc = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    const now = Date.now();
    for (const [h, rec] of Object.entries(doc)) {
      if (rec && rec.exp > now) sessions.set(h, rec);
    }
  } catch { /* 首次运行没有文件 */ }
}

function saveSessions() {
  try {
    const doc = Object.fromEntries(sessions);
    const tmp = SESSIONS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(doc), { mode: 0o600 });
    fs.renameSync(tmp, SESSIONS_FILE);
  } catch { /* 不阻断登录 */ }
}

loadSessions();

const tokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');

export function issueSession(user, ttlMs = 7 * 86400000) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(tokenHash(token), { user, exp: Date.now() + ttlMs });
  saveSessions();
  return token;
}
export function verifySession(token) {
  if (typeof token !== 'string' || !token) return null;
  const h = tokenHash(token);
  const rec = sessions.get(h);
  if (!rec) return null;
  if (rec.exp < Date.now()) { sessions.delete(h); saveSessions(); return null; }
  return rec;
}
export function revokeSession(token) {
  const h = tokenHash(token);
  if (sessions.delete(h)) saveSessions();
}

// ---------- 限流（滑动窗口） ----------
const buckets = new Map();
export function rateLimit(key, max = 120, windowMs = 60000) {
  const now = Date.now();
  const b = buckets.get(key) ?? [];
  const kept = b.filter(t => now - t < windowMs);
  kept.push(now);
  buckets.set(key, kept);
  if (buckets.size > 5000) buckets.clear();
  return { ok: kept.length <= max, count: kept.length, max };
}

// ---------- 审计 ----------
export function audit({ actor, kind, action, detail, ok = true, ip }) {
  const line = JSON.stringify({
    ts: new Date().toISOString(), actor, kind, action, ok, ip,
    detail: typeof detail === 'string' ? detail.slice(0, 200) : detail,
  });
  try {
    fs.appendFileSync(AUDIT_FILE, line + '\n');
  } catch { /* 审计失败不阻断主流程 */ }
}

export function readAudit(limit = 200) {
  ensureFiles();
  const lines = fs.readFileSync(AUDIT_FILE, 'utf8').trim().split('\n').filter(Boolean);
  return lines.slice(-limit).reverse().map(l => { try { return JSON.parse(l); } catch { return { raw: l }; } });
}
