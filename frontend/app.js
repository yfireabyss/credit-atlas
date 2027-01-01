// Credit Atlas 0.3.0 新前端（原生 ES module）：监控大屏 / 封堵 / 模型倍率 / 用户积分 / Wiki / 接入点
const state = { token: localStorage.getItem('ca_token') || '', user: null }
const $ = (s, r = document) => r.querySelector(s)
const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild }
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fmt = (n) => Number(n || 0).toLocaleString('zh-CN')

function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) }
  if (state.token) headers.authorization = `Bearer ${state.token}`
  if (opts.body && !(opts.body instanceof FormData)) headers['content-type'] = 'application/json'
  return fetch(path, { ...opts, headers, body: opts.body && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body }).then(async (r) => {
    const text = await r.text(); let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = text }
    if (!r.ok) throw Object.assign(new Error((data && (data.error?.message || data.error || data.message)) || r.statusText), { status: r.status, data })
    return data
  })
}
function toast(msg) { const t = el(`<div class="toast">${esc(msg)}</div>`); document.body.appendChild(t); setTimeout(() => t.remove(), 2400) }

// ---------------- 登录 ----------------
function renderLogin() {
  $('#app').innerHTML = ''
  const box = el(`<div class="card login">
    <h1>Credit Atlas</h1>
    <p class="sub">Atlas Gateway · 统一账号与模型控制台（0.3.0）</p>
    <div class="field"><label>用户名</label><input id="lg-u" autocomplete="username" value="admin"></div>
    <div class="field"><label>密码</label><input id="lg-p" type="password" autocomplete="current-password"></div>
    <div class="row"><button class="btn primary" id="lg-btn">登录</button><span class="muted" id="lg-msg"></span></div>
    <div class="muted" id="lg-boot" style="margin-top:10px"></div></div>`)
  $('#app').appendChild(box)
  api('/api/bootstrap/status').then((st) => {
    if (!st.done) $('#lg-boot').textContent = '首次部署：请用初始管理员 admin / admin@123 登录，登录后必须修改初始口令。'
  }).catch(() => {})
  $('#lg-btn').onclick = async () => {
    try {
      const r = await api('/api/login', { method: 'POST', body: { username: $('#lg-u').value.trim(), password: $('#lg-p').value } })
      state.token = r.token; localStorage.setItem('ca_token', r.token)
      if (r.mustChangePassword) return renderChangePassword()
      await boot()
    } catch (e) { $('#lg-msg').textContent = e.message || '登录失败' }
  }
}

// ---------------- 首次登录强制改密 ----------------
function renderChangePassword() {
  $('#app').innerHTML = ''
  const box = el(`<div class="card login">
    <h1>修改初始口令</h1>
    <p class="sub">首次登录必须先修改初始口令；修改成功后默认口令 admin@123 立即失效，不得再次使用。</p>
    <div class="field"><label>新口令（至少 8 位）</label><input id="cp-1" type="password" autocomplete="new-password"></div>
    <div class="field"><label>确认新口令</label><input id="cp-2" type="password" autocomplete="new-password"></div>
    <div class="row"><button class="btn primary" id="cp-btn">修改并进入</button><span class="muted" id="cp-msg"></span></div></div>`)
  $('#app').appendChild(box)
  $('#cp-btn').onclick = async () => {
    const a = $('#cp-1').value, b = $('#cp-2').value
    if (a.length < 8) { $('#cp-msg').textContent = '新口令至少 8 位'; return }
    if (a !== b) { $('#cp-msg').textContent = '两次输入不一致'; return }
    try {
      await api('/api/auth/change-password', { method: 'POST', body: { newPassword: a } })
      // 改密后旧 token 已失效：用新口令重新登录
      const r = await api('/api/login', { method: 'POST', body: { username: state.user?.username || 'admin', password: a } })
      state.token = r.token; localStorage.setItem('ca_token', r.token)
      toast('初始口令已修改，进入控制台')
      await boot()
    } catch (e) { $('#cp-msg').textContent = e.message || '修改失败' }
  }
}

// ---------------- 外壳 ----------------
const PAGES = []
function addPage(id, title, render, roles = ['superadmin', 'admin', 'user']) { PAGES.push({ id, title, render, roles }) }

function shell(active) {
  const root = $('#app'); root.innerHTML = ''
  const u = state.user || {}
  root.appendChild(el(`<div class="top"><div class="brand">Atlas Gateway <span class="muted">· Credit Atlas 0.3.0</span></div>
    <div class="who">${esc(u.username || '')} · ${esc(u.role || '')} <button class="btn link" id="btn-logout" style="margin-left:8px">退出</button></div></div>`))
  $('#btn-logout').onclick = async () => { try { await api('/api/auth/logout', { method: 'POST' }) } catch {} state.token = ''; localStorage.removeItem('ca_token'); renderLogin() }
  const layout = el('<div class="layout"></div>')
  const side = el('<nav class="side"></nav>')
  const main = el('<main class="main"></main>')
  layout.appendChild(side); layout.appendChild(main); root.appendChild(layout)
  if ((u.role || 'user') === 'admin' || (u.role || 'user') === 'superadmin') {
    const psb = el('<div id="plugin-sidebar"></div>'); side.appendChild(psb)
    refreshSidebar()
  }
  for (const p of PAGES) {
    if (!p.roles.includes(u.role || 'user')) continue
    const b = el(`<button class="${p.id === active ? 'on' : ''}">${esc(p.title)}</button>`)
    b.onclick = () => { location.hash = '#/' + p.id }
    side.appendChild(b)
  }
  return main
}

// ---------------- 监控大屏 ----------------
addPage('dashboard', '监控大屏', async (main) => {
  main.innerHTML = `<h1>监控大屏</h1><div class="sub">实时流量、并发、用户与模型分布（每 5 秒刷新）</div>
    <div class="grid g4" id="dash-kpi"></div>
    <div class="grid" style="grid-template-columns:1fr 1fr;margin-top:14px">
      <div class="card"><h2>按用户</h2><div id="dash-users"></div></div>
      <div class="card"><h2>按模型</h2><div id="dash-models"></div></div>
    </div>
    <div class="card" style="margin-top:14px"><h2>按上游供应商</h2><div id="dash-providers"></div></div>`
  const table = (rows, cols) => rows.length
    ? `<table><thead><tr>${cols.map((c) => `<th>${esc(c.t)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(c.f(r))}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '<div class="muted">暂无数据</div>'
  async function refresh() {
    let s
    try { s = await api('/api/monitor/summary') } catch { return }
    $('#dash-kpi') && ($('#dash-kpi').innerHTML = `
      <div class="card kpi"><div class="lab">持有账户（活跃用户）</div><div class="val">${fmt(s.onlineUsers)}</div></div>
      <div class="card kpi"><div class="lab">注册用户</div><div class="val">${fmt(s.usersTotal)}</div></div>
      <div class="card kpi"><div class="lab">实时并发在途</div><div class="val">${fmt(s.inFlight)}</div></div>
      <div class="card kpi"><div class="lab">24h 请求</div><div class="val">${fmt(s.requests24h)}</div></div>
      <div class="card kpi"><div class="lab">累计请求</div><div class="val">${fmt(s.totalRequests)}</div></div>`)
    $('#dash-users') && ($('#dash-users').innerHTML = table(s.perUser || [], [{ t: '用户', f: (r) => r.user || '匿名' }, { t: '请求', f: (r) => fmt(r.n) }, { t: 'tokens', f: (r) => fmt(r.tokens) }]))
    $('#dash-models') && ($('#dash-models').innerHTML = table(s.perModel || [], [{ t: '模型', f: (r) => r.model }, { t: '请求', f: (r) => fmt(r.n) }, { t: 'tokens', f: (r) => fmt(r.tokens) }, { t: '积分', f: (r) => fmt(r.credit) }]))
    $('#dash-providers') && ($('#dash-providers').innerHTML = table(s.perProvider || [], [{ t: '供应商', f: (r) => r.provider }, { t: '请求', f: (r) => fmt(r.n) }]))
  }
  await refresh(); window.__dashTimer && clearInterval(window.__dashTimer)
  window.__dashTimer = setInterval(() => { if (location.hash === '#/dashboard') refresh() }, 5000)
})

// ---------------- 封堵管理 ----------------
addPage('blocks', '封堵管理', async (main) => {
  main.innerHTML = `<h1>封堵管理</h1><div class="sub">按 用户 / 用户×模型 / 用户×供应商 临时禁用；到期自动恢复</div>
    <div class="card"><h2>新增封堵</h2>
      <div class="row">
        <select id="bk-scope"><option value="user">用户</option><option value="user_model">用户 × 模型</option><option value="user_provider">用户 × 供应商</option></select>
        <input id="bk-user" placeholder="用户名">
        <input id="bk-model" placeholder="模型 ID（按需）">
        <input id="bk-provider" placeholder="供应商（按需）">
        <input id="bk-min" type="number" placeholder="时长(分钟, 0=永久)" style="width:130px">
        <input id="bk-reason" placeholder="原因">
        <button class="btn primary" id="bk-add">添加封堵</button>
      </div></div>
    <div class="card" style="margin-top:14px"><h2>当前生效</h2><div id="bk-list"></div></div>`
  async function refresh() {
    const r = await api('/api/blocks'); const rows = r.data || []
    $('#bk-list').innerHTML = rows.length ? `<table><thead><tr><th>ID</th><th>范围</th><th>用户</th><th>模型/供应商</th><th>到期</th><th>原因</th><th></th></tr></thead><tbody>${rows.map((b) => `<tr>
      <td>${b.id}</td><td>${esc(b.scope)}</td><td>${esc(b.user_id)}</td><td>${esc(b.model_id || b.provider_id || '')}</td>
      <td>${b.until_ms ? new Date(b.until_ms).toLocaleString() : '永久'}</td><td>${esc(b.reason)}</td>
      <td><button class="btn danger" data-del="${b.id}">解封</button></td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无生效封堵</div>'
    $('#bk-list').querySelectorAll('[data-del]').forEach((btn) => btn.onclick = async () => { await api('/api/blocks/' + btn.dataset.del, { method: 'DELETE' }); refresh() })
  }
  $('#bk-add').onclick = async () => {
    try {
      await api('/api/blocks', { method: 'POST', body: { scope: $('#bk-scope').value, user_id: $('#bk-user').value.trim(), model_id: $('#bk-model').value.trim(), provider_id: $('#bk-provider').value.trim(), minutes: Number($('#bk-min').value || 0), reason: $('#bk-reason').value.trim() } })
      toast('已添加封堵'); refresh()
    } catch (e) { toast(e.message) }
  }
  await refresh()
})

// ---------------- 模型管理（对外声明/倍率/候选链） ----------------
addPage('models', '模型管理', async (main) => {
  main.innerHTML = `<h1>模型管理</h1><div class="sub">对外声明自己的模型名，可映射 1~N 个内部上游候选；调用按顺序从上到下故障转移，全部不可用返回“模型暂时无法使用”</div>
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">对外声明模型</h2>
        <div class="row"><button class="btn primary" id="pm-auto">自动挡：声明全部上游模型</button><button class="btn" id="pm-sync-free">同步免费模型（creditMultiplier=0）</button><button class="btn" id="pm-new">新建对外模型</button><span class="muted" id="pm-free-meta"></span></div>
      </div>
      <div id="pm-list" style="margin-top:10px"></div>
    </div>
    <div class="card" id="pm-editor-card" style="margin-top:14px;display:none"><h2 id="pm-editor-title">编辑对外模型</h2><div id="pm-editor"></div></div>
    <div class="card" style="margin-top:14px"><h2>上游模型（DSH 插件，快捷单模型声明）</h2><div id="md-dsh"></div></div>
    <div class="card" style="margin-top:14px"><h2>平台模型目录</h2><div id="md-platform"></div></div>`

  const [pubRes, avail] = await Promise.all([api('/api/public-models'), api('/api/models/available')])
  const dsh = avail.dsh || [], platform = avail.platform || []
  // 可选上游候选：DSH 运行时模型（去重 provider+id）
  const candidates = []
  const seenCand = new Set()
  for (const m of dsh) {
    const key = `${m.provider}\u0000${m.id}`
    if (seenCand.has(key)) continue
    seenCand.add(key); candidates.push({ provider: m.provider, id: m.id, label: `${m.name || m.id}（${m.provider}）` })
  }

  const routeLabel = (r) => `${r.provider}:${r.model_id}`
  function renderList() {
    const rows = pubRes.data || []
    $('#pm-list').innerHTML = rows.length ? `<table><thead><tr><th>对外 ID</th><th>显示名</th><th>候选链（按序）</th><th>状态</th><th>操作</th></tr></thead><tbody>${rows.map((pm) => `<tr>
      <td><code>${esc(pm.id)}</code>${pm.auto_source === 'free' ? ' <span class="badge ok">免费·自动</span>' : ''}${pm.manual_override ? ' <span class="badge">已手改</span>' : ''}</td><td>${esc(pm.name)}</td>
      <td>${pm.routes.length ? pm.routes.map((r, i) => `<span class="badge">${i + 1}. ${esc(routeLabel(r))}</span>`).join(' ') : '<span class="muted">未配置</span>'}</td>
      <td>${pm.exposed ? '<span class="badge ok">已声明</span>' : '<span class="badge">未声明</span>'}</td>
      <td>
        <button class="btn" data-pm-edit="${esc(pm.id)}">编辑</button>
        <button class="btn" data-pm-toggle="${esc(pm.id)}" data-exposed="${pm.exposed ? '1' : '0'}">${pm.exposed ? '取消声明' : '声明'}</button>
        <button class="btn danger" data-pm-del="${esc(pm.id)}">删除</button>
      </td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无对外模型；点「自动挡」一键声明全部上游模型，或「新建对外模型」自定义</div>'
    document.querySelectorAll('[data-pm-edit]').forEach((b) => b.onclick = () => openEditor((pubRes.data || []).find((x) => x.id === b.dataset.pmEdit)))
    document.querySelectorAll('[data-pm-del]').forEach((b) => b.onclick = async () => {
      if (!confirm(`删除对外模型 ${b.dataset.pmDel}？`)) return
      try { await api('/api/public-models/' + encodeURIComponent(b.dataset.pmDel), { method: 'DELETE' }); toast('已删除'); loadView() } catch (e) { toast(e.message) }
    })
    document.querySelectorAll('[data-pm-toggle]').forEach((b) => b.onclick = async () => {
      const pm = (pubRes.data || []).find((x) => x.id === b.dataset.pmToggle)
      try { await api('/api/public-models', { method: 'POST', body: { id: pm.id, name: pm.name, exposed: b.dataset.exposed !== '1', routes: pm.routes } }); toast('已更新'); loadView() } catch (e) { toast(e.message) }
    })
  }

  function openEditor(existing) {
    const state = { id: existing ? existing.id : '', name: existing ? existing.name : '', routes: existing ? existing.routes.map((r) => ({ ...r })) : [] }
    const isNew = !existing
    const card = $('#pm-editor-card'); card.style.display = 'block'
    $('#pm-editor-title').textContent = isNew ? '新建对外模型' : `编辑对外模型 ${existing.id}`
    const draw = () => {
      $('#pm-editor').innerHTML = `
        <div class="row" style="align-items:flex-end;margin-bottom:10px">
          <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>对外模型 ID（调用时用）</label><input id="pe-id" value="${esc(state.id)}" ${isNew ? '' : 'disabled'} placeholder="如 my-deepseek"></div>
          <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>显示名称</label><input id="pe-name" value="${esc(state.name)}" placeholder="如 DeepSeek"></div>
        </div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:6px">候选链（按顺序从上往下尝试；失败的自动换下一个，全部失败返回“模型暂时无法使用”）</div>
        <div id="pe-routes">${state.routes.map((r, i) => `<div class="row" style="margin-bottom:6px">
          <span class="badge">${i + 1}</span>
          <span><code>${esc(routeLabel(r))}</code></span>
          <button class="btn" data-route-up="${i}" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="btn" data-route-down="${i}" ${i === state.routes.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="btn danger" data-route-del="${i}">移除</button>
        </div>`).join('') || '<div class="muted">还没有候选，请从下方添加</div>'}</div>
        <div class="row" style="margin-top:8px">
          <select id="pe-pick">${candidates.map((c, i) => `<option value="${i}">${esc(c.label)}</option>`).join('') || '<option value="">（DSH 运行时无可用模型）</option>'}</select>
          <button class="btn" id="pe-add-route" ${candidates.length ? '' : 'disabled'}>添加候选</button>
          <span class="muted">添加后可上移/下移调整顺序</span>
        </div>
        <div class="row" style="margin-top:14px"><button class="btn primary" id="pe-save">保存</button><button class="btn" id="pe-cancel">取消</button></div>`
      $('#pe-id').oninput = (e) => { state.id = e.target.value.trim() }
      $('#pe-name').oninput = (e) => { state.name = e.target.value }
      document.querySelectorAll('[data-route-up]').forEach((b) => b.onclick = () => { const i = +b.dataset.routeUp; if (i > 0) { [state.routes[i - 1], state.routes[i]] = [state.routes[i], state.routes[i - 1]]; draw() } })
      document.querySelectorAll('[data-route-down]').forEach((b) => b.onclick = () => { const i = +b.dataset.routeDown; if (i < state.routes.length - 1) { [state.routes[i + 1], state.routes[i]] = [state.routes[i], state.routes[i + 1]]; draw() } })
      document.querySelectorAll('[data-route-del]').forEach((b) => b.onclick = () => { state.routes.splice(+b.dataset.routeDel, 1); draw() })
      $('#pe-add-route').onclick = () => {
        const c = candidates[Number($('#pe-pick').value)]
        if (!c) return
        if (state.routes.some((r) => r.provider === c.provider && r.model_id === c.id)) { toast('该候选已在列表中'); return }
        state.routes.push({ provider: c.provider, model_id: c.id }); draw()
      }
      $('#pe-save').onclick = async () => {
        if (!state.id) { toast('请填写对外模型 ID'); return }
        if (!state.routes.length) { toast('至少添加一个内部候选模型'); return }
        try {
          await api('/api/public-models', { method: 'POST', body: { id: state.id, name: state.name || state.id, routes: state.routes } })
          toast('已保存'); loadView()
        } catch (e) { toast(e.message) }
      }
      $('#pe-cancel').onclick = () => { card.style.display = 'none' }
    }
    draw()
  }

  const switchHtml = (kind, m) => `<button class="btn ${m.exposed ? 'danger' : 'primary'}" data-kind="${esc(kind)}" data-provider="${esc(m.provider || '')}" data-id="${esc(m.id)}" data-exposed="${m.exposed ? '1' : '0'}">${m.exposed ? '取消声明' : '对外声明'}</button>`
  function renderDsh() {
    $('#md-dsh').innerHTML = dsh.length ? `<table><thead><tr><th>模型 ID</th><th>名称</th><th>上游类型</th><th>上下文</th><th>状态</th><th>操作</th></tr></thead><tbody>${dsh.map((m) => `<tr>
      <td><code>${esc(m.id)}</code></td><td>${esc(m.name)}</td><td>${esc(m.provider)}</td><td>${esc(m.contextWindow || '')}</td>
      <td>${m.exposed ? '<span class="badge ok">已声明</span>' : '<span class="badge">未声明</span>'}</td>
      <td>${switchHtml('dsh', m)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">DSH 运行时未就绪或没有模型</div>'
  }
  function renderPlatform() {
    $('#md-platform').innerHTML = platform.length ? `<table><thead><tr><th>模型 ID</th><th>名称</th><th>倍率</th><th>状态</th><th>操作</th></tr></thead><tbody>${platform.map((m) => `<tr>
      <td><code>${esc(m.id)}</code></td><td>${esc(m.name)}</td><td>x${esc(m.multiplier)}</td>
      <td>${m.exposed ? '<span class="badge ok">已声明</span>' : '<span class="badge">未声明</span>'}</td>
      <td>${switchHtml('platform', m)} <button class="btn" data-rate="${esc(m.id)}">改倍率</button></td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无平台模型</div>'
  }
  const bindLegacy = () => {
    document.querySelectorAll('[data-kind]').forEach((b) => b.onclick = async () => {
      const exposed = b.dataset.exposed !== '1'
      try {
        await api('/api/models/exposure', { method: 'POST', body: { kind: b.dataset.kind, provider: b.dataset.provider, id: b.dataset.id, exposed } })
        toast(exposed ? '已对外声明' : '已取消声明'); loadView()
      } catch (e) { toast(e.message) }
    })
    document.querySelectorAll('[data-rate]').forEach((b) => b.onclick = async () => {
      const v = prompt('新的倍率（数字）：', '1'); if (v === null) return
      try { await api('/api/rates', { method: 'POST', body: { model_id: b.dataset.rate, multiplier: Number(v) } }); toast('已更新倍率'); loadView() } catch (e) { toast(e.message) }
    })
  }
  $('#pm-auto').onclick = async () => {
    try {
      const r = await api('/api/public-models/auto', { method: 'POST' })
      toast(`自动挡完成：新声明 ${r.created}/${r.total} 个模型`); loadView()
    } catch (e) { toast(e.message) }
  }
  $('#pm-new').onclick = () => openEditor(null)
  renderList(); renderDsh(); renderPlatform(); bindLegacy()
  const sfBtn = document.getElementById('pm-sync-free')
  if (sfBtn) sfBtn.onclick = async () => {
    try { const r = await api('/api/public-models/sync-free', { method: 'POST' }); toast(`免费模型 ${r.freeCount} 个：新增 ${r.created} 更新 ${r.updated} 撤销 ${r.revoked}`); loadView() } catch (e) { toast(e.message) }
  }
  try {
    const f = await api('/api/models/free')
    const el2 = document.getElementById('pm-free-meta')
    if (el2) el2.textContent = `当前免费模型 ${f.count} 个` + (f.refreshedAt ? ` · 上次刷新 ${String(f.refreshedAt).replace('T',' ').slice(0,19)}` : '')
  } catch {}
})

// ---------------- 用户与积分 ----------------
addPage('users', '用户与积分', async (main) => {
  main.innerHTML = `<h1>用户与积分</h1><div class="sub">超级管理员管全部；管理员只管理自己名下用户；超级管理员余额无限，只记录已用积分</div>
    <div class="card"><div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap">
      <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>新用户名</label><input id="nu-name" placeholder="用户名"></div>
      <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>密码</label><input id="nu-pass" type="password" placeholder="密码"></div>
      <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>邮箱（可选）</label><input id="nu-email" placeholder="name@example.com"></div>
      <button class="btn primary" id="nu-add">新建用户</button>
    </div></div>
    <div class="card" style="margin-top:14px"><div id="us-list"></div></div>
    <div class="card" style="margin-top:14px">
      <h2 style="margin:0 0 8px">我的账户设置</h2>
      <div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap;margin-bottom:10px">
        <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>我的邮箱</label><input id="my-email" placeholder="name@example.com"></div>
        <button class="btn" id="my-email-save">保存邮箱</button>
        <span class="muted" id="my-email-msg"></span>
      </div>
      <div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap">
        <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>当前密码</label><input id="my-old-pass" type="password" autocomplete="current-password"></div>
        <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>新密码（至少 8 位）</label><input id="my-new-pass" type="password" autocomplete="new-password"></div>
        <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>确认新密码</label><input id="my-new-pass2" type="password" autocomplete="new-password"></div>
        <button class="btn primary" id="my-pass-save">修改密码</button>
        <span class="muted" id="my-pass-msg"></span>
      </div>
    </div>`
  async function refresh() {
    const r = await api('/api/users'); const rows = r.data || []
    $('#us-list').innerHTML = `<table><thead><tr><th>用户名</th><th>邮箱</th><th>角色</th><th>归属管理员</th><th>余额</th><th>已用</th><th>操作</th></tr></thead><tbody>${rows.map((u) => `<tr>
      <td>${esc(u.username)}</td><td>${esc(u.email || '—')}</td><td><span class="badge">${esc(u.role)}</span>${u.unlimitedCredits ? ' <span class="badge ok">无限额度</span>' : ''}</td><td>${esc(u.parent_admin || '')}</td>
      <td>${u.unlimitedCredits ? '<span class="badge ok">∞</span>' : fmt(u.credits)}</td><td>${fmt(u.used_credits)}</td>
      <td>${u.unlimitedCredits ? '<span class="muted">余额无限，无需充值</span> ' : ''}<button class="btn" data-credit="${esc(u.username)}">充值/扣减</button> <button class="btn" data-ledger="${esc(u.username)}">流水</button> <button class="btn" data-edit-email="${esc(u.username)}" data-email="${esc(u.email || '')}">改邮箱</button></td></tr>`).join('')}</tbody></table>`
    $('#us-list').querySelectorAll('[data-credit]').forEach((b) => b.onclick = async () => {
      const v = prompt('积分变动（正数充值，负数扣减）：', '100'); if (v === null) return
      const reason = prompt('原因：', '管理员调整') || ''
      try { await api('/api/users/' + encodeURIComponent(b.dataset.credit) + '/credits', { method: 'POST', body: { delta: Number(v), reason } }); toast('已调整'); refresh() } catch (e) { toast(e.message) }
    })
    $('#us-list').querySelectorAll('[data-ledger]').forEach((b) => b.onclick = async () => {
      const r2 = await api('/api/users/' + encodeURIComponent(b.dataset.ledger) + '/credits')
      const rows2 = r2.data || []
      toast(rows2.length ? rows2.map((x) => `${x.created_at}  ${x.delta >= 0 ? '+' : ''}${x.delta}  余额 ${x.balance_after}  ${x.reason}`).join(' | ') : '暂无流水')
    })
    $('#us-list').querySelectorAll('[data-edit-email]').forEach((b) => b.onclick = async () => {
      const v = prompt('修改邮箱（留空清除）：', b.dataset.email || ''); if (v === null) return
      try { await api('/api/users/' + encodeURIComponent(b.dataset.editEmail), { method: 'PATCH', body: { email: v.trim() } }); toast('邮箱已更新'); refresh() } catch (e) { toast(e.message) }
    })
  }
  $('#nu-add').onclick = async () => {
    try { await api('/api/users', { method: 'POST', body: { username: $('#nu-name').value.trim(), password: $('#nu-pass').value, email: $('#nu-email').value.trim() } }); toast('已创建'); refresh() } catch (e) { toast(e.message) }
  }
  // 我的邮箱
  try { const me = await api('/api/me'); if (me.user) $('#my-email').value = me.user.email || '' } catch {}
  $('#my-email-save').onclick = async () => {
    try { await api('/api/me/profile', { method: 'PATCH', body: { email: $('#my-email').value.trim() } }); $('#my-email-msg').textContent = '已保存'; toast('邮箱已保存') } catch (e) { $('#my-email-msg').textContent = e.message }
  }
  $('#my-pass-save').onclick = async () => {
    const oldP = $('#my-old-pass').value, a = $('#my-new-pass').value, b = $('#my-new-pass2').value
    if (a.length < 8) { $('#my-pass-msg').textContent = '新密码至少 8 位'; return }
    if (a !== b) { $('#my-pass-msg').textContent = '两次输入不一致'; return }
    try {
      await api('/api/me/change-password', { method: 'POST', body: { oldPassword: oldP, newPassword: a } })
      $('#my-pass-msg').textContent = '已修改，请用新密码重新登录'; toast('密码已修改')
      setTimeout(() => { state.token = ''; localStorage.removeItem('ca_token'); renderLogin() }, 1200)
    } catch (e) { $('#my-pass-msg').textContent = e.message }
  }
  await refresh()
})

// ---------------- Wiki ----------------
addPage('wiki', 'Wiki 文档', async (main) => {
  main.innerHTML = `<h1>Wiki 文档</h1><div class="sub">不同角色看到不同级别的文档</div><div class="row"><div id="wk-list" style="min-width:180px"></div><div class="card" style="flex:1"><div id="wk-body"></div></div></div>`
  const r = await api('/api/wiki'); const pages = r.data || []
  $('#wk-list').innerHTML = pages.map((p) => `<button class="btn" style="display:block;margin-bottom:6px;width:100%;text-align:left" data-slug="${esc(p.slug)}">${esc(p.title)} <span class="badge">${esc(p.visibility)}</span></button>`).join('') || '<span class="muted">暂无文档</span>'
  const show = async (slug) => {
    const r2 = await api('/api/wiki/' + encodeURIComponent(slug)); const pg = r2.page
    $('#wk-body').innerHTML = `<h2>${esc(pg.title)}</h2><div class="wiki-body">${esc(pg.content)}</div>`
  }
  $('#wk-list').querySelectorAll('[data-slug]').forEach((b) => b.onclick = () => show(b.dataset.slug))
  if (pages.length) show(pages[0].slug)
})

// ---------------- 接入点 ----------------
addPage('access', '接入点', async (main) => {
  // 地址以服务端 /api/system/info 推导的对外地址为准（跟随实际部署的 IP/端口/反代域名）
  const sys = await api('/api/system/info').catch(() => ({}))
  const base = sys.publicBaseUrl || location.origin
  const info = await api('/v1').catch(() => ({}))
  main.innerHTML = `<h1>接入点</h1><div class="sub">${esc(info.tagline || '')} · 支持协议：${esc((info.protocols || []).join(', '))}</div>
    <div class="card" style="margin-bottom:14px"><div class="row"><span class="muted">当前对外地址</span><code>${esc(base)}</code><span class="muted">（由服务端按部署地址自动推导；可用 <code>PUBLIC_BASE_URL</code> 覆盖）</span></div></div>
    <div class="card"><h2>OpenAI SDK / curl（Chat Completions）</h2>
      <pre style="overflow:auto;background:#0f1720;color:#cfe3ff;padding:12px;border-radius:8px;font-size:12px">curl ${esc(base)}/v1/chat/completions \\
  -H "Authorization: Bearer cp_你的虚拟Key" \\
  -H "content-type: application/json" \\
  -d '{"model":"你的模型ID","messages":[{"role":"user","content":"你好"}]}'</pre></div>
    <div class="card" style="margin-top:14px"><h2>Anthropic Messages</h2>
      <pre style="overflow:auto;background:#0f1720;color:#cfe3ff;padding:12px;border-radius:8px;font-size:12px">POST ${esc(base)}/v1/messages</pre></div>
    <div class="card" style="margin-top:14px"><h2>模型列表</h2><pre style="background:#0f1720;color:#cfe3ff;padding:12px;border-radius:8px;font-size:12px">GET ${esc(base)}/v1/models  ·  Authorization: Bearer cp_...</pre></div>
    <div class="card" style="margin-top:14px">
      <div class="row" style="justify-content:space-between;align-items:center"><h2 style="margin:0">虚拟 Key（调用凭证）</h2>
        <div class="row"><input id="ak-name" placeholder="用途名称，如 手机端" style="width:200px"><button class="btn primary" id="ak-new">生成新 Key</button></div></div>
      <div class="muted" style="margin:6px 0">secret 只在生成时显示一次；调用时填 <code>Authorization: Bearer cp_...</code></div>
      <div id="ak-list"></div>
    </div>`
  // ---- 虚拟 Key ----
  const renderKeys = async () => {
    try {
      const r = await api('/api/platform/virtual-keys')
      const rows = r.data || []
      $('#ak-list').innerHTML = rows.length ? `<table><thead><tr><th>名称</th><th>前缀</th><th>归属</th><th>状态</th><th>创建时间</th></tr></thead><tbody>${rows.map((k) => `<tr><td>${esc(k.name)}</td><td><code>${esc(k.prefix)}…</code></td><td>${esc(k.owner || '-')}</td><td>${k.enabled && !k.revokedAt ? '<span class="badge ok">可用</span>' : '<span class="badge">已停用</span>'}</td><td>${esc(k.createdAt || '')}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">还没有虚拟 Key</div>'
    } catch (e) { $('#ak-list').innerHTML = `<div class="muted">读取失败：${esc(e.message)}</div>` }
  }
  const akNew = $('#ak-new')
  if (akNew) akNew.onclick = async () => {
    try {
      const name = $('#ak-name').value.trim() || '默认'
      const r = await api('/api/platform/virtual-keys', { method: 'POST', body: { name } })
      await renderKeys()
      const box = el(`<div class="card" style="margin-top:10px"><h3 style="margin:0 0 6px;font-size:14px">新 Key 已生成（secret 只显示这一次）</h3>
        <pre style="background:#0f1720;color:#cfe3ff;padding:12px;border-radius:8px;font-size:12px;overflow:auto">${esc(r.secret)}</pre>
        <div class="row" style="margin-top:6px"><button class="btn" id="ak-copy">复制</button><span class="muted" id="ak-copied"></span></div></div>`)
      main.appendChild(box)
      $('#ak-copy').onclick = async () => { try { await navigator.clipboard.writeText(r.secret); $('#ak-copied').textContent = '已复制' } catch { $('#ak-copied').textContent = '请手动复制' } }
      $('#ak-name').value = ''
      toast('已生成虚拟 Key')
    } catch (e) { toast(e.message) }
  }
  await renderKeys()
})

// ---------------- DSH 兼容插件管理器 ----------------
addPage('dsh-plugins', 'DSH 插件管理', async (main) => {
  main.innerHTML = `<h1>DSH 插件管理</h1><div class="sub">上游 = DSH 官方插件市场（全量插件，按市场分类展示，可搜索）；已装列表来自内嵌 DSH profile；<code>@deepseek-ai/dsh-base</code> 是系统核心，不可停用/卸载</div>
    <div class="card"><h2>已安装</h2><div id="ds-installed"></div></div>
    <div class="card" style="margin-top:14px">
      <div class="row" style="justify-content:space-between;align-items:center">
        <h2 style="margin:0">插件市场（全部分类）</h2>
        <div class="row"><input id="ds-q" placeholder="搜索插件名/描述..." style="width:240px"><button class="btn primary" id="ds-search">搜索</button><button class="btn" id="ds-refresh">刷新索引</button></div>
      </div>
      <div class="muted" id="ds-market-meta" style="margin:6px 0"></div>
      <div id="ds-cats" class="tab" style="margin-bottom:10px"></div>
      <div id="ds-market"></div>
      <div class="row" id="ds-pager" style="margin-top:8px"></div>
    </div>`
  let plugins = []
  let coreBundles = ['@deepseek-ai/dsh-base']
  try { const b = await api('/api/dsh-host/bundles'); plugins = b.plugins || (b.bundles || []).map((x) => ({ name: x, enabled: true, core: b.coreBundles && b.coreBundles.includes(x) })); coreBundles = b.coreBundles || coreBundles } catch {}
  const bundleNames = plugins.map((p) => p.name)
  const renderInstalled = () => {
    $('#ds-installed').innerHTML = plugins.length ? `<table><thead><tr><th>插件包</th><th>版本</th><th>状态</th><th>操作</th></tr></thead><tbody>${plugins.map((p) => {
      const core = p.core || coreBundles.includes(p.name)
      return `<tr><td><code>${esc(p.name)}</code>${core ? ' <span class="badge ok">系统核心</span>' : ''}</td><td>${esc(p.version || '')}</td>
        <td>${core ? '<span class="badge ok">运行中</span>' : (p.enabled ? '<span class="badge ok">已启用</span>' : '<span class="badge">已停用</span>')}</td>
        <td><button class="btn" data-ds-config="${esc(p.name)}">${core ? '查看配置' : '配置'}</button> ${core
          ? `<button class="btn" disabled title="核心组件不可停用">停用</button> <button class="btn" disabled title="核心组件不可卸载">卸载</button> <span class="muted">核心组件受保护</span>`
          : `<button class="btn" data-ds-toggle="${esc(p.name)}" data-enabled="${p.enabled ? '1' : '0'}">${p.enabled ? '停用' : '启用'}</button> <button class="btn danger" data-ds-remove="${esc(p.name)}">卸载</button>`}</td></tr>`
    }).join('')}</tbody></table>` : '<div class="muted">尚未安装插件</div>'
    $('#ds-installed').querySelectorAll('[data-ds-toggle]').forEach((b) => b.onclick = async () => {
      try { await api('/api/dsh-host/plugins/toggle', { method: 'POST', body: { name: b.dataset.dsToggle, enabled: b.dataset.enabled !== '1' } }); toast('已切换（重启运行时后生效）'); loadView() } catch (e) { toast(e.message) }
    })
    $('#ds-installed').querySelectorAll('[data-ds-config]').forEach((b) => b.onclick = () => openPluginConfig(b.dataset.dsConfig))
    $('#ds-installed').querySelectorAll('[data-ds-remove]').forEach((b) => b.onclick = async () => {
      if (!confirm(`卸载 ${b.dataset.dsRemove}？`)) return
      try { await api('/api/dsh-host/plugins/remove', { method: 'POST', body: { name: b.dataset.dsRemove } }); toast('已卸载'); loadView() } catch (e) { toast(e.message) }
    })
  }
  renderInstalled()

  let page = 1
  const pageSize = 50
  let total = 0, q = '', category = ''
  const renderCats = (cats) => {
    const el = $('#ds-cats')
    if (!el) return
    const all = cats.reduce((n, c) => n + c.count, 0)
    el.innerHTML = `<button class="btn ${category === '' ? 'primary' : ''}" data-cat="">全部（${all}）</button>` + cats.map((c) => `<button class="btn ${category === c.id ? 'primary' : ''}" data-cat="${esc(c.id)}">${esc(c.label)}（${c.count}）</button>`).join('')
    el.querySelectorAll('[data-cat]').forEach((b) => b.onclick = () => { category = b.dataset.cat; page = 1; loadMarket(false) })
  }
  const renderMarket = (r) => {
    total = r.total || 0
    const rows = r.data || []
    const srcLabel = r.source === 'npmmirror-tarball' ? 'npmmirror 镜像' : (r.source === 'jsdelivr' ? 'jsdelivr' : (r.source === 'dshopen' ? 'dshopen.org' : (r.source || '')))
    const cachedAt = r.fetchedAt ? new Date(r.fetchedAt).toLocaleString() : ''
    const catLabel = category ? ` · 分类：${category}` : ''
    $('#ds-market-meta').textContent = `共 ${r.totalAll ?? total} 个插件，当前命中 ${total} 个${catLabel} · 源：${srcLabel} · 缓存于 ${cachedAt}`
    renderCats(r.categories || [])
    $('#ds-market').innerHTML = rows.length ? `<table><thead><tr><th>名称</th><th>说明</th><th>类别</th><th>版本</th><th>已装</th><th>操作</th></tr></thead><tbody>${rows.map((p) => `<tr>
      <td><code>${esc(p.name)}</code><div class="muted">${esc(p.title || '')}</div></td>
      <td>${esc((p.description && (p.description.zh || p.description.en)) || '')}</td>
      <td>${esc(p.categoryLabel || p.category || '')}</td><td>${esc(p.version || '')}</td>
      <td>${bundleNames.includes(p.name) ? '<span class="badge ok">已安装</span>' : '<span class="badge">未安装</span>'}</td>
      <td>${bundleNames.includes(p.name) ? '' : `<button class="btn primary" data-ds-install="${esc(p.name)}">安装</button>`}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">没有匹配的插件</div>'
    $('#ds-market').querySelectorAll('[data-ds-install]').forEach((b) => b.onclick = async () => {
      b.disabled = true; b.textContent = '安装中…'
      try { await api('/api/dsh-host/plugins/install', { method: 'POST', body: { name: b.dataset.dsInstall } }); toast('安装成功'); loadView() } catch (e) { toast(e.message); b.disabled = false; b.textContent = '安装' }
    })
    const pages = Math.max(1, Math.ceil(total / pageSize))
    $('#ds-pager').innerHTML = `<button class="btn" id="ds-prev" ${page <= 1 ? 'disabled' : ''}>上一页</button><span class="muted">第 ${page} / ${pages} 页</span><button class="btn" id="ds-next" ${page >= pages ? 'disabled' : ''}>下一页</button>`
    const prev = $('#ds-prev'), next = $('#ds-next')
    if (prev) prev.onclick = () => { if (page > 1) { page--; loadMarket(false) } }
    if (next) next.onclick = () => { if (page < pages) { page++; loadMarket(false) } }
  }
  const loadMarket = async (refresh) => {
    $('#ds-market-meta').textContent = '加载插件市场索引…'
    try {
      const r = await api(`/api/dsh-market?q=${encodeURIComponent(q)}&category=${encodeURIComponent(category)}&page=${page}&pageSize=${pageSize}${refresh ? '&refresh=1' : ''}`)
      renderMarket(r)
    } catch (e) {
      $('#ds-market').innerHTML = `<div class="muted">插件市场索引不可达：${esc(e.message)}（可点「刷新索引」重试；索引走 npmmirror / jsdelivr / dshopen.org 三源兜底）</div>`
      $('#ds-pager').innerHTML = ''
    }
  }
  $('#ds-search').onclick = () => { q = $('#ds-q').value.trim(); page = 1; loadMarket(false) }
  $('#ds-q').onkeydown = (e) => { if (e.key === 'Enter') { q = $('#ds-q').value.trim(); page = 1; loadMarket(false) } }
  $('#ds-refresh').onclick = () => loadMarket(true)
  await loadMarket(false)
})

// ---------------- 插件配置抽屉（DSH 插件 settings 表单 + 侧边栏开关） ----------------
async function openPluginConfig(name) {
  document.querySelectorAll('.drawer-mask').forEach((n) => n.remove())
  const mask = el(`<div class="drawer-mask" style="position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:50;display:flex;justify-content:flex-end">
    <div class="drawer" style="width:min(620px,96vw);height:100%;overflow:auto;background:#fff;padding:16px;box-sizing:border-box">
      <div class="row" style="justify-content:space-between;align-items:center"><h2 style="margin:0">插件配置</h2><button class="btn" data-close>关闭</button></div>
      <div id="dr-body" style="margin-top:10px"><span class="muted">加载中…</span></div></div></div>`)
  document.body.appendChild(mask)
  mask.querySelector('[data-close]').onclick = () => mask.remove()
  mask.addEventListener('click', (e) => { if (e.target === mask) mask.remove() })
  const body = mask.querySelector('#dr-body')
  let detail = null
  try { detail = await api('/api/dsh-host/plugin-detail?name=' + encodeURIComponent(name)) } catch (e) { body.innerHTML = `<div class="muted">读取插件详情失败：${esc(e.message)}</div>`; return }
  const cfg = detail.config || null
  const val = (cfg && cfg.value) || {}
  const schema = (cfg && cfg.schema) || {}
  const props = schema.properties || {}
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
  let html = `<div class="card"><div class="row" style="gap:8px;flex-wrap:wrap"><code>${esc(detail.name)}</code><span class="badge">${esc(detail.version || '')}</span>${detail.core ? '<span class="badge ok">系统核心</span>' : ''}<span class="muted">${esc(detail.description || '')}</span></div></div>`
  if (!cfg) html += `<div class="muted" style="margin-top:10px">该插件没有可在控制台编辑的配置节（settings 未注册）。</div>`
  else {
    const keys = Object.keys(val).length ? Object.keys(val) : Object.keys(props)
    html += `<div class="card" style="margin-top:10px"><h3 style="margin:0 0 6px;font-size:14px">配置 <code>${esc(cfg.ns)}</code>${cfg.revision !== undefined ? ` <span class="muted">rev ${esc(cfg.revision)}</span>` : ''}</h3>`
    html += `<div id="dr-rows">${keys.map((k) => {
      const v = val[k]
      const isBool = typeof v === 'boolean' || (props[k] && props[k].type === 'boolean')
      const sval = isObj(v) || Array.isArray(v) ? JSON.stringify(v, null, 2) : String(v ?? '')
      const ctrl = isBool
        ? `<input type="checkbox" data-cfgkey="${esc(k)}" ${v ? 'checked' : ''}>`
        : (isObj(v) || Array.isArray(v) || sval.length > 60
          ? `<textarea data-cfgkey="${esc(k)}" rows="3" style="width:100%">${esc(sval)}</textarea>`
          : `<input type="text" data-cfgkey="${esc(k)}" value="${esc(sval)}" style="width:100%">`)
      return `<div style="margin:6px 0"><label class="muted">${esc(k)}</label>${ctrl}</div>`
    }).join('')}</div>`
    html += `<div class="row" style="margin-top:8px"><button class="btn primary" id="dr-save">保存</button><span class="muted" id="dr-msg"></span></div>`
    if (Object.prototype.hasOwnProperty.call(val, 'sidebarPanel')) {
      html += `<div class="row" style="margin-top:10px;gap:8px;align-items:center"><label class="muted">显示在侧边栏</label><input type="checkbox" id="dr-sidebar" ${val.sidebarPanel ? 'checked' : ''}><button class="btn" id="dr-sidebar-save">保存侧边栏设置</button></div>`
    }
    html += '</div>'
  }
  body.innerHTML = html
  if (cfg) {
    const save = async () => {
      const patch = {}
      body.querySelectorAll('[data-cfgkey]').forEach((inp) => {
        const k = inp.getAttribute('data-cfgkey'), orig = val[k]
        if (inp.type === 'checkbox') { patch[k] = inp.checked === true; return }
        const cur = inp.value
        if (isObj(orig) || Array.isArray(orig)) {
          try { patch[k] = JSON.parse(cur || 'null') } catch { patch[k] = orig }
        } else if (typeof orig === 'number') patch[k] = Number(cur)
        else patch[k] = cur
      })
      try {
        const r = await api('/api/dsh-host/config', { method: 'POST', body: { ns: cfg.ns, patch, expectedRevision: cfg.revision } })
        $('#dr-msg').textContent = '已保存'; toast('配置已保存');
        if (r && r.value) { Object.assign(val, r.value) }
      } catch (e) { $('#dr-msg').textContent = '保存失败：' + e.message; toast(e.message) }
    }
    $('#dr-save').onclick = save
    const sb = $('#dr-sidebar-save')
    if (sb) sb.onclick = async () => {
      try {
        await api('/api/dsh-host/config', { method: 'POST', body: { ns: cfg.ns, patch: { sidebarPanel: $('#dr-sidebar').checked === true } } })
        toast('侧边栏设置已保存'); refreshSidebar()
      } catch (e) { toast(e.message) }
    }
  }
}

// 侧边栏：已启用且放在侧边栏的插件入口（点击打开其配置页）
async function refreshSidebar() {
  let side = $('#plugin-sidebar')
  if (!side) return
  let items = []
  try {
    const b = await api('/api/dsh-host/bundles')
    const plugs = (b.plugins || []).filter((p) => p.enabled && !p.core)
    for (const p of plugs) {
      try {
        const st = await api('/api/dsh-host/plugin-sidebar?name=' + encodeURIComponent(p.name))
        if (st.supported && st.value) items.push({ name: p.name, label: (p.name || '').replace(/^dsh-connect-/, '').replace(/^dsh-/, '') })
      } catch {}
    }
  } catch {}
  side.innerHTML = items.length ? `<div class="muted" style="margin:10px 0 4px;font-size:12px">插件侧边栏</div>` + items.map((i) => `<button class="btn" data-sb="${esc(i.name)}" style="display:block;width:100%;margin-bottom:4px;text-align:left">${esc(i.label)}</button>`).join('') : ''
  side.querySelectorAll('[data-sb]').forEach((b) => b.onclick = () => { location.hash = '#/dsh-plugins'; setTimeout(() => openPluginConfig(b.dataset.sb), 150) })
}

// ---------------- 自研插件配置弹窗（每行「配置」按钮触发，居中大窗口） ----------------
async function openInhousePluginModal(id, name) {
  document.querySelectorAll('.modal-mask').forEach((n) => n.remove())
  const mask = el(`<div class="modal-mask" style="position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:80;display:flex;align-items:center;justify-content:center;padding:20px">
    <div class="modal-box" style="width:min(980px,96vw);max-height:86vh;display:flex;flex-direction:column;background:#fff;border-radius:12px;box-shadow:0 24px 60px rgba(0,0,0,.28);overflow:hidden">
      <div class="modal-head" style="display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid #e5e7eb;background:#f8fafc">
        <div><h2 style="margin:0;font-size:18px">${esc(name || id)} · 配置</h2><div class="muted" style="font-size:12px">插件 ID：<code>${esc(id)}</code></div></div>
        <button class="btn" data-modal-close>关闭</button>
      </div>
      <div class="modal-body" style="padding:18px 20px;overflow:auto;flex:1"><span class="muted">加载插件配置界面…</span></div>
    </div></div>`)
  document.body.appendChild(mask)
  const close = () => mask.remove()
  mask.querySelector('[data-modal-close]').onclick = close
  mask.addEventListener('click', (e) => { if (e.target === mask) close() })
  const onKey = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey) } }
  document.addEventListener('keydown', onKey)
  const body = mask.querySelector('.modal-body')
  try {
    const src = await api('/api/inhouse-plugins/' + encodeURIComponent(id) + '/ui.js')
    const url = URL.createObjectURL(new Blob([String(src)], { type: 'text/javascript' }))
    const mod = await import(/* @vite-ignore */ url)
    setTimeout(() => URL.revokeObjectURL(url), 5000)
    if (typeof mod.mount !== 'function') throw new Error('插件未提供 mount(root, ctx)')
    await mod.mount(body, { api, esc, toast, fmt })
  } catch (e) {
    body.innerHTML = `<div class="card"><div style="color:#b91c1c">插件配置界面加载失败：${esc(e.message)}</div>
      <div class="muted" style="margin-top:6px">请确认插件目录含 <code>ui.js</code>，并点击「更新」重装插件。</div></div>`
  }
}

// ---------------- 自研插件管理器 ----------------
addPage('inhouse-plugins', '自研插件管理', async (main) => {
  main.innerHTML = `<h1>自研插件管理</h1><div class="sub">上游 = 本仓库 <code>plugins/</code> 自研插件目录 + 远程 GitHub 仓库 <code>plugins/</code>（同源仓库）；与 DSH 兼容插件管理器并行、互不影响</div>
    <div class="card"><h2>已安装自研插件</h2><div id="ih-installed"></div></div>
    <div class="card" style="margin-top:14px"><h2>自研插件市场（本机仓库 plugins/）</h2><div id="ih-market"></div></div>
    <div class="card" style="margin-top:14px">
      <div class="row" style="justify-content:space-between;align-items:center">
        <h2 style="margin:0">远程仓库自研插件</h2>
        <div class="row"><button class="btn" id="ih-remote-refresh">刷新远程仓库</button><span class="muted" id="ih-remote-meta"></span></div>
      </div>
      <div id="ih-remote" style="margin-top:10px"></div>
    </div>`
  let installed = []
  try { installed = (await api('/api/inhouse-plugins')).data || [] } catch {}
  const instMap = new Map(installed.map((p) => [p.id, p]))
  const renderInstalled = () => {
    $('#ih-installed').innerHTML = installed.length ? `<table><thead><tr><th>ID</th><th>名称</th><th>版本</th><th>状态</th><th>操作</th></tr></thead><tbody>${installed.map((p) => `<tr>
      <td><code>${esc(p.id)}</code></td><td>${esc(p.name)}</td><td>${esc(p.version)}</td>
      <td>${p.enabled ? '<span class="badge ok">已启用</span>' : '<span class="badge">已停用</span>'}</td>
      <td>
        <button class="btn primary" data-ih-config="${esc(p.id)}" data-ih-name="${esc(p.name)}">配置</button>
        <button class="btn" data-ih-toggle="${esc(p.id)}" data-enabled="${p.enabled ? '1' : '0'}">${p.enabled ? '停用' : '启用'}</button>
        <button class="btn" data-ih-update="${esc(p.id)}">更新</button>
        <button class="btn danger" data-ih-remove="${esc(p.id)}">卸载</button>
      </td></tr>`).join('')}</tbody></table>` : '<div class="muted">尚未安装自研插件</div>'
    $('#ih-installed').querySelectorAll('[data-ih-config]').forEach((b) => b.onclick = () => openInhousePluginModal(b.dataset.ihConfig, b.dataset.ihName))
    $('#ih-installed').querySelectorAll('[data-ih-toggle]').forEach((b) => b.onclick = async () => {
      try { await api('/api/inhouse-plugins/toggle', { method: 'POST', body: { id: b.dataset.ihToggle, enabled: b.dataset.enabled !== '1' } }); toast('已切换'); loadView() } catch (e) { toast(e.message) }
    })
    $('#ih-installed').querySelectorAll('[data-ih-update]').forEach((b) => b.onclick = async () => {
      try { const r = await api('/api/inhouse-plugins/update', { method: 'POST', body: { id: b.dataset.ihUpdate } }); toast('已更新到 ' + (r.version || '')); loadView() } catch (e) { toast(e.message) }
    })
    $('#ih-installed').querySelectorAll('[data-ih-remove]').forEach((b) => b.onclick = async () => {
      if (!confirm(`卸载自研插件 ${b.dataset.ihRemove}？`)) return
      try { await api('/api/inhouse-plugins/remove', { method: 'POST', body: { id: b.dataset.ihRemove } }); toast('已卸载'); loadView() } catch (e) { toast(e.message) }
    })
  }
  renderInstalled()
  try {
    const m = await api('/api/inhouse-market')
    const rows = m.data || []
    $('#ih-market').innerHTML = rows.length ? `<table><thead><tr><th>ID</th><th>名称</th><th>版本</th><th>说明</th><th>状态</th><th>操作</th></tr></thead><tbody>${rows.map((p) => {
      const inst = instMap.get(p.id)
      const status = inst ? (p.updatable ? '<span class="badge ok">可更新</span>' : '<span class="badge ok">已安装</span>') : '<span class="badge">未安装</span>'
      return `<tr><td><code>${esc(p.id)}</code></td><td>${esc(p.name)}</td><td>${esc(p.version)}</td><td>${esc(p.description || '')}</td><td>${status}</td>
        <td>${inst ? `<button class="btn primary" data-ih-update2="${esc(p.id)}">${p.updatable ? '更新' : '重装'}</button>` : `<button class="btn primary" data-ih-install="${esc(p.id)}">安装</button>`}</td></tr>`
    }).join('')}</tbody></table>` : '<div class="muted">本机仓库 plugins/ 目录下暂无自研插件（放 <code>plugins/&lt;id&gt;/plugin.json</code>）</div>'
    $('#ih-market').querySelectorAll('[data-ih-install]').forEach((b) => b.onclick = async () => {
      try { await api('/api/inhouse-plugins/install', { method: 'POST', body: { id: b.dataset.ihInstall } }); toast('已安装'); loadView() } catch (e) { toast(e.message) }
    })
    $('#ih-market').querySelectorAll('[data-ih-update2]').forEach((b) => b.onclick = async () => {
      try { await api('/api/inhouse-plugins/update', { method: 'POST', body: { id: b.dataset.ihUpdate2 } }); toast('已更新'); loadView() } catch (e) { toast(e.message) }
    })
  } catch (e) {
    $('#ih-market').innerHTML = `<div class="muted">自研插件市场扫描失败：${esc(e.message)}</div>`
  }

  // ---- 远程仓库自研插件 ----
  const loadRemote = async (refresh) => {
    $('#ih-remote-meta').textContent = '加载中…'
    try {
      const r = await api('/api/inhouse-market/remote' + (refresh ? '?refresh=1' : ''))
      const rows = r.data || []
      $('#ih-remote-meta').textContent = r.fetchedAt ? `已同步 ${r.fetchedAt ? new Date(r.fetchedAt).toLocaleString() : ''} · ${rows.length} 个插件` : ''
      $('#ih-remote').innerHTML = rows.length ? `<table><thead><tr><th>ID</th><th>名称</th><th>版本</th><th>说明</th><th>状态</th><th>操作</th></tr></thead><tbody>${rows.map((p) => {
        const inst = instMap.get(p.id)
        const status = inst ? (p.updatable ? '<span class="badge ok">可更新（远程 ' + esc(p.version) + '）</span>' : '<span class="badge ok">已安装</span>') : '<span class="badge">未安装</span>'
        return `<tr><td><code>${esc(p.id)}</code></td><td>${esc(p.name)}</td><td>${esc(p.version)}</td><td>${esc(p.description || '')}</td><td>${status}</td>
          <td>${inst ? `<button class="btn primary" data-ih-rupdate="${esc(p.id)}">${p.updatable ? '更新' : '重装'}</button>` : `<button class="btn primary" data-ih-rinstall="${esc(p.id)}">安装</button>`}</td></tr>`
      }).join('')}</tbody></table>` : `<div class="muted">远程仓库（${esc(r.repo || '')}）的 plugins/ 目录暂无可安装的自研插件</div>`
      $('#ih-remote').querySelectorAll('[data-ih-rinstall]').forEach((b) => b.onclick = async () => {
        try { await api('/api/inhouse-plugins/install', { method: 'POST', body: { id: b.dataset.ihRinstall, fromRemote: true } }); toast('已安装'); loadView() } catch (e) { toast(e.message) }
      })
      $('#ih-remote').querySelectorAll('[data-ih-rupdate]').forEach((b) => b.onclick = async () => {
        try { await api('/api/inhouse-plugins/update', { method: 'POST', body: { id: b.dataset.ihRupdate, fromRemote: true } }); toast('已更新'); loadView() } catch (e) { toast(e.message) }
      })
    } catch (e) {
      $('#ih-remote-meta').textContent = ''
      $('#ih-remote').innerHTML = `<div class="muted">远程仓库不可达：${esc(e.message)}（镜像可用 GITHUB_MIRROR 调整）</div>`
    }
  }
  $('#ih-remote-refresh').onclick = () => loadRemote(true)
  await loadRemote(false)
})

// ======================= 0.3.0 补齐：通用组件 + 新栏目 =======================
// 统一弹窗（ESC / 遮罩关闭 / 焦点回收），替代原生 confirm/prompt
function openModal(title, bodyHtml, opts = {}) {
  document.querySelectorAll('.modal-mask').forEach((n) => n.remove())
  const mask = el(`<div class="modal-mask" style="position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:90;display:flex;align-items:center;justify-content:center;padding:20px">
    <div class="modal-box" style="width:min(${opts.width || '820px'},96vw);max-height:86vh;display:flex;flex-direction:column;background:#fff;border-radius:12px;box-shadow:0 24px 60px rgba(0,0,0,.28);overflow:hidden">
      <div class="modal-head" style="display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid #e5e7eb;background:#f8fafc">
        <h2 style="margin:0;font-size:18px">${esc(title)}</h2><button class="btn" data-modal-close>关闭</button></div>
      <div class="modal-body" style="padding:18px 20px;overflow:auto;flex:1">${bodyHtml}</div>
    </div></div>`)
  document.body.appendChild(mask)
  const close = () => { mask.remove(); document.removeEventListener('keydown', onKey) }
  const onKey = (e) => { if (e.key === 'Escape') close() }
  mask.querySelector('[data-modal-close]').onclick = close
  mask.addEventListener('click', (e) => { if (e.target === mask) close() })
  document.addEventListener('keydown', onKey)
  return { mask, close, body: mask.querySelector('.modal-body') }
}
// 统一确认框（替代 confirm）
function confirmDialog(message, onOk) {
  const m = openModal('请确认', `<div style="margin-bottom:14px">${esc(message)}</div>
    <div class="row" style="justify-content:flex-end"><button class="btn" data-cancel>取消</button><button class="btn primary" data-ok>确定</button></div>`, { width: '440px' })
  m.body.querySelector('[data-cancel]').onclick = m.close
  m.body.querySelector('[data-ok]').onclick = () => { m.close(); onOk() }
}
// 统一输入框（替代 prompt）
function promptDialog(title, value, onOk) {
  const m = openModal(title, `<input id="pd-input" style="width:100%" value="${esc(value ?? '')}">
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-cancel>取消</button><button class="btn primary" data-ok>确定</button></div>`, { width: '460px' })
  const input = m.body.querySelector('#pd-input')
  m.body.querySelector('[data-cancel]').onclick = m.close
  m.body.querySelector('[data-ok]').onclick = () => { const v = input.value; m.close(); onOk(v) }
  setTimeout(() => input.focus(), 30)
}

// ---------------- 渠道管理 ----------------
addPage('channels', '渠道管理', async (main) => {
  main.innerHTML = `<h1>渠道管理</h1><div class="sub">渠道 = 上游怎么连（类型 / 地址 / 凭据引用 / 模型 / 分组 / 优先级 / 权重 / 健康状态）；DSH 插件安装后自动同步</div>
    <div class="card"><div class="row" style="justify-content:space-between;align-items:center">
      <h2 style="margin:0">渠道列表</h2>
      <div class="row"><button class="btn primary" id="ch-new">新建渠道</button><button class="btn" id="ch-import">批量导入</button><button class="btn" id="ch-sync">从 DSH 同步</button><button class="btn" id="ch-refresh">刷新</button></div>
    </div><div id="ch-list" style="margin-top:10px"><span class="muted">加载中…</span></div></div>`
  const load = async () => {
    try {
      const r = await api('/api/channels')
      const rows = r.data || []
      $('#ch-list').innerHTML = rows.length ? `<table><thead><tr><th>ID</th><th>名称</th><th>类型</th><th>上游</th><th>模型数</th><th>分组</th><th>优先级</th><th>权重</th><th>健康</th><th>操作</th></tr></thead><tbody>${rows.map((c) => `<tr>
        <td><code>${esc(c.id)}</code></td><td>${esc(c.name)}</td><td>${esc(c.type)}</td><td><code>${esc(c.provider_id || c.base_url || '—')}</code></td>
        <td>${c.models.length}</td><td>${esc(c.groups.join(', '))}</td><td>${c.priority}</td><td>${c.weight}</td>
        <td>${c.health.status === 'healthy' ? '<span class="badge ok">healthy</span>' : (c.health.status === 'degraded' ? '<span class="badge">degraded</span>' : `<span class="badge">${esc(c.health.status)}</span>`) }${c.health.last_error ? `<div class="muted" style="font-size:11px">${esc(c.health.last_error.slice(0, 80))}</div>` : ''}</td>
        <td><button class="btn" data-ch-test="${esc(c.id)}">测试</button> <button class="btn" data-ch-edit="${esc(c.id)}">编辑</button> <button class="btn danger" data-ch-del="${esc(c.id)}">删除</button></td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无渠道；点「从 DSH 同步」或「新建渠道」</div>'
      $('#ch-list').querySelectorAll('[data-ch-test]').forEach((b) => b.onclick = async () => {
        b.disabled = true; b.textContent = '测试中…'
        try { const t = await api('/api/channels/' + encodeURIComponent(b.dataset.chTest) + '/test', { method: 'POST' }); toast('健康：' + t.status + ' 耗时 ' + t.latency_ms + 'ms'); load() } catch (e) { toast(e.message); b.disabled = false; b.textContent = '测试' }
      })
      $('#ch-list').querySelectorAll('[data-ch-edit]').forEach((b) => b.onclick = () => editChannel((r.data || []).find((x) => x.id === b.dataset.chEdit)))
      $('#ch-list').querySelectorAll('[data-ch-del]').forEach((b) => b.onclick = () => confirmDialog('删除渠道 ' + b.dataset.chDel + '？', async () => {
        try { await api('/api/channels/' + encodeURIComponent(b.dataset.chDel), { method: 'DELETE' }); toast('已删除'); load() } catch (e) { toast(e.message) }
      }))
    } catch (e) { $('#ch-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` }
  }
  const editChannel = (c) => {
    const isNew = !c
    const v = c || { id: '', name: '', type: 'openai_compat', provider_id: '', base_url: '', credentials_ref: '', models: [], groups: ['default'], priority: 100, weight: 1, enabled: true }
    const m = openModal(isNew ? '新建渠道' : '编辑渠道 ' + v.id, `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <div class="field"><label>渠道 ID</label><input id="cf-id" value="${esc(v.id)}" ${isNew ? '' : 'disabled'} placeholder="ch_xxx"></div>
        <div class="field"><label>名称</label><input id="cf-name" value="${esc(v.name)}"></div>
        <div class="field"><label>类型</label><select id="cf-type">
          <option value="dsh_plugin" ${v.type === 'dsh_plugin' ? 'selected' : ''}>dsh_plugin（内嵌 DSH 插件）</option>
          <option value="openai_compat" ${v.type === 'openai_compat' ? 'selected' : ''}>openai_compat</option>
          <option value="anthropic_compat" ${v.type === 'anthropic_compat' ? 'selected' : ''}>anthropic_compat</option>
          <option value="gemini_compat" ${v.type === 'gemini_compat' ? 'selected' : ''}>gemini_compat</option>
        </select></div>
        <div class="field"><label>上游 provider ID</label><input id="cf-prov" value="${esc(v.provider_id)}" placeholder="如 workbuddy / openai"></div>
        <div class="field"><label>Base URL（兼容型）</label><input id="cf-url" value="${esc(v.base_url)}" placeholder="https://api.x.com/v1"></div>
        <div class="field"><label>凭据引用</label><input id="cf-cred" value="${esc(v.credentials_ref)}" placeholder="env:OPENAI_API_KEY 或 cred://xxx"></div>
        <div class="field"><label>模型（逗号分隔）</label><input id="cf-models" value="${esc((v.models || []).join(', '))}"></div>
        <div class="field"><label>分组（逗号分隔）</label><input id="cf-groups" value="${esc((v.groups || ['default']).join(', '))}"></div>
        <div class="field"><label>优先级（越小越优先）</label><input id="cf-prio" type="number" value="${v.priority}"></div>
        <div class="field"><label>权重</label><input id="cf-weight" type="number" step="0.1" value="${v.weight}"></div>
      </div>
      <div class="row" style="margin-top:12px;justify-content:space-between"><label class="muted"><input type="checkbox" id="cf-enabled" ${v.enabled ? 'checked' : ''}> 启用</label>
        <div class="row"><button class="btn" data-cancel>取消</button><button class="btn primary" data-ok>保存</button></div></div>`)
    m.body.querySelector('[data-cancel]').onclick = m.close
    m.body.querySelector('[data-ok]').onclick = async () => {
      const payload = { id: $('#cf-id').value.trim(), name: $('#cf-name').value.trim(), type: $('#cf-type').value, provider_id: $('#cf-prov').value.trim(), base_url: $('#cf-url').value.trim(), credentials_ref: $('#cf-cred').value.trim(),
        models: $('#cf-models').value.split(',').map((s) => s.trim()).filter(Boolean), groups: $('#cf-groups').value.split(',').map((s) => s.trim()).filter(Boolean), priority: Number($('#cf-prio').value), weight: Number($('#cf-weight').value), enabled: $('#cf-enabled').checked }
      try {
        if (isNew) await api('/api/channels', { method: 'POST', body: payload })
        else await api('/api/channels/' + encodeURIComponent(v.id), { method: 'PATCH', body: payload })
        m.close(); toast('已保存'); load()
      } catch (e) { toast(e.message) }
    }
    return m
  }
  $('#ch-new').onclick = () => editChannel(null)
  $('#ch-refresh').onclick = load
  $('#ch-sync').onclick = async () => { try { const r = await api('/api/channels/sync', { method: 'POST' }); toast(`已同步：新建 ${r.created} 更新 ${r.updated} 共 ${r.total}`); load() } catch (e) { toast(e.message) } }
  $('#ch-import').onclick = () => {
    const m = openModal('批量导入渠道', `<div class="muted" style="margin-bottom:6px">JSON 数组或 CSV（表头：name,type,provider_id,base_url,credentials_ref,models,groups,priority,weight）</div>
      <textarea id="ci-text" rows="10" style="width:100%"></textarea>
      <div class="row" style="margin-top:10px;justify-content:flex-end"><button class="btn" data-cancel>取消</button><button class="btn primary" data-ok>导入</button></div>`)
    m.body.querySelector('[data-cancel]').onclick = m.close
    m.body.querySelector('[data-ok]').onclick = async () => {
      const text = m.body.querySelector('#ci-text').value.trim()
      if (!text) return
      try {
        const body = text.startsWith('[') || text.startsWith('{') ? { json: text } : { csv: text }
        const r = await api('/api/channels/import', { method: 'POST', body })
        toast(`已导入 ${r.imported} 条` + (r.errors && r.errors.length ? '，错误：' + r.errors[0] : ''))
        m.close(); load()
      } catch (e) { toast(e.message) }
    }
  }
  await load()
})

// ---------------- 使用日志 ----------------
addPage('logs', '使用日志', async (main) => {
  main.innerHTML = `<h1>使用日志</h1><div class="sub">请求明细（可按错误码/渠道/用户过滤，支持 CSV 导出）</div>
    <div class="card"><div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap">
      <input id="lg-q-model" placeholder="模型" style="width:160px"><input id="lg-q-owner" placeholder="用户" style="width:120px"><input id="lg-q-provider" placeholder="渠道" style="width:140px">
      <button class="btn primary" id="lg-search">筛选</button><button class="btn" id="lg-export">导出 CSV</button>
    </div><div id="lg-list" style="margin-top:10px"><span class="muted">加载中…</span></div></div>`
  let rows = []
  const draw = () => {
    $('#lg-list').innerHTML = rows.length ? `<table><thead><tr><th>时间</th><th>请求 ID</th><th>用户</th><th>模型</th><th>渠道</th><th>状态</th><th>耗时 ms</th><th>Token(入/出)</th><th>积分</th><th>错误</th></tr></thead><tbody>${rows.slice(0, 300).map((r) => `<tr>
      <td>${esc(String(r.created_at || '').slice(0, 19))}</td><td><code>${esc(r.request_id || '—')}</code></td><td>${esc(r.owner || '')}</td><td>${esc(r.model || '')}</td><td>${esc(r.provider || '')}</td>
      <td>${Number(r.status) >= 200 && Number(r.status) < 400 ? '<span class="badge ok">' + esc(r.status) + '</span>' : '<span class="badge">' + esc(r.status) + '</span>'}</td>
      <td>${esc(r.latency_ms || 0)}</td><td>${esc(r.input_tokens || 0)}/${esc(r.output_tokens || 0)}</td><td>${esc(r.credit || 0)}</td><td>${esc(String(r.error || '').slice(0, 60))}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无日志</div>'
  }
  const load = async () => {
    try {
      const q = new URLSearchParams()
      if ($('#lg-q-model').value.trim()) q.set('model', $('#lg-q-model').value.trim())
      if ($('#lg-q-owner').value.trim()) q.set('owner', $('#lg-q-owner').value.trim())
      if ($('#lg-q-provider').value.trim()) q.set('provider', $('#lg-q-provider').value.trim())
      const r = await api('/api/logs?' + q.toString())
      rows = r.data || []
      draw()
    } catch (e) { $('#lg-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` }
  }
  $('#lg-search').onclick = load
  $('#lg-export').onclick = () => {
    const head = ['created_at', 'request_id', 'owner', 'model', 'provider', 'status', 'latency_ms', 'input_tokens', 'output_tokens', 'credit', 'error']
    const escCsv = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"'
    const csv = [head.join(',')].concat(rows.map((r) => head.map((h) => escCsv(r[h])).join(','))).join('\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a'); a.href = url; a.download = 'usage-logs-' + new Date().toISOString().slice(0, 10) + '.csv'; a.click(); URL.revokeObjectURL(url)
  }
  await load()
})

// ---------------- 审计日志 ----------------
addPage('audit', '审计日志', async (main) => {
  main.innerHTML = `<h1>审计日志</h1><div class="sub">管理操作留痕：渠道 / 虚拟 Key / 路由策略 / 熔断重置等</div>
    <div class="card"><div class="row" style="gap:8px"><input id="au-actor" placeholder="操作人" style="width:140px"><input id="au-action" placeholder="动作，如 channel." style="width:180px"><button class="btn primary" id="au-search">筛选</button></div>
    <div id="au-list" style="margin-top:10px"><span class="muted">加载中…</span></div></div>`
  const load = async () => {
    try {
      const q = new URLSearchParams()
      if ($('#au-actor').value.trim()) q.set('actor', $('#au-actor').value.trim())
      if ($('#au-action').value.trim()) q.set('action', $('#au-action').value.trim())
      const r = await api('/api/audit?' + q.toString())
      const rows = r.data || []
      $('#au-list').innerHTML = rows.length ? `<table><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>详情</th></tr></thead><tbody>${rows.map((x) => `<tr><td>${esc(x.created_at)}</td><td>${esc(x.actor)}</td><td><code>${esc(x.action)}</code></td><td>${esc(x.target)}</td><td>${esc(x.detail)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无审计日志</div>'
    } catch (e) { $('#au-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` }
  }
  $('#au-search').onclick = load
  await load()
})

// ---------------- 健康检查与熔断 ----------------
addPage('health', '健康检查', async (main) => {
  main.innerHTML = `<h1>健康检查与熔断</h1><div class="sub">各上游 provider / 模型的熔断状态、冷却倒计时与手动重置</div>
    <div class="card"><div class="row" style="justify-content:space-between;align-items:center"><h2 style="margin:0">熔断状态</h2><div class="row"><button class="btn" id="hl-refresh">刷新</button><button class="btn" id="hl-reset">全部重置</button></div></div>
    <div id="hl-list" style="margin-top:10px"><span class="muted">加载中…</span></div></div>`
  const load = async () => {
    try {
      const r = await api('/api/circuits')
      const rows = r.data || []
      $('#hl-list').innerHTML = rows.length ? `<table><thead><tr><th>上游</th><th>模型</th><th>状态</th><th>失败次数</th><th>剩余冷却</th><th>最后错误</th><th>操作</th></tr></thead><tbody>${rows.map((c) => `<tr>
        <td><code>${esc(c.provider)}</code></td><td><code>${esc(c.model_id)}</code></td>
        <td>${c.open ? '<span class="badge">熔断中</span>' : '<span class="badge ok">正常</span>'}</td><td>${esc(c.fail_count)}</td><td>${c.open ? Math.ceil(c.remaining_ms / 1000) + 's' : '—'}</td><td>${esc(String(c.last_error || '').slice(0, 80))}</td>
        <td><button class="btn" data-ct-reset="${esc(c.provider)}|${esc(c.model_id)}">重置</button></td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无熔断记录</div>'
      $('#hl-list').querySelectorAll('[data-ct-reset]').forEach((b) => b.onclick = async () => {
        const [p, mdel] = b.dataset.ctReset.split('|')
        try { await api('/api/circuits/reset', { method: 'POST', body: { provider: p, model_id: mdel } }); toast('已重置'); load() } catch (e) { toast(e.message) }
      })
    } catch (e) { $('#hl-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` }
  }
  $('#hl-refresh').onclick = load
  $('#hl-reset').onclick = async () => { try { await api('/api/circuits/reset', { method: 'POST', body: {} }); toast('已全部重置'); load() } catch (e) { toast(e.message) } }
  await load()
})

// ---------------- 账单与额度 ----------------
addPage('billing', '账单与额度', async (main) => {
  main.innerHTML = `<h1>账单与额度</h1><div class="sub">近 7 天用量按天聚合；套餐与分组倍率（admin 可管理）</div>
    <div class="card"><h2 style="margin-top:0">每日用量</h2><div id="bl-usage"><span class="muted">加载中…</span></div></div>
    <div class="card" style="margin-top:14px"><h2 style="margin-top:0">套餐</h2><div id="bl-plans"></div></div>`
  try {
    const r = await api('/api/billing/usage?days=7')
    const rows = r.data || []
    $('#bl-usage').innerHTML = rows.length ? `<table><thead><tr><th>日期</th><th>用户</th><th>模型</th><th>请求</th><th>输入 Token</th><th>输出 Token</th><th>积分</th></tr></thead><tbody>${rows.map((x) => `<tr><td>${esc(x.day)}</td><td>${esc(x.username)}</td><td>${esc(x.model)}</td><td>${esc(x.requests)}</td><td>${esc(x.input_tokens)}</td><td>${esc(x.output_tokens)}</td><td>${esc(x.credits)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">近 7 天暂无用量</div>'
  } catch (e) { $('#bl-usage').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` }
  try {
    const r = await api('/api/billing/plans')
    const rows = r.data || []
    $('#bl-plans').innerHTML = rows.length ? `<table><thead><tr><th>ID</th><th>名称</th><th>价格</th><th>额度</th><th>有效期(天)</th></tr></thead><tbody>${rows.map((p) => `<tr><td><code>${esc(p.id)}</code></td><td>${esc(p.name)}</td><td>${esc(p.price)}</td><td>${esc(p.quota)}</td><td>${esc(p.days)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无套餐</div>'
  } catch {}
})

// ---------------- Playground ----------------
addPage('playground', 'Playground', async (main) => {
  main.innerHTML = `<h1>Playground</h1><div class="sub">选择一个已声明的对外模型发一条测试请求，查看响应/耗时/用量</div>
    <div class="card"><div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap">
      <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>模型</label><select id="pg-model"></select></div>
      <div class="field" style="display:flex;flex-direction:column;gap:4px"><label>虚拟 Key</label><input id="pg-key" placeholder="cp_..." style="width:280px"></div>
      <button class="btn primary" id="pg-send">发送</button>
    </div>
    <div class="field" style="margin-top:8px"><label>消息</label><textarea id="pg-msg" rows="3" style="width:100%">你好，请回复一句话</textarea></div>
    <div id="pg-result" style="margin-top:12px"></div></div>`
  try {
    const r = await api('/api/public-models')
    const ms = (r.data || []).filter((p) => p.exposed).map((p) => p.id)
    $('#pg-model').innerHTML = ms.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('') || '<option value="">（暂无已声明模型）</option>'
  } catch {}
  $('#pg-send').onclick = async () => {
    const model = $('#pg-model').value, key = $('#pg-key').value.trim(), msg = $('#pg-msg').value
    if (!model || !key) { toast('请选择模型并填写虚拟 Key'); return }
    $('#pg-result').innerHTML = '<span class="muted">请求中…</span>'
    const t0 = Date.now()
    try {
      const res = await fetch('/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify({ model, messages: [{ role: 'user', content: msg }] }) })
      const text = await res.text()
      let data = null; try { data = JSON.parse(text) } catch {}
      const elapsed = Date.now() - t0
      $('#pg-result').innerHTML = `<div class="row" style="gap:6px;margin-bottom:6px"><span class="badge ${res.ok ? 'ok' : ''}">HTTP ${res.status}</span><span class="badge">${elapsed}ms</span>${data?.usage ? `<span class="badge">输入 ${data.usage.prompt_tokens} / 输出 ${data.usage.completion_tokens}</span>` : ''}</div>
        <pre style="background:#0f1720;color:#cfe3ff;padding:12px;border-radius:8px;overflow:auto;font-size:12px">${esc(data?.choices?.[0]?.message?.content || text.slice(0, 2000))}</pre>`
    } catch (e) { $('#pg-result').innerHTML = `<div class="muted">请求失败：${esc(e.message)}</div>` }
  }
})

// ---------------- 系统设置 ----------------
addPage('settings', '系统设置', async (main) => {
  main.innerHTML = `<h1>系统设置</h1><div class="sub">路由策略、分组倍率（admin+）</div>
    <div class="card"><h2 style="margin-top:0">选路策略</h2><div id="st-strategy"><span class="muted">加载中…</span></div></div>
    <div class="card" style="margin-top:14px"><h2 style="margin-top:0">分组倍率</h2><div id="st-groups"><span class="muted">加载中…</span></div></div>`
  try {
    const r = await api('/api/routing/strategy')
    $('#st-strategy').innerHTML = `<div class="row" style="gap:8px;align-items:center">
      <select id="st-sel">${(r.strategies || []).map((s) => `<option value="${esc(s)}" ${s === r.strategy ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
      <button class="btn primary" id="st-save">保存策略</button><span class="muted">当前：<code>${esc(r.strategy)}</code>（priority 最优先 / weighted 权重 / round_robin 轮询 / least_used 最少使用 / cost_optimized / quota_aware）</span></div>`
    $('#st-save').onclick = async () => { try { await api('/api/routing/strategy', { method: 'POST', body: { strategy: $('#st-sel').value } }); toast('已保存'); loadView() } catch (e) { toast(e.message) } }
  } catch (e) { $('#st-strategy').innerHTML = `<div class="muted">读取失败：${esc(e.message)}</div>` }
  try {
    const r = await api('/api/groups/rates')
    const rows = r.data || []
    $('#st-groups').innerHTML = (rows.length ? `<table><thead><tr><th>分组</th><th>模型</th><th>倍率</th></tr></thead><tbody>${rows.map((x) => `<tr><td>${esc(x.grp)}</td><td>${esc(x.model_id)}</td><td>${esc(x.multiplier)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无分组倍率（默认 1）</div>')
  } catch {}
})

// ---------------- 路由 ----------------
async function boot() {
  try {
    const me = await api('/api/me')
    state.user = me.user
    if (me.user.mustChangePassword) { state.user = me.user; return renderChangePassword() }
  } catch (e) {
    if (e && e.status === 403 && e.data && e.data.code === 'must_change_password') return renderChangePassword()
    return renderLogin()
  }
  loadView()
}
async function loadView() {
  const id = (location.hash || '#/dashboard').replace(/^#\//, '') || 'dashboard'
  const page = PAGES.find((p) => p.id === id) || PAGES[0]
  const main = shell(page.id)
  try { await page.render(main) } catch (e) { main.innerHTML = `<div class="card">加载失败：${esc(e.message)}</div>` }
}
window.addEventListener('hashchange', () => { if (state.token) loadView() })
boot()
