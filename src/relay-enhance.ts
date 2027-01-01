/** 0.4.0 Sprint-2：渠道多 Key、亲和缓存、模型元数据同步、上游模型抓取 */
import { db, nowIso } from './db.js'
import { assertSafeOutboundUrl } from './guard.js'

export function listChannelKeys(channelId: string) {
  return db().prepare('SELECT * FROM channel_keys WHERE channel_id = ? ORDER BY created_at ASC').all(channelId) as any[]
}
export function saveChannelKey(input: { id?: string; channel_id: string; key_ref: string; weight?: number; enabled?: boolean }) {
  const id = input.id || 'ck_' + Math.random().toString(36).slice(2, 10)
  const prev = db().prepare('SELECT * FROM channel_keys WHERE id = ?').get(id) as any
  db().prepare(`INSERT INTO channel_keys (id, channel_id, key_ref, weight, enabled, status, last_error, cooldown_until_ms, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET key_ref=excluded.key_ref, weight=excluded.weight, enabled=excluded.enabled`)
    .run(id, input.channel_id, input.key_ref, Number(input.weight ?? 1), input.enabled === false ? 0 : 1,
      prev?.status || 'active', prev?.last_error || '', prev?.cooldown_until_ms || 0, prev?.created_at || nowIso())
  return listChannelKeys(input.channel_id).find((k) => k.id === id)
}
export function deleteChannelKey(id: string): boolean {
  return Number((db().prepare('DELETE FROM channel_keys WHERE id = ?').run(id) as any).changes || 0) > 0
}
export function markChannelKeyFailure(id: string, error: string, cooldownMs = 60000) {
  db().prepare('UPDATE channel_keys SET status=?, last_error=?, cooldown_until_ms=? WHERE id=?')
    .run('cooldown', String(error || '').slice(0, 300), Date.now() + cooldownMs, id)
}

export function getAffinity(tokenId: string, model: string): string | null {
  const r = db().prepare('SELECT channel_id FROM channel_affinity WHERE token_id=? AND model=? AND expires_at_ms > ?')
    .get(tokenId, model, Date.now()) as any
  return r?.channel_id || null
}
export function setAffinity(tokenId: string, model: string, channelId: string, ttlMs = 300000) {
  db().prepare(`INSERT INTO channel_affinity (token_id, model, channel_id, expires_at_ms) VALUES (?,?,?,?)
    ON CONFLICT(token_id, model) DO UPDATE SET channel_id=excluded.channel_id, expires_at_ms=excluded.expires_at_ms`)
    .run(tokenId, model, channelId, Date.now() + ttlMs)
}

export async function syncModelMetadata() {
  let st: any = null
  try { const mod: any = await import('./dsh-runtime.js'); st = mod.getDshSettings?.() } catch { /* ignore */ }
  if (!st?.describe) return { count: 0 }
  let count = 0
  const now = nowIso()
  const stmt = db().prepare(`INSERT INTO model_metadata (provider, model_id, context_window, max_context_window, max_tokens, multimodal, supports_images, input_price, output_price, pricing_source, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(provider, model_id) DO UPDATE SET
    context_window=excluded.context_window, max_context_window=excluded.max_context_window, max_tokens=excluded.max_tokens,
    multimodal=excluded.multimodal, supports_images=excluded.supports_images, pricing_source=excluded.pricing_source, updated_at=excluded.updated_at`)
  for (const d of (st.describe() || [])) {
    const ns = String(d?.ns || '')
    const regions = d?.value?.regions || {}
    for (const [rk, rv] of Object.entries(regions)) {
      const provider = ns === 'dsh-connect-workbuddy' ? (rk === 'global' ? 'workbuddy-global' : 'workbuddy')
        : ns === 'dsh-connect-trae' ? (rk === 'global' ? 'trae-global' : 'trae') : ''
      if (!provider) continue
      for (const m of ((rv as any)?.lastCatalog || [])) {
        if (!m?.id) continue
        const rate = Number(m.creditMultiplier ?? 0)
        stmt.run(provider, String(m.id), Number(m.contextWindow || 0) || null, Number(m.maxContextWindow || 0) || null,
          Number(m.maxTokens || 0) || null, m.multimodal || m.supportsImages ? 1 : 0, m.supportsImages || m.multimodal ? 1 : 0,
          rate, rate, 'upstream', now)
        count++
      }
    }
  }
  return { count }
}

export async function fetchUpstreamModels(baseUrl: string, credentialsRef = ''): Promise<{ ok: boolean; models?: string[]; error?: string }> {
  const ssrf = assertSafeOutboundUrl(baseUrl)
  if (!ssrf.ok) return { ok: false, error: ssrf.message }
  let apiKey = ''
  if (credentialsRef.startsWith('env:')) apiKey = process.env[credentialsRef.slice(4)] || ''
  const url = String(baseUrl).replace(/\/$/, '') + (/\/v\d+$/.test(String(baseUrl).replace(/\/$/, '')) ? '/models' : '/v1/models')
  try {
    const r = await fetch(url, { headers: { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) }, signal: AbortSignal.timeout(10000) })
    if (!r.ok) return { ok: false, error: `上游返回 HTTP ${r.status}` }
    const j = await r.json() as any
    return { ok: true, models: (Array.isArray(j?.data) ? j.data : []).map((m: any) => String(m?.id || '')).filter(Boolean) }
  } catch (e: any) { return { ok: false, error: String(e?.message || e).slice(0, 200) } }
}
