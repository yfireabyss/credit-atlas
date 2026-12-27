#!/usr/bin/env node
// Trae 缓存计费实测：同一会话连发 3 次（上下文递增）→ 对比扣分
// 用平台 response 的 metadata.session_id 去账单里精确匹配（之前用自己生成的 id 匹配不上）
import fs from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';

const CRED = process.env.CRED_DIR || '/app/credentials';
const log = (...a) => console.log(...a);
const BASE = randomBytes(24000).toString('hex');
const TAIL = randomBytes(300).toString('hex');

const pool = JSON.parse(fs.readFileSync(`${CRED}/.trae-auth.cn.json`, 'utf8'));
const byId = new Map();
for (const c of (pool.credentials || [])) {
  const k = String(c.userId); const p = byId.get(k);
  if (!p || Number(c.expiresAtMs ?? 0) > Number(p.expiresAtMs ?? 0)) byId.set(k, c);
}
const c = [...byId.values()][0];
const t = randomUUID().replaceAll('-', '');
const H = { Authorization: `Cloud-IDE-JWT ${c.accessToken}`, 'X-Ide-Token': c.accessToken,
  'Content-Type': 'application/json', 'x-plugin-channel': 'icube-ai', 'User-Agent': 'Trae/0.1.51',
  'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8', 'x-app-version-code': '20260716',
  'x-ide-version-code': '20260716', 'x-ide-version-type': 'stable',
  'x-machine-id': randomUUID().replaceAll('-', ''), 'x-device-id': randomUUID().replaceAll('-', ''),
  'x-device-type': 'linux', 'request-traffic-type': 'prod', 'x-custom-trace-id': t,
  'x-flow-traceparent': `04-${t}-${t.slice(0, 16)}-01`, Accept: 'text/event-stream' };

const msgs = [];
const sent = [];
for (let i = 0; i < 3; i++) {
  msgs.push({ role: 'user', content: [{ type: 'text', text: BASE + TAIL + i }] });
  if (i > 0) msgs.splice(msgs.length - 1, 0, { role: 'assistant', content: [{ type: 'text', text: '0' }] });
  const r = await fetch('https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat', { method: 'POST', headers: H,
    body: JSON.stringify({ model: 'deepseek-v4.1-flash', config_name: 'deepseek-v4.1-flash',
      function: 'solo_work_remote', messages: msgs, stream: true, session_id: randomUUID() }) });
  const txt = await r.text();
  let inp = 0, out = 0, cache = 0, sid = null;
  for (const l of txt.split('\n')) {
    if (!l.startsWith('data:')) continue;
    try { const j = JSON.parse(l.slice(5).trim());
      if (j.session_id) sid = j.session_id;
      if (j.prompt_tokens != null) { inp = Number(j.prompt_tokens); out = Number(j.completion_tokens);
        cache = Number(j.cache_read_input_tokens ?? 0); } } catch {}
  }
  sent.push({ i, inp, out, cache, sid });
  log(`  第${i + 1}次: in=${inp} out=${out} cache=${cache} session=${sid}`);
  await new Promise(s => setTimeout(s, 2500));
}
await new Promise(s => setTimeout(s, 9000));
const now = Math.floor(Date.now() / 1000);
const r = await fetch(`${c.host}/trae/api/v1/pay/query_user_usage_group_by_session`, { method: 'POST', headers: H,
  body: JSON.stringify({ start_time: now - 3600, end_time: now + 120, page_size: 50, page_num: 1, usage_type: [7] }) });
const rows = (await r.json().catch(() => ({})))?.user_usage_group_by_sessions ?? [];
log(`  账单行 ${rows.length}，session_id 列表: ${rows.map(x => String(x.session_id).slice(0, 8)).join(',')}`);
for (const s of sent) {
  const hit = rows.filter(x => String(x.session_id) === String(s.sid));
  let credit = null;
  if (hit.length) {
    const d = hit[0].usage_group_details || [];
    credit = d.length ? d.reduce((x, y) => x + Number(y.credits_float ?? 0), 0) : Number(hit[0].credits_float ?? 0);
    log(`  第${s.i + 1}次 扣分=${credit}  cost_money=${hit[0].cost_money_float}  rows=${hit.length}`);
  } else {
    // 退化：按时间+模型找最近一条
    const cand = rows.filter(x => (x.model_name || '').toLowerCase().includes('deepseek'))
      .sort((a, b) => (b.usage_time ?? 0) - (a.usage_time ?? 0));
    log(`  第${s.i + 1}次: session 未匹配; 最近账单行 ${cand.slice(0, 3).map(x => `${new Date(x.usage_time * 1000).toISOString().slice(11, 19)}:${x.credits_float}`).join(' ')}`);
  }
  s.credit = credit;
}
fs.writeFileSync('/tmp/trae_cache.json', JSON.stringify(sent, null, 1));
