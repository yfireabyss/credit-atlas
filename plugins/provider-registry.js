// 插件：上游模型供应商注册中心（能力声明与状态只读接口；核心缺省插件由 lib/providers 提供）
export const plugin = {
  id: 'provider-registry', version: '1.0.0', capabilities: ['providers', 'accounts', 'login'],
  meta: { name: '上游模型供应商插件', description: '管理 WorkBuddy / Trae / MiniMax 与自定义供应商插件的授权、账号、采集与点击签到' },
  onLoad(ctx) {
    ctx.registerRoute('GET', '/api/plugins/provider-registry', async () => ({
      ok: true, plugin: 'provider-registry',
      providers: (await import('../lib/providers/registry.js')).listAllProviderPlugins().map(p => ({ id: p.id, name: p.name, enabled: p.enabled !== false, capabilities: ['login', 'collectUsage', 'collectBalances', 'checkin'].filter(k => p[k]) })),
      accounts: ctx.platform.listAccounts().length,
    }));
  },
};
