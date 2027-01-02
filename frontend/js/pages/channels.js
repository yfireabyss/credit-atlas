import { state, $, el, esc, fmt, api, toast } from '../api.js'
import { pagerHtml, bindPager, slicePage, openModal, confirmDialog, promptDialog } from '../components.js'
import { loadPref, savePref, buildQuery, renderServerTable } from '../table.js'

// ---------------- 渠道管理 ----------------
export function register() { globalThis.__ATLAS_ADD_PAGE__('channels', '渠道管理', async (main) => {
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
}
