/** DSH 插件市场模型接入类筛选（0.3.0）。只放行能引入上游模型供应商的插件。 */
export const MODEL_BRANDS = [
  'workbuddy', 'trae', 'minimax', 'deepseek', 'gemini', 'claude', 'anthropic', 'openai',
  'copilot', 'glm', 'kimi', 'moonshot', 'qwen', 'teleagent', 'kiro', 'codex', 'opencode',
  'agy', 'doubao', '豆包', '通义', '千问', '智谱', 'openrouter', 'ollama', 'siliconflow',
]
const MODEL_KEYWORDS = ['接入', '模型', 'provider', '供应商', 'shim', 'relay']
const EXCLUDE_WORDS = ['im ', '机器人', '桌面操控', 'mcp', '挂件', '壁纸', '记忆', '绘图', '知识库', '终端', 'ui', '桌宠', '宠物', '桌面上显示', 'pet']

export function isModelProviderPlugin(p: any): boolean {
  const name = String(p?.name || p?.id || '').toLowerCase()
  const md = p?.metadata || {}
  const cat = String(md.category || '').toLowerCase()
  const desc = p?.description || {}
  const text = `${name} ${String(desc.zh || '')} ${String(desc.en || '')}`.toLowerCase()
  // 1) 明确的模型接入类：DSH 官方 connector 系列 或 category ∈ {model, connector}
  if (name.startsWith('dsh-connect')) return true
  if (/^dsh-[a-z0-9-]+-connect$/.test(name)) return true // 如 dsh-minimax-connect
  if (cat === 'model' || cat === 'connector') return true
  // 2) 其余类别（ui/usage/theme/workflow/...）一律排除：防止提示词、主题、计费面板混入
  if (cat && cat !== 'model' && cat !== 'connector') return false
  // 3) 未登记分类（或市场元数据缺失）时，按「品牌 + 接入关键词」判定且排除非模型词
  const brandInName = MODEL_BRANDS.some((b) => name.includes(b))
  const brand = brandInName || MODEL_BRANDS.some((b) => text.includes(b))
  const kw = MODEL_KEYWORDS.some((k) => text.includes(k))
  for (const ex of EXCLUDE_WORDS) if (name.includes(ex) || text.includes(ex)) return false
  if (brand && kw) return true
  if (kw && text.includes('上游模型')) return true
  // 4) 形如 dsh-<opencode|codex|kiro|trae|workbuddy|minimax|chatgpt|claude|gemini|copilot>(-go|-free|-cli|-pool|-shim)? 的接入器
  return /^dsh-(opencode|codex|kiro|trae|workbuddy|minimax|chatgpt|claude|gemini|copilot)/.test(name)
}

export function filterMarketPlugins(plugins: any[]): any[] {
  return (plugins || []).filter(isModelProviderPlugin)
}
