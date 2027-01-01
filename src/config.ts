/** Credit Atlas 0.3.0 Node 配置：全部来自环境变量，不硬编码容器/宿主 IP。 */
import path from 'node:path'
import fs from 'node:fs'

export interface Settings {
  port: number
  host: string
  dataDir: string
  credDir: string
  jwtSecret: string
  adminUser: string
  adminPass: string
  publicBaseUrl: string
  publicHost: string
  publicPort: number
  brandName: string
  brandTagline: string
  dbFile: string
}

function env(name: string, fallback = ''): string {
  return process.env[name] ?? fallback
}

export function loadSettings(): Settings {
  const dataDir = env('DATA_DIR', '/app/data')
  return {
    port: Number(env('PORT', '3100')),
    host: env('HOST', '127.0.0.1'),
    dataDir,
    credDir: env('CRED_DIR', '/app/credentials'),
    jwtSecret: env('JWT_SECRET', '') || 'atlas-dev-secret-change-me',
    adminUser: env('ADMIN_USER') || 'admin',
    adminPass: env('ADMIN_PASS') || 'admin@123',
    publicBaseUrl: env('PUBLIC_BASE_URL', '').replace(/\/$/, ''),
    publicHost: env('PUBLIC_HOST', ''),
    publicPort: Number(env('PUBLIC_PORT', '0')) || Number(env('PORT', '3100')),
    brandName: env('BRAND_NAME', 'Atlas Gateway'),
    brandTagline: env('BRAND_TAGLINE', '统一账号与模型控制台'),
    dbFile: env('DB_FILE', path.join(dataDir, 'atlas.sqlite')),
  }
}

export const settings = loadSettings()

export function ensureDataDir(s = settings): void {
  fs.mkdirSync(s.dataDir, { recursive: true })
  fs.mkdirSync(path.join(s.dataDir, 'credentials'), { recursive: true })
}


/**
 * 推导对外访问基址（部署地址自适应）：
 * 1) 显式配置的 PUBLIC_BASE_URL 优先（反代/域名场景）
 * 2) PUBLIC_HOST + PUBLIC_PORT 其次
 * 3) 请求的 X-Forwarded-Host / Host 头（与浏览器地址栏一致）
 * 4) 回退本机监听地址
 */
export function derivePublicBaseUrl(headers?: Record<string, any>, s: Settings = settings): string {
  if (s.publicBaseUrl) return String(s.publicBaseUrl).replace(/\/$/, '')
  const h = (headers || {}) as Record<string, any>
  if (s.publicHost) {
    const port = s.publicPort && s.publicPort !== 80 && s.publicPort !== 443 ? `:${s.publicPort}` : ''
    return `http://${s.publicHost}${port}`
  }
  const fwdHost = String(h['x-forwarded-host'] || '').split(',')[0].trim()
  const host = fwdHost || String(h['host'] || '').trim()
  if (host) {
    const protoRaw = String(h['x-forwarded-proto'] || '').split(',')[0].trim()
    const proto = protoRaw || (/:(443)$/.test(host) ? 'https' : 'http')
    return `${proto}://${host}`
  }
  return `http://${s.host === '0.0.0.0' ? '127.0.0.1' : s.host}:${s.port}`
}
