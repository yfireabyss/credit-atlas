/** availability 插件后端：可用/不可用模型与账号清单 + 立即检测 + 重置。 */
export function activate(ctx) {
  const { helpers, registerRoute } = ctx
  const overview = async (req, reply) => {
    const id = helpers.requireAdmin(req, reply)
    if (!id) return
    return helpers.availability.overview()
  }
  registerRoute('GET', '/api/plugins/availability', overview)
  registerRoute('GET', '/api/plugins/availability/overview', overview)
  registerRoute('POST', '/api/plugins/availability/probe', async (req, reply) => {
    const id = helpers.requireAdmin(req, reply)
    if (!id) return
    const st = helpers.dsh.status()
    const llm = helpers.dsh.llm()
    if (!llm || st.status !== 'ready') { reply.code(503); return { error: 'DSH 运行时未就绪', code: 'dsh_runtime_unavailable' } }
    const r = await helpers.availability.probe(llm, st.providers || [], st.models || [])
    return { ...r, overview: helpers.availability.overview() }
  })
  registerRoute('POST', '/api/plugins/availability/reset', async (req, reply) => {
    const id = helpers.requireAdmin(req, reply)
    if (!id) return
    helpers.availability.reset()
    return { ok: true, overview: helpers.availability.overview() }
  })
}
