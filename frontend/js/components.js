import { esc, el } from './api.js'

// ---------------- 全局分页组件（15 / 30 / 50 可切，首页 / 尾页 / 任意页跳转） ----------------
export function pagerHtml(st, total, extra = '') {
  const size = [15, 30, 50].includes(Number(st.size)) ? Number(st.size) : 15
  const pages = Math.max(1, Math.ceil(total / size))
  st.page = Math.max(1, Math.min(pages, Number(st.page) || 1))
  const from = total ? (st.page - 1) * size + 1 : 0
  const to = Math.min(total, st.page * size)
  const win = []
  const start = Math.max(1, Math.min(st.page - 2, pages - 4))
  for (let i = start; i <= Math.min(pages, start + 4); i++) win.push(i)
  return `<div class="pager" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 0;font-size:12px">
    <span class="muted">共 ${total} 条，当前 ${from}-${to} 条</span>
    ${extra}
    <span style="flex:1"></span>
    <label class="muted">每页 <select class="pg-size" style="padding:3px 6px">${[15,30,50].map((n) => `<option value="${n}" ${n === size ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <button class="btn pg-first" ${st.page <= 1 ? 'disabled' : ''} title="首页">首页</button>
    <button class="btn pg-prev" ${st.page <= 1 ? 'disabled' : ''}>上一页</button>
    ${win.map((n) => `<button class="btn pg-go ${n === st.page ? 'primary' : ''}" data-p="${n}">${n}</button>`).join('')}
    <button class="btn pg-next" ${st.page >= pages ? 'disabled' : ''}>下一页</button>
    <button class="btn pg-last" ${st.page >= pages ? 'disabled' : ''} title="尾页">尾页</button>
    <span class="muted">第 <input class="pg-jump" type="number" min="1" max="${pages}" value="${st.page}" style="width:52px;padding:3px 5px"> / ${pages} 页</span>
    <button class="btn pg-jump-btn">跳转</button>
  </div>`
}
export function bindPager(root, st, redraw) {
  const q = (sel) => root.querySelector(sel)
  const sz = q('.pg-size'); if (sz) sz.onchange = () => { st.size = Number(sz.value); st.page = 1; redraw() }
  const jump = () => { const v = Number(q('.pg-jump')?.value); if (!Number.isFinite(v)) return; st.page = Math.max(1, v); redraw() }
  const b = (sel, fn) => { const e = q(sel); if (e) e.onclick = () => { fn(); redraw() } }
  b('.pg-first', () => { st.page = 1 })
  b('.pg-prev', () => { st.page = Math.max(1, st.page - 1) })
  b('.pg-next', () => { st.page = st.page + 1 })
  b('.pg-last', () => { st.page = 999999 })
  b('.pg-jump-btn', jump)
  const ji = q('.pg-jump'); if (ji) ji.onkeydown = (e) => { if (e.key === 'Enter') jump() }
  root.querySelectorAll('.pg-go').forEach((e) => e.onclick = () => { st.page = Number(e.dataset.p); redraw() })
}
export function slicePage(rows, st) {
  const size = [15, 30, 50].includes(Number(st.size)) ? Number(st.size) : 15
  const pages = Math.max(1, Math.ceil(rows.length / size))
  st.page = Math.max(1, Math.min(pages, Number(st.page) || 1))
  return rows.slice((st.page - 1) * size, st.page * size)
}

// 统一弹窗（ESC / 遮罩关闭 / 焦点回收），替代原生 confirm/prompt
export function openModal(title, bodyHtml, opts = {}) {
  document.querySelectorAll('.modal-mask').forEach((n) => n.remove())
  const mask = el(`<div class="modal-mask" style="z-index:${opts.zIndex || 120}">
    <div class="modal-box" style="width:min(${opts.width || '820px'},94vw)">
      <div class="modal-head">
        <h2>${esc(title)}</h2><button class="btn ghost" data-modal-close aria-label="关闭">✕ 关闭</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
    </div>
  </div>`)
  document.body.appendChild(mask)
  const prevFocus = document.activeElement
  const close = () => { mask.remove(); document.removeEventListener('keydown', onKey); if (prevFocus && prevFocus.focus) { try { prevFocus.focus() } catch {} } }
  const onKey = (e) => { if (e.key === 'Escape') close() }
  mask.querySelector('[data-modal-close]').onclick = close
  mask.addEventListener('click', (e) => { if (e.target === mask) close() })
  document.addEventListener('keydown', onKey)
  const box = mask.querySelector('.modal-box')
  const first = mask.querySelector('input:not([type=hidden]),select,textarea,button')
  if (first) { try { first.focus() } catch {} }
  return { mask, box, close, body: mask.querySelector('.modal-body') }
}
export function confirmDialog(message, onOk) {
  const m = openModal('请确认', `<div style="margin-bottom:14px;line-height:1.6">${esc(message)}</div>
    <div class="row" style="justify-content:flex-end"><button class="btn" data-cancel>取消</button><button class="btn primary" data-ok>确定</button></div>`, { width: '440px' })
  m.body.querySelector('[data-cancel]').onclick = m.close
  m.body.querySelector('[data-ok]').onclick = () => { m.close(); onOk() }
}
export function promptDialog(title, value, onOk) {
  const m = openModal(title, `<input id="pd-input" style="width:100%" value="${esc(value ?? '')}">
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-cancel>取消</button><button class="btn primary" data-ok>确定</button></div>`, { width: '460px' })
  const input = m.body.querySelector('#pd-input')
  m.body.querySelector('[data-cancel]').onclick = m.close
  m.body.querySelector('[data-ok]').onclick = () => { const v = input.value; m.close(); onOk(v) }
  input.onkeydown = (e) => { if (e.key === 'Enter') { const v = input.value; m.close(); onOk(v) } }
  setTimeout(() => input.focus(), 30)
}

