/** DSH 插件宿主管理：profile 目录、已装 bundle 列表、安装/卸载（经 @deepseek-ai/dsh 公开包）。 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { settings } from './config.js'
import { filterMarketPlugins } from './dsh-market.js'

export function dshHostDir(): string {
  return path.join(settings.dataDir, 'dsh-host')
}

export function dshProfileDir(): string {
  return path.join(dshHostDir(), 'profiles', 'atlas')
}

export function ensureDshProfile(): string {
  const dir = dshProfileDir()
  fs.mkdirSync(dir, { recursive: true })
  const pkg = path.join(dir, 'package.json')
  if (!fs.existsSync(pkg)) {
    fs.writeFileSync(pkg, JSON.stringify({
      name: 'dsh-profile-atlas', private: true, type: 'module',
      dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n', 'utf8')
  }
  return dir
}

export function listBundles(): string[] {
  const pkg = path.join(dshProfileDir(), 'package.json')
  try {
    const d = JSON.parse(fs.readFileSync(pkg, 'utf8'))
    const b = (d.dsh?.profile?.bundles) || []
    return Array.isArray(b) ? b : []
  } catch {
    return []
  }
}

function saveBundles(bundles: string[]): void {
  ensureDshProfile()
  const pkg = path.join(dshProfileDir(), 'package.json')
  const d = JSON.parse(fs.readFileSync(pkg, 'utf8'))
  d.dsh = d.dsh || {}; d.dsh.profile = d.dsh.profile || {}
  d.dsh.profile.bundles = bundles
  fs.writeFileSync(pkg, JSON.stringify(d, null, 2) + '\n', 'utf8')
}

export function installBundle(name: string): { ok: boolean; error?: string } {
  try {
    if (!/^[@a-zA-Z0-9/_.-]+$/.test(name)) return { ok: false, error: '非法包名' }
    const bundles = listBundles()
    if (!bundles.includes(name)) saveBundles([...bundles, name])
    // 若本机有 pnpm/dsh，可执行真实安装；否则只登记 bundle（宿主启动时按需拉取）
    const r = spawnSync('npm', ['view', name, 'version'], { timeout: 15000 })
    if (r.status !== 0) return { ok: false, error: `npm 无法解析包 ${name}` }
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: e.message }
  }
}

export function removeBundle(name: string): { ok: boolean } {
  saveBundles(listBundles().filter((b) => b !== name))
  return { ok: true }
}

export function marketFiltered(indexDoc: any): any[] {
  return filterMarketPlugins(indexDoc?.plugins || [])
}
