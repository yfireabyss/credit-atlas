import { spawn } from 'node:child_process';
const PORT=9224;
const chrome=spawn('chromium-browser',['--headless','--disable-gpu','--no-sandbox','--hide-scrollbars',
  `--remote-debugging-port=${PORT}`,'--window-size=390,844','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let wsUrl;
for(let i=0;i<40;i++){try{const r=await fetch(`http://127.0.0.1:${PORT}/json/list`);const l=await r.json();
 const p=l.find(t=>t.type==='page');if(p?.webSocketDebuggerUrl){wsUrl=p.webSocketDebuggerUrl;break;}}catch{}await sleep(300);}
const ws=new WebSocket(wsUrl);let id=0;const pend=new Map();
ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id);}});
await new Promise(r=>ws.addEventListener('open',r));
const send=(m,p={})=>new Promise(res=>{const i=++id;pend.set(i,res);ws.send(JSON.stringify({id:i,method:m,params:p}));});
const ev=async e=>{const r=await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.result?.value;};
await send('Page.enable');await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
await send('Page.navigate',{url:'http://192.168.188.11:3100/'});await sleep(2500);
await ev(`document.getElementById('u').value='fireabyss';document.getElementById('p').value='yQ19841115.';doLogin();'x'`);
await sleep(5000);
console.log('默认状态:', await ev(`JSON.stringify({
  trendTag: document.getElementById('trendTag').textContent,
  gTrendTag: document.getElementById('gTrendTag').textContent,
  onBtn: [...document.querySelectorAll('.trend button')].filter(b=>b.classList.contains('on')).map(b=>b.textContent),
  tSum: document.getElementById('tSum').textContent,
  gSum: document.getElementById('gSum').textContent,
  trendPts: document.getElementById('trendBox').querySelectorAll('rect').length
})`));
await ev(`setTrend(30);'x'`); await sleep(800);
console.log('切到30天:', await ev(`JSON.stringify({
  trendTag: document.getElementById('trendTag').textContent,
  onBtn: [...document.querySelectorAll('.trend button')].filter(b=>b.classList.contains('on')).map(b=>b.textContent)
})`));
ws.close();chrome.kill();process.exit(0);
