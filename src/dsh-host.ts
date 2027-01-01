/** DSH 插件宿主管理：profile 目录、已装 bundle 列表、安装/卸载（真实写入嵌入 profile 的 dependencies 并 npm install）。 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { settings } from './config.js'
import { filterMarketPlugins } from './dsh-market.js'

export function dshHostDir(): string {
  return process.env.DSH_RUNTIME_HOME || path.join(settings.dataDir, 'dsh-host')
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
      dependencies: {},
      dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n', 'utf8')
  }
  return dir
}

function readProfilePkg(): any {
  ensureDshProfile()
  return JSON.parse(fs.readFileSync(path.join(dshProfileDir(), 'package.json'), 'utf8'))
}

function writeProfilePkg(pkg: any): void {
  ensureDshProfile()
  fs.writeFileSync(path.join(dshProfileDir(), 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8')
}

export function listBundles(): string[] {
  try {
    const pkg = readProfilePkg()
    const b = (pkg.dsh?.profile?.bundles) || []
    return Array.isArray(b) ? b : []
  } catch {
    return []
  }
}

export function listBundleDeps(): Record<string, string> {
  try {
    const pkg = readProfilePkg()
    return (pkg.dependencies || {}) as Record<string, string>
  } catch {
    return {}
  }
}

export function installBundle(name: string, spec?: string): { ok: boolean; error?: string } {
  try {
    if (!/^[@a-zA-Z0-9/_.:-]+$/.test(name)) return { ok: false, error: '非法包名' }
    const pkg = readProfilePkg()
    const prev = JSON.stringify(pkg)
    pkg.dependencies = pkg.dependencies || {}
    pkg.dsh = pkg.dsh || {}; pkg.dsh.profile = pkg.dsh.profile || {}
    const bundles: string[] = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : []
    if (!bundles.includes(name)) bundles.push(name)
    pkg.dsh.profile.bundles = bundles
    pkg.dependencies[name] = spec || name
    writeProfilePkg(pkg)
    const r = spawnSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts'], {
      cwd: dshProfileDir(), timeout: 300000, env: { ...process.env },
    })
    if (r.status !== 0) {
      // 回滚 profile 清单
      fs.writeFileSync(path.join(dshProfileDir(), 'package.json'), prev, 'utf8')
      const err = (r.stderr || r.stdout || '').toString().trim().split('\n').slice(-3).join(' | ')
      return { ok: false, error: `安装失败: ${err || 'npm install 返回非零'}` }
    }
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: e.message }
  }
}

export function removeBundle(name: string): { ok: boolean } {
  try {
    ensureDshProfile()
    const pkg = readProfilePkg()
    pkg.dsh = pkg.dsh || {}; pkg.dsh.profile = pkg.dsh.profile || {}
    pkg.dsh.profile.bundles = (pkg.dsh.profile.bundles || []).filter((b: string) => b !== name)
    if (pkg.dependencies) delete pkg.dependencies[name]
    writeProfilePkg(pkg)
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

export function marketFiltered(indexDoc: any): any[] {
  return filterMarketPlugins(indexDoc?.plugins || [])
}
