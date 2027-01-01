/** DSH 插件宿主管理：profile 目录、已装 bundle 列表、安装/卸载（真实写入嵌入 profile 的 dependencies 并 npm install）。 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { settings } from './config.js'
import { filterMarketPlugins } from './dsh-market.js'

/**
 * DSH 系统核心组件：`@deepseek-ai/dsh-base` 提供 llm/settings/pluginManager 等基础服务，
 * 是内嵌 DSH 运行时启动的前提 —— 不可停用、不可卸载（仅可更新）。
 */
export const DSH_CORE_BUNDLES: readonly string[] = Object.freeze(['@deepseek-ai/dsh-base'])

export function isCoreBundle(name: string): boolean {
  return DSH_CORE_BUNDLES.includes(String(name || ''))
}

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

/** 已停用的 bundle 列表（profile.dsh.profile.disabledBundles）。 */
export function listDisabledBundles(): string[] {
  try {
    const pkg = readProfilePkg()
    const arr = pkg.dsh?.profile?.disabledBundles
    return Array.isArray(arr) ? arr.map(String) : []
  } catch {
    return []
  }
}

/** 启用/停用 bundle（核心组件不可停用）。返回 {ok, error?, code?}。 */
export function toggleBundle(name: string, enabled: boolean): { ok: boolean; error?: string; code?: string } {
  const n = String(name || '').trim()
  if (!n) return { ok: false, error: '缺少插件名', code: 'invalid_name' }
  if (isCoreBundle(n)) return { ok: false, error: '核心组件不可停用', code: 'core_plugin_protected' }
  try {
    const pkg = readProfilePkg()
    pkg.dsh = pkg.dsh || {}; pkg.dsh.profile = pkg.dsh.profile || {}
    const disabled: string[] = Array.isArray(pkg.dsh.profile.disabledBundles) ? pkg.dsh.profile.disabledBundles.map(String) : []
    let bundles: string[] = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles.map(String) : []
    if (enabled) {
      pkg.dsh.profile.disabledBundles = disabled.filter((x) => x !== n)
      if (!bundles.includes(n)) bundles.push(n)
    } else {
      if (!disabled.includes(n)) disabled.push(n)
      bundles = bundles.filter((x) => x !== n)
    }
    pkg.dsh.profile.bundles = bundles
    pkg.dsh.profile.disabledBundles = disabled
    writeProfilePkg(pkg)
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: e.message }
  }
}

export interface BundleInfo { name: string; core: boolean; enabled: boolean; version?: string; description?: string }

/** 已装 bundle 视图：含核心标记与启停状态（供前端渲染）。 */
export function listBundleInfos(): BundleInfo[] {
  const deps = listBundleDeps()
  const disabled = new Set(listDisabledBundles())
  const names = new Set<string>([...listBundles(), ...Object.keys(deps), ...DSH_CORE_BUNDLES])
  const out: BundleInfo[] = []
  for (const name of names) {
    if (!name || name === '@deepseek-ai/dsh-base' && false) continue
    let version: string | undefined
    let description: string | undefined
    try {
      const mf = path.join(dshProfileDir(), 'node_modules', name, 'package.json')
      if (fs.existsSync(mf)) {
        const m = JSON.parse(fs.readFileSync(mf, 'utf8'))
        version = m.version; description = m.description
      }
    } catch { /* ignore */ }
    const core = isCoreBundle(name)
    const enabled = core ? true : (listBundles().includes(name) && !disabled.has(name))
    out.push({ name, core, enabled, ...(version ? { version } : {}), ...(description ? { description } : {}) })
  }
  return out.sort((a, b) => (a.core === b.core ? a.name.localeCompare(b.name) : a.core ? -1 : 1))
}

export function installBundle(name: string, spec?: string): { ok: boolean; error?: string } {
  try {
    if (!/^[@a-zA-Z0-9/_.:-]+$/.test(name)) return { ok: false, error: '非法包名' }
    if (isCoreBundle(name)) return { ok: false, error: '核心组件随系统镜像发布，不可通过市场安装' }
    const pkg = readProfilePkg()
    const prev = JSON.stringify(pkg)
    pkg.dependencies = pkg.dependencies || {}
    pkg.dsh = pkg.dsh || {}; pkg.dsh.profile = pkg.dsh.profile || {}
    const bundles: string[] = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : []
    if (!bundles.includes(name)) bundles.push(name)
    pkg.dsh.profile.bundles = bundles
    // npm 安装规格：显式版本写 name@version，否则写 name@latest（直接写 name 会变成 name@name 触发 notarget）
    pkg.dependencies[name] = spec || name + '@latest'
    writeProfilePkg(pkg)
    const installSpec = spec || name + '@latest'
    const r = spawnSync('npm', ['install', installSpec, '--legacy-peer-deps', '--no-audit', '--no-fund', '--ignore-scripts'], {
      cwd: dshProfileDir(), timeout: 300000, env: { ...process.env },
    })
    if (r.status !== 0) {
      // 回滚 profile 清单与 node_modules（避免残留半成品）
      fs.writeFileSync(path.join(dshProfileDir(), 'package.json'), prev, 'utf8')
      try { fs.rmSync(path.join(dshProfileDir(), 'node_modules', name), { recursive: true, force: true }) } catch { /* ignore */ }
      const err = (r.stderr || r.stdout || '').toString().trim().split('\n').slice(-3).join(' | ')
      return { ok: false, error: `安装失败: ${err || 'npm install 返回非零'}` }
    }
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: e.message }
  }
}

export function removeBundle(name: string): { ok: boolean; error?: string; code?: string } {
  const n = String(name || '').trim()
  if (isCoreBundle(n)) return { ok: false, error: '核心组件不可卸载', code: 'core_plugin_protected' }
  try {
    ensureDshProfile()
    const pkg = readProfilePkg()
    pkg.dsh = pkg.dsh || {}; pkg.dsh.profile = pkg.dsh.profile || {}
    pkg.dsh.profile.bundles = (pkg.dsh.profile.bundles || []).filter((b: string) => b !== n)
    if (Array.isArray(pkg.dsh.profile.disabledBundles)) {
      pkg.dsh.profile.disabledBundles = pkg.dsh.profile.disabledBundles.filter((b: string) => b !== n)
    }
    if (pkg.dependencies) delete pkg.dependencies[n]
    writeProfilePkg(pkg)
    try { fs.rmSync(path.join(dshProfileDir(), 'node_modules', n), { recursive: true, force: true }) } catch { /* ignore */ }
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: e.message }
  }
}

export function marketFiltered(indexDoc: any): any[] {
  return filterMarketPlugins(indexDoc?.plugins || [])
}
