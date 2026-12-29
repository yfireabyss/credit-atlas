// 鉴权与凭据管理
// - 多用户：用户名/密码（口令哈希存储，明文只在环境变量种子中），支持 admin / user 角色与用户积分余额、可选自助注册
// - API Key：可创建/冻结/恢复/设作用域，用于 MCP 客户端（DSH / Claude 等）免登录调用
// - 审计：每次 API/MCP 调用留痕（谁、何时、调用了什么）
// - 限流：按 token 的滑动窗口计数，防滥用
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const USERS_FILE = process.env.USERS_FILE || '/app/data/users.json';
const KEYS_FILE = process.env.KEYS_FILE || '/app/data/apikeys.json';
const AUDIT_FILE = process.env.AUDIT_FILE || '/app/data/audit.log';
const SESSIONS_FILE = process.env.SESSIONS_FILE || '/app/data/sessions.json';
const AUTH_SETTINGS_FILE = process.env.AUTH_SETTINGS_FILE || path.dirname(USERS_FILE) + '/auth-settings.json';

function hashPassword(pw, salt) {
  return crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex');
}

function ensureFiles() {
  for (const f of [USERS_FILE, KEYS_FILE, SESSIONS_FILE]) {
    if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({}, null, 1), { mode: 0o600 });
  }
  if (!fs.existsSync(AUDIT_FILE)) fs.writeFileSync(AUDIT_FILE, '');
  if (!fs.existsSync(AUTH_SETTINGS_FILE)) fs.writeFileSync(AUTH_SETTINGS_FILE, JSON.stringify({ registrationEnabled: false, welcomeCredits: 0 }, null, 1), { mode: 0o600 });
}

function readAuthSettings() {
  ensureFiles();
  try { return JSON.parse(fs.readFileSync(AUTH_SETTINGS_FILE, 'utf8')) || {}; } catch { return {}; }
}
function writeAuthSettings(patch) {
  const next = { ...readAuthSettings(), ...patch };
  fs.writeFileSync(AUTH_SETTINGS_FILE, JSON.stringify(next, null, 1), { mode: 0o600 });
  return next;
}
function readUsers() { ensureFiles(); return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); }
function writeUsers(users) { fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 1), { mode: 0o600 }); }
function normalizeUserName(value) { return String(value == null ? '' : value).trim().slice(0, 64); }
function validatePassword(pass) { if (typeof pass !== 'string' || pass.length < 8 || pass.length > 128) throw new Error('密码长度需为 8-128 位'); }

/** 角色等级：superadmin(超级管理员) > admin(普通管理员) > user(普通用户) */
export const ROLES = Object.freeze(['superadmin', 'admin', 'user']);
export function roleRank(role) { return role === 'superadmin' ? 3 : role === 'admin' ? 2 : 1; }
export function normalizeRole(role) { return ROLES.includes(role) ? role : 'user'; }

/** 初始化账号（来自环境变量），口令用 PBKDF2 存储；role 默认 admin（普通管理员）。 */
export function seedUser(user, pass, { role = 'admin', allowWebLogin } = {}) {
  ensureFiles();
  const users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
  if (users[user]) return;                  // 已存在，不覆盖
  const salt = crypto.randomBytes(16).toString('hex');
  const r = normalizeRole(role);
  users[user] = {
    salt, hash: hashPassword(pass, salt), pbkdf2Iterations: 600000,
    role: r, createdAt: new Date().toISOString(),
    disabled: false, credits: 0, totalCredits: 0, usedCredits: 0,
    allowWebLogin: allowWebLogin === undefined ? r !== 'superadmin' : Boolean(allowWebLogin),
  };
  writeUsers(users);
}

export function checkPassword(user, pass) {
  const u = getUser(user);
  if (!u || u.disabled) return false;
  const iterations = Number(u.pbkdf2Iterations) || 120000;
  const h = crypto.pbkdf2Sync(pass, u.salt, iterations, 32, 'sha256').toString('hex');
  // 定长比较，避免时序侧信道；旧账号按原迭代校验后自动升级到 600000
  const ok = h.length === u.hash.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(u.hash));
  if (ok && iterations < 600000) {
    const salt = crypto.randomBytes(16).toString('hex');
    u.salt = salt; u.hash = hashPassword(pass, salt); u.pbkdf2Iterations = 600000;
    const users = readUsers(); users[user] = u; writeUsers(users);
  }
  return ok;
}

/** 读取用户内部记录（含哈希；仅鉴权与内部使用，不直接返回给前端）。 */
export function getUser(user) {
  const users = readUsers();
  return Object.prototype.hasOwnProperty.call(users, user) ? users[user] : null;
}

function publicUser(name, u) {
  const role = normalizeRole(u.role);
  return {
    user: name, name, role, disabled: u.disabled === true,
    allowWebLogin: u.allowWebLogin === undefined ? role !== 'superadmin' : u.allowWebLogin === true,
    credits: Number(u.credits) || 0, totalCredits: Number(u.totalCredits) || 0, usedCredits: Number(u.usedCredits) || 0,
    createdAt: u.createdAt || null, lastLoginAt: u.lastLoginAt || null,
  };
}

/** 列出全部用户（公开字段，不含口令哈希）。 */
export function listUsers() {
  const users = readUsers();
  return Object.keys(users).sort().map(name => publicUser(name, users[name]));
}

export function getUserPublic(name) {
  const u = getUser(name);
  return u ? publicUser(name, u) : null;
}

/** 管理员创建用户：role=user|admin；初始积分 credits。 */
export function createUser({ name, pass, role = 'user', credits = 0, allowWebLogin } = {}) {
  const userName = normalizeUserName(name);
  if (!userName || /[\s\u0000-\u001f\u007f]/.test(userName)) throw new Error('用户名不能为空且不能包含空白字符');
  validatePassword(pass);
  const r = normalizeRole(role);
  if (role !== undefined && role !== r) throw new Error('角色仅支持 superadmin / admin / user');
  const users = readUsers();
  if (Object.prototype.hasOwnProperty.call(users, userName)) throw new Error('账号已存在');
  const salt = crypto.randomBytes(16).toString('hex');
  const c = Math.max(0, Number(credits) || 0);
  users[userName] = {
    salt, hash: hashPassword(pass, salt), pbkdf2Iterations: 600000, role: r,
    createdAt: new Date().toISOString(), disabled: false,
    credits: c, totalCredits: c, usedCredits: 0,
    allowWebLogin: allowWebLogin === undefined ? r !== 'superadmin' : Boolean(allowWebLogin),
  };
  writeUsers(users);
  return publicUser(userName, users[userName]);
}

/** 自助注册（需管理员开启开关）；新用户默认 user 角色与欢迎积分。 */
export function registerUser({ name, pass } = {}) {
  const st = readAuthSettings();
  if (st.registrationEnabled !== true) throw new Error('当前未开放自助注册，请联系管理员创建账号');
  const users = readUsers();
  const welcome = Math.max(0, Number(st.welcomeCredits) || 0);
  const created = createUser({ name, pass, role: 'user', credits: welcome });
  return { ...created, welcomeCredits: welcome };
}

export function getAuthSettings() {
  const st = readAuthSettings();
  return { registrationEnabled: st.registrationEnabled === true, welcomeCredits: Math.max(0, Number(st.welcomeCredits) || 0) };
}
export function updateAuthSettings(patch = {}) {
  const next = {};
  if (patch.registrationEnabled !== undefined) next.registrationEnabled = Boolean(patch.registrationEnabled);
  if (patch.welcomeCredits !== undefined) next.welcomeCredits = Math.max(0, Number(patch.welcomeCredits) || 0);
  return { registrationEnabled: false, welcomeCredits: 0, ...readAuthSettings(), ...writeAuthSettings(next) };
}

/** 管理员更新用户：role / disabled / 积分充值（credits 设为绝对值 或 addCredits 增量）/ 重置密码。 */
export function updateUser(name, patch = {}) {
  const users = readUsers();
  const u = users[name];
  if (!u) throw new Error('用户不存在');
  if (patch.role !== undefined) {
    if (!ROLES.includes(patch.role)) throw new Error('角色仅支持 superadmin / admin / user');
    if (u.role !== patch.role) u.auth_version = (Number(u.auth_version) || 0) + 1;
    if (u.role === 'superadmin' && patch.role !== 'superadmin') {
      const supers = Object.values(users).filter(x => x.role === 'superadmin' && !x.disabled).length;
      if (supers <= 1) throw new Error('至少保留一个超级管理员');
    }
    u.role = patch.role;
  }
  if (patch.allowWebLogin !== undefined) u.allowWebLogin = Boolean(patch.allowWebLogin);
  if (patch.disabled !== undefined) { const nd = Boolean(patch.disabled); if (nd !== (u.disabled === true)) u.auth_version = (Number(u.auth_version) || 0) + 1; u.disabled = nd; }
  if (patch.addCredits !== undefined) {
    const delta = Number(patch.addCredits) || 0;
    const next = Math.max(0, (Number(u.credits) || 0) + delta);
    if (next > (Number(u.credits) || 0)) u.totalCredits = (Number(u.totalCredits) || 0) + (next - (Number(u.credits) || 0));
    u.credits = next;
  }
  if (patch.credits !== undefined) {
    const next = Math.max(0, Number(patch.credits) || 0);
    const prev = Number(u.credits) || 0;
    if (next > prev) u.totalCredits = (Number(u.totalCredits) || 0) + (next - prev);
    u.credits = next;
  }
  if (patch.pass !== undefined && String(patch.pass) !== '') { validatePassword(String(patch.pass)); const salt = crypto.randomBytes(16).toString('hex'); u.salt = salt; u.hash = hashPassword(String(patch.pass), salt); u.pbkdf2Iterations = 600000; u.auth_version = (Number(u.auth_version) || 0) + 1; }
  writeUsers(users);
  return publicUser(name, u);
}

export function deleteUser(name) {
  const users = readUsers();
  const u = users[name];
  if (!u) throw new Error('用户不存在');
  if (u.role === 'superadmin') {
    const supers = Object.values(users).filter(x => x.role === 'superadmin').length;
    if (supers <= 1) throw new Error('至少保留一个超级管理员');
  }
  if (u.role === 'admin') {
    const admins = Object.values(users).filter(x => x.role === 'admin' || x.role === 'superadmin').length;
    if (admins <= 1) throw new Error('至少保留一个管理员');
  }
  delete users[name];
  writeUsers(users);
  return true;
}

/** 扣减用户积分（返回是否成功与余额）；积分不足返回 ok:false。 */
export function chargeUserCredits(name, amount) {
  const users = readUsers();
  const u = users[name];
  if (!u) return { ok: false, error: '用户不存在' };
  const raw = Number(amount);
  // 计费安全不变量：拒绝 NaN/Infinity/负数/越界值，绝不因溢出产生负扣费（参考 new-api billing.md）
  if (!Number.isFinite(raw) || raw < 0 || raw > 1e9) return { ok: false, error: '积分扣减金额无效', credits: Number(u.credits) || 0 };
  const cost = Math.round(raw * 10000) / 10000;
  const bal = Number(u.credits) || 0;
  if (cost > 0 && bal < cost) return { ok: false, error: '积分不足', credits: bal, required: cost };
  u.credits = Math.max(0, Math.round((bal - cost) * 10000) / 10000);
  u.usedCredits = Math.round(((Number(u.usedCredits) || 0) + cost) * 10000) / 10000;
  writeUsers(users);
  return { ok: true, credits: u.credits, charged: cost };
}

/** 预扣费失败退款：退回 credits 并扣回 usedCredits（不计入 totalCredits）。 */
export function refundUserCredits(name, amount) {
  const users = readUsers();
  const u = users[name];
  if (!u) return { ok: false, error: '用户不存在' };
  const raw = Number(amount);
  if (!Number.isFinite(raw) || raw <= 0 || raw > 1e9) return { ok: true, refunded: 0 };
  const amt = Math.round(raw * 10000) / 10000;
  u.credits = Math.round(((Number(u.credits) || 0) + amt) * 10000) / 10000;
  u.usedCredits = Math.max(0, Math.round(((Number(u.usedCredits) || 0) - amt) * 10000) / 10000);
  writeUsers(users);
  return { ok: true, refunded: amt, credits: u.credits };
}

export function bumpAuthVersion(name) {
  const users = readUsers();
  if (!users[name]) return false;
  users[name].auth_version = (Number(users[name].auth_version) || 0) + 1;
  writeUsers(users);
  return true;
}

export function recordLogin(user) {
  const users = readUsers();
  if (users[user]) { users[user].lastLoginAt = new Date().toISOString(); writeUsers(users); }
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
