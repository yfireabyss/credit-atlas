// 实测：在密码框按回车是否能登录（CDP，不点按钮）
import { spawn } from 'node:child_process';
const PORT = 9226;
const chrome = spawn('chromium-browser', ['--headless', '--disable-gpu', '--no-sandbox',
  '--hide-scrollbars', `--remote-debugging-port=${PORT}`, '--window-size=1440,900', 'about:blank'],
  { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let wsUrl;
for (let i = 0; i < 40; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    const l = await r.json();
    const p = l.find(t => t.type === 'page');
    if (p?.webSocketDebuggerUrl) { wsUrl = p.webSocketDebuggerUrl; break; }
  } catch {}
  await sleep(300);
}
const ws = new WebSocket(wsUrl); let id = 0; const pend = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
await new Promise(r => ws.addEventListener('open', r));
const send = (method, params = {}) => new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  return r.result?.result?.value;
};
await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: 'http://192.168.188.11:3100/' });
await sleep(3000);

// 检查是否是 form 结构
const isForm = await ev(`!!document.getElementById('loginForm')`);
const tag = await ev(`document.getElementById('u')?.tagName`);

// 填入账号密码，聚焦密码框
await ev(`document.getElementById('u').value='fireabyss';
           document.getElementById('p').value='yQ19841115.';
           document.getElementById('p').focus(); 'x'`);
await sleep(300);

// 真实按键：Enter
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
await sleep(5000);

const appDisp = await ev(`document.getElementById('app')?.style.display`);
const loginDisp = await ev(`document.getElementById('login')?.style.display`);
const token = await ev(`localStorage.getItem('ctoken')`);
const errTxt = await ev(`document.getElementById('error')?.textContent || ''`);

console.log('登录框是 <form>:', isForm ? '✅' : '❌', '| 用户名输入框标签:', tag);
console.log('回车后 app.display =', appDisp, '| login.display =', loginDisp);
console.log('token 已保存:', token ? '✅ ' + token.slice(0, 10) + '…' : '❌');
console.log('错误提示:', errTxt || '(无)');
console.log('结论:', appDisp === 'block' && token ? '✅ 回车登录成功' : '❌ 回车未触发登录');
ws.close(); chrome.kill(); process.exit(0);
