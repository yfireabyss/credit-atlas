/**
 * 平台状态（platform.json）读写：与 0.2.x 格式兼容。
 * 顶层：accounts / virtualKeys / models.entries / upstreams / settings 等。
 */
import fs from 'node:fs'
import path from 'node:path'
import { settings } from './config.js'

function platformPath(): string {
  return path.join(settings.dataDir, 'platform.json')
}
function settingsPath(): string {
  return path.join(settings.dataDir, 'settings.json')
}
function authSettingsPath(): string {
  return path.join(settings.dataDir, 'auth-settings.json')
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

export interface PlatformDoc {
  version?: number
  settings?: Record<string, any>
  accounts?: any[]
  virtualKeys?: any[]
  models?: { entries?: any[] }
  upstreams?: any[]
  accountAvailability?: Record<string, any>
  accountModelFreeze?: Record<string, any>
  accountRotation?: Record<string, any>
  [k: string]: any
}

export function defaultPlatform(): PlatformDoc {
  return { version: 2, settings: {}, accounts: [], virtualKeys: [], models: { entries: [] }, upstreams: [] }
}

export function getPlatform(): PlatformDoc {
  const base = readJson<PlatformDoc>(platformPath(), defaultPlatform())
  const s = readJson<{ settings?: Record<string, any> }>(settingsPath(), {})
  if (s && typeof s.settings === 'object') base.settings = { ...(base.settings || {}), ...s.settings }
  base.accounts = Array.isArray(base.accounts) ? base.accounts : []
  base.virtualKeys = Array.isArray(base.virtualKeys) ? base.virtualKeys : []
  base.upstreams = Array.isArray(base.upstreams) ? base.upstreams : []
  if (!base.models || typeof base.models !== 'object') base.models = { entries: [] }
  if (!Array.isArray(base.models.entries)) base.models.entries = []
  return base
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
}

export function savePlatform(doc: PlatformDoc): void {
  const { settings: _s, ...rest } = doc
  writeJsonAtomic(platformPath(), rest)
  if (_s && typeof _s === 'object') writeJsonAtomic(settingsPath(), { version: 1, settings: _s })
}

export function updatePlatform(mutator: (doc: PlatformDoc) => PlatformDoc | void): PlatformDoc {
  const doc = getPlatform()
  const out = (mutator(doc) ?? doc) as PlatformDoc
  savePlatform(out)
  return out
}

export function getAuthSettings(): Record<string, any> {
  return readJson(authSettingsPath(), { registrationEnabled: false, welcomeCredits: 0 })
}

export function saveAuthSettings(doc: Record<string, any>): void {
  writeJsonAtomic(authSettingsPath(), doc)
}

export function findVirtualKey(secret: string, doc?: PlatformDoc): any | null {
  if (!secret) return null
  const digest = die(secret)
  for (const k of (doc || getPlatform()).virtualKeys || []) {
    if (k && k.hash && k.hash === digest && k.enabled !== false && !k.revokedAt) return k
  }
  return null
}

function die(s: string): string {
  return sha256Hex(s)
}
import { sha256Hex } from './security.js'
