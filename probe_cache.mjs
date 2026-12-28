#!/usr/bin/env node
// 缓存计费实验：同一段长前缀发两次。
//   第 1 次 = 冷（未命中缓存），第 2 次 = 热（应命中缓存）
// 对比两次的扣分，就能看出「缓存 token 到底计不计价、多少钱」。
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const CRED = process.env.CRED_DIR || '/app/credentials';
const CST = (ms) => new Date(ms + 8 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
const log = (...a) => console.log(...a);
const N = 20000;                       // 前缀 token 量（够触发缓存）
const PREFIX = '请只回复数字0。以下是唯一标识内容，请忽略但保留长度：' + randomBytes(12000).toString('hex');
const SUFFIX = randomBytes(200).toString('hex');

// ---------- WorkBuddy 缓存计费探针 ----------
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
  for (let i = 0; i < 2; i++) {
    const content = PREFIX + SUFFIX + i;      // 只改末尾一个字符 → 前缀可命中缓存
    const r = await fetch(`${base}/v2/chat/completions`, { method: 'POST', headers: { ...H, Accept: 'text/event-stream' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content }], max_tokens: 8, stream: true }) });
    const txt = await r.text();
    let inp = 0, out = 0, cache = 0;
    for (const l of txt.split('\n')) { if (!l.startsWith('data:')) continue;
      try { const j = JSON.parse(l.slice(5).trim());
        if (j.usage) { inp = Number(j.usage.prompt_tokens ?? j.usage.input_tokens ?? 0);
          out = Number(j.usage.completion_tokens ?? j.usage.output_tokens ?? 0);
          cache = Number(j.usage.cache_read_input_tokens ?? j.usage.cacheReadTokens ?? 0); } } catch {} }
    sent.push({ i, inp, out, cache, key: content.slice(0, 40) });
    log(`  WB 第${i + 1}次: in=${inp} out=${out} cache=${cache}`);
    await new Promise(s => setTimeout(s, 2000));
  }
  log('  等待账单落库 140s ...');
  await new Promise(s => setTimeout(s, 140000));
  const now = Date.now();
  const rr = await fetch(`${base}/billing/meter/get-user-request-usage`, { method: 'POST', headers: H,
    body: JSON.stringify({ startTime: CST(now - 3600e3), endTime: CST(now), pageNum: 1, pageSize: 300, type: 'day' }) });
  const rows = (await rr.json().catch(() => ({})))?.data?.data ?? [];
  for (const s of sent) {
    const hit = rows.filter(x => String(x.input || '').startsWith(s.key));
    log(`  WB 第${s.i + 1}次 扣分: ${hit.length ? hit[0].credit : '未找到'}`);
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
  for (let i = 0; i < 2; i++) {
    const before = await remain();
    const r = await fetch('https://agent.minimax.cn/mavis/api/v1/llm/v1/messages', { method: 'POST', headers: H,
      body: JSON.stringify({ model: 'MiniMax-M3.1-Flash', max_tokens: 8,
        messages: [{ role: 'user', content: PREFIX + SUFFIX + i }] }) });
    const j = await r.json().catch(() => ({}));
    const u = j.usage || {};
    await new Promise(s => setTimeout(s, 6000));
    const after = await remain();
    log(`  MM 第${i + 1}次: in=${u.input_tokens ?? u.prompt_tokens} out=${u.output_tokens ?? u.completion_tokens} cache=${u.cache_read_input_tokens ?? 0} 扣分=${(before - after).toFixed(4)}`);
  }
}

// ---------- Trae 缓存计费探针 ----------
async function traeTest() {
  const pool = JSON.parse(fs.readFileSync(path.join(CRED, '.trae-auth.cn.json'), 'utf8'));
  const c = pool.credentials[0];
  const t = randomUUID().replaceAll('-', '');
  const H = { Authorization: `Cloud-IDE-JWT ${c.accessToken}`, 'X-Ide-Token': c.accessToken,
    'Content-Type': 'application/json', 'x-plugin-channel': 'icube-ai', 'User-Agent': 'Trae/0.1.51',
    'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8', 'x-app-version-code': '20260716',
    'x-ide-version-code': '20260716', 'x-ide-version-type': 'stable',
    'x-machine-id': randomUUID().replaceAll('-', ''), 'x-device-id': randomUUID().replaceAll('-', ''),
    'x-device-type': 'linux', 'request-traffic-type': 'prod', 'x-custom-trace-id': t,
    'x-flow-traceparent': `04-${t}-${t.slice(0, 16)}-01`, Accept: 'text/event-stream' };
  const sessions = [];
  for (let i = 0; i < 2; i++) {
    const sid = randomUUID();
    const r = await fetch('https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat', { method: 'POST', headers: H,
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', config_name: 'deepseek-v4.1-flash', function: 'solo_work_remote',
        messages: [{ role: 'user', content: [{ type: 'text', text: PREFIX + SUFFIX + i }] }],
        stream: true, session_id: sid }) });
    const txt = await r.text();
    let inp = 0, out = 0, cache = 0;
    for (const l of txt.split('\n')) { if (!l.startsWith('data:')) continue;
      try { const j = JSON.parse(l.slice(5).trim());
        if (j.prompt_tokens != null) { inp = Number(j.prompt_tokens); out = Number(j.completion_tokens);
          cache = Number(j.cache_read_input_tokens ?? 0); } } catch {} }
    sessions.push({ i, sid, inp, out, cache });
    log(`  Trae 第${i + 1}次: in=${inp} out=${out} cache=${cache}`);
    await new Promise(s => setTimeout(s, 2000));
  }
  await new Promise(s => setTimeout(s, 8000));
  const now = Math.floor(Date.now() / 1000);
  const r = await fetch(`${c.host}/trae/api/v1/pay/query_user_usage_group_by_session`, { method: 'POST', headers: H,
    body: JSON.stringify({ start_time: now - 3600, end_time: now + 60, page_size: 50, page_num: 1, usage_type: [7] }) });
  const rows = (await r.json().catch(() => ({})))?.user_usage_group_by_sessions ?? [];
  for (const s of sessions) {
    const hit = rows.filter(x => String(x.session_id) === s.sid);
    const credit = hit.length ? (hit[0].usage_group_details || []).reduce((t, d) => t + Number(d.credits_float ?? 0), 0) : null;
    log(`  Trae 第${s.i + 1}次 扣分: ${credit}`);
  }
}

(async () => {
  log('--- MiniMax ---'); await mmTest();
  log('--- Trae ---'); await traeTest();
  log('--- WorkBuddy ---'); await wbTest();
})();
