#!/usr/bin/env node
// 缓存计费实验（真实场景模拟）
// 真实 DSH 流量是「同一会话、上下文越来越长」→ 前面那段会命中平台缓存。
// 这里模拟：同一会话连发 3 次，第 2、3 次把上文带上（所以前缀可命中缓存），
// 每次末尾加一个唯一字符（保证不完全相同）。
// 对比三次的扣分 → 推出「缓存 token 到底按多少钱计费」。
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const CRED = process.env.CRED_DIR || '/app/credentials';
const CST = (ms) => new Date(ms + 8 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
const log = (...a) => console.log(...a);
const BASE = randomBytes(24000).toString('hex');       // ~24k token 前缀
const TAIL = randomBytes(300).toString('hex');

// ---------- WorkBuddy 缓存计费探针（二） ----------
async function wbTest() {
  const dir = path.join(CRED, 'workbuddy-vault/cn');
  const files = fs.readdirSync(dir).filter(x => x.endsWith('.json'));
  const d = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
  const au = d.auth || {};
  const isAi = (au.domain || '').includes('.workbuddy.ai');
  const base = isAi ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
  const H = { Authorization: `Bearer ${au.accessToken}`, Accept: 'application/json', 'Content-Type': 'application/json',
    'X-User-Id': d.account?.uid || '', 'X-Domain': au.domain || '', 'X-Client-Platform': 'web',
    'X-No-User-Id': '1', 'X-No-Enterprise-Id': '1', 'X-No-Department-Info': '1',
    Origin: base, Referer: `${base}/`, 'User-Agent': 'WorkBuddy' };
  const sent = [];
  const msgs = [];
  for (let i = 0; i < 3; i++) {
    msgs.push({ role: i === 0 ? 'user' : 'user', content: (i === 0 ? '' : '') + BASE + TAIL + i });
    if (i > 0) msgs.splice(msgs.length - 1, 0, { role: 'assistant', content: '0' });
    const r = await fetch(`${base}/v2/chat/completions`, { method: 'POST', headers: { ...H, Accept: 'text/event-stream' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: msgs, max_tokens: 8, stream: true }) });
    const txt = await r.text();
    let inp = 0, out = 0, cache = 0;
    for (const l of txt.split('\n')) { if (!l.startsWith('data:')) continue;
      try { const j = JSON.parse(l.slice(5).trim());
        if (j.usage) { inp = Number(j.usage.prompt_tokens ?? j.usage.input_tokens ?? 0);
          out = Number(j.usage.completion_tokens ?? j.usage.output_tokens ?? 0);
          cache = Number(j.usage.cache_read_input_tokens ?? j.usage.cacheReadTokens ?? 0); } } catch {} }
    sent.push({ i, inp, out, cache, key: (BASE + TAIL + i).slice(0, 40) });
    log(`  WB 第${i + 1}次: in=${inp} out=${out} cache=${cache}`);
    await new Promise(s => setTimeout(s, 2500));
  }
  log('  等账单落库 140s ...');
  await new Promise(s => setTimeout(s, 140000));
  const now = Date.now();
  const rr = await fetch(`${base}/billing/meter/get-user-request-usage`, { method: 'POST', headers: H,
    body: JSON.stringify({ startTime: CST(now - 3600e3), endTime: CST(now), pageNum: 1, pageSize: 300, type: 'day' }) });
  const rows = (await rr.json().catch(() => ({})))?.data?.data ?? [];
  for (const s of sent) {
    const hit = rows.filter(x => String(x.input || '').startsWith(s.key));
    log(`  WB 第${s.i + 1}次 扣分: ${hit.length ? hit[0].credit : '未找到'}`);
    s.credit = hit.length ? Number(hit[0].credit) : null;
  }
  const s = sent;
  if (s[0].credit != null && s[1].credit != null) {
    const dIn = s[1].inp - s[0].inp;
    const dCredit = s[1].credit - s[0].credit;
    log(`\n  第2次相对第1次: 多 ${dIn} token， 多扣 ${dCredit.toFixed(3)} 分`);
    if (s[1].cache > 0) {
      // 缓存部分按 P_cache 元/M，非缓存按 1 元/M（闲时），积分率 35.68
      const RATE = 35.68;
      const cachedNew = s[1].cache - s[0].cache;
      const freshNew = dIn - cachedNew;
      const yuan = (freshNew * 1 + cachedNew * P) / 1e6;   // P 未知
      log(`  缓存命中新增 ${cachedNew} token，新输入 ${freshNew} token`);
      log(`  若缓存计费 P 元/M: 扣分 = ${(dCredit / RATE * 1e6).toFixed(0)} 元 → 解得 P = ${(((dCredit / RATE) * 1e6) - freshNew) / Math.max(1, cachedNew)} 元/M`);
    }
  }
}

// ---------- MiniMax（余额差分） ----------
async function mmTest() {
  const pool = JSON.parse(fs.readFileSync(path.join(CRED, '.minimax-code-pool.json'), 'utf8'));
  const a = (pool.accounts || [])[0];
  const tok = a?.credential?.accessToken;
  const H = { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
  const remain = async () => {
    const r = await fetch('https://agent.minimax.cn/minimax-cloud/api/v1/credit/details?page_number=1&page_size=100',
      { headers: { authorization: `Bearer ${tok}` } });
    const j = await r.json().catch(() => ({}));
    return (j.details || []).reduce((s, x) => s + (Number(x.remaining_amount) || 0), 0);
  };
  const msgs = [];
  for (let i = 0; i < 3; i++) {
    msgs.push({ role: 'user', content: BASE + TAIL + i });
    if (i > 0) msgs.splice(msgs.length - 1, 0, { role: 'assistant', content: '0' });
    const before = await remain();
    const r = await fetch('https://agent.minimax.cn/mavis/api/v1/llm/v1/messages', { method: 'POST', headers: H,
      body: JSON.stringify({ model: 'MiniMax-M3.1-Flash', max_tokens: 8, messages: msgs }) });
    const j = await r.json().catch(() => ({}));
    const u = j.usage || {};
    await new Promise(s => setTimeout(s, 7000));
    const after = await remain();
    log(`  MM 第${i + 1}次: in=${u.input_tokens ?? u.prompt_tokens} out=${u.output_tokens ?? u.completion_tokens} cache=${u.cache_read_input_tokens ?? 0} 扣分=${(before - after).toFixed(4)}`);
  }
}

(async () => {
  log('--- MiniMax ---'); await mmTest();
  log('--- WorkBuddy ---'); await wbTest();
})();
