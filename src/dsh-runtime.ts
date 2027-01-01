/**
 * 内嵌 DSH 运行时（可选）：不监听任何端口，仅以 cordis 服务形式提供 ctx.llm / pluginManager。
 * 通过 @deepseek-ai/dsh 的 profile-boot 在进程内启动一个 profile（dsh-base + 已登记 bundle）。
 * 若未安装 @deepseek-ai/dsh 或启动失败，返回明确状态但不影响主服务。
 */
import path from 'node:path'
import fs from 'node:fs'
import { settings } from './config.js'
import { dshProfileDir, ensureDshProfile, listBundles } from './dsh-host.js'

interface DshState {
  status: 'idle' | 'starting' | 'ready' | 'unavailable' | 'error'
  error?: string
  providers?: any[]
  models?: any[]
  bundles?: string[]
  profileDir?: string
}

let state: DshState = { status: 'idle' }
let booted: any = null

export function dshRuntimeStatus(): DshState {
  return state
}

export async function startDshRuntime(): Promise<DshState> {
  if (state.status === 'ready') return state
  state = { status: 'starting' }
  try {
    const pb = await import('@deepseek-ai/dsh/profile-boot' as any).catch(() => null)
    const le = await import('@deepseek-ai/dsh-launch-environment' as any).catch(() => null)
    if (!pb || !le) {
      state = { status: 'unavailable', error: '未安装 @deepseek-ai/dsh（npm i -D @deepseek-ai/dsh 后可用）' }
      return state
    }
    ensureDshProfile()
    const profileDir = dshProfileDir()
    const pkgPath = path.join(profileDir, 'package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    const bundles = ['@deepseek-ai/dsh-base', ...listBundles().filter((b) => b !== '@deepseek-ai/dsh-base')]
    pkg.dsh = pkg.dsh || {}; pkg.dsh.profile = pkg.dsh.profile || {}
    pkg.dsh.profile.bundles = bundles
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')

    const home = path.dirname(path.dirname(profileDir)) // DATA_DIR/dsh-host
    process.env.DSH_HOME = home
    const snap = le.createLaunchEnvironmentSnapshot([{ source: 'process', values: { DSH_HOME: home, DSH_PROFILE: 'atlas' } }])
    const b = await pb.runProfile({ environment: snap, profile: 'atlas', patchFiles: [], args: [] })
    booted = b
    const ctx = b.ctx
    const llm = ctx.get?.('llm')
    const providers = llm?.listProviders?.() ? llm.listProviders() : []
    const models: any[] = []
    for (const p of providers) {
      try {
        const ms = await llm?.listModels?.(p.id)
        for (const m of ms || []) models.push({ provider: p.id, providerName: p.name, ...m })
      } catch { /* 该 provider 可能无 adapter */ }
    }
    state = { status: 'ready', providers, models, bundles, profileDir }
    return state
  } catch (e: any) {
    state = { status: 'error', error: String(e?.message || e).slice(0, 300) }
    return state
  }
}

export async function stopDshRuntime(): Promise<void> {
  try { await booted?.shutdown?.dispose?.() } catch { /* ignore */ }
  booted = null
  state = { status: 'idle' }
}
