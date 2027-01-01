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
import { isDomesticProvider } from './public-models.js'
import { createWebServerShim } from './webserver-shim.js'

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
  // 从插件 settings.lastCatalog 读取上游真实 contextWindow/maxTokens（llm.listModels 不携带）
  const realMeta = new Map<string, any>()
  try {
    const st: any = getDshSettings()
    for (const d of (st?.describe?.() || [])) {
      const ns = String(d?.ns || '')
      const regions = d?.value?.regions || {}
      for (const [rk, rv] of Object.entries(regions)) {
        const prefix = ns === 'dsh-connect-workbuddy' ? (rk === 'global' ? 'workbuddy-global' : 'workbuddy')
          : ns === 'dsh-connect-trae' ? (rk === 'global' ? 'trae-global' : 'trae') : ''
        for (const m of ((rv as any)?.lastCatalog || [])) {
          if (!m?.id) continue
          realMeta.set(prefix + '\u0000' + String(m.id), m)
          realMeta.set(String(m.id), m)
        }
      }
    }
  } catch { /* ignore */ }
  const models: any[] = []
  for (const p of providers) {
    const pid = String(p?.id || p?.provider || '')
    try {
      const ms = await llm.listModels?.(pid)
      for (const m of ms || []) {
        const id = String((m as any)?.id || (m as any)?.model || '')
        // 渲染层后缀（WorkBuddy displayName 的「 · xN」）不属于持久化 name；多层污染一并剥除
        if (m && typeof m.name === 'string') m.name = m.name.replace(/(\s*·\s*x[0-9.]+)+\s*$/g, '')
        const meta = realMeta.get(pid + '\u0000' + id) || realMeta.get(id)
        models.push({
          provider: pid, providerName: p.name, ...m,
          ...(meta?.contextWindow ? { contextWindow: Number(meta.contextWindow) } : {}),
          ...(meta?.nativeContextWindow ? { nativeContextWindow: Number(meta.nativeContextWindow) } : {}),
          ...(meta?.maxContextWindow ? { maxContextWindow: Number(meta.maxContextWindow) } : {}),
          ...(meta?.maxTokens ? { maxTokens: Number(meta.maxTokens) } : {}),
          ...(meta?.supportsImages !== undefined ? { supportsImages: !!meta.supportsImages, input: meta.supportsImages ? ['text', 'image'] : ['text'] } : {}),
          ...(meta?.multimodal !== undefined ? { multimodal: !!meta.multimodal } : {}),
        })
      }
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
          const provider = providerOf(rk)
          if (!id || !isDomesticProvider(provider)) continue
          out.push({ provider, id, name: String(m.name || id), creditMultiplier: 0 })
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
    if (!isDomesticProvider(String((m as any).provider || ''))) continue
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
      id: String(m.id), name: String(m.name || m.id).replace(/(\s*·\s*x[0-9.]+)+\s*$/g, ''),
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
    // trae：不再由平台播种 lastCatalog——trae 的目录行必须带插件自己 discover 出的
    // wireConfigName/wireFunction（否则 shim 请求会 400 request has no model），
    // 目录由插件在运行时刷新自动重建；平台只保留 enabled 开关。
  } catch (e: any) { log.push('目录播种: ' + String(e?.message || e).slice(0, 120)) }
}

const runtimeLogQueue: Promise<void>[] = []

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
    // dsh-model 带 detached daemon 自愈循环（2min watchLocalServices / 10min checkDaemonVersion /
    // 3s autoSetup spawn），与 Fastify 主进程同进程时会反复抢 .lock/写 .tmp 并阻塞 event loop，
    // 导致 TCP 可连但 HTTP 无响应。启动强制摘除；仅在内容变化时写盘，避免刷新 mtime。
    const FORBIDDEN_BUNDLES = new Set(['dsh-model'])
    const bundles = ['@deepseek-ai/dsh-base', ...listBundles().filter((b) => b !== '@deepseek-ai/dsh-base' && !FORBIDDEN_BUNDLES.has(b))]
    pkg.dsh = pkg.dsh || {}; pkg.dsh.profile = pkg.dsh.profile || {}
    pkg.dsh.profile.bundles = bundles
    process.env.DSH_MODEL_NO_AUTO_SETUP = '1'
    const nextPkg = JSON.stringify(pkg, null, 2) + '\n'
    if (fs.readFileSync(pkgPath, 'utf8') !== nextPkg) fs.writeFileSync(pkgPath, nextPkg, 'utf8')

    const log: string[] = []
    // 注入最小 webServer 服务，使 WB/Trae 原生账号/扫码/导入导出/签到路由可挂载
    const patchFile = path.join(profileDir, 'cordis.patch.yml')
    const shimMarker = 'atlas-webserver-shim'
    try {
      const cur = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : ''
      if (!cur.includes(shimMarker)) {
        const extra = `\n# ${shimMarker}: 内嵌运行时 webServer 适配，供插件注册原生账号路由\n- insert:\n    - id: ${shimMarker}\n      name: ./atlas-webserver-shim.mjs\n`
        const rootIdx = cur.indexOf('- id: ')
        const next = rootIdx >= 0 ? cur.slice(0, rootIdx) + extra + cur.slice(rootIdx) : cur + extra
        fs.writeFileSync(patchFile, next, 'utf8')
      }
      const shimFile = path.join(profileDir, 'atlas-webserver-shim.mjs')
      const shimSrc = [
        'import { registerAtlasShim } from "./atlas-webserver-shim-impl.mjs";',
        'export function apply(ctx) {',
        '  const shim = registerAtlasShim();',
        '  ctx.provide("webServer", shim);',
        '}',
        ''
      ].join('\n')
      if (!fs.existsSync(shimFile)) fs.writeFileSync(shimFile, shimSrc, 'utf8')
      const implFile = path.join(profileDir, 'atlas-webserver-shim-impl.mjs')
      const implSrc = [
        'const routes = globalThis.__ATLAS_WEBSERVER_ROUTES__ ??= new Map();',
        'export function registerAtlasShim() {',
        '  return {',
        '    register(entry) {',
        '      const key = (entry.kind || "exact") + ":" + entry.path;',
        '      if (routes.has(key)) return () => {};',
        '      routes.set(key, entry);',
        '      return () => { routes.delete(key); };',
        '    },',
        '    registerUpgrade() { return () => {}; },',
        '    registerFallback() { return () => {}; },',
        '    close() { return Promise.resolve(); },',
        '  };',
        '}',
        ''
      ].join('\n')
      if (!fs.existsSync(implFile)) fs.writeFileSync(implFile, implSrc, 'utf8')
    } catch (e: any) { log.push('webServer shim 注入失败: ' + String(e?.message || e).slice(0, 120)) }

    const home = path.dirname(path.dirname(profileDir)) // DATA_DIR/dsh-host 或 DSH_RUNTIME_HOME
    syncDshCredentials(home, log)
    process.env.DSH_HOME = home
    const snap = le.createLaunchEnvironmentSnapshot([{ source: 'process', values: { DSH_HOME: home, DSH_PROFILE: 'atlas' } }])
    const b = await pb.runProfile({ environment: snap, profile: 'atlas', patchFiles: [], args: [] })
    booted = b
    const ctx = b.ctx
    ctxRef = ctx
    // 若 patch 注入的 webServer 服务没生效，兜底直接 provide（boot 已完成，ctx 可用）
    try {
      if (!ctx.get?.('webServer')) {
        const { createWebServerShim } = await import('./webserver-shim.js')
        const shim = createWebServerShim()
        ctx.provide?.('webServer', shim)
      }
    } catch { /* ignore */ }
    llmRef = ctx.get?.('llm') || null
    settingsRef = ctx.get?.('settings') || null
    // 宿主 logger 诊断输出：exporter 需带 levels（默认 2=info 及以上），error=0/warn=1 都会通过
    try {
      // ctx 是 Proxy：直接属性访问 logger（cordis ctx.logger 是 getter）
      let logger: any = null
      try { logger = (ctx as any).logger ?? null } catch { /* ignore */ }
      if (!logger) { /* 无 logger 服务时跳过 exporter */ }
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
              // 非阻塞限流写：错误风暴下不阻塞 Fastify 主线程
              const fsPromises = fs.promises
              if (runtimeLogQueue.length < 40) {
                runtimeLogQueue.push(fsPromises.appendFile(logFile, line.slice(0, 2000) + '\n').catch(() => {}))
                if (runtimeLogQueue.length === 1) {
                  const drain = () => {
                    const p = runtimeLogQueue.shift()
                    if (p) p.finally(() => { if (runtimeLogQueue.length) drain() })
                  }
                  drain()
                }
              }
            } catch { /* ignore */ }
          },
        })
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

export function getDshRuntimeHome(): string { return path.dirname(path.dirname(dshProfileDir())) }
