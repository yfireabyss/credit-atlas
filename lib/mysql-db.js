// MySQL 同步实现：通过 worker + SharedArrayBuffer(Atomics.wait) 提供与 node:sqlite 同步 API 等价的
// prepare(sql).get/all/run、exec、close，让现有 SQL 调用点原样直接落 MySQL。
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';

function toMySqlSql(sql) {
  let s = String(sql || '').trim();
  if (!s) return '';
  if (/^PRAGMA\b/i.test(s)) return '';
  // usage 是 MySQL 保留字，统一加反引号（已加过的不重复处理）
  s = s.replace(/(?<!`)\busage\b(?!`)/gi, '`usage`');
  s = s.replace(/^CREATE\s+(UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\b/i, 'CREATE $1INDEX');
  // 去掉 SQLite 专属关键字，保持列类型对 MySQL 索引安全（TEXT 索引需前缀长度，统一换 VARCHAR）
  s = s.replace(/\bINTEGER PRIMARY KEY AUTOINCREMENT\b/gi, 'BIGINT AUTO_INCREMENT PRIMARY KEY');
  s = s.replace(/\bAUTOINCREMENT\b/gi, 'AUTO_INCREMENT');
  s = s.replace(/\bcreated_at TEXT\b/gi, 'created_at VARCHAR(64)');
  s = s.replace(/\bcreated_at INTEGER\b/gi, 'created_at BIGINT');
  s = s.replace(/\bsettled_at INTEGER\b/gi, 'settled_at BIGINT');
  s = s.replace(/\b([a-z_]+_at)\s+INTEGER\b/gi, '$1 BIGINT');
  s = s.replace(/\b(key_id|provider|model|upstream_id|account_id|account_name|owner|upstream_model)\s+TEXT\b/gi, '$1 VARCHAR(191)');
  s = s.replace(/\bpath\s+TEXT\b/gi, 'path VARCHAR(512)');
  s = s.replace(/\bsid\s+TEXT\b/gi, 'sid VARCHAR(191)');
  s = s.replace(/\busername\s+TEXT\b/gi, 'username VARCHAR(191)');
  s = s.replace(/\bip\s+TEXT\b/gi, 'ip VARCHAR(64)');
  s = s.replace(/\blogin_method\s+TEXT\b/gi, 'login_method VARCHAR(64)');
  s = s.replace(/\buser_agent\s+TEXT\b/gi, 'user_agent VARCHAR(512)');
  s = s.replace(/\bid\s+TEXT PRIMARY KEY\b/gi, 'id VARCHAR(64) PRIMARY KEY');
  s = s.replace(/\bREAL\b/gi, 'DOUBLE');
  s = s.replace(/\bstatus\s+TEXT\b/gi, 'status VARCHAR(32)');
  s = s.replace(/\btotp_secret\s+TEXT\b/gi, 'totp_secret VARCHAR(255)');
  s = s.replace(/\boauth_subject\s+TEXT\b/gi, 'oauth_subject VARCHAR(255)');
  s = s.replace(/\boauth_provider\s+TEXT\b/gi, 'oauth_provider VARCHAR(64)');
  // store.js 表列类型（可索引列转 VARCHAR，长文本保持 LONGTEXT/TEXT）
  for (const [col, type] of [['platform','VARCHAR(64)'],['account','VARCHAR(191)'],['account_id','VARCHAR(191)'],['model','VARCHAR(191)'],
    ['session','VARCHAR(191)'],['client','VARCHAR(128)'],['date','VARCHAR(16)'],['month','VARCHAR(16)'],['poll_at','VARCHAR(64)'],
    ['label','VARCHAR(255)'],['lot_id','VARCHAR(191)'],['started_at','VARCHAR(64)'],['finished_at','VARCHAR(64)']]) {
    s = s.replace(new RegExp('\\b' + col + '\\s+TEXT\\b', 'gi'), col + ' ' + type);
  }
  s = s.replace(/\bprompt\s+TEXT\b/gi, 'prompt LONGTEXT');
  s = s.replace(/\bpasskeys\s+TEXT\b/gi, 'passkeys LONGTEXT');
  // SQLite upsert 语法 → MySQL
  s = s.replace(/\bINSERT\s+OR\s+REPLACE\s+INTO\b/gi, 'REPLACE INTO');
  s = s.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, 'INSERT IGNORE INTO');
  s = s.replace(/\bON\s+CONFLICT\s*\([^)]*\)\s*DO\s+UPDATE\s+SET\s*/gi, 'ON DUPLICATE KEY UPDATE ');
  s = s.replace(/\bexcluded\.([a-z_]+)/gi, 'VALUES($1)');
  s = s.replace(/\busage\.credit\b/gi, 'credit');
  // 函数/表达式方言
  s = s.replace(/printf\('%02d',\s*CAST\(strftime\('%M',\s*ts,\s*'unixepoch'\) AS INTEGER\)\)/gi, "LPAD(MINUTE(FROM_UNIXTIME(ts)), 2, '0')");
  s = s.replace(/strftime\('%M',\s*ts,\s*'unixepoch'\)/gi, 'MINUTE(FROM_UNIXTIME(ts))');
  s = s.replace(/strftime\('%Y-W%W',\s*date\)/gi, "CONCAT(YEAR(date),'-W',LPAD(WEEK(date,1),2,'0'))");
  s = s.replace(/printf\('%02d',\s*([^)]+)\)/gi, 'LPAD($1, 2, \'0\')');
  s = s.replace(/substr\(([^,]+),\s*1,\s*7\)/gi, 'SUBSTRING($1, 1, 7)');
  s = s.replace(/\bAS\s+INTEGER\b/gi, 'AS SIGNED');
  s = s.replace(/\bAS\s+key\b/gi, 'AS `key`');
  s = s.replace(/\bkey\s+(ASC|DESC)\b/gi, '`key` $1');
  s = s.replace(/\b([a-z_]+_ms)\s+INTEGER\b/gi, '$1 BIGINT');
  // SQLite 允许空 IN 列表，MySQL 不支持：空列表等价于“不排除任何平台”
  s = s.replace(/\b[a-zA-Z_][a-zA-Z0-9_.]*\s+NOT\s+IN\s*\(\s*\)/g, '1=1');
  return s;
}

export class MysqlSyncDb {
  constructor(config) {
    this.driver = 'mysql';
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.seq = 0;
    this.worker = new Worker(new URL('./mysql-worker.js', import.meta.url), { workerData: { port: port2, config }, transferList: [port2] });
    this.worker.unref();
    this.closed = false;
  }
  static async connect(config) {
    return new MysqlSyncDb(config);
  }
  _exec(sql, params = []) {
    if (this.closed) throw new Error('MySQL 已关闭');
    const q = toMySqlSql(sql);
    if (!q) return { type: 'run', changes: 0 };
    const id = ++this.seq;
    const signal = new Int32Array(new SharedArrayBuffer(4));
    this.port.postMessage({ id, sql: q, params, signal });
    const deadline = Date.now() + 30000;
    while (Atomics.load(signal, 0) === 0) {
      if (Date.now() > deadline) throw new Error('MySQL 查询超时');
      Atomics.wait(signal, 0, 0, 200);
    }
    let msg;
    for (let i = 0; i < 50 && !msg; i += 1) {
      const got = receiveMessageOnPort(this.port);
      if (got && got.message) { if (got.message.id === id) msg = got.message; }
      else if (!got) break;
    }
    if (!msg) throw new Error('MySQL 返回消息丢失');
    if (!msg.ok) { const err = new Error(msg.error || 'MySQL 错误'); err.code = msg.code || ''; throw err; }
    return msg.result;
  }
  prepare(sql) {
    const self = this;
    return {
      run(...params) { const r = self._exec(sql, params); return { changes: r.changes ?? 0, insertId: r.insertId ?? 0, lastInsertRowid: r.insertId ?? 0 }; },
      get(...params) { const r = self._exec(sql, params); return r.type === 'rows' ? (r.rows[0] ?? null) : null; },
      all(...params) { const r = self._exec(sql, params); return r.type === 'rows' ? r.rows : []; },
    };
  }
  exec(sql) {
    const stmts = String(sql || '').split(';').map(s => s.trim()).filter(Boolean);
    for (const st of stmts) {
      try { this._exec(st, []); } catch (e) {
        // MySQL 的 CREATE INDEX 不支持 IF NOT EXISTS，重复索引/已有表结构差异忽略
        if (e.code === 'ER_DUP_KEYNAME' || /Duplicate key name/i.test(String(e.message || ''))) continue;
        throw e;
      }
    }
    return { changes: 0 };
  }
  async close() {
    this.closed = true;
    try { this.worker.terminate(); } catch { /* ignore */ }
  }
}

/** 从旧 platform.sqlite 迁移 requests / billing_reservations / auth_sessions / auth_mfa 到 MySQL（幂等，仅插入不存在的主键）。 */
export async function importSqliteTables(db, sqliteFile) {
  const { DatabaseSync } = await import('node:sqlite');
  if (!sqliteFile) return {};
  let src;
  try { src = new DatabaseSync(sqliteFile, { readOnly: true }); } catch { return {}; }
  const out = {};
  for (const table of ['requests', 'billing_reservations', 'auth_sessions', 'auth_mfa']) {
    let cols;
    try { cols = src.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name); } catch { continue; }
    if (!cols.length) continue;
    let rows;
    try { rows = src.prepare(`SELECT ${cols.join(',')} FROM ${table}`).all(); } catch { continue; }
    let n = 0;
    for (const r of rows) {
      try {
        db.prepare(`INSERT IGNORE INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map(c => r[c] ?? null));
        n += 1;
      } catch { /* 兼容旧表结构差异 */ }
    }
    out[table] = n;
  }
  try { src.close(); } catch { /* ignore */ }
  return out;
}
