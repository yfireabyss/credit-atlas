#!/usr/bin/env node
/**
 * dev 凭据变化监听（事件驱动，不再每分钟轮询）。
 *
 * 监听 dev 的三个凭据来源，文件真的变化时（去抖 2 秒）才运行 cred_hub_push.mjs
 * 推送到 t430 中转库。无变化时完全不发 SSH。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HOME = process.env.HOME || os.homedir();
const SELF = path.dirname(new URL(import.meta.url).pathname);
const PUSH = path.join(SELF, 'cred_hub_push.mjs');

const WATCH = [
  { dir: path.join(HOME, '.dsh', 'workbuddy-vault', 'cn'), match: (f) => f.endsWith('.json') },
  { dir: path.join(HOME, '.dsh'), match: (f) => f === '.trae-auth.cn.json' || f === '.minimax-code-pool.json' },
];

let timer = null;
let running = false, again = false;

function runPush(reason) {
  if (running) { again = true; return; }
  running = true;
  const child = spawn(process.execPath, [PUSH], { stdio: 'inherit' });
  child.on('exit', (code) => {
    running = false;
    if (again) { again = false; fire('补跑'); }
  });
}

function fire(reason) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    console.log(`[watch] 触发推送：${reason}`);
    runPush(reason);
  }, 2000);
}

for (const w of WATCH) {
  try {
    fs.mkdirSync(w.dir, { recursive: true });
    fs.watch(w.dir, (event, filename) => {
      if (!filename || !w.match(filename)) return;
      fire(`${w.dir}/${filename} ${event}`);
    });
    console.log('[watch] 监听', w.dir);
  } catch (e) {
    console.error('[watch] 监听失败', w.dir, String(e));
  }
}

// 启动时补跑一次（停机期间漏掉的变化）
fire('启动补跑');
