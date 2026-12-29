// 前端 UI 插件模块：由 credit-frontend 页面按 /api/ui/plugins 清单动态 import 并挂载。
// 契约：export function mount(root, ctx) ，返回可选清理函数。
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
