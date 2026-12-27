// 凭据同步：从「凭据权威机」拉取最新凭据
//
// 设计要点（由 token 轮换机制决定）：
//   MiniMax / Trae 的 OAuth 刷新会**轮换 refresh token**——旧 refresh token 立刻失效。
//   因此同一平台**只能有一个刷新方**。本机（DSH 主机）持有桌面 App 与 DSH 插件，
//   由它刷新；T430 上的本服务只**拉取**，绝不在本地刷新，否则会把本机的 token 弄废。
//
// 拉取方式：SSH（无需额外服务），从权威机读凭据文件后写回本地凭据目录。
//   CRED_SYNC_FROM=ssh://user@host:/path/to/file   （可多条，逗号分隔）
//   多个路径会合并：同平台同账号以最后读到的为准。

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const CRED_DIR = process.env.CRED_DIR || '/app/credentials';
const SSH_OPTS = [
  '-o', 'BatchMode=yes',
  '-o', 'StrictHostKeyChecking=accept-new',
  '-o', 'ConnectTimeout=10',
  '-o', 'LogLevel=ERROR',
];

const log = (...a) => console.log('[sync]', ...a);

function atomicWrite(file, content) {
  const tmp = `${file}.tmp-${Math.random().toString(16).slice(2, 10)}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 读远端文件内容（走 SSH） */
function sshRead(spec) {
  // spec: user@host:/abs/path
  const at = spec.lastIndexOf(':');
  const target = spec.slice(0, at);
  const file = spec.slice(at + 1);
  return new Promise((resolve, reject) => {
    execFile('ssh', [...SSH_OPTS, target, `cat ${file}`],
      { maxBuffer: 32 * 1024 * 1024, timeout: 45000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(`ssh ${spec}: ${String(stderr || err.message).slice(0, 120)}`));
        resolve(stdout);
      });
  });
}

/** 从文本内容识别并合并凭据 */
function mergeMiniMax(text, source) {
  const pool = JSON.parse(text);
  const file = path.join(CRED_DIR, '.minimax-code-pool.json');
  let local = { accounts: [] };
  try { local = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 首次创建 */ }
  const byLabel = new Map((local.accounts || []).map(a => [a.label, a]));
  let changed = 0;
  for (const a of pool.accounts || []) {
    const prev = byLabel.get(a.label);
    if (prev && prev.credential?.accessToken === a.credential?.accessToken) continue;
    byLabel.set(a.label, a);
    changed++;
  }
  const accounts = [...byLabel.values()];
  if (changed) {
    atomicWrite(file, JSON.stringify({ ...local, schemaVersion: 1, accounts }, null, 2));
  }
  return { platform: 'MiniMax', accounts: accounts.length, changed, source };
}

function mergeTrae(text, source) {
  const pool = JSON.parse(text);
  const file = path.join(CRED_DIR, '.trae-auth.cn.json');
  let local = { credentials: [] };
  try { local = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 首次创建 */ }
  const byName = new Map((local.credentials || []).map(c => [c.accountName, c]));
  let changed = 0;
  for (const c of pool.credentials || []) {
    const prev = byName.get(c.accountName);
    if (prev && prev.accessToken === c.accessToken) continue;
    byName.set(c.accountName, c);
    changed++;
  }
  const credentials = [...byName.values()];
  if (changed) {
    atomicWrite(file, JSON.stringify({ ...local, version: local.version ?? 2, credentials }, null, 2));
  }
  return { platform: 'Trae', accounts: credentials.length, changed, source };
}

function mergeWorkBuddy(text, source) {
  // WorkBuddy 每个账号一个文件；按账号名匹配
  const remote = JSON.parse(text);
  const dir = path.join(CRED_DIR, 'workbuddy-vault/cn');
  fs.mkdirSync(dir, { recursive: true });
  const name = remote.account?.nickname || remote.account?.uid || 'unknown';
  const localFile = path.join(dir, `${name}.json`);
  let changed = 1;
  if (fs.existsSync(localFile)) {
    try {
      const prev = JSON.parse(fs.readFileSync(localFile, 'utf8'));
      if (prev.auth?.accessToken === remote.auth?.accessToken) changed = 0;
    } catch { /* 覆盖 */ }
  }
  if (changed) atomicWrite(localFile, JSON.stringify(remote, null, 2));
  return { platform: 'WorkBuddy', account: name, changed, source };
}

/**
 * 执行一次同步。
 * @param {string[]} specs 形如 ssh://user@host:/path/file
 */
export async function syncFromAuthority(specs) {
  const out = [];
  for (const spec of specs) {
    const clean = spec.replace(/^ssh:\/\//, '');
    try {
      const text = await sshRead(clean);
      if (clean.endsWith('.minimax-code-pool.json')) {
        out.push(mergeMiniMax(text, clean));
      } else if (clean.endsWith('.trae-auth.cn.json')) {
        out.push(mergeTrae(text, clean));
      } else if (clean.endsWith('.json') && /workbuddy-vault/.test(clean)) {
        out.push(mergeWorkBuddy(text, clean));
      } else {
        out.push({ source: clean, skipped: '未识别的凭据类型' });
      }
    } catch (e) {
      out.push({ source: clean, ok: false, error: String(e.message || e).slice(0, 160) });
    }
  }
  const changed = out.filter(o => o.changed > 0).length;
  log(`同步 ${out.length} 个来源，${changed} 个有更新`);
  return out;
}

/** 从环境变量解析同步源列表 */
export function syncSpecs() {
  return (process.env.CRED_SYNC_FROM || '')
    .split(',').map(s => s.trim()).filter(Boolean);
}
