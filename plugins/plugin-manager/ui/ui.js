// 插件管理器（应用市场）前端模块：浏览注册表、安装/更新/卸载/配置插件、标注内置插件（不可删除）。
export function mount(root, ctx) {
  const esc = ctx.esc || ((s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  let state = { tab: 'market', q: '', catalog: null, loading: false, busy: '', msg: '' };

  root.innerHTML =
    '<section class="card" style="margin-bottom:16px"><div class="card-head"><div>' +
    '<h3>插件管理器 · 应用市场</h3><p>从注册表发现、安装、更新、卸载、配置插件；标注「内置插件（不可删除）」。</p></div>' +
    '<div class="row-actions">' +
    '<button class="btn small-btn" data-pm="refresh">刷新</button>' +
    '</div></div>' +
    '<div class="card-body"><div id="pm-tabs" class="row-actions" style="gap:8px;margin-bottom:12px"></div>' +
    '<div id="pm-msg"></div><div id="pm-body"><span class="muted">加载中…</span></div></div></section>';

  const bodyEl = root.querySelector('#pm-body');
  const tabsEl = root.querySelector('#pm-tabs');
  const msgEl = root.querySelector('#pm-msg');

  function showMsg(text, isErr) {
    if (!msgEl) return;
    msgEl.innerHTML = text ? '<div class="card" style="padding:8px 12px;margin-bottom:10px;border-left:3px solid ' + (isErr ? 'var(--red)' : 'var(--green, #3a3)') + '">' + esc(text) + '</div>' : '';
  }

  function renderTabs() {
    const tabs = [['market', '应用市场'], ['installed', '已安装'], ['updates', '更新'], ['settings', '设置']];
    tabsEl.innerHTML = tabs.map(([k, label]) =>
      '<button class="btn small-btn ' + (state.tab === k ? 'primary' : 'subtle') + '" data-pm-tab="' + k + '">' + esc(label) + '</button>').join('');
  }

  async function reload() {
    renderTabs();
    bodyEl.innerHTML = '<span class="muted">加载中…</span>';
    try {
      if (state.tab === 'installed') return renderInstalled();
      const d = await ctx.api('/api/plugins/plugin-manager/catalog' + (state.q ? ('?q=' + encodeURIComponent(state.q)) : ''));
      state.catalog = d;
      if (state.tab === 'market') return renderMarket(d);
      if (state.tab === 'updates') return renderUpdates();
      if (state.tab === 'settings') return renderSettings(d);
    } catch (e) {
      bodyEl.innerHTML = '<span class="muted">加载失败：' + esc(e.message || String(e)) + '</span>';
    }
  }

  function renderMarket(d) {
    const list = (d && d.plugins) || [];
    const srcs = (d && d.sources) || [];
    let html = '<div class="row-actions" style="margin-bottom:10px">' +
      '<input id="pm-q" placeholder="搜索插件名 / 描述" value="' + esc(state.q) + '" style="max-width:260px">' +
      '<button class="btn small-btn" data-pm="search">搜索</button>' +
      (d && d.stale ? '<span class="badge warn no-dot">注册表缓存（离线）</span>' : '') + '</div>';
    html += '<div class="muted" style="margin-bottom:8px">来源 ' + srcs.length + ' 个 · 插件 ' + list.length + ' 个' +
      srcs.map((s) => (s.ok ? '' : ' · <span style="color:var(--red)">' + esc(s.url) + '：' + esc(s.error) + '</span>')).join('') + '</div>';
    if (!list.length) {
      html += '<p class="muted">没有匹配的插件。</p>';
    } else {
      html += '<div class="table-wrap"><table class="table"><thead><tr><th>插件</th><th>版本</th><th>说明</th><th>状态</th><th>操作</th></tr></thead><tbody>';
      for (const p of list) {
        const badges = [];
        if (p.installed) badges.push('<span class="badge ok no-dot">已安装 ' + esc(p.installedVersion || '') + '</span>');
        if (p.builtin) badges.push('<span class="badge no-dot">内置只读</span>');
        if (p.protected) badges.push('<span class="badge warn no-dot">内置·不可删除</span>');
        if (p.updateAvailable) badges.push('<span class="badge info no-dot">有更新 ' + esc(p.latestVersion) + '</span>');
        if (!p.compatible) badges.push('<span class="badge no-dot">不兼容当前核心</span>');
        const vers = (p.versions || []).map((v) => v.version).join(' / ');
        const act = p.installed
          ? (p.updateAvailable ? '<button class="btn small-btn primary" data-pm="install" data-id="' + esc(p.id) + '">更新到 ' + esc(p.latestVersion) + '</button> ' : '')
            + (p.protected ? '' : '<button class="btn small-btn subtle" data-pm="uninstall" data-id="' + esc(p.id) + '">卸载</button>')
          : '<button class="btn small-btn primary" data-pm="install" data-id="' + esc(p.id) + '">' + esc(p.latestVersion ? ('安装 ' + p.latestVersion) : '安装') + '</button>';
        html += '<tr><td><div class="cell-main">' + esc(p.name) + '</div><div class="cell-sub mono">' + esc(p.id) + (p.author ? ' · ' + esc(p.author) : '') + '</div></td>' +
          '<td>' + esc(vers || '—') + '</td>' +
          '<td>' + esc(p.summary || '') + '</td>' +
          '<td>' + (badges.join(' ') || '<span class="muted">未安装</span>') + '</td>' +
          '<td>' + act + '</td></tr>';
      }
      html += '</tbody></table></div>';
    }
    bodyEl.innerHTML = html;
  }

  async function renderInstalled() {
    const d = await ctx.api('/api/plugins');
    const list = (d && d.plugins) || [];
    const errs = (d && d.errors) || {};
    let html = '<div class="muted" style="margin-bottom:8px">已加载 ' + list.length + ' 个插件 · 加载错误 ' + Object.keys(errs).length + ' 个</div>';
    html += '<div class="table-wrap"><table class="table"><thead><tr><th>插件</th><th>版本</th><th>来源</th><th>状态</th><th>操作</th></tr></thead><tbody>';
    for (const p of list) {
      const pid = esc(p.id);
      const prot = p.protected === true;
      const err = errs[p.id];
      html += '<tr><td><div class="cell-main">' + esc(p.name || p.id) + '</div><div class="cell-sub mono">' + pid + '</div></td>' +
        '<td>' + esc(p.version || '—') + '</td>' +
        '<td>' + (p.builtin ? '<span class="badge no-dot">内置只读目录</span>' : '<span class="badge info no-dot">用户安装</span>') + '</td>' +
        '<td>' + (p.enabled === false ? '<span class="badge no-dot">已停用</span>' : '<span class="badge ok no-dot">已启用</span>')
        + (prot ? ' <span class="badge warn no-dot">内置·不可删除</span>' : '')
        + (err ? '<div class="cell-sub" style="color:var(--red)">' + esc(err) + '</div>' : '') + '</td>' +
        '<td><div class="row-actions">' +
        '<button class="btn small-btn subtle" data-pm="toggle-protected" data-id="' + pid + '" data-val="' + (prot ? '0' : '1') + '">' + (prot ? '取消内置标注' : '标为内置（不可删）') + '</button>' +
        (p.enabled === false ? '<button class="btn small-btn subtle" data-pm="enable" data-id="' + pid + '">启用</button>'
          : (p.id === 'plugin-manager' ? '' : '<button class="btn small-btn subtle" data-pm="disable" data-id="' + pid + '">停用</button>')) +
        (prot ? '' : (p.builtin ? '' : '<button class="btn small-btn danger" data-pm="uninstall" data-id="' + pid + '">卸载</button>')) +
        '</div></td></tr>';
    }
    html += '</tbody></table></div>';
    bodyEl.innerHTML = html;
  }

  async function renderUpdates() {
    const d = await ctx.api('/api/plugins/plugin-manager/updates');
    const pkgs = (d && d.packages) || [];
    let html = '<div class="muted" style="margin-bottom:8px">检查 ' + esc(d.checked || 0) + ' 个已装插件 · 可更新 ' + esc(d.updatable || 0) + ' 个</div>';
    if (pkgs.length) {
      html += '<div class="row-actions" style="margin-bottom:8px"><button class="btn small-btn primary" data-pm="apply-all">一键全部更新</button></div>';
      html += '<div class="table-wrap"><table class="table"><thead><tr><th>插件</th><th>已装</th><th>最新</th><th>操作</th></tr></thead><tbody>';
      for (const p of pkgs) {
        html += '<tr><td>' + esc(p.name || p.id) + ' <span class="mono muted">' + esc(p.id) + '</span></td><td>' + esc(p.installedVersion) + '</td><td>' + esc(p.latestVersion) + '</td>' +
          '<td><button class="btn small-btn primary" data-pm="update" data-id="' + esc(p.id) + '">更新</button></td></tr>';
      }
      html += '</tbody></table></div>';
    } else {
      html += '<p class="muted">所有已安装插件均为最新。</p>';
    }
    bodyEl.innerHTML = html;
  }

  function renderSettings(d) {
    const cfg = (d && d.config) || {};
    const regs = Array.isArray(cfg.registries) ? cfg.registries : [];
    const text = regs.join('\n');
    bodyEl.innerHTML = '<div class="field full"><label>插件注册表地址（每行一个 index.json URL）</label>' +
      '<textarea id="pm-regs" rows="4" class="mono" style="font-size:11px">' + esc(text) + '</textarea>' +
      '<div class="field-help">保存后刷新目录缓存生效。可加多个源；同一插件 id 以版本更高者为准。</div>' +
      '<button class="btn small-btn primary" data-pm="save-sources" style="margin-top:8px">保存注册表</button></div>';
  }

  async function call(path, body) {
    return ctx.api(path, { method: 'POST', body: body || {} });
  }

  root.addEventListener('click', async (ev) => {
    const tabBtn = ev.target.closest('[data-pm-tab]');
    if (tabBtn) { state.tab = tabBtn.getAttribute('data-pm-tab'); state.msg = ''; showMsg(''); return reload(); }
    const btn = ev.target.closest('[data-pm]');
    if (!btn) return;
    const act = btn.getAttribute('data-pm');
    const id = btn.getAttribute('data-id');
    if (act === 'refresh') { showMsg(''); return reload(); }
    if (act === 'search') { state.q = (root.querySelector('#pm-q') || {}).value || ''; return reload(); }
    try {
      if (act === 'install' || act === 'update') {
        btn.disabled = true;
        const r = await call('/api/plugins/plugin-manager/' + (act === 'install' ? 'install' : 'update'), { id });
        showMsg(r && r.ok ? ('已' + (act === 'install' ? '安装' : '更新') + ' ' + id + (r.version ? ' v' + r.version : '')) : ('失败：' + ((r && r.error) || '未知错误')), !(r && r.ok));
      } else if (act === 'uninstall') {
        if (!confirm('确定卸载 ' + id + ' 吗？')) return;
        btn.disabled = true;
        const r = await call('/api/plugins/plugin-manager/uninstall', { id });
        showMsg(r && r.ok ? ('已卸载 ' + id) : ('失败：' + ((r && r.error) || '未知错误')), !(r && r.ok));
      } else if (act === 'enable' || act === 'disable') {
        const r = await call('/api/plugins/plugin-manager/' + act, { id });
        showMsg(r && r.ok ? ('已' + (act === 'enable' ? '启用' : '停用')) : ('失败：' + ((r && r.error) || '')), !(r && r.ok));
      } else if (act === 'toggle-protected') {
        const val = btn.getAttribute('data-val') === '1';
        const r = await call('/api/plugins/plugin-manager/protected', { id, protected: val });
        showMsg(r && r.ok ? (val ? '已标为内置（不可删除）' : '已取消内置标注') : ('失败：' + ((r && r.error) || '')), !(r && r.ok));
      } else if (act === 'apply-all') {
        btn.disabled = true;
        const r = await call('/api/plugins/plugin-manager/updates/apply', {});
        showMsg('更新完成：成功 ' + ((r && r.updated) || []).length + ' · 失败 ' + ((r && r.failed) || []).length, !!(r && r.failed && r.failed.length));
      } else if (act === 'save-sources') {
        const regs = (root.querySelector('#pm-regs').value || '').split('\n').map((s) => s.trim()).filter(Boolean);
        const r = await call('/api/plugins/plugin-manager/sources', { registries: regs });
        showMsg(r && r.ok ? '已保存注册表' : ('失败：' + ((r && r.error) || '')), !(r && r.ok));
      }
      await reload();
    } catch (e) {
      showMsg('操作失败：' + (e.message || String(e)), true);
    }
  });

  root.addEventListener('input', (ev) => {
    if (ev.target && ev.target.id === 'pm-q') state.q = ev.target.value;
  });

  reload();
  return () => { /* cleanup */ };
}

export const slots = {};
