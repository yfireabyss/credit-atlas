#!/usr/bin/env node
/**
 * 破甲补丁自动守护：检查 /genn/armor 的 pending 数，>0 时自动幂等重打。
 *
 * 背景：DSH 官方包升级/重装会把已打的补丁覆盖回原版，dsh-infinite-gen-n 的
 * 启动自动重打只在 Windows Desktop 的升级标记路径生效，Linux Web 下不触发。
 * 本守护只调用插件自己的 /genn/armor 路由，不启停 DSH 进程。
 *
 * 用法: node genn-armor-guard.mjs [--check]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const LOG = path.join(HOME, '.dsh', 'dsh-infinite-gen-n', 'armor-guard.log');
const CHECK_ONLY = process.argv.includes('--check');
const BASE = 'http://127.0.0.1:3080';

const say = (msg) => {
  const line = `[${new Date().toISOString()}] ${msg}`;
  fs.appendFileSync(LOG, line + '\n', { mode: 0o600 });
  console.log(line);
};

try {
  // 从日志取当前有效的启动 token 并换 cookie
  const log = fs.readFileSync(path.join(HOME, '.dsh-web-3080.log'), 'utf8');
  const matches = [...log.matchAll(/dsh web: http:\/\/127\.0\.0\.1:3080\/\?token=([A-Za-z0-9._~-]+)/g)];
  if (!matches.length) throw new Error('日志中找不到 token');
  const token = matches.at(-1)[1];

  const conn = await fetch(`${BASE}/connect?token=${encodeURIComponent(token)}&interactions=none`, {
    redirect: 'manual',
  });
  const cookie = conn.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('connect 未返回 cookie');
  const headers = { cookie, origin: BASE, 'content-type': 'application/json' };

  const st = await (await fetch(`${BASE}/genn/armor`, { headers })).json();
  const host = (st.hosts || [])[0];
  const pending = host?.pending ?? 0;
  const applied = host?.applied ?? 0;

  if (CHECK_ONLY) {
    say(`check: applied=${applied} pending=${pending}`);
    process.exit(pending > 0 ? 1 : 0);
  }

  if (pending === 0) {
    say(`ok: applied=${applied} pending=0`);
    process.exit(0);
  }

  say(`pending=${pending} → 自动重打补丁`);
  const res = await (await fetch(`${BASE}/genn/armor`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'apply' }),
  })).json();
  const after = (res.hosts || [])[0];
  say(`done: applied=${after?.applied} pending=${after?.pending} restarting=${res.restarting}`);
  process.exit(after?.pending === 0 ? 0 : 1);
} catch (e) {
  say(`ERR: ${String(e.message || e).slice(0, 200)}`);
  process.exit(1);
}
