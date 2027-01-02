import { state, $, el, esc, fmt, api, toast } from '../api.js'
import { pagerHtml, bindPager, slicePage, openModal, confirmDialog, promptDialog } from '../components.js'
import { loadPref, savePref, buildQuery, renderServerTable } from '../table.js'

// ---------------- 用户与积分 ----------------
export function register() { globalThis.__ATLAS_ADD_PAGE__('users', '用户与积分', async (main) => {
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
}
