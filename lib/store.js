// SQLite 存储：WAL 模式，批量串行写 + 并发读
import { DatabaseSync } from 'node:sqlite';
import { MysqlSyncDb } from './mysql-db.js';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 把 Unix 秒时间戳拆成 CST 的日期与小时。
 * 全部统计口径统一用 CST（UTC+8）。
 * @param {number} ts - Unix 秒
 * @returns {{date: string, hour: number}} 返回 CST 日期字符串与小时（0-23）
 */
function localParts(ts) {
  // ⚠ ts 可能是「秒」也可能是「毫秒」—— 两类调用方混用：
  //   · 采集器给的是 Unix 秒（平台侧 requestTime 解析出来的）
  // 判据：Unix 秒现在约 1.8e9，Unix 毫秒现在约 1.8e12，用 1e11 阈值区分。
  const _ms = Math.abs(ts) > 1e11 ? ts : ts * 1000;
  const d = new Date(_ms + 8 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return { date: `${y}-${m}-${day}`, hour: d.getUTCHours() };
}

// 已剔除平台：当前为空，MiniMax 已恢复支持。
const EXCLUDED_PLATFORMS = [];
const EXCLUDED_SQL = (col = 'platform') => `${col} NOT IN (${EXCLUDED_PLATFORMS.map(() => '?').join(',')})`;

export class Store {
  constructor(dbPath) {
    this.sqlitePath = dbPath;
    this.mysql = process.env.DB_DRIVER === 'mysql';
    if (this.mysql) {
      this.db = new MysqlSyncDb({
        host: process.env.MYSQL_HOST || 'mysql', port: Number(process.env.MYSQL_PORT || 3306),
        user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || process.env.MYSQL_ROOT_PASSWORD || '',
        database: process.env.MYSQL_DATABASE || 'credit_mcp',
      });
    } else {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      this.db = new DatabaseSync(dbPath);
      this.db.exec('PRAGMA journal_mode=WAL');
      this.db.exec('PRAGMA synchronous=NORMAL');
      this.db.exec('PRAGMA busy_timeout=5000');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT NOT NULL, account TEXT NOT NULL, account_id TEXT,
        ts REAL, date TEXT NOT NULL, hour INTEGER,
        credit REAL NOT NULL, model TEXT, session TEXT,
        cache_read INTEGER DEFAULT 0, cache_write INTEGER DEFAULT 0,
        input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
        cost_money REAL DEFAULT 0, granted REAL DEFAULT 0, remaining REAL DEFAULT 0,
        expire_at_ms INTEGER DEFAULT 0, client TEXT, prompt TEXT, calls INTEGER DEFAULT 0,
        poll_at TEXT NOT NULL,
        UNIQUE(platform, account, session)
      );
      CREATE INDEX IF NOT EXISTS idx_usage_date ON usage(date);
      CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage(ts);
      CREATE INDEX IF NOT EXISTS idx_usage_model ON usage(model);
      CREATE INDEX IF NOT EXISTS idx_usage_account ON usage(platform, account);
      CREATE TABLE IF NOT EXISTS credits_detail (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT NOT NULL, account TEXT NOT NULL, account_id TEXT,
        month TEXT NOT NULL,
        ts REAL, date TEXT NOT NULL, hour INTEGER,
        credit REAL NOT NULL, model TEXT, session TEXT,
        cache_read INTEGER DEFAULT 0, cache_write INTEGER DEFAULT 0,
        input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
        cost_money REAL DEFAULT 0, client TEXT, prompt TEXT, calls INTEGER DEFAULT 1,
        poll_at TEXT NOT NULL, fetched_at_ms INTEGER NOT NULL,
        UNIQUE(platform, account, session)
      );
      CREATE INDEX IF NOT EXISTS idx_detail_month ON credits_detail(month);
      CREATE INDEX IF NOT EXISTS idx_detail_date ON credits_detail(date);
      CREATE INDEX IF NOT EXISTS idx_detail_account ON credits_detail(platform, account);
      CREATE TABLE IF NOT EXISTS balances (
        platform TEXT, account TEXT, account_id TEXT,
        balance REAL, nearest_expiry_ms INTEGER, status TEXT,
        poll_at TEXT NOT NULL,
        PRIMARY KEY(platform, account, poll_at)
      );
      CREATE INDEX IF NOT EXISTS idx_bal_poll ON balances(poll_at);
      CREATE TABLE IF NOT EXISTS expire_lots (
        platform TEXT, account TEXT, granted_at_ms INTEGER, expire_at_ms INTEGER,
        amount REAL, label TEXT, poll_at TEXT NOT NULL,
        PRIMARY KEY(platform, account, granted_at_ms, label)
      );
      CREATE INDEX IF NOT EXISTS idx_expire ON expire_lots(expire_at_ms);
      CREATE TABLE IF NOT EXISTS granted_lots (
        platform TEXT, account TEXT, lot_id TEXT, granted_at_ms INTEGER, granted REAL, label TEXT,
        poll_at TEXT NOT NULL,
        PRIMARY KEY(platform, account, lot_id)
      );
      CREATE INDEX IF NOT EXISTS idx_granted ON granted_lots(granted_at_ms);
      CREATE TABLE IF NOT EXISTS poll_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT, finished_at TEXT, elapsed_ms INTEGER,
        trae_rows INTEGER, wb_rows INTEGER, mm_rows INTEGER, balance_rows INTEGER
      );
    `);
    // 先迁移表结构，再 prepare 语句（旧表缺少新列时 prepare 会失败）
    if (!this.mysql) this.#migrate();
    else this.ready = this.#importFromSqlite(dbPath).catch(e => console.error('[store] sqlite→mysql import failed', String(e?.message || e).slice(0, 160)));
    this.insertUsage = this.db.prepare(`
      INSERT OR REPLACE INTO usage
      (platform, account, account_id, ts, date, hour, credit, model, session,
       cache_read, cache_write, input_tokens, output_tokens, cost_money,
       granted, remaining, expire_at_ms, client, prompt, poll_at, calls)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    this.insertDetail = this.db.prepare(`
      INSERT INTO credits_detail
      (platform, account, account_id, month, ts, date, hour, credit, model, session,
       cache_read, cache_write, input_tokens, output_tokens, cost_money, client, prompt, calls, poll_at, fetched_at_ms)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(platform, account, session) DO UPDATE SET
        account_id=excluded.account_id, month=excluded.month, ts=excluded.ts, date=excluded.date, hour=excluded.hour,
        credit=excluded.credit, model=excluded.model, cache_read=excluded.cache_read, cache_write=excluded.cache_write,
        input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens, cost_money=excluded.cost_money,
        client=excluded.client, prompt=excluded.prompt, calls=excluded.calls, poll_at=excluded.poll_at, fetched_at_ms=excluded.fetched_at_ms
    `);
    // MiniMax 的额度包行（session 以 lot- 开头）必须累加而不是覆盖：
    // 采集器给出的是「与上一轮相比的新增量」，唯一键是 (platform,account,session)，
    // 用 REPLACE 会把这一轮的增量覆盖上一轮，累计消耗被清零 → MiniMax 卡片整块消失。
    this.insertUsageAccum = this.db.prepare(`
      INSERT INTO usage
      (platform, account, account_id, ts, date, hour, credit, model, session,
       cache_read, cache_write, input_tokens, output_tokens, cost_money,
       granted, remaining, expire_at_ms, client, prompt, poll_at, calls)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(platform, account, session) DO UPDATE SET
        credit       = usage.credit + excluded.credit,
        ts           = excluded.ts,
        hour         = excluded.hour,
        granted      = excluded.granted,
        remaining    = excluded.remaining,
        expire_at_ms = excluded.expire_at_ms,
        poll_at      = excluded.poll_at
    `);
    this.insertBalance = this.db.prepare(`
      INSERT OR REPLACE INTO balances
      (platform, account, account_id, balance, nearest_expiry_ms, status, poll_at)
      VALUES (?,?,?,?,?,?,?)
    `);
    this.insertExpire = this.db.prepare(`
      INSERT OR REPLACE INTO expire_lots
      (platform, account, granted_at_ms, expire_at_ms, amount, label, poll_at)
      VALUES (?,?,?,?,?,?,?)
    `);
    this.insertGranted = this.db.prepare(`
      INSERT OR REPLACE INTO granted_lots (platform, account, lot_id, granted_at_ms, granted, label, poll_at)
      VALUES (?,?,?,?,?,?,?)
    `);
    this.insertPoll = this.db.prepare(`
      INSERT INTO poll_log (started_at, finished_at, elapsed_ms, trae_rows, wb_rows, mm_rows, balance_rows)
      VALUES (?,?,?,?,?,?,?)
    `);
  }

  /** 把旧 usage.sqlite 的数据幂等导入 MySQL（仅当源文件存在）。 */
  async #importFromSqlite(sqliteFile) {
    if (!fs.existsSync(sqliteFile)) return;
    // 已有数据则跳过（避免每次启动重复导入 2 万+ 行）
    try { if (Number(this.db.prepare('SELECT COUNT(*) AS n FROM `usage`').get()?.n || 0) > 0) return; } catch { /* ignore */ }
    let src;
    try { src = new DatabaseSync(sqliteFile, { readOnly: true }); } catch { return; }
    const tables = ['usage', 'credits_detail', 'balances', 'expire_lots', 'granted_lots', 'poll_log'];
    for (const t of tables) {
      let cols;
      try { cols = src.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name); } catch { continue; }
      if (!cols.length) continue;
      let rows;
      try { rows = src.prepare(`SELECT ${cols.join(',')} FROM ${t}`).all(); } catch { continue; }
      let n = 0;
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const placeholders = chunk.map(() => `(${cols.map(() => '?').join(',')})`).join(',');
        const vals = chunk.flatMap(r => cols.map(c => r[c] ?? null));
        try {
          this.db.prepare(`INSERT IGNORE INTO ${t} (${cols.join(',')}) VALUES ${placeholders.replace(/`/g, '')}`).run(...vals);
          n += chunk.length;
        } catch (e) { console.error(`[store] 导入 ${t} 批次失败`, String(e?.message || e).slice(0, 120)); }
      }
      console.log(`[store] 已从 SQLite 导入 ${t}: ${n} 行`);
    }
    try { src.close(); } catch { /* ignore */ }
  }

  /**
   * 表结构迁移：CREATE TABLE IF NOT EXISTS 不会改已存在的表。  /**
   * 表结构迁移：CREATE TABLE IF NOT EXISTS 不会改已存在的表。
   * 这里按「实际主键列」判断是否需要重建：
   * 旧结构把可变的 amount / granted 放进了主键，导致余额一变就插新行、
   * 旧行不删，统计被逐轮放大——必须重建为稳定身份键。
   */
  #migrate() {
    const pkCols = (t) => this.db.prepare(`PRAGMA table_info(${t})`).all()
      .filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name);

    // expire_lots：身份键应为 granted_at_ms（额度创建时间），不含 amount
    const ePk = pkCols('expire_lots');
    if (ePk.length && (ePk.includes('amount') || !ePk.includes('granted_at_ms'))) {
      this.db.exec('DROP TABLE IF EXISTS expire_lots');
      this.db.exec(`CREATE TABLE expire_lots (
        platform TEXT, account TEXT, granted_at_ms INTEGER, expire_at_ms INTEGER,
        amount REAL, label TEXT, poll_at TEXT NOT NULL,
        PRIMARY KEY(platform, account, granted_at_ms, label))`);
      console.log('[store] 迁移：重建 expire_lots（身份键改为 granted_at_ms）');
    }

    // usage：身份键应为 (platform, account, session)。
    // WorkBuddy 的 requestId 就是一次请求，但平台返回的 requestTime 会在两次轮询间
    // 漂移几十秒，带 ts 的唯一键去不了重 → 同一笔请求被重复累加。
    const uPk = pkCols('usage');
    if (uPk.length && uPk.some(c => c === 'ts' || c === 'credit')) {
      this.db.exec('DROP TABLE IF EXISTS usage');
      this.db.exec(`CREATE TABLE usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT NOT NULL, account TEXT NOT NULL, account_id TEXT,
        ts REAL, date TEXT NOT NULL, hour INTEGER,
        credit REAL NOT NULL, model TEXT, session TEXT,
        cache_read INTEGER DEFAULT 0, cache_write INTEGER DEFAULT 0,
        input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
        cost_money REAL DEFAULT 0, granted REAL DEFAULT 0, remaining REAL DEFAULT 0,
        expire_at_ms INTEGER DEFAULT 0, client TEXT, prompt TEXT,
        poll_at TEXT NOT NULL,
        UNIQUE(platform, account, session))`);
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_usage_date ON usage(date)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage(ts)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_usage_model ON usage(model)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_usage_account ON usage(platform, account)');
      console.log('[store] 迁移：重建 usage（唯一键改为 platform+account+session）');
    }

    // usage：加 calls 列（显式调用次数）。
    // 以前 calls 是查询时用 CASE WHEN session LIKE 'lot-%' THEN 0 ELSE 1 END 现算的，
    // 加一列后：普通请求行 calls=1；采集器显式给出的调用数直接写入。
    const uColsCalls = this.db.prepare('PRAGMA table_info(usage)').all().map(c => c.name);
    if (uColsCalls.length && !uColsCalls.includes('calls')) {
      this.db.exec('ALTER TABLE usage ADD COLUMN calls INTEGER DEFAULT 0');
      // 历史行补默认值：非 lot 行算 1 次，lot 行算 0
      this.db.exec("UPDATE usage SET calls = CASE WHEN session LIKE 'lot-%' OR session LIKE 'mm-acct-%' THEN 0 ELSE 1 END");
      console.log('[store] 迁移：usage 增加 calls 列');
    }

    // granted_lots：身份键必须是「平台给的包唯一 ID」（lot_id），不能用发放时间或包名。
    // 历史事故：
    //   1) PK 含 label → 平台中途改包名（CodeBuddy个人版国内运营裂变包 →
    //      Buddy AI个人国内运营裂变包）时同一物理包被记成两个包，各记 100 分；
    //   2) PK 只有 (platform,account,granted_at_ms) → CreateTime 在两次轮询间漂移
    //      几十秒时同一包又会被记两笔（实测出现 50+50 两笔拉新包）。
    // 平台侧其实给了稳定 ID：WorkBuddy=AccountId、Trae=entitlement_id。
    const gPk = pkCols('granted_lots');
    if (gPk.length && !gPk.includes('lot_id')) {
      this.db.exec(`CREATE TABLE granted_lots_new (
        platform TEXT, account TEXT, lot_id TEXT, granted_at_ms INTEGER, granted REAL, label TEXT,
        poll_at TEXT NOT NULL,
        PRIMARY KEY(platform, account, lot_id))`);
      // 旧行没有平台 ID，先用「时间+包名」占位（回填脚本会用真实 ID 重建）
      this.db.exec(`INSERT OR IGNORE INTO granted_lots_new
        SELECT g.platform, g.account, 'legacy:'||g.granted_at_ms||':'||g.label,
               g.granted_at_ms, MAX(g.granted),
               (SELECT g2.label FROM granted_lots g2
                 WHERE g2.platform=g.platform AND g2.account=g.account AND g2.granted_at_ms=g.granted_at_ms
                 ORDER BY g2.poll_at DESC LIMIT 1),
               MAX(g.poll_at)
        FROM granted_lots g GROUP BY g.platform, g.account, g.granted_at_ms, g.label`);
      this.db.exec('DROP TABLE granted_lots');
      this.db.exec('ALTER TABLE granted_lots_new RENAME TO granted_lots');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_granted ON granted_lots(granted_at_ms)');
      console.log('[store] 迁移：重建 granted_lots（主键改为 platform+account+lot_id）');
    }

    // usage：补 prompt 列（提问摘要，用来定位「是哪个对话在消费」）
    const uCols = this.db.prepare('PRAGMA table_info(usage)').all().map(c => c.name);
    if (uCols.length && !uCols.includes('prompt')) {
      this.db.exec('ALTER TABLE usage ADD COLUMN prompt TEXT');
      console.log('[store] 迁移：usage 表新增 prompt 列');
    }

    this.db.exec('CREATE INDEX IF NOT EXISTS idx_expire ON expire_lots(expire_at_ms)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_granted ON granted_lots(granted_at_ms)');
  }

  // 批量写：一次事务提交，避免每行 fsync
  writeRows(rows, pollAt) {
    this.db.exec('BEGIN');
    try {
      for (const r of rows) {
        if (EXCLUDED_PLATFORMS.includes(r.platform)) continue;
        // hour 由采集器按 CST 口径给出；若缺失则回退到本地时区计算
        const hour = r.hour !== undefined && r.hour !== null
          ? r.hour
          : (r.ts ? new Date(r.ts * 1000 + 8 * 3600 * 1000).getUTCHours() : null);
        // MiniMax 的 lot-* 行是「额度包增量」，同一包同一天会反复出现，必须累加写入；
        // mm-acct-* 是「时间区间余额差分」，唯一到区间，覆盖即可（幂等）。
        const isLot = r.platform === 'MiniMax' && typeof r.session === 'string' && r.session.startsWith('lot-');
        const calls = Number.isFinite(r.calls) ? r.calls : (isLot ? 0 : 1);
        const stmt = isLot ? this.insertUsageAccum : this.insertUsage;
        stmt.run(
          r.platform, r.account, r.accountId || '', r.ts || 0, r.date, hour,
          r.credit, r.model || '', r.session || '',
          r.cacheRead || 0, r.cacheWrite || 0, r.inputTokens || 0, r.outputTokens || 0,
          r.costMoney || 0, r.granted || 0, r.remaining || 0, r.expireAtMs || 0,
          r.client || '', r.prompt || '', pollAt, calls,
        );
        // 积分消耗明细专用表：按月份维度保留完整明细，供 /api/credits/detail 查询
        const month = String(r.date || '').slice(0, 7);
        if (month) {
          this.insertDetail.run(
            r.platform, r.account, r.accountId || '', month, r.ts || 0, r.date || '', hour,
            r.credit, r.model || '', r.session || '',
            r.cacheRead || 0, r.cacheWrite || 0, r.inputTokens || 0, r.outputTokens || 0,
            r.costMoney || 0, r.client || '', r.prompt || '', calls, pollAt, Date.now(),
          );
        }
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** 查询积分消耗明细（credits_detail 专用表）：按平台/账号/月份过滤，返回明细与汇总。 */
  queryCreditsDetail({ platform, accountId, month, from, to, limit = 500 } = {}) {
    const where = [];
    const params = [];
    if (platform) { where.push('platform = ?'); params.push(platform); }
    if (accountId) { where.push('account_id = ?'); params.push(accountId); }
    if (month) { where.push('month = ?'); params.push(month); }
    if (from) { where.push('date >= ?'); params.push(from); }
    if (to) { where.push('date <= ?'); params.push(to); }
    const sqlWhere = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const lim = Math.min(2000, Math.max(1, Number(limit) || 500));
    const rows = this.db.prepare(`SELECT platform, account, account_id, month, ts, date, hour, credit, model, session, cache_read, cache_write, input_tokens, output_tokens, cost_money, calls, fetched_at_ms FROM credits_detail ${sqlWhere} ORDER BY ts DESC LIMIT ${lim}`).all(...params);
    const sum = this.db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(credit),0) AS credit FROM credits_detail ${sqlWhere}`).get(...params);
    const months = this.db.prepare(`SELECT month, COUNT(*) AS count, COALESCE(SUM(credit),0) AS credit FROM credits_detail ${sqlWhere} GROUP BY month ORDER BY month DESC`).all(...params);
    return { rows, total: sum.count, totalCredit: sum.credit, months };
  }

  /**
   * 从 balances 表推导 MiniMax 的「按时间分摊的消耗增量」。
   *
   * 为什么要这一步：MiniMax 官方只给额度包级的累计消耗（credit/details），
   * 没有逐笔消耗时间。若直接用采集轮的累计差值写一行，这一整段消耗会被记到
   * 「采集时刻」，柱子在小时之间漂移，也回溯不了当天早些时候的消耗。
   *
   * balances 表保留了每个账号每轮轮询的余额，而余额 = 各额度包剩余之和
   * （已用三组数据验证）。于是相邻两轮之间：
   *     期间消耗 = 期初余额 − 期末余额 + 期间发放量
   * 每一段的结束时刻就是消耗发生的时间段（精度 = 轮询间隔，约 10 分钟），
   * 当天早些时候的消耗也能从历史余额快照回溯出来。
   *
   * @returns 写入的行数
   */
  deriveMiniMaxDeltas(pollAt, onlyDate) {
    // 每个账号按 poll_at 排序的余额序列
    const seq = new Map();
    const rows = this.db.prepare(
      "SELECT account, poll_at, balance, status FROM balances WHERE platform='MiniMax' ORDER BY poll_at"
    ).all();
    for (const r of rows) {
      if (!seq.has(r.account)) seq.set(r.account, []);
      seq.get(r.account).push(r);
    }
    // 各账号的签到额度包发放事件（用于期间发放量）
    const grants = new Map();
    for (const r of this.db.prepare(
      "SELECT account, session, granted FROM usage WHERE platform='MiniMax' AND session LIKE 'lot-%'"
    ).all()) {
      let ms = 0;
      try { ms = parseInt(String(r.session).split('@')[0].replace('lot-', ''), 10); } catch { }
      if (!ms) continue;
      if (!grants.has(r.account)) grants.set(r.account, []);
      grants.get(r.account).push([ms, Number(r.granted || 0)]);
    }

    const out = [];
    for (const [account, list] of seq) {
      const gl = grants.get(account) || [];
      for (let i = 1; i < list.length; i++) {
        const t0 = Date.parse(list[i - 1].poll_at);
        const t1 = Date.parse(list[i].poll_at);
        const b0 = Number(list[i - 1].balance || 0);
        const b1 = Number(list[i].balance || 0);
        if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) continue;
        // 2026-12-25：断档 / 口径变化保护。
        // 账号曾 401 被剔除时，相邻快照可能相隔几天；或账号类型由 token-plan
        // 变成 free-credits（例如重新登录后）。这两种情况的两笔余额不可比，
        // 差值不是消耗——曾因此把 14000-4525 记成 9474.6 分消耗。
        if ((list[i - 1].status || '') !== (list[i].status || '')) continue;
        if (t1 - t0 > 60 * 60 * 1000) continue;
        // 期间发放：落在 (t0, t1] 的额度包
        let gsum = 0;
        for (const [ms, amt] of gl) if (ms > t0 && ms <= t1) gsum += amt;
        const delta = b0 - b1 + gsum;
        if (delta <= 0.005) continue;
        const ts = t1 / 1000;
        const parts = localParts(ts);
        // 只推导当天：更早的日期已由日基线/官方余额重建值给出，
        // 再叠加分摊行会重复计算。
        if (onlyDate && parts.date !== onlyDate) continue;
        out.push({
          platform: 'MiniMax', account, accountId: '',
          ts, date: parts.date, hour: parts.hour,
          credit: delta, model: '',
          session: `mm-acct-${account}@${parts.date}#${t1}`,
          client: '官方余额差分',
        });
      }
    }
    if (out.length) this.writeRows(out, pollAt);
    return out.length;
  }

  writeBalances(rows, pollAt) {
    this.db.exec('BEGIN');
    try {
      for (const r of rows) {
        if (EXCLUDED_PLATFORMS.includes(r.platform)) continue;
        this.insertBalance.run(r.platform, r.account, r.accountId || '', r.balance,
          r.nearestExpiryMs || 0, r.status || 'ok', pollAt);
      }
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  /**
   * 写入到期明细（全量同步语义）。
   *
   * expire_lots 每次轮询都从上游重新读取，是「派生数据」。若只 INSERT OR
   * REPLACE，以下情况会留下僵尸行、把到期合计越滚越大：
   *   - 账号改名/换凭据后旧账号名的行永远不再被覆盖；
   *   - 某额度包剩余归零后采集器跳过它，旧值留在表里。
   * 因此：本轮有余额数据的平台 → 先清空该平台旧行，再写入本轮结果；
   * 本轮没有余额数据的平台（采集失败）→ 保留其旧行，避免误删。
   *
   * @param {Array} lots 本轮到期明细
   * @param {string} pollAt 本轮轮询时间
   * @param {Array<string>} activePlatforms 本轮成功产出余额的平台
   */
  writeExpireLots(lots, pollAt, activePlatforms) {
    this.db.exec('BEGIN');
    try {
      if (Array.isArray(activePlatforms)) {
        const del = this.db.prepare('DELETE FROM expire_lots WHERE platform = ?');
        for (const p of activePlatforms) del.run(p);
      }
      for (const l of lots) {
        if (EXCLUDED_PLATFORMS.includes(l.platform)) continue;
        // 身份键不含 amount：余额变化时覆盖同一行，而不是新增行（否则统计被放大）
        this.insertExpire.run(l.platform, l.account, l.grantedAtMs || 0,
          l.expireAtMs || 0, l.amount, l.label || '', pollAt);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** 到期明细：按到期日期聚合（只统计尚未到期的） */
  expirySchedule(days = 90) {
    const now = Date.now();
    const cutoff = now + days * 86400000;
    return this.db.prepare(`
      SELECT platform, account, expire_at_ms, amount, label
      FROM expire_lots
      WHERE expire_at_ms > ? AND expire_at_ms <= ? AND ${EXCLUDED_SQL()}
      ORDER BY expire_at_ms ASC
    `).all(now, cutoff, ...EXCLUDED_PLATFORMS);
  }

  writeGrantedLots(lots, pollAt) {
    this.db.exec('BEGIN');
    try {
      for (const l of lots) {
        if (EXCLUDED_PLATFORMS.includes(l.platform)) continue;
        // lot_id 优先用平台唯一 ID；没有就退回「时间+包名」
        const lotId = l.lotId || `t:${l.grantedAtMs || 0}:${l.label || ''}`;
        this.insertGranted.run(l.platform, l.account, lotId, l.grantedAtMs || 0, l.granted, l.label || '', pollAt);
      }
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  /** 额度发放明细（按发放时间过滤） */
  grantedBetween(fromMs, toMs) {
    return this.db.prepare(`
      SELECT platform, account, granted_at_ms, granted, label
      FROM granted_lots
      WHERE granted_at_ms >= ? AND granted_at_ms <= ? AND ${EXCLUDED_SQL()}
      ORDER BY granted_at_ms DESC
    `).all(fromMs, toMs, ...EXCLUDED_PLATFORMS);
  }

  /** 最早的消耗小时（credit>0）：720h 滚动窗口的数据起点上限 */
  firstCreditHour() {
    return this.db.prepare(
      `SELECT date, hour FROM usage WHERE credit > 0 AND ${EXCLUDED_SQL()} ORDER BY date, hour LIMIT 1`
    ).get(...EXCLUDED_PLATFORMS) || null;
  }

  /**
   * 窗口内各平台毛消耗合计（按 date+hour 过滤，CST）。
   * credit 是官方账单的付费行 / 余额差分还原的毛消耗，发放不在此列
   */
  creditWindowTotals(sinceDate, sinceHour) {
    return this.db.prepare(`
      SELECT platform, SUM(credit) AS credit FROM usage
      WHERE credit > 0 AND (date > ? OR (date = ? AND hour >= ?)) AND ${EXCLUDED_SQL()}
      GROUP BY platform
    `).all(sinceDate, sinceDate, sinceHour, ...EXCLUDED_PLATFORMS);
  }

  /**
   * 滚动近 N 小时的消耗（按 CST 自然小时切桶，含平台拆分）。
   *
   * 与「今日时段分布」不同：这里按真实时间戳切桶，窗口跨天也连续。
   * 桶标签为桶起点的 CST 小时（0-23），配合 date 可还原出跨天的先后顺序。
   * 窗口左端对齐到整点（now 所在小时的起点往前推 N-1 小时），保证恰好 N 根柱子。
   *
   * @param {{hours?: number, now?: number}} opts 窗口小时数与当前时刻（毫秒）
   * @returns 逐个小时桶的消耗与平台拆分（元素含 date、hour、label、credit、calls、platforms 字段）
   */
  rollingHours({ hours = 24, now = Date.now() } = {}) {
    const nowSec = Math.floor(now / 1000);
    // 左端对齐到整点：当前小时的起点往前推 hours-1 小时
    const endHour = Math.floor(nowSec / 3600) * 3600;
    const startHour = endHour - (hours - 1) * 3600;
    const rows = this.db.prepare(`
      SELECT platform, CAST(ts / 3600 AS INTEGER) * 3600 AS bucket,
             SUM(credit) AS credit, SUM(calls) AS calls
      FROM usage
      WHERE ts >= ? AND ts < ? AND credit > 0 AND ${EXCLUDED_SQL()}
      GROUP BY bucket, platform
      ORDER BY bucket
    `).all(startHour, endHour + 3600, ...EXCLUDED_PLATFORMS);

    const map = new Map();
    for (const r of rows) {
      const b = Number(r.bucket);
      if (!map.has(b)) map.set(b, { platforms: {}, credit: 0, calls: 0 });
      const e = map.get(b);
      const c = Number(r.credit) || 0;
      e.platforms[r.platform] = (e.platforms[r.platform] || 0) + c;
      e.credit += c;
      e.calls += Number(r.calls) || 0;
    }
    const out = [];
    for (let b = startHour; b <= endHour; b += 3600) {
      const { date, hour } = localParts(b);
      const e = map.get(b) || { platforms: {}, credit: 0, calls: 0 };
      out.push({
        date, hour,
        label: String(hour).padStart(2, '0') + ':00',
        credit: Math.round(e.credit * 100) / 100,
        calls: e.calls,
        platforms: e.platforms,
      });
    }
    return out;
  }

  /** 近 24 小时按 30 分钟槽 × 平台汇总，供「近24小时时段分布」使用 */
  rollingHalfHours({ hours = 24, now = Date.now() } = {}) {
    const nowSec = Math.floor(now / 1000);
    const endHour = Math.floor(nowSec / 3600) * 3600;
    const startHour = endHour - (hours - 1) * 3600;
    const rows = this.db.prepare(`
      SELECT platform,
             CAST(ts / 1800 AS INTEGER) * 1800 AS bucket,
             SUM(credit) AS credit, SUM(calls) AS calls
      FROM usage
      WHERE ts >= ? AND ts < ? AND credit > 0 AND ${EXCLUDED_SQL()}
      GROUP BY bucket, platform
      ORDER BY bucket
    `).all(startHour, endHour + 3600, ...EXCLUDED_PLATFORMS);
    const map = new Map();
    for (const r of rows) {
      const b = Number(r.bucket);
      if (!map.has(b)) map.set(b, { platforms: {}, credit: 0, calls: 0 });
      const e = map.get(b);
      const c = Number(r.credit) || 0;
      e.platforms[r.platform] = (e.platforms[r.platform] || 0) + c;
      e.credit += c;
      e.calls += Number(r.calls) || 0;
    }
    const out = [];
    for (let b = startHour; b <= endHour; b += 1800) {
      const { date, hour } = localParts(b);
      const e = map.get(b) || { platforms: {}, credit: 0, calls: 0 };
      out.push({
        date, hour, half: Math.floor(b / 1800) % 2,
        label: String(hour).padStart(2, '0') + ':' + (b % 3600 ? '30' : '00'),
        credit: Math.round(e.credit * 100) / 100,
        calls: e.calls,
        platforms: e.platforms,
      });
    }
    return out;
  }

  /** 近 24 小时按分钟 × 平台汇总，供悬停浮层列出具体发生时刻 */
  rollingMinutes({ hours = 24, now = Date.now() } = {}) {
    const nowSec = Math.floor(now / 1000);
    const endHour = Math.floor(nowSec / 3600) * 3600;
    const startHour = endHour - (hours - 1) * 3600;
    return this.db.prepare(`
      SELECT date, hour, CAST(strftime('%M', ts, 'unixepoch') AS INTEGER) AS minute,
             platform, SUM(credit) AS credit
      FROM usage
      WHERE ts >= ? AND ts < ? AND credit > 0 AND ${EXCLUDED_SQL()}
      GROUP BY date, hour, minute, platform
      ORDER BY date, hour, minute
    `).all(startHour, endHour + 3600, ...EXCLUDED_PLATFORMS).map(r => ({ ...r, credit: Math.round(r.credit * 100) / 100 }));
  }

  logPoll(startedAt, finishedAt, elapsedMs, c) {
    this.insertPoll.run(startedAt, finishedAt, elapsedMs, c.Trae || 0, c.WorkBuddy || 0, 0, c.balances || 0);
  }

  // 查询：按天/小时/周/月/会话/模型聚合
  query({ group = 'day', platform, account, model, from, to, limit = 5000, excludePlatforms }) {
    const where = [`platform NOT IN (${EXCLUDED_PLATFORMS.map(() => '?').join(',')})`], args = [...EXCLUDED_PLATFORMS];
    if (platform) { where.push('platform=?'); args.push(platform); }
    if (Array.isArray(excludePlatforms) && excludePlatforms.length) {
      where.push(`platform NOT IN (${excludePlatforms.map(() => '?').join(',')})`);
      args.push(...excludePlatforms);
    }
    if (account) { where.push('account=?'); args.push(account); }
    if (model) { where.push('model LIKE ?'); args.push(`%${model}%`); }
    if (from) { where.push('date>=?'); args.push(from); }
    if (to) { where.push('date<=?'); args.push(to); }
    const dim = {
      day: 'date', hour: "date||' '||printf('%02d',hour)",
      // 按小时 × 平台分组：今日时段分布要用各平台颜色堆叠显示
      hourPlatform: "date||' '||printf('%02d',hour)||'/'||platform",
      // 按 30 分钟 × 平台分组：时段分布的最小分辨区间
      halfHourPlatform:
        "date||' '||printf('%02d',hour)||':'||" +
        "(CASE WHEN CAST(strftime('%M',ts,'unixepoch') AS INTEGER) < 30 THEN '00' ELSE '30' END)||'/'||platform",
      // 按分钟 × 平台分组：悬停某小时时列出该小时内每个有消耗的时间点
      minutePlatform:
        "date||' '||printf('%02d',hour)||':'||printf('%02d',CAST(strftime('%M',ts,'unixepoch') AS INTEGER))||'/'||platform",
      week: "strftime('%Y-W%W', date)", month: "substr(date,1,7)",
      session: 'platform||\'/\'||account||\'/\'||session',
      model: 'platform||\'/\'||model',
      account: 'platform||\'/\'||account',
    }[group] || 'date';
    const sql = `SELECT ${dim} AS key, SUM(credit) AS credit,
      SUM(calls) AS calls,
      SUM(cache_read) AS cache_read, SUM(cache_write) AS cache_write,
      SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens
      FROM usage WHERE ${where.join(' AND ')}
      GROUP BY ${dim} ORDER BY credit DESC, key ASC LIMIT ?`;
    args.push(limit);
    return this.db.prepare(sql).all(...args);
  }

  /**
   * 今日/区间内「按会话」的消费排行。
   * 用来回答「今天这些积分是哪个对话花掉的」：
   * prompt 列存的是平台侧记录的提问摘要（WorkBuddy=inputTrunc，Trae=user_input_preview）。
   */
  topSessions({ from, to, limit = 12, platform } = {}) {
    const where = [`platform NOT IN (${EXCLUDED_PLATFORMS.map(() => '?').join(',')})`], args = [...EXCLUDED_PLATFORMS];
    if (from) { where.push('date>=?'); args.push(from); }
    if (to) { where.push('date<=?'); args.push(to); }
    if (platform) { where.push('platform=?'); args.push(platform); }
    const sql = `SELECT platform, account, session, model, client,
        SUM(credit) AS credit, SUM(calls) AS calls,
        MAX(prompt) AS prompt, MIN(ts) AS first_ts, MAX(ts) AS last_ts
      FROM usage WHERE ${where.join(' AND ')}
      GROUP BY platform, account, session, model
      ORDER BY credit DESC LIMIT ?`;
    args.push(limit);
    return this.db.prepare(sql).all(...args);
  }

  latestBalances() {
    return this.db.prepare(`
      SELECT b.* FROM balances b
      JOIN (SELECT platform, account, MAX(poll_at) AS mp FROM balances WHERE ${EXCLUDED_SQL()} GROUP BY platform, account) x
        ON b.platform=x.platform AND b.account=x.account AND b.poll_at=x.mp
      WHERE ${EXCLUDED_SQL('b.platform')}
      ORDER BY b.platform, b.account
    `).all(...EXCLUDED_PLATFORMS, ...EXCLUDED_PLATFORMS);
  }

  expiring(days = 30) {
    const cutoff = Date.now() + days * 86400000;
    // 以「仍有剩余额度的到期积分包」为口径：先按平台+账号聚合最早到期时间与合计余额，
    // 再与最新余额快照关联；不再直接信任 balances.nearest_expiry_ms（会被已用光的包或无限额度包误触发）。
    const lots = this.db.prepare(`
      SELECT platform, account, MIN(expire_at_ms) AS nearest_expiry_ms, SUM(amount) AS amount
      FROM expire_lots
      WHERE expire_at_ms > ? AND expire_at_ms <= ? AND amount > 0
      GROUP BY platform, account
    `).all(Date.now(), cutoff);
    if (!lots.length) return [];
    const balances = this.latestBalances();
    const byKey = new Map(balances.map(b => [`${b.platform}\u0000${b.account}`, b]));
    return lots.filter(lot => !EXCLUDED_PLATFORMS.includes(lot.platform)).map(lot => {
      const bal = byKey.get(`${lot.platform}\u0000${lot.account}`);
      return {
        ...(bal || { platform: lot.platform, account: lot.account, balance: Number(lot.amount) || 0, status: 'ok' }),
        nearest_expiry_ms: lot.nearest_expiry_ms,
        expiring_amount: Number(lot.amount) || 0,
      };
    }).sort((a, b) => Number(a.nearest_expiry_ms) - Number(b.nearest_expiry_ms));
  }

  /** 指定天数内到期、且仍有剩余额度的积分包明细（按到期时间升序）。 */
  expiringLots(days = 7) {
    const now = Date.now();
    const cutoff = now + days * 86400000;
    return this.db.prepare(`
      SELECT platform, account, expire_at_ms, amount, label
      FROM expire_lots
      WHERE expire_at_ms > ? AND expire_at_ms <= ? AND amount > 0 AND ${EXCLUDED_SQL()}
      ORDER BY expire_at_ms ASC
    `).all(now, cutoff, ...EXCLUDED_PLATFORMS);
  }

  pollHistory(limit = 20) {
    return this.db.prepare('SELECT * FROM poll_log ORDER BY id DESC LIMIT ?').all(limit);
  }
}
