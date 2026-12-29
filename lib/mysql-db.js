// MySQL 同步实现：提供与 node:sqlite DatabaseSync 兼容的 prepare(...).run/get/all + exec + close。
// 用于让 PlatformService / server.js 的所有 SQL 直接落 MySQL，而不需要重写每个调用点。
import mysql from 'mysql2/promise';

function toMySqlSql(sql, params) {
  let s = String(sql).trim();
  // 占位符与参数顺序一致（本项目 SQL 均为 ? 占位符）
  // 去掉 SQLite 专属语句
  s = s.replace(/^\s*PRAGMA\s+[A-Z_]+\s*(=\s*\w+)?;?\s*$/gim, '');
  s = s.replace(/AUTOINCREMENT/gi, 'AUTO_INCREMENT');
  s = s.replace(/\bTEXT PRIMARY KEY\b/gi, 'VARCHAR(191) PRIMARY KEY');
  s = s.replace(/\bTEXT NOT NULL DEFAULT/gi, 'VARCHAR(191) NOT NULL DEFAULT');
  s = s.replace(/\bTEXT\b(?=\s*(,|\)))(\s*NOT NULL\s*DEFAULT\s*'')?/gi, (m, nl) => nl && /DEFAULT/.test(nl) ? 'VARCHAR(191)' + nl.replace(/''/g, '') : 'TEXT');
  s = s.replace(/\bREAL\b/gi, 'DOUBLE');
  s = s.replace(/\bcreated_at INTEGER\b/gi, 'created_at BIGINT');
  s = s.replace(/\bsettled_at INTEGER\b/gi, 'settled_at BIGINT');
  return s;
}

export class MysqlSyncDb {
  constructor(pool) {
    this.pool = pool;
    this.driver = 'mysql';
  }
  static async connect({ host, port = 3306, user, password, database, ssl = { rejectUnauthorized: false } }) {
    const pool = await mysql.createPool({ host, port, user, password, database, waitForConnections: true, connectionLimit: 8, ssl, allowPublicKeyRetrieval: true });
    return new MysqlSyncDb(pool);
  }
  async exec(sql) {
    // 按分号拆分执行；MySQL 不支持一次多语句（默认 multiStatements=false）
    const stmts = String(sql).split(';').map(s => s.trim()).filter(Boolean);
    for (const stmt of stmts) this.prepare(stmt).run();
    return { changes: 0 };
  }
  prepare(sql) {
    const pool = this.pool;
    const translated = toMySqlSql(sql, []);
    return {
      async run(...params) {
        if (!translated) return { changes: 0 };
        const [r] = await pool.query(translated, params);
        return { changes: r.affectedRows ?? 1, insertId: r.insertId || null };
      },
      async get(...params) {
        if (!translated) return null;
        const [rows] = await pool.query(translated, params);
        return Array.isArray(rows) && rows.length ? rows[0] : null;
      },
      async all(...params) {
        if (!translated) return [];
        const [rows] = await pool.query(translated, params);
        return Array.isArray(rows) ? rows : [];
      },
    };
  }
  async close() { await this.pool.end(); }
}

/** 把 SQLite platform.sqlite 中的 requests / billing_reservations / auth_sessions / auth_mfa 迁移到 MySQL。 */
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
        await db.prepare(`INSERT IGNORE INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map(c => r[c] ?? null));
        n += 1;
      } catch { /* 兼容旧表结构差异 */ }
    }
    out[table] = n;
  }
  try { src.close(); } catch { /* ignore */ }
  return out;
}
