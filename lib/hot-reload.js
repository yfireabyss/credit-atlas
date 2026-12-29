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
const INTERVAL_MS = Number(process.env.HOT_RELOAD_INTERVAL_MS || 300000);
const ENABLED = process.env.HOT_RELOAD !== 'false';
const SOURCE_DIR = String(process.env.HOT_RELOAD_SOURCE_DIR || '').trim();
const TOKEN = String(process.env.HOT_RELOAD_TOKEN || process.env.GITHUB_TOKEN || '').trim();

// 仅热更新可安全在线替换的资产（控制台页、i18n 字典、任务插件由各自运行时重载）；
// server.js 与供应商核心代码涉及 ESM 静态依赖，必须用滚动发布，不能在单进程内热替换。
const WATCH_FILES = ['lib/console.js', 'lib/i18n.js'];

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
  if (TOKEN) headers.authorization = `Bearer ${TOKEN}`;
  const res = await fetch(api, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${rel}`);
  const doc = await res.json();
  if (!doc.content) throw new Error(`no content for ${rel}`);
  return Buffer.from(doc.content, 'base64');
}

function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

export async function checkAndApply({ dryRun = false } = {}) {
  // 模式一：本地发布源目录（生产推荐：由部署流水线同步到挂载目录，零外网依赖）
  if (SOURCE_DIR) {
    const state = readState();
    const hashes = state.hashes || {};
    const updated = [];
    let needEntryRestart = false;
    for (const rel of WATCH_FILES) {
      const src = path.join(SOURCE_DIR, rel);
      if (!fs.existsSync(src)) continue;
      const buf = fs.readFileSync(src);
      const h = sha(buf);
      if (hashes[rel] === h) continue;
      // 首次运行仅建立基线，不做全量覆盖
      if (!Object.keys(hashes).length) { hashes[rel] = h; continue; }
      if (!dryRun) {
        const dst = path.join(ROOT, rel);
        const tmp = dst + '.hot-' + process.pid;
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, dst);
        hashes[rel] = h;
      }
      updated.push(rel);
      if (rel === 'server.js') needEntryRestart = true;
    }
    if (updated.length && !dryRun) {
      writeState({ hashes, updatedAt: new Date().toISOString(), lastUpdated: updated, source: 'local' });
      // 'console' 保留以兼容历史内嵌页面部署；当前控制台页面由 credit-frontend
      // 按挂载文件 mtime 动态加载，后端 3100 不再提供页面。
      for (const name of ['providers', 'taskPlugins', 'collectPlugins', 'accounts', 'console']) {
        try { await hooks[name]?.(); } catch (e) { console.error('[hot-reload] hook failed', name, String(e?.message || e).slice(0, 120)); }
      }
      console.log('[hot-reload] applied from local source', updated.join(', '));
    }
    return { ok: true, mode: 'local', checked: WATCH_FILES.length, updated, needEntryRestart, appliedAt: new Date().toISOString() };
  }
  // 模式二：GitHub Contents API，需要私有仓库 Token（无 Token 时明确告知，不做 39 次无效请求）
  if (!TOKEN) {
    return { ok: false, mode: 'github', error: '热加载源未配置：请设置 HOT_RELOAD_SOURCE_DIR（本地发布目录，推荐）或 HOT_RELOAD_TOKEN（私有仓库访问令牌）。核心代码升级请使用滚动发布。', appliedAt: new Date().toISOString() };
  }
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
    for (const name of ['providers', 'taskPlugins', 'collectPlugins', 'accounts', 'console', 'i18n', 'security']) {
      try { await hooks[name]?.(); } catch (e) { console.error('[hot-reload] hook failed', name, String(e?.message || e).slice(0, 120)); }
    }
    console.log('[hot-reload] applied', updated.join(', '), needEntryRestart ? '(server.js changed: graceful restart advised)' : '(no restart needed)');
  }
  return { ok: failed.length === 0, mode: 'github', checked: WATCH_FILES.length, updated, failed, needEntryRestart, appliedAt: new Date().toISOString() };
}

function pluginDirHash() {
  try {
    const dir = process.env.PLUGIN_DIR || '/app/plugins';
    const files = fs.readdirSync(dir).filter(n => n.endsWith('.js')).sort();
    // 只用文件元数据做轻量轮询（不读全部文件内容、不计算 SHA），
    // 元数据变化时才做一次内容校验；空文件一律跳过，避免刷屏或把运行代码变空。
    let sig = '';
    for (const n of files) {
      let st; try { st = fs.statSync(path.join(dir, n)); } catch { continue; }
      if (st.size <= 0) continue;
      sig += `${n}:${st.mtimeMs}:${st.size}|`;
    }
    const state = readState();
    if (state.pluginsSig === sig) return '';
    let contentHash = '';
    for (const n of files) {
      try { const buf = fs.readFileSync(path.join(dir, n)); if (buf.length) contentHash += n + ':' + sha(buf) + '|'; } catch { /* ignore */ }
    }
    return contentHash;
  } catch { return ''; }
}

function pluginDirSignature() {
  try {
    const dir = process.env.PLUGIN_DIR || '/app/plugins';
    return fs.readdirSync(dir).filter(n => n.endsWith('.js')).sort().map(n => { try { const st = fs.statSync(path.join(dir, n)); return `${n}:${st.mtimeMs}:${st.size}`; } catch { return n; } }).join('|');
  } catch { return ''; }
}

async function checkPlugins() {
  const h = pluginDirHash();
  const state = readState();
  if (!h) return false;
  const sig = pluginDirSignature();
  if (state.pluginsHash === h) { if (state.pluginsSig !== sig) writeState({ ...state, pluginsSig: sig }); return false; }
  if (!state.pluginsHash) { writeState({ ...state, pluginsHash: h, pluginsSig: sig }); return false; }
  writeState({ ...state, pluginsHash: h, pluginsSig: sig, pluginsUpdatedAt: new Date().toISOString() });
  try { await hooks.plugins?.(); } catch (e) { console.error('[hot-reload] plugins reload failed', String(e?.message || e).slice(0, 120)); }
  return true;
}

export function startHotReload() {
  if (!ENABLED) return;
  const tick = async () => {
    try { await checkAndApply(); } catch (e) { console.error('[hot-reload] tick failed', String(e?.message || e).slice(0, 120)); }
    try { await checkPlugins(); } catch (e) { console.error('[hot-reload] plugins tick failed', String(e?.message || e).slice(0, 120)); }
  };
  const timer = setInterval(tick, INTERVAL_MS);
  timer.unref();
  setTimeout(tick, 15000).unref();
  return timer;
}
