import { state, $, el, esc, fmt, api, toast } from '../api.js'
import { pagerHtml, bindPager, slicePage, openModal, confirmDialog, promptDialog } from '../components.js'
import { loadPref, savePref, buildQuery, renderServerTable } from '../table.js'

// ---------------- 使用日志 ----------------
export function register() { globalThis.__ATLAS_ADD_PAGE__('logs', '使用日志', async (main) => {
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
}
