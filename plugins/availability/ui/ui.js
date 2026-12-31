// 可用性列表插件前端模块：可用/不可用 账号 + 可用/不可用 模型。
export function mount(root, ctx) {
  root.innerHTML =
    '<section class="card">' +
    '<div class="card-head"><div><h3>可用性列表</h3>' +
    '<p>按账号与模型两个维度列出可用 / 不可用清单及原因；数据来自可用性列表插件后端。</p></div>' +
    '<div class="row-actions">' +
    '<button class="btn small-btn subtle" data-av="refresh">刷新</button>' +
    '<button class="btn small-btn primary" data-av="probe">立即检测</button>' +
    '</div></div><div class="card-body" id="av-body"><span class="muted">加载中…</span></div></section>';
  const body = root.querySelector('#av-body');
  let alive = true;

  function row(cells) {
    return '<tr>' + cells.map((c) => '<td>' + c + '</td>').join('') + '</tr>';
  }
  function t(name, rows, head) {
    if (!rows || !rows.length) return '<p class="muted">' + ctx.esc(name) + '：无</p>';
    return '<h4>' + ctx.esc(name) + '（' + rows.length + '）</h4><div class="table-wrap"><table class="table"><thead><tr>' +
      head.map((h) => '<th>' + ctx.esc(h) + '</th>').join('') + '</tr></thead><tbody>' +
      rows.map(row).join('') + '</tbody></table></div>';
  }

  async function load() {
    try {
      const d = await ctx.api('/api/plugins/availability/overview');
      if (!alive || !body) return;
      const accAv = (d.accounts && d.accounts.available) || [];
      const accUn = (d.accounts && d.accounts.unavailable) || [];
      const modAv = (d.models && d.models.available) || [];
      const modUn = (d.models && d.models.unavailable) || [];
      let html = '<div class="kpi-grid" style="margin-bottom:12px">' +
        '<div class="kpi"><div class="kpi-label">可用账号</div><div class="kpi-value">' + accAv.length + '</div></div>' +
        '<div class="kpi"><div class="kpi-label">不可用账号</div><div class="kpi-value">' + accUn.length + '</div></div>' +
        '<div class="kpi"><div class="kpi-label">可用模型</div><div class="kpi-value">' + modAv.length + '</div></div>' +
        '<div class="kpi"><div class="kpi-label">不可用模型</div><div class="kpi-value">' + modUn.length + '</div></div>' +
        '</div>';
      html += t('可用账号', accAv.map((a) => [ctx.esc(a.platform || ''), ctx.esc(a.account || a.accountId || ''), ctx.esc(a.status || ''), ctx.esc(a.lastProbeAt || '—')]), ['平台', '账号', '状态', '最近检测']);
      html += t('不可用账号', accUn.map((a) => [ctx.esc(a.platform || ''), ctx.esc(a.account || a.accountId || ''), ctx.esc(a.status || ''), ctx.esc(a.reason || '')]), ['平台', '账号', '状态', '原因']);
      html += t('可用模型', modAv.map((m) => [ctx.esc(m.id || ''), ctx.esc(m.platformName || m.platform || ''), String(m.availableCount || 0) + ' / ' + String(m.accounts || 0), m.isFree ? '免费' : '收费']), ['模型', '平台', '可用账号', '类型']);
      html += t('不可用模型', modUn.map((m) => [ctx.esc(m.id || ''), ctx.esc(m.platformName || m.platform || ''), ctx.esc(m.reason || ''), ctx.esc(m.error || '')]), ['模型', '平台', '原因', '说明']);
      body.innerHTML = html;
    } catch (e) {
      if (body && alive) body.innerHTML = '<span class="muted">加载失败：' + ctx.esc(e.message || String(e)) + '</span>';
    }
  }

  root.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-av]');
    if (!btn) return;
    const act = btn.getAttribute('data-av');
    if (act === 'refresh') {
      await load();
    } else if (act === 'probe') {
      try {
        btn.disabled = true;
        await ctx.api('/api/plugins/availability/probe', { method: 'POST', body: {} });
        ctx.toast && ctx.toast('检测完成', '已刷新可用性列表');
        await load();
      } catch (e) {
        ctx.toast && ctx.toast('检测失败', e.message || String(e), 'error');
      } finally {
        btn.disabled = false;
      }
    }
  });

  load();
  return () => { alive = false; };
}
