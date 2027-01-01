// monitor 插件前端：近 60 秒转发流量与最新请求流（5 秒自动刷新）
export function mount(root, ctx) {
  root.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between;align-items:center">
      <div><h2 style="margin:0">转发流量监控</h2><div class="muted">近 60 秒调用量、Token 速率与最新请求流（每 5 秒自动刷新）</div></div>
      <button class="btn" data-mon="refresh">刷新</button></div><div id="mon-body" style="margin-top:10px"><span class="muted">加载中…</span></div></div>`
  const body = root.querySelector('#mon-body')
  const draw = (r) => {
    const t = r.totals || {}
    const rt = r.rates || {}
    body.innerHTML = `<div class="row" style="margin-bottom:8px">
        <span class="badge">请求 ${ctx.esc(t.requests ?? 0)}</span><span class="badge ok">成功 ${ctx.esc(t.ok ?? 0)}</span><span class="badge">失败 ${ctx.esc(t.failed ?? 0)}</span>
        <span class="badge">输入 ${ctx.esc(t.inputTokens ?? 0)} tok（${ctx.esc(rt.inputTokensPerSec ?? 0)}/s）</span><span class="badge">输出 ${ctx.esc(t.outputTokens ?? 0)} tok（${ctx.esc(rt.outputTokensPerSec ?? 0)}/s）</span>
        <span class="badge">积分 ${ctx.esc(t.credits ?? 0)}</span></div>` +
      ((r.byProvider || []).length ? `<table><thead><tr><th>上游</th><th>请求</th><th>输入 tok</th><th>输出 tok</th><th>积分</th></tr></thead><tbody>${r.byProvider.map((p) => `<tr><td>${ctx.esc(p.provider)}</td><td>${ctx.esc(p.requests)}</td><td>${ctx.esc(p.inputTokens)}</td><td>${ctx.esc(p.outputTokens)}</td><td>${ctx.esc(p.credits)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">近 60 秒暂无请求</div>') +
      ((r.recent || []).length ? `<h3 style="margin:12px 0 4px;font-size:14px">最新请求流</h3><table><thead><tr><th>时间</th><th>模型</th><th>上游</th><th>状态</th><th>耗时 ms</th><th>输入/输出</th><th>积分</th></tr></thead><tbody>${r.recent.map((x) => `<tr><td>${ctx.esc(String(x.at || '').slice(11, 19))}</td><td>${ctx.esc(x.model)}</td><td>${ctx.esc(x.provider)}</td><td>${ctx.esc(x.status)}</td><td>${ctx.esc(x.latencyMs)}</td><td>${ctx.esc(x.inputTokens)}/${ctx.esc(x.outputTokens)}</td><td>${ctx.esc(x.credit)}</td></tr>`).join('')}</tbody></table>` : '')
  }
  const load = async () => {
    try { draw(await ctx.api('/api/plugins/monitor')) } catch (e) { body.innerHTML = `<span class="muted">加载失败：${ctx.esc(e.message)}</span>` }
  }
  root.querySelector('[data-mon="refresh"]').onclick = load
  load()
  const timer = setInterval(() => { if (!document.body.contains(root)) { clearInterval(timer); return } load() }, 5000)
}
