#!/usr/bin/env node
// 扫描本机 DSH 会话日志，收集「用了 trae provider 的会话」信息。
// 输出 JSON 到 stdout，供其它主机汇总成 Trae session → (主机·会话名) 映射。
//
// 用法: node scan_trae_sessions.mjs [sessionsDir]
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

async function scan(file) {
  try {
    await scanInner(file);
  } catch (e) {
    process.stderr.write('skip ' + file + ': ' + String(e).slice(0, 60) + '\n');
  }
}

async function scanInner(file) {
  let title = null;
  let cwd = null;
  const calls = [];
  let text;
  try {
    const buf = fs.readFileSync(file);
    text = zlib.zstdDecompressSync(buf).toString('utf8');
  } catch (e) {
    // 部分日志不是 zstd 或已损坏：尝试当纯文本读
    try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  }
  for (const l of text.split('\n')) {
    if (!l) continue;
    let e;
    try { e = JSON.parse(l); } catch { continue; }
    if (e.type === 'session/title' && !title) title = e.data?.title || null;
    if (e.type === 'session/identity' && !cwd) cwd = e.data?.cwd || e.data?.identity?.cwd || null;
    // request/context 记 provider/model；request/header 记 config.provider/model
    // 两者都要收：实测 request/context 一天只有 4 条，request/header 有 795 条
    if (e.type === 'request/context' && /^trae$/i.test(e.data?.provider || '')) {
      calls.push({ t: e.time || 0, m: e.data?.model || '' });
    }
    if (e.type === 'request/header') {
      const cfg = e.data?.header?.config || {};
      if (/^trae$/i.test(cfg.provider || '')) {
        calls.push({ t: e.time || 0, m: cfg.model || '' });
      }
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

const files = [...walk(ROOT)];
for (const f of files) await scan(f);

console.log(JSON.stringify({ host: HOST, scannedAt: Date.now(), sessions }, null, 0));
