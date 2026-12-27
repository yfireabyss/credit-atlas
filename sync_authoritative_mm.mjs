#!/usr/bin/env node
/**
 * 把本机 MiniMax 号池推送到 office 的权威副本（3198 快照服务的唯一数据源）。
 *
 * 背景：MiniMax 的 refreshToken 一次性轮换，dev 与 office 各自刷新会互相踢；
 * T430 看板容器只读 office 的 3198 快照，因此快照必须用 dev 的号池。
 * 本脚本只读 dev 号池、只写 office 权威副本，不触碰任何 token 的刷新。
 *
 * 用法：node sync_authoritative_mm.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = os.homedir();
const POOL = path.join(HOME, '.dsh', '.minimax-code-pool.json');
const SSH_CFG = path.join(HOME, '.ssh', 'config');

try {
  const doc = JSON.parse(fs.readFileSync(POOL, 'utf8'));
  const n = (doc.accounts || []).length;
  if (n === 0) throw new Error('号池为空，拒绝推送');
  execFileSync('ssh', [
    '-F', SSH_CFG, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
    'office', 'mkdir -p ~/.dsh/authoritative && cat > ~/.dsh/authoritative/.minimax-code-pool.json',
  ], { input: JSON.stringify(doc, null, 2), timeout: 20_000 });
  console.log(`[sync] 已推送 ${n} 个 MiniMax 号到 office 权威副本`);
} catch (e) {
  console.error('[sync] 推送失败:', String(e).slice(0, 160));
  process.exit(1);
}
