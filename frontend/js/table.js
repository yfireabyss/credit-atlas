/** 0.4.0 服务端分页表格：15/30/50 + 首页/尾页/跳转 + 排序与筛选偏好持久化 */
import { esc, fmt, api } from './api.js'

export function loadPref(key, fallback = {}) {
  try { return { ...fallback, ...JSON.parse(localStorage.getItem('atlas.pref.' + key) || '{}') } } catch { return { ...fallback } }
}
export function savePref(key, val) {
  try { localStorage.setItem('atlas.pref.' + key, JSON.stringify(val)) } catch {}
}
export function buildQuery(pref, extra = {}) {
  const p = new URLSearchParams()
  p.set('page', String(pref.page || 1)); p.set('pageSize', String(pref.size || 15))
  if (pref.q) p.set('q', pref.q)
  if (pref.sort) { p.set('sort', pref.sort); p.set('order', pref.order || 'asc') }
  for (const [k, v] of Object.entries(extra)) if (v !== '' && v !== undefined && v !== null) p.set(k, String(v))
  return p.toString()
}
export function serverPagerHtml(resp) {
  const total = Number(resp.total || 0), page = Number(resp.page || 1), pageSize = Number(resp.pageSize || 15), pages = Number(resp.pages || Math.max(1, Math.ceil(total / pageSize)))
  const from = total ? (page - 1) * pageSize + 1 : 0, to = Math.min(total, page * pageSize)
  const win = []
  const start = Math.max(1, Math.min(page - 2, pages - 4))
  for (let i = start; i <= Math.min(pages, start + 4); i++) win.push(i)
  return `<div class="pager" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 0;font-size:12px">
    <span class="muted">共 ${fmt(total)} 条，当前 ${from}-${to} 条</span><span style="flex:1"></span>
    <label class="muted">每页 <select class="pg-size">${[15,30,50].map((n) => `<option value="${n}" ${n === pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <button class="btn pg-first" ${page <= 1 ? 'disabled' : ''}>首页</button>
    <button class="btn pg-prev" ${page <= 1 ? 'disabled' : ''}>上一页</button>
    ${win.map((n) => `<button class="btn pg-go ${n === page ? 'primary' : ''}" data-p="${n}">${n}</button>`).join('')}
    <button class="btn pg-next" ${page >= pages ? 'disabled' : ''}>下一页</button>
    <button class="btn pg-last" ${page >= pages ? 'disabled' : ''}>尾页</button>
    <span class="muted">第 <input class="pg-jump" type="number" min="1" max="${pages}" value="${page}" style="width:52px;padding:3px 5px"> / ${pages} 页</span>
    <button class="btn pg-jump-btn">跳转</button>
  </div>`
}
export function bindServerPager(root, pref, reload) {
  const set = (fn) => { fn(); savePref(pref._key, pref); reload() }
  const sz = root.querySelector('.pg-size'); if (sz) sz.onchange = () => set(() => { pref.size = Number(sz.value); pref.page = 1 })
  const jump = () => { const v = Number(root.querySelector('.pg-jump')?.value); if (Number.isFinite(v)) set(() => { pref.page = Math.max(1, v) }) }
  const b = (sel, fn) => { const e = root.querySelector(sel); if (e) e.onclick = () => set(fn) }
  b('.pg-first', () => { pref.page = 1 })
  b('.pg-prev', () => { pref.page = Math.max(1, pref.page - 1) })
  b('.pg-next', () => { pref.page++ })
  b('.pg-last', () => { pref.page = 999999 })
  b('.pg-jump-btn', jump)
  const ji = root.querySelector('.pg-jump'); if (ji) ji.onkeydown = (e) => { if (e.key === 'Enter') jump() }
  root.querySelectorAll('.pg-go').forEach((e) => e.onclick = () => set(() => { pref.page = Number(e.dataset.p) }))
}
/** 通用服务端表格渲染器 */
export async function renderServerTable(root, pref, apiPath, columns, extra = {}, opts = {}) {
  pref._key = opts.prefKey || apiPath
  try {
    const resp = await api(apiPath + '?' + buildQuery(pref, extra))
    const rows = resp.data || []
    root.innerHTML = (rows.length ? `<table><thead><tr>${(opts.selectable ? '<th style="width:30px"><input type="checkbox" class="st-all"></th>' : '')}${columns.map((c) => `<th${c.sort ? ` class="st-sort" data-sort="${esc(c.sort)}" style="cursor:pointer"` : ''}>${esc(c.t)}${pref.sort === c.sort ? (pref.order === 'asc' ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead><tbody>${rows.map((r, i) => `<tr>${opts.selectable ? `<td><input type="checkbox" class="st-sel" data-i="${i}"></td>` : ''}${columns.map((c) => `<td>${c.f(r, i)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : `<div class="muted">${esc(opts.empty || '暂无数据')}</div>`) + serverPagerHtml(resp)
    bindServerPager(root, pref, () => renderServerTable(root, pref, apiPath, columns, extra, opts))
    root.querySelectorAll('.st-sort').forEach((h) => h.onclick = () => { pref.sort = h.dataset.sort; pref.order = pref.sort === pref.order ? (pref.order === 'asc' ? 'desc' : 'asc') : 'asc'; pref.page = 1; savePref(pref._key, pref); renderServerTable(root, pref, apiPath, columns, extra, opts) })
    if (opts.onRendered) opts.onRendered(rows, root)
    return rows
  } catch (e) { root.innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>`; return [] }
}
