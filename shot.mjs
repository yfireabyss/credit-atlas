// 用 Chromium DevTools 协议在手机视口登录并截图
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 9222;
const URL = process.argv[2] || 'http://192.168.188.11:3100/';
const OUT = process.argv[3] || '/home/fireabyss/31-Projects/credit-pool-service/mobile.png';
const USER = 'fireabyss';
const PASS = 'yQ19841115.';

const chrome = spawn('chromium-browser', [
  '--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`,
  '--window-size=390,844',
  'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getWs() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await r.json();
      const page = list.find(t => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(300);
  }
  throw new Error('无法连接 Chrome DevTools');
}

const wsUrl = await getWs();
const ws = new WebSocket(wsUrl);
let id = 0;
const pending = new Map();
ws.addEventListener('message', ev => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.exceptionThrown') {
    console.log('PAGE EXCEPTION:', JSON.stringify(msg.params.exceptionDetails).slice(0,600));
  }
  if (msg.method === 'Runtime.consoleAPICalled' && ['error','warning'].includes(msg.params.type)) {
    console.log('PAGE CONSOLE', msg.params.type + ':',
      msg.params.args.map(a=>a.value ?? a.description).join(' ').slice(0,400));
  }
});
await new Promise(r => ws.addEventListener('open', r));

function send(method, params = {}) {
  const mid = ++id;
  return new Promise(res => {
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  return r.result?.result?.value;
}

await send('Page.enable');
await send('Log.enable').catch(()=>{});
await send('Runtime.enable');
await send('Network.enable');
// 模拟手机 UA
await send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
});
await send('Emulation.setUserAgentOverride', {
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
});
await send('Page.navigate', { url: URL });
await sleep(2500);

// 登录：填值 + 点击 + 等待跳转
await evaluate(`
  document.getElementById('u').value = ${JSON.stringify(USER)};
  document.getElementById('p').value = ${JSON.stringify(PASS)};
  'filled'
`);
await sleep(300);
const loginResult = await evaluate(`(async()=>{
  try{
    const r = await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({user:${JSON.stringify(USER)},pass:${JSON.stringify(PASS)}})});
    const txt = await r.text();
    return 'status='+r.status+' body='+txt.slice(0,120);
  }catch(e){ return 'ERR '+String(e); }
})()`);
console.log('直接 fetch 登录:', loginResult);
const manual = await evaluate(`(async()=>{
  try{
    await doLogin();
    return 'doLogin done, token=' + (localStorage.getItem('ctoken')||'none');
  }catch(e){ return 'doLogin ERR: ' + (e && e.stack ? e.stack.slice(0,300) : String(e)); }
})()`);
console.log('手动调用 doLogin:', manual);
await sleep(3000);
const st = await evaluate(`JSON.stringify({
  loginVisible: getComputedStyle(document.getElementById('login')).display,
  appVisible: getComputedStyle(document.getElementById('app')).display,
  token: !!localStorage.getItem('ctoken'),
  err: document.getElementById('error').textContent,
  hero: document.getElementById('heroTotal').textContent
})`);
console.log('登录状态:', st);

const full = await evaluate(`document.documentElement.scrollHeight`);
console.log('页面总高:', full);

// 顶部截图
let shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(OUT, Buffer.from(shot.result.data, 'base64'));
console.log('已保存', OUT);

// 滚动后再截一张（趋势图区域）
await evaluate(`window.scrollTo(0, 520)`);
await sleep(800);
shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(OUT.replace('.png', '-2.png'), Buffer.from(shot.result.data, 'base64'));
console.log('已保存', OUT.replace('.png', '-2.png'));

ws.close();
chrome.kill();
process.exit(0);
