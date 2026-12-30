#!/usr/bin/env node
// 受控倍率实验（双尺寸法）
// 对每个 (平台, 模型) 发两次请求：输入 token 分别约 SIZES[0] 与 SIZES[1]。
// 每次都从平台自己的逐次账单里取到这次请求的 credit（WB 用 prompt 精确匹配，
// Trae 用 session_id 精确匹配，MiniMax 用余额差分），token 数取自响应 usage。
// 然后对两个点解直线： credit = a + b × tokens
//   b = 每 token 消耗积分（= 倍率 × 平台底价），a = 固定开销
// 这样不需要任何外部假设，也不受日志/账单人口错配影响。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';

const CRED = process.env.CRED_DIR || '/app/credentials';
const SIZES = [9000, 21000];          // 目标输入 token
const WAIT_MS = 12000;                 // 等平台结算
const log = (...a) => console.log(...a);

function promptOf(target) {
  const noise = randomBytes(target * 2).toString('hex');
  let s = '';
  while (s.length < target * 3) s += noise + ' ';
  return `请只回复数字0。以下是唯一标识内容，请忽略但保留长度：${s}`;
}

// ============ 通用 SSE 解析 ============
function parseSSE(txt) {
  const events = [];
  let usage = null, id = null, err = null, content = '';
  for (const raw of txt.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let ev = null, data = line;
    if (line.startsWith('event:')) { ev = line.slice(6).trim(); const nx = txt.indexOf('\n', txt.indexOf(line)); continue; }
    if (line.startsWith('data:')) data = line.slice(5).trim();
    else if (!line.startsWith('{') && !ev) continue;
    if (!data || data === '[DONE]') continue;
    let j; try { j = JSON.parse(data); } catch { continue; }
    events.push(ev || j.type || '?');
    if (j.error) err = JSON.stringify(j.error).slice(0, 200);
    id = id || j.id || j.session_id || j.response?.id || null;
    const u = j.usage || j.response?.usage || j.message?.usage || j.delta?.usage || j.data?.usage;
    if (u) usage = u;
    if (j.prompt_tokens != null || j.total_tokens != null || j.completion_tokens != null)
      usage = { prompt_tokens: j.prompt_tokens, completion_tokens: j.completion_tokens,
                total_tokens: j.total_tokens, cache_read_input_tokens: j.cache_read_input_tokens };
    const t = j.choices?.[0]?.delta?.content || j.content || j.text || j.chunk || '';
    if (typeof t === 'string') content += t;
  }
  const inp = Number(usage?.input_tokens ?? usage?.prompt_tokens ?? usage?.promptTokens ?? 0);
  const out = Number(usage?.output_tokens ?? usage?.completion_tokens ?? usage?.completionTokens ?? 0);
  const cache = Number(usage?.cache_read_input_tokens ?? usage?.cacheReadTokens ?? 0);
  return { inp, out, cache, usage, id, err, events, content };
}
async function postSSE(url, headers, body) {
  const r = await fetch(url, { method: 'POST', headers: { ...headers, Accept: 'text/event-stream' },
    body: JSON.stringify(body) });
  const txt = await r.text();
  return { status: r.status, txt, ...parseSSE(txt) };
}

const CST = (ms) => new Date(ms + 8 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
const results = [];

// ============ WorkBuddy 探针 ============
function wbCtx(d) {
  const au = d.auth || {};
  const isAi = (au.domain || '').includes('.workbuddy.ai');
  const base = isAi ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
  const H = { Authorization: `Bearer ${au.accessToken}`, Accept: 'application/json', 'Content-Type': 'application/json',
    'X-User-Id': d.account?.uid || '', 'X-Domain': au.domain || '', 'X-Client-Platform': 'web',
    'X-No-User-Id': '1', 'X-No-Enterprise-Id': '1', 'X-No-Department-Info': '1',
    Origin: base, Referer: `${base}/`, 'User-Agent': 'WorkBuddy' };
  return { base, H, nick: d.account?.nickname || '' };
}
async function wbCredits(ctx, sinceMs) {
  const now = Date.now();
  const r = await fetch(`${ctx.base}/billing/meter/get-user-request-usage`, { method: 'POST', headers: ctx.H,
    body: JSON.stringify({ startTime: CST(now - 3600e3), endTime: CST(now), pageNum: 1, pageSize: 200, type: 'day' }) });
  const j = await r.json().catch(() => ({}));
  return j?.data?.data ?? [];
}
async function probeWorkBuddy(models) {
  const dir = path.join(CRED, 'workbuddy-vault/cn');
  const files = fs.readdirSync(dir).filter(x => x.endsWith('.json'));
  for (const f of files) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const ctx = wbCtx(d);
    for (const model of models) {
      const pts = [];
      for (const size of SIZES) {
        const prompt = promptOf(size);
        const t0 = Date.now();
        const r = await postSSE(`${ctx.base}/v2/chat/completions`, ctx.H,
          { model, messages: [{ role: 'user', content: prompt }], max_tokens: 8, stream: true });
        if (r.status !== 200 || !r.inp) { log(`  WB ${model} HTTP ${r.status} ${r.txt.slice(0, 120)}`); break; }
        await new Promise(s => setTimeout(s, WAIT_MS));
        const key = prompt.slice(0, 120);
        let hit = [];
        for (let a = 0; a < 5 && !hit.length; a++) {
          const rows = await wbCredits(ctx, t0);
          hit = rows.filter(x => String(x.input || '').startsWith(key.slice(0, 40)));
          if (!hit.length) await new Promise(s => setTimeout(s, 5000));
        }
        const credit = hit.length ? Number(hit[0].credit) : null;
        const tok = r.inp + r.out;
        log(`  WB ${model.padEnd(22)} in=${String(r.inp).padStart(6)} out=${String(r.out).padStart(4)} credit=${credit} (匹配${hit.length})`);
        if (credit != null) pts.push({ tok, credit, inp: r.inp, out: r.out, cache: r.cache });
      }
      if (pts.length === 2) results.push({ platform: 'WorkBuddy', model, account: ctx.nick, pts });
    }
    break;
  }
}

// ============ Trae 探针 ============
function traeHeaders(c) {
  const t = randomUUID().replaceAll('-', '');
  return { Authorization: `Cloud-IDE-JWT ${c.accessToken}`, 'X-Ide-Token': c.accessToken,
    'Content-Type': 'application/json', 'x-plugin-channel': 'icube-ai', 'User-Agent': 'Trae/0.1.51',
    'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8', 'x-app-version-code': '20260716',
    'x-ide-version-code': '20260716', 'x-ide-version-type': 'stable',
    'x-machine-id': randomUUID().replaceAll('-', ''), 'x-device-id': randomUUID().replaceAll('-', ''),
    'x-device-type': 'linux', 'request-traffic-type': 'prod', 'x-custom-trace-id': t,
    'x-flow-traceparent': `04-${t}-${t.slice(0, 16)}-01` };
}
async function traeCredits(c, H, sessionId) {
  const now = Math.floor(Date.now() / 1000);
  const r = await fetch(`${c.host}/trae/api/v1/pay/query_user_usage_group_by_session`, { method: 'POST', headers: H,
    body: JSON.stringify({ start_time: now - 3600, end_time: now + 60, page_size: 50, page_num: 1, usage_type: [7] }) });
  const j = await r.json().catch(() => ({}));
  const rows = j.user_usage_group_by_sessions || [];
  const mine = rows.filter(x => String(x.session_id) === sessionId);
  let credit = null;
  if (mine.length) {
    const row = mine[0];
    const details = row.usage_group_details || [];
    credit = details.length
      ? details.reduce((s, d) => s + Number(d.credits_float ?? 0), 0)
      : Number(row.credits_float ?? 0);
  }
  return { credit, rows: mine.length };
}
async function probeTrae(models) {
  const pool = JSON.parse(fs.readFileSync(path.join(CRED, '.trae-auth.cn.json'), 'utf8'));
  const byId = new Map();
  for (const c of (pool.credentials || [])) {
    const k = String(c.userId); const p = byId.get(k);
    if (!p || Number(c.expiresAtMs ?? 0) > Number(p.expiresAtMs ?? 0)) byId.set(k, c);
  }
  const c = [...byId.values()][0];
  const H = traeHeaders(c);
  for (const model of models) {
    const pts = [];
    for (const size of SIZES) {
      const prompt = promptOf(size);
      const session_id = randomUUID();
      const t0 = Date.now();
      const r = await postSSE('https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat', H,
        { model, config_name: model, function: 'solo_work_remote',
          messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
          stream: true, session_id });
      if (r.status !== 200 || !r.inp) {
        log(`  Trae ${model} HTTP ${r.status} events=${r.events.join(',')} err=${r.err || ''} ${r.txt.slice(0, 160)}`);
        break;
      }
      await new Promise(s => setTimeout(s, WAIT_MS));
      const sid = r.id && String(r.id).length > 10 ? r.id : session_id;
      const { credit, rows } = await traeCredits(c, H, sid) || await traeCredits(c, H, session_id);
      const tok = r.inp + r.out;
      log(`  Trae ${model.padEnd(22)} in=${String(r.inp).padStart(6)} out=${String(r.out).padStart(4)} credit=${credit} (账单行${rows})`);
      if (credit != null) pts.push({ tok, credit, inp: r.inp, out: r.out, cache: r.cache });
    }
    if (pts.length === 2) results.push({ platform: 'Trae', model, account: c.accountName, pts });
  }
}

// ============ MiniMax（无逐次账单，用余额差分） ============
async function mmRemaining(tok) {
  const r = await fetch('https://agent.minimax.cn/minimax-cloud/api/v1/credit/details?page_number=1&page_size=100',
    { headers: { authorization: `Bearer ${tok}` } });
  const j = await r.json().catch(() => ({}));
  const det = j.details || [];
  if (!det.length) return null;
  return det.reduce((s, x) => s + (Number(x.remaining_amount) || 0), 0);
}
async function probeMiniMax(models) {
  const pool = JSON.parse(fs.readFileSync(path.join(CRED, '.minimax-code-pool.json'), 'utf8'));
  const a = (pool.accounts || [])[0];
  const tok = a?.credential?.accessToken;
  if (!tok) return;
  const H = { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
  for (const model of models) {
    const pts = [];
    for (const size of SIZES) {
      const before = await mmRemaining(tok);
      const r = await postSSE('https://agent.minimax.cn/mavis/api/v1/llm/v1/messages', H,
        { model, max_tokens: 8, messages: [{ role: 'user', content: promptOf(size) }] });
      if (r.status !== 200 || !r.inp) { log(`  MiniMax ${model} HTTP ${r.status} ${r.txt.slice(0, 140)}`); break; }
      await new Promise(s => setTimeout(s, WAIT_MS));
      const after = await mmRemaining(tok);
      const credit = before != null && after != null ? +(before - after).toFixed(6) : null;
      const t = r.inp + r.out;
      log(`  MiniMax ${model.padEnd(18)} in=${String(r.inp).padStart(6)} out=${String(r.out).padStart(4)} cache=${r.cache} credit=${credit}`);
      if (credit != null) pts.push({ tok: t, credit, inp: r.inp, out: r.out, cache: r.cache });
    }
    if (pts.length === 2) results.push({ platform: 'MiniMax', model, account: a.label, pts });
  }
}

(async () => {
  const d = new Date(Date.now() + 8 * 3600e3);
  const pk = d.getUTCDay() >= 1 && d.getUTCDay() <= 5 && ((d.getUTCHours() >= 9 && d.getUTCHours() < 12) || (d.getUTCHours() >= 14 && d.getUTCHours() < 18));
  log(`时段: ${pk ? '高峰' : '空闲'}  ${d.toISOString().slice(0, 16)} CST   尺寸: ${SIZES.join('/')} tok\n`);
  log('--- WorkBuddy ---');
  await probeWorkBuddy(['deepseek-v4.1-flash', 'hy4-flash', 'glm-5.3-flash', 'minimax-m3.1-flash']);
  log('--- Trae ---');
  await probeTrae(['deepseek-v4.1-flash', 'mimo-v2.6-flash', 'minimax-m3.1-flash', 'glm-5.3-flash']);
  log('--- MiniMax ---');
  await probeMiniMax(['MiniMax-M3.1-Flash']);

  log('\n=== 解直线: credit = a + b×tokens ===');
  log('平台'.padEnd(11) + '模型'.padEnd(23) + '点1(tok,分)'.padStart(24) + '点2(tok,分)'.padStart(24) + 'b(分/百万tok)'.padStart(16) + 'a(固定分)'.padStart(11));
  const out = [];
  for (const r of results) {
    const [p1, p2] = r.pts;
    const b = (p2.credit - p1.credit) / ((p2.tok - p1.tok) / 1e6);
    const a = p1.credit - b * (p1.tok / 1e6);
    out.push({ ...r, b, a });
    log(r.platform.padEnd(11) + r.model.padEnd(23) +
      `${p1.tok},${p1.credit}`.padStart(24) + `${p2.tok},${p2.credit}`.padStart(24) +
      b.toFixed(2).padStart(16) + a.toFixed(4).padStart(11));
  }
  fs.writeFileSync('/tmp/probe_mult.json', JSON.stringify(out, null, 1));
  log('\n→ /tmp/probe_mult.json');
})();
