/**
 * 内嵌 DSH 运行时（可选）：不监听任何端口，仅以 cordis 服务形式提供 ctx.llm / pluginManager。
 * 通过 @deepseek-ai/dsh 的 profile-boot 在进程内启动一个 profile（dsh-base + 已登记 bundle）。
 * 若未安装 @deepseek-ai/dsh 或启动失败，返回明确状态但不影响主服务。
 */
import path from 'node:path'
import fs from 'node:fs'
import { settings } from './config.js'
import { dshProfileDir, ensureDshProfile, listBundles } from './dsh-host.js'
import { nowIso } from './db.js'

export interface DshModelInfo {
  provider: string
  providerName?: string
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  [k: string]: any
}

export interface DshState {
  status: 'idle' | 'starting' | 'ready' | 'unavailable' | 'error'
  error?: string
  errors?: string[]
  providers?: any[]
  models?: any[]
  bundles?: string[]
  profileDir?: string
}

let state: DshState = { status: 'idle' }
let booted: any = null
let llmRef: any = null
let ctxRef: any = null
let settingsRef: any = null

export function dshRuntimeStatus(): DshState {
  return state
}

/** 取内嵌 DSH 的 llm 服务（未就绪返回 undefined）。 */
export function getDshLlm(): any {
  return llmRef
}

/** 取内嵌 DSH 的 cordis ctx（配置/设置接口用）。 */
export function getDshCtx(): any {
  return ctxRef
}

/** 取内嵌 DSH 的 settings 服务（插件配置表单）。 */
export function getDshSettings(): any {
  return settingsRef
}

/** 测试钩子：注入假 settings 服务。 */
export function __setDshSettingsForTest(s: any): void {
  settingsRef = s
  if (s) ctxRef = { get: (k: string) => (k === 'settings' ? s : null) }
}

/** 测试钩子：注入假 llm 与状态。 */
export function __setDshLlmForTest(llm: any, next?: Partial<DshState>): void {
  llmRef = llm
  if (next) state = { ...state, ...next }
}

export function __resetDshForTest(): void {
  llmRef = null
  ctxRef = null
  settingsRef = null
  state = { status: 'idle' }
}

export const DSH_PLATFORM_TO_PROVIDER: Record<string, string[]> = {
  workbuddy: ['workbuddy', 'workbuddy-global'],
  'workbuddy-global': ['workbuddy-global', 'workbuddy'],
  minimax: ['minimaxcode'],
  minimaxcode: ['minimaxcode'],
  trae: ['trae'],
  'deepseek-web': ['deepseek-account'],
  deepseek: ['deepseek-account', 'deepseek-official'],
  'deepseek-account': ['deepseek-account'],
  'deepseek-official': ['deepseek-official'],
}

export function mapPlatformToProviders(platform: string): string[] {
  const p = String(platform || '')
  if (DSH_PLATFORM_TO_PROVIDER[p]) return DSH_PLATFORM_TO_PROVIDER[p]
  return p ? [p] : []
}

/** 解析对外模型到 DSH {provider, model}：先按平台绑定映射，再按运行时模型 id 查找；找不到返回 null。 */
export function resolveDshRoute(modelId: string, catalogItem?: any): { provider: string; model: string; platform?: string } | null {
  if (state.status !== 'ready' || !llmRef) return null
  const providers: any[] = Array.isArray(state.providers) ? state.providers : []
  const providerIds = new Set(providers.map((p: any) => String(p.id || p.provider || '')))
  if (!providerIds.size) return null
  if (catalogItem) {
    const platform = String(catalogItem.provider || '')
    const candidates = mapPlatformToProviders(platform)
    for (const cand of candidates) {
      if (providerIds.has(cand)) return { provider: cand, model: String(catalogItem.upstreamModel || modelId), platform }
    }
    // 运行时模型 id 直接命中
    const direct = (state.models || []).find((m: any) => m && String(m.id || m.model || '') === String(catalogItem.upstreamModel || modelId))
    if (direct) return { provider: String(direct.provider), model: String(direct.id), platform }
    return null
  }
  const hit = (state.models || []).find((m: any) => m && String(m.id || m.model || '') === String(modelId))
  if (hit) return { provider: String(hit.provider), model: String(hit.id), platform: String(hit.provider) }
  return null
}

/** 刷新运行时模型（按 provider 枚举）。 */
export async function refreshDshModels(): Promise<DshState> {
  const llm = llmRef
  if (!llm) return state
  const errors: string[] = []
  let providers: any[] = []
  try {
    providers = llm.listProviders?.() || []
  } catch (e: any) {
    errors.push('listProviders: ' + String(e?.message || e).slice(0, 120))
  }
  const models: any[] = []
  for (const p of providers) {
    const pid = String(p?.id || p?.provider || '')
    try {
      const ms = await llm.listModels?.(pid)
      for (const m of ms || []) models.push({ provider: pid, providerName: p.name, ...m })
    } catch (e: any) {
      errors.push(`${pid}: ` + String(e?.message || e).slice(0, 120))
    }
  }
  // 免费判定：creditMultiplier 严格等于 0（WB 插件口径）
  for (const m of models) {
    const cm = (m as any).creditMultiplier !== undefined ? (m as any).creditMultiplier : (m as any).credit_multiplier
    ;(m as any).free = cm !== undefined && cm !== null && Number(cm) === 0
    if (cm !== undefined && cm !== null) (m as any).creditMultiplier = Number(cm)
  }
  state = { ...state, status: state.status === 'ready' ? 'ready' : state.status, providers, models, errors }
  ;(state as any).models = models
  ;(state as any).refreshedAt = nowIso()
  return state
}


/** 从 DSH settings 的插件目录（lastCatalog）收集免费模型：WB 每 6 小时刷新把 creditMultiplier 写在这里。 */
export function freeModelsFromSettings(): Array<{ provider: string; id: string; name: string; creditMultiplier: number }> {
  const out: Array<{ provider: string; id: string; name: string; creditMultiplier: number }> = []
  try {
    const st: any = settingsRef
    if (!st || typeof st.describe !== 'function') return out
    const list: any[] = st.describe() || []
    for (const d of list) {
      const ns = String(d?.ns || '')
      const val = d?.value || {}
      const regions = val.regions
      if (!regions || typeof regions !== 'object') continue
      // region → provider
      const providerOf = (rk: string): string => {
        if (ns === 'dsh-connect-workbuddy') return rk === 'global' ? 'workbuddy-global' : 'workbuddy'
        if (ns === 'dsh-connect-trae') return rk === 'global' ? 'trae-global' : 'trae'
        return rk === 'global' ? ns + '-global' : ns
      }
      for (const rk of Object.keys(regions)) {
        const cat = regions[rk] && Array.isArray(regions[rk].lastCatalog) ? regions[rk].lastCatalog : []
        for (const m of cat) {
          if (!m || m.creditMultiplier === undefined || m.creditMultiplier === null) continue
          if (Number(m.creditMultiplier) !== 0) continue
          const id = String(m.id || '')
          if (!id) continue
          out.push({ provider: providerOf(rk), id, name: String(m.name || id), creditMultiplier: 0 })
        }
      }
    }
  } catch { /* ignore */ }
  return out
}

/** 运行时模型 + 插件设置目录 → 免费模型集合（转成 syncFreeModels 需要的 runtime 形状）。 */
export function freeModelInputs(): any[] {
  const out: any[] = []
  const seen = new Set<string>()
  for (const f of freeModelsFromSettings()) {
    const k = f.provider + '\u0000' + f.id
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ provider: f.provider, id: f.id, name: f.name, creditMultiplier: 0 })
  }
  for (const m of (state.models || [])) {
    if (!m) continue
    const cm = (m as any).creditMultiplier !== undefined ? (m as any).creditMultiplier : (m as any).credit_multiplier
    if (cm === undefined || cm === null || Number(cm) !== 0) continue
    const k = String((m as any).provider || '') + '\u0000' + String((m as any).id || '')
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ provider: String((m as any).provider || ''), id: String((m as any).id || ''), name: String((m as any).name || (m as any).id || ''), creditMultiplier: 0 })
  }
  return out
}

/** 刷新运行时模型并同步免费模型自动声明（供定时任务与手动刷新共用）。 */
export async function refreshAndSyncFree(by = 'scheduler'): Promise<{ freeCount: number; created: number; updated: number; revoked: number; skipped: number; models: number }> {
  const st = await refreshDshModels()
  try {
    const { syncFreeModels } = await import('./public-models.js')
    const r = syncFreeModels(freeModelInputs(), by)
    return { ...r, models: (st.models || []).length }
  } catch (e: any) {
    return { freeCount: 0, created: 0, updated: 0, revoked: 0, skipped: 0, models: (st.models || []).length }
  }
}

let modelRefreshTimer: any = null
/** 免费模型周期刷新（默认 6 小时，可在 state_entries 用 model_refresh_hours 覆盖）。 */
export function startModelRefreshScheduler(hours = 6): void {
  if (modelRefreshTimer) return
  const syncMs = 10 * 60 * 1000 // 每 10 分钟从插件目录同步免费模型（跟随 WB 6h 刷新）
  const fullMs = Math.max(30 * 60 * 1000, Number(hours) * 3600 * 1000)
  let tick = 0
  modelRefreshTimer = setInterval(() => {
    tick++
    const full = (tick * syncMs) % fullMs === 0
    if (full) refreshAndSyncFree('scheduler').catch(() => {})
    else { try { import('./public-models.js').then((m) => m.syncFreeModels(freeModelInputs(), 'scheduler')).catch(() => {}) } catch { /* ignore */ } }
  }, syncMs)
  if (typeof modelRefreshTimer.unref === 'function') modelRefreshTimer.unref()
}
export function stopModelRefreshScheduler(): void {
  if (modelRefreshTimer) { clearInterval(modelRefreshTimer); modelRefreshTimer = null }
}
export function modelRefreshStatus(): any {
  return { refreshedAt: (state as any).refreshedAt || '', models: (state.models || []).length, freeModels: (state.models || []).filter((m: any) => m && m.free).length, schedulerRunning: !!modelRefreshTimer }
}

function linkIfMissing(source: string, target: string, log: string[]): void {
  try {
    if (!fs.existsSync(source)) return
    if (fs.existsSync(target)) return
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.symlinkSync(source, target)
  } catch (e: any) {
    log.push(`凭据桥接失败 ${target}: ${String(e.message).slice(0, 80)}`)
  }
}

/** 把池子凭据（CRED_DIR / DATA_DIR）软链接到嵌入 DSH home，供模型插件读取。幂等。 */
export function syncDshCredentials(home: string, log: string[] = []): void {
  const credDir = settings.credDir
  try {
    if (fs.existsSync(credDir)) {
      linkIfMissing(path.join(credDir, 'workbuddy-vault'), path.join(home, 'workbuddy-vault'), log)
      for (const entry of fs.readdirSync(credDir)) {
        if (!/^\.(workbuddy|trae|minimax)/.test(entry)) continue
        linkIfMissing(path.join(credDir, entry), path.join(home, entry), log)
      }
    }
    // 旧数据目录里也找一遍
    for (const entry of fs.readdirSync(settings.dataDir)) {
      if (!/^\.(workbuddy|trae|minimax)/.test(entry)) continue
      linkIfMissing(path.join(settings.dataDir, entry), path.join(home, entry), log)
    }
  } catch (e: any) {
    log.push('凭据桥接: ' + String(e?.message || e).slice(0, 100))
  }
}


/** 启动后向模型插件的 settings 播种 lastCatalog（否则 pi-ai profiles 无模型，流式会 UNKNOWN_MODEL）。 */
async function seedPluginCatalogs(ctx: any, log: string[]): Promise<void> {
  try {
    const settings = ctx.get?.('settings')
    if (!settings || typeof settings.update !== 'function') return
    let nsList: string[] = []
    try { nsList = (settings.describe?.() || []).map((d: any) => String(d.ns || '')) } catch { /* ignore */ }
    const has = (ns: string) => nsList.includes(ns)
    const toModel = (m: any) => ({
      id: String(m.id), name: String(m.name || m.id),
      contextWindow: Number(m.contextWindow || 128000), maxTokens: Number(m.maxTokens || 8192),
      ...(m.creditMultiplier === undefined ? {} : { creditMultiplier: Number(m.creditMultiplier) }),
      ...(m.promos === undefined ? {} : { promos: m.promos }),
    })
    // 保留已有 lastCatalog 里的倍率/促销字段（插件每 6 小时刷新写入），种子不得把它们抹掉
    try {
      const list0: any[] = (typeof settings.describe === 'function' ? settings.describe() : []) || []
      const hit0 = list0.find((d: any) => String(d.ns) === 'dsh-connect-workbuddy')
      const oldRegions = (hit0 && hit0.value && hit0.value.regions) || {}
      const keepByRegion: Record<string, Map<string, any>> = {}
      for (const rk of Object.keys(oldRegions)) {
        const cat = oldRegions[rk] && Array.isArray(oldRegions[rk].lastCatalog) ? oldRegions[rk].lastCatalog : []
        const mp = new Map<string, any>()
        for (const mm of cat) if (mm && mm.id && mm.creditMultiplier !== undefined) mp.set(String(mm.id), { creditMultiplier: mm.creditMultiplier, ...(mm.promos === undefined ? {} : { promos: mm.promos }) })
        keepByRegion[rk] = mp
      }
      ;(globalThis as any).__wbKeep = keepByRegion
    } catch { /* ignore */ }
    // workbuddy：两个 region 共用 settings ns dsh-connect-workbuddy
    if (has('dsh-connect-workbuddy')) {
      try {
        const cn: any[] = (await llmRef.listModels?.('workbuddy').catch(() => [])) || []
        const glob: any[] = (await llmRef.listModels?.('workbuddy-global').catch(() => [])) || []
        const regions: any = {}
        const keep: Record<string, Map<string, any>> = (globalThis as any).__wbKeep || {}
        const merge = (rk: string, arr: any[]) => arr.map((m: any) => {
          const base = toModel(m)
          const k = keep[rk] && keep[rk].get(String(base.id))
          return k ? { ...base, ...k } : base
        })
        if (cn.length) regions.cn = { lastCatalog: merge('cn', cn) }
        if (glob.length) regions.global = { lastCatalog: merge('global', glob) }
        if (Object.keys(regions).length) {
          await settings.update('dsh-connect-workbuddy', { regions })
          log.push(`已播种 workbuddy 模型目录：${cn.length + glob.length} 个`)
        }
      } catch (e: any) { log.push('workbuddy 目录播种失败: ' + String(e?.message || e).slice(0, 160)) }
    }
    // trae：settings ns dsh-connect-trae
    if (has('dsh-connect-trae')) {
      try {
        const ms: any[] = (await llmRef.listModels?.('trae').catch(() => [])) || []
        if (ms.length) {
          const lastCatalog = ms.map((m: any) => ({
            id: String(m.id), name: String(m.name || m.id),
            contextWindow: Number(m.contextWindow || 128000), maxTokens: Number(m.maxTokens || 8192),
            input: Array.isArray(m.input) ? m.input : ['text'],
            creditMultiplier: Number(m.creditMultiplier ?? 1),
            wireFunction: String(m.wireFunction || ''),
            wireConfigName: String(m.wireConfigName || ''),
            multimodal: !!m.multimodal,
            activityDiscount: m.activityDiscount ?? null,
            unreachable: !!m.unreachable,
          }))
          await settings.update('dsh-connect-trae', { regions: { cn: { enabled: true, lastCatalog } } })
          log.push(`已播种 trae 模型目录：${ms.length} 个`)
        }
      } catch (e: any) { log.push('trae 目录播种失败: ' + String(e?.message || e).slice(0, 160)) }
    }
  } catch (e: any) { log.push('目录播种: ' + String(e?.message || e).slice(0, 120)) }
}

export async function startDshRuntime(): Promise<DshState> {
  if (state.status === 'ready') return state
  state = { status: 'starting' }
  try {
    const pb = await import('@deepseek-ai/dsh/profile-boot' as any).catch(() => null)
    const le = await import('@deepseek-ai/dsh-launch-environment' as any).catch(() => null)
    if (!pb || !le) {
      state = { status: 'unavailable', error: '未安装 @deepseek-ai/dsh（npm i @deepseek-ai/dsh 后可用）' }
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

    const home = path.dirname(path.dirname(profileDir)) // DATA_DIR/dsh-host 或 DSH_RUNTIME_HOME
    const log: string[] = []
    syncDshCredentials(home, log)
    process.env.DSH_HOME = home
    const snap = le.createLaunchEnvironmentSnapshot([{ source: 'process', values: { DSH_HOME: home, DSH_PROFILE: 'atlas' } }])
    const b = await pb.runProfile({ environment: snap, profile: 'atlas', patchFiles: [], args: [] })
    booted = b
    const ctx = b.ctx
    ctxRef = ctx
    llmRef = ctx.get?.('llm') || null
    settingsRef = ctx.get?.('settings') || null
    // 宿主 logger 诊断输出：exporter 需带 levels（默认 2=info 及以上），error=0/warn=1 都会通过
    try {
      // 找出宿主 ctx 里 logger 服务的真实键名
      const svcKeys: string[] = []
      try { for (const k of ctx.keys?.() || []) svcKeys.push(String(k)) } catch { /* ignore */ }
      console.error('[dsh-diag] ctx services:', svcKeys.join(',').slice(0, 600) || '(keys() unavailable)')
      const logger = ctx.get?.('logger') || ctx.get?.('Logger') || null
      console.error('[dsh-diag] logger service =', logger ? 'present' : 'absent', '| exporter =', logger && typeof logger.exporter === 'function' ? 'fn' : 'missing')
      if (logger && typeof logger.exporter === 'function') {
        const logFile = path.join(home, 'dsh-runtime.log')
        logger.exporter({
          colors: 0,
          levels: { default: 0 } as any,

          formatters: { o: (v: any) => { try { return JSON.stringify(v) } catch { return String(v) } } } as any,
          export: (message: any) => {
            try {
              const args = Array.isArray(message?.args) ? message.args : []
              let text = args.map((a: any) => (a instanceof Error ? (a.stack || a.message) : typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')
              if (args.length && typeof args[0] === 'string' && args[0].includes('%')) {
                text = text.replace(/%[soOdfj]/g, '')
              }
              const line = new Date(Number(message?.ts || Date.now())).toISOString() + ' [' + String(message?.type || 'info') + '][' + String(message?.name || '') + '] ' + text
              fs.appendFileSync(logFile, line.slice(0, 4000) + '\n')
            } catch { /* ignore */ }
          },
        })
        fs.appendFileSync(logFile, '[diag] exporter registered\n')
      }
    } catch (e: any) { console.error('[dsh-diag] exporter 注册失败:', String(e?.message || e)) }
    state = { status: 'ready', bundles, profileDir, errors: log }
    await refreshAndSyncFree('runtime-start')
    await seedPluginCatalogs(ctx, log)
    startModelRefreshScheduler(6)
    if (log.length) state.errors = [...(state.errors || []), ...log]
    return state
  } catch (e: any) {
    state = { status: 'error', error: String(e?.message || e).slice(0, 300) }
    return state
  }
}

export async function stopDshRuntime(): Promise<void> {
  try { await booted?.shutdown?.dispose?.() } catch { /* ignore */ }
  booted = null
  llmRef = null
  ctxRef = null
  settingsRef = null
  state = { status: 'idle' }
}
