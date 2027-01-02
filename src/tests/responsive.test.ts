/** 0.4.1 响应式（手机 / 平板）契约守卫 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const css = fs.readFileSync('frontend/style.css', 'utf8')
const app = fs.readFileSync('frontend/app.js', 'utf8')
const html = fs.readFileSync('frontend/index.html', 'utf8')

test('viewport 元标签存在', () => {
  assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/)
})

test('手机抽屉式侧栏与遮罩', () => {
  for (const token of ['side-backdrop', 'side-toggle', 'side-close', 'side-open', 'only-mobile']) assert.ok(app.includes(token), token)
  assert.match(css, /body\.side-open \.sidebar\{transform:translateX\(0\)\}/)
  assert.match(css, /body\.side-open \.side-backdrop\{display:block/)
})

test('三个响应式断点：1100 / 900 / 520', () => {
  assert.match(css, /@media \(min-width:901px\) and \(max-width:1100px\)/)
  assert.match(css, /@media \(max-width:900px\)/)
  assert.match(css, /@media \(max-width:520px\)/)
  assert.match(css, /@media \(hover:none\) and \(pointer:coarse\)/)
})

test('触屏可点击与输入框防 iOS 缩放', () => {
  assert.match(css, /\.btn\{min-height:38px/)
  assert.match(css, /font-size:16px/)
  assert.match(css, /input\[type=checkbox\],input\[type=radio\]\{width:18px;height:18px/)
})

test('宽表格横向滚动，不撑破页面', () => {
  assert.match(css, /table:has\(th:nth-child\(6\)\)\{min-width:660px\}/)
  assert.match(css, /table:has\(th:nth-child\(8\)\)\{min-width:880px\}/)
  assert.match(css, /overflow-x:auto/)
})

test('移动端弹窗全屏与安全区', () => {
  assert.match(css, /\.modal-box\{width:100%!important;max-width:100%!important;height:100dvh/)
  assert.match(css, /env\(safe-area-inset-bottom,0px\)/)
})

test('移动端底部导航/更多抽屉/卡片视图脚本就位', () => {
  const mobile = fs.readFileSync('frontend/js/mobile.js', 'utf8')
  for (const t of ['PRIMARY_SPLIT', 'openMoreDrawer', 'mb-drawer', 'cards-view', 'mb-scene']) assert.ok(mobile.includes(t), t)
  const css = fs.readFileSync('frontend/style.css', 'utf8')
  for (const t of ['.mb-bar{display:flex', '.mb-drawer-mask{display:flex', '.cols-2{grid-template-columns:1fr!important}', 'body.cards-view .tab-pane table[data-cards="on"] thead{display:none}']) assert.ok(css.includes(t), t)
  assert.ok(fs.existsSync('scripts/e2e-mobile.mjs'))
})

test('手机底部导航紧凑（46px）且无悬浮遮挡按钮', () => {
  assert.match(css, /\.mb-bar\{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:95;height:calc\(46px \+ env\(safe-area-inset-bottom,0px\)\)/)
  assert.match(css, /\.mb-item\{flex:1 1 0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;border:0;background:none;color:var\(--muted\);font-size:10px;line-height:1\.1;padding:3px 2px/)
  assert.match(css, /\.mb-cards-btn\{display:none\}/)
  assert.match(css, /\.mb-view-btn\{/)
  const mobile = fs.readFileSync('frontend/js/mobile.js', 'utf8')
  assert.ok(mobile.includes('mb-view-btn') && mobile.includes('decorateVisible'))
  assert.ok(!mobile.includes("className = 'mb-cards-btn'"))
})
