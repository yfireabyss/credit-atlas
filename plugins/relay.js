// 插件：模型网关转发（OpenAI / Anthropic / Responses / MCP）
export const plugin = {
  id: 'relay', version: '1.0.0', capabilities: ['relay', 'virtual-keys', 'routing'],
  meta: { name: '模型转发插件', description: '虚拟 Key 鉴权、账号轮换、上游直连与多格式协议转换' },
  onLoad(ctx) {
    ctx.registerRoute('GET', '/api/plugins/relay', async () => ({
      ok: true, plugin: 'relay', gatewayEnabled: ctx.platform.state.settings.gatewayEnabled,
      activeKeys: ctx.platform.state.virtualKeys.filter(k => k.enabled !== false && !k.revokedAt).length,
      endpoints: ['/v1/models', '/v1/chat/completions', '/v1/responses', '/v1/messages'],
    }));
  },
};
