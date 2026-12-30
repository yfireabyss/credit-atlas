#!/usr/bin/env node
/**
 * t430（server 主机）→ 各主机凭据分发。
 *
 * 中转库：~/.dsh/cred-hub/（由 dev 的 cred_hub_push.mjs 推送）。
 * 本脚本把中转库里的三平台凭据分发到：
 *   - t430 自己的 DSH（~/.dsh）
 *   - t430 看板容器挂载的凭据目录（~/.dsh/credentials）
 *   - office 的 DSH（~/.dsh，另含 authoritative MiniMax 号池）
 *   - 10600/dsh-host 的 DSH（~/.dsh）
 * 只做文件搬运，不刷新任何 token。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const HOME = process.env.HOME || os.homedir();
const HUB = path.join(HOME, '.dsh', 'cred-hub');
const LOCK = path.join(HUB, '.distribute.lock');

// 防重入
try {
  const st = fs.statSync(LOCK);
  if (Date.now() - st.mtimeMs < 90000) process.exit(0);
  fs.rmSync(LOCK, { force: true });
} catch {}
try { fs.writeFileSync(LOCK, String(process.pid)); } catch {}
const release = () => { try { fs.rmSync(LOCK, { force: true }); } catch {} };
process.on('exit', release);

const manifestPath = path.join(HUB, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error('[dist] 没有 manifest，跳过');
  process.exit(0);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const files = Object.keys(manifest.files || {});
if (files.length === 0) process.exit(0);

/**
 * 分发副本一律剥离 refreshToken：从机物理上无法刷新，
 * 刷新权只留在 dev（唯一签到/轮换方）。
 */
function stripRefresh(value) {
  const KEYS = ['refreshToken', 'refresh_token', 'refreshExpiresAt', 'refreshExpiresAtMs',
    'refreshExpiresIn', 'refresh_expires_at', 'refresh_expires_in'];
  if (Array.isArray(value)) { for (const item of value) stripRefresh(item); return; }
  if (value && typeof value === 'object') {
    for (const k of KEYS) if (k in value) delete value[k];
    for (const v of Object.values(value)) stripRefresh(v);
  }
}

/**
 * 凭据下发策略：
 *  - t430-board（本机看板容器挂载的 ~/.dsh/credentials）：保留 refreshToken，
 *    由看板服务自行续期（账号管理页「续期」与自动续期都需要 refreshToken）。
 *  - Trae 凭据在 t430-board 上也保留，Trae 刷新会轮换 refreshToken，因此看板是 Trae 的刷新方；
 *    为避免与其它从机冲突，其它目标（t430-dsh / office / 10600 / dsh-docker）仍剥离 refreshToken。
 *  - WorkBuddy vault 仅 t430-board 保留 refreshToken（WorkBuddy 刷新不轮换或由看板独占刷新）。
 */
const KEEP_REFRESH_TARGETS = new Set(['t430-board']);
const entries = [];
for (const rel of files) {
  try {
    const raw = fs.readFileSync(path.join(HUB, rel));
    const doc = JSON.parse(raw.toString('utf8'));
    const stripped = structuredClone(doc);
    stripRefresh(stripped);
    const keepDoc = structuredClone(doc);
    entries.push({
      rel,
      sha: crypto.createHash('sha256').update(Buffer.from(JSON.stringify(stripped, null, 2) + '\n', 'utf8')).digest('hex'),
      buf: Buffer.from(JSON.stringify(stripped, null, 2) + '\n', 'utf8'),
      keepBuf: Buffer.from(JSON.stringify(keepDoc, null, 2) + '\n', 'utf8'),
      keepSha: crypto.createHash('sha256').update(Buffer.from(JSON.stringify(keepDoc, null, 2) + '\n', 'utf8')).digest('hex'),
    });
  } catch {}
}

const targetPath = (base, rel) => {
  if (rel.startsWith('workbuddy/cn/')) return `${base}/workbuddy-vault/cn/${rel.slice('workbuddy/cn/'.length)}`;
  if (rel === 'trae/.trae-auth.cn.json') return `${base}/.trae-auth.cn.json`;
  if (rel === 'minimax/.minimax-code-pool.json') return `${base}/.minimax-code-pool.json`;
  return undefined;
};

const TARGETS = [
  { name: 't430-dsh', kind: 'local', base: `${HOME}/.dsh` },
  { name: 't430-board', kind: 'local', base: `${HOME}/.dsh/credentials` },
  { name: 'office-dsh', kind: 'ssh', host: 'office', base: '/home/user/.dsh' },
  { name: 'office-authoritative', kind: 'ssh', host: 'office', base: '/home/user/.dsh/authoritative', only: ['minimax/.minimax-code-pool.json'] },
  { name: '10600-dsh', kind: 'ssh', host: 'ubun-serv', base: '/home/fireabyss/.dsh' },
  // 本机 sshd 10022 端口的 dsh-docker 容器：DSH_HOME=/dsh-home，凭据在 /dsh-home
  { name: 'dsh-docker-10022', kind: 'ssh', host: 'dev10022', base: '/dsh-home' },
];

const sshExec = (host, cmd, input) => {
  const args = ['-F', path.join(HOME, '.ssh', 'config'), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'];
  if (host === 'dev10022') args.push('-i', path.join(HOME, '.ssh', 'id_rsa'), '-o', 'IdentitiesOnly=yes');
  args.push(host, cmd);
  return execFileSync('ssh', args,
    { input, encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024 });
};

let totalPushed = 0;

for (const target of TARGETS) {
  const keep = KEEP_REFRESH_TARGETS.has(target.name);
  const list = entries
    .filter((e) => !target.only || target.only.includes(e.rel))
    .map((e) => ({ rel: e.rel, dst: targetPath(target.base, e.rel), sha: keep ? e.keepSha : e.sha, buf: keep ? e.keepBuf : e.buf }))
    .filter((e) => e.dst);

  if (list.length === 0) continue;

  if (target.kind === 'local') {
    for (const e of list) {
      let cur = '';
      try { cur = crypto.createHash('sha256').update(fs.readFileSync(e.dst)).digest('hex'); } catch {}
      if (cur === e.sha) continue;
      fs.mkdirSync(path.dirname(e.dst), { recursive: true });
      const tmp = `${e.dst}.credhub.tmp`;
      fs.writeFileSync(tmp, e.buf, { mode: 0o600 });
      fs.renameSync(tmp, e.dst);
      totalPushed++;
      console.log(`[dist] ${target.name} ← ${e.rel}`);
    }
  } else {
    // 远端：一次 ssh 取所有目标 hash，再推变化的
    const paths = list.map((e) => e.dst);
    let hashes = {};
    try {
      const out = sshExec(target.host, `sha256sum ${paths.map((p) => `'${p}'`).join(' ')} 2>/dev/null || true`);
      for (const line of out.split('\n')) {
        const m = line.match(/^([0-9a-f]{64})\s+(.+)$/);
        if (m) hashes[m[2].trim()] = m[1];
      }
    } catch {}

    for (const e of list) {
      if (hashes[e.dst] === e.sha) continue;
      const dir = path.posix.dirname(e.dst);
      const tmp = `${e.dst}.credhub.tmp`;
      const b64 = e.buf.toString('base64');
      sshExec(target.host, `mkdir -p '${dir}' && base64 -d > '${tmp}' && mv -f '${tmp}' '${e.dst}'`, b64);
      totalPushed++;
      console.log(`[dist] ${target.name} ← ${e.rel}`);
    }
  }
}

console.log(`[dist] 完成，共推送 ${totalPushed} 个文件`);
