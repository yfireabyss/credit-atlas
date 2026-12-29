// 插件：Token 与积分统计
export const plugin = {
  id: 'analytics', version: '1.0.0', capabilities: ['usage', 'credits', 'balances'],
  meta: { name: 'Token 与积分统计插件', description: '用量分析、余额账本、积分明细与到期统计' },
  onLoad(ctx) {
    ctx.registerRoute('GET', '/api/plugins/analytics', async () => ({
      ok: true, plugin: 'analytics',
      usageRows: Number(ctx.store.db.prepare('SELECT COUNT(*) AS n FROM `usage`').get()?.n || 0),
      balances: ctx.store.latestBalances().length,
      expiring7d: ctx.store.expiringLots(7).length,
    }));
  },
};
