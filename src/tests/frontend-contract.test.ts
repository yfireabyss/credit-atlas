/** 前端契约基线：防止导航/分页/原生插件路由/缓存头在迭代中回退 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const app = fs.readFileSync('frontend/app.js', 'utf8')
const pagesDir = 'frontend/js/pages'
const pageModules = fs.existsSync(pagesDir) ? fs.readdirSync(pagesDir).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(pagesDir + '/' + f, 'utf8')).join('\n') : ''
const frontendAll = app + '\n' + pageModules
const html = fs.readFileSync('frontend/index.html', 'utf8')
const css = fs.readFileSync('frontend/style.css', 'utf8')
const comp = fs.readFileSync('frontend/js/components.js', 'utf8')

test('前端模块化拆分：api.js / components.js / design/tokens.css', () => {
  assert.ok(fs.existsSync('frontend/js/api.js'))
  assert.ok(fs.existsSync('frontend/js/components.js'))
  assert.ok(fs.existsSync('frontend/js/design/tokens.css'))
  assert.ok(app.includes("from './js/api.js'"))
  assert.ok(app.includes("from './js/components.js'"))
  assert.ok(html.includes('/js/design/tokens.css'))
})

test('宝塔式导航与标签条：顶级菜单 + 该组功能横排 + 侧栏左下角用户信息', () => {
  for (const id of ['gateway', 'accounts', 'plugins', 'docs']) assert.ok(app.includes(`id: '${id}'`), id)
  assert.ok(app.includes('side-user'))
  assert.ok(!app.includes('tab-close-others'), '标签条不应有「关闭其他」')
  assert.ok(!app.includes('topbar'), '不应有重复标题顶栏')
})

test('全站分页组件：15/30/50 + 首页/尾页/跳转', () => {
  assert.ok(comp.includes('[15,30,50]'))
  assert.ok(comp.includes('pg-first') && comp.includes('pg-last') && comp.includes('pg-jump-btn'))
  assert.ok(app.includes('bindPager(') && comp.includes('function bindPager'))
})

test('DSH Web 原生协议：30 条插件路由与原生动作', () => {
  assert.ok(app.includes("pluginPath('usage'"))
  for (const act of ['oauth?action=start', 'transfer?action=export', 'transfer?action=import', 'pool?action=test', 'checkin?region=', 'models/refresh']) {
    assert.ok(app.includes(act), 'missing ' + act)
  }
  assert.ok(app.includes('resolveCordisNode'))
})

test('渠道管理体验：筛选/排序/批量/行内编辑/预设/探测', () => {
  for (const token of ['ch-q', 'ch-type', 'ch-health', 'ch-sort', 'ch-bulk-del', 'data-ch-inline', 'PRESETS', '/api/channels/probe-models']) {
    assert.ok(frontendAll.includes(token), token)
  }
})

test('架构补齐：可用性清单 / Key 生命周期 / 设置分组 / 配置导入导出', () => {
  for (const token of ["api/availability/overview", '/api/platform/virtual-keys', 'allowedModels', 'ipAllowlist', 'rateLimitRpm', '/api/config/export', '/api/config/import', '/api/dsh-host/status']) {
    assert.ok(frontendAll.includes(token), 'missing ' + token)
  }
  assert.ok(app.includes("'availability'") && app.includes("'vkeys'"), '导航缺少新页面')
})

test('Key 删除：单个与批量', () => {
  assert.ok(frontendAll.includes("data-vk-del") && frontendAll.includes("vk-bulk-del"), '缺少单个/批量删除')
  assert.ok(app.includes("method: 'DELETE'") && app.includes('/api/platform/virtual-keys/'))
})

test('0.4.0 IA：5 顶级导航与运营页', () => {
  for (const t of ["id: 'gateway'", "id: 'accounts'", "id: 'commerce'", "id: 'plugins'", "id: 'docs'"]) assert.ok(app.includes(t), t)
  for (const p of ['redemptions.js', 'notifications.js', 'system-tasks.js']) assert.ok(app.includes(p), p)
  assert.ok(fs.existsSync('frontend/js/table.js'))
  assert.ok(app.includes("from './js/table.js'"))
})

test('0.4.0 补齐：Passkey/OIDC、钻入式设置、前端页面模块化', () => {
  for (const t of ['passkeyBeginRegister', 'oidcStart', 'SETTINGS_GROUPS', 'setSettingsDrill', "js/pages/redemptions.js"]) {
    assert.ok(app.includes(t) || fs.readFileSync('src/auth-passkey-oidc.ts','utf8').includes(t), t)
  }
  for (const f of ['redemptions.js','notifications.js','system-tasks.js','channels.js','logs.js','users.js','security.js','availability.js','vkeys.js']) {
    assert.ok(fs.existsSync('frontend/js/pages/' + f), 'js/pages/' + f)
  }
  assert.ok(fs.existsSync('frontend/js/pages/notifications.js'))
  assert.ok(fs.existsSync('frontend/js/pages/system-tasks.js'))
})

test('0.4.0 e2e 基线脚本存在', () => {
  const e2e = fs.readFileSync('scripts/e2e-smoke.mjs', 'utf8')
  for (const t of ['登录页密码框可编辑', '服务端分页（vkeys）', 'Trae 能力开关即时渲染', 'Trae 模型上下文分档下拉', 'Trae 识图能力跟随上游']) assert.ok(e2e.includes(t), t)
})

test('0.4.1 移动端导航壳：底部 Tabbar / 更多抽屉 / 卡片视图', () => {
  const mobile = fs.readFileSync('frontend/js/mobile.js', 'utf8')
  for (const t of ['mountMobileShell', 'openMoreDrawer', 'data-mb-more', 'mb-bar', 'cards-view']) assert.ok(mobile.includes(t), t)
  assert.ok(app.includes("from './js/mobile.js'"))
  assert.ok(app.includes('decorateTables') && app.includes('refreshMobileShell'))
  const css = fs.readFileSync('frontend/style.css', 'utf8')
  for (const t of ['.mb-bar{display:flex', '.mb-drawer-mask{display:flex', 'body.cards-view', 'data-label']) assert.ok(css.includes(t), t)
})
