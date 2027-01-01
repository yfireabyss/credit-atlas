// 统一请求层：鉴权、超时、错误码（同源原生 ES module，无构建）
export const state = { token: localStorage.getItem('ca_token') || '', user: null }
export const $ = (s, r = document) => r.querySelector(s)
export const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild }
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
export const fmt = (n) => Number(n || 0).toLocaleString('zh-CN')
export async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) }
  if (state.token) headers.authorization = `Bearer ${state.token}`
  if (opts.body && !(opts.body instanceof FormData)) headers['content-type'] = 'application/json'
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), opts.timeout || 60000)
  try {
    const r = await fetch(path, { ...opts, headers, signal: ctrl.signal, body: opts.body && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body })
    const text = await r.text(); let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = text }
    if (!r.ok) throw Object.assign(new Error((data && (data.error?.message || data.error || data.message)) || r.statusText), { status: r.status, data })
    return data
  } finally { clearTimeout(timer) }
}
export function toast(msg) { document.querySelectorAll('.toast').forEach((t) => t.remove()); const t = el(`<div class="toast">${esc(msg)}</div>`); document.body.appendChild(t); setTimeout(() => t.remove(), 2600) }
