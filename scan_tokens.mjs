#!/usr/bin/env node
// 扫描 DSH 会话日志，按「平台|日期|小时」聚合 token 消耗。
// 由 update_session_map.sh 在各主机上运行并汇总成 data/token-hourly.json
// 推给 T430 看板；看板用 720 小时滚动窗口直接 Σcredit ÷ Σtoken 算系数
// （直接聚合、按用量天然加权，不用逐日中位数）。
//
// 用法: node scan_tokens.mjs [sessionsDir]
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.argv[2] || path.join(process.env.HOME || '/home/fireabyss', '.dsh', 'sessions');
const CST = 8 * 3600 * 1000;
const CUT = Date.now() - 40 * 86400 * 1000; // 只留最近 40 天，控制 JSON 体积

function* walk(dir) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name === 'session.v4.jsonl.zstd') yield p;
  }
}

function platOf(p) {
  p = (p || '').toLowerCase();
  if (p.startsWith('minimax')) return 'MiniMax';
  if (p === 'workbuddy') return 'WorkBuddy';
  if (p === 'trae') return 'Trae';
  return null;
}

// "平台|YYYY-MM-DD|小时" -> [calls, input, output, cacheRead]
const hours = {};

function scan(file) {
  let text;
  try { text = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8'); } catch {
    try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  }
  if (!text.includes('"usage"')) return;
  for (const l of text.split('\n')) {
    if (!l.includes('"usage"')) continue;
    let o;
    try { o = JSON.parse(l); } catch { continue; }
    if (o.type !== 'assistant/message') continue;
    const u = o.data?.usage;
    const src = o.data?.message?.source;
    if (!u || typeof u !== 'object' || !src || typeof src !== 'object') continue;
    const t = Number(o.time) || 0;
    if (!t || t < CUT) continue;
    const plat = platOf(src.provider);
    if (!plat) continue;
    const d = new Date(t + CST); // 会话时间戳(ms) → 北京时间
    const date = d.toISOString().slice(0, 10);
    const hour = d.getUTCHours();
    const key = `${plat}|${date}|${hour}`;
    const a = hours[key] || (hours[key] = [0, 0, 0, 0]);
    a[0] += 1;
    a[1] += Number(u.inputTokens) || 0;
    a[2] += Number(u.outputTokens) || 0;
    a[3] += Number(u.cacheReadTokens) || 0;
  }
}

for (const f of walk(ROOT)) scan(f);
console.log(JSON.stringify({ host: process.env.HOSTNAME || 'unknown', hours }));
