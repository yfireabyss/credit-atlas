import { api, $, el, esc, fmt, toast } from '../api.js'
import { openModal, confirmDialog, promptDialog } from '../components.js'
import { loadPref, savePref, buildQuery, renderServerTable } from '../table.js'

export function register() {
  globalThis.__ATLAS_ADD_PAGE__('system-tasks', '系统任务', async (main) => {
  main.innerHTML = `<div class="sub">后台任务队列：模型元数据同步、亲和缓存清理、可用性探测与批量操作</div>
    <div class="card"><div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap">
      <select id="tk-kind"><option value="sync_model_metadata">同步模型元数据</option><option value="prune_affinity">清理过期亲和缓存</option></select>
      <button class="btn primary" id="tk-add">创建任务</button><button class="btn" id="tk-run">执行待办任务</button></div></div>
    <div class="card" style="margin-top:12px"><div id="tk-list"></div></div>`
  $('#tk-add').onclick = async () => { try { await api('/api/system-tasks', { method: 'POST', body: { kind: $('#tk-kind').value } }); toast('已创建'); load() } catch (e) { toast(e.message) } }
  $('#tk-run').onclick = async () => { try { const r = await api('/api/system-tasks/run', { method: 'POST', body: { limit: 10 } }); toast(`执行 ${r.ran} 个任务`); load() } catch (e) { toast(e.message) } }
  let pref = loadPref('system-tasks', { page: 1, size: 15 })
  const load = () => renderServerTable($('#tk-list'), pref, '/api/system-tasks', [
    { t: 'ID', f: (r) => `<code>${esc(r.id)}</code>` },
    { t: '类型', f: (r) => esc(r.kind) },
    { t: '状态', f: (r) => `<span class="badge ${r.state==='done'?'ok':''}">${esc(r.state)}</span>` },
    { t: '尝试', f: (r) => r.attempts },
    { t: '错误', f: (r) => esc(String(r.last_error || '').slice(0, 100)) },
    { t: '创建时间', f: (r) => esc(String(r.created_at || '').replace('T',' ').slice(0,19)) },
  ], {}, { prefKey: 'system-tasks' })
  await load()
})
}
