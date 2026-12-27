#!/usr/bin/env node
/**
 * t430 中转库变化监听（事件驱动，不再每分钟轮询）。
 *
 * 只监听 ~/.dsh/cred-hub/manifest.json —— dev 推送脚本只在有变化时更新它。
 * manifest 真的变了才运行 cred_hub_distribute.mjs 分发到各主机。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HOME = process.env.HOME || os.homedir();
const SELF = path.dirname(new URL(import.meta.url).pathname);
const DIST = path.join(SELF, 'cred_hub_distribute.mjs');
const HUB = path.join(HOME, '.dsh', 'cred-hub');

let timer = null;
let running = false, again = false;

function fire(reason) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    if (running) { again = true; return; }
    running = true;
    console.log(`[watch] 触发分发：${reason}`);
    const child = spawn(process.execPath, [DIST], { stdio: 'inherit' });
    child.on('exit', () => {
      running = false;
      if (again) { again = false; fire('补跑'); }
    });
  }, 2000);
}

fs.mkdirSync(HUB, { recursive: true });
fs.watch(HUB, (event, filename) => {
  if (filename !== 'manifest.json') return;
  fire(`manifest ${event}`);
});
console.log('[watch] 监听', path.join(HUB, 'manifest.json'));

fire('启动补跑');
