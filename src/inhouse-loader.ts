/**
 * 自研插件加载器（0.3.0）：
 * 启动时扫描 DATA_DIR/plugins/<id>/（由「自研插件管理」安装落盘），
 * 读 plugin.json + entry（默认 index.js），调 `activate(ctx)` 注册路由。
 * 约定：
 *   - 插件模块导出 `activate(ctx)`；ctx = { app, registerRoute, db, settings, pluginId }
 *   - 插件前端模块 `ui.js` 导出 `mount(root, ctx)`（前端动态 import 后调用）
 *   - 停用/卸载后重启生效
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { db, nowIso } from './db.js'
import { settings } from './config.js'
import { identify } from './security.js'
import { availabilityOverview, listAccountAvailability, listModelAvailability, probeAvailability, resetAvailability } from './availability.js'
import { dshRuntimeStatus, getDshLlm } from './dsh-runtime.js'
import { listBundles } from './dsh-host.js'
import { getPlatform } from './platform-state.js'

export interface LoadedInhousePlugin { id: string; name: string; version: string; routes: string[] }

export function listEnabledPlugins(): any[] {
  try { return db().prepare('SELECT * FROM inhouse_plugins WHERE enabled = 1 ORDER BY id').all() as any[] } catch { return [] }
}

export async function loadInhousePlugins(app: any): Promise<LoadedInhousePlugin[]> {
  const loaded: LoadedInhousePlugin[] = []
  for (const row of listEnabledPlugins()) {
    const dir = path.join(settings.dataDir, 'plugins', String(row.id))
    const mf = path.join(dir, 'plugin.json')
    if (!fs.existsSync(mf)) continue
    let meta: any = {}
    try { meta = JSON.parse(fs.readFileSync(mf, 'utf8')) } catch { continue }
    const entry = path.join(dir, String(meta.entry || 'index.js'))
    if (!fs.existsSync(entry)) continue
    try {
      const mod = await import(pathToFileURL(entry).href + '?v=' + Date.now())
      if (typeof mod.activate !== 'function') continue
      const routes: string[] = []
      const registerRoute = (method: string, routePath: string, handler: any) => {
        const m = String(method || 'get').toLowerCase()
        if (typeof (app as any)[m] !== 'function') return
        ;(app as any)[m](routePath, handler)
        routes.push(`${String(method).toUpperCase()} ${routePath}`)
      }
      const helpers = {
        nowIso,
        isAdmin: (role: string) => role === 'superadmin' || role === 'admin',
        auth: (req: any) => identify(req.headers as any),
        /** 管理员守卫：返回 identity 或 null（未登录/非管理员时已写 reply） */
        requireAdmin: (req: any, reply: any) => {
          const id = identify(req.headers as any)
          if (!id) { reply.code(401).send({ error: '未登录或登录已过期' }); return null }
          if (!(id.role === 'superadmin' || id.role === 'admin')) { reply.code(403).send({ error: '需要管理员权限' }); return null }
          return id
        },
        availability: { overview: availabilityOverview, probe: probeAvailability, reset: resetAvailability, listModels: listModelAvailability, listAccounts: listAccountAvailability },
        dsh: { status: dshRuntimeStatus, llm: getDshLlm, bundles: listBundles },
        platform: getPlatform,
      }
      await mod.activate({ app, registerRoute, db, settings, pluginId: String(row.id), meta, helpers })
      loaded.push({ id: String(row.id), name: String(row.name || row.id), version: String(row.version || ''), routes })
    } catch (e: any) {
      console.error(`[inhouse] 加载自研插件 ${row.id} 失败: ${String(e?.message || e).slice(0, 200)}`)
    }
  }
  return loaded
}
