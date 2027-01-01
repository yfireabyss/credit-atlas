/** Trae CN 原生 PKCE 授权：起会话 → 回调换令牌 → 落 .trae-auth.cn.json v2 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const CLIENT_ID = 'ono9krqynydwx5'
const PLUGIN_VERSION = '2.3.110868'
const APP_VERSION = '1.107.1'
const IDE_VERSION = '3.4.28'
const CALLBACK = 'http://127.0.0.1:1/authorize'
const SESSIONS = new Map<string, any>()

export function startTraeOAuth(region = 'cn') {
  const machine_id = crypto.randomBytes(32).toString('hex')
  const device_id = String(100000000000000n + (crypto.randomBytes(6).readBigUInt64BE() % 900000000000000n))
  const verifier = crypto.randomBytes(48).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  const login_trace_id = crypto.randomUUID()
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const private_key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const public_key = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const params = new URLSearchParams({
    login_version: '1', auth_from: 'trae', login_channel: 'native_ide',
    plugin_version: PLUGIN_VERSION, auth_type: 'code', client_id: CLIENT_ID,
    redirect: '0', login_trace_id, auth_callback_url: CALLBACK,
    machine_id, device_id, x_device_id: device_id, x_machine_id: machine_id,
    x_device_type: 'linux', x_app_version: APP_VERSION, x_app_type: 'stable',
    code_challenge: challenge, code_challenge_method: 'S256',
    doubao_passport: '1', loginScope: 'toc',
  })
  const loginId = 'trae_' + crypto.randomBytes(8).toString('hex')
  SESSIONS.set(loginId, { machine_id, device_id, verifier, login_trace_id, private_key, public_key, region, createdAt: Date.now() })
  return { loginId, verificationUri: 'https://www.trae.cn/authorization?' + params.toString(), traceId: login_trace_id, expiresIn: 600 }
}

export async function pollTraeOAuth(loginId: string, callbackUrl: string, dshHome: string) {
  const st = SESSIONS.get(loginId)
  if (!st) return { state: 'error', error: '会话不存在或已过期' }
  if (Date.now() - st.createdAt > 600_000) return { state: 'error', error: '会话已过期，请重新发起登录' }
  const u = new URL(callbackUrl)
  const info = JSON.parse(u.searchParams.get('authCodeInfo') || '{}')
  const code = info.AuthCode || u.searchParams.get('authCode') || ''
  if (!code) return { state: 'error', error: '回调链接缺少 AuthCode' }
  const trace = u.searchParams.get('loginTraceID') || ''
  if (trace && trace !== st.login_trace_id) return { state: 'error', error: 'loginTraceID 不一致' }
  const body = {
    ClientID: CLIENT_ID, AuthCode: code, CodeVerifier: st.verifier,
    DeviceInfo: {
      DeviceID: st.device_id, MachineID: st.machine_id, PlatformCode: 'IDE_PC', DeviceType: 'PC',
      DeviceName: 'fireabyss-pc', DeviceModel: '', ClientVersion: APP_VERSION,
      DevicePublicKey: st.public_key, DeviceBrand: '', DeviceCPU: '', OSInfo: 'linux', OSVersion: 'Ubuntu 26.04.1 LTS',
    },
    IDEVersion: IDE_VERSION,
  }
  const res = await fetch('https://api.trae.cn/trae/api/v3/oauth/ExchangeToken', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-cloudide-token': '' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const j = await res.json() as any
  const r = j.Result || j
  const tok = r.Token || r.accessToken
  if (!tok) return { state: 'error', error: 'ExchangeToken 失败: ' + JSON.stringify(j).slice(0, 300) }
  const ui = JSON.parse(u.searchParams.get('userInfo') || '{}')
  let exp = Number(r.TokenExpireAt || 0), rex = Number(r.RefreshExpireAt || 0)
  if (exp && exp < 1e12) exp *= 1000
  if (rex && rex < 1e12) rex *= 1000
  const acc = {
    accessToken: tok, refreshToken: r.RefreshToken || r.refreshToken || '',
    userId: String(ui.UID || r.UserID || ''), accountName: ui.ScreenName || '',
    host: 'https://api.trae.cn', expiresAtMs: exp, refreshExpiredAtMs: rex,
    edition: 'cn', source: 'dsh', deviceId: st.device_id, machineId: st.machine_id,
    devicePrivateKey: st.private_key, devicePublicKey: st.public_key,
  }
  const file = path.join(dshHome, '.trae-auth.cn.json')
  let doc: any = { version: 2, credentials: [] }
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
  const creds = (doc.credentials || []).filter((c: any) => c.userId !== acc.userId && c.accountName !== acc.accountName)
  creds.push(acc)
  doc.version = 2; doc.credentials = creds
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), { mode: 0o600 })
  SESSIONS.delete(loginId)
  return { state: 'done', account: acc }
}
