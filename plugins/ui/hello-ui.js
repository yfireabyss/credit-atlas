// 前端 UI 插件：同时演示整页 mount() 与细粒度 slots 注入。
export function mount(root, ctx) {
  root.innerHTML = '<section class="card"><div class="card-head"><div><h3>示例插件页</h3><p>这是由后端插件清单驱动的独立前端页面，热插拔加载，不重建前端容器。</p></div></div><div class="card-body" id="hello-ui-body"><span class="muted">加载中…</span></div></section>';
  let alive = true;
  ctx.api('/api/plugins/hello-ui').then((r) => {
    if (!alive) return;
    const el = document.getElementById('hello-ui-body');
    if (el) el.innerHTML = '<p>插件返回：<code>' + ctx.esc(JSON.stringify(r)) + '</code></p>';
  }).catch((e) => {
    const el = document.getElementById('hello-ui-body');
    if (el && alive) el.innerHTML = '<span class="muted">后端接口暂不可用：' + ctx.esc(e.message || String(e)) + '</span>';
  });
  return () => { alive = false; };
}

// 细粒度 slot：运行总览顶部 + 顶部操作栏 + 侧栏插件区
export const slots = {
  'overview.top': () => '<div class="card" style="margin-bottom:16px;padding:12px 16px"><b>[hello-ui slot]</b> 运行总览顶部扩展区由插件注入，无需重建前端容器。</div>',
  'topbar.actions': () => '<span class="badge info no-dot" title="hello-ui 插件注入">插件已挂载</span>',
  'sidebar.plugins': () => '<div class="cell-sub" style="padding:2px 12px">hello-ui 已就绪</div>',
};
