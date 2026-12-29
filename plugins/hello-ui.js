// 示例插件：同时声明后端路由（/api/plugins/hello-ui）与前端 UI 模块（/api/ui/plugins/hello-ui/module）
export const plugin = {
  id: 'hello-ui', name: '示例插件页', version: '1.0.0', apiVersion: 1,
  description: '演示前端热插拔：前端控制台通过 /api/ui/plugins 清单动态加载本插件页面，无需重建前端容器。',
  capabilities: ['ui-demo', 'status'],
  ui: { id: 'hello-ui', title: '示例插件页', description: '后端 plugins/hello-ui.js + plugins/ui/hello-ui.js 组成一个可热插拔的完整插件。', module: '/api/ui/plugins/hello-ui/module', icon: 'bolt' },
  onLoad(ctx) {
    ctx.registerRoute('GET', '/api/plugins/hello-ui', async () => ({ ok: true, plugin: 'hello-ui', message: '来自后端插件热加载路由', ts: Date.now() }));
  },
};
