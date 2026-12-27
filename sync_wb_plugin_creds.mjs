#!/usr/bin/env node
// 把 T430 看板 vault 里的 WorkBuddy 凭据同步到本机 dsh-checkin-all 插件的 secrets.json。
//
// 为什么需要：
//   1) 看板 vault 里 8 个号都有 refresh_token，且看板每轮提前 7 天自动刷新，令牌是「活」的；
//   2) 签到插件自己存的那份副本**没有刷新逻辑**（buddy.js 里没有），
//      令牌到期（2027-01-04/05）就失效——实测已有一个号 401；
//   3) 积分是平台 daily_checkin 自动发的，与插件无关，所以副本失效不影响发积分，
//      只影响插件面板上那个号的签到状态。
// 做法：SSH 取 T430 的 vault → 按 user_id 匹配插件条目 → 走插件自己的 editManual
//      写入（带锁 + 原子写），写前先备份 secrets.json。
//
// 用法: node sync_wb_plugin_creds.mjs [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SSH = 'ssh';
const SSH_ARGS = ['-F', '/home/fireabyss/DSH/.ssh/config', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12',
  '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', 'fireabyss@192.168.188.11'];
const VAULT = '/home/fireabyss/.dsh/credentials/workbuddy-vault/cn';
const PLUGIN = '/home/fireabyss/.dsh/profiles/web/node_modules/dsh-checkin-all';
const SECRETS = '/home/fireabyss/.dsh/dsh-checkin-all/secrets.json';
const DRY = process.argv.includes('--dry');

const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...opts });

// 1) 取 T430 上全部 vault 文件（tar 是二进制，必须按 buffer 读，utf8 会毁掉 gzip 流）
let raw;
try {
  raw = sh(SSH, [...SSH_ARGS, `tar czf - -C ${VAULT} . 2>/dev/null`], { encoding: 'buffer' });
} catch (e) {
  console.log('[sync] 取 T430 vault 失败:', String(e.message).slice(0, 120));
  process.exit(1);
}
if (!raw || raw.length < 100) { console.log('[sync] vault 数据为空'); process.exit(1); }
const tmp = fs.mkdtempSync('/tmp/wbsync-');
fs.writeFileSync(path.join(tmp, 'v.tgz'), raw);
try { sh('tar', ['xzf', path.join(tmp, 'v.tgz'), '-C', tmp]); } catch { /* ignore */ }
const vault = [];
for (const f of fs.readdirSync(tmp)) {
  if (!f.endsWith('.json')) continue;
  try {
    const d = JSON.parse(fs.readFileSync(path.join(tmp, f), 'utf8'));
    if (d?.auth?.accessToken) vault.push({ uid: d.account?.uid, nickname: d.account?.nickname, auth: d.auth });
  } catch { /* ignore */ }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`[sync] T430 vault 拿到 ${vault.length} 个账号凭据`);
if (!vault.length) process.exit(0);

// 2) 看哪些需要更新（先只读比对）
const mod = await import(path.join(PLUGIN, 'lib/checkin-secrets.js'));
const current = await mod.loadSecrets?.(process.env);
const buddy = current?.checkin?.manual?.buddy || {};
const list = Array.isArray(buddy.accounts) ? buddy.accounts
  : (Array.isArray(buddy) ? buddy : Object.values(buddy));
const todo = [];
for (const e of list) {
  const v = vault.find((x) => (e.user_id && x.uid === e.user_id) || x.nickname === e.name);
  if (!v) continue;
  if (v.auth.accessToken !== e.access_token) todo.push({ e, v });
}
console.log(`[sync] 插件 WorkBuddy 条目 ${list.length} 个，需要更新 ${todo.length} 个`);
for (const { e, v } of todo) {
  console.log(`   - ${e.name}: 旧到期 ${e.expiresAt || '?'} → 新到期 ${v.auth.expiresAt || '?'}`);
}
if (DRY) { console.log('[sync] dry-run，未写入'); process.exit(0); }
if (!todo.length) process.exit(0);

// 3) 备份 → 写入（走插件自己的 editManual，带锁+原子写）
try {
  const bak = SECRETS + '.bak-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '');
  fs.copyFileSync(SECRETS, bak);
  console.log('[sync] 已备份', bak);
} catch (e) { console.log('[sync] 备份失败（继续）:', String(e.message).slice(0, 60)); }

await mod.editManual('buddy', (entry) => {
  const accs = Array.isArray(entry.accounts) ? entry.accounts : [];
  for (const { e, v } of todo) {
    const target = accs.find((x) => x && (x.user_id === e.user_id || x.name === e.name));
    if (!target) continue;
    target.access_token = v.auth.accessToken;
    if (v.auth.refreshToken) target.refresh_token = v.auth.refreshToken;
    target.savedAt = new Date().toISOString();
  }
  return entry;
});
console.log(`[sync] 已写入 ${todo.length} 个凭据`);
