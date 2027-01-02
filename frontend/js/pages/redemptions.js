import { api, $, el, esc, fmt, toast } from '../api.js'
import { openModal, confirmDialog, promptDialog } from '../components.js'
import { loadPref, savePref, buildQuery, renderServerTable } from '../table.js'

export function register() {
  globalThis.__ATLAS_ADD_PAGE__('redemptions', '兑换码', async (main) => {
  main.innerHTML = `<div class="sub">批量生成兑换码、设置额度/有效期/最大使用次数；用户可用兑换码自助充值</div>
    <div class="card"><div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap">
      <div class="field"><label>数量</label><input id="rc-count" type="number" value="1" style="width:80px"></div>
      <div class="field"><label>额度</label><input id="rc-quota" type="number" value="100" style="width:100px"></div>
      <div class="field"><label>最大使用次数</label><input id="rc-uses" type="number" value="1" style="width:100px"></div>
      <div class="field"><label>有效期（天，0=永久）</label><input id="rc-days" type="number" value="30" style="width:120px"></div>
      <button class="btn primary" id="rc-gen">生成兑换码</button></div>
      <div id="rc-out" style="margin-top:10px"></div></div>
    <div class="card" style="margin-top:12px"><div class="row" style="justify-content:space-between"><h2 style="margin:0">兑换码列表</h2><button class="btn" id="rc-refresh">刷新</button></div><div id="rc-list" style="margin-top:8px"></div></div>`
  $('#rc-gen').onclick = async () => {
    try {
      const r = await api('/api/redemption-codes', { method: 'POST', body: { count: Number($('#rc-count').value), quota: Number($('#rc-quota').value), maxUses: Number($('#rc-uses').value), expiresInDays: Number($('#rc-days').value) } })
      $('#rc-out').innerHTML = `<pre style="background:var(--line-soft);padding:10px;border-radius:6px;white-space:pre-wrap">${esc(r.codes.join('\n'))}</pre>`
      toast(`已生成 ${r.count} 个兑换码`); load()
    } catch (e) { toast(e.message) }
  }
  let pref = loadPref('redemptions', { page: 1, size: 15 })
  const load = () => renderServerTable($('#rc-list'), pref, '/api/redemption-codes', [
    { t: 'ID', f: (r) => `<code>${esc(r.id)}</code>` },
    { t: '额度', f: (r) => fmt(r.quota) },
    { t: '已用额度', f: (r) => fmt(r.used_quota) },
    { t: '使用次数', f: (r) => `${r.used_count}/${r.max_uses}` },
    { t: '到期', f: (r) => r.expires_at_ms ? new Date(r.expires_at_ms).toLocaleString() : '永久' },
    { t: '创建人', f: (r) => esc(r.created_by || '') },
    { t: '创建时间', f: (r) => esc(String(r.created_at || '').replace('T',' ').slice(0,19)) },
  ], {}, { prefKey: 'redemptions' })
  $('#rc-refresh').onclick = load
  await load()
})

}
