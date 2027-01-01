/** monitor 插件后端：近 60 秒转发流量监控（requests 表）。 */
export function activate(ctx) {
  const { helpers, registerRoute, db } = ctx
  registerRoute('GET', '/api/plugins/monitor', async (req, reply) => {
    const id = helpers.requireAdmin(req, reply)
    if (!id) return
    const since = new Date(Date.now() - 60_000).toISOString()
    let rows = []
    try {
      rows = db().prepare('SELECT * FROM requests WHERE created_at >= ? ORDER BY id DESC LIMIT 5000').all(since)
    } catch { rows = [] }
    const totals = { requests: 0, ok: 0, failed: 0, inputTokens: 0, outputTokens: 0, credits: 0 }
    const byProvider = {}
    const byModel = {}
    for (const r of rows) {
      totals.requests += 1
      const st = Number(r.status || 0)
      if (st >= 200 && st < 400) totals.ok += 1; else totals.failed += 1
      totals.inputTokens += Number(r.input_tokens || 0)
      totals.outputTokens += Number(r.output_tokens || 0)
      totals.credits += Number(r.credit || 0)
      const p = String(r.provider || 'unknown')
      byProvider[p] = byProvider[p] || { provider: p, requests: 0, inputTokens: 0, outputTokens: 0, credits: 0 }
      byProvider[p].requests += 1; byProvider[p].inputTokens += Number(r.input_tokens || 0); byProvider[p].outputTokens += Number(r.output_tokens || 0); byProvider[p].credits += Number(r.credit || 0)
      const m = String(r.model || 'unknown')
      byModel[m] = byModel[m] || { model: m, requests: 0, inputTokens: 0, outputTokens: 0, credits: 0 }
      byModel[m].requests += 1; byModel[m].inputTokens += Number(r.input_tokens || 0); byModel[m].outputTokens += Number(r.output_tokens || 0); byModel[m].credits += Number(r.credit || 0)
    }
    const recent = rows.slice(0, 20).map((r) => ({ at: r.created_at, model: r.model, provider: r.provider, status: r.status, latencyMs: r.latency_ms, inputTokens: r.input_tokens, outputTokens: r.output_tokens, credit: r.credit, error: r.error || '' }))
    return {
      ok: true, plugin: 'monitor', windowSec: 60, at: helpers.nowIso(), totals,
      rates: { inputTokensPerSec: +(totals.inputTokens / 60).toFixed(2), outputTokensPerSec: +(totals.outputTokens / 60).toFixed(2), requestsPerSec: +(totals.requests / 60).toFixed(2) },
      byProvider: Object.values(byProvider).sort((a, b) => b.requests - a.requests),
      byModel: Object.values(byModel).sort((a, b) => b.requests - a.requests),
      recent,
    }
  })
}
