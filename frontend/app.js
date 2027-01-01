// Credit Atlas 0.3.0 新前端（原生 ES module）：监控大屏 / 封堵 / 模型倍率 / 用户积分 / Wiki / 接入点
// Credit Atlas 0.3.0 前端装配入口（零构建原生 ES module，模块化拆分见 frontend/js/）
import { state, $, el, esc, fmt, api, toast } from './js/api.js'
import { pagerHtml, bindPager, slicePage, openModal, confirmDialog, promptDialog } from './js/components.js'
import { loadPref, savePref, buildQuery, renderServerTable } from './js/table.js'


// ---------------- 登录 ----------------
function renderLogin() {
  // 登录态失效时可能残留插件弹窗遮罩（z-index:120）覆盖整个页面，导致密码框无法点击
  document.querySelectorAll('.modal-mask').forEach((n) => n.remove())
  $('#app').innerHTML = `<div class="login-wrap">
    <div class="login-hero">
      <div class="login-logo"><span>A</span></div>
      <h1>Atlas Gateway</h1>
      <p>统一账号与模型控制台 · 智能路由与额度管理</p>
      <div class="login-feat"><span>✓ 多平台账号池</span><span>✓ 候选链故障转移</span><span>✓ 实时用量与审计</span></div>
    </div>
    <div class="card login" id="lg-card">
      <h2>登录控制台</h2>
      <p class="sub">请输入管理员账号与密码</p>
      <div class="field"><label>用户名</label><input id="lg-u" autocomplete="username" value="admin" placeholder="admin"></div>
      <div class="field"><label>密码</label><input id="lg-p" type="password" autocomplete="current-password" placeholder="请输入密码"></div>
      <label class="row" style="gap:6px;margin:2px 0 12px;cursor:pointer;font-size:13px">
        <input type="checkbox" id="lg-remember" checked> 15 天内免密登录
      </label>
      <button class="btn primary" id="lg-btn" style="width:100%;padding:10px">登 录</button>
      <div class="muted" id="lg-msg" style="margin-top:8px;min-height:18px"></div>
      <div class="muted" id="lg-boot" style="margin-top:4px"></div>
    </div></div>`
  const doLogin = async () => {
    const msg = $('#lg-msg'); msg.textContent = ''
    try {
      const r = await api('/api/login', { method: 'POST', body: { username: $('#lg-u').value.trim(), password: $('#lg-p').value } })
      state.token = r.token; localStorage.setItem('ca_token', r.token)
      if ($('#lg-remember').checked) {
        localStorage.setItem('ca_remember_until', String(Date.now() + 15 * 86400 * 1000))
        localStorage.setItem('ca_remember_user', $('#lg-u').value.trim())
      } else {
        localStorage.removeItem('ca_remember_until'); localStorage.removeItem('ca_remember_user')
      }
      if (r.mustChangePassword) return renderChangePassword()
      await boot()
    } catch (e) { msg.textContent = e.message || '登录失败' }
  }
  $('#lg-btn').onclick = doLogin
  $('#lg-u').onkeydown = $('#lg-p').onkeydown = (e) => { if (e.key === 'Enter') doLogin() }
  api('/api/bootstrap/status').then((st) => {
    if (!st.done) $('#lg-boot').textContent = '首次部署：请用初始管理员 admin / admin@123 登录，登录后必须修改初始口令。'
  }).catch(() => {})
}
/** 启动入口：仅在 15 天免密有效且有 token 时先尝试免密，失败由 boot() 清理后停在登录页 */
async function startApp() {
  try {
    const until = Number(localStorage.getItem('ca_remember_until') || 0)
    if (until <= Date.now() || !state.token) {
      if (until <= Date.now()) { try { localStorage.removeItem('ca_remember_until') } catch {} }
      return renderLogin()
    }
  } catch { return renderLogin() }
  await boot()
}

// ---------------- 首次登录强制改密 ----------------
function renderChangePassword() {
  $('#app').innerHTML = ''
  const box = el(`<div class="card login">
    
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

// ---------------- 外壳：左侧导航（可滚动）+ 顶部标题栏 + 固定标签条 + 可滚动内容区 ----------------
const PAGES = []
function addPage(id, title, render, roles = ['superadmin', 'admin', 'user']) { PAGES.push({ id, title, render, roles }) }

// 顶级菜单（宝塔式）：点开一个顶级 → 标签条把该顶级下的全部功能横排成标签页
const NAV_TOPS = [
  { id: 'gateway',    title: '网关运行',   icon: 'M2 7h12M2 11h12M4 4h8v10H4z', items: ['dashboard', 'channels', 'models', 'availability', 'health', 'logs'] },
  { id: 'accounts',   title: '账号与访问', icon: 'M8 1a3 3 0 0 1 3 3v2H5V4a3 3 0 0 1 3-3zM2 14a6 6 0 0 1 12 0z', items: ['users', 'access', 'vkeys', 'billing', 'blocks', 'audit'] },
  { id: 'commerce',   title: '运营与商业', icon: 'M2 4h12v10H2zM5 8h6', items: ['redemptions', 'commerce', 'notifications', 'system-tasks'] },
  { id: 'plugins',    title: '插件与工具', icon: 'M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z', items: ['plugin-center', 'playground'] },
  { id: 'docs',       title: '系统与设置', icon: 'M3 1h7l3 3v11H3zM6 7h6M6 10h6', items: ['wiki', 'settings', 'security', 'ops-center', 'auth-passkey'] },
]
function topOfPage(pageId) { return NAV_TOPS.find((t) => t.items.includes(pageId)) }
const TAB_STORE = 'atlas_tabs'
const tabState = { tabs: [], active: '' }
const paneStore = new Map()
const scrollMem = new Map()
const renderedPanes = new Set()
let ELS = null
let suppressHash = false

function pageOf(id) { return PAGES.find((p) => p.id === id) }
function roleAllowed(p) { const r = (state.user && state.user.role) || 'user'; return p.roles.includes(r) }
function currentTabId() {
  const h = (location.hash || '').replace(/^#\//, '')
  const id = h || tabState.active || 'dashboard'
  const p = pageOf(id)
  return p && roleAllowed(p) ? id : 'dashboard'
}
function saveTabs() { try { localStorage.setItem(TAB_STORE, JSON.stringify({ tabs: tabState.tabs, active: tabState.active })) } catch { /* ignore */ } }
function loadTabs() {
  try {
    const j = JSON.parse(localStorage.getItem(TAB_STORE) || '{}')
    tabState.tabs = Array.isArray(j.tabs) ? j.tabs.filter((x) => typeof x === 'string' && pageOf(x) && roleAllowed(pageOf(x))) : []
    tabState.active = typeof j.active === 'string' ? j.active : ''
  } catch { tabState.tabs = []; tabState.active = '' }
}

function buildShell() {
  const root = $('#app'); root.innerHTML = ''
  const u = state.user || {}
  root.appendChild(el(`<div class="app-shell">
    <aside class="sidebar" id="sidebar">
      <div class="side-brand"><span class="logo">A</span><b>Atlas Gateway</b></div>
      <div class="side-scroll" id="side-scroll"></div>
      <div class="side-foot">
        <div class="side-user"><span class="u-name">${esc(u.username || '')}</span><span class="u-role">${esc(u.role || '')}</span></div>
        <button class="btn ghost" id="btn-logout">退出</button>
        <button class="btn ghost" id="side-collapse" title="折叠/展开侧栏">⇤</button>
      </div>
    </aside>
    <div class="workspace">
      <div class="tabbar" id="tabbar">
        <div class="tabs" id="tab-list"></div>
      </div>
      <main class="content" id="content"></main>
    </div>
  </div>`))
  ELS = { side: $('#side-scroll'), content: $('#content'), tabList: $('#tab-list') }
  ELS.content.addEventListener('scroll', () => { if (tabState.active) scrollMem.set(tabState.active, ELS.content.scrollTop) })
  $('#btn-logout').onclick = async () => { try { await api('/api/auth/logout', { method: 'POST' }) } catch {} state.token = ''; localStorage.removeItem('ca_token'); paneStore.clear(); renderedPanes.clear(); ELS = null; renderLogin() }
  $('#side-collapse').onclick = () => document.body.classList.toggle('side-collapsed')
  renderSidebar()
}

/** 系统设置钻入式子侧栏（对标 new-api system-settings.config.ts 8 组 + 返回总览） */
const SETTINGS_GROUPS = [
  { id: 'route', label: '选路与倍率' }, { id: 'runtime', label: '运行时' }, { id: 'config', label: '配置导入导出' },
  { id: 'brand', label: '站点与品牌' }, { id: 'auth', label: '认证与安全' }, { id: 'models', label: '模型与定价' },
  { id: 'policy', label: '请求策略' }, { id: 'ops', label: '运维与备份' },
]
let settingsDrill = false, settingsGroup = 'route'
function setSettingsDrill(on, group) {
  settingsDrill = !!on
  if (group) settingsGroup = group
  renderSidebar()
  if (currentTabId() === 'settings') showTab('settings', { force: false })
}
function renderSidebar() {
  if (!ELS) return
  const cur = currentTabId()
  const curTop = topOfPage(cur)
  let html = `<div class="side-group">固定插件</div><div id="pinned-list"><div class="side-hint">加载中…</div></div>`
  if (settingsDrill) {
    html += `<div class="side-group">系统设置</div><button class="side-item top" id="settings-back">← 返回总览</button>`
    for (const g of SETTINGS_GROUPS) html += `<button class="side-item ${settingsGroup === g.id ? 'on' : ''}" data-setgrp="${g.id}"><span class="lbl">${esc(g.label)}</span></button>`
    ELS.side.innerHTML = html
    $('#settings-back').onclick = () => setSettingsDrill(false)
    ELS.side.querySelectorAll('[data-setgrp]').forEach((b) => b.onclick = () => { settingsGroup = b.dataset.setgrp; openPage('settings'); renderSidebar(); showTab('settings', { force: false }) })
    loadPinnedPlugins()
    return
  }
  for (const t of NAV_TOPS) {
    const items = t.items.map(pageOf).filter((p) => p && roleAllowed(p))
    if (!items.length) continue
    const on = curTop && curTop.id === t.id
    html += `<button class="side-item top ${on ? 'on' : ''}" data-top="${t.id}" title="${esc(t.title)}">
      <span class="ico"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="${t.icon}"/></svg></span>
      <span class="lbl">${esc(t.title)}</span></button>`
  }
  ELS.side.innerHTML = html
  ELS.side.querySelectorAll('[data-top]').forEach((b) => b.onclick = () => { openTop(b.dataset.top); document.body.classList.remove('side-open') })
  loadPinnedPlugins()
}
/** 点开顶级菜单：激活该组下的当前/第一个标签（组内标签在标签条横排显示） */
function openTop(topId) {
  const t = NAV_TOPS.find((x) => x.id === topId); if (!t) return
  const items = t.items.filter((id) => { const p = pageOf(id); return p && roleAllowed(p) })
  if (!items.length) return
  const existing = items.find((id) => tabState.tabs.includes(id))
  openPage(existing || items[0])
}
function markSidebarTopActive(id) {
  if (!ELS) return
  const curTop = topOfPage(id)
  ELS.side.querySelectorAll('[data-top]').forEach((b) => b.classList.toggle('on', b.dataset.top === (curTop && curTop.id)))
}

function pinLabel(name) {
  const n = String(name || '')
  if (n === 'dsh-connect-workbuddy') return 'WorkBuddy'
  if (n === 'dsh-connect-trae') return 'Trae'
  return n.replace(/^dsh-connect-/, '').replace(/^dsh-/, '')
}
async function loadPinnedPlugins() {
  const host = $('#pinned-list'); if (!host) return
  let items = []
  try {
    const b = await api('/api/dsh-host/bundles')
    const plugs = (b.plugins || []).filter((p) => p.enabled && !p.core)
    for (const p of plugs) {
      try { const st = await api('/api/dsh-host/plugin-sidebar?name=' + encodeURIComponent(p.name)); if (st.supported && st.value) items.push({ name: p.name, label: pinLabel(p.name) }) } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  if (!host.isConnected) return
  host.innerHTML = items.length
    ? items.map((i) => `<button class="side-item pinned" data-pin="${esc(i.name)}" title="打开 ${esc(i.label)} 插件配置"><span class="ico"><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M6 1h1.4v3H6zM8.6 1H10v3H8.6zM4 5h8v3a4 4 0 0 1-3.3 3.9V14H7.3v-2.1A4 4 0 0 1 4 8z"/></svg></span><span class="lbl">${esc(i.label)}</span></button>`).join('')
    : '<div class="side-hint">无固定插件<br>在插件配置里点「固定到左侧导航」</div>'
  host.querySelectorAll('[data-pin]').forEach((b) => b.onclick = () => openPluginConfig(b.dataset.pin))
}

function renderTabs() {
  if (!ELS) return
  const cur = tabState.active
  const curTop = topOfPage(cur) || NAV_TOPS[0]
  const items = curTop.items.filter((id) => { const p = pageOf(id); return p && roleAllowed(p) })
  // 标签条 = 该顶级菜单下的全部功能，一字横排；打开过的页面标亮，未打开的可点即开
  ELS.tabList.innerHTML = items.map((id) => {
    const p = pageOf(id)
    const opened = tabState.tabs.includes(id)
    return `<div class="t-item ${id === cur ? 'on' : ''}" data-tab="${esc(id)}" title="${esc(p.title)}">
      <span class="t-dot ${opened ? 'opened' : ''}"></span>
      <span class="t-title">${esc(p.title)}</span>
      ${opened && items.length > 1 ? `<button class="t-x" data-tab-close="${esc(id)}" title="关闭 ${esc(p.title)}">×</button>` : ''}
    </div>`
  }).join('')
  ELS.tabList.querySelectorAll('[data-tab]').forEach((elc) => {
    elc.onclick = (e) => { if (e.target.closest('[data-tab-close]')) return; openPage(elc.dataset.tab) }
    elc.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); closeTab(elc.dataset.tab) } }
  })
  ELS.tabList.querySelectorAll('[data-tab-close]').forEach((btn) => {
    btn.onclick = (e) => { e.stopPropagation(); closeTab(btn.dataset.tabClose) }
  })
  const activeEl = ELS.tabList.querySelector('.t-item.on')
  if (activeEl && activeEl.scrollIntoView) { try { activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' }) } catch { /* ignore */ } }
}

function closeTab(id) {
  const idx = tabState.tabs.indexOf(id); if (idx < 0) return
  if (tabState.tabs.length <= 1) { toast('至少保留一个标签页'); return }
  tabState.tabs.splice(idx, 1)
  const pane = paneStore.get(id); if (pane) { pane.remove(); paneStore.delete(id) }
  renderedPanes.delete(id); scrollMem.delete(id)
  if (tabState.active === id) { const next = tabState.tabs[Math.min(idx, tabState.tabs.length - 1)]; tabState.active = next; openPage(next) }
  else { saveTabs(); renderTabs() }
}
function closeAllTabs() {
  if (!ELS) return
  for (const [id, pane] of [...paneStore]) { if (id !== 'dashboard') { pane.remove(); paneStore.delete(id); renderedPanes.delete(id); scrollMem.delete(id) } }
  tabState.tabs = ['dashboard']
  tabState.active = 'dashboard'
  saveTabs()
  openPage('dashboard')
  toast('已关闭全部标签')
}
function closeOtherTabs() {
  if (!ELS) return
  const keep = tabState.active
  tabState.tabs = [keep]
  for (const [id, pane] of [...paneStore]) { if (id !== keep) { pane.remove(); paneStore.delete(id); renderedPanes.delete(id); scrollMem.delete(id) } }
  saveTabs(); renderTabs(); toast('已关闭其他标签')
}

function openPage(id) {
  const page = pageOf(id)
  if (!page || !roleAllowed(page)) return
  return showTab(page.id)
}

async function showTab(id, opts = {}) {
  if (!ELS) return
  const page = pageOf(id) || pageOf('dashboard'); id = page.id
  if (!roleAllowed(page)) id = 'dashboard'
  if (tabState.active && tabState.active !== id) scrollMem.set(tabState.active, ELS.content.scrollTop)
  tabState.active = id
  if (!tabState.tabs.includes(id)) tabState.tabs.push(id)
  saveTabs()
  let pane = paneStore.get(id)
  if (!pane) { pane = document.createElement('div'); pane.className = 'tab-pane'; pane.dataset.pane = id; paneStore.set(id, pane); ELS.content.appendChild(pane) }
  for (const [pid, p] of paneStore) p.style.display = pid === id ? '' : 'none'
  markSidebarTopActive(id)
  renderTabs()
  if (!renderedPanes.has(id) || opts.force) {
    renderedPanes.add(id)
    pane.innerHTML = '<div class="muted" style="padding:8px">加载中…</div>'
    try { await page.render(pane) } catch (e) { pane.innerHTML = `<div class="card">加载失败：${esc(e.message)}</div>` }
  }
  ELS.content.scrollTop = scrollMem.get(id) || 0
  if (location.hash !== '#/' + id) { suppressHash = true; location.hash = '#/' + id; setTimeout(() => { suppressHash = false }, 0) }
  document.title = page.title + ' · Credit Atlas'
  document.body.classList.remove('side-open')
}
function loadView(id) {
  const pid = id || currentTabId()
  const pane = paneStore.get(pid)
  const keep = pane ? ELS.content.scrollTop : 0
  return showTab(pid, { force: true }).then(() => { if (ELS) ELS.content.scrollTop = keep })
}

// ---------------- 监控大屏 ----------------
addPage('dashboard', '监控大屏', async (main) => {
  main.innerHTML = `<div class="sub">实时流量、并发、用户与模型分布（每 5 秒刷新）</div>
    <div class="grid g4" id="dash-kpi"></div>
    <div class="grid" style="grid-template-columns:1fr 1fr;margin-top:14px">
      <div class="card"><h2>按用户</h2><div id="dash-users"></div></div>
      <div class="card"><h2>按模型</h2><div id="dash-models"></div></div>
    </div>
    <div class="card" style="margin-top:14px"><h2>按上游供应商</h2><div id="dash-providers"></div></div>`
  const dashPages = { users: { page: 1, size: 15 }, models: { page: 1, size: 15 }, providers: { page: 1, size: 15 } }
  const table = (rows, cols, key) => {
    if (!rows.length) return '<div class="muted">暂无数据</div>'
    const st = dashPages[key], page = slicePage(rows, st)
    return `<table><thead><tr>${cols.map((c) => `<th>${esc(c.t)}</th>`).join('')}</tr></thead><tbody>${page.map((r) => `<tr>${cols.map((c) => `<td>${esc(c.f(r))}</td>`).join('')}</tr>`).join('')}</tbody></table>${pagerHtml(st, rows.length)}`
  }
  const bindDash = () => {
    for (const key of ['users', 'models', 'providers']) {
      const root = $('#dash-' + key)
      if (root) bindPager(root, dashPages[key], refresh)
    }
  }
  async function refresh() {
    let s
    try { s = await api('/api/monitor/summary') } catch { return }
    $('#dash-kpi') && ($('#dash-kpi').innerHTML = `
      <div class="card kpi"><div class="lab">持有账户（活跃用户）</div><div class="val">${fmt(s.onlineUsers)}</div></div>
      <div class="card kpi"><div class="lab">注册用户</div><div class="val">${fmt(s.usersTotal)}</div></div>
      <div class="card kpi"><div class="lab">实时并发在途</div><div class="val">${fmt(s.inFlight)}</div></div>
      <div class="card kpi"><div class="lab">24h 请求</div><div class="val">${fmt(s.requests24h)}</div></div>
      <div class="card kpi"><div class="lab">累计请求</div><div class="val">${fmt(s.totalRequests)}</div></div>`)
    $('#dash-users') && ($('#dash-users').innerHTML = table(s.perUser || [], [{ t: '用户', f: (r) => r.user || '匿名' }, { t: '请求', f: (r) => fmt(r.n) }, { t: 'tokens', f: (r) => fmt(r.tokens) }], 'users'))
    $('#dash-models') && ($('#dash-models').innerHTML = table(s.perModel || [], [{ t: '模型', f: (r) => r.model }, { t: '请求', f: (r) => fmt(r.n) }, { t: 'tokens', f: (r) => fmt(r.tokens) }, { t: '积分', f: (r) => fmt(r.credit) }], 'models'))
    $('#dash-providers') && ($('#dash-providers').innerHTML = table(s.perProvider || [], [{ t: '供应商', f: (r) => r.provider }, { t: '请求', f: (r) => fmt(r.n) }], 'providers'))
  }
  await refresh(); bindDash(); window.__dashTimer && clearInterval(window.__dashTimer)
  window.__dashTimer = setInterval(() => { if (location.hash === '#/dashboard') refresh() }, 5000)
})

// ---------------- 封堵管理 ----------------
addPage('blocks', '封堵管理', async (main) => {
  main.innerHTML = `<div class="sub">按 用户 / 用户×模型 / 用户×供应商 临时禁用；到期自动恢复</div>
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
      <td><button class="btn danger" data-del="${b.id}">解封</button></td></tr>`).join('')}</tbody></table>${pagerHtml(bkPage, rows.length)}` : '<div class="muted">暂无生效封堵</div>'
    bindPager($('#bk-list'), bkPage, refresh)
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

// ---------------- 模型管理（对外声明/候选链/免费模型，局部刷新+分页+子标签） ----------------
const isDomestic = (provider) => !/-global$|-ai$|-sg$/i.test(String(provider || ''))
addPage('models', '模型管理', async (main) => {
  main.innerHTML = `<div class="sub">对外声明自己的模型名，可映射 1~N 个国内候选；调用按顺序故障转移，全部不可用返回“模型暂时无法使用”</div>
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="modal-tabs" id="md-tabs"><button class="on" data-md="pub">对外声明</button><button data-md="up">上游模型</button><button data-md="free">免费模型</button></div>
      <div class="row"><button class="btn primary" id="pm-auto">自动挡（国内）</button><button class="btn" id="pm-sync-free">同步免费模型</button><button class="btn" id="pm-new">新建对外模型</button><span class="muted" id="pm-free-meta"></span></div>
    </div>
    <div id="md-sub"></div>`

  const view = { tab: 'pub', q: '', status: 'exposed', page: 1, size: 15, pub: [], dsh: [], platform: [], free: [] }
  const sub = $('#md-sub')
  async function reloadAll() {
    try {
      const [p, a, f] = await Promise.all([api('/api/public-models'), api('/api/models/available'), api('/api/models/free').catch(() => ({ free: [] }))])
      view.pub = (p.data || []).filter((x) => (x.routes || []).some((r) => isDomestic(r.provider)))
      view.dsh = (a.dsh || []).filter((m) => isDomestic(m.provider))
      view.platform = (a.platform || []).filter((m) => isDomestic(m.provider))
      view.free = (f.free || []).filter((x) => isDomestic(x.provider))
      const meta = $('#pm-free-meta')
      if (meta) meta.textContent = `当前国内免费模型 ${view.free.length} 个` + (f.refreshedAt ? ` · 刷新 ${String(f.refreshedAt).replace('T',' ').slice(0,19)}` : '')
    } catch { /* ignore */ }
    draw()
  }
  const routeLabel = (r) => `${r.provider}:${r.model_id}`
  const filteredPub = () => {
    const q = view.q.toLowerCase()
    return view.pub.filter((r) => (!q || r.id.toLowerCase().includes(q) || String(r.name || '').toLowerCase().includes(q)) &&
      (!view.status || (view.status === 'exposed' ? r.exposed : view.status === 'hidden' ? !r.exposed : r.auto_source === 'free')))
  }
  function draw() {
    document.querySelectorAll('#md-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.md === view.tab))
    if (view.tab === 'pub') drawPub()
    else if (view.tab === 'up') drawUpstream()
    else drawFree()
  }
  function drawPub() {
    const all = filteredPub(), rows = slicePage(all, view)
    sub.innerHTML = `<div class="card">
      <div class="row" style="margin-bottom:8px">
        <input id="md-q" placeholder="搜索对外 ID / 显示名" value="${esc(view.q)}" style="width:240px">
        <select id="md-status"><option value="exposed" ${view.status === 'exposed' ? 'selected' : ''}>已声明（默认）</option><option value="hidden" ${view.status === 'hidden' ? 'selected' : ''}>未声明</option><option value="free" ${view.status === 'free' ? 'selected' : ''}>免费·自动</option><option value="" ${view.status === '' ? 'selected' : ''}>全部</option></select>
        <span class="muted">共 ${all.length} 个国内模型</span>
      </div>
      <table><thead><tr><th>对外 ID</th><th>显示名</th><th>国内候选链（按序）</th><th>状态</th><th>操作</th></tr></thead><tbody>${rows.map((pm) => `<tr data-pub-row="${esc(pm.id)}">
        <td><code>${esc(pm.id)}</code>${pm.auto_source === 'free' ? ' <span class="badge ok">免费·自动</span>' : ''}${pm.manual_override ? ' <span class="badge">已手改</span>' : ''}</td>
        <td>${esc(pm.name)}</td>
        <td>${pm.routes.filter((r) => isDomestic(r.provider)).map((r, i) => `<span class="badge prov-${esc(String(r.provider || '').replace(/[^a-zA-Z0-9_-]/g, '_'))}">${i + 1}. ${esc(routeLabel(r))}</span>`).join(' ') || '<span class="muted">无国内候选</span>'}</td>
        <td class="pub-state">${pm.exposed ? '<span class="badge ok">已声明</span>' : '<span class="badge">未声明</span>'}</td>
        <td><button class="btn" data-pm-edit="${esc(pm.id)}">编辑</button>
          <button class="btn pub-toggle ${pm.exposed ? '' : 'primary'}" data-pm-toggle="${esc(pm.id)}" data-exposed="${pm.exposed ? '1' : '0'}">${pm.exposed ? '取消声明' : '声明'}</button>
          <button class="btn danger" data-pm-del="${esc(pm.id)}">删除</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">无匹配模型</td></tr>'}</tbody></table>
      ${pagerHtml(view, all.length)}</div>`
    sub.querySelector('#md-q').oninput = (e) => { view.q = e.target.value; view.page = 1; drawPub() }
    sub.querySelector('#md-status').onchange = (e) => { view.status = e.target.value; view.page = 1; drawPub() }
    const byId = (id) => view.pub.find((r) => r.id === id)
    sub.querySelectorAll('[data-pm-edit]').forEach((b) => b.onclick = () => openEditor(byId(b.dataset.pmEdit)))
    sub.querySelectorAll('[data-pm-del]').forEach((b) => b.onclick = () => confirmDialog(`删除对外模型 ${b.dataset.pmDel}？`, async () => {
      try { await api('/api/public-models/' + encodeURIComponent(b.dataset.pmDel), { method: 'DELETE' }); toast('已删除'); reloadAll() } catch (e) { toast(e.message) }
    }))
    // 行级乐观更新：只改该行状态与按钮，不重建表格、不重置滚动
    sub.querySelectorAll('[data-pm-toggle]').forEach((b) => b.onclick = async () => {
      const pm = byId(b.dataset.pmToggle); if (!pm) return
      const want = b.dataset.exposed !== '1'
      b.disabled = true; b.textContent = '处理中…'
      try {
        await api('/api/public-models', { method: 'POST', body: { id: pm.id, name: pm.name, exposed: want, routes: pm.routes } })
        pm.exposed = want
        toast(want ? '已声明' : '已取消声明')
        // 默认「已声明」视图下，取消后立即从列表移除并联动上游表；不整页重绘、不滚顶
        if (!want && view.status === 'exposed') drawPub()
        else {
          const row = sub.querySelector(`[data-pub-row="${CSS.escape(pm.id)}"]`)
          if (row) {
            row.querySelector('.pub-state').innerHTML = want ? '<span class="badge ok">已声明</span>' : '<span class="badge">未声明</span>'
            b.dataset.exposed = want ? '1' : '0'
            b.textContent = want ? '取消声明' : '声明'
            b.classList.toggle('primary', !want)
          }
        }
        await reloadAll()
      } catch (e) { toast(e.message); b.textContent = want ? '声明' : '取消声明' }
      finally { b.disabled = false }
    })
    bindPager(sub, view, drawPub)
  }
  function drawUpstream() {
    const dsh = view.dsh
    const page = slicePage(dsh, view)
    sub.innerHTML = `<div class="card"><h2 style="margin:0 0 6px">国内上游模型（DSH 运行时 · ${dsh.length}）</h2>
      <table><thead><tr><th>模型 ID</th><th>名称</th><th>上游</th><th>上下文</th><th>图片</th><th>状态</th><th>操作</th></tr></thead><tbody>${page.map((m) => `<tr>
        <td><code>${esc(m.id)}</code></td><td>${esc(String(m.name || '').slice(0, 80))}</td>
        <td><span class="badge prov-${esc(String(m.provider || '').replace(/[^a-zA-Z0-9_-]/g, '_'))}">${esc(m.provider)}</span></td>
        <td><select class="ctx-select" data-ctx-model="${esc(m.id)}">
          ${ctxTiers(m).map(([label, v]) => `<option value="${v}" ${Number(m.contextWindow) === v ? 'selected' : ''}>${label}</option>`).join('')}
        </select></td>
        <td>${m.supportsImages ? '<span class="badge ok">支持</span>' : '<span class="badge">—</span>'}</td>
        <td>${m.exposed ? '<span class="badge ok">已声明</span>' : '<span class="badge">未声明</span>'}</td>
        <td><button class="btn ${m.exposed ? 'danger' : 'primary'}" data-md-decl="${esc(m.provider)}|${esc(m.id)}" data-md-exposed="${m.exposed ? '1' : '0'}">${m.exposed ? '取消声明' : '声明为 ' + esc(m.id)}</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted">无国内上游模型</td></tr>'}</tbody></table>
      ${pagerHtml(view, dsh.length)}</div>`
    sub.querySelectorAll('[data-md-decl]').forEach((b) => b.onclick = async () => {
      const [provider, id] = b.dataset.mdDecl.split('|')
      b.disabled = true; b.textContent = '声明中…'
      const want = b.dataset.mdExposed !== '1'
      try {
        await api('/api/public-models', { method: 'POST', body: { id, name: id, exposed: want, routes: [{ provider, model_id: id }] } })
        toast(want ? '已声明 ' + id : '已取消声明 ' + id); await reloadAll()
      } catch (e) { toast(e.message); b.disabled = false; b.textContent = want ? '声明' : '取消声明' }
    })
    bindPager(sub, view, drawUpstream)
  }
  function drawFree() {
    const page = slicePage(view.free, view)
    sub.innerHTML = `<div class="card"><h2 style="margin:0 0 6px">国内免费模型（creditMultiplier=0 · ${view.free.length}）</h2>
      <table><thead><tr><th>provider</th><th>原模型 ID</th><th>显示名</th><th>对外声明</th></tr></thead><tbody>${page.map((f) => `<tr>
        <td><code>${esc(f.provider)}</code></td><td><code>${esc(f.modelId)}</code></td><td>${esc(f.name || '')}</td>
        <td>${view.pub.some((p) => p.id === f.modelId + '-free' && p.exposed) ? '<span class="badge ok">已声明</span>' : '<span class="badge">未声明</span>'}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">当前无免费模型</td></tr>'}</tbody></table>
      ${pagerHtml(view, view.free.length)}</div>`
    bindPager(sub, view, drawFree)
  }
  function openEditor(existing) {
    const ed = { id: existing ? existing.id : '', name: existing ? existing.name : '', routes: existing ? existing.routes.filter((r) => isDomestic(r.provider)).map((r) => ({ ...r })) : [] }
    const isNew = !existing
    const m = openModal(isNew ? '新建对外模型' : '编辑对外模型 ' + existing.id, `<div id="md-editor"></div>`, { width: '760px' })
    const drawEd = () => {
      const box = m.body.querySelector('#md-editor')
      box.innerHTML = `<div class="row" style="align-items:flex-end;margin-bottom:10px">
        <div class="field"><label>对外模型 ID</label><input id="pe-id" value="${esc(ed.id)}" ${isNew ? '' : 'disabled'}></div>
        <div class="field"><label>显示名称</label><input id="pe-name" value="${esc(ed.name)}"></div></div>
        <div class="muted" style="margin-bottom:6px">国内候选链（按序故障转移）</div>
        <div id="pe-routes">${ed.routes.map((r, i) => `<div class="row" style="margin-bottom:6px"><span class="badge">${i + 1}</span><code>${esc(routeLabel(r))}</code>
          <button class="btn" data-ru="${i}" ${i === 0 ? 'disabled' : ''}>↑</button><button class="btn" data-rd="${i}" ${i === ed.routes.length - 1 ? 'disabled' : ''}>↓</button><button class="btn danger" data-rx="${i}">移除</button></div>`).join('') || '<div class="muted">暂无候选</div>'}</div>
        <div class="row" style="margin-top:8px"><select id="pe-pick">${view.dsh.map((c, i) => `<option value="${i}">${esc(c.name || c.id)}（${esc(c.provider)}）</option>`).join('') || '<option value="">无国内模型</option>'}</select>
          <button class="btn" id="pe-add" ${view.dsh.length ? '' : 'disabled'}>添加候选</button></div>
        <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn" id="pe-cancel">取消</button><button class="btn primary" id="pe-save">保存</button></div>`
      box.querySelector('#pe-id').oninput = (e) => { ed.id = e.target.value.trim() }
      box.querySelector('#pe-name').oninput = (e) => { ed.name = e.target.value }
      box.querySelectorAll('[data-ru]').forEach((b) => b.onclick = () => { const i = +b.dataset.ru; [ed.routes[i - 1], ed.routes[i]] = [ed.routes[i], ed.routes[i - 1]]; drawEd() })
      box.querySelectorAll('[data-rd]').forEach((b) => b.onclick = () => { const i = +b.dataset.rd; [ed.routes[i + 1], ed.routes[i]] = [ed.routes[i], ed.routes[i + 1]]; drawEd() })
      box.querySelectorAll('[data-rx]').forEach((b) => b.onclick = () => { ed.routes.splice(+b.dataset.rx, 1); drawEd() })
      box.querySelector('#pe-add').onclick = () => { const c = view.dsh[Number(box.querySelector('#pe-pick').value)]; if (!c) return; if (ed.routes.some((r) => r.provider === c.provider && r.model_id === c.id)) { toast('已在列表'); return } ed.routes.push({ provider: c.provider, model_id: c.id }); drawEd() }
      box.querySelector('#pe-cancel').onclick = m.close
      box.querySelector('#pe-save').onclick = async () => {
        if (!ed.id || !ed.routes.length) { toast('请填写 ID 并至少添加一个候选'); return }
        try { await api('/api/public-models', { method: 'POST', body: { id: ed.id, name: ed.name || ed.id, exposed: true, routes: ed.routes } }); m.close(); toast('已保存'); reloadAll() } catch (e) { toast(e.message) }
      }
    }
    drawEd()
  }
  document.querySelectorAll('#md-tabs button').forEach((b) => b.onclick = () => { view.tab = b.dataset.md; view.page = 1; draw() })
  $('#pm-auto').onclick = async () => { try { const r = await api('/api/public-models/auto', { method: 'POST' }); toast(`自动挡完成：新声明 ${r.created}/${r.total} 个国内模型`); reloadAll() } catch (e) { toast(e.message) } }
  $('#pm-sync-free').onclick = async () => { try { const r = await api('/api/public-models/sync-free', { method: 'POST' }); toast(`免费模型 ${r.freeCount} 个：新增 ${r.created} 撤销 ${r.revoked}`); reloadAll() } catch (e) { toast(e.message) } }
  $('#pm-new').onclick = () => openEditor(null)
  await reloadAll()
})

// ---------------- 用户与积分 ----------------
addPage('users', '用户与积分', async (main) => {
  main.innerHTML = `<div class="sub">超级管理员管全部；管理员只管理自己名下用户；超级管理员余额无限，只记录已用积分</div>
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
  const usPage = { page: 1, size: 15 }
  async function refresh() {
    const r = await api('/api/users'); const rows = r.data || []
    $('#us-list').innerHTML = `<table><thead><tr><th>用户名</th><th>邮箱</th><th>角色</th><th>归属管理员</th><th>余额</th><th>已用</th><th>操作</th></tr></thead><tbody>${slicePage(rows, usPage).map((u) => `<tr>
      <td>${esc(u.username)}</td><td>${esc(u.email || '—')}</td><td><span class="badge">${esc(u.role)}</span>${u.unlimitedCredits ? ' <span class="badge ok">无限额度</span>' : ''}</td><td>${esc(u.parent_admin || '')}</td>
      <td>${u.unlimitedCredits ? '<span class="badge ok">∞</span>' : fmt(u.credits)}</td><td>${fmt(u.used_credits)}</td>
      <td>${u.unlimitedCredits ? '<span class="muted">余额无限，无需充值</span> ' : ''}<button class="btn" data-credit="${esc(u.username)}">充值/扣减</button> <button class="btn" data-ledger="${esc(u.username)}">流水</button> <button class="btn" data-edit-email="${esc(u.username)}" data-email="${esc(u.email || '')}">改邮箱</button></td></tr>`).join('')}</tbody></table>${pagerHtml(usPage, rows.length)}`
    bindPager($('#us-list'), usPage, refresh)
    $('#us-list').querySelectorAll('[data-credit]').forEach((b) => b.onclick = () => {
      const m = openModal('调整积分 · ' + b.dataset.credit, `<div class="field" style="margin-bottom:8px"><label>积分变动（正数充值，负数扣减）</label><input id="uc-delta" type="number" value="100" style="width:100%"></div>
        <div class="field"><label>原因</label><input id="uc-reason" value="管理员调整" style="width:100%"></div>
        <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-cancel>取消</button><button class="btn primary" data-ok>确定</button></div>`, { width: '460px' })
      m.body.querySelector('[data-cancel]').onclick = m.close
      m.body.querySelector('[data-ok]').onclick = async () => {
        const delta = Number(m.body.querySelector('#uc-delta').value), reason = m.body.querySelector('#uc-reason').value.trim() || '管理员调整'
        try { await api('/api/users/' + encodeURIComponent(b.dataset.credit) + '/credits', { method: 'POST', body: { delta, reason } }); m.close(); toast('已调整'); refresh() } catch (e) { toast(e.message) }
      }
    })
    $('#us-list').querySelectorAll('[data-ledger]').forEach((b) => b.onclick = async () => {
      let rows2 = []
      try { const r2 = await api('/api/users/' + encodeURIComponent(b.dataset.ledger) + '/credits'); rows2 = r2.data || [] } catch { /* ignore */ }
      openModal('积分流水 · ' + b.dataset.ledger, rows2.length ? `<table><thead><tr><th>时间</th><th>变动</th><th>余额</th><th>原因</th><th>操作人</th></tr></thead><tbody>${rows2.map((x) => `<tr><td>${esc(String(x.created_at || '').replace('T', ' ').slice(0, 19))}</td><td>${x.delta >= 0 ? '+' : ''}${esc(x.delta)}</td><td>${esc(x.balance_after)}</td><td>${esc(x.reason || '')}</td><td>${esc(x.actor || '')}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无流水</div>', { width: '760px' })
    })
    $('#us-list').querySelectorAll('[data-edit-email]').forEach((b) => b.onclick = async () => {
      promptDialog('修改邮箱（留空清除）', b.dataset.email || '', async (v) => {
        try { await api('/api/users/' + encodeURIComponent(b.dataset.editEmail), { method: 'PATCH', body: { email: String(v).trim() } }); toast('邮箱已更新'); refresh() } catch (e) { toast(e.message) }
      })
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
  main.innerHTML = `<div class="sub">不同角色看到不同级别的文档</div><div class="row"><div id="wk-list" style="min-width:180px"></div><div class="card" style="flex:1"><div id="wk-body"></div></div></div>`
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
  main.innerHTML = `<div class="sub">${esc(info.tagline || '')} · 支持协议：${esc((info.protocols || []).join(', '))}</div>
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
      <div class="row" style="justify-content:space-between;align-items:center">
        <div><h2 style="margin:0">虚拟 Key（调用凭证）</h2>
          <div class="muted" style="margin-top:4px">secret 只在生成时显示一次；调用时填 <code>Authorization: Bearer cp_...</code>。单个/批量删除、过期、额度、IP 白名单与限流请在独立页面管理。</div></div>
        <button class="btn primary" id="ak-goto">前往 API Key 管理 →</button>
      </div>
      <div id="ak-list" style="margin-top:10px"></div>
    </div>`
  const renderKeys = async () => {
    try {
      const r = await api('/api/platform/virtual-keys')
      const rows = r.data || []
      const st = { page: 1, size: 15 }
      const draw = () => {
        const page = slicePage(rows, st)
        $('#ak-list').innerHTML = rows.length ? `<table><thead><tr><th>名称</th><th>前缀</th><th>归属</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead><tbody>${page.map((k) => `<tr>
          <td>${esc(k.name)}</td><td><code>${esc(k.prefix)}…</code></td><td>${esc(k.owner || '-')}</td>
          <td>${k.enabled && !k.revokedAt ? '<span class="badge ok">可用</span>' : '<span class="badge">已停用</span>'}</td>
          <td>${esc(String(k.createdAt || '').replace('T', ' ').slice(0, 19))}</td>
          <td><button class="btn danger" data-ak-del="${esc(k.id)}">删除</button></td></tr>`).join('')}</tbody></table>${pagerHtml(st, rows.length)}` : '<div class="muted">还没有虚拟 Key</div>'
        bindPager($('#ak-list'), st, draw)
        $('#ak-list').querySelectorAll('[data-ak-del]').forEach((b) => b.onclick = () => confirmDialog('删除虚拟 Key ' + b.dataset.akDel + '？', async () => {
          try { await api('/api/platform/virtual-keys/' + encodeURIComponent(b.dataset.akDel), { method: 'PATCH', body: { enabled: false, revoke: true } }); toast('已删除'); renderKeys() } catch (e) { toast(e.message) }
        }))
      }
      draw()
    } catch (e) { $('#ak-list').innerHTML = `<div class="muted">读取失败：${esc(e.message)}</div>` }
  }
  $('#ak-goto').onclick = () => openPage('vkeys')
  await renderKeys()
})

// ---------------- DSH 兼容插件管理器 ----------------
addPage('dsh-plugins', 'DSH 插件管理', async (main) => {
  main.innerHTML = `<div class="sub">上游 = DSH 官方插件市场（全量插件，按市场分类展示，可搜索）；已装列表来自内嵌 DSH profile；<code>@deepseek-ai/dsh-base</code> 是系统核心，不可停用/卸载</div>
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
      confirmDialog(`卸载 ${b.dataset.dsRemove}？`, async () => {
        try { await api('/api/dsh-host/plugins/remove', { method: 'POST', body: { name: b.dataset.dsRemove } }); toast('已卸载'); loadView() } catch (e) { toast(e.message) }
      })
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

// ---------------- 插件配置（DSH 插件）：居中大弹窗 + 搜索 + 固定到左侧导航 ----------------
// ---------------- Cordis settings schema 解析（DSH Web 协议：{uid, refs}） ----------------
function resolveCordisNode(schema, uid, depth = 0) {
  if (!schema || !schema.refs || depth > 12) return null
  const node = schema.refs[String(uid)]
  if (!node) return null
  const meta = node.meta || {}
  const out = { type: node.type, meta, uid: String(uid) }
  if (node.type === 'const') out.value = node.value
  if (node.type === 'object' && node.dict) {
    out.fields = Object.entries(node.dict).map(([k, v]) => ({ key: k, ...(resolveCordisNode(schema, v, depth + 1) || { type: 'any', meta: {} }) }))
  }
  if (node.type === 'dict') {
    out.sKey = resolveCordisNode(schema, node.sKey, depth + 1)
    out.inner = resolveCordisNode(schema, node.inner, depth + 1)
  }
  if (node.type === 'array') out.inner = resolveCordisNode(schema, node.list, depth + 1)
  if (node.type === 'union' && Array.isArray(node.list)) out.options = node.list.map((v) => resolveCordisNode(schema, v, depth + 1)).filter(Boolean)
  return out
}
function cordisControl(spec, value, keyPath) {
  const t = spec?.type || 'string'
  const meta = spec?.meta || {}
  const id = 'cfg-' + keyPath.replace(/[^a-zA-Z0-9]/g, '_')
  const desc = meta.description ? `<div class="muted" style="margin-top:3px;white-space:pre-wrap;font-size:11.5px">${esc(meta.description)}</div>` : ''
  let ctrl = ''
  if (t === 'boolean') ctrl = `<input type="checkbox" data-cfgpath="${esc(keyPath)}" data-cfgtype="boolean" ${value ? 'checked' : ''}>`
  else if (t === 'number') ctrl = `<input type="number" data-cfgpath="${esc(keyPath)}" data-cfgtype="number" value="${esc(value ?? meta.default ?? 0)}" style="width:100%">`
  else if (t === 'union' || t === 'const') {
    const opts = (spec.options && spec.options.length ? spec.options : [{ type: 'const', value }]).map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(value) ? 'selected' : ''}>${esc(o.value)}</option>`).join('')
    ctrl = `<select data-cfgpath="${esc(keyPath)}" data-cfgtype="${t === 'const' ? 'const' : 'union'}" style="width:100%">${opts}</select>`
  } else if (t === 'object' || t === 'dict' || t === 'array') ctrl = `<textarea data-cfgpath="${esc(keyPath)}" data-cfgtype="json" rows="4" style="width:100%">${esc(JSON.stringify(value ?? meta.default ?? {}, null, 2))}</textarea>`
  else ctrl = `<input type="text" data-cfgpath="${esc(keyPath)}" data-cfgtype="string" value="${esc(value ?? meta.default ?? '')}" style="width:100%">`
  return `<div class="card" style="margin-bottom:8px;padding:9px 12px"><div class="row" style="justify-content:space-between;align-items:flex-start;gap:10px">
    <div style="min-width:0;flex:1"><div style="font-weight:600">${esc(meta.title || keyPath)} <code class="muted" style="font-weight:400">${esc(keyPath)}</code> <span class="badge">${esc(t)}</span></div>${desc}</div>
    <div style="flex:0 0 38%;min-width:180px">${ctrl}</div></div></div>`
}
const CFG_CATEGORY = (key) => {
  if (/^(accounts|regions|sidebarPanel|pool|autoCheckin|creditLedger|creditPosition)/i.test(key)) return '账号'
  if (/^(cliBridge|deviceSdk|deviceToken|webSearch|trustedHosts)/i.test(key)) return 'SDK'
  if (/^(advanced|debug|experimental|perturbation|wireProfile|globalCatalogMode|extraInjectedPrefixes|dropForeign|keepPromptLast|sessionTitle|channelRejectContinue|usageIdentity|stableConversationId|sessionConversationId)/i.test(key)) return '高级'
  return '常用'
}

// ---------------- 插件配置弹窗（对齐 DSH Web 卡片，支持 Cordis {uid,refs} 协议） ----------------
// ---------------- 插件配置弹窗（DSH Web 原生协议：/plugins/<ns>/usage + 全部原生动作） ----------------
async function openPluginConfig(name) {
  document.querySelectorAll('.modal-mask').forEach((n) => n.remove())
  const mask = el(`<div class="modal-mask" data-plugin-modal>
    <div class="modal-box" style="width:1160px;max-width:96vw">
      <div class="modal-head">
        <div><h2 id="pm-title">${esc(name)}</h2><div class="muted" id="pm-sub"></div></div>
        <button class="btn" data-close>关闭</button>
      </div>
      <div id="pm-tabs" class="modal-tabs" style="padding:8px 20px 0;margin:0;border-bottom:1px solid var(--line)"></div>
      <div class="modal-body" id="pm-body"><span class="muted">加载插件详情…</span></div>
      <div class="modal-foot" id="pm-foot">
        <label class="row" style="gap:6px;cursor:pointer"><input type="checkbox" id="pm-pin"> <span class="muted">固定到左侧导航</span></label>
        <div class="row"><button class="btn primary" id="pm-save">保存修改</button><button class="btn" id="pm-reload">重新加载</button><span class="muted" id="pm-msg"></span></div>
      </div>
    </div></div>`)
  document.body.appendChild(mask)
  const close = () => { mask.remove(); document.removeEventListener('keydown', onKey) }
  const onKey = (e) => { if (e.key === 'Escape') close() }
  mask.addEventListener('click', (e) => { if (e.target === mask) close() })
  mask.querySelector('[data-close]').onclick = close
  document.addEventListener('keydown', onKey)
  const body = mask.querySelector('#pm-body'), tabsEl = mask.querySelector('#pm-tabs'), msgEl = mask.querySelector('#pm-msg')
  const isWb = name === 'dsh-connect-workbuddy', isTrae = name === 'dsh-connect-trae'
  const pluginPath = (p, q = '') => `/plugins/${name}/${p}${q}`
  let detail = null, cfg = null, val = {}, rootSpec = null, usage = null, region = 'cn'
  let tab = 'account', patch = {}, dirty = false
  const markDirty = () => { dirty = true; msgEl.textContent = '有未保存的修改' }
  const req = async (path, method = 'GET', bodyData = undefined) => {
    const r = await api(path, { method, body: bodyData })
    return r
  }
  const setField = (path, v) => {
    const parts = path.split('.'); let cur = patch
    for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]] = cur[parts[i]] || {}
    cur[parts[parts.length - 1]] = v; dirty = true
  }
  const readPath = (path) => {
    const parts = path.split('.')
    let cur = patch
    for (const k of parts) { if (cur === undefined || cur === null || !(k in cur)) { cur = undefined; break } cur = cur[k] }
    if (cur !== undefined) return cur
    cur = val
    for (const k of parts) { if (cur === undefined || cur === null) return undefined; cur = cur[k] }
    return cur
  }
  const loadUsage = async () => {
    try { usage = await req(pluginPath('usage', `?region=${region}`)) } catch { usage = null }
  }
  try {
    const [d] = await Promise.all([api('/api/dsh-host/plugin-detail?name=' + encodeURIComponent(name)), loadUsage()])
    detail = d; cfg = detail.config || null; val = cfg?.value || {}
    rootSpec = cfg?.schema?.uid ? resolveCordisNode(cfg.schema, cfg.schema.uid) : null
  } catch (e) { body.innerHTML = `<div class="muted">读取插件详情失败：${esc(e.message)}</div>`; return }
  mask.querySelector('#pm-title').textContent = name
  mask.querySelector('#pm-sub').textContent = [detail.version ? 'v' + detail.version : '', detail.description || ''].filter(Boolean).join(' · ')
  const pin = mask.querySelector('#pm-pin')
  if ('sidebarPanel' in val) pin.checked = val.sidebarPanel === true
  else { pin.disabled = true; pin.parentElement.querySelector('span').textContent = '固定到左侧导航（该插件不支持）' }
  const TABS = (isWb || isTrae)
    ? [{ id: 'account', label: '账号' }, { id: 'model', label: '模型' }, { id: 'ability', label: '能力' }, { id: 'diag', label: '诊断' }, { id: 'sdk', label: 'SDK' }]
    : [{ id: 'ability', label: '配置' }, { id: 'diag', label: '诊断' }]
  const action = async (path, payload = {}, label = '') => {
    try {
      const r = await req(pluginPath(path), 'POST', payload)
      toast(label + '完成'); msgEl.textContent = label + '完成'
      await loadUsage(); draw()
      return r
    } catch (e) { toast(label + '失败：' + e.message); msgEl.textContent = label + '失败：' + e.message; return null }
  }

  function draw() {
    tabsEl.innerHTML = TABS.map((t) => `<button class="${t.id === tab ? 'on' : ''}" data-pmtab="${t.id}">${esc(t.label)}</button>`).join('')
    tabsEl.querySelectorAll('[data-pmtab]').forEach((b) => b.onclick = () => { tab = b.dataset.pmtab; draw() })
    if (tab === 'account') drawAccount()
    else if (tab === 'model') drawModel()
    else if (tab === 'diag') drawDiag()
    else drawAbility(tab === 'sdk' ? 'SDK' : null)
  }

  function drawAccount() {
    if (!usage) { body.innerHTML = `<div class="muted">usage 不可用，请点「重新加载」</div>`; return }
    const accounts = usage.accounts || [], pool = usage.pool || {}
    const isWbCn = isWb && region === 'cn'
    const rows = accounts.map((a, i) => `<tr>
      <td><code>${esc(a.id || '')}</code></td>
      <td>${esc(a.accountName || a.name || '')}</td>
      <td>${esc(a.edition || a.domain || '')}</td>
      <td>${a.tokenExpiresAtMs ? new Date(a.tokenExpiresAtMs).toLocaleString() : '—'}</td>
      <td>${a.selected || a.current ? '<span class="badge ok">当前</span>' : '<span class="badge">_member_</span>'}</td>
      <td><button class="btn" data-acct-use="${i}">设为当前</button> ${isWbCn ? `<button class="btn" data-acct-alias="${i}">别名</button>` : ''} <button class="btn danger" data-acct-del="${i}">删除</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">无账号</td></tr>'
    const poolToggles = isWb
      ? [['enabled','启用账号池'],['autoWaitForReset','自动等待限流重置'],['cascadeGuard','级联保护'],['autoCheckin','每日自动签到'],['refreshCredentials','自动刷新即将过期凭据'],['growthRedeem','自动兑换成长奖励']]
      : [['enabled','启用账号池'],['autoSelect','自动挑号'],['autoCheckin','每日自动签到'],['perAccountCheckinDevice','为每个账号使用独立的签到设备号'],['deleteSupported','允许删除']]
    body.innerHTML = `<div class="row" style="margin-bottom:8px;gap:10px">
        <label>区域 <select id="pm-region"><option value="cn" ${region === 'cn' ? 'selected' : ''}>国内版（cn）</option><option value="global" ${region === 'global' ? 'selected' : ''}>国际版（global）</option></select></label>
        <button class="btn primary" id="pm-login">扫码 / 手机号登录</button>
        <button class="btn" id="pm-refresh-accounts">刷新账号</button>
        <button class="btn" id="pm-checkin">签到领积分</button>
        <button class="btn" id="pm-export">导出账号</button>
        <button class="btn" id="pm-import">导入账号</button>
        <button class="btn" id="pm-test-pool">测试账号池</button>
      </div>
      <div class="card" style="margin-bottom:10px"><h3 style="margin:0 0 8px">账号池开关</h3>
        <div class="row" style="gap:14px;flex-wrap:wrap">${poolToggles.map(([k, label]) => `<label class="row" style="gap:6px"><input type="checkbox" data-pool="${k}" ${pool[k] ? 'checked' : ''}> ${label}</label>`).join('')}</div></div>
      <div class="card"><h3 style="margin:0 0 8px">账号列表（${accounts.length}）</h3>
        <table><thead><tr><th>ID</th><th>昵称</th><th>版本/域名</th><th>令牌到期</th><th>状态</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div>`
    body.querySelector('#pm-region').onchange = async (e) => { region = e.target.value; await loadUsage(); draw() }
    body.querySelector('#pm-login').onclick = async () => {
      if (isTrae) {
        let r
        try { r = await api('/api/dsh-host/trae-oauth/start', { method: 'POST', body: { region } }) }
        catch (e) { toast('发起登录失败：' + e.message); return }
        const m = openModal('Trae 扫码 / 手机号登录', `<div class="muted" style="margin-bottom:8px">打开下方链接完成 Trae 授权，登录后把浏览器地址栏整条回调链接粘贴到下方，点「提交授权码」。</div>
          <div style="word-break:break-all;padding:8px;background:var(--line-soft);border-radius:6px"><a href="${esc(r.verificationUri)}" target="_blank">${esc(r.verificationUri)}</a></div>
          <div class="field" style="margin-top:10px"><label>回调链接（含 authCodeInfo）</label><textarea id="tr-cb" rows="3" style="width:100%" placeholder="http://127.0.0.1:1/authorize?..."></textarea></div>
          <div class="row" style="margin-top:10px;justify-content:flex-end"><button class="btn" data-c>取消</button><button class="btn primary" data-ok>提交授权码</button></div>`, { width: '680px' })
        m.body.querySelector('[data-c]').onclick = m.close
        m.body.querySelector('[data-ok]').onclick = async () => {
          const cb = m.body.querySelector('#tr-cb').value.trim()
          if (!cb) { toast('请粘贴回调链接'); return }
          try {
            const p = await api('/api/dsh-host/trae-oauth/poll', { method: 'POST', body: { loginId: r.loginId, callbackUrl: cb } })
            if (p.state === 'done') { m.close(); toast('授权成功：' + (p.account.accountName || p.account.userId)); await loadUsage(); draw() }
            else toast('授权失败：' + (p.error || '未知'))
          } catch (e) { toast('授权失败：' + e.message) }
        }
        return
      }
      const r = await action('oauth?action=start&region=' + region, {}, '发起登录')
      if (r && r.verificationUri) {
        const m = openModal('扫码 / 手机号登录', `<div class="muted" style="margin-bottom:8px">请在浏览器打开下方链接完成登录（或扫码）。登录成功后点「已完成登录」。</div>
          <div style="word-break:break-all;padding:8px;background:var(--line-soft);border-radius:6px"><a href="${esc(r.verificationUri)}" target="_blank">${esc(r.verificationUri)}</a></div>
          <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-c>取消</button><button class="btn primary" data-ok>已完成登录</button></div>`, { width: '640px' })
        m.body.querySelector('[data-c]').onclick = m.close
        m.body.querySelector('[data-ok]').onclick = async () => {
          const p = await action('oauth?action=poll&region=' + region, { loginId: r.loginId }, '登录确认')
          if (p && (p.state === 'done' || p.ok)) m.close()
          else toast('尚未完成登录，请稍后重试')
        }
      }
    }
    body.querySelector('#pm-refresh-accounts').onclick = () => action('accounts/refresh?region=' + region, {}, '刷新账号')
    body.querySelector('#pm-checkin').onclick = () => action('checkin?region=' + region, {}, '签到')
    body.querySelector('#pm-test-pool').onclick = () => action('pool?action=test&region=' + region, {}, '测试账号池')
    body.querySelector('#pm-export').onclick = async () => {
      const r = await action('transfer?action=export&region=' + region, { accountIds: accounts.map((a) => a.id) }, '导出账号')
      if (r) { const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${name}-${region}-accounts.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000) }
    }
    body.querySelector('#pm-import').onclick = () => {
      const m = openModal('导入账号', `<div class="muted" style="margin-bottom:8px">粘贴插件导出的 JSON（账号凭据），导入前会先预览。</div>
        <textarea id="pm-imp-text" rows="8" style="width:100%"></textarea>
        <div class="row" style="margin-top:10px;justify-content:flex-end"><button class="btn" data-c>取消</button><button class="btn primary" data-ok>预览并导入</button></div>`, { width: '640px' })
      m.body.querySelector('[data-c]').onclick = m.close
      m.body.querySelector('[data-ok]').onclick = async () => {
        try { const parsed = JSON.parse(m.body.querySelector('#pm-imp-text').value); const r = await action('transfer?action=import&region=' + region, parsed, '导入账号'); if (r) m.close() } catch (e) { toast('JSON 格式错误：' + e.message) }
      }
    }
    body.querySelectorAll('[data-pool]').forEach((inp) => inp.onchange = () => setField(`regions.${region}.pool.${inp.dataset.pool}`, inp.checked === true))
    // 能力开关（DSH Web 语义：点一下立即生效，无保存按钮）—— 即时写 settings 并持久化
    const capToggles = [['showPointsInMainUi','在输入框工具栏显示积分读数'],['cacheUsageBackfill','缓存用量回填'],['sidebarPanel','在侧边栏显示 Trae']]
    if (isTrae) {
      body.insertAdjacentHTML('afterbegin', `<div class="card" style="margin-bottom:10px"><h3 style="margin:0 0 8px">能力开关（点击立即生效）</h3>
        <div class="row" style="gap:14px;flex-wrap:wrap">${capToggles.map(([k,label]) => `<label class="row" style="gap:6px"><input type="checkbox" data-cap="${k}" ${val[k] ? 'checked' : ''}> ${label}</label>`).join('')}</div>
        <div class="row" style="gap:14px;margin-top:8px;flex-wrap:wrap">
          <label>自动刷新 <select id="cap-poll">${[1,5,10,30,60].map((n) => `<option value="${n}" ${Number(val.refreshIntervalMinutes ?? 5) === n ? 'selected' : ''}>${n} 分钟</option>`).join('')}</select></label>
        </div></div>`)
      body.querySelectorAll('[data-cap]').forEach((inp) => inp.onchange = async () => {
        try { await api('/api/dsh-host/config', { method: 'POST', body: { ns: name, patch: { [inp.dataset.cap]: inp.checked === true } } }); val[inp.dataset.cap] = inp.checked === true; toast('已生效') } catch (e) { toast(e.message); inp.checked = !inp.checked }
      })
      const posSel = body.querySelector('#cap-pos')
    if (posSel) posSel.onchange = async () => {
      try { await api('/api/dsh-host/config', { method: 'POST', body: capWrite('creditPosition', posSel.value) }); val.creditPosition = posSel.value; toast('已生效') } catch (e) { toast(e.message) }
    }
    const pollSel = body.querySelector('#cap-poll')
      if (pollSel) pollSel.onchange = async () => {
        try { await api('/api/dsh-host/config', { method: 'POST', body: { ns: name, patch: { refreshIntervalMinutes: Number(pollSel.value) } } }); val.refreshIntervalMinutes = Number(pollSel.value); toast('已生效') } catch (e) { toast(e.message) }
      }
    }
    body.querySelectorAll('[data-acct-del]').forEach((b) => b.onclick = () => {
      const a = accounts[Number(b.dataset.acctDel)]
      confirmDialog(`删除账号 ${a.accountName || a.id}？`, () => action(`pool?action=${isWb ? 'remove' : 'delete'}&accountId=${encodeURIComponent(a.id)}&region=${region}`, {}, '删除账号'))
    })
    body.querySelectorAll('[data-acct-use]').forEach((b) => b.onclick = () => {
      const a = accounts[Number(b.dataset.acctUse)]
      action(pluginPath('session-account', `?region=${region}`), { accountId: a.id }, '切换当前账号')
    })
    body.querySelectorAll('[data-acct-alias]').forEach((b) => b.onclick = () => {
      const a = accounts[Number(b.dataset.acctAlias)]
      promptDialog('账号别名', a.accountName || '', async (v) => action('account-alias?region=' + region, { accountId: a.id, alias: v }, '设置别名'))
    })
  }

  const ctxTiers = (m) => {
    const max = Number(m.maxContextWindow || m.contextWindow || 0)
    const dev = Number(m.contextWindow || 0)
    const tiers = new Set([dev, max, 32768, 65536, 131072, 200000, 262144, 400000, 1000000])
    return [...tiers].filter((v) => v > 0 && v <= (max || v)).sort((a, b) => a - b).map((v) => [v >= 1000 ? (v / 1000) + 'K' : String(v), v])
  }
  function drawModel() {
    if (!usage) { body.innerHTML = `<div class="muted">usage 不可用</div>`; return }
    const cat = usage.models || [], st = { page: 1, size: 15, q: '' }
    const render = () => {
      const q = st.q.toLowerCase()
      const filtered = cat.filter((m) => !q || String(m.id).toLowerCase().includes(q) || String(m.name || '').toLowerCase().includes(q))
      const page = slicePage(filtered, st)
      const box = body.querySelector('#pm-model-box'); if (!box) return
      box.innerHTML = `<div class="row" style="margin-bottom:8px;gap:10px;flex-wrap:wrap">
          <input id="pm-model-q" placeholder="搜索模型 ID / 名称" value="${esc(st.q)}" style="width:220px">
          <button class="btn primary" id="pm-refresh-models">刷新模型目录</button>
          <button class="btn" id="pm-refresh-mult">刷新倍率</button>
          <label class="row" style="gap:6px"><input type="checkbox" id="pm-auto-mult" ${usage.autoRefreshMultipliers ? 'checked' : ''}> 自动刷新倍率</label>
          <select id="pm-mult-hours">${[1,3,6,12,24].map((h) => `<option value="${h}" ${Number(usage.multiplierRefreshHours || 6) === h ? 'selected' : ''}>每 ${h} 小时</option>`).join('')}</select>
          <span class="muted">共 ${cat.length} 个模型 · 免费 ${cat.filter((m) => Number(m.creditMultiplier) === 0).length} 个 · 图片 ${(usage.imageModelIds || []).length} 个</span>
        </div>
        <table><thead><tr><th>模型 ID</th><th>名称</th><th>倍率</th><th>上下文</th><th>启用</th><th>图片/视觉</th></tr></thead><tbody>${page.map((m, i) => {
          const idx = (st.page - 1) * st.size + i
          const mult = m.creditMultiplier === undefined ? (m.pricing ? JSON.stringify(m.pricing).slice(0, 40) : '—') : Number(m.creditMultiplier) === 0 ? '<span class="badge ok">免费 0</span>' : 'x' + m.creditMultiplier
          const enabled = (usage.enabledModelIds || []).length === 0 || usage.enabledModelIds.includes(m.id)
          // 图片能力默认跟随上游 multimodal（imageModelIds 未显式配置时按上游声明展示）
          const imageExplicit = (usage.imageModelIds || []).length > 0
          const upstreamImg = m.multimodal ?? m.supportsImages ?? false
          const image = imageExplicit ? usage.imageModelIds.includes(m.id) : !!upstreamImg
          const imgBadge = upstreamImg ? '<span class="badge ok">上游支持</span>' : '<span class="badge">上游不支持</span>'
          return `<tr><td><code>${esc(m.id)}</code></td><td>${esc(String(m.name || '').slice(0, 60))}</td><td>${mult}</td><td><select class="ctx-select" data-ctx-model="${esc(m.id)}">${ctxTiers(m).map(([label, v]) => `<option value="${v}" ${Number(m.contextWindow) === v ? 'selected' : ''}>${label}</option>`).join('')}</select></td>
            <td><input type="checkbox" data-model-idx="${idx}" data-model-flag="enabled" ${enabled ? 'checked' : ''}></td>
            <td>${imgBadge}<input type="checkbox" data-model-idx="${idx}" data-model-flag="image" ${image ? 'checked' : ''} ${m.multimodal ? '' : 'disabled title="上游不支持图片输入"'}></td></tr>`
        }).join('') || '<tr><td colspan="6" class="muted">无模型</td></tr>'}</tbody></table>${pagerHtml(st, filtered.length)}`
      bindPager(box, st, render)
      box.querySelectorAll('.ctx-select').forEach((sel) => sel.onchange = () => {
        setField(`regions.${region}.contextBudgets`, { ...((val.regions?.[region] || {}).contextBudgets || {}), [sel.dataset.ctxModel]: Number(sel.value) })
        markDirty()
      })
      const qEl = box.querySelector('#pm-model-q'); qEl.oninput = (e) => { st.q = e.target.value; st.page = 1; render(); const n = box.querySelector('#pm-model-q'); n.focus(); try { n.setSelectionRange(st.q.length, st.q.length) } catch {} }
      box.querySelector('#pm-refresh-models').onclick = async () => {
        if (isTrae) {
          try {
            const r = await api('/api/dsh-host/trae-discover', { method: 'POST', body: { region } })
            toast('已从上游刷新 ' + r.count + ' 个真实模型（含真实上下文与倍率）')
            await loadUsage(); draw()
          } catch (e) { toast('刷新模型目录失败：' + e.message) }
          return
        }
        action('models/refresh?region=' + region, {}, '刷新模型目录')
      }
      box.querySelector('#pm-refresh-mult').onclick = () => action('models/multipliers?region=' + region, {}, '刷新倍率')
      box.querySelector('#pm-auto-mult').onchange = (e) => { setField(`regions.${region}.autoRefreshMultipliers`, e.target.checked); markDirty() }
      box.querySelector('#pm-mult-hours').onchange = (e) => { setField(`regions.${region}.multiplierRefreshHours`, Number(e.target.value)); markDirty() }
      box.querySelectorAll('.ctx-select').forEach((sel) => sel.onchange = () => {
        const m = cat.find((x) => x.id === sel.dataset.ctxModel); if (!m) return
        setField(`regions.${region}.contextBudgets`, { ...(val.regions?.[region]?.contextBudgets || {}), [m.id]: Number(sel.value) })
        markDirty()
      })
      box.querySelectorAll('[data-model-idx]').forEach((inp) => inp.onchange = () => {
        const m = filtered[(st.page - 1) * st.size + Number(inp.dataset.modelIdx)]; if (!m) return
        const key = inp.dataset.modelFlag === 'enabled' ? 'enabledModelIds' : 'imageModelIds'
        const list = (readPath(`regions.${region}.${key}`) || []).slice()
        const pos = list.indexOf(m.id)
        if (inp.checked && pos < 0) list.push(m.id); else if (!inp.checked && pos >= 0) list.splice(pos, 1)
        setField(`regions.${region}.${key}`, list); markDirty()
      })
    }
    body.innerHTML = `<div id="pm-model-box"></div>`; render()
  }

  function drawAbility(catOnly) {
    if (!cfg) {
      body.innerHTML = `<div class="card"><h3 style="margin:0 0 6px">${esc(name)} · 配置说明</h3>
        <div class="muted">该插件未注册 Cordis settings 命名空间（<code>settings.describe()</code> 无对应条目），内嵌运行时没有可编辑的配置节。如需查看该插件的 Web 卡片，请使用完整 DSH Web 界面。</div></div>`
      return
    }
    const capRows = isTrae
      ? [['showPointsInMainUi','在输入框工具栏显示积分读数'],['cacheUsageBackfill','缓存用量回填']]
      : [['imageToolEnabled','图片生成工具（调用会扣积分）'],['videoToolEnabled','视频生成工具'],['compactComposer','紧凑输入框'],['creditLedger','积分账本面板'],['showCreditsInMainUi','输入框显示积分']]
    const capBlock = `<div class="card" style="margin-bottom:10px"><h3 style="margin:0 0 8px">能力开关（点击立即生效，对齐 DSH Web）</h3>
      <div class="row" style="gap:14px;flex-wrap:wrap">${capRows.map(([k, label]) => `<label class="row" style="gap:6px"><input type="checkbox" data-cap="${k}" ${val[k] ? 'checked' : ''}> ${label}</label>`).join('')}</div>
      <div class="row" style="gap:14px;margin-top:8px;flex-wrap:wrap">
        ${isTrae ? `<label>自动刷新 <select id="cap-poll">${[1, 5, 10, 30, 60].map((n) => `<option value="${n}" ${Number(val.refreshIntervalMinutes ?? 5) === n ? 'selected' : ''}>${n} 分钟</option>`).join('')}</select></label>
        <label class="row" style="gap:6px"><input type="checkbox" data-cap="sidebarPanel" ${val.sidebarPanel ? 'checked' : ''}> 在侧边栏显示 Trae</label>` : `<label>积分显示位置 <select id="cap-pos">${[['composer','输入框'],['sidebar','侧栏']].map(([v, t]) => `<option value="${v}" ${(val.creditPosition || 'composer') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`}
      </div></div>`
    const fields = (rootSpec?.fields || []).filter((f) => f.key !== 'sidebarPanel' && !/^(accounts|regions)$/.test(f.key))
    const q = abilityFilter.trim().toLowerCase()
    const list = fields.filter((f) => (!catOnly || CFG_CATEGORY(f.key) === catOnly) &&
      (!q || f.key.toLowerCase().includes(q) || String(f.meta?.title || '').toLowerCase().includes(q) || String(f.meta?.description || '').toLowerCase().includes(q)))
    const cats = hasNative ? ['常用', '高级', 'SDK'] : ['账号', '常用', '高级', 'SDK']
    body.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:8px">
        <div class="row" style="gap:6px">${cats.map((c) => `<button class="btn ${catOnly === c ? 'primary' : ''}" data-pmcat="${c}">${c}</button>`).join('')}
        <span class="muted">共 ${list.length} 项 · Cordis uid=${cfg.schema?.uid || '—'} refs=${Object.keys(cfg.schema?.refs || {}).length}</span></div>
        <input id="pm-cfg-filter" placeholder="搜索配置项…" value="${esc(abilityFilter)}" style="width:220px"></div>
      ${catOnly === null || catOnly === '常用' ? capBlock : ''}
      <div>${list.map((f) => cordisControl(f, readPath(f.key), f.key)).join('') || '<div class="muted">没有匹配的配置项</div>'}</div>`
    // WB 的能力开关位于 regions.<region> 级；Trae 在顶层
    const capWrite = (k, v) => isWb
      ? { ns: name, patch: { regions: { [region]: { [k]: v } } } }
      : { ns: name, patch: { [k]: v } }
    body.querySelectorAll('[data-cap]').forEach((inp) => inp.onchange = async () => {
      try { await api('/api/dsh-host/config', { method: 'POST', body: capWrite(inp.dataset.cap, inp.checked === true) }); val[inp.dataset.cap] = inp.checked === true; toast('已生效') } catch (e) { toast(e.message); inp.checked = !inp.checked }
    })
    const pollSel = body.querySelector('#cap-poll')
    if (pollSel) pollSel.onchange = async () => {
      try { await api('/api/dsh-host/config', { method: 'POST', body: { ns: name, patch: { refreshIntervalMinutes: Number(pollSel.value) } } }); val.refreshIntervalMinutes = Number(pollSel.value); toast('已生效') } catch (e) { toast(e.message) }
    }
    body.querySelectorAll('[data-pmcat]').forEach((b) => b.onclick = () => { catOnly = b.dataset.pmcat; drawAbility(catOnly) })
    const apply = () => {
      body.querySelectorAll('[data-cfgpath]').forEach((inp) => {
        const path = inp.dataset.cfgpath, t = inp.dataset.cfgtype
        let v = t === 'boolean' ? inp.checked === true : t === 'number' ? Number(inp.value) : t === 'json' ? (() => { try { return JSON.parse(inp.value || '{}') } catch { toast(`配置项 ${path} JSON 错误`); return undefined } })() : inp.value
        if (v !== undefined) setField(path, v)
      })
      markDirty()
    }
    body.querySelectorAll('[data-cfgpath]').forEach((inp) => inp.oninput = inp.onchange = apply)
    const flt = body.querySelector('#pm-cfg-filter')
    flt.oninput = () => { apply(); abilityFilter = flt.value; drawAbility(catOnly); const n = body.querySelector('#pm-cfg-filter'); n.focus(); try { n.setSelectionRange(n.value.length, n.value.length) } catch {} }
  }
  let abilityFilter = '', hasNative = isWb || isTrae

  function drawDiag() {
    const acc = usage?.accounts || []
    body.innerHTML = `<div class="card" style="margin-bottom:10px"><h3 style="margin:0 0 6px">运行时诊断</h3>
      <div class="row" style="gap:8px"><span class="badge">${esc(name)}</span><span class="badge">${esc(detail.version || '')}</span><span class="badge">账号 ${acc.length}</span><span class="badge">模型 ${(usage?.models || []).length}</span><span class="badge">Cordis ${cfg?.schema?.uid || '无'}</span></div>
      <div class="muted" style="margin-top:8px">插件原生 Web 路由已通过内嵌 webServer 适配层挂载到 <code>/plugins/${esc(name)}/*</code>；shim 异常见 <code>data/dsh-host/dsh-runtime.log</code>。</div></div>
      <div class="card"><h3 style="margin:0 0 6px">账号池状态</h3><pre style="white-space:pre-wrap;font-size:11.5px;margin:0">${esc(JSON.stringify(usage?.pool || {}, null, 2).slice(0, 2000))}</pre></div>`
  }

  const save = async () => {
    if (!cfg) { toast('该插件无配置节'); return }
    if (!dirty) { toast('没有改动'); return }
    try {
      const r = await api('/api/dsh-host/config', { method: 'POST', body: { ns: cfg.ns, patch, expectedRevision: cfg.revision } })
      toast('配置已保存'); patch = {}; dirty = false; msgEl.textContent = '已保存'
      loadPinnedPlugins(); return openPluginConfig(name)
    } catch (e) { toast('保存失败：' + e.message); msgEl.textContent = '保存失败：' + e.message }
  }
  mask.querySelector('#pm-save').onclick = save
  mask.querySelector('#pm-reload').onclick = () => { mask.remove(); document.removeEventListener('keydown', onKey); openPluginConfig(name) }
  pin.onchange = async () => {
    try {
      await api('/api/dsh-host/config', { method: 'POST', body: { ns: cfg.ns, patch: { sidebarPanel: pin.checked === true } } })
      val.sidebarPanel = pin.checked === true; toast(pin.checked ? '已固定到左侧导航' : '已取消固定'); loadPinnedPlugins()
    } catch (e) { pin.checked = !pin.checked; toast(e.message) }
  }
  draw()
}

// ---------------- 自研插件配置弹窗（每行「配置」按钮触发，居中大弹窗） ----------------
async function openInhousePluginModal(id, name) {
  const m = openModal((name || id) + ' · 配置', `<div class="muted" style="margin-bottom:8px">插件 ID：<code>${esc(id)}</code></div><div id="ih-modal-body"><span class="muted">加载插件配置界面…</span></div>`, { width: '1120px' })
  const body = m.body.querySelector('#ih-modal-body')
  const state = { unmount: null, url: '' }
  const origClose = m.close
  const cleanup = () => { try { if (typeof state.unmount === 'function') state.unmount() } catch { /* ignore */ } if (state.url) { try { URL.revokeObjectURL(state.url) } catch {} } }
  const close = () => { cleanup(); origClose() }
  m.close = close
  const closeBtn = m.mask.querySelector('[data-modal-close]')
  if (closeBtn) closeBtn.onclick = close
  try {
    const src = await api('/api/inhouse-plugins/' + encodeURIComponent(id) + '/ui.js')
    state.url = URL.createObjectURL(new Blob([String(src)], { type: 'text/javascript' }))
    const mod = await import(/* @vite-ignore */ state.url)
    if (typeof mod.mount !== 'function') throw new Error('插件未提供 mount(root, ctx)')
    const ret = await mod.mount(body, { api, esc, toast, fmt, openModal, el, $ })
    if (ret && typeof ret.unmount === 'function') state.unmount = ret.unmount
  } catch (e) {
    body.innerHTML = `<div class="card"><div style="color:#b91c1c">插件配置界面加载失败：${esc(e.message)}</div>
      <div class="muted" style="margin-top:6px">请确认插件目录含 <code>ui.js</code>，并点击「更新」重装插件。</div></div>`
  }
}

// ---------------- 自研插件管理器 ----------------
addPage('inhouse-plugins', '自研插件管理', async (main) => {
  main.innerHTML = `<div class="sub">上游 = 本仓库 <code>plugins/</code> 自研插件目录 + 远程 GitHub 仓库 <code>plugins/</code>（同源仓库）；与 DSH 兼容插件管理器并行、互不影响</div>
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
      confirmDialog(`卸载自研插件 ${b.dataset.ihRemove}？`, async () => {
        try { await api('/api/inhouse-plugins/remove', { method: 'POST', body: { id: b.dataset.ihRemove } }); toast('已卸载'); loadView() } catch (e) { toast(e.message) }
      })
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
// ---------------- 渠道管理 ----------------
addPage('channels', '渠道管理', async (main) => {
  main.innerHTML = `<div class="sub">渠道 = 上游怎么连（类型 / 地址 / 凭据引用 / 模型 / 分组 / 优先级 / 权重 / 健康状态）；支持搜索、筛选、排序持久化、批量操作、行内编辑与一键抓模型</div>
    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
        <h2 style="margin:0">渠道列表</h2>
        <div class="row"><button class="btn primary" id="ch-new">新建渠道</button><button class="btn" id="ch-import">批量导入</button><button class="btn" id="ch-sync">从 DSH 同步</button><button class="btn" id="ch-refresh">刷新</button></div>
      </div>
      <div class="row" style="gap:8px;margin-bottom:8px;flex-wrap:wrap" id="ch-toolbar">
        <input id="ch-q" placeholder="搜索名称 / ID / 上游 / 模型" style="width:240px">
        <select id="ch-type"><option value="">全部类型</option><option value="dsh_plugin">dsh_plugin</option><option value="openai_compat">openai_compat</option><option value="anthropic_compat">anthropic_compat</option><option value="gemini_compat">gemini_compat</option></select>
        <select id="ch-health"><option value="">全部健康</option><option value="healthy">healthy</option><option value="degraded">degraded</option><option value="unhealthy">unhealthy</option></select>
        <select id="ch-sort"><option value="priority">按优先级</option><option value="name">按名称</option><option value="health">按健康</option></select>
        <button class="btn" id="ch-test-all">测试全部启用</button>
        <span class="muted" id="ch-meta"></span>
        <span style="flex:1"></span>
        <span class="muted" id="ch-bulk-info" style="display:none"></span>
        <button class="btn" id="ch-bulk-enable" style="display:none">批量启用</button>
        <button class="btn" id="ch-bulk-disable" style="display:none">批量停用</button>
        <button class="btn danger" id="ch-bulk-del" style="display:none">批量删除</button>
      </div>
      <div id="ch-list"><span class="muted">加载中…</span></div>
    </div>`
  let pref = loadPref('channels', { page: 1, size: 15, q: '', type: '', health: '', sort: 'priority', order: 'asc' })
  let allRows = [], selected = new Set()
  const savePrefLocal = () => savePref('channels', pref)
  const render = (resp) => {
    const rows = resp.data || [], total = resp.total ?? rows.length
    const page = rows
    $('#ch-q').value = pref.q; $('#ch-type').value = pref.type; $('#ch-health').value = pref.health; $('#ch-sort').value = pref.sort
    $('#ch-meta').textContent = `共 ${total} 条（当前页 ${rows.length}）`
    const hasSel = selected.size > 0
    for (const id of ['ch-bulk-info','ch-bulk-enable','ch-bulk-disable','ch-bulk-del']) $(`#${id}`).style.display = hasSel ? '' : 'none'
    $('#ch-bulk-info').textContent = `已选 ${selected.size} 条`
    $('#ch-list').innerHTML = rows.length ? `<table><thead><tr><th style="width:30px"><input type="checkbox" id="ch-check-all" ${page.length && page.every((c) => selected.has(c.id)) ? 'checked' : ''}></th>
      <th>ID</th><th>名称</th><th>类型</th><th>上游</th><th>模型数</th><th>分组</th><th>优先级</th><th>权重</th><th>启用</th><th>健康</th><th>操作</th></tr></thead><tbody>${page.map((c) => `<tr>
      <td><input type="checkbox" data-ch-sel="${esc(c.id)}" ${selected.has(c.id) ? 'checked' : ''}></td>
      <td><code>${esc(c.id)}</code></td><td>${esc(c.name)}</td><td>${esc(c.type)}</td><td><code>${esc(c.provider_id || c.base_url || '—')}</code></td>
      <td>${(c.models || []).length}</td><td>${esc((c.groups || []).join(', '))}</td>
      <td><input type="number" data-ch-inline="priority" data-id="${esc(c.id)}" value="${Number(c.priority || 100)}" style="width:64px"></td>
      <td><input type="number" step="0.1" data-ch-inline="weight" data-id="${esc(c.id)}" value="${Number(c.weight || 1)}" style="width:56px"></td>
      <td><input type="checkbox" data-ch-inline="enabled" data-id="${esc(c.id)}" ${c.enabled ? 'checked' : ''}></td>
      <td>${c.health?.status === 'healthy' ? '<span class="badge ok">healthy</span>' : (c.health?.status === 'degraded' ? '<span class="badge">degraded</span>' : `<span class="badge">${esc(c.health?.status || 'unknown')}</span>`)}${c.health?.last_error ? `<div class="muted" style="font-size:11px">${esc(String(c.health.last_error).slice(0, 60))}</div>` : ''}</td>
      <td><button class="btn" data-ch-test="${esc(c.id)}">测试</button> <button class="btn" data-ch-edit="${esc(c.id)}">编辑</button> <button class="btn danger" data-ch-del="${esc(c.id)}">删除</button></td></tr>`).join('')}</tbody></table>${pagerHtml({ page: resp.page, size: resp.pageSize }, total)}` : '<div class="muted">无匹配渠道</div>'
    bindPager($('#ch-list'), { page: resp.page, size: resp.pageSize }, () => load())
    $('#ch-check-all').onchange = (e) => { for (const c of page) e.target.checked ? selected.add(c.id) : selected.delete(c.id); render(resp) }
    $('#ch-list').querySelectorAll('[data-ch-sel]').forEach((i) => i.onchange = () => { i.checked ? selected.add(i.dataset.chSel) : selected.delete(i.dataset.chSel); render(resp) })
    $('#ch-list').querySelectorAll('[data-ch-inline]').forEach((i) => i.onchange = async () => {
      const c = allRows.find((x) => x.id === i.dataset.id); if (!c) return
      const k = i.dataset.chInline, v = k === 'enabled' ? i.checked : Number(i.value)
      if (c[k] === v) return
      try { await api('/api/channels/' + encodeURIComponent(c.id), { method: 'PATCH', body: { [k]: v } }); c[k] = v; toast('已更新'); load() } catch (e) { toast(e.message); render(resp) }
    })
    $('#ch-list').querySelectorAll('[data-ch-test]').forEach((b) => b.onclick = async () => {
      b.disabled = true; b.textContent = '测试中…'
      try { const t = await api('/api/channels/' + encodeURIComponent(b.dataset.chTest) + '/test', { method: 'POST' }); toast('健康：' + t.status + ' 耗时 ' + t.latency_ms + 'ms'); load() } catch (e) { toast(e.message); b.disabled = false; b.textContent = '测试' }
    })
    $('#ch-list').querySelectorAll('[data-ch-edit]').forEach((b) => b.onclick = () => editChannel(allRows.find((x) => x.id === b.dataset.chEdit)))
    $('#ch-list').querySelectorAll('[data-ch-del]').forEach((b) => b.onclick = () => confirmDialog('删除渠道 ' + b.dataset.chDel + '？', async () => {
      try { await api('/api/channels/' + encodeURIComponent(b.dataset.chDel), { method: 'DELETE' }); toast('已删除'); selected.delete(b.dataset.chDel); load() } catch (e) { toast(e.message) }
    }))
  }
  const load = async () => {
    try {
      const resp = await api('/api/channels?' + buildQuery(pref, { type: pref.type, health: pref.health }))
      allRows = resp.data || []; render(resp)
    }
    catch (e) { $('#ch-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` }
  }
  const PRESETS = {
    dsh_plugin: { url: '', prov: 'workbuddy', hint: '内嵌 DSH 插件：provider_id 填插件 provider（如 workbuddy / workbuddy-global / trae / trae-global）' },
    openai_compat: { url: 'https://api.openai.com/v1', prov: 'openai', hint: 'OpenAI 兼容：Base URL 到 /v1，凭据引用 env:XXX 或 cred://XXX' },
    anthropic_compat: { url: 'https://api.anthropic.com', prov: 'anthropic', hint: 'Anthropic 兼容：Base URL 不带 /v1，凭据引用 env:ANTHROPIC_API_KEY' },
    gemini_compat: { url: 'https://generativelanguage.googleapis.com/v1beta', prov: 'google', hint: 'Gemini 兼容：Base URL 到 /v1beta，凭据引用 env:GEMINI_API_KEY' },
  }
  const editChannel = (c) => {
    const isNew = !c
    const v = c || { id: '', name: '', type: 'openai_compat', provider_id: '', base_url: '', credentials_ref: '', models: [], groups: ['default'], priority: 100, weight: 1, enabled: true }
    const m = openModal(isNew ? '新建渠道' : '编辑渠道 ' + v.id, `<div class="modal-tabs" id="cf-tabs"><button class="on" data-cft="base">基础连接</button><button data-cft="models">模型与分组</button><button data-cft="route">路由与高级</button></div>
      <div id="cf-body"></div>`, { width: '780px' })
    const tabs = m.body.querySelector('#cf-tabs'), box = m.body.querySelector('#cf-body')
    const st = { ...v, models: [...(v.models || [])], groups: [...(v.groups || ['default'])] }
    const drawTab = (t = 'base') => {
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.cft === t))
      if (t === 'base') {
        box.innerHTML = `<div class="row" style="gap:10px;margin-bottom:8px"><label>类型预设 <select id="cf-preset">${Object.keys(PRESETS).map((k) => `<option value="${k}" ${st.type === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label><span class="muted" id="cf-hint">${esc(PRESETS[st.type]?.hint || '')}</span></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div class="field"><label>渠道 ID</label><input id="cf-id" value="${esc(st.id)}" ${isNew ? '' : 'disabled'}></div>
            <div class="field"><label>名称</label><input id="cf-name" value="${esc(st.name)}"></div>
            <div class="field"><label>类型</label><select id="cf-type">${Object.keys(PRESETS).map((k) => `<option value="${k}" ${st.type === k ? 'selected' : ''}>${k}</option>`).join('')}</select></div>
            <div class="field"><label>上游 provider ID</label><input id="cf-prov" value="${esc(st.provider_id)}"></div>
            <div class="field"><label>Base URL</label><input id="cf-url" value="${esc(st.base_url)}"></div>
            <div class="field"><label>凭据引用（不存明文）</label><input id="cf-cred" value="${esc(st.credentials_ref)}" placeholder="env:OPENAI_API_KEY / cred://xxx"></div>
          </div>`
        const sync = () => {
          st.id = box.querySelector('#cf-id').value.trim(); st.name = box.querySelector('#cf-name').value.trim()
          st.type = box.querySelector('#cf-type').value; st.provider_id = box.querySelector('#cf-prov').value.trim()
          st.base_url = box.querySelector('#cf-url').value.trim(); st.credentials_ref = box.querySelector('#cf-cred').value.trim()
          box.querySelector('#cf-hint').textContent = PRESETS[st.type]?.hint || ''
        }
        box.querySelector('#cf-preset').onchange = (e) => {
          sync(); const p = PRESETS[e.target.value]; st.type = e.target.value
          if (p && isNew) { st.base_url = p.url; st.provider_id = p.prov }
          drawTab('base')
        }
        box.querySelectorAll('input,select').forEach((i) => i.oninput = sync)
      } else if (t === 'models') {
        box.innerHTML = `<div class="field" style="margin-bottom:10px"><label>模型列表（逗号分隔）</label><textarea id="cf-models" rows="4" style="width:100%">${esc(st.models.join(', '))}</textarea></div>
          <div class="row" style="margin-bottom:10px"><button class="btn" id="cf-probe">探测上游模型（openai_compat）</button><span class="muted">探测结果合并进模型列表，不删除已有模型</span></div>
          <div class="field"><label>分组（逗号分隔）</label><input id="cf-groups" style="width:100%" value="${esc(st.groups.join(', '))}"></div>`
        box.querySelector('#cf-models').oninput = (e) => { st.models = e.target.value.split(',').map((x) => x.trim()).filter(Boolean) }
        box.querySelector('#cf-groups').oninput = (e) => { st.groups = e.target.value.split(',').map((x) => x.trim()).filter(Boolean) }
        box.querySelector('#cf-probe').onclick = async () => {
          if (!st.base_url || st.type !== 'openai_compat') { toast('仅 openai_compat 且已填 Base URL 可探测'); return }
          try {
            const r = await api('/api/channels/probe-models', { method: 'POST', body: { base_url: st.base_url, credentials_ref: st.credentials_ref } })
            const ids = (r.models || []).map((x) => typeof x === 'string' ? x : x.id).filter(Boolean)
            const merged = [...new Set([...st.models, ...ids])]
            st.models = merged; box.querySelector('#cf-models').value = merged.join(', ')
            toast(`探测到 ${ids.length} 个模型，已合并（共 ${merged.length}）`)
          } catch (e) { toast('探测失败：' + e.message) }
        }
      } else {
        box.innerHTML = `<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div class="field"><label>优先级（越小越优先）</label><input id="cf-prio" type="number" value="${Number(st.priority || 100)}"></div>
          <div class="field"><label>权重</label><input id="cf-weight" type="number" step="0.1" value="${Number(st.weight || 1)}"></div>
        </div><label class="row" style="gap:6px;margin-top:10px"><input type="checkbox" id="cf-enabled" ${st.enabled ? 'checked' : ''}> 启用</label>`
        box.querySelector('#cf-prio').oninput = (e) => { st.priority = Number(e.target.value) }
        box.querySelector('#cf-weight').oninput = (e) => { st.weight = Number(e.target.value) }
        box.querySelector('#cf-enabled').onchange = (e) => { st.enabled = e.target.checked }
      }
    }
    tabs.querySelectorAll('button').forEach((b) => b.onclick = () => drawTab(b.dataset.cft))
    drawTab('base')
    const foot = el(`<div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" id="cf-cancel">取消</button><button class="btn primary" id="cf-ok">保存</button></div>`)
    m.body.appendChild(foot)
    foot.querySelector('#cf-cancel').onclick = m.close
    foot.querySelector('#cf-ok').onclick = async () => {
      try {
        if (isNew) await api('/api/channels', { method: 'POST', body: st })
        else await api('/api/channels/' + encodeURIComponent(v.id), { method: 'PATCH', body: st })
        m.close(); toast('已保存'); load()
      } catch (e) { toast(e.message) }
    }
    return m
  }
  $('#ch-q').oninput = (e) => { pref.q = e.target.value; pref.page = 1; savePrefLocal(); load() }
  $('#ch-type').onchange = (e) => { pref.type = e.target.value; pref.page = 1; savePrefLocal(); load() }
  $('#ch-health').onchange = (e) => { pref.health = e.target.value; pref.page = 1; savePrefLocal(); load() }
  $('#ch-sort').onchange = (e) => { pref.sort = e.target.value; pref.page = 1; savePrefLocal(); load() }
  $('#ch-new').onclick = () => editChannel(null)
  $('#ch-refresh').onclick = load
  $('#ch-sync').onclick = async () => { try { const r = await api('/api/channels/sync', { method: 'POST' }); toast(`已同步：新建 ${r.created} 更新 ${r.updated} 共 ${r.total}`); load() } catch (e) { toast(e.message) } }
  $('#ch-test-all').onclick = async () => {
    const ids = allRows.filter((c) => c.enabled).map((c) => c.id)
    toast(`开始测试 ${ids.length} 个启用渠道…`)
    let ok = 0
    for (const id of ids) { try { const r = await api('/api/channels/' + encodeURIComponent(id) + '/test', { method: 'POST' }); if (r.status === 'healthy') ok++ } catch {} }
    toast(`测试完成：${ok}/${ids.length} healthy`); load()
  }
  const bulk = async (fn, label) => {
    if (!selected.size) return
    for (const id of selected) { try { await fn(id) } catch {} }
    toast(`${label} ${selected.size} 条完成`); selected.clear(); load()
  }
  $('#ch-bulk-enable').onclick = () => bulk((id) => api('/api/channels/' + encodeURIComponent(id), { method: 'PATCH', body: { enabled: true } }), '启用')
  $('#ch-bulk-disable').onclick = () => bulk((id) => api('/api/channels/' + encodeURIComponent(id), { method: 'PATCH', body: { enabled: false } }), '停用')
  $('#ch-bulk-del').onclick = () => confirmDialog(`删除选中的 ${selected.size} 个渠道？`, () => bulk((id) => api('/api/channels/' + encodeURIComponent(id), { method: 'DELETE' }), '删除'))
  $('#ch-import').onclick = () => {
    const m = openModal('批量导入渠道', `<div class="muted" style="margin-bottom:6px">JSON 数组或 CSV（表头：name,type,provider_id,base_url,credentials_ref,models,groups,priority,weight）</div>
      <textarea id="ci-text" rows="10" style="width:100%"></textarea>
      <div class="row" style="margin-top:10px;justify-content:flex-end"><button class="btn" data-cancel>取消</button><button class="btn primary" data-ok>导入</button></div>`)
    m.body.querySelector('[data-cancel]').onclick = m.close
    m.body.querySelector('[data-ok]').onclick = async () => {
      const text = m.body.querySelector('#ci-text').value.trim(); if (!text) return
      try {
        const body = text.startsWith('[') || text.startsWith('{') ? { json: text } : { csv: text }
        const r = await api('/api/channels/import', { method: 'POST', body })
        toast(`已导入 ${r.imported} 条` + (r.errors?.length ? '，错误：' + r.errors[0] : '')); m.close(); load()
      } catch (e) { toast(e.message) }
    }
  }
  await load()
})

// ---------------- 使用日志 ----------------
addPage('logs', '使用日志', async (main) => {
  main.innerHTML = `<div class="sub">请求明细（可按错误码/渠道/用户过滤，支持 CSV 导出）</div>
    <div class="card"><div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap">
      <input id="lg-q-model" placeholder="模型" style="width:160px"><input id="lg-q-owner" placeholder="用户" style="width:120px"><input id="lg-q-provider" placeholder="渠道" style="width:140px">
      <button class="btn primary" id="lg-search">筛选</button><button class="btn" id="lg-export">导出 CSV</button>
    </div><div id="lg-list" style="margin-top:10px"><span class="muted">加载中…</span></div></div>`
  let rows = []
  const lgPage = { page: 1, size: 15 }
  const draw = () => {
    $('#lg-list').innerHTML = rows.length ? `<table><thead><tr><th>时间</th><th>请求 ID</th><th>用户</th><th>模型</th><th>渠道</th><th>状态</th><th>耗时 ms</th><th>Token(入/出)</th><th>积分</th><th>错误</th></tr></thead><tbody>${slicePage(rows, lgPage).map((r) => `<tr>
      <td>${esc(String(r.created_at || '').slice(0, 19))}</td><td><code>${esc(r.request_id || '—')}</code></td><td>${esc(r.owner || '')}</td><td>${esc(r.model || '')}</td><td>${esc(r.provider || '')}</td>
      <td>${Number(r.status) >= 200 && Number(r.status) < 400 ? '<span class="badge ok">' + esc(r.status) + '</span>' : '<span class="badge">' + esc(r.status) + '</span>'}</td>
      <td>${esc(r.latency_ms || 0)}</td><td>${esc(r.input_tokens || 0)}/${esc(r.output_tokens || 0)}</td><td>${esc(r.credit || 0)}</td>
      <td>${esc(String(r.error || '').slice(0, 60))} <button class="btn" data-lg-detail="${r.id}">详情</button></td></tr>`).join('')}</tbody></table>${pagerHtml(lgPage, rows.length)}` : '<div class="muted">暂无日志</div>'
    bindPager($('#lg-list'), lgPage, draw)
    $('#lg-list').querySelectorAll('[data-lg-detail]').forEach((b) => b.onclick = () => {
      const r = rows.find((x) => String(x.id) === b.dataset.lgDetail); if (!r) return
      const rate = r.input_tokens ? Number(r.credit || 0) / Number(r.input_tokens) : 0
      openModal('请求链路详情 #' + r.id, `<div class="grid g2">
        <div><div class="muted">时间</div><div>${esc(r.created_at || '')}</div></div>
        <div><div class="muted">状态码</div><div>${esc(r.status)}</div></div>
        <div><div class="muted">用户</div><div>${esc(r.owner || '—')}</div></div>
        <div><div class="muted">Key ID</div><code>${esc(r.key_id || '—')}</code></div>
        <div><div class="muted">模型</div><code>${esc(r.model || '')}</code></div>
        <div><div class="muted">上游供应商</div><code>${esc(r.provider || '—')}</code></div>
        <div><div class="muted">路径</div><code>${esc(r.path || '')}</code></div>
        <div><div class="muted">耗时</div><div>${esc(r.latency_ms || 0)} ms</div></div>
        <div><div class="muted">Tokens（入 / 出 / 缓存读 / 缓存写）</div><div>${esc(r.input_tokens || 0)} / ${esc(r.output_tokens || 0)} / ${esc(r.cache_read || 0)} / ${esc(r.cache_write || 0)}</div></div>
        <div><div class="muted">积分计算</div><div>${esc(r.credit || 0)}（输入 ${esc(r.input_tokens || 0)} × 倍率约 ${rate.toFixed(4)}）</div></div>
      </div>
      <div class="muted" style="margin-top:10px">错误详情</div>
      <pre style="white-space:pre-wrap;max-height:220px;overflow:auto;background:var(--line-soft);padding:8px;border-radius:6px">${esc(r.error || '无')}</pre>`, { width: '720px' })
    })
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
  main.innerHTML = `<div class="sub">管理操作留痕：渠道 / 虚拟 Key / 路由策略 / 熔断重置等</div>
    <div class="card"><div class="row" style="gap:8px"><input id="au-actor" placeholder="操作人" style="width:140px"><input id="au-action" placeholder="动作，如 channel." style="width:180px"><button class="btn primary" id="au-search">筛选</button></div>
    <div id="au-list" style="margin-top:10px"><span class="muted">加载中…</span></div></div>`
  const auPage = { page: 1, size: 15 }
  const load = async () => {
    try {
      const q = new URLSearchParams()
      if ($('#au-actor').value.trim()) q.set('actor', $('#au-actor').value.trim())
      if ($('#au-action').value.trim()) q.set('action', $('#au-action').value.trim())
      const r = await api('/api/audit?' + q.toString())
      const rows = r.data || []
      $('#au-list').innerHTML = rows.length ? `<table><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>详情</th></tr></thead><tbody>${slicePage(rows, auPage).map((x) => `<tr><td>${esc(x.created_at)}</td><td>${esc(x.actor)}</td><td><code>${esc(x.action)}</code></td><td>${esc(x.target)}</td><td>${esc(x.detail)}</td></tr>`).join('')}</tbody></table>${pagerHtml(auPage, rows.length)}` : '<div class="muted">暂无审计日志</div>'
      bindPager($('#au-list'), auPage, load)
    } catch (e) { $('#au-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` }
  }
  $('#au-search').onclick = load
  await load()
})

// ---------------- 健康检查与熔断 ----------------
addPage('health', '健康检查', async (main) => {
  main.innerHTML = `<div class="sub">各上游 provider / 模型的熔断状态、冷却倒计时与手动重置</div>
    <div class="card"><div class="row" style="justify-content:space-between;align-items:center"><h2 style="margin:0">熔断状态</h2><div class="row"><button class="btn" id="hl-refresh">刷新</button><button class="btn" id="hl-reset">全部重置</button><button class="btn" id="hl-avail">可用性清单</button></div></div>
    <div id="hl-list" style="margin-top:10px"><span class="muted">加载中…</span></div></div>`
  const hlPage = { page: 1, size: 15 }
  const load = async () => {
    try {
      const r = await api('/api/circuits')
      const rows = r.data || []
      $('#hl-list').innerHTML = rows.length ? `<table><thead><tr><th>上游</th><th>模型</th><th>状态</th><th>失败次数</th><th>剩余冷却</th><th>最后错误</th><th>操作</th></tr></thead><tbody>${slicePage(rows, hlPage).map((c) => `<tr>
        <td><code>${esc(c.provider)}</code></td><td><code>${esc(c.model_id)}</code></td>
        <td>${c.open ? '<span class="badge">熔断中</span>' : '<span class="badge ok">正常</span>'}</td><td>${esc(c.fail_count)}</td><td>${c.open ? Math.ceil(c.remaining_ms / 1000) + 's' : '—'}</td><td>${esc(String(c.last_error || '').slice(0, 80))}</td>
        <td><button class="btn" data-ct-reset="${esc(c.provider)}|${esc(c.model_id)}">重置</button></td></tr>`).join('')}</tbody></table>${pagerHtml(hlPage, rows.length)}` : '<div class="muted">暂无熔断记录</div>'
      bindPager($('#hl-list'), hlPage, load)
      $('#hl-list').querySelectorAll('[data-ct-reset]').forEach((b) => b.onclick = async () => {
        const [p, mdel] = b.dataset.ctReset.split('|')
        try { await api('/api/circuits/reset', { method: 'POST', body: { provider: p, model_id: mdel } }); toast('已重置'); load() } catch (e) { toast(e.message) }
      })
    } catch (e) { $('#hl-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` }
  }
  $('#hl-avail').onclick = () => openPage('availability')
  $('#hl-refresh').onclick = load
  $('#hl-reset').onclick = async () => { try { await api('/api/circuits/reset', { method: 'POST', body: {} }); toast('已全部重置'); load() } catch (e) { toast(e.message) } }
  await load()
})

// ---------------- 账单与额度 ----------------
addPage('billing', '账单与额度', async (main) => {
  main.innerHTML = `<div class="sub">近 7 天用量按天聚合；套餐与分组倍率（admin 可管理）</div>
    <div class="card"><h2 style="margin-top:0">每日用量</h2><div id="bl-usage"><span class="muted">加载中…</span></div></div>
    <div class="card" style="margin-top:14px"><h2 style="margin-top:0">套餐</h2><div id="bl-plans"></div></div>`
  const blPage = { page: 1, size: 15 }
  try {
    const r = await api('/api/billing/usage?days=7')
    const rows = r.data || []
    $('#bl-usage').innerHTML = rows.length ? `<table><thead><tr><th>日期</th><th>用户</th><th>模型</th><th>请求</th><th>输入 Token</th><th>输出 Token</th><th>积分</th></tr></thead><tbody>${slicePage(rows, blPage).map((x) => `<tr><td>${esc(x.day)}</td><td>${esc(x.username)}</td><td>${esc(x.model)}</td><td>${esc(x.requests)}</td><td>${esc(x.input_tokens)}</td><td>${esc(x.output_tokens)}</td><td>${esc(x.credits)}</td></tr>`).join('')}</tbody></table>${pagerHtml(blPage, rows.length)}` : '<div class="muted">近 7 天暂无用量</div>'
    bindPager($('#bl-usage'), blPage, () => loadView('billing'))
  } catch (e) { $('#bl-usage').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` }
  try {
    const r = await api('/api/billing/plans')
    const rows = r.data || []
    $('#bl-plans').innerHTML = rows.length ? `<table><thead><tr><th>ID</th><th>名称</th><th>价格</th><th>额度</th><th>有效期(天)</th></tr></thead><tbody>${rows.map((p) => `<tr><td><code>${esc(p.id)}</code></td><td>${esc(p.name)}</td><td>${esc(p.price)}</td><td>${esc(p.quota)}</td><td>${esc(p.days)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">暂无套餐</div>'
  } catch {}
})

// ---------------- Playground ----------------
addPage('playground', 'Playground', async (main) => {
  main.innerHTML = `<div class="sub">选择一个已声明的对外模型发一条测试请求，查看响应/耗时/用量</div>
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
  main.innerHTML = `<div class="sub">站点与品牌 / 选路策略 / 模型与分组倍率 / DSH 运行时 / 配置导入导出
    <button class="btn" id="se-drill" style="float:right;margin-top:-4px">${settingsDrill ? '退出分组视图' : '钻入设置分组 →'}</button></div>
    <div class="modal-tabs" id="se-tabs"><button class="on" data-se="route">选路与倍率</button><button data-se="runtime">运行时</button><button data-se="config">配置导入导出</button></div>
    <div id="se-body" style="margin-top:10px"></div>`
  let cur = 'route'
  const draw = () => {
    document.querySelectorAll('#se-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.se === cur))
    if (cur === 'route') drawRoute()
    else if (cur === 'runtime') drawRuntime()
    else drawConfig()
  }
  const drawRoute = () => {
    const rates = { page: 1, size: 15 }, grates = { page: 1, size: 15 }
    $('#se-body').innerHTML = `<div class="card"><h3 style="margin:0 0 8px">选路策略</h3><div class="row" style="gap:8px;align-items:center" id="se-strategy"><span class="muted">加载中…</span></div></div>
      <div class="card" style="margin-top:12px"><div class="row" style="justify-content:space-between"><h3 style="margin:0">模型倍率（全局 / 用户级）</h3><button class="btn primary" id="sr-add">新增倍率</button></div><div id="se-rates" style="margin-top:8px"></div></div>
      <div class="card" style="margin-top:12px"><div class="row" style="justify-content:space-between"><h3 style="margin:0">分组倍率</h3><button class="btn primary" id="sg-add">新增分组倍率</button></div><div id="se-grates" style="margin-top:8px"></div></div>`
    api('/api/routing/strategy').then((r) => {
      $('#se-strategy').innerHTML = `<select id="st-sel">${(r.strategies || []).map((s) => `<option value="${esc(s)}" ${s === r.strategy ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
        <button class="btn primary" id="st-save">保存策略</button><span class="muted">当前：<code>${esc(r.strategy)}</code>（priority / weighted / round_robin / least_used / cost_optimized / quota_aware）</span>`
      $('#st-save').onclick = async () => { try { await api('/api/routing/strategy', { method: 'POST', body: { strategy: $('#st-sel').value } }); toast('已保存'); drawRoute() } catch (e) { toast(e.message) } }
    }).catch(() => {})
    api('/api/rates').then((r) => {
      const rows = r.data || []
      const drawR = () => {
        $('#se-rates').innerHTML = rows.length ? `<table><thead><tr><th>模型</th><th>用户</th><th>倍率</th><th>操作</th></tr></thead><tbody>${slicePage(rows, rates).map((x) => `<tr><td><code>${esc(x.model_id)}</code></td><td>${esc(x.username || '全局')}</td><td>x${esc(x.multiplier)}</td><td><button class="btn danger" data-sr-del="${esc(x.model_id)}|${esc(x.username || '')}">删除</button></td></tr>`).join('')}</tbody></table>${pagerHtml(rates, rows.length)}` : '<div class="muted">暂无模型倍率（默认按上游 creditMultiplier）</div>'
        bindPager($('#se-rates'), rates, drawR)
        $('#se-rates').querySelectorAll('[data-sr-del]').forEach((b) => b.onclick = async () => { const [m, u] = b.dataset.srDel.split('|'); try { await api('/api/rates', { method: 'POST', body: { model_id: m, username: u, multiplier: 0 } }); toast('已重置'); drawRoute() } catch (e) { toast(e.message) } })
      }
      drawR()
    }).catch(() => {})
    $('#sr-add').onclick = () => {
      const m = openModal('新增模型倍率', `<div class="field" style="margin-bottom:8px"><label>模型 ID</label><input id="rm-id" style="width:100%"></div>
        <div class="field" style="margin-bottom:8px"><label>用户（空=全局）</label><input id="rm-user" style="width:100%"></div>
        <div class="field"><label>倍率</label><input id="rm-mult" type="number" step="0.01" value="1" style="width:100%"></div>
        <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-c>取消</button><button class="btn primary" data-ok>保存</button></div>`, { width: '460px' })
      m.body.querySelector('[data-c]').onclick = m.close
      m.body.querySelector('[data-ok]').onclick = async () => { try { await api('/api/rates', { method: 'POST', body: { model_id: m.body.querySelector('#rm-id').value.trim(), username: m.body.querySelector('#rm-user').value.trim(), multiplier: Number(m.body.querySelector('#rm-mult').value) } }); m.close(); toast('已保存'); drawRoute() } catch (e) { toast(e.message) } }
    }
    api('/api/groups/rates').then((r) => {
      const rows = r.data || []
      const drawG = () => {
        $('#se-grates').innerHTML = rows.length ? `<table><thead><tr><th>分组</th><th>模型</th><th>倍率</th></tr></thead><tbody>${slicePage(rows, grates).map((x) => `<tr><td>${esc(x.grp)}</td><td>${esc(x.model_id)}</td><td>x${esc(x.multiplier)}</td></tr>`).join('')}</tbody></table>${pagerHtml(grates, rows.length)}` : '<div class="muted">暂无分组倍率（默认 1）</div>'
        bindPager($('#se-grates'), grates, drawG)
      }
      drawG()
    }).catch(() => {})
    $('#sg-add').onclick = () => {
      const m = openModal('新增分组倍率', `<div class="field" style="margin-bottom:8px"><label>分组</label><input id="rg-grp" value="default" style="width:100%"></div>
        <div class="field" style="margin-bottom:8px"><label>模型（* = 全部）</label><input id="rg-model" value="*" style="width:100%"></div>
        <div class="field"><label>倍率</label><input id="rg-mult" type="number" step="0.01" value="1" style="width:100%"></div>
        <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-c>取消</button><button class="btn primary" data-ok>保存</button></div>`, { width: '460px' })
      m.body.querySelector('[data-c]').onclick = m.close
      m.body.querySelector('[data-ok]').onclick = async () => { try { await api('/api/groups/rates', { method: 'POST', body: { grp: m.body.querySelector('#rg-grp').value.trim(), model_id: m.body.querySelector('#rg-model').value.trim(), multiplier: Number(m.body.querySelector('#rg-mult').value) } }); m.close(); toast('已保存'); drawRoute() } catch (e) { toast(e.message) } }
    }
  }
  const drawRuntime = () => {
    $('#se-body').innerHTML = `<div class="card"><h3 style="margin:0 0 8px">系统与 DSH 运行时</h3><div id="se-runtime"><span class="muted">加载中…</span></div></div>`
    Promise.all([api('/api/system/info'), api('/api/dsh-host/status').catch(() => null), api('/api/dsh-host/providers').catch(() => null)]).then(([info, rt, prov]) => {
      $('#se-runtime').innerHTML = `<div class="grid g2">
        <div><div class="muted">版本</div><div>${esc(info.version)}</div></div>
        <div><div class="muted">品牌</div><div>${esc(info.brandName)} · ${esc(info.brandTagline)}</div></div>
        <div><div class="muted">对外地址</div><code>${esc(info.publicBaseUrl || '')}</code></div>
        <div><div class="muted">监听</div><code>${esc(info.listenHost)}:${esc(info.listenPort)}</code></div>
        <div><div class="muted">DSH 运行时</div><div>${rt ? esc(rt.status) + ' · ' + (rt.providers || []).length + ' 供应商 · ' + (rt.models || []).length + ' 模型' : '未就绪'}</div></div>
        <div><div class="muted">引导状态</div><div>${info.bootstrapDone ? '<span class="badge ok">已完成</span>' : '<span class="badge">未完成</span>'}</div></div>
      </div>
      ${prov && (prov.data || prov.providers || []).length ? `<div class="muted" style="margin-top:10px">Provider 列表：${(prov.data || prov.providers || []).map((p) => `<span class="badge">${esc(p.id || p.name || p)}</span>`).join(' ')}</div>` : ''}
      <div class="row" style="margin-top:12px"><button class="btn" id="se-rt-start">启动/重连运行时</button><button class="btn" id="se-rt-refresh">刷新</button></div>`
      $('#se-rt-start').onclick = async () => { try { const r = await api('/api/dsh-host/start', { method: 'POST' }); toast('运行时状态：' + (r.status || 'ok')); drawRuntime() } catch (e) { toast(e.message) } }
      $('#se-rt-refresh').onclick = drawRuntime
    }).catch((e) => { $('#se-runtime').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` })
  }
  const drawConfig = () => {
    $('#se-body').innerHTML = `<div class="card"><h3 style="margin:0 0 8px">配置导入导出</h3>
      <div class="muted" style="margin-bottom:10px">导出当前选路策略、渠道、分组倍率与对外模型声明（不含令牌明文）；导入为增量合并，不删除现有数据。</div>
      <div class="row"><button class="btn primary" id="se-export">导出 JSON</button><button class="btn" id="se-import">导入 JSON</button></div></div>`
    $('#se-export').onclick = async () => {
      try { const r = await api('/api/config/export'); const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'atlas-config-' + new Date().toISOString().slice(0, 10) + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); toast('已导出') } catch (e) { toast(e.message) }
    }
    $('#se-import').onclick = () => {
      const m = openModal('导入配置 JSON', `<textarea id="se-imp" rows="12" style="width:100%"></textarea>
        <div class="row" style="margin-top:10px;justify-content:flex-end"><button class="btn" data-c>取消</button><button class="btn primary" data-ok>导入</button></div>`, { width: '680px' })
      m.body.querySelector('[data-c]').onclick = m.close
      m.body.querySelector('[data-ok]').onclick = async () => {
        try { const j = JSON.parse(m.body.querySelector('#se-imp').value); const r = await api('/api/config/import', { method: 'POST', body: j }); m.close(); toast(`导入完成：渠道 ${r.channels} / 倍率 ${r.group_rates} / 模型 ${r.public_models}`) } catch (e) { toast('导入失败：' + e.message) }
      }
    }
  }
  document.querySelectorAll('#se-tabs button').forEach((b) => b.onclick = () => { cur = b.dataset.se; settingsGroup = cur; draw() })
  $('#se-drill').onclick = () => setSettingsDrill(!settingsDrill, cur)
  cur = settingsGroup
  draw()
})
// ---------------- 插件管理（统一：已安装[自研+兼容] / DSH 市场 / 自研市场 / 远程自研） ----------------
addPage('plugin-center', '插件管理', async (main) => {
  main.innerHTML = `<div class="sub">已安装插件统一在此管理；自研在前、核心不可卸载的插件在前；市场分 DSH 官方与自研仓库</div>
    <div class="modal-tabs" id="pc-tabs">
      <button class="on" data-pc="installed">已安装插件</button>
      <button data-pc="dsh-market">DSH 插件市场</button>
      <button data-pc="inhouse-market">自研插件市场</button>
      <button data-pc="remote-market">远程自研仓库</button>
    </div>
    <div id="pc-body"></div>`
  const body = $('#pc-body')
  const stInstalled = { page: 1, size: 15 }, stDsh = { page: 1, size: 15 }, stIh = { page: 1, size: 15 }, stRemote = { page: 1, size: 15 }
  let cur = 'installed'
  let coreBundles = ['@deepseek-ai/dsh-base']
  let installed = [], dshBundles = [], ihPlugins = []
  let dshQuery = '', dshCat = '', dshTotal = 0, dshRows = []
  let ihMarket = [], remoteRows = []
  const reload = async () => {
    try { const b = await api('/api/dsh-host/bundles'); dshBundles = b.plugins || (b.bundles || []).map((x) => ({ name: x, enabled: true, core: (b.coreBundles || []).includes(x) })); coreBundles = b.coreBundles || coreBundles } catch { dshBundles = [] }
    try { installed = (await api('/api/inhouse-plugins')).data || [] } catch { installed = [] }
    try { ihMarket = (await api('/api/inhouse-market')).data || [] } catch { ihMarket = [] }
    draw()
  }
  const draw = () => {
    body.querySelectorAll('#pc-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.pc === cur))
    if (cur === 'installed') drawInstalled()
    else if (cur === 'dsh-market') { drawDshMarket(); loadDshMarket() }
    else if (cur === 'inhouse-market') drawIhMarket()
    else drawRemoteMarket()
  }
  const drawInstalled = () => {
    const rows = []
    // 自研插件在前（均 enabled 顺序）；兼容插件在后，核心不可卸载的排最前
    for (const p of installed) rows.push({ kind: '自研', name: p.id, title: p.name || p.id, version: p.version, core: false, enabled: !!p.enabled, remove: () => confirmDialog(`卸载自研插件 ${p.id}？`, async () => { try { await api('/api/inhouse-plugins/remove', { method: 'POST', body: { id: p.id } }); toast('已卸载'); reload() } catch (e) { toast(e.message) } }), config: () => openInhousePluginModal(p.id, p.name), toggle: () => api('/api/inhouse-plugins/toggle', { method: 'POST', body: { id: p.id, enabled: !p.enabled } }).then(() => { toast('已切换'); reload() }).catch((e) => toast(e.message)), update: () => api('/api/inhouse-plugins/update', { method: 'POST', body: { id: p.id } }).then(() => { toast('已更新'); reload() }).catch((e) => toast(e.message)) })
    const sortedDsh = [...dshBundles].sort((a, b) => {
      const ca = a.core || coreBundles.includes(a.name), cb = b.core || coreBundles.includes(b.name)
      if (ca !== cb) return ca ? -1 : 1
      return String(a.name).localeCompare(String(b.name))
    })
    for (const p of sortedDsh) {
      const core = p.core || coreBundles.includes(p.name)
      rows.push({ kind: '兼容', name: p.name, title: p.name, version: p.version || '', core, enabled: p.enabled !== false, remove: core ? null : () => confirmDialog(`卸载 ${p.name}？`, async () => { try { await api('/api/dsh-host/plugins/remove', { method: 'POST', body: { name: p.name } }); toast('已卸载'); reload() } catch (e) { toast(e.message) } }), config: () => openPluginConfig(p.name), toggle: core ? null : () => api('/api/dsh-host/plugins/toggle', { method: 'POST', body: { name: p.name, enabled: p.enabled === false } }).then(() => { toast('已切换'); reload() }).catch((e) => toast(e.message)) })
    }
    const page = slicePage(rows, stInstalled)
    body.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between;margin-bottom:6px"><h2 style="margin:0">已安装插件（共 ${rows.length}）</h2><span class="muted">排序：自研 → 兼容；核心 → 普通</span></div>
      <table><thead><tr><th>类型</th><th>插件包 / ID</th><th>版本</th><th>状态</th><th>操作</th></tr></thead><tbody>${page.map((r) => `<tr>
        <td><span class="badge ${r.kind === '自研' ? 'ok' : ''}">${r.kind}</span></td>
        <td><code>${esc(r.name)}</code>${r.title !== r.name ? ` <span class="muted">${esc(r.title)}</span>` : ''}${r.core ? ' <span class="badge ok">系统核心·不可卸载</span>' : ''}</td>
        <td>${esc(r.version || '')}</td>
        <td>${r.core ? '<span class="badge ok">运行中</span>' : (r.enabled ? '<span class="badge ok">已启用</span>' : '<span class="badge">已停用</span>')}</td>
        <td><button class="btn" data-pc-cfg="${esc(r.name)}|${esc(r.kind)}">配置</button> ${r.toggle ? `<button class="btn" data-pc-tog="${esc(r.name)}|${esc(r.kind)}">${r.core ? '' : (r.enabled ? '停用' : '启用')}</button>` : ''} ${r.update ? `<button class="btn" data-pc-upd="${esc(r.name)}">更新</button>` : ''} ${r.remove ? `<button class="btn danger" data-pc-del="${esc(r.name)}|${esc(r.kind)}">卸载</button>` : ''}</td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted">暂无已安装插件</td></tr>'}</tbody></table>
      ${pagerHtml(stInstalled, rows.length)}</div>`
    const stOf = (key) => rows.find((r) => `${r.name}|${r.kind}` === key)
    body.querySelectorAll('[data-pc-cfg]').forEach((b) => b.onclick = () => stOf(b.dataset.pcCfg)?.config())
    body.querySelectorAll('[data-pc-tog]').forEach((b) => b.onclick = () => stOf(b.dataset.pcTog)?.toggle())
    body.querySelectorAll('[data-pc-upd]').forEach((b) => b.onclick = () => rows.find((r) => r.name === b.dataset.pcUpd)?.update())
    body.querySelectorAll('[data-pc-del]').forEach((b) => b.onclick = () => stOf(b.dataset.pcDel)?.remove())
    bindPager(body, stInstalled, drawInstalled)
  }
  const loadDshMarket = async (refresh) => {
    try {
      const r = await api(`/api/dsh-market?q=${encodeURIComponent(dshQuery)}&category=${encodeURIComponent(dshCat)}&page=${stDsh.page}&pageSize=${stDsh.size}${refresh ? '&refresh=1' : ''}`)
      dshRows = r.data || []; dshTotal = r.total || 0
      renderDshMarket()
    } catch (e) { body.querySelector('#pc-dsh-box').innerHTML = `<div class="muted">市场索引不可达：${esc(e.message)}</div>` }
  }
  const renderDshMarket = () => {
    const box = body.querySelector('#pc-dsh-box'); if (!box) return
    const installedNames = new Set(dshBundles.map((b) => b.name))
    box.innerHTML = `<table><thead><tr><th>名称</th><th>说明</th><th>类别</th><th>版本</th><th>操作</th></tr></thead><tbody>${dshRows.map((p) => `<tr>
      <td><code>${esc(p.name)}</code><div class="muted">${esc(p.title || '')}</div></td>
      <td>${esc((p.description && (p.description.zh || p.description.en)) || '')}</td>
      <td>${esc(p.categoryLabel || p.category || '')}</td><td>${esc(p.version || '')}</td>
      <td>${installedNames.has(p.name) ? '<span class="badge ok">已安装</span>' : `<button class="btn primary" data-pc-inst="${esc(p.name)}">安装</button>`}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">无匹配插件</td></tr>'}</tbody></table>
      ${pagerHtml(stDsh, dshTotal)}`
    box.querySelectorAll('[data-pc-inst]').forEach((b) => b.onclick = async () => { b.disabled = true; b.textContent = '安装中…'; try { await api('/api/dsh-host/plugins/install', { method: 'POST', body: { name: b.dataset.pcInst } }); toast('安装成功'); reload() } catch (e) { toast(e.message); b.disabled = false; b.textContent = '安装' } })
    bindPager(box, stDsh, () => loadDshMarket(false))
  }
  const drawDshMarket = () => {
    body.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between;margin-bottom:6px">
      <h2 style="margin:0">DSH 官方插件市场</h2><div class="row"><input id="pc-dsh-q" placeholder="搜索插件名/描述" value="${esc(dshQuery)}" style="width:220px"><button class="btn primary" id="pc-dsh-search">搜索</button><button class="btn" id="pc-dsh-refresh">刷新索引</button></div></div>
      <div id="pc-dsh-box"><span class="muted">加载中…</span></div></div>`
    const doSearch = () => { dshQuery = body.querySelector('#pc-dsh-q').value.trim(); stDsh.page = 1; loadDshMarket(false) }
    body.querySelector('#pc-dsh-search').onclick = doSearch
    body.querySelector('#pc-dsh-q').onkeydown = (e) => { if (e.key === 'Enter') doSearch() }
    body.querySelector('#pc-dsh-refresh').onclick = () => loadDshMarket(true)
  }
  const drawIhMarket = () => {
    const instMap = new Map(installed.map((p) => [p.id, p]))
    const page = slicePage(ihMarket, stIh)
    body.innerHTML = `<div class="card"><h2 style="margin:0 0 6px">自研插件市场（本机仓库 plugins/）</h2>
      <table><thead><tr><th>ID</th><th>名称</th><th>版本</th><th>说明</th><th>状态</th><th>操作</th></tr></thead><tbody>${page.map((p) => {
        const inst = instMap.get(p.id)
        return `<tr><td><code>${esc(p.id)}</code></td><td>${esc(p.name)}</td><td>${esc(p.version)}</td><td>${esc(p.description || '')}</td>
          <td>${inst ? (p.updatable ? '<span class="badge ok">可更新</span>' : '<span class="badge ok">已安装</span>') : '<span class="badge">未安装</span>'}</td>
          <td>${inst ? `<button class="btn primary" data-ih-up="${esc(p.id)}">${p.updatable ? '更新' : '重装'}</button>` : `<button class="btn primary" data-ih-in="${esc(p.id)}">安装</button>`}</td></tr>`
      }).join('') || '<tr><td colspan="6" class="muted">暂无自研插件</td></tr>'}</tbody></table>${pagerHtml(stIh, ihMarket.length)}</div>`
    body.querySelectorAll('[data-ih-in]').forEach((b) => b.onclick = async () => { try { await api('/api/inhouse-plugins/install', { method: 'POST', body: { id: b.dataset.ihIn } }); toast('已安装'); reload() } catch (e) { toast(e.message) } })
    body.querySelectorAll('[data-ih-up]').forEach((b) => b.onclick = async () => { try { await api('/api/inhouse-plugins/update', { method: 'POST', body: { id: b.dataset.ihUp } }); toast('已更新'); reload() } catch (e) { toast(e.message) } })
    bindPager(body, stIh, drawIhMarket)
  }
  const drawRemoteMarket = () => {
    const instMap = new Map(installed.map((p) => [p.id, p]))
    const page = slicePage(remoteRows, stRemote)
    body.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">远程自研仓库</h2><button class="btn" id="pc-remote-refresh">刷新远程仓库</button></div>
      <table><thead><tr><th>ID</th><th>名称</th><th>版本</th><th>说明</th><th>状态</th><th>操作</th></tr></thead><tbody>${page.map((p) => {
        const inst = instMap.get(p.id)
        return `<tr><td><code>${esc(p.id)}</code></td><td>${esc(p.name)}</td><td>${esc(p.version)}</td><td>${esc(p.description || '')}</td>
          <td>${inst ? (p.updatable ? '<span class="badge ok">可更新</span>' : '<span class="badge ok">已安装</span>') : '<span class="badge">未安装</span>'}</td>
          <td>${inst ? `<button class="btn primary" data-rr-up="${esc(p.id)}">${p.updatable ? '更新' : '重装'}</button>` : `<button class="btn primary" data-rr-in="${esc(p.id)}">安装</button>`}</td></tr>`
      }).join('') || '<tr><td colspan="6" class="muted">远程仓库无插件</td></tr>'}</tbody></table>${pagerHtml(stRemote, remoteRows.length)}</div>`
    body.querySelector('#pc-remote-refresh').onclick = () => loadRemote(true)
    body.querySelectorAll('[data-rr-in]').forEach((b) => b.onclick = async () => { try { await api('/api/inhouse-plugins/install', { method: 'POST', body: { id: b.dataset.rrIn, fromRemote: true } }); toast('已安装'); reload() } catch (e) { toast(e.message) } })
    body.querySelectorAll('[data-rr-up]').forEach((b) => b.onclick = async () => { try { await api('/api/inhouse-plugins/update', { method: 'POST', body: { id: b.dataset.rrUp, fromRemote: true } }); toast('已更新'); reload() } catch (e) { toast(e.message) } })
    bindPager(body, stRemote, drawRemoteMarket)
  }
  const loadRemote = async (refresh) => {
    try { const r = await api('/api/inhouse-market/remote' + (refresh ? '?refresh=1' : '')); remoteRows = r.data || [] } catch { remoteRows = [] }
    if (cur === 'remote-market') drawRemoteMarket()
  }
  const tabsEl = document.getElementById('pc-tabs')
  tabsEl.querySelectorAll('button').forEach((b) => b.onclick = () => { cur = b.dataset.pc; draw() })
  await reload(); await loadRemote(false)
})

// ---------------- 安全与运维（IP 黑白名单 / Guardrails / SSRF / Webhook） ----------------
addPage('security', '安全与运维', async (main) => {
  main.innerHTML = `<div class="sub">IP 黑白名单、Guardrails（PII 脱敏 / prompt injection 拦截）、SSRF 出站校验、Webhook 订阅与测试；默认全部关闭</div>
    <div class="card" style="margin-bottom:12px"><h2 style="margin:0 0 8px">安全开关</h2><div id="sec-cfg"></div></div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Webhook 订阅</h2><button class="btn primary" id="wh-add">新增</button><button class="btn" id="wh-test">发送测试事件</button></div><div id="wh-list" style="margin-top:8px"></div></div>`
  let cfg = null
  const loadCfg = async () => {
    cfg = (await api('/api/security/config')).data
    $('#sec-cfg').innerHTML = `<div class="grid g2">
      <label class="row" style="gap:6px"><input type="checkbox" data-sec="guardrailsEnabled" ${cfg.guardrailsEnabled ? 'checked' : ''}> Guardrails 总开关</label>
      <label class="row" style="gap:6px"><input type="checkbox" data-sec="piiRedaction" ${cfg.piiRedaction ? 'checked' : ''}> PII 脱敏（日志/测试事件）</label>
      <label class="row" style="gap:6px"><input type="checkbox" data-sec="injectionBlock" ${cfg.injectionBlock ? 'checked' : ''}> 拦截 prompt injection</label>
      <label class="row" style="gap:6px"><input type="checkbox" data-sec="ssrfBlock" ${cfg.ssrfBlock ? 'checked' : ''}> SSRF 出站地址校验</label>
      <label class="row" style="gap:6px"><input type="checkbox" data-sec="webhookEnabled" ${cfg.webhookEnabled ? 'checked' : ''}> 启用 Webhook 投递</label>
    </div>
    <div class="row" style="margin-top:10px;align-items:flex-start">
      <div class="field"><label>IP 白名单（CIDR / 精确 IP，逗号分隔，空=不限制）</label><input id="sec-allow" style="width:100%" value="${esc((cfg.ipAllowlist || []).join(', '))}"></div>
      <div class="field"><label>IP 黑名单</label><input id="sec-block" style="width:100%" value="${esc((cfg.ipBlocklist || []).join(', '))}"></div>
      <button class="btn primary" id="sec-save" style="align-self:flex-end">保存安全配置</button>
    </div>`
    $('#sec-cfg').querySelectorAll('[data-sec]').forEach((i) => i.onchange = () => { cfg[i.dataset.sec] = i.checked === true })
    $('#sec-save').onclick = async () => {
      try {
        const patch = { ...cfg,
          ipAllowlist: $('#sec-allow').value.split(',').map((x) => x.trim()).filter(Boolean),
          ipBlocklist: $('#sec-block').value.split(',').map((x) => x.trim()).filter(Boolean) }
        await api('/api/security/config', { method: 'POST', body: patch }); toast('安全配置已保存')
      } catch (e) { toast(e.message) }
    }
  }
  const loadWh = async () => {
    const rows = (await api('/api/security/webhooks')).data || []
    const st = { page: 1, size: 15 }
    const draw = () => {
      const page = slicePage(rows, st)
      $('#wh-list').innerHTML = `<table><thead><tr><th>ID</th><th>URL</th><th>事件</th><th>状态</th><th>失败次数</th><th>最后错误</th><th>操作</th></tr></thead><tbody>${page.map((w) => `<tr>
        <td><code>${esc(w.id)}</code></td><td><code>${esc(w.url)}</code></td><td>${esc((w.events || []).join(', '))}</td>
        <td>${w.enabled ? '<span class="badge ok">启用</span>' : '<span class="badge">停用</span>'}</td><td>${w.fail_count}</td><td>${esc(w.last_error || '')}</td>
        <td><button class="btn danger" data-wh-del="${esc(w.id)}">删除</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted">暂无 Webhook</td></tr>'}</tbody></table>${pagerHtml(st, rows.length)}`
      bindPager($('#wh-list'), st, draw)
      $('#wh-list').querySelectorAll('[data-wh-del]').forEach((b) => b.onclick = () => confirmDialog('删除 Webhook ' + b.dataset.whDel + '？', async () => {
        try { await api('/api/security/webhooks/' + encodeURIComponent(b.dataset.whDel), { method: 'DELETE' }); toast('已删除'); loadWh() } catch (e) { toast(e.message) }
      }))
    }
    draw()
  }
  $('#wh-add').onclick = () => {
    const m = openModal('新增 Webhook', `<div class="field" style="margin-bottom:8px"><label>回调 URL（仅公网 http/https）</label><input id="wh-u" style="width:100%" placeholder="https://hooks.example.com/atlas"></div>
      <div class="field"><label>订阅事件（逗号分隔，* 表示全部）</label><input id="wh-e" style="width:100%" value="*"></div>
      <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-cancel>取消</button><button class="btn primary" data-ok>保存</button></div>`, { width: '540px' })
    m.body.querySelector('[data-cancel]').onclick = m.close
    m.body.querySelector('[data-ok]').onclick = async () => {
      try { await api('/api/security/webhooks', { method: 'POST', body: { url: m.body.querySelector('#wh-u').value.trim(), events: m.body.querySelector('#wh-e').value.split(',').map((x) => x.trim()).filter(Boolean) } }); m.close(); toast('已新增'); loadWh() } catch (e) { toast(e.message) }
    }
  }
  $('#wh-test').onclick = async () => { try { const r = await api('/api/security/webhooks/test', { method: 'POST', body: {} }); toast('已投递 ' + r.sent + ' 个订阅') } catch (e) { toast(e.message) } }
  await Promise.all([loadCfg(), loadWh()])
})

// ---------------- 可用性清单（模型 × 平台，失败分类/恢复时间/并行恢复线） ----------------
addPage('availability', '可用性清单', async (main) => {
  main.innerHTML = `<div class="sub">模型 × 平台可用性；失败分类、恢复时间与并行恢复线；探测会真实调用上游模型</div>
    <div class="card"><div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="row" style="gap:8px"><button class="btn primary" id="av-probe">立即探测全部</button><button class="btn" id="av-reset">重置清单</button><button class="btn" id="av-refresh">刷新</button></div>
      <span class="muted" id="av-meta"></span></div>
      <div class="modal-tabs" id="av-tabs"><button class="on" data-av="unavailable">不可用</button><button data-av="available">可用</button><button data-av="accounts">账号</button></div>
      <div id="av-body" style="margin-top:8px"></div></div>`
  let data = null, cur = 'unavailable'
  const st = { page: 1, size: 15 }
  const draw = () => {
    if (!data) return
    document.querySelectorAll('#av-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.av === cur))
    const rows = cur === 'accounts' ? [...(data.accounts?.available || []).map((x) => ({ ...x, ok: true })), ...(data.accounts?.unavailable || []).map((x) => ({ ...x, ok: false }))]
      : (data.models?.[cur] || [])
    const page = slicePage(rows, st)
    $('#av-meta').textContent = `更新于 ${String(data.now || '').replace('T',' ').slice(0,19)} · 模型 ${data.totals?.models || 0} · 账号 ${data.totals?.accounts || 0}`
    $('#av-body').innerHTML = rows.length ? `<table><thead><tr>${cur === 'accounts'
      ? '<th>平台</th><th>账号</th><th>状态</th><th>原因</th><th>恢复时间</th>'
      : '<th>平台</th><th>模型</th><th>状态</th><th>失败分类</th><th>原因</th><th>恢复时间</th><th>已失败</th>'}</tr></thead><tbody>${page.map((r) => cur === 'accounts'
      ? `<tr><td><code>${esc(r.provider || '')}</code></td><td><code>${esc(r.account_id || r.model_id || '')}</code></td>
         <td>${r.ok ? '<span class="badge ok">可用</span>' : '<span class="badge">不可用</span>'}</td><td>${esc(String(r.reason || '').slice(0, 120))}</td>
         <td>${r.next_retry_at ? new Date(r.next_retry_at).toLocaleString() : '—'}</td></tr>`
      : `<tr><td><code>${esc(r.provider || '')}</code></td><td><code>${esc(r.model_id || '')}</code></td>
         <td>${r.state === 'available' ? '<span class="badge ok">可用</span>' : '<span class="badge">不可用</span>'}</td>
         <td>${r.kind ? `<span class="badge ${r.kind === 'auth' ? '' : 'ok'}">${esc(r.kind)}</span>` : '—'}</td>
         <td>${esc(String(r.reason || '').slice(0, 140))}</td>
         <td>${r.remaining_ms ? Math.ceil(r.remaining_ms / 1000) + 's (' + (r.next_retry_at ? new Date(r.next_retry_at).toLocaleString() : '') + ')' : (r.retry_note || '—')}</td>
         <td>${esc(r.fail_count || 0)}</td></tr>`).join('')}</tbody></table>${pagerHtml(st, rows.length)}` : '<div class="muted">暂无数据</div>'
    bindPager($('#av-body'), st, draw)
  }
  const load = async () => { try { data = await api('/api/availability/overview'); draw() } catch (e) { $('#av-body').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` } }
  document.querySelectorAll('#av-tabs button').forEach((b) => b.onclick = () => { cur = b.dataset.av; st.page = 1; draw() })
  $('#av-refresh').onclick = load
  $('#av-probe').onclick = async () => { try { const r = await api('/api/availability/probe', { method: 'POST' }); toast('探测完成：可用 ' + (r.available || 0) + ' / 不可用 ' + (r.unavailable || 0)); data = r.overview || await api('/api/availability/overview'); draw() } catch (e) { toast(e.message) } }
  $('#av-reset').onclick = async () => { try { const r = await api('/api/availability/reset', { method: 'POST' }); toast('已重置'); data = r.overview; draw() } catch (e) { toast(e.message) } }
  await load()
})

// ---------------- API Key 生命周期（独立栏目：过期/额度/允许模型/IP 白名单/限流/分组） ----------------
addPage('vkeys', 'API Key 管理', async (main) => {
  main.innerHTML = `<div class="sub">虚拟 Key 全生命周期：过期时间、额度、允许模型、IP 白名单、RPM 限流与分组；secret 仅创建时显示一次</div>
    <div class="card"><div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="row" style="gap:8px"><input id="vk-q" placeholder="搜索名称 / 前缀 / 归属" style="width:220px">
        <select id="vk-state"><option value="">全部状态</option><option value="enabled">启用</option><option value="disabled">停用</option><option value="revoked">已撤销</option></select></div>
      <div class="row"><button class="btn danger" id="vk-bulk-del" style="display:none">批量删除</button><button class="btn primary" id="vk-new">新建 Key</button></div></div>
      <div id="vk-list"></div></div>`
  let rows = [], st = { page: 1, size: 15 }, selected = new Set()
  const fmtTime = (v) => v ? new Date(Number(v)).toLocaleString() : '永不过期'
  const draw = () => {
    const q = ($('#vk-q').value || '').toLowerCase(), state = $('#vk-state').value
    const filtered = rows.filter((k) => (!q || [k.name, k.prefix, k.owner, k.id].join(' ').toLowerCase().includes(q)) &&
      (!state || (state === 'revoked' ? !!k.revokedAt : state === 'disabled' ? !k.enabled && !k.revokedAt : k.enabled && !k.revokedAt)))
    const page = slicePage(filtered, st)
    $('#vk-list').innerHTML = filtered.length ? `<table><thead><tr><th style="width:30px"><input type="checkbox" id="vk-check-all" ${page.length && page.every((k) => selected.has(k.id)) ? 'checked' : ''}></th><th>名称</th><th>前缀</th><th>归属</th><th>状态</th><th>过期</th><th>额度</th><th>允许模型</th><th>IP 白名单</th><th>RPM</th><th>分组</th><th>操作</th></tr></thead><tbody>${page.map((k) => {
      const p = k.policy || {}
      return `<tr><td><input type="checkbox" data-vk-sel="${esc(k.id)}" ${selected.has(k.id) ? 'checked' : ''}></td><td>${esc(k.name)}</td><td><code>${esc(k.prefix)}…</code></td><td>${esc(k.owner || '')}</td>
        <td>${k.revokedAt ? '<span class="badge">已撤销</span>' : k.enabled ? '<span class="badge ok">启用</span>' : '<span class="badge">停用</span>'}</td>
        <td>${fmtTime(p.expires_at)}</td><td>${p.quota ? fmt(p.quota) : '∞'}</td>
        <td>${(p.allowed_models || []).length ? (p.allowed_models || []).slice(0, 3).map((x) => `<span class="badge">${esc(x)}</span>`).join(' ') : '全部'}</td>
        <td>${(p.ip_allowlist || []).length ? (p.ip_allowlist || []).slice(0, 2).map((x) => `<span class="badge">${esc(x)}</span>`).join(' ') : '不限'}</td>
        <td>${p.rate_limit_rpm || '不限'}</td><td>${esc(p.grp || 'default')}</td>
        <td><button class="btn" data-vk-edit="${esc(k.id)}">策略</button> <button class="btn" data-vk-toggle="${esc(k.id)}" data-en="${k.enabled ? '1' : '0'}">${k.enabled ? '停用' : '启用'}</button> <button class="btn danger" data-vk-del="${esc(k.id)}">删除</button></td></tr>`
    }).join('')}</tbody></table>${pagerHtml(st, filtered.length)}` : '<div class="muted">暂无 Key</div>'
    bindPager($('#vk-list'), st, draw)
    $('#vk-check-all').onchange = (e) => { for (const k of page) e.target.checked ? selected.add(k.id) : selected.delete(k.id); draw() }
    $('#vk-list').querySelectorAll('[data-vk-sel]').forEach((i) => i.onchange = () => { i.checked ? selected.add(i.dataset.vkSel) : selected.delete(i.dataset.vkSel); draw() })
    $('#vk-bulk-del').style.display = selected.size ? '' : 'none'
    $('#vk-bulk-del').textContent = `批量删除 (${selected.size})`
    $('#vk-list').querySelectorAll('[data-vk-del]').forEach((b) => b.onclick = () => confirmDialog('彻底删除虚拟 Key ' + b.dataset.vkDel + '？此操作不可恢复', async () => {
      try { await api('/api/platform/virtual-keys/' + encodeURIComponent(b.dataset.vkDel), { method: 'DELETE' }); selected.delete(b.dataset.vkDel); toast('已删除'); load() } catch (e) { toast(e.message) }
    }))
    const byId = (id) => rows.find((x) => x.id === id)
    $('#vk-list').querySelectorAll('[data-vk-edit]').forEach((b) => b.onclick = () => editKey(byId(b.dataset.vkEdit)))
    $('#vk-list').querySelectorAll('[data-vk-toggle]').forEach((b) => b.onclick = async () => {
      try { await api('/api/platform/virtual-keys/' + encodeURIComponent(b.dataset.vkToggle), { method: 'PATCH', body: { enabled: b.dataset.en !== '1' } }); toast('已切换'); load() } catch (e) { toast(e.message) }
    })
    $('#vk-list').querySelectorAll('[data-vk-revoke]').forEach((b) => b.onclick = () => confirmDialog('撤销 Key ' + b.dataset.vkRevoke + '？', async () => {
      try { await api('/api/platform/virtual-keys/' + encodeURIComponent(b.dataset.vkRevoke), { method: 'PATCH', body: { revoke: true } }); toast('已撤销'); load() } catch (e) { toast(e.message) }
    }))
  }
  const form = (k) => {
    const p = (k && k.policy) || {}
    return `<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <div class="field"><label>名称</label><input id="vkf-name" value="${esc(k?.name || '')}" placeholder="如 手机端"></div>
      <div class="field"><label>有效期（天，0=永久）</label><input id="vkf-days" type="number" value="${p.expires_at ? Math.max(1, Math.ceil((p.expires_at - Date.now()) / 86400e3)) : 0}"></div>
      <div class="field"><label>额度（0=不限）</label><input id="vkf-quota" type="number" value="${p.quota || 0}"></div>
      <div class="field"><label>RPM 限流（0=不限）</label><input id="vkf-rpm" type="number" value="${p.rate_limit_rpm || 0}"></div>
      <div class="field"><label>分组</label><input id="vkf-grp" value="${esc(p.grp || 'default')}"></div>
      <div class="field"><label>允许模型（逗号分隔，空=全部）</label><input id="vkf-models" value="${esc((p.allowed_models || []).join(', '))}"></div>
      <div class="field"><label>IP 白名单（逗号/CIDR，空=不限）</label><input id="vkf-ips" value="${esc((p.ip_allowlist || []).join(', '))}"></div>
    </div>`
  }
  const readForm = (m) => ({
    name: m.body.querySelector('#vkf-name').value.trim() || '默认',
    expiresInDays: Number(m.body.querySelector('#vkf-days').value || 0),
    quota: Number(m.body.querySelector('#vkf-quota').value || 0),
    rateLimitRpm: Number(m.body.querySelector('#vkf-rpm').value || 0),
    grp: m.body.querySelector('#vkf-grp').value.trim() || 'default',
    allowedModels: m.body.querySelector('#vkf-models').value.split(',').map((x) => x.trim()).filter(Boolean),
    ipAllowlist: m.body.querySelector('#vkf-ips').value.split(',').map((x) => x.trim()).filter(Boolean),
  })
  const editKey = (k) => {
    const m = openModal(k ? '编辑 Key 策略 · ' + k.name : '新建 API Key', form(k) + `<div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-c>取消</button><button class="btn primary" data-ok>${k ? '保存策略' : '生成 Key'}</button></div>`, { width: '620px' })
    m.body.querySelector('[data-c]').onclick = m.close
    m.body.querySelector('[data-ok]').onclick = async () => {
      try {
        if (k) { await api('/api/platform/virtual-keys/' + encodeURIComponent(k.id), { method: 'PATCH', body: readForm(m) }); m.close(); toast('策略已保存'); load() }
        else {
          const r = await api('/api/platform/virtual-keys', { method: 'POST', body: readForm(m) })
          m.close()
          const m2 = openModal('新 Key 已生成（仅显示一次）', `<div class="muted" style="margin-bottom:8px">立即复制保存，关闭后无法再查看完整 secret：</div>
            <pre style="background:var(--line-soft);padding:10px;border-radius:6px;word-break:break-all">${esc(r.secret)}</pre>
            <div class="row" style="margin-top:10px;justify-content:flex-end"><button class="btn primary" data-ok>已复制</button></div>`, { width: '520px' })
          m2.body.querySelector('[data-ok]').onclick = m2.close
          load()
        }
      } catch (e) { toast(e.message) }
    }
  }
  $('#vk-bulk-del').onclick = () => confirmDialog(`彻底删除选中的 ${selected.size} 个虚拟 Key？此操作不可恢复`, async () => {
    for (const id of selected) { try { await api('/api/platform/virtual-keys/' + encodeURIComponent(id), { method: 'DELETE' }) } catch {} }
    toast(`已删除 ${selected.size} 个 Key`); selected.clear(); load()
  })
  $('#vk-new').onclick = () => editKey(null)
  $('#vk-q').oninput = () => { st.page = 1; draw() }
  $('#vk-state').onchange = () => { st.page = 1; draw() }
  const load = async () => { try { rows = (await api('/api/platform/virtual-keys')).data || []; draw() } catch (e) { $('#vk-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` } }
  await load()
})
// ---------------- 0.4.0 兑换码 ----------------

// ---------------- 0.4.0 通知公告 ----------------

// ---------------- 0.4.0 系统任务中心 ----------------

// ---------------- 0.4.0 订阅/钱包/用户组/排行/策略/性能/备份 ----------------
addPage('commerce', '订阅与钱包', async (main) => {
  main.innerHTML = `<div class="modal-tabs" id="cm-tabs"><button class="on" data-cm="sub">订阅</button><button data-cm="wallet">钱包流水</button><button data-cm="grp">用户组倍率</button><button data-cm="rank">用量排行</button></div><div id="cm-body" style="margin-top:10px"></div>`
  let cur = 'sub'
  const subP = loadPref('v040_subs', { page: 1, size: 15 }), walP = loadPref('v040_wallet', { page: 1, size: 15 }), grpP = loadPref('v040_grp', { page: 1, size: 15 })
  const draw = () => {
    document.querySelectorAll('#cm-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.cm === cur))
    if (cur === 'sub') {
      $('#cm-body').innerHTML = `<div class="card"><div class="row" style="gap:8px;align-items:flex-end"><input id="sb-u" placeholder="用户名" style="width:160px"><input id="sb-q" type="number" value="100" placeholder="额度" style="width:120px"><input id="sb-d" type="number" value="30" placeholder="天数" style="width:100px"><button class="btn primary" id="sb-add">创建订阅</button></div><div id="sb-list" style="margin-top:8px"></div></div>`
      $('#sb-add').onclick = async () => { try { await api('/api/subscriptions', { method: 'POST', body: { username: $('#sb-u').value.trim(), quota: Number($('#sb-q').value), days: Number($('#sb-d').value) } }); toast('已创建'); draw() } catch (e) { toast(e.message) } }
      renderServerTable($('#sb-list'), subP, '/api/subscriptions', [
        { t: 'ID', f: (r) => `<code>${esc(r.id)}</code>` }, { t: '用户', f: (r) => esc(r.username) },
        { t: '套餐', f: (r) => esc(r.plan_id || '自定义') }, { t: '额度', f: (r) => fmt(r.quota) },
        { t: '已用', f: (r) => fmt(r.used_quota) }, { t: '到期', f: (r) => esc(String(r.ends_at || '').slice(0, 10)) },
        { t: '状态', f: (r) => `<span class="badge ok">${esc(r.status)}</span>` },
      ], {}, { prefKey: 'v040_subs' })
    } else if (cur === 'wallet') {
      $('#cm-body').innerHTML = `<div class="card"><div class="row" style="gap:8px;align-items:flex-end"><input id="wt-u" placeholder="用户名" style="width:160px"><input id="wt-d" type="number" value="100" placeholder="变动额度" style="width:120px"><input id="wt-r" placeholder="原因" style="width:240px"><button class="btn primary" id="wt-add">调整额度</button></div><div id="wt-list" style="margin-top:8px"></div></div>`
      $('#wt-add').onclick = async () => { try { await api('/api/wallet/topup', { method: 'POST', body: { username: $('#wt-u').value.trim(), delta: Number($('#wt-d').value), reason: $('#wt-r').value.trim() } }); toast('已调整'); draw() } catch (e) { toast(e.message) } }
      renderServerTable($('#wt-list'), walP, '/api/wallet/transactions', [
        { t: '时间', f: (r) => esc(String(r.created_at || '').replace('T', ' ').slice(0, 19)) },
        { t: '用户', f: (r) => esc(r.username) }, { t: '变动', f: (r) => `<span class="${Number(r.delta) >= 0 ? 'badge ok' : 'badge'}">${r.delta >= 0 ? '+' : ''}${esc(r.delta)}</span>` },
        { t: '余额', f: (r) => fmt(r.balance_after) }, { t: '原因', f: (r) => esc(r.reason || '') }, { t: '操作人', f: (r) => esc(r.actor || '') },
      ], {}, { prefKey: 'v040_wallet' })
    } else if (cur === 'grp') {
      $('#cm-body').innerHTML = `<div class="card"><div class="row" style="gap:8px;align-items:flex-end"><input id="gp-g" value="default" placeholder="分组" style="width:140px"><input id="gp-m" value="*" placeholder="模型（*=全部）" style="width:160px"><input id="gp-x" type="number" step="0.01" value="1" placeholder="倍率" style="width:100px"><button class="btn primary" id="gp-add">保存分组倍率</button></div><div id="gp-list" style="margin-top:8px"></div></div>`
      $('#gp-add').onclick = async () => { try { await api('/api/user-groups', { method: 'POST', body: { grp: $('#gp-g').value.trim(), model_id: $('#gp-m').value.trim(), multiplier: Number($('#gp-x').value) } }); toast('已保存'); draw() } catch (e) { toast(e.message) } }
      renderServerTable($('#gp-list'), grpP, '/api/user-groups', [
        { t: '分组', f: (r) => esc(r.grp) }, { t: '倍率条数', f: (r) => r.rates }, { t: '平均倍率', f: (r) => Number(r.avg_multiplier || 0).toFixed(2) },
      ], {}, { prefKey: 'v040_grp' })
    } else {
      api('/api/analytics/rankings?days=7').then(async (r) => {
        $('#cm-body').innerHTML = `<div class="grid g3">
          ${['users','models','providers'].map((k) => `<div class="card"><h3 style="margin:0 0 6px">${k === 'users' ? '用户排行' : k === 'models' ? '模型排行' : '供应商排行'}</h3>
          <table><thead><tr><th>名称</th><th>请求</th><th>积分</th></tr></thead><tbody>${(r[k] || []).map((x) => `<tr><td><code>${esc(x.name || '—')}</code></td><td>${fmt(x.requests)}</td><td>${fmt(x.credit)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">暂无</td></tr>'}</tbody></table></div>`).join('')}
        </div>`
      }).catch((e) => { $('#cm-body').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` })
    }
  }
  document.querySelectorAll('#cm-tabs button').forEach((b) => b.onclick = () => { cur = b.dataset.cm; draw() })
  draw()
})

addPage('ops-center', '策略与运维', async (main) => {
  main.innerHTML = `<div class="modal-tabs" id="op-tabs"><button class="on" data-op="policy">请求策略</button><button data-op="perf">性能监控</button><button data-op="backup">备份恢复</button><button data-op="2fa">双因素认证</button></div><div id="op-body" style="margin-top:10px"></div>`
  let cur = 'policy'
  const polP = loadPref('v040_pol', { page: 1, size: 15 })
  const draw = () => {
    document.querySelectorAll('#op-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.op === cur))
    if (cur === 'policy') {
      $('#op-body').innerHTML = `<div class="card"><div class="row" style="gap:8px;align-items:flex-end"><input id="pl-t" placeholder="目标（* = 全部）" value="*" style="width:160px"><input id="pl-j" placeholder='策略 JSON，如 {"max_tokens":32000}' style="width:420px"><button class="btn primary" id="pl-add">新增策略</button></div><div id="pl-list" style="margin-top:8px"></div></div>`
      $('#pl-add').onclick = async () => { try { await api('/api/request-policies', { method: 'POST', body: { scope: 'global', target: $('#pl-t').value.trim(), policy: JSON.parse($('#pl-j').value || '{}') } }); toast('已保存'); draw() } catch (e) { toast(e.message) } }
      renderServerTable($('#pl-list'), polP, '/api/request-policies', [
        { t: 'ID', f: (r) => `<code>${esc(r.id)}</code>` }, { t: '范围', f: (r) => esc(r.scope) }, { t: '目标', f: (r) => esc(r.target) },
        { t: '策略', f: (r) => `<code>${esc(String(r.policy_json || '').slice(0, 100))}</code>` },
        { t: '优先级', f: (r) => r.priority }, { t: '状态', f: (r) => `<span class="badge ${r.enabled ? 'ok' : ''}">${r.enabled ? '启用' : '停用'}</span>` },
        { t: '操作', f: (r) => `<button class="btn danger" data-pl-del="${esc(r.id)}">删除</button>` },
      ], {}, { prefKey: 'v040_pol', onRendered: (rows, root) => root.querySelectorAll('[data-pl-del]').forEach((b) => b.onclick = async () => { try { await api('/api/request-policies/' + encodeURIComponent(b.dataset.plDel), { method: 'DELETE' }); toast('已删除'); draw() } catch (e) { toast(e.message) } }) })
    } else if (cur === 'perf') {
      api('/api/performance/metrics?minutes=60').then((r) => {
        const rows = r.data || []
        $('#op-body').innerHTML = `<div class="card"><h3 style="margin:0 0 6px">近 60 分钟性能（按 provider × model）</h3>
          <table><thead><tr><th>供应商</th><th>模型</th><th>请求</th><th>错误率</th><th>平均耗时 ms</th><th>Tokens</th><th>积分</th></tr></thead><tbody>${rows.map((x) => `<tr>
          <td>${esc(x.provider)}</td><td><code>${esc(x.model)}</code></td><td>${fmt(x.requests)}</td>
          <td>${(Number(x.error_rate || 0) * 100).toFixed(1)}%</td><td>${fmt(x.avg_latency_ms)}</td>
          <td>${fmt((x.input_tokens || 0) + (x.output_tokens || 0))}</td><td>${fmt(x.credit)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">暂无数据</td></tr>'}</tbody></table></div>`
      }).catch((e) => { $('#op-body').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` })
    } else if (cur === 'backup') {
      api('/api/backup').then((r) => {
        const rows = r.data || []
        $('#op-body').innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h3 style="margin:0">数据备份（不覆盖现有数据）</h3><button class="btn primary" id="bk-make">立即备份</button></div>
          <div style="margin-top:8px"><table><thead><tr><th>ID</th><th>大小</th><th>备注</th><th>时间</th><th>操作</th></tr></thead><tbody>${rows.map((x) => `<tr>
          <td><code>${esc(x.id)}</code></td><td>${fmt(x.bytes)} B</td><td>${esc(x.note || '')}</td>
          <td>${esc(String(x.created_at || '').replace('T',' ').slice(0,19))}</td>
          <td><button class="btn danger" data-bk-restore="${esc(x.id)}">恢复</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">暂无备份</td></tr>'}</tbody></table></div></div>`
        $('#bk-make').onclick = async () => { try { await api('/api/backup', { method: 'POST', body: {} }); toast('备份已创建'); draw() } catch (e) { toast(e.message) } }
        $('#op-body').querySelectorAll('[data-bk-restore]').forEach((b) => b.onclick = () => confirmDialog('恢复备份 ' + b.dataset.bkRestore + '？当前数据库将被替换为该副本', async () => { try { await api('/api/backup/restore', { method: 'POST', body: { id: b.dataset.bkRestore } }); toast('已恢复，请刷新页面') } catch (e) { toast(e.message) } }))
      }).catch((e) => { $('#op-body').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` })
    } else {
      api('/api/auth/2fa/status').then((s) => {
        $('#op-body').innerHTML = `<div class="card"><h3 style="margin:0 0 8px">TOTP 双因素认证</h3><div class="muted" style="margin-bottom:8px">当前状态：${s.enabled ? '<span class="badge ok">已启用</span>' : '<span class="badge">未启用</span>'}</div>
          <div class="row" style="gap:8px"><button class="btn primary" id="tf-enroll">生成密钥</button><input id="tf-code" placeholder="6 位验证码" style="width:140px"><button class="btn" id="tf-verify">启用/关闭验证</button></div>
          <div id="tf-out" style="margin-top:10px"></div></div>`
        $('#tf-enroll').onclick = async () => { try { const r = await api('/api/auth/2fa/enroll', { method: 'POST' }); $('#tf-out').innerHTML = `<div class="muted">密钥：<code>${esc(r.secret)}</code></div><pre style="background:var(--line-soft);padding:8px;border-radius:6px">${esc(r.otpauth_uri)}</pre><div class="muted">恢复码：${esc((r.recovery_codes || []).join(', '))}</div>` } catch (e) { toast(e.message) } }
        $('#tf-verify').onclick = async () => { try { const r = await api(s.enabled ? '/api/auth/2fa/disable' : '/api/auth/2fa/verify', { method: 'POST', body: { code: $('#tf-code').value.trim() } }); toast(r.ok ? '成功' : (r.error || '失败')); draw() } catch (e) { toast(e.message) } }
      }).catch((e) => { $('#op-body').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` })
    }
  }
  document.querySelectorAll('#op-tabs button').forEach((b) => b.onclick = () => { cur = b.dataset.op; draw() })
  draw()
})
// ---------------- 0.4.0 认证增强：Passkey + OIDC ----------------
addPage('auth-passkey', 'Passkey 与 OIDC', async (main) => {
  main.innerHTML = `<div class="sub">Passkey（WebAuthn）无密码登录与 OIDC 第三方身份绑定</div>
    <div class="modal-tabs" id="au-tabs"><button class="on" data-au="pk">Passkey</button><button data-au="oidc">OIDC 提供方</button></div>
    <div id="au-body" style="margin-top:10px"></div>`
  let cur = 'pk'
  const draw = () => {
    document.querySelectorAll('#au-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.au === cur))
    if (cur === 'pk') {
      $('#au-body').innerHTML = `<div class="card"><div class="row" style="gap:8px"><button class="btn primary" id="pk-reg">注册 Passkey</button><button class="btn" id="pk-del">删除选中</button><span class="muted">浏览器需支持 WebAuthn（HTTPS 或 localhost）</span></div>
        <div id="pk-out" style="margin-top:8px"></div><div id="pk-list" style="margin-top:10px"></div></div>`
      const load = async () => {
        const r = await api('/api/auth/passkeys')
        const rows = r.data || []
        $('#pk-list').innerHTML = rows.length ? `<table><thead><tr><th style="width:30px"><input type="checkbox" class="pk-sel-all"></th><th>ID</th><th>设备</th><th>签名计数</th><th>创建时间</th></tr></thead><tbody>${rows.map((k) => `<tr>
          <td><input type="checkbox" class="pk-sel" value="${esc(k.id)}"></td><td><code>${esc(k.credential_id.slice(0, 24))}…</code></td>
          <td>${esc(k.device_name || '')}</td><td>${k.sign_count}</td><td>${esc(String(k.created_at || '').replace('T',' ').slice(0,19))}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">尚未注册 Passkey</div>'
      }
      $('#pk-reg').onclick = async () => {
        try {
          if (!window.PublicKeyCredential) { toast('当前浏览器不支持 WebAuthn'); return }
          const b = await api('/api/auth/passkeys/register/begin', { method: 'POST', body: { origin: location.origin } })
          const opts = { ...b, challenge: Uint8Array.from(atob(b.challenge.replace(/-/g,'+').replace(/_/g,'/')), (c) => c.charCodeAt(0)),
            user: { ...b.user, id: Uint8Array.from(atob(b.user.id.replace(/-/g,'+').replace(/_/g,'/')), (c) => c.charCodeAt(0)) } }
          const cred = await navigator.credentials.create({ publicKey: opts })
          const buf = (v) => btoa(String.fromCharCode(...new Uint8Array(v))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
          const r = await api('/api/auth/passkeys/register/finish', { method: 'POST', body: { origin: location.origin,
            id: cred.id, rawId: buf(cred.rawId), type: cred.type,
            response: { clientDataJSON: buf(cred.response.clientDataJSON), attestationObject: buf(cred.response.attestationObject) } } })
          if (!r.ok) { toast(r.error || '注册失败'); return }
          toast('Passkey 注册成功'); load()
        } catch (e) { toast('注册失败：' + e.message) }
      }
      $('#pk-del').onclick = async () => {
        const ids = [...document.querySelectorAll('.pk-sel:checked')].map((x) => x.value)
        if (!ids.length) return
        confirmDialog(`删除选中的 ${ids.length} 个 Passkey？`, async () => {
          for (const id of ids) await api('/api/auth/passkeys/' + encodeURIComponent(id), { method: 'DELETE' })
          toast('已删除'); load()
        })
      }
      load().catch((e) => { $('#pk-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` })
    } else {
      $('#au-body').innerHTML = `<div class="card"><div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap">
        <input id="oi-id" placeholder="提供方 ID（如 corp-oidc）" style="width:180px">
        <input id="oi-iss" placeholder="Issuer URL" style="width:280px">
        <input id="oi-cid" placeholder="Client ID" style="width:160px">
        <input id="oi-sec" type="password" placeholder="Client Secret" style="width:180px">
        <input id="oi-red" placeholder="Redirect URI" style="width:240px">
        <button class="btn primary" id="oi-add">保存提供方</button></div><div id="oi-list" style="margin-top:10px"></div></div>`
      $('#oi-add').onclick = async () => {
        try { await api('/api/oidc/providers', { method: 'POST', body: { id: $('#oi-id').value.trim(), issuer: $('#oi-iss').value.trim(), client_id: $('#oi-cid').value.trim(), client_secret: $('#oi-sec').value, redirect_uri: $('#oi-red').value.trim() } }); toast('已保存'); load() } catch (e) { toast(e.message) }
      }
      const load = async () => {
        const r = await api('/api/oidc/providers')
        const rows = r.data || []
        $('#oi-list').innerHTML = rows.length ? `<table><thead><tr><th>ID</th><th>Issuer</th><th>Client ID</th><th>Redirect URI</th><th>状态</th><th>操作</th></tr></thead><tbody>${rows.map((p) => `<tr>
          <td><code>${esc(p.id)}</code></td><td>${esc(p.issuer)}</td><td>${esc(p.client_id)}</td><td>${esc(p.redirect_uri)}</td>
          <td>${p.enabled ? '<span class="badge ok">启用</span>' : '<span class="badge">停用</span>'}</td>
          <td><button class="btn" data-oi-start="${esc(p.id)}">测试发起</button> <button class="btn danger" data-oi-del="${esc(p.id)}">删除</button></td></tr>`).join('')}</tbody></table>` : '<div class="muted">尚未配置 OIDC 提供方</div>'
        $('#oi-list').querySelectorAll('[data-oi-del]').forEach((b) => b.onclick = () => api('/api/oidc/providers/' + encodeURIComponent(b.dataset.oiDel), { method: 'DELETE' }).then(() => { toast('已删除'); load() }))
        $('#oi-list').querySelectorAll('[data-oi-start]').forEach((b) => b.onclick = async () => {
          try { const r = await api('/api/oidc/start', { method: 'POST', body: { provider: b.dataset.oiStart } }); window.open(r.authorizationUrl, '_blank') } catch (e) { toast(e.message) }
        })
      }
      load().catch((e) => { $('#oi-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` })
    }
  }
  document.querySelectorAll('#au-tabs button').forEach((b) => b.onclick = () => { cur = b.dataset.au; draw() })
  draw()
})
// 模块化页面注册（frontend/js/pages/*，零构建原生模块）
for (const mod of ['./js/pages/redemptions.js','./js/pages/notifications.js','./js/pages/system-tasks.js']) {
  try { const m = await import(mod); m.register() } catch (e) { console.error('页面模块加载失败', mod, e) }
}

// ---------------- 路由 ----------------
async function boot() {
  try {
    const me = await api('/api/me')
    state.user = me.user
    if (me.user.mustChangePassword) { state.user = me.user; return renderChangePassword() }
  } catch (e) {
    if (e && e.status === 403 && e.data && e.data.code === 'must_change_password') return renderChangePassword()
    // token 失效（401/403）必须清掉旧 token 与免密标记，否则 renderLogin 会再次触发 boot 形成无限重绘
    if (e && (e.status === 401 || e.status === 403)) {
      state.token = ''
      try { localStorage.removeItem('ca_token'); localStorage.removeItem('ca_remember_until') } catch {}
    }
    return renderLogin()
  }
  loadTabs()
  const cur = currentTabId()
  tabState.active = cur
  if (!tabState.tabs.includes(cur)) tabState.tabs.push(cur)
  saveTabs()
  buildShell()
  await showTab(cur, { force: true })
}
window.addEventListener('hashchange', () => { if (suppressHash) return; if (!state.token) return; if (!ELS) return; const id = currentTabId(); if (id !== tabState.active) showTab(id) })
startApp()
