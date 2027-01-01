/**
 * 自研插件管理器：上游市场为本仓库的 `plugins/` 目录（自研插件源文件与发布位置）。
 * 与 DSH 兼容插件管理器（/api/dsh-market + /api/dsh-host/*）并行、互不影响。
 * - 市场：扫描 <项目根>/plugins/<id>/plugin.json
 * - 安装/更新：复制到 DATA_DIR/plugins/<id>/，登记 SQLite inhouse_plugins
 * - 启用/停用、卸载
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { db, nowIso } from './db.js'
import { settings } from './config.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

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
export function installInhousePlugin(id: string): { ok: boolean; error?: string; version?: string } {
  const m = marketEntry(String(id || ''))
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

export function updateInhousePlugin(id: string): { ok: boolean; error?: string; version?: string } {
  const inst = db().prepare('SELECT id FROM inhouse_plugins WHERE id = ?').get(String(id || ''))
  if (!inst) return { ok: false, error: '未安装该自研插件' }
  return installInhousePlugin(id)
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

/** 市场列表 + 安装状态（供前端）。 */
export function inhouseMarketView(): any[] {
  const installed = new Map(listInstalledInhouse().map((p) => [p.id, p]))
  return scanInhouseMarket().map((p) => {
    const inst = installed.get(p.id)
    return { ...p, dir: undefined, installed: !!inst, installedVersion: inst?.version, enabled: inst?.enabled, updatable: !!inst && inst.version !== p.version }
  })
}
