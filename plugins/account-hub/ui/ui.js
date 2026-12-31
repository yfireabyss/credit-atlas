// 账号中枢前端模块：跨平台账号汇总 + 按平台管理入口。
export function mount(root, ctx) {
  root.innerHTML = '<section class="card"><div class="card-head"><div><h3>账号中枢</h3><p>各平台账号统一入口：汇总视图与按平台管理。</p></div><button class="btn small-btn" id="ah-refresh">' + ctx.icon('refresh', 13) + '刷新</button></div><div class="card-body" id="ah-body"><span class="muted">加载中…</span></div></section>';
  var body = document.getElementById('ah-body');
  function esc(v) { return ctx.esc(v); }
  function load() {
    Promise.all([
      ctx.api('/api/plugins/account-hub/summary'),
      ctx.api('/api/platform/accounts'),
    ]).then(function (res) {
      var sum = res[0] || {}, all = (res[1] && (res[1].accounts || res[1].data)) || [];
      var totals = sum.totals || {}, platforms = sum.platforms || [];
      var html = '<div class="kpi-grid" style="margin-bottom:14px">'
        + '<div class="kpi"><div class="kpi-top">账号总数</div><div class="kpi-value">' + ctx.esc(totals.accounts || 0) + '</div></div>'
        + '<div class="kpi"><div class="kpi-top">已启用</div><div class="kpi-value">' + ctx.esc(totals.enabled || 0) + '</div></div>'
        + '<div class="kpi"><div class="kpi-top">健康</div><div class="kpi-value">' + ctx.esc(totals.healthy || 0) + '</div></div>'
        + '<div class="kpi"><div class="kpi-top">平台数</div><div class="kpi-value">' + ctx.esc(totals.platforms || 0) + '</div></div></div>';
      html += '<div class="card"><div class="card-head"><div><h3>按平台管理</h3><p>添加账号跳转对应插件的授权/导入流程；账号明细与启停在「账号管理」页。</p></div></div><div class="card-body"><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>平台</th><th>账号</th><th>启用/健康</th><th>能力</th><th>操作</th></tr></thead><tbody>';
      platforms.forEach(function (p) {
        html += '<tr><td data-label="平台"><div class="cell-main">' + esc(p.name) + '</div><div class="cell-sub mono">' + esc(p.id) + '</div></td>'
          + '<td data-label="账号">' + ctx.esc(p.accounts) + '</td>'
          + '<td data-label="启用/健康">' + ctx.esc(p.enabled) + ' / ' + ctx.esc(p.healthy) + '</td>'
          + '<td data-label="能力">' + (p.hasLogin ? '<span class="badge ok no-dot">授权登录</span>' : '') + (p.hasCredentials ? ' <span class="badge no-dot">凭据导入</span>' : '') + (p.hasRelay ? ' <span class="badge info no-dot">转发</span>' : '') + '</td>'
          + '<td data-label="操作"><div class="row-actions"><button class="btn small-btn subtle" data-action="plugin-accounts-view" data-id="' + esc(p.id) + '">账号明细</button></div></td></tr>';
      });
      html += '</tbody></table></div></div></section>';
      html += '<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>跨平台账号总表</h3><p>全部平台账号一览；启停/删除走核心统一路由（账号管理页同样可用）。</p></div></div><div class="card-body"><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>平台</th><th>账号</th><th>状态</th><th>健康</th><th>最近使用</th></tr></thead><tbody>';
      all.forEach(function (a) {
        html += '<tr><td data-label="平台">' + esc(a.platform || '') + '</td>'
          + '<td data-label="账号">' + esc(a.account || a.accountId || '') + '</td>'
          + '<td data-label="状态">' + (a.enabled !== false ? '<span class="badge ok no-dot">已启用</span>' : '<span class="badge no-dot">已停用</span>') + '</td>'
          + '<td data-label="健康">' + (a.healthy === true ? '<span class="badge ok no-dot">健康</span>' : (a.healthy === false ? '<span class="badge bad no-dot">异常</span>' : '<span class="badge no-dot">待检测</span>')) + '</td>'
          + '<td data-label="最近使用">' + esc(a.lastUsedAt || '—') + '</td></tr>';
      });
      if (!all.length) html += '<tr><td colspan="5" class="muted">还没有账号；从上方对应平台卡片进入添加流程。</td></tr>';
      html += '</tbody></table></div></div></section>';
      body.innerHTML = html;
    }).catch(function (e) {
      body.innerHTML = '<span class="muted">加载失败：' + ctx.esc(e.message || String(e)) + '</span>';
    });
  }
  document.getElementById('ah-refresh').addEventListener('click', load);
  load();
  return function () {};
}
