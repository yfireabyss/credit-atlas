import { state, $, el, esc, fmt, api, toast } from '../api.js'
import { pagerHtml, bindPager, slicePage, openModal, confirmDialog, promptDialog } from '../components.js'
import { loadPref, savePref, buildQuery, renderServerTable } from '../table.js'

// ---------------- 可用性清单（模型 × 平台，失败分类/恢复时间/并行恢复线） ----------------
export function register() { globalThis.__ATLAS_ADD_PAGE__('availability', '可用性清单', async (main) => {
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
}
