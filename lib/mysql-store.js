// 平台数据 MySQL 存储模块：把 DATA_DIR 与凭据目录整目录持久化到 MySQL（platform_files 表），
// 容器启动时先从 MySQL 恢复本地文件，再周期性增量快照，所有平台控制面数据与凭据都落在数据库。
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';

const IGNORE_SIDECAR_RE = /\.sqlite-(wal|shm|journal)$/i;

function cfg() {
  return {
    host: String(process.env.MYSQL_HOST || '').trim(),
    port: Number(process.env.MYSQL_PORT || 3306),
    user: String(process.env.MYSQL_USER || '').trim(),
    password: String(process.env.MYSQL_PASSWORD || ''),
    database: String(process.env.MYSQL_DATABASE || 'credit_mcp').trim(),
  };
}

export function mysqlConfigured() {
  const c = cfg();
  return Boolean(c.host && c.user && c.database);
}

let pool = null;
let stopped = false;
let timer = null;
const statCache = new Map();

function walk(dir, prefix, out) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { walk(full, prefix, out); continue; }
    if (!e.isFile()) continue;
    if (/\.(tmp|part)$/.test(e.name)) continue;
    out.push({ full, key: prefix + '/' + path.relative(dir.split(prefix[0])[0], full) });
  }
}

function listFiles(root, prefix) {
  const out = [];
  const rec = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { rec(full); continue; }
      if (!e.isFile()) continue;
      if (/\.(tmp|part)$/.test(e.name)) continue;
      if (IGNORE_SIDECAR_RE.test(e.name)) continue;
      out.push({ full, key: prefix + '/' + path.relative(root, full).split(path.sep).join('/') });
    }
  };
  rec(root);
  return out;
}

async function ensureSchema() {
  const c = cfg();
  const admin = await mysql.createConnection({ host: c.host, port: c.port, user: c.user, password: c.password, connectTimeout: 8000, ssl: { rejectUnauthorized: false } });
  await admin.query(`CREATE DATABASE IF NOT EXISTS \`${c.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.end();
  pool = mysql.createPool({ ...c, waitForConnections: true, connectionLimit: 4, charset: 'utf8mb4', ssl: { rejectUnauthorized: false } });
  await pool.query(`CREATE TABLE IF NOT EXISTS platform_files (
    path VARCHAR(512) PRIMARY KEY,
    content LONGBLOB NOT NULL,
    updated_at DATETIME(3) NOT NULL
  ) CHARACTER SET utf8mb4`);
}

async function hydrate(dataDir, credDir) {
  const [rows] = await pool.query('SELECT path, content, updated_at FROM platform_files');
  let n = 0;
  for (const row of rows) {
    const p = String(row.path || '');
    if (IGNORE_SIDECAR_RE.test(p)) continue;
    let dest = null;
    if (p.startsWith('data/')) dest = path.join(dataDir, p.slice(5));
    else if (p.startsWith('cred/')) dest = path.join(credDir, p.slice(5));
    else continue;
    if (!dest || !dest.startsWith(p.startsWith('data/') ? dataDir : credDir)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (SQLITE_FILE_RE.test(dest)) {
      // 快照本身已是一致性整库（VACUUM INTO），清掉本地旧 sidecar 防止旧 WAL 被套到新库上
      for (const suffix of SQLITE_SIDECAR_SUFFIXES) { try { fs.unlinkSync(dest + suffix); } catch { /* ignore */ } }
    }
    fs.writeFileSync(dest, row.content, { mode: 0o600 });
    try { statCache.set(p, `${fs.statSync(dest).mtimeMs}:${fs.statSync(dest).size}`); } catch { /* ignore */ }
    n += 1;
  }
  return n;
}

async function snapshot() {
  if (!pool) return;
  const dataDir = path.resolve(process.env.DATA_DIR || '/app/data');
  const credDir = path.resolve(process.env.CRED_DIR || '/app/credentials');
  const files = [...listFiles(dataDir, 'data'), ...listFiles(credDir, 'cred')];
  const now = Date.now();
  for (const f of files) {
    let st;
    try { st = fs.statSync(f.full); } catch { continue; }
    const sig = `${st.mtimeMs}:${st.size}`;
    if (statCache.get(f.key) === sig) continue;
    const last = statCache.get(f.key + ':at');
    const isBig = st.size > 10 * 1024 * 1024;
    const minGap = isBig ? 300000 : 5000;
    if (last && now - Number(last) < minGap) continue;
    let buf;
    if (isSqlite) {
      try { buf = fs.readFileSync(f.full); } catch (e) { console.error('[mysql-store] file read failed', f.key, String(e?.message || e).slice(0, 120)); continue; }
    } else {
      try { buf = fs.readFileSync(f.full); } catch { continue; }
    }
    try {
      await pool.query(
        'INSERT INTO platform_files (path, content, updated_at) VALUES (?,?,NOW(3)) ON DUPLICATE KEY UPDATE content=VALUES(content), updated_at=NOW(3)',
        [f.key, buf],
      );
      statCache.set(f.key, sig);
      statCache.set(f.key + ':at', String(now));
    } catch (e) {
      console.error('[mysql-store] snapshot failed', f.key, String(e?.message || e).slice(0, 120));
    }
  }
}

export async function initMysqlStore({ dataDir, credDir } = {}) {
  if (!mysqlConfigured()) return { ok: false, skipped: true };
  // MySQL 容器首次启动/重启需要几十秒，重试等待
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      await ensureSchema();
      break;
    } catch (e) {
      if (attempt === 30) { console.error('[mysql-store] init failed after retries:', String(e?.message || e).slice(0, 200)); return { ok: false, error: String(e?.message || e) }; }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  try {
    const restored = await hydrate(dataDir || process.env.DATA_DIR || '/app/data', credDir || process.env.CRED_DIR || '/app/credentials');
    setInterval(() => { if (stopped) return; snapshot().catch(() => {}); }, 8000).unref?.();
    snapshot().catch(() => {});
    console.log(`[mysql-store] connected ${cfg().host}:${cfg().port}/${cfg().database}; hydrated ${restored} files`);
    return { ok: true, restored };
  } catch (e) {
    console.error('[mysql-store] init failed:', String(e?.message || e).slice(0, 200));
    return { ok: false, error: String(e?.message || e) };
  }
}
