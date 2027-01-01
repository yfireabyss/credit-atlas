/** 0.4.0：WebAuthn Passkey（EC2 P-256）与 OIDC 授权码+PKCE 登录/绑定 */
import crypto from 'node:crypto'
import { db, nowIso } from './db.js'
import { db as getDb } from './db.js'

const b64u = (b: Buffer) => b.toString('base64url')
const unb64u = (s: string) => Buffer.from(String(s || ''), 'base64url')

// ---------- WebAuthn Passkey ----------
const CHALLENGES = new Map<string, { challenge: string; username: string; exp: number; type: 'register' | 'login' }>()
const RP_NAME = 'Atlas Gateway'
const RP_ID = process.env.WEBAUTHN_RP_ID || 'serv.me65534'

export function passkeyBeginRegister(username: string, origin = '') {
  const challenge = b64u(crypto.randomBytes(32))
  CHALLENGES.set(challenge, { challenge, username, exp: Date.now() + 300000, type: 'register' })
  const userHandle = b64u(Buffer.from(username))
  const rpId = effectiveRpId(origin)
  return {
    challenge, rp: { name: RP_NAME, id: rpId },
    user: { id: userHandle, name: username, displayName: username },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'preferred' },
    timeout: 300000, attestation: 'none',
  }
}
function effectiveRpId(origin: string) {
  try { const h = new URL(origin).hostname; return process.env.WEBAUTHN_RP_ID || h } catch { return RP_ID }
}
function cborDecode(buf: Buffer): any {
  let p = 0
  const read = (): any => {
    const ib = buf[p++]
    const major = ib >> 5, ai = ib & 31
    let val = ai
    if (ai === 24) val = buf[p++]
    else if (ai === 25) { val = buf.readUInt16BE(p); p += 2 }
    else if (ai === 26) { val = buf.readUInt32BE(p); p += 4 }
    else if (ai === 27) { val = Number(buf.readBigUInt64BE(p)); p += 8 }
    if (major === 0) return val
    if (major === 1) return -1 - val
    if (major === 2) { const b = buf.subarray(p, p + val); p += val; return b }
    if (major === 3) { const s = buf.subarray(p, p + val).toString('utf8'); p += val; return s }
    if (major === 4) { const arr = []; for (let i = 0; i < val; i++) arr.push(read()); return arr }
    if (major === 5) { const o: any = {}; for (let i = 0; i < val; i++) { const k = String(read()); o[k] = read() } return o }
    if (major === 7) return val === 20 ? true : val === 21 ? false : null
    return null
  }
  return read()
}
function coseToPem(cose: any): string {
  // COSE_Key: 1=kty(2=EC2), 3=alg(-7=ES256), -1=crv(1=P-256), -2=x, -3=y
  if (!cose || Number(cose[1]) !== 2) throw new Error('仅支持 EC2 P-256 Passkey')
  const x = Buffer.from(cose[-2] as Buffer), y = Buffer.from(cose[-3] as Buffer)
  if (x.length !== 32 || y.length !== 32) throw new Error('COSE 公钥坐标长度错误')
  const spki = Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'), Buffer.from([4]), x, y])
  return '-----BEGIN PUBLIC KEY-----\n' + spki.toString('base64').match(/.{1,64}/g)!.join('\n') + '\n-----END PUBLIC KEY-----\n'
}
export function passkeyFinishRegister(username: string, body: any, origin = '') {
  const ch = CHALLENGES.get(String(body.challenge || ''))
  if (!ch || ch.exp < Date.now() || ch.username !== username || ch.type !== 'register') return { ok: false, error: '挑战无效或已过期' }
  CHALLENGES.delete(ch.challenge)
  const clientData = JSON.parse(unb64u(body.clientDataJSON || '').toString('utf8'))
  if (clientData.type !== 'webauthn.create' || clientData.challenge !== ch.challenge) return { ok: false, error: 'clientData 校验失败' }
  try { if (origin && new URL(clientData.origin).hostname !== effectiveRpId(origin)) return { ok: false, error: 'origin 不匹配' } } catch { return { ok: false, error: 'origin 非法' } }
  const att = cborDecode(unb64u(body.attestationObject || ''))
  const authData: Buffer = Buffer.from(att?.authData || Buffer.alloc(0))
  if (authData.length < 37) return { ok: false, error: 'authData 过短' }
  const flags = authData[32]
  const signCount = authData.readUInt32BE(33)
  let offset = 37
  if (flags & 0x40) { const aaguidLen = authData.readUInt16BE(offset); offset += 2 + aaguidLen }
  const credIdLen = authData.readUInt16BE(offset); offset += 2
  const credId = b64u(authData.subarray(offset, offset + credIdLen)); offset += credIdLen
  const cose = cborDecode(authData.subarray(offset))
  const pub = coseToPem(cose)
  const id = 'pk_' + crypto.randomBytes(8).toString('hex')
  db().prepare('INSERT INTO passkey_credentials (id, username, credential_id, public_key, sign_count, device_name, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, username, credId, pub, signCount, String(body.deviceName || 'Passkey'), nowIso())
  return { ok: true, id, credential_id: credId }
}
export function listPasskeys(username: string) {
  return db().prepare('SELECT id, credential_id, device_name, sign_count, created_at FROM passkey_credentials WHERE username = ?').all(username) as any[]
}
export function deletePasskey(username: string, id: string) {
  return Number((db().prepare('DELETE FROM passkey_credentials WHERE username = ? AND id = ?').run(username, id) as any).changes || 0) > 0
}
export function passkeyBeginLogin(username = '') {
  const challenge = b64u(crypto.randomBytes(32))
  let allowCredentials: any[] = []
  if (username) {
    allowCredentials = listPasskeys(username).map((k: any) => ({ type: 'public-key', id: k.credential_id }))
    CHALLENGES.set(challenge, { challenge, username, exp: Date.now() + 300000, type: 'login' })
  } else {
    CHALLENGES.set(challenge, { challenge, username: '', exp: Date.now() + 300000, type: 'login' })
  }
  return { challenge, timeout: 300000, userVerification: 'preferred', allowCredentials }
}
export function passkeyFinishLogin(body: any): { ok: boolean; username?: string; error?: string } {
  const ch = CHALLENGES.get(String(body.challenge || ''))
  if (!ch || ch.exp < Date.now() || ch.type !== 'login') return { ok: false, error: '挑战无效或已过期' }
  CHALLENGES.delete(ch.challenge)
  const clientData = JSON.parse(unb64u(body.clientDataJSON || '').toString('utf8'))
  if (clientData.type !== 'webauthn.get' || clientData.challenge !== ch.challenge) return { ok: false, error: 'clientData 校验失败' }
  const credId = String(body.id || body.credentialId || '')
  const row = db().prepare('SELECT * FROM passkey_credentials WHERE credential_id = ?').get(credId) as any
  if (!row) return { ok: false, error: '未注册的 Passkey' }
  if (ch.username && row.username !== ch.username) return { ok: false, error: '用户不匹配' }
  const authData = unb64u(body.authenticatorData || '')
  const clientDataHash = crypto.createHash('sha256').update(unb64u(body.clientDataJSON || '')).digest()
  const signed = Buffer.concat([authData, clientDataHash])
  const sig = unb64u(body.signature || '')
  const ok = crypto.verify('sha256', signed, { key: row.public_key, dsaEncoding: 'ieee-p1363' }, sig) ||
    crypto.verify('sha256', signed, row.public_key, sig)
  if (!ok) return { ok: false, error: '签名验证失败' }
  const newCount = authData.length >= 37 ? authData.readUInt32BE(33) : 0
  db().prepare('UPDATE passkey_credentials SET sign_count = ? WHERE id = ?').run(newCount, row.id)
  return { ok: true, username: row.username }
}

// ---------- OIDC ----------
const OIDC_STATE = new Map<string, { state: string; provider: string; codeVerifier: string; redirect: string; exp: number }>()
export function listOidcProviders() {
  return db().prepare('SELECT id, issuer, client_id, redirect_uri, scopes, enabled, created_at FROM oidc_providers ORDER BY created_at DESC').all() as any[]
}
export function saveOidcProvider(body: any) {
  const id = String(body.id || ('oidc_' + crypto.randomBytes(6).toString('hex')))
  db().prepare(`INSERT INTO oidc_providers (id, issuer, client_id, client_secret, redirect_uri, scopes, enabled, created_at) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET issuer=excluded.issuer, client_id=excluded.client_id, client_secret=excluded.client_secret, redirect_uri=excluded.redirect_uri, scopes=excluded.scopes, enabled=excluded.enabled`)
    .run(id, String(body.issuer || '').replace(/\/$/, ''), String(body.client_id || ''), String(body.client_secret || ''),
      String(body.redirect_uri || ''), String(body.scopes || 'openid profile email'), body.enabled === false ? 0 : 1, nowIso())
  return { ok: true, id }
}
export function deleteOidcProvider(id: string) { return Number((db().prepare('DELETE FROM oidc_providers WHERE id = ?').run(id) as any).changes || 0) > 0 }
async function discover(issuer: string) {
  const r = await fetch(issuer + '/.well-known/openid-configuration', { signal: AbortSignal.timeout(10000) })
  if (!r.ok) throw new Error('OIDC discovery 失败 HTTP ' + r.status)
  return r.json() as any
}
export async function oidcStart(providerId: string, redirectTo = '/') {
  const p = db().prepare('SELECT * FROM oidc_providers WHERE id = ? AND enabled = 1').get(providerId) as any
  if (!p) throw new Error('OIDC 提供方不存在或未启用')
  const cfg = await discover(p.issuer)
  const state = b64u(crypto.randomBytes(24))
  const verifier = b64u(crypto.randomBytes(48))
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  OIDC_STATE.set(state, { state, provider: providerId, codeVerifier: verifier, redirect: redirectTo, exp: Date.now() + 600000 })
  const url = new URL(cfg.authorization_endpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', p.client_id)
  url.searchParams.set('redirect_uri', p.redirect_uri)
  url.searchParams.set('scope', p.scopes || 'openid profile email')
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return { authorizationUrl: url.toString(), state }
}
export async function oidcCallback(params: { code?: string; state?: string }, bindUsername = '') {
  const st = OIDC_STATE.get(String(params.state || ''))
  if (!st || st.exp < Date.now()) throw new Error('OIDC state 无效或已过期')
  OIDC_STATE.delete(st.state)
  const p = db().prepare('SELECT * FROM oidc_providers WHERE id = ?').get(st.provider) as any
  const cfg = await discover(p.issuer)
  const tr = await fetch(cfg.token_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: String(params.code || ''),
      client_id: p.client_id, client_secret: p.client_secret, redirect_uri: p.redirect_uri, code_verifier: st.codeVerifier }),
    signal: AbortSignal.timeout(10000),
  })
  if (!tr.ok) throw new Error('OIDC token 交换失败 HTTP ' + tr.status)
  const tok = await tr.json() as any
  const ur = await fetch(cfg.userinfo_endpoint, { headers: { authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(10000) })
  if (!ur.ok) throw new Error('OIDC userinfo 失败 HTTP ' + ur.status)
  const info = await ur.json() as any
  const sub = String(info.sub || '')
  if (!sub) throw new Error('OIDC userinfo 缺少 sub')
  let binding = db().prepare('SELECT * FROM user_oauth_bindings WHERE provider = ? AND subject = ?').get(st.provider, sub) as any
  if (!binding && bindUsername) {
    db().prepare('INSERT INTO user_oauth_bindings (provider, subject, username, email, created_at) VALUES (?,?,?,?,?)')
      .run(st.provider, sub, bindUsername, String(info.email || ''), nowIso())
    return { ok: true, bound: true, username: bindUsername, redirect: st.redirect }
  }
  if (!binding) throw new Error('该 OIDC 身份尚未绑定本地账号，请先登录后在设置中绑定')
  return { ok: true, bound: false, username: binding.username, redirect: st.redirect }
}
export function listOidcBindings(username: string) {
  return db().prepare('SELECT provider, subject, email, created_at FROM user_oauth_bindings WHERE username = ?').all(username) as any[]
}
