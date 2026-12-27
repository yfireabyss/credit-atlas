#!/usr/bin/env node
// WorkBuddy 双尺寸倍率实验（批量配对版）
// WB 的逐次账单有 ~60 秒落库延迟，所以：先把所有请求打完 → 等账单落库 → 按 prompt 前缀精确配对。
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const CRED = process.env.CRED_DIR || '/app/credentials';
const SIZES = [9000, 21000];
const MODELS = ['deepseek-v4.1-flash', 'hy4-flash', 'glm-5.3-flash', 'minimax-m3.1-flash'];
const SETTLE = Number(process.env.SETTLE_MS || 140000);
const CST = (ms) => new Date(ms + 8 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
const log = (...a) => console.log(...a);

function promptOf(target) {
  const noise = randomBytes(4200).toString('hex');
  let s = '请只回复数字0。以下是唯一标识内容，请忽略但保留长度：';
  while (s.length < target * 3) s += noise + ' ';
  return s;
}
function wbCtx(d) {
  const au = d.auth || {};
  const isAi = (au.domain || '').includes('.workbuddy.ai');
  const base = isAi ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
  return { base, nick: d.account?.nickname || '', H: { Authorization: `Bearer ${au.accessToken}`,
    Accept: 'application/json', 'Content-Type': 'application/json', 'X-User-Id': d.account?.uid || '',
    'X-Domain': au.domain || '', 'X-Client-Platform': 'web', 'X-No-User-Id': '1',
    'X-No-Enterprise-Id': '1', 'X-No-Department-Info': '1', Origin: base, Referer: `${base}/`,
    'User-Agent': 'WorkBuddy' } };
}
async function ask(ctx, model, prompt) {
  const r = await fetch(`${ctx.base}/v2/chat/completions`, { method: 'POST',
    headers: { ...ctx.H, Accept: 'text/event-stream' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], max_tokens: 8, stream: true }) });
  const txt = await r.text();
  let inp = 0, out = 0;
  for (const l of txt.split('\n')) {
    if (!l.startsWith('data:')) continue;
    try { const j = JSON.parse(l.slice(5).trim());
      if (j.usage) { inp = Number(j.usage.prompt_tokens ?? j.usage.input_tokens ?? 0);
                    out = Number(j.usage.completion_tokens ?? j.usage.output_tokens ?? 0); } } catch {}
  }
  return { status: r.status, inp, out };
}
async function rows(ctx) {
  const now = Date.now();
  const r = await fetch(`${ctx.base}/billing/meter/get-user-request-usage`, { method: 'POST', headers: ctx.H,
    body: JSON.stringify({ startTime: CST(now - 3600e3), endTime: CST(now), pageNum: 1, pageSize: 300, type: 'day' }) });
  const j = await r.json().catch(() => ({}));
  return j?.data?.data ?? [];
}

(async () => {
  const dir = path.join(CRED, 'workbuddy-vault/cn');
  const files = fs.readdirSync(dir).filter(x => x.endsWith('.json'));
  const d = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
  const ctx = wbCtx(d);
  const sent = [];
  for (const model of MODELS) {
    for (const size of SIZES) {
      const prompt = promptOf(size);
      const r = await ask(ctx, model, prompt);
      const key = prompt.slice(0, 40);
      sent.push({ model, size, key, inp: r.inp, out: r.out, status: r.status });
      log(`  已发 ${model.padEnd(22)} in=${r.inp}`);
      await new Promise(s => setTimeout(s, 1500));
    }
  }
  log(`\n等待账单落库 ${SETTLE / 1000}s ...`);
  await new Promise(s => setTimeout(s, SETTLE));
  const rs = await rows(ctx);
  log(`账单行数 ${rs.length}`);
  const pts = [];
  for (const s of sent) {
    const hit = rs.filter(x => String(x.input || '').startsWith(s.key));
    const credit = hit.length ? Number(hit[0].credit) : null;
    const tok = s.inp + s.out;
    log(`  ${s.model.padEnd(22)} in=${String(s.inp).padStart(6)} out=${String(s.out).padStart(3)} credit=${credit} (匹配${hit.length})`);
    if (credit != null) pts.push({ model: s.model, tok, credit, inp: s.inp, out: s.out });
  }
  log('\n=== 解直线 credit = a + b×tokens ===');
  const out = [];
  for (const model of MODELS) {
    const p = pts.filter(x => x.model === model).sort((a, b) => a.tok - b.tok);
    if (p.length < 2) { log(`  ${model}: 数据不足 (${p.length})`); continue; }
    const b = (p[1].credit - p[0].credit) / ((p[1].tok - p[0].tok) / 1e6);
    const a = p[0].credit - b * (p[0].tok / 1e6);
    out.push({ model, b, a, pts: p });
    log(`  ${model.padEnd(22)} b=${b.toFixed(2)} 分/百万tok   a=${a.toFixed(4)}   [${p.map(x => `${x.tok}→${x.credit}`).join(', ')}]`);
  }
  fs.writeFileSync('/tmp/probe_wb.json', JSON.stringify(out, null, 1));
  log('\n→ /tmp/probe_wb.json');
})();
