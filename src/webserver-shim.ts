/**
 * 内嵌 DSH 运行时 webServer 适配层。
 *
 * DSH Web 卡片（dsh-connect-workbuddy / dsh-connect-trae）把账号、扫码登录、
 * 导入导出、签到、探测、模型刷新、能力开关全部注册在 `ctx.inject(['webServer'])`
 * 上；内嵌 profile-boot 不启动监听端口的 webServer，导致这些原生路由一条都没挂载。
 *
 * 本模块向 cordis 注入一个最小 webServer 服务（提供 `register(entry)`），
 * 并把注册到的路由映射到 Fastify 3100 的 `/plugins/*`，由 Fastify 完成
 * 管理员鉴权与 loopback 校验，再通过 Node req/res 适配把请求交给插件 handler。
 * 这样插件原生能力 100% 复用，不伪造、不重写业务逻辑。
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { Readable } from 'node:stream'

export interface ShimRoute {
  kind?: string
  path: string
  method?: string
  auth?: string
  handler: (req: any, res: any) => Promise<void> | void
}

const routes = new Map<string, ShimRoute>()
let appRef: FastifyInstance | null = null
let registered = false

export function getShimRoutes(): ShimRoute[] {
  const g = (globalThis as any).__ATLAS_WEBSERVER_ROUTES__
  const merged = new Map<string, ShimRoute>(routes)
  if (g instanceof Map) for (const [k, v] of g) merged.set(k, v)
  return [...merged.values()]
}

export function createWebServerShim() {
  return {
    register(entry: ShimRoute) {
      if (!entry?.path || typeof entry.handler !== 'function') {
        throw new Error('webServer shim: invalid route entry')
      }
      const key = `${entry.kind || 'exact'}:${entry.path}`
      if (routes.has(key)) return () => { routes.delete(key) }
      routes.set(key, entry)
      return () => { routes.delete(key) }
    },
    registerUpgrade() { return () => {} },
    registerFallback() { return () => {} },
    close() { return Promise.resolve() },
  }
}

/** 把 Fastify 的 /plugins/* 请求适配成 node http IncomingMessage / ServerResponse 交给插件 handler */
export async function handlePluginRoute(req: FastifyRequest, reply: FastifyReply): Promise<any> {
  const url = String(req.raw.url || req.url || '')
  const pathname = url.split('?')[0]
  const g = (globalThis as any).__ATLAS_WEBSERVER_ROUTES__
  const table = g instanceof Map ? new Map<string, ShimRoute>([...routes, ...g]) : routes
  const entry = table.get(`exact:${pathname}`) || table.get(`prefix:${pathname}`)
  if (!entry) return reply.code(404).send({ error: '插件路由未注册', path: pathname })
  // 插件内部做 loopback/host/origin 校验，需给出 loopback 语义的 socket 信息
  const bodyBuf = Buffer.isBuffer(req.body) ? req.body : (req.body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(req.body)))
  const fakeReq = new Readable({ read() {} }) as any
  fakeReq.method = req.method
  fakeReq.url = url
  fakeReq.headers = {
    ...(req.headers as any),
    ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
    host: String(req.headers.host || '127.0.0.1:3100'),
  }
  fakeReq.socket = { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', encrypted: false }
  fakeReq.complete = true
  setImmediate(() => {
    if (bodyBuf.length) fakeReq.push(bodyBuf)
    fakeReq.push(null)
  })
  const chunks: Buffer[] = []
  let status = 200
  let headers: Record<string, any> = {}
  const listeners = new Map<string, Function[]>()
  const fakeRes: any = {
    writeHead(code: number, hdrs: any) { status = code; headers = hdrs || {} },
    setHeader(k: string, v: any) { headers[k] = v },
    getHeader(k: string) { return headers[k] },
    write(chunk: any) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))) },
    end(chunk?: any) {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      fakeRes.headersSent = true
      fakeRes.emit('finish')
    },
    on(ev: string, fn: Function) { const a = listeners.get(ev) || []; a.push(fn); listeners.set(ev, a); return fakeRes },
    once(ev: string, fn: Function) { return fakeRes.on(ev, fn) },
    emit(ev: string, ...args: any[]) { for (const fn of listeners.get(ev) || []) fn(...args) },
    headersSent: false,
  }
  let finishResolve: () => void
  const finished = new Promise<void>((r) => { finishResolve = r })
  fakeRes.on('finish', () => finishResolve())

  try {
    await Promise.race([Promise.resolve(entry.handler(fakeReq, fakeRes)), finished])
    const buf = Buffer.concat(chunks)
    reply.code(status)
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === 'content-length') continue
      reply.header(k, v)
    }
    const ct = String(headers['content-type'] || headers['Content-Type'] || '')
    if (ct.includes('application/json')) {
      try { return reply.send(JSON.parse(buf.toString('utf8'))) } catch { /* fallthrough */ }
    }
    return reply.send(buf)
  } catch (e: any) {
    return reply.code(500).send({ error: String(e?.message || e).slice(0, 300) })
  }
}
