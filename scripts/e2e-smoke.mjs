#!/usr/bin/env node
/** 0.4.0 e2e 回归：登录 / 分页 / 弹窗 / 声明联动 / 删除（零额外依赖，CDP 协议驱动） */
import { spawn } from 'node:child_process'
import fs from 'node:fs'

const BASE = process.env.ATLAS_URL || 'http://192.168.188.11:3100'
const PASS = process.env.ATLAS_PASS || 'yY19841115'
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome'
const PORT = 9333
const results = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, timeout = 8000) => { const t = Date.now(); while (Date.now() - t < timeout) { try { if (await c.evalJs(fn)) return true } catch {} await sleep(200) } return false }
const before_after_ok = (a, b) => a !== b
const openPage = async (id, readyExpr) => {
  await waitFor(`!!globalThis.__ATLAS_OPEN_PAGE__`, 10000)
  await c.evalJs(`globalThis.__ATLAS_OPEN_PAGE__(${JSON.stringify(id)})`)
  await waitFor(readyExpr, 10000)
}
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }

async function cdp() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const page = list.find((t) => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let id = 0, pending = new Map()
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result) } }
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })) })
  const evalJs = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result?.value }
  return { send, evalJs, close: () => ws.close() }
}

let c = null
const proc = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--user-data-dir=/tmp/dsh/e2e-profile-' + Date.now(), 'about:blank'], { stdio: 'ignore' })
try {
  for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/json`); break } catch { await sleep(250) } }
  c = await cdp()
  await c.send('Page.enable'); await c.send('Runtime.enable')
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await c.send('Page.navigate', { url: BASE + '/?e2e=' + Date.now() })
  await waitFor(`!!document.querySelector('#lg-p')`, 10000)
  check('登录页密码框可编辑', await c.evalJs(`(() => { const p=document.querySelector('#lg-p'); return !!p && !p.disabled && document.elementFromPoint(p.getBoundingClientRect().x+10,p.getBoundingClientRect().y+10)===p })()`))
  await c.evalJs(`(() => { const p=document.querySelector('#lg-p'); p.value=${JSON.stringify(PASS)}; p.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#lg-btn').click() })()`)
  await sleep(2500)
  check('登录进入控制台', await c.evalJs(`location.hash.startsWith('#/dashboard') && !!document.querySelector('.sidebar')`), await c.evalJs(`location.hash`))

  // 分页：API Key 管理
  await openPage('vkeys', `/共 39 条/.test(document.querySelector('.tab-pane[data-pane="vkeys"]')?.innerText||'')`)
  const pg = await c.evalJs(`(() => { const pane=document.querySelector('.tab-pane[data-pane="vkeys"]'); const t=pane?.querySelector('.pager')?.innerText||''; return {total:t.match(/共 [\\d,]+ 条/)?.[0]||'', size:pane?.querySelector('.pg-size')?.value, rows:pane?.querySelectorAll('table tbody tr').length} })()`)
  check('服务端分页（vkeys）', pg.size === '15' && /共 39 条/.test(pg.total), JSON.stringify(pg))
  await c.evalJs(`(() => { const s=document.querySelector('.tab-pane[data-pane="vkeys"] .pg-size'); s.value='30'; s.dispatchEvent(new Event('change')) })()`)
  await waitFor(`document.querySelectorAll('.tab-pane[data-pane="vkeys"] table tbody tr').length===30`)
  check('分页每页 30 条', await c.evalJs(`document.querySelector('.tab-pane[data-pane="vkeys"] .pg-size')?.value==='30' && document.querySelectorAll('.tab-pane[data-pane="vkeys"] table tbody tr').length===30`))

  // 插件弹窗 + 能力开关 + 模型分档
  await openPage('plugin-center', `[...document.querySelectorAll('[data-pc-cfg]')].some(x=>x.dataset.pcCfg.includes('dsh-connect-trae'))`)
  await c.evalJs(`(() => { const b=[...document.querySelectorAll('[data-pc-cfg]')].find(x=>x.dataset.pcCfg.includes('dsh-connect-trae')); if(b) b.click() })()`)
  await waitFor(`!!document.querySelector('[data-plugin-modal]')`)
  await waitFor(`!!document.querySelector('[data-plugin-modal]')`)
  await c.evalJs(`document.querySelector('[data-pmtab="ability"]')?.click()`)
  await waitFor(`document.querySelectorAll('[data-cap]').length>=3`)
  check('Trae 能力开关即时渲染', await c.evalJs(`document.querySelectorAll('[data-cap]').length>=3 && !!document.querySelector('#cap-poll')`))
  await c.evalJs(`document.querySelector('[data-pmtab="model"]')?.click()`)
  await waitFor(`document.querySelectorAll('.ctx-select').length>0`)
  check('Trae 模型上下文分档下拉', await c.evalJs(`document.querySelectorAll('.ctx-select').length>0 && [...document.querySelector('.ctx-select').options].some(o=>o.value==='350000')`))
  check('Trae 识图能力跟随上游', await c.evalJs(`[...document.querySelectorAll('#pm-model-box .badge')].some(b=>b.textContent.includes('上游'))`))
  await c.evalJs(`document.querySelector('[data-plugin-modal] [data-close]')?.click()`); await waitFor(`!document.querySelector('[data-plugin-modal]')`)

  // 渠道列表
  await openPage('channels', `document.querySelectorAll('#ch-list tbody tr').length===6`)
  check('渠道页模块化加载', await c.evalJs(`document.querySelectorAll('#ch-list tbody tr').length===6`))

  // 货币/运营新页
  await openPage('redemptions', `!!document.querySelector('#rc-gen')`)
  check('兑换码页模块化加载', await c.evalJs(`!!document.querySelector('#rc-gen') && !!document.querySelector('#rc-list')`))
  await openPage('system-tasks', `!!document.querySelector('#tk-add')`)
  check('系统任务页模块化加载', await c.evalJs(`!!document.querySelector('#tk-add') && !!document.querySelector('#tk-list')`))


  // 声明一致性：上游模型列表的声明按钮与徽标一致（只读，不改动生产数据）
  await openPage('models', `document.querySelectorAll('.tab-pane[data-pane="models"] #md-tabs button').length===3`)
  await c.evalJs(`document.querySelector('.tab-pane[data-pane="models"] #md-tabs [data-md="up"]').click()`)
  await waitFor(`document.querySelectorAll('.tab-pane[data-pane="models"] #md-sub [data-md-decl]').length>0`)
  const declCheck = await c.evalJs('(() => { const rows=[...document.querySelectorAll(".tab-pane[data-pane=models] #md-sub tbody tr")]; return {rows:rows.length, bad:rows.filter(r=>{const b=r.querySelector("[data-md-decl]"); const t=r.children[5]?.textContent||""; return b && (b.dataset.mdExposed==="1") !== t.includes("已声明")}).slice(0,2).map(r=>r.innerText.slice(0,80))} })()')
  check('声明与上游表一致性', declCheck.rows>0 && declCheck.bad.length===0, JSON.stringify(declCheck))

  // 策略删除：创建后立即删除，核对列表清空
  await openPage('ops-center', `!!document.querySelector('#pl-add')`)
  await c.evalJs(`(() => { document.querySelector('#pl-t').value='e2e-target'; document.querySelector('#pl-j').value='{}'; document.querySelector('#pl-add').click() })()`)
  await waitFor(`document.querySelectorAll('[data-pl-del]').length>0`)
  await c.evalJs(`document.querySelector('[data-pl-del]')?.click()`)
  await waitFor(`document.querySelectorAll('[data-pl-del]').length===0`)
  check('请求策略删除', await c.evalJs(`document.querySelectorAll('[data-pl-del]').length===0`))

  c.close()
} finally { proc.kill('SIGKILL') }
const failed = results.filter((r) => !r.ok)
console.log(`\nE2E: ${results.length - failed.length}/${results.length} PASS`)
if (failed.length) process.exit(1)
