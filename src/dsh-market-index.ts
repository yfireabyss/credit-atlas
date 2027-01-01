/**
 * DSH 官方插件市场索引：多源抓取 + 落盘缓存 + 搜索/分页。
 *
 * 源（依次尝试，任一成功即用）：
 *   1) https://fastly.jsdelivr.net/npm/dsh-plugin-catalog/index.json
 *   2) https://dshopen.org/index.json
 *   3) https://registry.npmmirror.com/dsh-plugin-catalog/latest → 下载 tarball 解压取 index.json（国内最快）
 * 缓存落盘：DATA_DIR/cache/dsh-market-index.json，TTL 6 小时；?refresh=1 强制刷新。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { settings } from './config.js'
import { filterMarketPlugins, isModelProviderPlugin } from './dsh-market.js'

const CACHE_TTL_MS = 6 * 3600 * 1000
// 源顺序：npmmirror 镜像（国内最快、全量 9500+ 条）优先，其次 jsdelivr，最后 dshopen.org
const SOURCES = [
  { id: 'npmmirror-tarball', url: 'https://registry.npmmirror.com/dsh-plugin-catalog/latest', timeoutMs: 40000 },
  { id: 'jsdelivr', url: 'https://fastly.jsdelivr.net/npm/dsh-plugin-catalog/index.json', timeoutMs: 20000 },
  { id: 'dshopen', url: 'https://dshopen.org/index.json', timeoutMs: 20000 },
]

export interface MarketEntry {
  name: string
  title: string
  description: { zh?: string; en?: string }
  metadata?: any
  versions?: any[]
  category?: string
  homepage?: string
  /** 模型接入类筛选结果（只有 true 才对外展示/可安装） */
  modelProvider: boolean
}

interface CacheDoc {
  fetchedAt: number
  source: string
  count: number
  plugins: MarketEntry[]
}

function cacheFile(): string {
  return path.join(settings.dataDir, 'cache', 'dsh-market-index.json')
}

function readCache(): CacheDoc | null {
  try {
    const doc = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')) as CacheDoc
    if (!doc || !Array.isArray(doc.plugins)) return null
    return doc
  } catch {
    return null
  }
}

function writeCache(doc: CacheDoc): void {
  try {
    fs.mkdirSync(path.dirname(cacheFile()), { recursive: true })
    const tmp = `${cacheFile()}.tmp-${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(doc), 'utf8')
    fs.renameSync(tmp, cacheFile())
  } catch { /* 缓存失败不影响主流程 */ }
}

/** 解析最小 tar（ustar）内容，取指定文件名。 */
function extractFromTarGz(buf: Buffer, wanted: string): Buffer | null {
  const tar = zlib.gunzipSync(buf)
  let off = 0
  while (off + 512 <= tar.length) {
    const name = tar.subarray(off, off + 100).toString('utf8').replace(/\0.*$/, '')
    const sizeOctal = tar.subarray(off + 124, off + 136).toString('utf8').replace(/\0.*$/, '').trim()
    const size = parseInt(sizeOctal || '0', 8)
    const dataStart = off + 512
    if (!name) break
    const base = name.replace(/^\.\//, '')
    if (base === wanted || base.endsWith('/' + wanted)) return tar.subarray(dataStart, dataStart + size)
    off = dataStart + Math.ceil(size / 512) * 512
  }
  return null
}

async function fetchIndexFrom(source: { id: string; url: string; timeoutMs: number }): Promise<any[] | null> {
  const r = await fetch(source.url, { signal: AbortSignal.timeout(source.timeoutMs), redirect: 'follow' })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  if (source.id === 'npmmirror-tarball') {
    const meta = await r.json() as any
    const tarball = String(meta?.dist?.tarball || '')
    if (!tarball) throw new Error('npmmirror 缺 tarball')
    const tr = await fetch(tarball, { signal: AbortSignal.timeout(source.timeoutMs), redirect: 'follow' })
    if (!tr.ok) throw new Error(`tarball HTTP ${tr.status}`)
    const buf = Buffer.from(await tr.arrayBuffer())
    const idx = extractFromTarGz(buf, 'index.json')
    if (!idx) throw new Error('tarball 内无 index.json')
    const doc = JSON.parse(idx.toString('utf8'))
    return Array.isArray(doc.plugins) ? doc.plugins : []
  }
  const doc = await r.json() as any
  return Array.isArray(doc?.plugins) ? doc.plugins : []
}

let loading: Promise<CacheDoc> | null = null

/** 取市场索引（带缓存）；refresh=true 强制刷新。 */
export async function loadMarketIndex(refresh = false): Promise<CacheDoc> {
  const cached = readCache()
  if (!refresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached
  if (!refresh && cached) return cached // 过期也先返回旧缓存，后台再刷新由调用方决定
  if (loading) return loading
  loading = (async () => {
    const errors: string[] = []
    for (const src of SOURCES) {
      try {
        const raw = await fetchIndexFrom(src)
        if (!raw) throw new Error('索引为空')
        const plugins: MarketEntry[] = raw.map((p: any) => ({
          name: String(p.name || ''),
          title: String(p.title || ''),
          description: p.description && typeof p.description === 'object' ? p.description : { en: String(p.description || '') },
          metadata: p.metadata || {},
          versions: p.versions || [],
          category: String(p.metadata?.category || ''),
          homepage: p.homepage || '',
          modelProvider: false,
        }))
        // 预先算好模型接入类标记（筛选逻辑同 dsh-market.ts）
        const kept = filterMarketPlugins(raw).map((p: any) => String(p.name || ''))
        const keptSet = new Set(kept)
        for (const p of plugins) p.modelProvider = keptSet.has(p.name)
        const doc: CacheDoc = { fetchedAt: Date.now(), source: src.id, count: raw.length, plugins }
        writeCache(doc)
        return doc
      } catch (e: any) {
        errors.push(`${src.id}: ${String(e?.message || e).slice(0, 120)}`)
      }
    }
    // 全部失败：退回旧缓存（哪怕过期）
    if (cached) return cached
    throw new Error('所有插件市场索引源均不可达：' + errors.join(' ; '))
  })()
  try {
    return await loading
  } finally {
    loading = null
  }
}

export interface MarketQueryOpts { q?: string; page?: number; pageSize?: number; refresh?: boolean; category?: string; modelOnly?: boolean }

/** 市场分类中文名（未知分类原样显示）。 */
export const MARKET_CATEGORY_LABELS: Record<string, string> = {
  model: '模型接入', tools: '工具', ui: '界面', usage: '用量与账单', session: '会话', workflow: '工作流',
  dev: '开发', memory: '记忆', theme: '主题', skill: '技能', remote: '远程', fun: '娱乐', notify: '通知',
  security: '安全', docs: '文档', browser: '浏览器', vision: '视觉', voice: '语音', git: 'Git',
  identity: '身份', market: '插件市场', agi: '智能体', wsl: 'WSL', connector: '连接器',
}

/**
 * 搜索 DSH 官方插件市场（全量插件，按市场分类归类 + 分页）。
 * opts.category 传分类 id 过滤；opts.modelOnly=true 只保留模型接入类；opts.q 关键字模糊搜索。
 */
export async function searchMarket(opts: MarketQueryOpts = {}): Promise<{
  total: number; totalAll: number; query: string; page: number; pageSize: number
  category: string; categories: Array<{ id: string; label: string; count: number }>
  source: string; fetchedAt: number; data: any[]
}> {
  const doc = await loadMarketIndex(opts.refresh === true)
  const categoriesMap = new Map<string, number>()
  for (const p of doc.plugins) {
    const c = String(p.category || p.metadata?.category || 'other')
    categoriesMap.set(c, (categoriesMap.get(c) || 0) + 1)
  }
  const categories = [...categoriesMap.entries()]
    .map(([id, count]) => ({ id, label: MARKET_CATEGORY_LABELS[id] || id, count }))
    .sort((a, b) => b.count - a.count)
  const cat = String(opts.category || '').trim()
  // 模型接入类标记按当前规则实时计算（不依赖缓存里旧标记）
  const withModelFlag = doc.plugins.map((p) => ({ ...p, modelProvider: isModelProviderPlugin({ name: p.name, description: p.description, metadata: p.metadata }) }))
  let all = withModelFlag
  if (opts.modelOnly === true) all = all.filter((p) => p.modelProvider)
  if (cat) all = all.filter((p) => String(p.category || p.metadata?.category || 'other') === cat)
  const q = String(opts.q || '').trim().toLowerCase()
  const matched = q
    ? all.filter((p) => {
        const hay = `${p.name} ${p.title} ${p.description?.zh || ''} ${p.description?.en || ''} ${(p.metadata?.keywords || []).join(' ')} ${p.category || ''}`.toLowerCase()
        return hay.includes(q)
      })
    : all
  const pageSize = Math.min(Math.max(Number(opts.pageSize || 50), 1), 200)
  const page = Math.max(Number(opts.page || 1), 1)
  const start = (page - 1) * pageSize
  const data = matched.slice(start, start + pageSize).map((p) => {
    const category = String(p.category || p.metadata?.category || 'other')
    return {
      name: p.name, title: p.title, description: p.description, category,
      categoryLabel: MARKET_CATEGORY_LABELS[category] || category,
      metadata: { category, keywords: p.metadata?.keywords || [] },
      version: p.versions?.[0]?.version || '',
      modelProvider: p.modelProvider === true,
      installable: true,
    }
  })
  return { total: matched.length, totalAll: doc.plugins.length, query: q, page, pageSize, category: cat, categories, source: doc.source, fetchedAt: doc.fetchedAt, data }
}

export function marketIndexStatus(): any {
  const c = readCache()
  if (!c) return { cached: false, sources: SOURCES.map((s) => s.url), ttlMs: CACHE_TTL_MS }
  return { cached: true, source: c.source, count: c.count, total: c.plugins.length, modelProviders: c.plugins.filter((p) => p.modelProvider).length, categories: (() => { const m: Record<string, number> = {}; for (const p of c.plugins) { const k = String(p.category || p.metadata?.category || 'other'); m[k] = (m[k] || 0) + 1 } return m })(), fetchedAt: c.fetchedAt, ageMs: Date.now() - c.fetchedAt, ttlMs: CACHE_TTL_MS, sources: SOURCES.map((s) => s.url) }
}
