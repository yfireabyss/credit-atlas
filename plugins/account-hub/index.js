/** account-hub 插件后端：跨平台账号汇总（来源 platform.json accounts + DSH provider 状态）。 */
const LABELS = {
  workbuddy: 'WorkBuddy', 'workbuddy-global': 'WorkBuddy 国际版', trae: 'Trae', minimax: 'MiniMax',
  minimaxcode: 'MiniMax Code', 'deepseek-web': 'DeepSeek 网页版', deepseek: 'DeepSeek', 'deepseek-account': 'DeepSeek 账号', 'deepseek-official': 'DeepSeek 官方',
  opencode: 'OpenCode Go', 'opencode-go': 'OpenCode Go',
}
export function activate(ctx) {
  const { helpers, registerRoute } = ctx
  const summary = async (req, reply) => {
    const id = helpers.requireAdmin(req, reply)
    if (!id) return
    const doc = helpers.platform() || {}
    const accounts = Array.isArray(doc.accounts) ? doc.accounts.filter((a) => a && typeof a === 'object') : []
    const byPlatform = new Map()
    const ensure = (pid) => {
      if (!byPlatform.has(pid)) byPlatform.set(pid, { id: pid, name: LABELS[pid] || pid, accounts: 0, enabled: 0, healthy: 0, models: 0 })
      return byPlatform.get(pid)
    }
    const totals = { accounts: accounts.length, enabled: 0, healthy: 0, platforms: 0 }
    for (const a of accounts) {
      const pid = String(a.platform || a.provider || 'unknown')
      const row = ensure(pid)
      row.accounts += 1
      const enabled = a.enabled !== false && a.disabled !== true
      const healthy = a.healthy !== false && !['disabled', 'invalid', 'expired'].includes(String(a.status || '').toLowerCase())
      if (enabled) { row.enabled += 1; totals.enabled += 1 }
      if (healthy) { row.healthy += 1; totals.healthy += 1 }
    }
    const st = helpers.dsh.status()
    if (st && st.status === 'ready') {
      for (const p of st.providers || []) {
        const pid = String(p.id || p.provider || '')
        if (!pid) continue
        const row = ensure(pid)
        if (!row.name || row.name === pid) row.name = String(p.name || p.nameZh || pid)
        row.models = (st.models || []).filter((m) => String(m.provider || '') === pid).length
      }
      totals.platforms = byPlatform.size
    } else {
      totals.platforms = byPlatform.size
    }
    return { ok: true, plugin: 'account-hub', totals, platforms: [...byPlatform.values()].sort((a, b) => b.accounts - a.accounts || a.id.localeCompare(b.id)), dshRuntime: st ? st.status : 'unavailable' }
  }
  registerRoute('GET', '/api/plugins/account-hub', summary)
  registerRoute('GET', '/api/plugins/account-hub/summary', summary)
}
