#!/usr/bin/env node
// 把各主机 scan_tokens.mjs 的输出合并成一份 token-hourly.json。
// 用法: node merge_token_hourly.mjs <out.json> <in1.json> [in2.json ...]
// 同一「平台|日期|小时」在多主机上出现时逐字段相加。
import fs from 'node:fs';

const out = process.argv[2];
if (!out) { console.error('缺少输出路径'); process.exit(1); }

const merged = {};
for (const f of process.argv.slice(3)) {
  let j;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
  for (const [k, v] of Object.entries(j.hours || {})) {
    const a = merged[k] || (merged[k] = [0, 0, 0, 0]);
    for (let i = 0; i < 4; i++) a[i] += Number(v?.[i]) || 0;
  }
}

fs.writeFileSync(out, JSON.stringify({
  generatedAt: new Date().toISOString(),
  hours: merged,
}));
console.log(`merged ${Object.keys(merged).length} hour-keys -> ${out}`);
