/** DSH 插件市场模型接入类筛选（0.3.0）。只放行能引入上游模型供应商的插件。 */
export const MODEL_BRANDS = [
  'workbuddy', 'trae', 'minimax', 'deepseek', 'gemini', 'claude', 'anthropic', 'openai',
  'copilot', 'glm', 'kimi', 'moonshot', 'qwen', 'teleagent', 'kiro', 'codex', 'opencode',
  'agy', 'doubao', '豆包', '通义', '千问', '智谱', 'openrouter', 'ollama', 'siliconflow',
]
const MODEL_KEYWORDS = ['接入', '模型', 'provider', '供应商', 'shim', 'relay']
const EXCLUDE_WORDS = ['im ', '机器人', '桌面操控', 'mcp', '挂件', '壁纸', '记忆', '绘图', '知识库', '终端', 'ui']

export function isModelProviderPlugin(p: any): boolean {
  const name = String(p?.name || p?.id || '').toLowerCase()
  const md = p?.metadata || {}
  const cat = String(md.category || '').toLowerCase()
  const desc = p?.description || {}
  const text = `${name} ${String(desc.zh || '')} ${String(desc.en || '')}`.toLowerCase()
  if (name.startsWith('dsh-connect')) return true
  if (cat === 'model' || cat === 'connector') return true
  const brandInName = MODEL_BRANDS.some((b) => name.includes(b))
  const brand = brandInName || MODEL_BRANDS.some((b) => text.includes(b))
  const kw = MODEL_KEYWORDS.some((k) => text.includes(k))
  for (const ex of EXCLUDE_WORDS) if (name.includes(ex) || text.includes(ex)) return false
  if (brandInName) return true
  if (brand && kw) return true
  if (kw && text.includes('上游')) return true
  return brand && kw
}

export function filterMarketPlugins(plugins: any[]): any[] {
  return (plugins || []).filter(isModelProviderPlugin)
}
