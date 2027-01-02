import { state, $, el, esc, fmt, api, toast } from '../api.js'
import { pagerHtml, bindPager, slicePage, openModal, confirmDialog, promptDialog } from '../components.js'
import { loadPref, savePref, buildQuery, renderServerTable } from '../table.js'

// ---------------- API Key 生命周期（独立栏目：过期/额度/允许模型/IP 白名单/限流/分组） ----------------
export function register() { globalThis.__ATLAS_ADD_PAGE__('vkeys', 'API Key 管理', async (main) => {
  main.innerHTML = `<div class="sub">虚拟 Key 全生命周期：过期时间、额度、允许模型、IP 白名单、RPM 限流与分组；secret 仅创建时显示一次</div>
    <div class="card"><div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="row" style="gap:8px"><input id="vk-q" placeholder="搜索名称 / 前缀 / 归属" style="width:220px">
        <select id="vk-state"><option value="">全部状态</option><option value="enabled">启用</option><option value="disabled">停用</option><option value="revoked">已撤销</option></select></div>
      <div class="row"><button class="btn danger" id="vk-bulk-del" style="display:none">批量删除</button><button class="btn primary" id="vk-new">新建 Key</button></div></div>
      <div id="vk-list"></div></div>`
  let rows = [], st = loadPref('vkeys', { page: 1, size: 15 }), selected = new Set()
  const fmtTime = (v) => v ? new Date(Number(v)).toLocaleString() : '永不过期'
  const draw = async () => {
    const resp = await api('/api/platform/virtual-keys?' + buildQuery(st))
    const page = resp.data || [], total = resp.total ?? page.length
    rows = page
    $('#vk-list').innerHTML = total ? `<table><thead><tr><th style="width:30px"><input type="checkbox" id="vk-check-all" ${page.length && page.every((k) => selected.has(k.id)) ? 'checked' : ''}></th><th>名称</th><th>前缀</th><th>归属</th><th>状态</th><th>过期</th><th>额度</th><th>允许模型</th><th>IP 白名单</th><th>RPM</th><th>分组</th><th>操作</th></tr></thead><tbody>${page.map((k) => {
      const p = k.policy || {}
      return `<tr><td><input type="checkbox" data-vk-sel="${esc(k.id)}" ${selected.has(k.id) ? 'checked' : ''}></td><td>${esc(k.name)}</td><td><code>${esc(k.prefix)}…</code></td><td>${esc(k.owner || '')}</td>
        <td>${k.revokedAt ? '<span class="badge">已撤销</span>' : k.enabled ? '<span class="badge ok">启用</span>' : '<span class="badge">停用</span>'}</td>
        <td>${fmtTime(p.expires_at)}</td><td>${p.quota ? fmt(p.quota) : '∞'}</td>
        <td>${(p.allowed_models || []).length ? (p.allowed_models || []).slice(0, 3).map((x) => `<span class="badge">${esc(x)}</span>`).join(' ') : '全部'}</td>
        <td>${(p.ip_allowlist || []).length ? (p.ip_allowlist || []).slice(0, 2).map((x) => `<span class="badge">${esc(x)}</span>`).join(' ') : '不限'}</td>
        <td>${p.rate_limit_rpm || '不限'}</td><td>${esc(p.grp || 'default')}</td>
        <td><button class="btn" data-vk-edit="${esc(k.id)}">策略</button> <button class="btn" data-vk-toggle="${esc(k.id)}" data-en="${k.enabled ? '1' : '0'}">${k.enabled ? '停用' : '启用'}</button> <button class="btn danger" data-vk-del="${esc(k.id)}">删除</button></td></tr>`
    }).join('')}</tbody></table>${pagerHtml({ page: resp.page, size: resp.pageSize }, total)}` : '<div class="muted">暂无 Key</div>'
    st.page = resp.page; st.size = resp.pageSize; savePref('vkeys', st)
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
  $('#vk-q').oninput = () => { st.page = 1; st.q = $('#vk-q').value.trim(); savePref('vkeys', st); draw() }
  $('#vk-state').onchange = () => { st.page = 1; st.state = $('#vk-state').value; savePref('vkeys', st); draw() }
  const load = async () => { try { rows = (await api('/api/platform/virtual-keys')).data || []; draw() } catch (e) { $('#vk-list').innerHTML = `<div class="muted">加载失败：${esc(e.message)}</div>` } }
  await load()
})
}
