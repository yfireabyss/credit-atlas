// account-rotation 插件前端：账号轮换策略配置面板（按 schema 渲染表单）
export function mount(root, ctx) {
  root.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between;align-items:center">
      <div><h2 style="margin:0">账号轮换策略</h2><div class="muted">多级优先级 / 权重 / 轮询 / 最久未用；冷却阈值与运行态</div></div>
      <div class="row"><button class="btn" data-rot="reload">重新加载</button><button class="btn primary" data-rot="save">保存配置</button><button class="btn" data-rot="reset">恢复默认</button></div>
    </div><div id="rot-form" style="margin-top:10px"><span class="muted">加载配置…</span></div><div class="muted" id="rot-msg" style="margin-top:6px"></div></div>`
  const form = root.querySelector('#rot-form')
  const msg = root.querySelector('#rot-msg')
  let cfg = {}, schema = { properties: {} }
  const render = () => {
    const props = schema.properties || {}
    form.innerHTML = Object.keys(props).map((k) => {
      const spec = props[k] || {}
      const v = cfg[k] !== undefined ? cfg[k] : spec.default
      let ctrl
      if (spec.type === 'boolean') ctrl = `<input type="checkbox" data-cfg="${ctx.esc(k)}" ${v ? 'checked' : ''}>`
      else if (spec.enum) ctrl = `<select data-cfg="${ctx.esc(k)}">${spec.enum.map((o) => `<option value="${ctx.esc(o)}" ${String(v) === String(o) ? 'selected' : ''}>${ctx.esc(o)}</option>`).join('')}</select>`
      else if (spec.type === 'integer' || spec.type === 'number') ctrl = `<input type="number" data-cfg="${ctx.esc(k)}" value="${ctx.esc(v ?? '')}">`
      else ctrl = `<input type="text" data-cfg="${ctx.esc(k)}" value="${ctx.esc(v ?? '')}">`
      return `<div class="row" style="gap:8px;margin:6px 0;align-items:center"><label style="min-width:160px" class="muted">${ctx.esc(spec.title || k)}</label>${ctrl}<span class="muted">${ctx.esc(spec.description || '')}</span></div>`
    }).join('')
  }
  const load = async () => {
    try {
      const r = await ctx.api('/api/platform/account-rotation')
      cfg = r.config || {}; schema = r.schema || { properties: {} }
      render(); msg.textContent = ''
    } catch (e) { form.innerHTML = `<span class="muted">加载失败：${ctx.esc(e.message)}</span>` }
  }
  root.querySelector('[data-rot="reload"]').onclick = load
  root.querySelector('[data-rot="reset"]').onclick = async () => {
    try { await ctx.api('/api/platform/account-rotation/reset', { method: 'POST' }); ctx.toast('已恢复默认'); load() } catch (e) { ctx.toast(e.message) }
  }
  root.querySelector('[data-rot="save"]').onclick = async () => {
    const patch = {}
    form.querySelectorAll('[data-cfg]').forEach((el) => {
      const k = el.getAttribute('data-cfg')
      const spec = (schema.properties || {})[k] || {}
      if (spec.type === 'boolean') patch[k] = el.checked === true
      else if (spec.type === 'integer' || spec.type === 'number') patch[k] = Number(el.value)
      else patch[k] = el.value
    })
    try {
      const r = await ctx.api('/api/platform/account-rotation', { method: 'PATCH', body: patch })
      cfg = r.config || cfg; msg.textContent = '已保存 ' + new Date().toLocaleString(); ctx.toast('已保存')
    } catch (e) { msg.textContent = '保存失败：' + e.message; ctx.toast(e.message) }
  }
  load()
}
