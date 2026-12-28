#!/usr/bin/env node
// 用平台官方接口重建 granted_lots（发放历史真值）。
//
// 为什么需要：
//   1) 旧采集只记 remain>0 的包 → 当天发放后很快用光的包永远漏记，
//      「当日获取」随消费速度漂移（昨天记 800.81、今天记 900，真值都是 900）；
//   2) 旧主键含包名/时间 → 平台改包名或 CreateTime 漂移会重复记账；
//   3) 旧数据只有采集器上线后的部分 → 平台接口能给出完整历史，这里补齐。
//
// 做法：清空 granted_lots → 逐账号拉全部包 → 按平台唯一 ID 写入。
// 用法: node backfill_granted.mjs [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

const DATA = process.env.DATA_DIR || '/app/data';
const CRED = process.env.CRED_DIR || '/app/credentials';
const DRY = process.argv.includes('--dry');

const phoneMap = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, 'phone-map.json'), 'utf8')); } catch { return {}; }
})();
function displayName(platform, nick, uid) {
  const m = (phoneMap[platform] || {})[nick] || (phoneMap[platform] || {})[uid];
  return m || nick || uid || 'unknown';
}
const CST = 8 * 3600;
const rows = [];

// ---------- WorkBuddy 发放记录回填 ----------
function wbHeaders(d) {
  const base = (d.auth.domain || '').includes('.workbuddy.ai')
    ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
  return { base, headers: {
    Authorization: `Bearer ${d.auth.accessToken}`,
    Accept: 'application/json', 'Content-Type': 'application/json',
    'X-User-Id': d.account?.uid || '', 'X-Domain': d.auth.domain || '',
    'X-Client-Platform': 'web', 'X-No-User-Id': '1',
    'X-No-Enterprise-Id': '1', 'X-No-Department-Info': '1',
    Origin: base, Referer: `${base}/`, 'User-Agent': 'WorkBuddy' } };
}
async function backfillWorkBuddy() {
  const dir = path.join(CRED, 'workbuddy-vault/cn');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
  for (const f of files) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const { base, headers } = wbHeaders(d);
    const acct = displayName('workbuddy', d.account?.nickname || f.replace('.json', ''), d.account?.uid);
    try {
      // 不加时间/状态过滤：平台会给全部历史包
      const rr = await fetch(`${base}/v2/billing/meter/get-user-resource`, {
        method: 'POST', headers,
        body: JSON.stringify({ PageNumber: 1, PageSize: 200, ProductCode: 'p_tcaca' }),
      });
      const j = await rr.json();
      const data = j?.data?.Response?.Data ?? j?.data?.Data ?? {};
      const accts = Array.isArray(data.Accounts) ? data.Accounts : [];
      let n = 0;
      for (const a of accts) {
        const lotId = String(a.AccountId ?? a.ResourceId ?? a.DealName ?? '');
        const size = Number(a.CapacitySizePrecise ?? a.CapacitySize ?? 0);
        if (!lotId || !(size > 0)) continue;
        rows.push(['WorkBuddy', acct, lotId, Number(a.CreateTime ?? 0), size,
          a.PackageName || a.DealName || '积分包']);
        n++;
      }
      console.log(`  WB ${acct}: ${accts.length} 包 → 记 ${n} 条`);
    } catch (e) {
      console.log(`  WB ${acct}: 失败 ${String(e).slice(0, 60)}`);
    }
  }
}

// ---------- Trae 发放记录回填 ----------
function traeHeaders(cred) {
  const rid = randomUUID();
  return {
    Authorization: `Cloud-IDE-JWT ${cred.accessToken}`,
    'X-Ide-Token': cred.accessToken,
    'x-plugin-channel': 'icube-ai',
    'User-Agent': 'Trae/0.1.51',
    'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
    'x-app-version-code': '0.1.51',
    'x-ide-version-code': '0.1.51',
    'x-custom-trace-id': rid.replaceAll('-', '').slice(0, 32),
    'request-traffic-type': 'prod',
    'Content-Type': 'application/json',
    Origin: 'https://www.trae.cn',
    Referer: 'https://www.trae.cn/',
  };
}
function dedupeTrae(creds) {
  const byId = new Map();
  for (const c of creds) {
    const key = String(c.userId ?? c.accountName ?? c.accessToken);
    const prev = byId.get(key);
    if (!prev) { byId.set(key, c); continue; }
    if (Number(c.expiresAtMs ?? 0) > Number(prev.expiresAtMs ?? 0)) byId.set(key, c);
  }
  return [...byId.values()];
}
async function backfillTrae() {
  const pool = JSON.parse(fs.readFileSync(path.join(CRED, '.trae-auth.cn.json'), 'utf8'));
  for (const cred of dedupeTrae(pool.credentials || [])) {
    const acct = displayName('trae', cred.accountName, cred.userId);
    try {
      const rr = await fetch(`${cred.host}/trae/api/v2/pay/web_user_ent_usage`, {
        method: 'POST', headers: traeHeaders(cred), body: JSON.stringify({ require_usage: true }),
      });
      const j = await rr.json();
      const packs = j.user_entitlement_pack_list || [];
      let n = 0;
      for (const p of packs) {
        const ebi = p.entitlement_base_info || {};
        const limit = Number((ebi.quota || {}).credits_limit);
        const lotId = String(ebi.entitlement_id ?? p.source_id ?? '');
        if (!lotId || !(limit > 0)) continue;
        rows.push(['Trae', acct, lotId, Number(ebi.start_time ?? 0) * 1000, limit,
          `${p.group_name || ''} ${p.display_desc || ''}`.trim() || '积分包']);
        n++;
      }
      console.log(`  Trae ${acct}: ${packs.length} 包 → 记 ${n} 条`);
    } catch (e) {
      console.log(`  Trae ${acct}: 失败 ${String(e).slice(0, 60)}`);
    }
  }
}

// ---------- MiniMax 发放记录回填（历史脚本，平台支持已移除） ----------
// 跟踪范围（用户决定，2026-12-12）：只跟号池里的 mcode-public 积分账号；
// 纯 API-Key 账号不记录、不纳入本系统。
async function backfillMiniMax() {
  const pool = JSON.parse(fs.readFileSync(path.join(CRED, '.minimax-code-pool.json'), 'utf8'));
  for (const a of (pool.accounts || [])) {
    const token = a.credential?.accessToken;
    if (!token) continue;
    const acct = a.label || 'MiniMax';
    try {
      let page = 1, total = Infinity, n = 0;
      while (page <= 20 && n < total) {
        const rr = await fetch(
          `https://agent.minimax.cn/minimax-cloud/api/v1/credit/details?page_number=${page}&page_size=100`,
          { headers: { authorization: `Bearer ${token}` } });
        if (!rr.ok) throw new Error(`HTTP ${rr.status}`);
        const doc = await rr.json();
        const det = Array.isArray(doc.details) ? doc.details : [];
        for (const e of det) {
          const granted = Number(e.granted_amount ?? 0);
          const ms = Number(e.granted_at_ms ?? 0);
          if (!(granted > 0)) continue;
          rows.push(['MiniMax', acct, `mm:${ms}:${e.credit_type ?? 0}`, ms, granted, '签到额度']);
          n++;
        }
        if (typeof doc.total_count === 'number') total = doc.total_count;
        if (det.length < 100) break;
        page++;
      }
      console.log(`  MiniMax ${acct}: 记 ${n} 条`);
    } catch (e) {
      console.log(`  MiniMax ${acct}: 失败 ${String(e).slice(0, 60)}`);
    }
  }
}

(async () => {
  console.log('拉取平台发放真值…');
  await backfillWorkBuddy();
  await backfillTrae();
  await backfillMiniMax();
  console.log(`\n合计 ${rows.length} 条`);
  // 每天汇总预览
  const byDay = new Map();
  for (const r of rows) {
    const d = new Date(r[3] + CST * 1000).toISOString().slice(0, 10);
    const k = d + '|' + r[0];
    byDay.set(k, (byDay.get(k) || 0) + r[4]);
  }
  const days = [...byDay.entries()].filter(([k]) => k >= '2026-12-09').sort();
  console.log('近几日汇总:');
  for (const [k, v] of days) console.log(`  ${k}: ${Math.round(v * 100) / 100}`);
  if (DRY) { console.log('dry-run，未写库'); return; }

  const db = new DatabaseSync(path.join(DATA, 'usage.sqlite'));
  const now = new Date().toISOString();
  db.exec(`CREATE TABLE IF NOT EXISTS granted_lots (
    platform TEXT, account TEXT, lot_id TEXT, granted_at_ms INTEGER, granted REAL, label TEXT,
    poll_at TEXT NOT NULL, PRIMARY KEY(platform, account, lot_id))`);
  // 先清掉旧的占位行（主键迁移时用「时间+包名」造的），否则和平台真值重复计数
  const legacy = db.prepare("SELECT COUNT(*) AS n FROM granted_lots WHERE lot_id LIKE 'legacy:%'").get();
  db.exec("DELETE FROM granted_lots WHERE lot_id LIKE 'legacy:%'");
  const ins = db.prepare(`INSERT OR REPLACE INTO granted_lots
    (platform, account, lot_id, granted_at_ms, granted, label, poll_at) VALUES (?,?,?,?,?,?,?)`);
  db.exec('BEGIN');
  try {
    for (const r of rows) ins.run(r[0], r[1], r[2], r[3], r[4], r[5], now);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const total = db.prepare('SELECT COUNT(*) AS n, ROUND(SUM(granted),2) AS s FROM granted_lots').get();
  console.log(`\n清理 legacy 占位行 ${legacy.n} 条；已写入平台真值 ${rows.length} 条`);
  console.log(`granted_lots 现有：${total.n} 条，合计 ${total.s} 分`);
  db.close();
})();
