// MySQL 工作线程：主线程通过 MessagePort 发同步查询请求，worker 用 mysql2/promise 执行后回传。
import { workerData } from 'node:worker_threads';
import mysql from 'mysql2/promise';

const { port, config } = workerData;
const pool = await mysql.createPool({
  host: config.host, port: config.port, user: config.user, password: config.password, database: config.database,
  waitForConnections: true, connectionLimit: 8, ssl: config.ssl || { rejectUnauthorized: false }, allowPublicKeyRetrieval: true,
  namedPlaceholders: false,
});

port.on('message', async (msg) => {
  const { id, sql, params, signal } = msg;
  try {
    const [rows] = await pool.query(sql, params || []);
    let result;
    if (Array.isArray(rows)) result = { type: 'rows', rows };
    else result = { type: 'run', changes: rows?.affectedRows ?? 0, insertId: rows?.insertId ?? 0 };
    port.postMessage({ id, ok: true, result });
  } catch (e) {
    port.postMessage({ id, ok: false, error: String(e?.message || e).slice(0, 400), code: e?.code || null });
  }
  if (signal) { Atomics.store(signal, 0, 1); Atomics.notify(signal, 0); }
});
