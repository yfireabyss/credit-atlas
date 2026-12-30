#!/usr/bin/env node
/**
 * dev → server 主机（t430）凭据中转库推送。
 *
 * 架构：dev 是唯一的签到方与 token 轮换方；本脚本只读 dev 的凭据文件，
 * 把发生变化的文件推到 t430 的 ~/.dsh/cred-hub/ 目录（中转库）。
 * t430 上的 cred_hub_distribute.mjs 再把中转库分发到各主机的 DSH 与看板。
 *
 * 不刷新任何 token，只做文件搬运。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const HOME = process.env.HOME || os.homedir();
const SSH_CFG = path.join(HOME, '.ssh', 'config');
const HUB_HOST = 't430';
const HUB_ABS = '/home/fireabyss/.dsh/cred-hub';

const ssh = (cmd, input) => execFileSync(
  'ssh',
  ['-F', SSH_CFG, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', HUB_HOST, cmd],
  { input, encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024 },
);

const entries = [];
const add = (rel, abs) => {
  try {
    const buf = fs.readFileSync(abs);
    entries.push({ rel, sha: crypto.createHash('sha256').update(buf).digest('hex'), buf });
  } catch {}
};

// WorkBuddy：8 个 vault（去掉 .bak 之类）
const wbDir = path.join(HOME, '.dsh', 'workbuddy-vault', 'cn');
if (fs.existsSync(wbDir)) {
  for (const f of fs.readdirSync(wbDir).sort()) {
    if (f.endsWith('.json') && !f.includes('.bak')) add(`workbuddy/cn/${f}`, path.join(wbDir, f));
  }
}
add('trae/.trae-auth.cn.json', path.join(HOME, '.dsh', '.trae-auth.cn.json'));
add('minimax/.minimax-code-pool.json', path.join(HOME, '.dsh', '.minimax-code-pool.json'));

if (entries.length === 0) {
  console.error('[cred-hub] dev 上没有任何凭据文件，退出');
  process.exit(1);
}

// 读远端 manifest（不存在则视为全量推送）
let remoteFiles = {};
try {
  const t = ssh(`cat ${HUB_ABS}/manifest.json 2>/dev/null || true`);
  if (t.trim()) remoteFiles = JSON.parse(t).files || {};
} catch {}

const changed = entries.filter((e) => (remoteFiles[e.rel]?.sha ?? '') !== e.sha);

if (changed.length === 0) {
  console.log(`[cred-hub] 无变化（${entries.length} 个文件）`);
  process.exit(0);
}

ssh(`mkdir -p ${HUB_ABS}/workbuddy/cn ${HUB_ABS}/trae ${HUB_ABS}/minimax`);

const b64 = (buf) => buf.toString('base64');
for (const e of changed) {
  const dst = `${HUB_ABS}/${e.rel}`;
  const tmp = `${dst}.tmp`;
  ssh(`base64 -d > '${tmp}' && mv -f '${tmp}' '${dst}'`, b64(e.buf));
  console.log(`[cred-hub] 推送 ${e.rel} (${e.sha.slice(0, 10)})`);
}

const files = {};
for (const e of entries) files[e.rel] = { sha: e.sha, size: e.buf.length };
const manifest = { updatedAt: new Date().toISOString(), updatedBy: 'dev', files };
ssh(`cat > ${HUB_ABS}/manifest.json.tmp`, JSON.stringify(manifest, null, 2));
ssh(`mv -f ${HUB_ABS}/manifest.json.tmp ${HUB_ABS}/manifest.json`);
console.log(`[cred-hub] 已推送 ${changed.length} 个变化文件（共 ${entries.length} 个）`);
