// 后端框架示例插件：证明业务能力可由独立插件文件热插拔（无需改 server.js）。
// 契约：export const plugin = { id, capabilities, routes, onLoad }
export const plugin = {
  id: 'framework-status',
  version: '1.0.0',
  capabilities: ['status'],
  meta: { name: '框架状态插件', description: '演示插件式后端的可热插拔状态能力' },
  routes: [{ method: 'GET', path: '/api/plugins/framework-status' }],
  onLoad(ctx) {
    ctx.registerRoute('GET', '/api/plugins/framework-status', async () => ({
      ok: true, plugin: 'framework-status', loadedAt: new Date().toISOString(),
      capabilities: ['status'], note: '由 PLUGIN_DIR 热插拔加载，无需重启后端容器',
    }));
  },
};
