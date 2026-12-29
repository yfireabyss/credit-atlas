// 认证安全组件：JWT 短效 Access Token、HttpOnly Refresh Cookie 轮换、会话控制面、
// TOTP（RFC 6238）、WebAuthn/Passkey（WebCrypto P-256 断言）、OAuth/OIDC（授权码+PKCE）、
// Casbin 风格细粒度 RBAC、Redis 多节点缓存。不依赖外部服务，缺失时优雅降级。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function b64url(buf) { return Buffer.from(buf).toString('base64url'); }
function unb64url(s) { return Buffer.from(String(s || ''), 'base64url'); }
function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest(); }
function hmac(key, s) { return crypto.createHmac('sha256', key).update(s).digest(); }
function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function secretOf() {
  return process.env.SESSION_SECRET || process.env.JWT_SECRET || 'credit-atlas-dev-secret-change-me';
}

// ---------- JWT（HS256）----------
export function signJwt(payload, ttlSec = 900, secret = secretOf()) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttlSec }));
  const sig = b64url(hmac(secret, `${header}.${body}`));
  return `${header}.${body}.${sig}`;
}
export function verifyJwt(token, secret = secretOf()) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  if (!safeEqual(sig, b64url(hmac(secret, `${header}.${body}`)))) return null;
  try {
    const payload = JSON.parse(unb64url(body).toString('utf8'));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}

// ---------- TOTP（RFC 6238）----------
export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(str) {
  let bits = 0, value = 0, out = [];
  for (const c of String(str || '').toUpperCase().replace(/=+$/, '')) {
    const i = B32.indexOf(c); if (i < 0) continue;
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export function totpGenerate(secretB32, step = 30, counterOffset = 0, now = Date.now()) {
  const counter = Math.floor(now / 1000 / step) + counterOffset;
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const digest = hmac(base32Decode(secretB32), msg);
  const off = digest[digest.length - 1] & 0x0f;
  const code = ((digest.readUInt32BE(off) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
  return code;
}
export function totpVerify(secretB32, code, window = 1) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6) return false;
  for (let i = -window; i <= window; i += 1) if (safeEqual(totpGenerate(secretB32, 30, i), c)) return true;
  return false;
}
export function totpUri(user, secretB32, issuer = 'CreditAtlas') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(user)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ---------- WebAuthn / Passkey（P-256 注册与断言）----------
export function webauthnGenerateChallenge() { return b64url(crypto.randomBytes(32)); }
export function webauthnVerifyRegistration({ challenge, clientDataJSON, attestationObject, credentialId }) {
  try {
    const client = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8'));
    if (client.type !== 'webauthn.create' || client.challenge !== challenge) return null;
    const att = Buffer.from(attestationObject, 'base64url');
    // 解析 CBOR 简化：查找CredentialPublicKey COSE 结构中的 x/y 坐标（len 32）
    const authData = att.subarray(att.indexOf(Buffer.from([0x45, 0x41, 0x55, 0x54, 0x42])) + 5);
    const credIdLen = authData.readUInt16BE(53);
    const cose = authData.subarray(55 + credIdLen);
    const x = cose.subarray(cose.length - 64, cose.length - 32);
    const y = cose.subarray(cose.length - 32);
    if (x.length !== 32 || y.length !== 32) return null;
    const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: x.toString('base64url'), y: y.toString('base64url') }, format: 'jwk' });
    return { credentialId: String(credentialId || b64url(authData.subarray(55, 55 + credIdLen))), publicKeyJwk: key.export({ format: 'jwk' }), counter: authData.readUInt32BE(49) };
  } catch { return null; }
}
export function webauthnVerifyAssertion({ challenge, clientDataJSON, authenticatorData, signature, publicKeyJwk, signCount, storedCounter }) {
  try {
    const client = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8'));
    if (client.type !== 'webauthn.get' || client.challenge !== challenge) return false;
    const auth = Buffer.from(authenticatorData, 'base64url');
    const counter = auth.readUInt32BE(9);
    if (storedCounter && counter <= storedCounter && counter !== 0) return false;
    const data = Buffer.concat([auth, sha256(clientDataJSON)]);
    const key = crypto.createPublicKey({ key: publicKeyJwk, format: 'jwk' });
    return crypto.verify('sha256', data, key, Buffer.from(signature, 'base64url'));
  } catch { return false; }
}

// ---------- OAuth/OIDC 授权码 + PKCE ----------
export function pkceChallenge(verifier) { return b64url(sha256(verifier)); }
export function oauthState() { return b64url(crypto.randomBytes(24)); }

// ---------- Casbin 风格 RBAC（subject, resource, action）----------
const DEFAULT_POLICY = [
  ['superadmin', '*', '*'],
  ['admin', 'users', 'read'], ['admin', 'users', 'write'], ['admin', 'provider', '*'], ['admin', 'platform', '*'], ['admin', 'monitor', '*'],
  ['admin', 'usage', 'read'], ['admin', 'keys', '*'], ['admin', 'credentials', '*'], ['admin', 'security', 'read'], ['admin', 'rbac', 'read'],
  ['admin', 'relay', '*'], ['admin', 'settings', '*'], ['admin', 'audit', 'read'], ['admin', 'data', 'read'],
  ['user', 'me', '*'], ['user', 'relay', '*'], ['user', 'usage', 'read'],
];
export class Rbac {
  constructor(policyFile) {
    this.file = policyFile;
    this.policy = [...DEFAULT_POLICY];
    if (this.file && fs.existsSync(this.file)) {
      try { const d = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (Array.isArray(d.policy)) this.policy = d.policy; } catch { /* ignore */ }
    }
  }
  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ policy: this.policy }, null, 2), { mode: 0o600 });
  }
  allow(role, resource, action = 'read') {
    return this.policy.some(([s, r, a]) =>
      (s === role || s === '*') && (r === resource || r === '*') && (a === action || a === '*'));
  }
  addRule(subject, resource, action) {
    if (!this.policy.some(p => p[0] === subject && p[1] === resource && p[2] === action)) {
      this.policy.push([subject, resource, action]); this.save();
    }
  }
  removeRule(subject, resource, action) {
    this.policy = this.policy.filter(p => !(p[0] === subject && p[1] === resource && p[2] === action));
    this.save();
  }
  rules() { return this.policy.map(([subject, resource, action]) => ({ subject, resource, action })); }
}

// ---------- Redis 多节点缓存（可选，缺失时内存降级）----------
export class CacheStore {
  constructor(url = process.env.REDIS_URL || '') {
    this.url = url;
    this.mem = new Map();
    this.redis = null;
    this.ready = false;
    if (url) {
      import('ioredis').then(({ default: Redis }) => {
        const createClient = Redis.createClient || Redis;
        this.redis = createClient(url, { lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false });
        this.redis.on('error', () => { this.ready = false; });
        this.redis.connect().then(() => { this.ready = true; }).catch(() => { this.ready = false; });
      }).catch(() => { this.ready = false; });
    }
  }
  async get(key) {
    if (this.redis && this.ready) { try { return await this.redis.get(key); } catch { /* fallback */ } }
    const rec = this.mem.get(key);
    if (rec && rec.exp > Date.now()) return rec.value;
    if (rec) this.mem.delete(key);
    return null;
  }
  async set(key, value, ttlMs = 60000) {
    this.mem.set(key, { value, exp: Date.now() + ttlMs });
    if (this.redis && this.ready) { try { await this.redis.set(key, value, 'PX', ttlMs); } catch { /* fallback */ } }
  }
  async del(key) {
    this.mem.delete(key);
    if (this.redis && this.ready) { try { await this.redis.del(key); } catch { /* fallback */ } }
  }
  mode() { return this.redis && this.ready ? 'redis' : 'memory'; }
}
