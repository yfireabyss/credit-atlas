// 插件：转发流量实时监控（SSE 由核心承载，本插件提供快照与状态接口）
export const plugin = {
  id: 'monitor', version: '1.0.0', capabilities: ['traffic', 'sse'],
  meta: { name: '转发流量监控插件', description: '近 60 秒调用量、Token/积分速率与最新请求流' },
  onLoad(ctx) {
    ctx.registerRoute('GET', '/api/plugins/monitor', async () => {
      const totals = ctx.platform.db.prepare('SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens, COALESCE(SUM(credit),0) AS credit FROM requests').get();
      return { ok: true, plugin: 'monitor', totals, stream: '/api/monitor/stream' };
    });
  },
};
