// 统一请求层：鉴权、超时、错误码（同源原生 ES module，无构建）
export const state = { token: localStorage.getItem('ca_token') || '', user: null }
export const $ = (s, r = document) => r.querySelector(s)
export const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild }
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
export const fmt = (n) => Number(n || 0).toLocaleString('zh-CN')
// 刷新访问令牌：用 HttpOnly 刷新 Cookie 换新 JWT（并发合并为一次）
let refreshInFlight = null
export async function refreshAccessToken() {
  if (!refreshInFlight) {
    refreshInFlight = fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' })
      .then(async (r) => {
        if (!r.ok) return null
        const d = await r.json().catch(() => null)
        const t = d && (d.token || d.access_token)
        if (!t) return null
        state.token = t
        try {
          localStorage.setItem('ca_token', t)
          // 滑动免密窗口：已勾选过 15 天免密的用户随活跃访问顺延
          if (localStorage.getItem('ca_remember_until')) localStorage.setItem('ca_remember_until', String(Date.now() + 15 * 86400 * 1000))
        } catch {}
        return t
      })
      .catch(() => null)
      .finally(() => { refreshInFlight = null })
  }
  return refreshInFlight
}
export async function api(path, opts = {}) {
  const replayable = opts.body === undefined || typeof opts.body === 'string' || (opts.body && !(opts.body instanceof FormData) && !(opts.body instanceof Blob))
  const run = async (token) => {
    const headers = { ...(opts.headers || {}) }
    if (token) headers.authorization = `Bearer ${token}`
    if (opts.body && !(opts.body instanceof FormData)) headers['content-type'] = 'application/json'
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), opts.timeout || 60000)
    try {
      const { _noRefresh, ...fetchOpts } = opts
      const r = await fetch(path, { ...fetchOpts, headers, signal: ctrl.signal, body: opts.body && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body })
      const text = await r.text(); let data = null
      try { data = text ? JSON.parse(text) : null } catch { data = text }
      return { r, data }
    } finally { clearTimeout(timer) }
  }
  let { r, data } = await run(state.token)
  // 访问令牌过期：先尝试刷新一次再重放（登录/刷新接口本身不递归）
  if (r.status === 401 && replayable && !opts._noRefresh && !/\/api\/(auth\/refresh|login)$/.test(path)) {
    const t = await refreshAccessToken()
    if (t) ({ r, data } = await run(t))
  }
  if (!r.ok) throw Object.assign(new Error((data && (data.error?.message || data.error || data.message)) || r.statusText), { status: r.status, data })
  return data
}
export function toast(msg) { document.querySelectorAll('.toast').forEach((t) => t.remove()); const t = el(`<div class="toast">${esc(msg)}</div>`); document.body.appendChild(t); setTimeout(() => t.remove(), 2600) }
