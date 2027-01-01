/** account-rotation 插件后端：账号轮换策略配置（rotation_config 表）。 */
const DEFAULTS = { strategy: 'priority', cooldownMs: 60000, priorityField: 'priority', weightField: 'weight', enabled: true }
const STRATEGIES = ['priority', 'weight', 'round_robin', 'lru', 'custom']
const SCHEMA = {
  type: 'object',
  properties: {
    strategy: { title: '策略', type: 'string', enum: STRATEGIES, description: 'priority=多级优先级 / weight=权重 / round_robin=轮询 / lru=最久未用 / custom=自定义' },
    cooldownMs: { title: '冷却阈值（毫秒）', type: 'integer', minimum: 0, description: '某账号被限流/失败后冷却多久再参与轮换' },
    priorityField: { title: '优先级字段', type: 'string', description: '账号对象里表示优先级的字段名' },
    weightField: { title: '权重字段', type: 'string', description: '账号对象里表示权重的字段名' },
    enabled: { title: '启用轮换策略', type: 'boolean', description: '停用后核心按默认顺序选择账号' },
  },
}
export function activate(ctx) {
  const { helpers, registerRoute, db } = ctx
  const read = () => {
    try {
      const row = db().prepare('SELECT data FROM rotation_config WHERE id = ?').get('default')
      if (!row) return { ...DEFAULTS }
      return { ...DEFAULTS, ...JSON.parse(String(row.data || '{}')) }
    } catch { return { ...DEFAULTS } }
  }
  const write = (cfg) => {
    db().prepare('INSERT INTO rotation_config (id, data, updated_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at')
      .run('default', JSON.stringify(cfg), helpers.nowIso())
  }
  const getCfg = async (req, reply) => {
    const id = helpers.requireAdmin(req, reply)
    if (!id) return
    return { ok: true, config: read(), schema: SCHEMA }
  }
  registerRoute('GET', '/api/platform/account-rotation', getCfg)
  registerRoute('PATCH', '/api/platform/account-rotation', async (req, reply) => {
    const id = helpers.requireAdmin(req, reply)
    if (!id) return
    const b = (req.body || {})
    const cur = read()
    const next = { ...cur }
    if (b.strategy !== undefined) {
      if (!STRATEGIES.includes(String(b.strategy))) { reply.code(400); return { error: '非法策略，可选：' + STRATEGIES.join(' / ') } }
      next.strategy = String(b.strategy)
    }
    if (b.cooldownMs !== undefined) {
      const n = Number(b.cooldownMs)
      if (!Number.isFinite(n) || n < 0) { reply.code(400); return { error: 'cooldownMs 必须是非负数（毫秒）' } }
      next.cooldownMs = Math.floor(n)
    }
    if (b.priorityField !== undefined) next.priorityField = String(b.priorityField || 'priority')
    if (b.weightField !== undefined) next.weightField = String(b.weightField || 'weight')
    if (b.enabled !== undefined) next.enabled = b.enabled === true
    write(next)
    return { ok: true, config: next, schema: SCHEMA }
  })
  registerRoute('POST', '/api/platform/account-rotation/reset', async (req, reply) => {
    const id = helpers.requireAdmin(req, reply)
    if (!id) return
    write({ ...DEFAULTS })
    return { ok: true, config: { ...DEFAULTS }, schema: SCHEMA }
  })
}
