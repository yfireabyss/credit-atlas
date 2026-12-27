const { DatabaseSync } = require('node:sqlite');
const d = new DatabaseSync('/app/data/usage.sqlite');
for (const plat of ['WorkBuddy', 'Trae', 'MiniMax']) {
  console.log(`--- ${plat} 按日期 ---`);
  for (const r of d.prepare('SELECT date, COUNT(*) n, ROUND(SUM(credit),4) c FROM usage WHERE platform=? GROUP BY date ORDER BY date').all(plat))
    console.log(' ', r.date, String(r.n).padStart(6), '行', r.c);
}
console.log('--- 今日按小时（验证 CST 口径）---');
for (const r of d.prepare("SELECT platform, hour, COUNT(*) n, ROUND(SUM(credit),4) c FROM usage WHERE date='2026-12-09' GROUP BY platform, hour ORDER BY platform, hour").all())
  console.log(' ', r.platform, String(r.hour).padStart(2, '0'), '时', r.n, '行', r.c);
console.log('--- poll_log ---');
for (const p of d.prepare('SELECT * FROM poll_log ORDER BY id DESC LIMIT 5').all())
  console.log(' ', p.started_at, p.elapsed_ms + 'ms', 'trae', p.trae_rows, 'wb', p.wb_rows, 'mm', p.mm_rows);
