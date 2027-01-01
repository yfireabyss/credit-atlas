// account-hub 插件前端：跨平台账号汇总面板
export function mount(root, ctx) {
  root.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between;align-items:center">
      <div><h2 style="margin:0">账号中枢</h2><div class="muted">各平台账号统一入口：账号数 / 启用 / 健康 / 模型数（来源 platform.json 账号池 + DSH 运行时）</div></div>
      <button class="btn" data-ah="refresh">刷新</button></div><div id="ah-body" style="margin-top:10px"><span class="muted">加载中…</span></div></div>`
  const body = root.querySelector('#ah-body')
  const load = async () => {
    try {
      const r = await ctx.api('/api/plugins/account-hub/summary')
      const t = r.totals || {}
      const rows = r.platforms || []
      body.innerHTML = `<div class="row" style="margin-bottom:10px">
          <span class="badge">账号总数 ${ctx.esc(t.accounts ?? 0)}</span><span class="badge">已启用 ${ctx.esc(t.enabled ?? 0)}</span>
          <span class="badge ok">健康 ${ctx.esc(t.healthy ?? 0)}</span><span class="badge">平台数 ${ctx.esc(t.platforms ?? 0)}</span>
          <span class="muted">DSH 运行时：${ctx.esc(r.dshRuntime || '-')}</span></div>` +
        (rows.length ? `<table><thead><tr><th>平台</th><th>账号数</th><th>启用</th><th>健康</th><th>模型数</th></tr></thead><tbody>${rows.map((p) => `<tr><td>${ctx.esc(p.name)} <code>${ctx.esc(p.id)}</code></td><td>${ctx.esc(p.accounts)}</td><td>${ctx.esc(p.enabled)}</td><td>${ctx.esc(p.healthy)}</td><td>${ctx.esc(p.models)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">platform.json 里暂无账号（账号池为空）</div>')
    } catch (e) { body.innerHTML = `<span class="muted">加载失败：${ctx.esc(e.message)}</span>` }
  }
  root.querySelector('[data-ah="refresh"]').onclick = load
  load()
}
