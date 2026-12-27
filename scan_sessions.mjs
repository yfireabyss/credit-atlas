#!/usr/bin/env node
// 扫描本机 DSH 会话日志，收集「各平台 provider 的调用」信息。
// 输出 JSON 到 stdout，供汇总脚本生成「计费 session → 主机·会话名」映射。
//
// 关键：provider/model 要同时读 request/context 和 request/header 两个事件类型。
//   实测：一天里 request/context 只有 4 条 trae，request/header 有 795 条。
//
// 用法: node scan_sessions.mjs [sessionsDir] [hostName]
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.argv[2] || path.join(process.env.HOME || '/home/fireabyss', '.dsh', 'sessions');
const HOST = process.argv[3] || (process.env.HOSTNAME || 'unknown');

const sessions = [];

function* walk(dir) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name === 'session.v4.jsonl.zstd') yield p;
  }
}

function scan(file) {
  let title = null;
  let cwd = null;
  const calls = [];
  let text;
  try {
    text = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8');
  } catch {
    try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  }
  for (const l of text.split('\n')) {
    if (!l) continue;
    let e;
    try { e = JSON.parse(l); } catch { continue; }
    if (e.type === 'session/title' && !title) title = e.data?.title || null;
    if (e.type === 'session/identity' && !cwd) cwd = e.data?.cwd || e.data?.identity?.cwd || null;
    if (e.type === 'request/context' && e.data?.provider) {
      calls.push({ t: e.time || 0, p: e.data.provider, m: e.data.model || '' });
    }
    if (e.type === 'request/header') {
      const cfg = e.data?.header?.config || {};
      if (cfg.provider) calls.push({ t: e.time || 0, p: cfg.provider, m: cfg.model || '' });
    }
  }
  if (calls.length) {
    sessions.push({
      host: HOST,
      dsh: path.basename(file).replace(/^session-|\.jsonl\.zstd$/g, ''),
      title: title || '',
      cwd: cwd || path.basename(path.dirname(path.dirname(file))),
      calls,
    });
  }
}

for (const f of walk(ROOT)) scan(f);
console.log(JSON.stringify({ host: HOST, scannedAt: Date.now(), sessions }, null, 0));
