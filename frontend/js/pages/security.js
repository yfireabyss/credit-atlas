import { state, $, el, esc, fmt, api, toast } from '../api.js'
import { pagerHtml, bindPager, slicePage, openModal, confirmDialog, promptDialog } from '../components.js'
import { loadPref, savePref, buildQuery, renderServerTable } from '../table.js'

// ---------------- 安全与运维（IP 黑白名单 / Guardrails / SSRF / Webhook） ----------------
export function register() { globalThis.__ATLAS_ADD_PAGE__('security', '安全与运维', async (main) => {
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
}
