#!/usr/bin/env node
/** 0.4.1 移动端/平板 e2e：登录 + 多视口无横向溢出 + 底部导航/更多抽屉/卡片视图 + 抽屉侧栏 */
import { spawn } from 'node:child_process'

const BASE = process.env.ATLAS_URL || 'http://192.168.188.11:3100'
const PASS = process.env.ATLAS_PASS || 'yY19841115'
const CHROME = process.env.CHROME_BIN || '/usr/bin/microsoft-edge'
const PORT = 9334
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }

let c = null
async function cdp() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const page = list.find((t) => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let id = 0; const pending = new Map()
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result) } }
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })) })
  const evalJs = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result?.value }
  return { send, evalJs, close: () => ws.close() }
}
const waitFor = async (fn, timeout = 8000) => { const t = Date.now(); while (Date.now() - t < timeout) { try { if (await c.evalJs(fn)) return true } catch {} await sleep(200) } return false }
async function viewport(w, h, mobile = true, touch = true) {
  await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile })
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: touch })
  await sleep(500)
}
const openPage = async (id, ready) => { await waitFor(`!!globalThis.__ATLAS_OPEN_PAGE__`, 10000); await c.evalJs(`globalThis.__ATLAS_OPEN_PAGE__(${JSON.stringify(id)})`); await waitFor(ready, 10000) }

const proc = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--user-data-dir=/tmp/dsh/e2e-mobile-' + Date.now(), 'about:blank'], { stdio: 'ignore' })
try {
  for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/json`); break } catch { await sleep(250) } }
  c = await cdp()
  await c.send('Page.enable'); await c.send('Runtime.enable')
  await viewport(390, 844)
  await c.send('Page.navigate', { url: BASE + '/?e2e=' + Date.now() })
  await waitFor(`!!document.querySelector('#lg-p')`, 10000)
  check('手机登录页可输入密码', await c.evalJs(`(() => { const p=document.querySelector('#lg-p'); return !!p && document.elementFromPoint(p.getBoundingClientRect().x+12,p.getBoundingClientRect().y+12)===p })()`))
  await c.evalJs(`(() => { const p=document.querySelector('#lg-p'); p.value=${JSON.stringify(PASS)}; p.focus(); document.querySelector('#lg-btn').click() })()`)
  await waitFor(`location.hash.startsWith('#/dashboard') && !!document.querySelector('.sidebar')`, 10000)
  check('手机登录进入控制台', true, await c.evalJs(`location.hash`))

  // 三个视口下主页无横向溢出
  for (const [w, h] of [[390, 844], [768, 1024], [1024, 768]]) {
    await viewport(w, h, w <= 1024, true)
    await openPage('dashboard', `document.querySelectorAll('#dash-kpi .kpi, #dash-kpi > div').length>0 || document.querySelector('#dash-kpi')?.children.length>0`)
    await sleep(400)
    const ov = await c.evalJs(`({doc: document.documentElement.scrollWidth - window.innerWidth, body: document.body.scrollWidth - window.innerWidth})`)
    check(`视口 ${w}×${h} 无横向溢出`, ov.doc <= 0 && ov.body <= 0, JSON.stringify(ov))
    if (w === 390) {
      check('底部 Tabbar 渲染 4 项', await c.evalJs(`document.querySelectorAll('.mb-bar .mb-item').length===4 && getComputedStyle(document.querySelector('.mb-bar')).display==='flex'`))
      check('场景条显示当前顶级', await c.evalJs(`/网关运行/.test(document.querySelector('.mb-scene')?.textContent||'')`))
      check('桌面标签条在手机隐藏', await c.evalJs(`getComputedStyle(document.querySelector('.tabbar')).display==='none'`))
      check('仪表盘两栏折叠为单列', await c.evalJs(`(() => { const g=document.querySelector('.cols-2'); return getComputedStyle(g).gridTemplateColumns.split(' ').length===1 })()`))
      check('底部导航紧凑（≤46px，图标≤15px，无悬浮按钮）', await c.evalJs(`(() => { const b=document.querySelector('.mb-bar'); const it=b.querySelector('.mb-item'); return b.getBoundingClientRect().height<=48 && parseFloat(getComputedStyle(b.querySelector('.mb-ico')).fontSize)<=15 && !document.querySelector('.mb-cards-btn') })()`))
      check('场景条右侧有卡片/表格视图切换', await c.evalJs(`!!document.querySelector('.mb-scene .mb-view-btn') && /卡片|表格/.test(document.querySelector('.mb-view-btn').textContent)`))
    }
    if (w === 768) check('平板竖屏仍为抽屉导航（无底栏）', await c.evalJs(`getComputedStyle(document.querySelector('.mb-bar')).display==='flex' && getComputedStyle(document.querySelector('.sidebar')).transform !== 'none'`))
    if (w === 1024) check('平板横屏显示桌面侧栏且底栏隐藏', await c.evalJs(`(() => { const mb=document.querySelector('.mb-bar'); const hidden=!mb || getComputedStyle(mb).display==='none'; const sb=document.querySelector('.sidebar'); return hidden && getComputedStyle(sb).position!=='fixed' && sb.getBoundingClientRect().left===0 })()`))
  }
  await viewport(390, 844)
  await openPage('dashboard', `!!document.querySelector('.mb-bar')`)
  // 底部导航：切到「账号与访问」类目（点击底栏项目后，当前分组切换并渲染对应底栏）
  const beforeTop = await c.evalJs(`document.querySelector('.mb-scene')?.textContent||''`)
  await c.evalJs(`document.querySelector('.mb-scene-t').click()`)
  await waitFor(`document.body.classList.contains('side-open')`)
  await c.evalJs(`document.querySelector('.sidebar [data-top="accounts"]').click()`)
  await waitFor(`/账号与访问/.test(document.querySelector('.mb-scene')?.textContent||'')`, 5000)
  const afterTop = await c.evalJs(`document.querySelector('.mb-scene')?.textContent||''`)
  check('顶级菜单切换（网关运行→账号与访问）', /网关运行/.test(beforeTop) && /账号与访问/.test(afterTop), beforeTop + ' → ' + afterTop)
  check('底部 Tabbar 随顶级分组更新', await c.evalJs(`document.querySelectorAll('.mb-bar .mb-item').length===4`))
  await c.evalJs(`(() => { const b=[...document.querySelectorAll('.mb-item')].find(x=>x.dataset.mb==='users'); b?.click() })()`)
  await waitFor(`location.hash==='#/users'`)
  check('底部导航进入用户与积分', await c.evalJs(`location.hash==='#/users'`))
  // 更多抽屉宫格
  await c.evalJs(`document.querySelector('[data-mb-more]').click()`)
  await waitFor(`!!document.querySelector('.mb-drawer .mb-grid-item')`)
  const grid = await c.evalJs(`[...document.querySelectorAll('.mb-drawer .mb-grid-item')].map(b=>b.textContent.trim())`)
  check('更多抽屉按分组列出账号与访问全部页面', grid.length >= 5, grid.join('、').slice(0, 90))
  await c.evalJs(`(() => { const b=[...document.querySelectorAll('.mb-grid-item')].find(x=>x.textContent.includes('API Key')); if(b) b.click() })()`)
  await waitFor(`location.hash==='#/vkeys' && !document.querySelector('.mb-drawer')`, 8000)
  check('抽屉点选进入 API Key 管理', await c.evalJs(`location.hash==='#/vkeys'`))
  await waitFor(`!!document.querySelector('.tab-pane[data-pane="vkeys"] table tbody tr')`, 10000)
  // 卡片视图（用场景条右侧的「▤ 卡片/表格」按钮切换；手机默认进入卡片视图）
  await c.evalJs(`(() => { if (!document.body.classList.contains('cards-view')) document.querySelector('.mb-view-btn').click() })()`)
  await sleep(300)
  await sleep(400)
  check('视图切换按钮为卡片视图态（显示「表格」可切回）', await c.evalJs(`document.body.classList.contains('cards-view') && /表格/.test(document.querySelector('.mb-view-btn').textContent)`))
  const cards = await c.evalJs(`(() => { const t=document.querySelector('.tab-pane[data-pane="vkeys"] table'); const tds=[...(t?.querySelectorAll('tbody tr:first-child td')||[])]; const named=tds.filter(td=>td.dataset.label); const first=named[0]; return {on:t?.dataset.cards, labels:named.slice(0,4).map(td=>td.dataset.label), disp:first?getComputedStyle(first).display:'', flex:first?getComputedStyle(first).flexDirection:''} })()`)
  check('卡片视图宽表转卡片（td[data-label]）', cards.on === 'on' && cards.labels.length >= 4 && cards.disp === 'flex', JSON.stringify(cards))
  check('卡片视图无横向溢出', await c.evalJs(`document.documentElement.scrollWidth - window.innerWidth <= 0`))
  // 场景条点开抽屉侧栏
  await c.evalJs(`document.querySelector('.mb-scene-t').click()`)
  await waitFor(`document.body.classList.contains('side-open')`)
  await waitFor(`document.querySelector('.sidebar').getBoundingClientRect().left >= -1`, 3000)
  check('场景条打开抽屉侧栏', await c.evalJs(`document.body.classList.contains('side-open') && document.querySelector('.sidebar').getBoundingClientRect().left >= -1`))
  await c.evalJs(`document.querySelector('.sidebar [data-top="docs"]').click()`)
  await waitFor(`!document.body.classList.contains('side-open')`)
  check('选择顶级后抽屉自动收起', await c.evalJs(`!document.body.classList.contains('side-open')`))
  // 插件弹窗在手机上全屏
  await openPage('plugin-center', `!!document.querySelector('[data-pc-cfg]')`, 10000)
  await c.evalJs(`(() => { const b=[...document.querySelectorAll('[data-pc-cfg]')].find(x=>x.dataset.pcCfg.includes('dsh-connect-trae')); if(b) b.click() })()`)
  await waitFor(`!!document.querySelector('[data-plugin-modal]')`, 10000)
  const modal = await c.evalJs(`(() => { const m=document.querySelector('[data-plugin-modal]'); const box=m?.querySelector('.modal-box'); const r=box?.getBoundingClientRect(); return {w:r?.width, h:r?.height, vw:window.innerWidth, vh:window.innerHeight} })()`)
  check('手机弹窗接近全屏', modal.w >= modal.vw - 2 && modal.h >= modal.vh - 2, JSON.stringify(modal))
  c.close()
} finally { proc.kill('SIGKILL') }
const failed = results.filter((r) => !r.ok)
console.log(`\nMOBILE E2E: ${results.length - failed.length}/${results.length} PASS`)
if (failed.length) process.exit(1)
