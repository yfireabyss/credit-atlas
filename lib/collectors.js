// 账号级并发采集器
// 每个 (平台, 账号) 一个独立任务，受全局并发上限约束；结果交给 SQLite writer。
// 只做采集，不做存储 —— 存储由 store.js 的批量 writer 负责（WAL 模式并发读、串行写）。
//
// 关键约束（均来自实测对账）：
//  1. 所有日期一律用 CST(UTC+8) 本地日，与平台返回的时间串口径一致；
//     早期版本用 toISOString() 得到 UTC 日期，导致 08:00 前的消耗被归到前一天。
//  2. 凭据池按账号去重（同一 userId 可能有多条旧 token）。
//  3. 分页失败必须重试并记录，不能静默 break —— 否则数据静默缺失。
//  4. 全局并发上限，避免把上游打出限流/连接重置。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const CST_OFFSET_MS = 8 * 3600 * 1000;

// ---------- 带超时的 fetch ----------
// 2026-12-17 修：原先 8 处 fetch 全都没有超时，只要上游一个请求挂住
// （上游接口偶发不响应时），pollOnce 就永久卡死，polling 标志再也不复位，
// 之后每轮 setInterval 都被 `if (polling) return` 跳过 —— 表现为采集静默停止、
// 容器仍 healthy。给每个请求加 AbortSignal.timeout，单请求最多 45 秒。
const FETCH_TIMEOUT_MS = Number(process.env.FETCH_TIMEOUT_MS || 45000);
const fetchT = (url, opts = {}) =>
  fetch(url, { ...opts, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });

// ---------- 账号名 → 完整手机号 ----------
// 上游只给脱敏昵称（152****3762 / 用户272356），这里按 T430 上
// dsh_credentials.auth_store 的权威映射换成完整手机号，方便对账。
const PHONE_MAP_FILE = process.env.PHONE_MAP_FILE || '/app/data/phone-map.json';
let phoneMap = null;

function loadPhoneMap() {
  if (phoneMap !== null) return phoneMap;
  phoneMap = {};
  try {
    const doc = JSON.parse(fs.readFileSync(PHONE_MAP_FILE, 'utf8'));
    for (const [platform, map] of Object.entries(doc || {})) {
      phoneMap[platform] = map || {};
    }
  } catch {
    phoneMap = {};
  }
  return phoneMap;
}

/**
 * 把平台侧账号名换成完整手机号。
 * 匹配顺序：完整账号名 → 昵称 → 昵称里的数字尾号（152****3762 尾 3762）。
 * 找不到就原样返回（不丢信息）。
 */
export function displayName(platform, rawName, accountId) {
  const name = String(rawName || '');
  const map = loadPhoneMap()[platform] || loadPhoneMap()[platform.toLowerCase()] || {};
  if (accountId && map[accountId]) return map[accountId];
  if (map[name]) return map[name];
  // 脱敏昵称：152****3762 → 用尾号 + 前缀去匹配
  const digits = name.replace(/[^0-9]/g, '');
  if (digits.length >= 3) {
    const tail = digits.slice(-4);
    const prefix = digits.slice(0, 3);
    for (const [k, phone] of Object.entries(map)) {
      const kd = String(k).replace(/[^0-9]/g, '');
      if (kd.length >= 7 && kd.slice(-4) === tail && kd.slice(0, 3) === prefix) return phone;
    }
    // 只按尾号匹配（Trae 的「用户272356」只有尾号）
    if (digits.length === 6) {
      for (const [k, phone] of Object.entries(map)) {
        const kd = String(k).replace(/[^0-9]/g, '');
        if (kd.length >= 7 && kd.slice(-4) === tail) return phone;
      }
    }
  }
  return name;
}
const MAX_CONCURRENCY = Number(process.env.MAX_CONCURRENCY || 6);

/** 统一的本地日期（CST）与小时键 */
function localParts(tsSeconds) {
  const d = new Date(tsSeconds * 1000 + CST_OFFSET_MS);
  return {
    date: d.toISOString().slice(0, 10),
    hour: d.getUTCHours(),
  };
}

/** 简易并发闸：限制同时在跑的任务数 */
async function withLimit(tasks, limit = MAX_CONCURRENCY) {
  const results = [];
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (idx < tasks.length) {
      const i = idx++;
      try { results[i] = await tasks[i](); }
      catch (e) { results[i] = { error: String(e) }; }
    }
  });
  await Promise.all(workers);
  return results;
}

/** 带指数退避的重试 */
async function retry(fn, { tries = 3, base = 400 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); }
    catch (e) {
      last = e;
      if (i < tries - 1) await sleep(base * (i + 1) * 2);
    }
  }
  throw last;
}

function traeHeaders(cred) {
  const requestId = randomUUID();
  const traceId = requestId.replaceAll('-', '').slice(0, 32);
  return {
    Authorization: `Cloud-IDE-JWT ${cred.accessToken}`,
    'X-Ide-Token': cred.accessToken,
    'x-plugin-channel': 'icube-ai',
    'User-Agent': 'Trae/0.1.51',
    'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
    'x-app-version-code': '0.1.51',
    'x-ide-version-code': '0.1.51',
    'x-custom-trace-id': traceId,
    'request-traffic-type': 'prod',
    'Content-Type': 'application/json',
    Origin: 'https://www.trae.cn',
    Referer: 'https://www.trae.cn/',
  };
}

function wbHeaders(d) {
  const base = (d.auth.domain || '').includes('.workbuddy.ai')
    ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
  return {
    base,
    headers: {
      Authorization: `Bearer ${d.auth.accessToken}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-User-Id': d.account?.uid || '',
      'X-Domain': d.auth.domain || '',
      'X-Client-Platform': 'web',
      'X-No-User-Id': '1',
      'X-No-Enterprise-Id': '1',
      'X-No-Department-Info': '1',
      Origin: base,
      Referer: `${base}/`,
      'User-Agent': 'WorkBuddy',
    },
  };
}

/**
 * 平台接口的 startTime/endTime 期望的是 CST(UTC+8) 本地时间串。
 * 早期版本误用 toISOString()（UTC），导致查询窗口整体前移 8 小时，
 * 每天下午的用量被漏掉。这里统一按 CST 输出。
 */
const p2 = ms => new Date(ms + CST_OFFSET_MS).toISOString().replace('T', ' ').slice(0, 19);

// ---------- MiniMax 额度包消耗快照（用于按日拆增量） ----------
// credit/details 只给「额度包的累计消耗」，没有逐笔消耗时间。
// 同一个包可能跨多天被消耗，所以不能把 consumed 直接当成「发放当日的消耗」。
// 做法：每轮轮询记下每个包的 consumed 累计值，下次轮询时算增量
//      delta = 本次累计 - 上次累计，delta 归属到本次轮询所在的日期。
// 轮询间隔 10 分钟，所以跨天的消耗最多有 10 分钟误差。
const LOT_SNAPSHOT_FILE = process.env.LOT_SNAPSHOT_FILE || '/app/data/lot-snapshot.json';
// 日基线：每天 00:00（CST）后第一轮采集时，记下每个额度包的累计消耗。
// 今日消耗 = 当前累计 − 日初基线。这个口径只依赖「每天至少采到一次」，
// 不依赖日内轮询是否连续（早先的「轮间差分」在中途重置快照时会整段漏记）。
const LOT_BASELINE_FILE = process.env.LOT_BASELINE_FILE || '/app/data/lot-baseline.json';

function todayCst() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

function readLotSnapshot() {
  try {
    return JSON.parse(fs.readFileSync(LOT_SNAPSHOT_FILE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeLotSnapshot(obj) {
  try {
    fs.mkdirSync(path.dirname(LOT_SNAPSHOT_FILE), { recursive: true });
    const tmp = LOT_SNAPSHOT_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, LOT_SNAPSHOT_FILE);
  } catch (e) { /* 快照失败不影响主流程 */ }
}

function readLotBaseline() {
  try {
    return JSON.parse(fs.readFileSync(LOT_BASELINE_FILE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeLotBaseline(obj) {
  try {
    fs.mkdirSync(path.dirname(LOT_BASELINE_FILE), { recursive: true });
    const tmp = LOT_BASELINE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, LOT_BASELINE_FILE);
  } catch (e) { /* 基线失败不影响主流程 */ }
}

// ---------- 单个 Trae 账号 ----------
async function collectTraeAccount(cred, days, emit, stats) {
  const now = Math.floor(Date.now() / 1000);
  const start = now - days * 86400;
  const rows = [];
  let page = 1, total = 0, pages = 0;
  while (page <= 60) {
    let payload;
    try {
      payload = await retry(async () => {
        const r = await fetchT(`${cred.host}/trae/api/v1/pay/query_user_usage_group_by_session`, {
          method: 'POST', headers: traeHeaders(cred),
          body: JSON.stringify({ start_time: start, end_time: now, page_size: 50, page_num: page, usage_type: [7] }),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
    } catch (e) {
      stats.errors.push(`Trae/${cred.accountName} p${page}: ${String(e).slice(0, 80)}`);
      break;                 // 重试仍失败才放弃，并记录
    }
    const batch = payload?.user_usage_group_by_sessions ?? [];
    if (!batch.length) break;
    pages++;
    for (const row of batch) {
      const ts = row.usage_time ?? 0;
      const lp = localParts(ts);
      const ex = row.extra_info ?? {};
      rows.push({
        platform: 'Trae', account: displayName('trae', cred.accountName, cred.userId), accountId: cred.userId,
        ts, date: lp.date, hour: lp.hour,
        credit: Number(row.credits_float ?? row.amount_float ?? 0),
        model: row.model_name || '', session: row.session_id || '',
        // 提问摘要：用来定位「是哪个对话在消费」（平台侧字段）
        prompt: String(row.user_input_preview || '').slice(0, 120),
        costMoney: Number(row.cost_money_float ?? 0),
        cacheRead: Number(ex.cache_read_token ?? 0), cacheWrite: Number(ex.cache_write_token ?? 0),
        inputTokens: Number(ex.input_token ?? 0), outputTokens: Number(ex.output_token ?? 0),
      });
    }
    total += batch.length;
    if (total >= (payload.total ?? 0)) break;
    page++;
  }
  emit(rows);
  stats.pages += pages;
  return rows.length;
}

// ---------- 单个 WorkBuddy 账号 ----------
async function collectWbAccount(d, days, emit, stats) {
  const { base, headers } = wbHeaders(d);
  const now = Date.now();
  const rows = [];
  const PS = 500;
  let pageNum = 1, totalPages = 1, pages = 0;
  while (pageNum <= Math.min(totalPages, 40)) {
    let payload;
    try {
      payload = await retry(async () => {
        const r = await fetchT(`${base}/billing/meter/get-user-request-usage`, {
          method: 'POST', headers,
          body: JSON.stringify({
            startTime: p2(now - days * 86400000), endTime: p2(now),
            pageNum, pageSize: PS, type: 'day',
          }),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
    } catch (e) {
      stats.errors.push(`WorkBuddy/${d.account?.nickname} p${pageNum}: ${String(e).slice(0, 80)}`);
      break;
    }
    const batch = payload?.data?.data ?? [];
    if (payload?.data?.total) totalPages = Math.ceil(payload.data.total / PS);
    if (!batch.length) break;
    pages++;
    for (const row of batch) {
      const dt = String(row.requestTime || '');          // 平台返回的就是 CST 本地时间
      const lp = localParts(Date.parse(dt.replace(' ', 'T') + '+08:00') / 1000 || 0);
      rows.push({
        platform: 'WorkBuddy', account: displayName('workbuddy', d.account?.nickname || '', d.account?.uid), accountId: d.account?.uid || '',
        ts: Date.parse(dt.replace(' ', 'T') + '+08:00') / 1000 || 0,
        date: lp.date, hour: lp.hour,
        credit: Number(row.credit ?? 0),
        model: row.model || '', session: row.requestId || '',
        client: row.client || '',
        // 提问摘要：WorkBuddy 的 inputTrunc 就是透传过来的用户提问
        prompt: String(row.inputTrunc || row.input || '').slice(0, 120),
      });
    }
    pageNum++;
  }
  emit(rows);
  stats.pages += pages;
  return rows.length;
}

// ---------- MiniMax 单账号（免费积分账本，排除 token plan 订阅账号） ----------
async function collectMiniMaxAccount(acct, emit, stats, lotSnap, baselineLots) {
  const token = acct.credential?.accessToken;
  if (!token) return 0;
  try {
    const mr = await retry(async () => {
      const r = await fetchT('https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info', {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}',
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
    // 注意：token plan 账号（订阅）同样有 credit/details 额度包账本，
    // 必须继续采集——否则 MiniMax 的消耗永远是 0。
    // token plan 只是没有 op_credit_summary 那种「自由积分余额」，那是余额采集的事。
    const isTokenPlan = mr.has_token_plan === true ||
      (mr.subscription_type && mr.subscription_type !== 'none');
    if (isTokenPlan) {
      stats.skipped.push(`MiniMax/${acct.label}: token plan（仍采集额度包账本）`);
    }
  } catch (e) {
    stats.errors.push(`MiniMax/${acct.label} membership: ${String(e).slice(0, 80)}`);
    return 0;
  }
  const rows = [];
  let page = 1, total = Infinity;
  while (page <= 20 && rows.length < total) {
    let doc;
    try {
      doc = await retry(async () => {
        const r = await fetchT(`https://agent.minimax.cn/minimax-cloud/api/v1/credit/details?page_number=${page}&page_size=100`, {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
    } catch (e) {
      stats.errors.push(`MiniMax/${acct.label} details p${page}: ${String(e).slice(0, 80)}`);
      break;
    }
    const batch = Array.isArray(doc.details) ? doc.details : [];
    // 账号级汇总：官方只给「额度包级」的累计消耗，跨天归属要用日基线，
    // 所以这里按账号汇总（总发放 / 总剩余 / 总累计），与官方余额口径一致。
    let accGranted = 0, accRemaining = 0, accConsumed = 0;
    let newestExpire = 0;
    for (const e of batch) {
      const g = Number(e.granted_amount ?? 0);
      const r = Number(e.remaining_amount ?? 0);
      const c = Number(e.consumed_amount ?? 0);
      accGranted += g; accRemaining += r; accConsumed += c;
      const exp = Number(e.expire_at_ms ?? 0);
      if (exp > newestExpire) newestExpire = exp;
    }
    const label = acct.label || 'MiniMax';
    // MiniMax 的「按时间分摊的消耗」不在这里写：
    // 官方只给额度包级的累计消耗，采集轮只能看到「当前累计」，
    // 写出来会整段记到采集时刻、且无法回溯当天早些时候。
    // 真正的时间分摊由 store.deriveMiniMaxDeltas() 用 balances 的
    // 相邻两轮余额差分推导（期间消耗 = 期初余额 − 期末余额 + 期间发放）。
    // 这里只维护快照，供轮间差分与日基线使用。
    lotSnap[label] = { consumed: accConsumed, granted: accGranted, remaining: accRemaining };
    if (typeof doc.total_count === 'number') total = doc.total_count;
    if (batch.length < 100) break;
    page++;
  }
  emit(rows);
  return rows.length;
}

// ---------- 余额采集（直连平台官方接口） ----------
async function collectWbBalances(cfg, out, stats, lots, grantedLots) {
  const files = fs.readdirSync(cfg.wbVault).filter(f => f.endsWith('.json'));
  await withLimit(files.map(f => async () => {
    const d = JSON.parse(fs.readFileSync(`${cfg.wbVault}/${f}`, 'utf8'));
    const { base, headers } = wbHeaders(d);
    try {
      const now = Date.now();
      const r = await retry(async () => {
        const rr = await fetchT(`${base}/v2/billing/meter/get-user-resource`, {
          method: 'POST', headers,
          body: JSON.stringify({
            PageNumber: 1, PageSize: 100, ProductCode: 'p_tcaca', Status: [0, 3],
            PackageEndTimeRangeBegin: p2(now),
            PackageEndTimeRangeEnd: p2(now + 365 * 86400000),
          }),
        });
        if (!rr.ok) throw new Error(`HTTP ${rr.status}`);
        return rr.json();
      });
      const data = r?.data?.Response?.Data ?? r?.data?.Data ?? {};
      const accts = Array.isArray(data.Accounts) ? data.Accounts : [];
      let total = 0, nearest = null;
      for (const a of accts) {
        // 年付套餐包的 CapacitySize 是 12 个月总额（如 48000 = 4000×12），
        // 而 CycleCapacitySize 才是本周期真正放行的可用额度。
        // 余额/到期/发放一律按「当前周期」口径，和客户端「可用积分」一致。
        const capSize = Number(a.CapacitySizePrecise ?? a.CapacitySize ?? 0);
        const cycSize = Number(a.CycleCapacitySizePrecise ?? a.CycleCapacitySize ?? 0);
        const isPeriodic = cycSize > 0 && cycSize < capSize;
        const remain = isPeriodic
          ? Number(a.CycleCapacityRemainPrecise ?? a.CycleCapacityRemain ?? 0)
          : Number(a.CapacityRemainPrecise ?? a.CycleCapacityRemain ?? a.CapacityRemain ?? a.CycleCapacityRemain ?? 0);
        // 到期：周期包用 CycleEndTime（本月可用额度的到期日），其余用扣减结束时间戳
        let exp = isPeriodic ? 0 : Number(a.DeductionEndTime ?? 0);
        if (!exp) {
          const t = Date.parse((a.CycleEndTime || '').replace(' ', 'T') + '+08:00');
          if (!Number.isNaN(t)) exp = t;
        }
        // 额度包身份：平台给的 AccountId 唯一且稳定（改包名、CreateTime 漂移都不影响）
        const lotId = String(a.AccountId ?? a.ResourceId ?? a.DealName ?? '');
        const label = a.PackageName || a.DealName || '积分包';
        const used = isPeriodic
          ? Number(a.CycleCapacityUsedPrecise ?? a.CycleCapacityUsed ?? 0)
          : Number(a.CapacityUsedPrecise ?? a.CapacityUsed ?? 0);
        const size = isPeriodic ? cycSize : capSize;
        // 发放记录要收「全部包」，包括已经用光（remain=0）的：
        // 只记 remain>0 会漏掉当天发放后几分钟内被用完的包，
        // 于是「当日获取」随消费速度漂移（昨天记 800.81、今天记 900，
        // 实际两天的真实发放都是 8×100 签到 + 官方活动赠包）。
        if (lotId) {
          grantedLots.push({ platform: 'WorkBuddy',
            account: displayName('workbuddy', d.account?.nickname || f.replace('.json', ''), d.account?.uid),
            lotId, grantedAtMs: Number(a.CreateTime ?? 0),
            granted: size > 0 ? size : remain + used, label });
        }
        // 余额只算还没用光的包；到期提醒同理（用光的不用再提醒）
        if (remain <= 0) continue;
        total += remain;
        if (exp && (nearest === null || exp < nearest)) nearest = exp;
        lots.push({ platform: 'WorkBuddy', account: displayName('workbuddy', d.account?.nickname || f.replace('.json', ''), d.account?.uid),
          grantedAtMs: Number(a.CreateTime ?? 0),
          expireAtMs: exp, amount: remain, label });
      }
      out.push({ platform: 'WorkBuddy', account: displayName('workbuddy', d.account?.nickname || f.replace('.json', ''), d.account?.uid),
        accountId: d.account?.uid || '', balance: total, nearestExpiryMs: nearest, status: 'ok' });
    } catch (e) {
      stats.errors.push(`WB余额/${d.account?.nickname}: ${String(e).slice(0, 60)}`);
    }
  }));
}

/**
 * Trae 账号最近到期时间：只统计仍有剩余额度的额度包（remain > 0）。
 * 已用光的包、或 limit 为 null 的无限包不计入，否则账号会被误报为「即将到期」。
 */
export function nearestTraeRemainingExpiry(packs) {
  let nearest = null;
  for (const p of Array.isArray(packs) ? packs : []) {
    const ebi = p?.entitlement_base_info || {};
    const end = Number(p?.expire_time ?? ebi.end_time ?? 0) * 1000;
    const limit = Number((ebi.quota || {}).credits_limit);
    const used = Number((p?.usage || {}).credits_amount ?? 0);
    const remain = Number.isFinite(limit) ? Math.max(0, limit - used) : 0;
    if (remain <= 0 || !end) continue;
    if (nearest === null || end < nearest) nearest = end;
  }
  return nearest;
}

async function collectTraeBalances(cfg, out, stats, lots, grantedLots) {
  const creds = dedupeTrae(JSON.parse(fs.readFileSync(cfg.traePool, 'utf8')).credentials || []);
  await withLimit(creds.map(cred => async () => {
    try {
      const r = await retry(async () => {
        const rr = await fetchT(`${cred.host}/trae/api/v2/pay/web_user_ent_usage`, {
          method: 'POST', headers: traeHeaders(cred), body: JSON.stringify({ require_usage: true }),
        });
        if (!rr.ok) throw new Error(`HTTP ${rr.status}`);
        return rr.json();
      });
      for (const p of r.user_entitlement_pack_list || []) {
        const ebi = p.entitlement_base_info || {};
        const end = Number(p.expire_time ?? ebi.end_time ?? 0) * 1000;
        // limit - 已消耗 = 剩余；limit 为 null 表示无限额度包，不计入到期积分数
        const limit = Number((ebi.quota || {}).credits_limit);
        const used = Number((p.usage || {}).credits_amount ?? 0);
        const remain = Number.isFinite(limit) ? Math.max(0, limit - used) : 0;
        const label = `${p.group_name || ''} ${p.display_desc || ''}`.trim() || '积分包';
        const acct = displayName('trae', cred.accountName, cred.userId);
        // 发放记录收「全部包」（含已用光的）：否则当天发完几分钟就用光的签到包
        // 会漏记，「当日获取」随消费速度忽大忽小（昨天 800.81、今天 900）。
        // 包身份用平台的 entitlement_id（改包名不影响）。
        const lotId = String(ebi.entitlement_id ?? p.source_id ?? '');
        if (lotId && Number.isFinite(limit) && limit > 0) {
          grantedLots.push({ platform: 'Trae', account: acct, lotId,
            grantedAtMs: Number(ebi.start_time ?? 0) * 1000, granted: limit, label });
        }
        if (!end) continue;
        if (remain <= 0) continue;
        lots.push({ platform: 'Trae', account: acct,
          grantedAtMs: Number(ebi.start_time ?? 0) * 1000,
          expireAtMs: end,
          amount: remain, label });
      }
      out.push({ platform: 'Trae', account: displayName('trae', cred.accountName, cred.userId), accountId: cred.userId,
        balance: Number(r.total_balance ?? 0), nearestExpiryMs: nearestTraeRemainingExpiry(r.user_entitlement_pack_list || []), status: 'ok' });
    } catch (e) {
      stats.errors.push(`Trae余额/${cred.accountName}: ${String(e).slice(0, 60)}`);
    }
  }));
}

async function collectMmBalances(cfg, out, stats, lots, grantedLots) {
  let accts = [];
  try {
    // 跟踪范围（用户决定，2026-12-12）：只跟号池里的 mcode-public 积分账号，
    // 纯 API-Key 账号不记录、不纳入本系统（它只作 WorkBuddy 账号用）。
    const pool = JSON.parse(fs.readFileSync(cfg.mmPool || cfg.mmAuth, 'utf8'));
    accts = Array.isArray(pool.accounts) ? pool.accounts : [pool];
  } catch { return; }
  await withLimit(accts.map(a => async () => {
    const token = a.credential?.accessToken;
    if (!token) return;
    // 账本逐笔额度：剩余 + 到期
    try {
      const lr = await retry(async () => {
        const rr = await fetchT('https://agent.minimax.cn/minimax-cloud/api/v1/credit/details?page_number=1&page_size=100', {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!rr.ok) throw new Error(`HTTP ${rr.status}`);
        return rr.json();
      });
      let mmRemain = 0, mmExpire = 0;
      for (const e of lr.details || []) {
        const remain = Number(e.remaining_amount ?? 0);
        const granted = Number(e.granted_amount ?? 0);
        const grantedMs = Number(e.granted_at_ms ?? 0);
        const exp = Number(e.expire_at_ms ?? 0);
        const acct = a.label || 'MiniMax';
        // 发放记录收全部额度包（含已用光的）：签到额度往往当天就用完，
        // 只记 remain>0 会漏记。身份用「发放时间+类型」（官方无独立 ID）。
        const lotId = `mm:${grantedMs}:${e.credit_type ?? 0}`;
        if (granted > 0) {
          grantedLots.push({ platform: 'MiniMax', account: acct, lotId,
            grantedAtMs: grantedMs, granted, label: '签到额度' });
        }
        if (remain <= 0) continue;
        mmRemain += remain;
        if (exp && (mmExpire === 0 || exp < mmExpire)) mmExpire = exp;
        lots.push({ platform: 'MiniMax', account: acct,
          grantedAtMs: grantedMs,
          expireAtMs: exp, amount: remain, label: '签到额度' });
      }
      // token plan 账号没有 op_credit_summary（自由积分余额），
      // 但额度包的剩余之和就是它的可用额度，用它当余额。
      if (mmRemain > 0) {
        out.push({ platform: 'MiniMax', account: a.label || 'MiniMax', accountId: a.id || '',
          balance: mmRemain, nearestExpiryMs: mmExpire, status: 'token-plan' });
      }
    } catch (e) {
      stats.errors.push(`MM到期/${a.label}: ${String(e).slice(0, 60)}`);
    }
    try {
      const r = await retry(async () => {
        const rr = await fetchT('https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info', {
          method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}',
        });
        if (!rr.ok) throw new Error(`HTTP ${rr.status}`);
        return rr.json();
      });
      if (r.has_token_plan === true || (r.subscription_type && r.subscription_type !== 'none')) return;
      const cr = r.op_credit_summary || {};
      out.push({ platform: 'MiniMax', account: a.label || 'MiniMax', accountId: a.id || '',
        balance: Number(cr.free_remaining_amount ?? 0) + Number(cr.purchased_remaining_amount ?? 0),
        nearestExpiryMs: 0, status: 'free-credits' });
    } catch (e) {
      stats.errors.push(`MM余额/${a.label}: ${String(e).slice(0, 60)}`);
    }
  }));
}

function dedupeTrae(creds) {
  const byId = new Map();
  for (const c of creds) {
    const key = String(c.userId ?? c.accountName ?? c.accessToken);
    const prev = byId.get(key);
    if (!prev) { byId.set(key, c); continue; }
    const a = Number(c.expiresAtMs ?? 0), b = Number(prev.expiresAtMs ?? 0);
    if (a > b) byId.set(key, c);
  }
  const out = [...byId.values()];
  if (out.length !== creds.length) {
    console.log(`[trae] 凭据去重: ${creds.length} → ${out.length}`);
  }
  return out;
}

// ---------- MiniMax 真实调用次数（来自 session-map 的 DSH 会话统计） ----------
const SESSION_MAP_FILE = process.env.SESSION_MAP_FILE || '/app/data/session-map.json';

/**
 * 从 session-map.json 的 __MiniMaxCalls 段读取「每日真实调用次数」，
 * 写成 usage 行（credit=0，calls=N），这样 MiniMax 的调用次数不再恒为 0。
 * session 键固定为 dsh-mm-calls-<日期>，重复轮询覆盖同一行，不会翻倍。
 * @param emit - 行发射回调
 * @returns 写入的总调用次数
 */
function collectMiniMaxCalls(emit) {
  let map;
  try {
    map = JSON.parse(fs.readFileSync(SESSION_MAP_FILE, 'utf8'));
  } catch {
    return 0;
  }
  const seg = (map && map.__MiniMaxCalls) || null;
  const byDay = (seg && seg.byDay) || {};
  const entries = Object.entries(byDay);
  if (!entries.length) return 0;
  const rows = [];
  let total = 0;
  for (const [day, n] of entries) {
    const calls = Number(n) || 0;
    if (calls <= 0) continue;
    total += calls;
    const ts = Date.parse(`${day}T12:00:00+08:00`) / 1000;
    rows.push({
      platform: 'MiniMax', account: 'DSH会话调用统计', accountId: '',
      ts, date: day, hour: 12,
      credit: 0, model: '', session: `dsh-mm-calls-${day}`,
      calls,
      client: 'DSH', prompt: '', granted: 0, remaining: 0, expireAtMs: 0,
    });
  }
  if (rows.length) emit(rows);
  return total;
}

// ---------- 并发总入口 ----------
export async function collectAll(cfg, emitRows, emitBalances) {
  const started = Date.now();
  const counts = { Trae: 0, WorkBuddy: 0, MiniMax: 0, balances: 0 };
  const stats = { errors: [], skipped: [], pages: 0 };

  const tasks = [];
  const lotSnap = readLotSnapshot();
  // 日基线：跨天时重建。基线 = 昨天最后一轮记录到的各包累计消耗；
  // 今天第一次采集时用它作为起点，今天的消耗 = 当前累计 − 基线。
  const today = todayCst();
  const baseline = readLotBaseline();
  let baselineDate = baseline.date;
  let baselineLots = baseline.lots || {};
  if (baselineDate !== today) {
    baselineDate = today;
    baselineLots = { ...lotSnap };
    writeLotBaseline({ date: today, lots: baselineLots });
  }
  const traeCreds = dedupeTrae(JSON.parse(fs.readFileSync(cfg.traePool, 'utf8')).credentials || []);
  for (const c of traeCreds) {
    tasks.push(() => collectTraeAccount(c, cfg.days || 30, emitRows, stats).then(n => { counts.Trae += n; }));
  }
  const files = fs.readdirSync(cfg.wbVault).filter(f => f.endsWith('.json'));
  for (const f of files) {
    const d = JSON.parse(fs.readFileSync(`${cfg.wbVault}/${f}`, 'utf8'));
    tasks.push(() => collectWbAccount(d, cfg.days || 30, emitRows, stats).then(n => { counts.WorkBuddy += n; }));
  }
  // MiniMax 账号池（额度包账本：官方只给累计消耗，轮间差分推导按日消耗）
  try {
    const mmPool = JSON.parse(fs.readFileSync(cfg.mmPool || cfg.mmAuth, 'utf8'));
    const mmAccts = Array.isArray(mmPool.accounts) ? mmPool.accounts : [mmPool];
    for (const a of mmAccts) {
      if (!a?.credential?.accessToken) continue;
      tasks.push(() => collectMiniMaxAccount(a, emitRows, stats, lotSnap, baselineLots).then(n => { counts.MiniMax += n; }));
    }
  } catch (e) { stats.errors.push(`MiniMax池: ${String(e).slice(0, 60)}`); }
  await withLimit(tasks);
  writeLotSnapshot(lotSnap);
  // MiniMax 真实调用次数（来自 session-map 的 DSH 会话统计）
  counts.MiniMaxCalls = collectMiniMaxCalls(emitRows);

  // 余额（独立并发闸，避免与明细采集叠加打爆上游）
  const balances = [];
  const lots = [];
  const grantedLots = [];
  await Promise.all([
    collectWbBalances(cfg, balances, stats, lots, grantedLots),
    collectTraeBalances(cfg, balances, stats, lots, grantedLots),
    collectMmBalances(cfg, balances, stats, lots, grantedLots),
  ]);
  counts.balances = balances.length;
  counts.expireLots = lots.length;
  counts.grantedLots = grantedLots.length;
  emitBalances(balances, lots, grantedLots);

  return { counts, elapsedMs: Date.now() - started, stats };
}

/** 单账号积分消耗明细拉取：WorkBuddy 或 Trae，直接返回 rows（用于新增账号/重新授权后自动补数据）。 */
export async function collectAccountUsage({ platform, accountId, accountName, days = 30 } = {}) {
  const stats = { errors: [], skipped: [], pages: 0 };
  const rows = [];
  const emit = (r) => rows.push(...r);
  if (String(platform).toLowerCase() === 'trae' || String(platform) === 'Trae') {
    const pool = JSON.parse(fs.readFileSync(process.env.TRAE_POOL || '/app/credentials/.trae-auth.cn.json', 'utf8'));
    const cred = (pool.credentials || []).find(c => String(c.userId) === String(accountId) || c.accountName === accountName);
    if (!cred) return { ok: false, error: '找不到 Trae 凭据', rows: [], stats };
    await collectTraeAccount(cred, days, emit, stats);
    return { ok: true, rows, stats };
  }
  const dir = process.env.WB_VAULT || '/app/credentials/workbuddy-vault/cn';
  let doc = null;
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
    try {
      const d = JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8'));
      if (!d?.account?.uid) continue;
      if (String(d.account.uid) === String(accountId) || d.account.nickname === accountName) { doc = d; break; }
      if (!doc) doc = d;
    } catch { /* 跳过损坏文件 */ }
  }
  if (!doc) return { ok: false, error: '找不到 WorkBuddy 凭据', rows: [], stats };
  await collectWbAccount(doc, days, emit, stats);
  return { ok: true, rows, stats };
}
