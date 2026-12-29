// 数据库适配层：MySQL 主用 + PostgreSQL 可选；SQLite 仅用于本地回归测试夹具。
// 所有查询使用兼容三库的 ANSI SQL（无 MySQL-only 函数、无 PostgreSQL-only 操作符）。

import mysql from 'mysql2/promise';
import pg from 'pg';
import { DatabaseSync } from 'node:sqlite';

export const DB_DRIVER = String(process.env.DB_DRIVER || 'mysql').toLowerCase();

export class Db {
  constructor({ driver = DB_DRIVER, sqlitePath = '/app/data/platform.sqlite', url, host, port, user, password, database } = {}) {
    this.driver = driver.toLowerCase();
    this.sqlitePath = sqlitePath;
    this.url = url || process.env.DATABASE_URL || '';
    this.host = host || process.env.MYSQL_HOST || process.env.PGHOST || '127.0.0.1';
    this.port = Number(port || process.env.MYSQL_PORT || process.env.PGPORT || (this.driver === 'postgres' ? 5432 : 3306));
    this.user = user || process.env.MYSQL_USER || process.env.PGUSER || 'root';
    this.password = password || process.env.MYSQL_PASSWORD || process.env.PGPASSWORD || '';
    this.database = database || process.env.MYSQL_DATABASE || process.env.PGDATABASE || 'credit_mcp';
    this._sql = null;
    this._pool = null;
  }
  async init() {
    if (this.driver === 'postgres') {
      const pg = (await import('pg')).default;
      this._pool = this.url ? new pg.Pool({ connectionString: this.url }) : new pg.Pool({ host: this.host, port: this.port, user: this.user, password: this.password, database: this.database });
      return this;
    }
    if (this.driver === 'mysql') {
      const mysql = (await import('mysql2/promise')).default;
      this._pool = await mysql.createPool({ host: this.host, port: this.port, user: this.user, password: this.password, database: this.database, waitForConnections: true, connectionLimit: 4, ssl: { rejectUnauthorized: false } });
      return this;
    }
    if (this.driver === 'sqlite') { this._sql = new DatabaseSync(this.sqlitePath); return this; }
    return this;
  }
  /** 把 ? 占位符转成 PostgreSQL 的 $1,$2...；SQLite/MySQL 原样 */
  _q(sql, params = []) {
    if (this.driver !== 'postgres') return [sql, params];
    let i = 0;
    return [String(sql).replace(/\?/g, () => `$${++i}`), params];
  }
  async all(sql, params = []) {
    if (this.driver === 'postgres') {
      const [q, p] = this._q(sql, params);
      const r = await this._pool.query(q, p);
      return r.rows || [];
    }
    if (this.driver === 'mysql') {
      const [q, p] = this._q(sql, params);
      const [rows] = await this._pool.query(q, p);
      return rows || [];
    }
    return this._sql.prepare(sql).all(...params);
  }
  async get(sql, params = []) {
    const rows = await this.all(sql, params);
    return rows[0] || null;
  }
  async run(sql, params = []) {
    if (this.driver === 'postgres' || this.driver === 'mysql') {
      const [q, p] = this._q(sql, params);
      await this._pool.query(q, p);
      return { changes: 1 };
    }
    return this._sql.prepare(sql).run(...params);
  }
  async exec(sql) {
    if (this.driver === 'sqlite') return this._sql.exec(sql);
    for (const stmt of String(sql).split(';').map(s => s.trim()).filter(Boolean)) {
      if (/^CREATE TABLE/i.test(stmt)) {
        stmt.replace(/INTEGER PRIMARY KEY AUTOINCREMENT/gi, 'BIGSERIAL PRIMARY KEY')
          .replace(/INTEGER PRIMARY KEY AUTOINCREMENT/gi, 'BIGINT AUTO_INCREMENT PRIMARY KEY')
          .replace(/TEXT/gi, 'TEXT');
      }
      await this._pool.query(stmt);
    }
  }
  async close() {
    if (this._pool) await this._pool.end();
    if (this._sql) this._sql.close();
  }
  async migrate() {
    // 跨三库兼容：不使用 SQLite 专属 ALTER COLUMN，不用 MySQL ONLY 函数
    await this.exec(`CREATE TABLE IF NOT EXISTS auth_sessions (
      sid VARCHAR(191) PRIMARY KEY, username VARCHAR(191) NOT NULL, ip VARCHAR(64), user_agent TEXT,
      login_method TEXT, created_at BIGINT, last_active_at BIGINT, expires_at BIGINT, revoked INTEGER NOT NULL DEFAULT 0
    )`);
    await this.exec(`CREATE TABLE IF NOT EXISTS auth_mfa (
      username VARCHAR(191) PRIMARY KEY, totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0,
      passkeys TEXT, oauth_subject TEXT, oauth_provider TEXT
    )`);
    await this.exec(`CREATE TABLE IF NOT EXISTS billing_reservations (
      id VARCHAR(191) PRIMARY KEY, key_id VARCHAR(191), owner VARCHAR(191), model VARCHAR(191), provider VARCHAR(64),
      reserved DOUBLE NOT NULL DEFAULT 0, settled DOUBLE NOT NULL DEFAULT 0,
      status VARCHAR(32) NOT NULL DEFAULT 'reserved', created_at BIGINT, settled_at BIGINT
    )`);
    return true;
  }
}
