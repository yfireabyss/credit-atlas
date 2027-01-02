/** 0.4.1 移动端/平板适配层：底部导航栏（Vant Tabbar 语义）+ 当前顶级菜单抽屉 + 表格卡片视图切换 */
import { esc } from './api.js'

export const isMobile = () => window.matchMedia('(max-width: 900px)').matches
export const isTablet = () => window.matchMedia('(min-width: 901px) and (max-width: 1180px)').matches

const NAV_EMOJI = { dashboard: '◫', channels: '⇄', models: '◇', availability: '✓', health: '♥', logs: '☰', users: '◉', access: '⚿', vkeys: '✦', billing: '¥', blocks: '⊘', audit: '✎', redemptions: '🎟', commerce: '▤', notifications: '✉', 'system-tasks': '⚙', 'plugin-center': '❊', playground: '▶', wiki: '☷', settings: '✧', security: '⛨', 'ops-center': '⚙', 'auth-passkey': '⛨' }
const PRIMARY_SPLIT = { gateway: ['dashboard', 'channels', 'models'], accounts: ['users', 'vkeys'], commerce: ['redemptions', 'commerce'] }

/** 注入移动端底部导航栏 + 顶部场景条，返回清理函数 */
export function mountMobileShell({ top, topItems, onTop, onItem, onMore, onOpenSidebar, onToggleCards }) {
  const bar = document.createElement('nav')
  bar.className = 'mb-bar'
  bar.setAttribute('aria-label', '主导航')
  // 主位按钮：按当前顶级分组的三到四个高频入口（topItems 为 {id,title} 列表）
  const split = PRIMARY_SPLIT[top] || topItems.slice(0, 3).map((x) => x.id)
  const primary = split.map((id) => {
    const it = topItems.find((x) => x.id === id)
    if (!it) return ''
    return `<button class="mb-item" data-mb="${esc(it.id)}"><span class="mb-ico">${NAV_EMOJI[it.id] || '•'}</span><span class="mb-txt">${esc(it.title.replace(/管理|清单|检查|日志|与积分/g, '').slice(0, 4))}</span></button>`
  }).join('')
  bar.innerHTML = primary + `<button class="mb-item" data-mb-more><span class="mb-ico">⋯</span><span class="mb-txt">更多</span></button>`
  document.body.appendChild(bar)
  bar.querySelectorAll('[data-mb]').forEach((b) => b.onclick = () => onItem(b.dataset.mb))
  bar.querySelector('[data-mb-more]').onclick = () => onMore()

  const scene = document.createElement('div')
  scene.className = 'mb-scene'
  scene.innerHTML = `<span class="mb-scene-t">${esc(top)}</span><button class="mb-view-btn" aria-label="切换卡片视图" title="切换卡片/表格视图">▤ 卡片</button>`
  const w = document.querySelector('.workspace')
  if (w) w.prepend(scene)
  scene.querySelector('.mb-scene-t').onclick = (e) => { e.stopPropagation(); onOpenSidebar() }
  const viewBtn = scene.querySelector('.mb-view-btn')
  const syncViewBtn = () => { const on = document.body.classList.contains('cards-view'); viewBtn.classList.toggle('on', on); viewBtn.textContent = on ? '▤ 表格' : '▤ 卡片' }
  viewBtn.onclick = (e) => {
    e.stopPropagation()
    const on = !document.body.classList.contains('cards-view')
    document.body.classList.toggle('cards-view', on)
    localStorage.setItem('atlas.cardsView', on ? '1' : '0')
    localStorage.setItem('atlas.cardsTouched', '1')
    syncViewBtn()
    if (on) { const pane = document.querySelector('.tab-pane:not([style*="display: none"])'); if (pane) decorateVisible(pane) }
  }
  if (localStorage.getItem('atlas.cardsView') === '1') document.body.classList.add('cards-view')
  syncViewBtn()

  return () => { bar.remove(); scene.remove() }
}
/** 卡片视图切换后补标注当前可见表格（app.js 的 decorateTables 通过全局钩子暴露） */
function decorateVisible(root) { try { globalThis.__ATLAS_DECORATE_TABLES__?.(root) } catch {} }

/** 打开「更多」底部抽屉：按顶级菜单分组列出当前顶级下全部页面 */
export function openMoreDrawer({ top, topItems, onPick, onClose }) {
  document.querySelectorAll('.mb-drawer-mask').forEach((n) => n.remove())
  const mask = document.createElement('div')
  mask.className = 'mb-drawer-mask'
  mask.innerHTML = `<div class="mb-drawer" role="dialog" aria-label="更多页面">
    <div class="mb-drawer-h"><b>${esc(top)}</b><button class="btn" data-close>关闭</button></div>
    <div class="mb-drawer-b">${topItems.map((it) => `<button class="mb-grid-item" data-pick="${esc(it.id)}"><span class="mb-ico">${NAV_EMOJI[it.id] || '•'}</span><span>${esc(it.title)}</span></button>`).join('') || '<div class="muted">当前分组没有可用页面</div>'}</div>
  </div>`
  document.body.appendChild(mask)
  mask.addEventListener('click', (e) => { if (e.target === mask) { mask.remove(); onClose && onClose() } })
  mask.querySelector('[data-close]').onclick = () => { mask.remove(); onClose && onClose() }
  mask.querySelectorAll('[data-pick]').forEach((b) => b.onclick = () => { const id = b.dataset.pick; mask.remove(); onPick(id) })
}
