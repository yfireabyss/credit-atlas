// 诊断：逐账号统计抓到多少页/多少条，以及平台声称的 total
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const CRED = process.env.CRED_DIR || '/home/fireabyss/.dsh';
const sleep = ms => new Promise(r => setTimeout(r, ms));

console.log('=== WorkBuddy 逐账号分页诊断 ===');
const files = fs.readdirSync(`${CRED}/workbuddy-vault/cn`).filter(f => f.endsWith('.json'));
for (const f of files) {
  const d = JSON.parse(fs.readFileSync(`${CRED}/workbuddy-vault/cn/${f}`, 'utf8'));
  const base = 'https://www.codebuddy.ai'.includes('.workbuddy.ai') ? 'https://www.workbuddy.ai'
    : (d.auth.domain || '').includes('.workbuddy.ai') ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
  const H = {
    Authorization: `Bearer ${d.auth.accessToken}`, Accept: 'application/json',
    'Content-Type': 'application/json', 'X-User-Id': d.account?.uid || '',
    'X-Domain': d.auth.domain || '', 'X-Client-Platform': 'web',
    'X-No-User-Id': '1', 'X-No-Enterprise-Id': '1', 'X-No-Department-Info': '1',
    Origin: base, Referer: `${base}/`, 'User-Agent': 'WorkBuddy',
  };
  const p2 = ms => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
  const now = Date.now();
  let page = 1, got = 0, claimed = 0, pages = 0, err = '';
  while (page <= 40) {
    try {
      const r = await fetch(`${base}/billing/meter/get-user-request-usage`, {
        method: 'POST', headers: H,
        body: JSON.stringify({
          startTime: p2(now - 30 * 86400000), endTime: p2(now),
          pageNum: page, pageSize: 500, type: 'day' }),
      });
      if (!r.ok) { err = `HTTP ${r.status}`; break; }
      const j = await r.json();
      const rows = j?.data?.data ?? [];
      claimed = j?.data?.total ?? 0;
      if (!rows.length) break;
      got += rows.length; pages++; page++;
    } catch (e) { err = String(e).slice(0, 60); break; }
  }
  const today = '2026-12-09';
  console.log(`  ${(d.account?.nickname || '?').padEnd(12)} 抓到 ${String(got).padStart(6)} / 平台称 ${String(claimed).padStart(6)}  页数 ${pages}  ${err ? 'ERR ' + err : ''}`);
  await sleep(200);
}

console.log('\n=== Trae 逐账号分页诊断 ===');
const pool = JSON.parse(fs.readFileSync(`${CRED}/.trae-auth.cn.json`, 'utf8'));
const seen = new Set();
for (const c of pool.credentials) {
  const key = String(c.userId);
  if (seen.has(key)) { console.log(`  ${(c.accountName || '').padEnd(12)} 重复凭据，跳过`); continue; }
  seen.add(key);
  const t = randomUUID().replaceAll('-', '').slice(0, 32);
  const H = {
    Authorization: `Cloud-IDE-JWT ${c.accessToken}`, 'X-Ide-Token': c.accessToken,
    'x-plugin-channel': 'icube-ai', 'User-Agent': 'Trae/0.1.51',
    'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
    'x-app-version-code': '0.1.51', 'x-ide-version-code': '0.1.51',
    'x-custom-trace-id': t, 'request-traffic-type': 'prod',
    'Content-Type': 'application/json', Origin: 'https://www.trae.cn', Referer: 'https://www.trae.cn/',
  };
  const now = Math.floor(Date.now() / 1000), start = now - 30 * 86400;
  let page = 1, got = 0, claimed = 0, pages = 0, err = '', today = 0;
  while (page <= 60) {
    try {
      const r = await fetch(`${c.host}/trae/api/v1/pay/query_user_usage_group_by_session`, {
        method: 'POST', headers: H,
        body: JSON.stringify({ start_time: start, end_time: now, page_size: 50, page_num: page, usage_type: [7] }),
      });
      if (!r.ok) { err = `HTTP ${r.status}`; break; }
      const j = await r.json();
      const rows = j?.user_usage_group_by_sessions ?? [];
      claimed = j?.total ?? 0;
      if (!rows.length) break;
      got += rows.length; pages++;
      for (const x of rows) {
        const d = new Date(x.usage_time * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 10);
        if (d === '2026-12-09') today++;
      }
      if (got >= claimed) break;
      page++;
    } catch (e) { err = String(e).slice(0, 60); break; }
  }
  console.log(`  ${(c.accountName || '').padEnd(12)} 抓到 ${String(got).padStart(6)} / 平台称 ${String(claimed).padStart(6)}  页数 ${pages}  今日 ${today}  ${err ? 'ERR ' + err : ''}`);
  await sleep(200);
}
