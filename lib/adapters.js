// OFM / OmniRoute 及其它 OpenAI 兼容网关的零密钥适配。
// 外置网关只获得本平台的转发地址和虚拟 Key，不获得平台原始凭据。
export function adapterCatalog(publicBaseUrl = '') {
  const base = publicBaseUrl || process.env.PUBLIC_BASE_URL || (typeof location !== 'undefined' && location.origin) || 'http://localhost:3100';
  return [
    {
      id: 'native', name: 'Credit Atlas 内置网关', type: 'openai', baseUrl: `${base}/v1`,
      enabled: true, description: '直接管理上游连接、流式转发与故障切换。',
    },
    {
      id: 'omniroute', name: 'OmniRoute', type: 'omniroute', baseUrl: `${base}/v1`,
      enabled: false, description: '把本服务注册为 OmniRoute 的 OpenAI-compatible provider。',
      config: { providers: [{ name: 'credit-atlas', base_url: `${base}/v1`, api_key: '<在访问密钥页创建>' }] },
    },
    {
      id: 'ofm', name: 'Our Free Model', type: 'ofm', baseUrl: `${base}/v1`,
      enabled: false, description: '在聚合渠道中新增 OpenAI 兼容端点，并填入独立转发 Key。',
      config: { name: 'credit-atlas', baseUrl: `${base}/v1`, apiKey: '<在访问密钥页创建>' },
    },
  ];
}
