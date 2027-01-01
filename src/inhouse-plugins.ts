/**
 * 自研插件管理器：上游市场为本仓库的 `plugins/` 目录（自研插件源文件与发布位置）。
 * 与 DSH 兼容插件管理器（/api/dsh-market + /api/dsh-host/*）并行、互不影响。
 * - 市场：扫描 <项目根>/plugins/<id>/plugin.json
 * - 安装/更新：复制到 DATA_DIR/plugins/<id>/，登记 SQLite inhouse_plugins
 * - 启用/停用、卸载
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { db, nowIso } from './db.js'
import { settings } from './config.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const REMOTE_TTL_MS = 10 * 60 * 1000

export function inhouseSourceDir(): string {
  return process.env.INHOUSE_PLUGINS_DIR || path.join(ROOT, 'plugins')
}

export function inhouseInstallDir(): string {
  return path.join(settings.dataDir, 'plugins')
}

export interface InhousePluginMeta {
  id: string
  name: string
  version: string
  description: string
  entry?: string
  dir?: string
}

/** 扫描自研插件市场（plugins/ 目录）。 */
export function scanInhouseMarket(): InhousePluginMeta[] {
  const src = inhouseSourceDir()
  const out: InhousePluginMeta[] = []
  let entries: string[] = []
  try { entries = fs.readdirSync(src) } catch { return out }
  for (const name of entries) {
    const dir = path.join(src, name)
    try {
      if (!fs.statSync(dir).isDirectory()) continue
      const mf = path.join(dir, 'plugin.json')
      if (!fs.existsSync(mf)) continue
      const meta = JSON.parse(fs.readFileSync(mf, 'utf8')) as any
      const id = String(meta.id || name)
      if (!ID_RE.test(id)) continue
      out.push({ id, name: String(meta.name || id), version: String(meta.version || '0.0.0'), description: String(meta.description || ''), entry: meta.entry ? String(meta.entry) : undefined, dir })
    } catch { /* 跳过非法插件 */ }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

export interface InstalledInhouse {
  id: string
  name: string
  version: string
  enabled: boolean
  source: string
  installed_at: string
  updated_at: string
  path: string
}

export function listInstalledInhouse(): InstalledInhouse[] {
  const rows = db().prepare('SELECT * FROM inhouse_plugins ORDER BY id ASC').all() as any[]
  return rows.map((r) => ({ id: r.id, name: r.name, version: r.version, enabled: !!Number(r.enabled), source: r.source, installed_at: r.installed_at, updated_at: r.updated_at, path: path.join(inhouseInstallDir(), r.id) }))
}

function copyDir(src: string, dest: string): void {
  fs.rmSync(dest, { recursive: true, force: true })
  fs.mkdirSync(dest, { recursive: true })
  for (const name of fs.readdirSync(src)) {
    const s = path.join(src, name)
    const d = path.join(dest, name)
    fs.cpSync(s, d, { recursive: true })
  }
}

function marketEntry(id: string): InhousePluginMeta | null {
  if (!ID_RE.test(id)) return null
  return scanInhouseMarket().find((p) => p.id === id) || null
}

/** 安装或更新（从 repo plugins/ 复制到 DATA_DIR/plugins/）。 */
export function installInhousePlugin(id: string, fromRemote = false): { ok: boolean; error?: string; version?: string } {
  let m: any = fromRemote ? null : marketEntry(String(id || ''))
  let remoteDir = ''
  if (fromRemote) {
    // 远程仓库已 sparse-clone 到 DATA_DIR/cache/inhouse-remote/plugins
    const cachePlugins = path.join(remoteCacheDir(), 'plugins')
    const r = listRemoteInhouse(false)
    if (!r.ok) return { ok: false, error: r.error || '远程仓库不可达' }
    const hit = r.data.find((p) => p.id === String(id || ''))
    if (!hit) return { ok: false, error: '远程仓库中不存在该插件' }
    m = { ...hit, dir: path.join(cachePlugins, hit.id) }
    remoteDir = String(m.dir || '')
    if (!fs.existsSync(path.join(remoteDir, 'plugin.json'))) return { ok: false, error: '远程插件目录缺少 plugin.json' }
  }
  if (!m) return { ok: false, error: '自研插件市场中不存在该插件' }
  try {
    const dest = path.join(inhouseInstallDir(), m.id)
    copyDir(m.dir as string, dest)
    const now = nowIso()
    const existing = db().prepare('SELECT id, installed_at FROM inhouse_plugins WHERE id = ?').get(m.id) as any
    if (existing) {
      db().prepare('UPDATE inhouse_plugins SET name=?, version=?, source=?, updated_at=? WHERE id=?').run(m.name, m.version, m.dir as string, now, m.id)
    } else {
      db().prepare('INSERT INTO inhouse_plugins (id, name, version, enabled, source, installed_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(m.id, m.name, m.version, 1, m.dir as string, now, now)
    }
    return { ok: true, version: m.version }
  } catch (e: any) {
    return { ok: false, error: e.message }
  }
}

export function updateInhousePlugin(id: string, fromRemote = false): { ok: boolean; error?: string; version?: string } {
  const inst = db().prepare('SELECT id FROM inhouse_plugins WHERE id = ?').get(String(id || ''))
  if (!inst) return { ok: false, error: '未安装该自研插件' }
  return installInhousePlugin(id, fromRemote)
}

export function removeInhousePlugin(id: string): { ok: boolean; error?: string } {
  const inst = db().prepare('SELECT id FROM inhouse_plugins WHERE id = ?').get(String(id || ''))
  if (!inst) return { ok: false, error: '未安装该自研插件' }
  try { fs.rmSync(path.join(inhouseInstallDir(), String(id)), { recursive: true, force: true }) } catch { /* ignore */ }
  db().prepare('DELETE FROM inhouse_plugins WHERE id = ?').run(String(id))
  return { ok: true }
}

export function toggleInhousePlugin(id: string, enabled: boolean): { ok: boolean; error?: string } {
  const inst = db().prepare('SELECT id FROM inhouse_plugins WHERE id = ?').get(String(id || ''))
  if (!inst) return { ok: false, error: '未安装该自研插件' }
  db().prepare('UPDATE inhouse_plugins SET enabled=?, updated_at=? WHERE id=?').run(enabled ? 1 : 0, nowIso(), String(id))
  return { ok: true }
}

/** 远程自研插件仓库（GitHub 同源仓库，含 plugins/ 目录）。 */
export function inhouseRemoteRepo(): string {
  return process.env.INHOUSE_PLUGINS_REPO || 'https://github.com/yfireabyss/credit-atlas'
}

/** 远程仓库镜像（GitHub 加速，可用 GITHUB_MIRROR 覆盖）。 */
function remoteMirror(repo: string): string {
  const mirror = process.env.GITHUB_MIRROR || 'https://gh-proxy.com/https://github.com/'
  if (repo.startsWith('https://github.com/')) return mirror + repo.slice('https://github.com/'.length)
  return repo
}

export interface RemoteInhouseEntry { id: string; name: string; version: string; description: string; entry?: string; remote: true }

function remoteCacheDir(): string {
  return path.join(settings.dataDir, 'cache', 'inhouse-remote')
}

/**
 * 从远程 GitHub 仓库拉取 plugins/ 目录（稀疏克隆，缓存 10 分钟）。
 * 返回远程仓库中已存在的自研插件清单。
 */
export function listRemoteInhouse(refresh = false): { ok: boolean; data: RemoteInhouseEntry[]; error?: string; fetchedAt?: number } {
  const dir = remoteCacheDir()
  const marker = path.join(dir, '.fetched-at')
  try {
    const age = fs.existsSync(marker) ? Date.now() - Number(fs.readFileSync(marker, 'utf8').trim() || 0) : Infinity
    if (!refresh && age < REMOTE_TTL_MS && fs.existsSync(dir)) {
      return { ok: true, data: scanPluginsDir(path.join(dir, 'plugins')), fetchedAt: Number(fs.readFileSync(marker, 'utf8').trim() || 0) }
    }
    const repo = inhouseRemoteRepo()
    const src = remoteMirror(repo)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    const runGit = (args: string[]) => spawnSync('git', args, { cwd: dir, timeout: 90000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    let r = runGit(['clone', '--depth', '1', '--filter=blob:none', '--sparse', src, '.'])
    if (r.status !== 0) {
      // 回退直连
      fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true })
      r = runGit(['clone', '--depth', '1', '--filter=blob:none', '--sparse', repo, '.'])
    }
    if (r.status !== 0) {
      return { ok: false, data: [], error: '远程仓库不可达: ' + String((r.stderr || r.stdout || '').toString().trim().split('\n').slice(-2).join(' | ')).slice(0, 200) }
    }
    const sp = runGit(['sparse-checkout', 'set', 'plugins'])
    if (sp.status !== 0) return { ok: false, data: [], error: 'sparse-checkout 失败' }
    const now = String(Date.now())
    fs.writeFileSync(marker, now, 'utf8')
    return { ok: true, data: scanPluginsDir(path.join(dir, 'plugins')), fetchedAt: Number(now) }
  } catch (e: any) {
    return { ok: false, data: [], error: String(e?.message || e).slice(0, 200) }
  }
}

function scanPluginsDir(src: string): RemoteInhouseEntry[] {
  const out: RemoteInhouseEntry[] = []
  let entries: string[] = []
  try { entries = fs.readdirSync(src) } catch { return out }
  for (const name of entries) {
    const dir = path.join(src, name)
    try {
      if (!fs.statSync(dir).isDirectory()) continue
      const mf = path.join(dir, 'plugin.json')
      if (!fs.existsSync(mf)) continue
      const meta = JSON.parse(fs.readFileSync(mf, 'utf8')) as any
      const id = String(meta.id || name)
      if (!ID_RE.test(id)) continue
      out.push({ id, name: String(meta.name || id), version: String(meta.version || '0.0.0'), description: String(meta.description || ''), entry: meta.entry ? String(meta.entry) : undefined, remote: true })
    } catch { /* skip */ }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

/** 市场列表 + 安装状态（供前端）。 */
export function inhouseMarketView(): any[] {
  const installed = new Map(listInstalledInhouse().map((p) => [p.id, p]))
  return scanInhouseMarket().map((p) => {
    const inst = installed.get(p.id)
    return { ...p, dir: undefined, installed: !!inst, installedVersion: inst?.version, enabled: inst?.enabled, updatable: !!inst && inst.version !== p.version }
  })
}
