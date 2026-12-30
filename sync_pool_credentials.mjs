#!/usr/bin/env node
/**
 * 把本机 (dev) 的 WorkBuddy / Trae 号池单向下发给只读消费主机：t430、office、10600。
 *
 * 设计铁律：
 *   1. dev 是唯一权威 + 唯一签到方 + 唯一 token 刷新方；本脚本只读 dev，绝不写回 dev。
 *   2. 下发的凭据一律剥离 refreshToken / refreshExpiresAtMs，
 *      从机物理上无法调用 ExchangeToken / token/refresh 顶掉 dev 的轮换令牌。
 *   3. 从机插件配置必须关闭 autoCheckin / growthRedeem / growthActivity / refreshCredentials。
 *
 * 用法: node sync_pool_credentials.mjs [--dry]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const DRY = process.argv.includes('--dry');
const HOME = os.homedir();
const DSH = path.join(HOME, '.dsh');
const SSH_CFG = path.join(HOME, '.ssh', 'config');

const TARGETS = [
  { name: 't430', host: 't430', home: '/home/fireabyss/.dsh' },
  { name: 'office', host: 'office', home: '/home/user/.dsh' },
  { name: '10600', host: 'dsh-host', home: '/home/fireabyss/.dsh' },
];

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

function stripRefreshTokens(doc) {
  const copy = structuredClone(doc);
  if (Array.isArray(copy.credentials)) {
    for (const c of copy.credentials) {
      delete c.refreshToken;
      delete c.refreshExpiresAtMs;
      delete c.refreshExpiresAt;
    }
  }
  if (copy.auth && typeof copy.auth === 'object') {
    delete copy.auth.refreshToken;
    delete copy.auth.refreshExpiresAt;
    delete copy.auth.refreshExpiresAtMs;
  }
  return copy;
}

// 1) 构造 payload：相对路径 -> 文件内容
const payload = {};
const vaultDir = path.join(DSH, 'workbuddy-vault', 'cn');
let wbCount = 0;
for (const f of fs.readdirSync(vaultDir).filter((x) => x.endsWith('.json')).sort()) {
  const doc = JSON.parse(fs.readFileSync(path.join(vaultDir, f), 'utf8'));
  const clean = stripRefreshTokens(doc);
  payload[`workbuddy-vault/cn/${f}`] = JSON.stringify(clean, null, 2) + '\n';
  wbCount++;
}
for (const name of ['.workbuddy-pool.cn.json', '.trae-pool.cn.json']) {
  payload[name] = JSON.stringify(JSON.parse(fs.readFileSync(path.join(DSH, name), 'utf8')), null, 2) + '\n';
}
const trae = JSON.parse(fs.readFileSync(path.join(DSH, '.trae-auth.cn.json'), 'utf8'));
payload['.trae-auth.cn.json'] = JSON.stringify(stripRefreshTokens(trae), null, 2) + '\n';
const traeCount = (trae.credentials || []).length;

console.log(`[sync] 权威副本: WorkBuddy ${wbCount} 凭据 / Trae ${traeCount} 凭据 / 共 ${Object.keys(payload).length} 文件`);
if (DRY) {
  for (const [k, v] of Object.entries(payload)) console.log(`  ${sha(v)}  ${k}`);
  console.log('[sync] dry-run，未写入');
  process.exit(0);
}

// 2) 把剥离后的 payload 落到临时目录再打包（绝不能直打 DSH 原文件）
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-sync-stage-'));
for (const [rel, content] of Object.entries(payload)) {
  const out = path.join(stage, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, content, { mode: 0o600 });
}
const tarArgs = ['czf', '-', '-C', stage];
for (const rel of Object.keys(payload)) tarArgs.push(rel);
const tgz = execFileSync('tar', tarArgs, { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 });
fs.rmSync(stage, { recursive: true, force: true });

for (const t of TARGETS) {
  const script = `
set -e
DEST="${t.home}"
TMP="$(mktemp -d "${t.home}/.pool-sync.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
tar xzf - -C "$TMP"
for f in "$TMP"/workbuddy-vault/cn/*.json "$TMP"/.workbuddy-pool.cn.json "$TMP"/.trae-pool.cn.json "$TMP"/.trae-auth.cn.json; do
  [ -f "$f" ] || continue
  rel="\${f#$TMP/}"
  tgt="$DEST/$rel"
  mkdir -p "$(dirname "$tgt")"
  if [ -f "$tgt" ] && cmp -s "$f" "$tgt"; then continue; fi
  chmod 600 "$f"
  mv -f "$f" "$tgt"
done
echo "OK"
`;
  const scriptB64 = Buffer.from(script).toString('base64');
  const remoteCmd = `echo '${scriptB64}' | base64 -d > /tmp/.pool-sync-$$.sh && bash /tmp/.pool-sync-$$.sh; rc=$?; rm -f /tmp/.pool-sync-$$.sh; exit $rc`;
  try {
    const out = execFileSync('ssh', [
      '-F', SSH_CFG, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12',
      t.host, remoteCmd,
    ], { input: tgz, encoding: 'utf8', timeout: 60_000 });
    console.log(`[sync] ${t.name}: ${out.trim()}`);
  } catch (e) {
    console.error(`[sync] ${t.name} 失败: ${String(e.message || e).slice(0, 160)}`);
  }
}
