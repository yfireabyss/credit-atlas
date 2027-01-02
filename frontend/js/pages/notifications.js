import { api, $, el, esc, fmt, toast } from '../api.js'
import { openModal, confirmDialog, promptDialog } from '../components.js'
import { loadPref, savePref, buildQuery, renderServerTable } from '../table.js'

export function register() {
  globalThis.__ATLAS_ADD_PAGE__('notifications', '通知公告', async (main) => {
  main.innerHTML = `<div class="sub">系统公告与维护通知；管理员发布，所有用户可查看并标记已读</div>
    <div class="card"><div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap">
      <input id="nt-title" placeholder="标题" style="width:220px"><input id="nt-body" placeholder="内容" style="width:360px">
      <select id="nt-level"><option value="info">info</option><option value="warn">warn</option><option value="error">error</option></select>
      <button class="btn primary" id="nt-add">发布通知</button></div></div>
    <div class="card" style="margin-top:12px"><div id="nt-list"></div></div>`
  $('#nt-add').onclick = async () => {
    try { await api('/api/notifications', { method: 'POST', body: { title: $('#nt-title').value.trim(), body: $('#nt-body').value.trim(), level: $('#nt-level').value } }); toast('已发布'); $('#nt-title').value=''; $('#nt-body').value=''; load() } catch (e) { toast(e.message) }
  }
  let pref = loadPref('notifications', { page: 1, size: 15 })
  const load = () => renderServerTable($('#nt-list'), pref, '/api/notifications', [
    { t: '级别', f: (r) => `<span class="badge ${r.level==='error'?'':'ok'}">${esc(r.level)}</span>` },
    { t: '标题', f: (r) => esc(r.title) },
    { t: '内容', f: (r) => esc(String(r.body || '').slice(0, 120)) },
    { t: '时间', f: (r) => esc(String(r.created_at || '').replace('T',' ').slice(0,19)) },
    { t: '操作', f: (r) => `<button class="btn" data-nt-read="${esc(r.id)}">标记已读</button>` },
  ], {}, { prefKey: 'notifications', onRendered: (rows, root) => root.querySelectorAll('[data-nt-read]').forEach((b) => b.onclick = async () => { try { await api('/api/notifications/' + encodeURIComponent(b.dataset.ntRead) + '/read', { method: 'POST' }); toast('已标记已读') } catch (e) { toast(e.message) } }) })
  await load()
})

}
