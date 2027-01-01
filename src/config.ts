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
    adminUser: env('ADMIN_USER', 'admin'),
    adminPass: env('ADMIN_PASS', 'change-me-please'),
    publicBaseUrl: env('PUBLIC_BASE_URL', 'http://localhost:3100'),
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
