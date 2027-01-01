// availability 插件前端：可用/不可用模型与账号清单 + 立即检测
export function mount(root, ctx) {
  root.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between;align-items:center">
      <div><h2 style="margin:0">可用性列表</h2><div class="muted">可用模型清单 / 不可用模型清单（模型 × 平台）；失败回写并给出恢复时间，到点自动放回</div></div>
      <div class="row"><button class="btn" data-av="refresh">刷新</button><button class="btn primary" data-av="probe">立即检测</button><button class="btn" data-av="reset">重置清单</button></div>
    </div><div id="av-body" style="margin-top:10px"><span class="muted">加载中…</span></div></div>`
  const body = root.querySelector('#av-body')
  const tbl = (title, rows, cols) => {
    if (!rows || !rows.length) return `<div class="muted" style="margin:6px 0">${ctx.esc(title)}：无</div>`
    return `<h3 style="margin:10px 0 4px;font-size:14px">${ctx.esc(title)}（${rows.length}）</h3>
      <table><thead><tr>${cols.map((c) => `<th>${ctx.esc(c.t)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td>${ctx.esc(c.f(r))}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  }
  const draw = (ov) => {
    const m = ov.models || { available: [], unavailable: [] }
    const a = ov.accounts || { available: [], unavailable: [] }
    body.innerHTML =
      tbl('可用模型清单', m.available, [{ t: '上游', f: (r) => r.provider }, { t: '模型', f: (r) => r.model_id }, { t: '状态', f: (r) => r.state }, { t: '耗时(ms)', f: (r) => r.latency_ms }, { t: '更新时间', f: (r) => r.updated_at }]) +
      tbl('不可用模型清单', m.unavailable, [{ t: '上游', f: (r) => r.provider }, { t: '模型', f: (r) => r.model_id }, { t: '原因', f: (r) => r.reason }, { t: '类型', f: (r) => r.kind || '' }, { t: '预计恢复', f: (r) => r.next_retry_at ? new Date(r.next_retry_at).toLocaleString() + (r.remaining_ms ? '（' + Math.ceil(r.remaining_ms / 1000) + 's 后）' : '') : '—' }, { t: '恢复说明', f: (r) => r.retry_note || '' }]) +
      tbl('可用账号清单', a.available, [{ t: '平台', f: (r) => r.platform }, { t: '账号', f: (r) => r.account_id }, { t: '更新时间', f: (r) => r.updated_at }]) +
      tbl('不可用账号清单', a.unavailable, [{ t: '平台', f: (r) => r.platform }, { t: '账号', f: (r) => r.account_id }, { t: '原因', f: (r) => r.reason }])
  }
  const load = async () => {
    try { draw(await ctx.api('/api/plugins/availability/overview')) } catch (e) { body.innerHTML = `<span class="muted">加载失败：${ctx.esc(e.message)}</span>` }
  }
  root.querySelector('[data-av="refresh"]').onclick = load
  root.querySelector('[data-av="reset"]').onclick = async () => {
    try { await ctx.api('/api/plugins/availability/reset', { method: 'POST' }); ctx.toast('已重置'); load() } catch (e) { ctx.toast(e.message) }
  }
  root.querySelector('[data-av="probe"]').onclick = async () => {
    ctx.toast('正在检测…')
    try { const r = await ctx.api('/api/plugins/availability/probe', { method: 'POST' }); draw(r.overview || {}); ctx.toast('检测完成') } catch (e) { ctx.toast(e.message) }
  }
  load()
}
