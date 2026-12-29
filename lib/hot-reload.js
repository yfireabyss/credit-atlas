// 生产热加载：在不重启进程/不断开现有请求的前提下更新代码、配置与插件。
// 通过后台拉取 GitHub main 的最新文件哈希，差异落地到 /app 后由各子系统 reload() 生效；
// 仅当 server.js 主入口本身变化时标记需要平滑重启（由外部看门狗/手动触发）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = process.env.APP_ROOT || '/app';
const REPO = process.env.HOT_RELOAD_REPO || 'yfireabyss/credit-pool-service';
const BRANCH = process.env.HOT_RELOAD_BRANCH || 'main';
const STATE_FILE = process.env.HOT_RELOAD_STATE || path.join(ROOT, 'data', 'hot-reload.json');
const INTERVAL_MS = Number(process.env.HOT_RELOAD_INTERVAL_MS || 60000);
const ENABLED = process.env.HOT_RELOAD !== 'false';

const WATCH_FILES = [
  'server.js', 'package.json',
  ...fs.readdirSync(path.join(ROOT, 'lib')).filter(f => f.endsWith('.js') && !f.endsWith('.test.js')).map(f => 'lib/' + f),
  ...fs.readdirSync(path.join(ROOT, 'lib/providers')).filter(f => f.endsWith('.js')).map(f => 'lib/providers/' + f),
];

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) || {}; } catch { return {}; }
}
function writeState(s) {
  try { fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); } catch { /* ignore */ }
}

let hooks = {};
export function setHotReloadHooks(h) { hooks = h || {}; }

async function fetchRaw(rel) {
  // 优先从 GitHub API 按分支最新 commit SHA 获取（可经 HTTPS_PROXY 走代理），
  // raw.githubusercontent.com 在部分网络下被直连阻断。
  const api = `https://api.github.com/repos/${REPO}/contents/${rel}?ref=${BRANCH}`;
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'credit-atlas-hot-reload' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(api, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${rel}`);
  const doc = await res.json();
  if (!doc.content) throw new Error(`no content for ${rel}`);
  return Buffer.from(doc.content, 'base64');
}

function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

export async function checkAndApply({ dryRun = false } = {}) {
  const state = readState();
  const hashes = state.hashes || {};
  const updated = [];
  const failed = [];
  let needEntryRestart = false;
  for (const rel of WATCH_FILES) {
    try {
      const buf = await fetchRaw(rel);
      const h = sha(buf);
      if (hashes[rel] === h) continue;
      if (!dryRun) {
        const dst = path.join(ROOT, rel);
        const tmp = dst + '.hot-' + process.pid;
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, dst);
        hashes[rel] = h;
      }
      updated.push(rel);
      if (rel === 'server.js') needEntryRestart = true;
    } catch (e) { failed.push(`${rel}: ${String(e?.message || e).slice(0, 80)}`); }
  }
  if (updated.length && !dryRun) {
    writeState({ hashes, updatedAt: new Date().toISOString(), lastUpdated: updated });
    // 按依赖顺序触发在线重载，不重启进程
    for (const name of ['providers', 'taskPlugins', 'collectPlugins', 'accounts', 'i18n', 'security']) {
      try { await hooks[name]?.(); } catch (e) { console.error('[hot-reload] hook failed', name, String(e?.message || e).slice(0, 120)); }
    }
    console.log('[hot-reload] applied', updated.join(', '), needEntryRestart ? '(server.js changed: graceful restart advised)' : '(no restart needed)');
  }
  return { ok: failed.length === 0, checked: WATCH_FILES.length, updated, failed, needEntryRestart, appliedAt: new Date().toISOString() };
}

export function startHotReload() {
  if (!ENABLED) return;
  const tick = async () => {
    try { await checkAndApply(); } catch (e) { console.error('[hot-reload] tick failed', String(e?.message || e).slice(0, 120)); }
  };
  const timer = setInterval(tick, INTERVAL_MS);
  timer.unref();
  setTimeout(tick, 15000).unref();
  return timer;
}
