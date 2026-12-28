// Web 管理界面（移动端优先）
// 首页 = 今日看板；其余为可折叠的功能区。
export function uiHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,maximum-scale=1">
<meta name="theme-color" content="#0b1220">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="format-detection" content="telephone=no">
<title>积分查询控制台</title>
<style>
:root{
  --bg:#0b1220; --card:#16233a; --card2:#1e2d47; --line:#2b3d5c;
  --fg:#e6edf7; --dim:#93a4bf; --acc:#4f8cff; --acc2:#3b6fd4;
  --ok:#34d399; --warn:#fbbf24; --bad:#f87171; --r:14px;
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{-webkit-text-size-adjust:100%}
html,body{margin:0;padding:0;background:var(--bg);color:var(--fg);
  font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;font-size:15px}
body{padding-bottom:calc(env(safe-area-inset-bottom) + 20px)}
button,input,select{font-family:inherit}

/* ---------- 顶栏：两行，永不竖排 ---------- */
header{position:sticky;top:0;z-index:20;background:rgba(22,35,58,.96);
  backdrop-filter:blur(12px);border-bottom:1px solid var(--line);
  padding:calc(env(safe-area-inset-top) + 10px) 14px 10px}
.hrow{display:flex;align-items:center;gap:10px}
.hrow+.hrow{margin-top:9px}
header h1{font-size:17px;font-weight:650;margin:0;flex:1 1 auto;min-width:0;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:.2px}
.ptag{display:inline-flex;align-items:center;padding:1px 7px;border:1px solid transparent;border-radius:999px;font-size:11px;font-weight:600;line-height:18px;white-space:nowrap;vertical-align:middle}
.pill{font-size:11.5px;padding:5px 10px;border-radius:999px;background:var(--card2);
  color:var(--dim);white-space:nowrap;flex:0 0 auto;max-width:46vw;
  overflow:hidden;text-overflow:ellipsis}
.pill.ok{color:var(--ok);background:rgba(52,211,153,.13)}
.pill.bad{color:var(--bad);background:rgba(248,113,113,.13)}
.btns{display:flex;gap:8px;flex:1 1 auto}
.btns button{flex:1 1 0;min-width:0}

/* ---------- 按钮 ---------- */
button{background:var(--acc);color:#fff;border:0;border-radius:9px;padding:10px 14px;
  font-size:14px;font-weight:500;cursor:pointer;min-height:44px;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  display:inline-flex;align-items:center;justify-content:center;gap:5px}
button:active{transform:translateY(1px)}
button.ghost,a.ghost{background:var(--card2);border:1px solid var(--line);color:var(--fg);border-radius:9px;padding:6px 10px;font-size:12px;min-height:34px;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap}
button.mini{padding:6px 10px;font-size:12px;min-height:34px}
button.danger{background:rgba(248,113,113,.16);color:var(--bad);border:1px solid rgba(248,113,113,.3)}

/* ---------- 布局 ---------- */
main{padding:12px;max-width:1100px;margin:0 auto}
.card{background:var(--card);border-radius:var(--r);padding:14px;margin-bottom:12px;
  border:1px solid rgba(255,255,255,.045)}
.card>h3{margin:0 0 12px;font-size:15px;font-weight:620;display:flex;
  align-items:center;gap:8px;flex-wrap:wrap}
.card>h3 .tag{font-size:11.5px;color:var(--dim);font-weight:400}

/* ---------- 今日看板 ---------- */
.hero{background:linear-gradient(160deg,#1b3358 0%,#16233a 55%);
  border:1px solid rgba(79,140,255,.24);border-radius:16px;padding:16px;margin-bottom:12px}
.hero .date{font-size:12px;color:var(--dim);display:flex;align-items:center;gap:8px;
  justify-content:space-between}
.hero .big{font-size:40px;font-weight:700;line-height:1.1;margin:6px 0 2px;
  font-variant-numeric:tabular-nums;letter-spacing:-1px}
.hero .big small{font-size:15px;font-weight:500;color:var(--dim);margin-left:5px;letter-spacing:0}
.hero .delta{font-size:13px;color:var(--dim)}
.hero .delta b{font-weight:600}
.up{color:var(--bad)} .down{color:var(--ok)}
.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:14px}
.kpi{background:rgba(255,255,255,.045);border-radius:11px;padding:10px;text-align:center}
.kpi .k{font-size:11px;color:var(--dim)}
.kpi .v{font-size:17px;font-weight:650;margin-top:3px;font-variant-numeric:tabular-nums}
.kpi .v small{font-size:11px;color:var(--dim);font-weight:400}

/* 平台分布条 */
.plat{margin-top:14px}
.plat .row{display:flex;align-items:center;gap:9px;margin-bottom:9px}
.plat .nm{font-size:12.5px;width:74px;flex:0 0 auto;color:var(--dim)}
.plat .bar{flex:1 1 auto;height:9px;background:rgba(255,255,255,.07);border-radius:99px;overflow:hidden}
.plat .bar i{display:block;height:100%;border-radius:99px;background:var(--acc);transition:width .4s}
.plat .vv{font-size:12.5px;width:76px;text-align:right;flex:0 0 auto;
  font-variant-numeric:tabular-nums}

/* 趋势图 */
.trend{display:flex;gap:6px;margin-bottom:10px}
.trend button{flex:1 1 0;font-size:13px;min-height:36px;padding:8px}
.trend button.on{background:var(--acc)}
.trendbox{position:relative}
.trendbox svg{width:100%;height:auto;display:block;overflow:visible}
.tlegend{display:flex;flex-wrap:wrap;gap:10px;margin-top:10px}
.tlegend span{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--dim)}
.tlegend i{width:9px;height:9px;border-radius:3px;display:block}
.tstats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}
.tstats .kpi{background:rgba(255,255,255,.045)}

/* ---------- 近 24 小时（与「今日/近7天/近30天」同排） ---------- */
.h24tab{white-space:nowrap}
.h24tab span{color:var(--dim);font-size:11.5px;font-variant-numeric:tabular-nums;margin-left:3px}
.h24tab.on{background:var(--acc)}
.h24tab.on span{color:rgba(255,255,255,.85)}
/* 近24小时时段分布：与「今日时段分布」同构（30 分钟槽、平台色堆叠、整列命中） */
.h24panel{display:none;margin-bottom:14px;padding:10px 12px;
  background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.09);border-radius:11px}
.h24panel.open{display:block}
.h24panel .chart{margin-top:0}
.h24panel .chart .bars{display:flex;align-items:stretch;gap:2px;height:74px}
.h24panel .chart .bars .slot{flex:1 1 0;min-width:6px;display:flex;flex-direction:column;
  justify-content:flex-end;position:relative;cursor:crosshair;border-radius:3px 3px 0 0}
.h24panel .chart .bars .slot:hover{background:rgba(255,255,255,.07)}
.h24panel .chart .bars i{width:100%;flex:0 0 auto;display:flex;flex-direction:column-reverse;
  border-radius:3px 3px 0 0;overflow:hidden;background:transparent;min-height:2px}
.h24panel .chart .bars i b{display:block;width:100%;flex:0 0 auto}
.h24panel .chart .bars i.zero{background:rgba(255,255,255,.08)}
@media(max-width:520px){
  .h24panel .chart{overflow-x:auto;-webkit-overflow-scrolling:touch}
  .h24panel .chart .bars{min-width:336px}
  .trend{display:grid;grid-template-columns:repeat(3,1fr)}
  .trend .h24tab{grid-column:1 / -1}
}
.hourtip{position:fixed;z-index:99;display:none;pointer-events:none;
  background:rgba(16,22,38,.97);border:1px solid rgba(255,255,255,.14);
  border-radius:11px;padding:9px 11px;min-width:210px;max-width:320px;
  box-shadow:0 12px 34px rgba(0,0,0,.5);font-size:12px}
.hourtip .ht-head{display:flex;align-items:baseline;justify-content:space-between;
  gap:12px;padding-bottom:6px;border-bottom:1px solid rgba(255,255,255,.1)}
.hourtip .ht-head b{font-size:12.5px;color:#fff}
.hourtip .ht-total{color:#fbbf24;font-weight:600}
.hourtip .ht-plats{display:flex;flex-wrap:wrap;gap:8px;padding:6px 0;
  border-bottom:1px solid rgba(255,255,255,.08);color:var(--dim)}
.hourtip .ht-p{display:inline-flex;align-items:center;gap:4px}
.hourtip .ht-p i{width:8px;height:8px;border-radius:2px;display:inline-block}
.hourtip .ht-list{margin-top:5px;max-height:210px;overflow:hidden}
.hourtip .ht-row{display:grid;grid-template-columns:44px 1fr 62px 42px;
  gap:6px;align-items:center;padding:2.5px 0;color:#dbe4f5}
.hourtip .ht-row+.ht-row{border-top:1px solid rgba(255,255,255,.05)}
.hourtip .ht-t{font-variant-numeric:tabular-nums;color:#fff;font-weight:600}
.hourtip .ht-pn{color:var(--dim);display:flex;align-items:center;gap:3px;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hourtip .ht-dot{width:7px;height:7px;border-radius:50%;display:inline-block;flex:0 0 auto}
.hourtip .ht-c{text-align:right;font-variant-numeric:tabular-nums;color:#fff}
.hourtip .ht-s{text-align:right;color:var(--dim);font-variant-numeric:tabular-nums}
.chart .axis{display:flex;justify-content:space-between;font-size:10.5px;
  color:var(--dim);margin-top:5px}

/* 今日 vs 昨日 对比 */
.cmp{display:grid;gap:8px;margin-top:10px}
.cmp .row{display:flex;align-items:center;gap:9px;padding:9px 11px;
  background:rgba(255,255,255,.04);border-radius:11px}
.cmp .nm{font-size:13px;width:84px;flex:0 0 auto}
.cmp .v{display:flex;gap:9px;align-items:baseline;flex:1 1 auto;font-variant-numeric:tabular-nums}
.cmp .t{font-size:16px;font-weight:650}
.cmp .y{font-size:12px;color:var(--dim)}
.cmp .d{font-size:12px;font-weight:600;text-align:right;flex:0 0 auto;min-width:58px}
.cmp .d.up{color:var(--bad)} .cmp .d.down{color:var(--ok)} .cmp .d.same{color:var(--dim)}

/* 获取 vs 消耗 */
.acq{display:grid;gap:8px;margin-top:10px}
.acq .row{background:rgba(255,255,255,.04);border-radius:11px;padding:11px}
.acq .row{display:flex;align-items:center;gap:12px;background:rgba(255,255,255,.04);
  border-radius:11px;padding:12px}
.acq .nm{font-size:13px;font-weight:600;width:80px;flex:0 0 auto}
.acq .fig{flex:1 1 0;text-align:center}
.acq .fig .n{font-size:19px;font-weight:650;font-variant-numeric:tabular-nums;line-height:1.15}
.acq .fig .l{font-size:11px;color:var(--dim);margin-top:2px}
.acq .fig.g .n{color:#8ab4ff}
.acq .fig.c .n{color:#ffb4a2}
.acq .vs{font-size:11px;color:var(--dim);flex:0 0 auto}

/* 余额结构 */
.bal{margin-top:8px}
.balPlat{display:grid;gap:8px}
.balAcct{display:grid;gap:6px;margin-top:10px;padding-top:10px;
  border-top:1px solid rgba(255,255,255,.08)}
.balTitle{font-size:12px;color:var(--dim)}
.bal .row{display:flex;align-items:center;gap:10px;padding:8px 0;
  border-bottom:1px solid rgba(255,255,255,.05)}
.bal .row:last-child{border-bottom:0}
.bal .nm{font-size:13px;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;
  white-space:nowrap}
.bal .amt{font-size:13.5px;font-weight:600;font-variant-numeric:tabular-nums;flex:0 0 auto}
@media(min-width:900px){
  .balPlat{grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
  .balPlat .row{background:rgba(255,255,255,.04);border:0;border-radius:10px;padding:10px 12px}
  .balAcct{grid-template-columns:repeat(2,minmax(0,1fr));gap:0 18px}
  .balTitle{grid-column:1/-1}
}

/* 到期预警 */
.exp{display:grid;gap:7px;margin-top:10px}
.exp .row{display:flex;align-items:center;gap:10px;padding:10px 11px;
  background:rgba(255,255,255,.04);border-radius:11px}
.exp .dt{font-size:13px;font-weight:600;flex:0 0 auto;width:88px}
.exp .dt small{display:block;font-size:10.5px;color:var(--dim);font-weight:400}
.exp .amt{font-size:15px;font-weight:650;font-variant-numeric:tabular-nums;flex:0 0 auto}
.exp .tags{display:flex;gap:5px;flex-wrap:wrap;flex:1 1 auto;justify-content:flex-end}
.exp .tags span{font-size:10.5px;padding:2px 7px;border-radius:99px;
  background:rgba(79,140,255,.14);color:#9dc0ff;white-space:nowrap}

/* 折叠面板 */
details{background:var(--card);border-radius:var(--r);margin-bottom:12px;
  border:1px solid rgba(255,255,255,.045);overflow:hidden}
details[open]{background:var(--card)}
summary{padding:14px;font-size:15px;font-weight:600;cursor:pointer;list-style:none;
  display:flex;align-items:center;gap:8px;user-select:none}
summary::-webkit-details-marker{display:none}
summary::after{content:"›";margin-left:auto;color:var(--dim);font-size:20px;
  transform:rotate(90deg);transition:transform .2s;line-height:1}
details[open] summary::after{transform:rotate(-90deg)}
summary .tag{font-size:11.5px;color:var(--dim);font-weight:400}
.dbody{padding:0 14px 14px}

/* ---------- 表单 ---------- */
.grid{display:grid;gap:9px}
@media(min-width:760px){.grid.c2{grid-template-columns:1fr 1fr}
  .grid.c3{grid-template-columns:1fr 1fr 1fr}}
label{display:block;font-size:12px;color:var(--dim);margin-bottom:4px}
input,select{width:100%;background:#0d1728;color:var(--fg);border:1px solid var(--line);
  border-radius:9px;padding:11px 12px;font-size:15px;outline:none;
  min-height:44px;-webkit-appearance:none;appearance:none}
input:focus,select:focus{border-color:var(--acc);box-shadow:0 0 0 3px rgba(79,140,255,.16)}
select{background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'><path fill='%2393a4bf' d='M2 4l4 4 4-4z'/></svg>");
  background-repeat:no-repeat;background-position:right 12px center;padding-right:32px}
input[type=date]{min-height:44px}
/* 复选框：全局 input 样式(width:100%/min-height:44px/appearance:none)会把它
   摸成一个 44px 高的空框，勾选状态也看不见，这里单独还原成原生小方块 */
input[type=checkbox]{width:16px;height:16px;min-height:0;padding:0;margin:0;
  border:1px solid var(--line);border-radius:4px;background:#0d1728;
  appearance:auto;-webkit-appearance:auto;accent-color:#4f8cff;
  cursor:pointer;flex:0 0 auto}
input[type=checkbox]:checked{background:#4f8cff;border-color:#4f8cff}
.actions{display:flex;gap:8px;margin-top:10px}
.actions button{flex:1 1 0;min-width:0}

/* ---------- 表格 ---------- */
.tablewrap{overflow-x:auto;-webkit-overflow-scrolling:touch;margin:0 -4px;padding:0 4px}
table{border-collapse:collapse;width:100%;font-size:13px;min-width:420px}
th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
th{color:var(--dim);font-weight:500;font-size:11.5px;background:var(--card)}
td.num{text-align:right;font-variant-numeric:tabular-nums}
tr:last-child td{border-bottom:0}
.scroll-x{font-size:11.5px;color:var(--dim);margin-top:8px;text-align:center}
pre{background:#0d1728;padding:12px;border-radius:9px;overflow:auto;max-height:44vh;
  font-size:12px;line-height:1.55;margin:10px 0 0;-webkit-overflow-scrolling:touch;
  white-space:pre-wrap;word-break:break-all}
.hint{font-size:12px;color:var(--dim);margin:8px 0 0}
.sec{margin-top:12px;padding-top:12px;border-top:1px solid var(--line)}
.sec h4{margin:0 0 8px;font-size:13px;color:var(--dim);font-weight:500}
code{background:#0d1728;padding:2px 6px;border-radius:5px;font-size:12px;word-break:break-all}


/* ---------- 今日视图（紧凑、移动端优先） ---------- */
.todaySum{display:none;align-items:baseline;gap:10px;flex-wrap:wrap;margin:2px 0 14px}
.todaySum .big{font-size:30px;font-weight:700;letter-spacing:-1px;font-variant-numeric:tabular-nums}
.todaySum .big small{font-size:13px;font-weight:500;color:var(--dim);margin-left:3px}
.todaySum .cmp2{font-size:12.5px;color:var(--dim)}
.plist{display:flex;flex-direction:column;gap:7px}
.prow{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:9px}
.prow .pn{font-size:12.5px;color:var(--dim);min-width:62px}
.prow .pb{height:7px;border-radius:4px;background:rgba(255,255,255,.07);overflow:hidden}
.prow .pb i{display:block;height:100%;border-radius:4px}
.prow .pv{font-size:13.5px;font-weight:600;font-variant-numeric:tabular-nums;min-width:74px;text-align:right}
.prow .pv small{color:var(--dim);font-weight:400;font-size:11px;margin-left:4px}
.alist{display:flex;flex-direction:column;gap:1px}
.arow{display:grid;grid-template-columns:1fr auto;gap:8px;align-items:baseline;padding:7px 0;
  border-bottom:1px solid var(--line);font-size:13px}
.arow:last-child{border-bottom:0}
.arow .an{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.arow .an em{font-style:normal;color:var(--dim);font-size:11.5px;margin-left:6px}
.arow .av{font-variant-numeric:tabular-nums;font-weight:600;white-space:nowrap}
.arow .av small{color:var(--dim);font-weight:400;font-size:11px;margin-left:5px}
.slist{display:flex;flex-direction:column;gap:8px}
.srow{padding:9px 11px;border-radius:10px;background:rgba(255,255,255,.035);border:1px solid var(--line)}
.srow .sh{display:flex;justify-content:space-between;align-items:baseline;gap:8px;min-width:0}
.srow .sp{font-size:12px;color:var(--dim);white-space:nowrap;
  min-width:0;flex:1 1 auto;overflow:hidden;text-overflow:ellipsis}
.srow .sv{font-size:14px;font-weight:650;font-variant-numeric:tabular-nums;white-space:nowrap;flex:0 0 auto}
.srow .sq{font-size:12.5px;margin-top:5px;line-height:1.45;color:#dbe6f6;overflow-wrap:anywhere;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.srow .sm{font-size:11px;color:var(--dim);margin-top:5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.badge{display:inline-block;font-size:10.5px;padding:1px 6px;border-radius:5px;font-weight:600;vertical-align:1px}


/* ---------- 桌面端：卡片并排网格，手机端保持单列 ---------- */
@media(min-width:900px){
  main{max-width:1500px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));
    gap:12px;align-items:start}
  main>.wide{grid-column:1/-1}
  main>details{grid-column:1/-1}
  main>.card{margin-bottom:0}
  main>.hero{margin-bottom:0}
  /* 并排卡片等高，减少大片留白 */
  main{grid-auto-rows:auto}
  main>.card{height:100%}
  /* 今日视图：账号列表两列并排（省一半高度） */
  #todayView .alist{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 22px}
  /* 平台条：三张舒展信息卡（名称/大数字/占比条/次数分层），不再挤成一行 */
  #todayView .plist{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin:6px 0 18px}
  #todayView .prow{display:flex;flex-direction:column;align-items:stretch;gap:8px;
    background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.05);
    border-radius:12px;padding:14px 16px}
  #todayView .prow .pn{font-size:13px;color:var(--fg);font-weight:600;min-width:0}
  #todayView .prow .pv{font-size:26px;font-weight:700;line-height:1.15;text-align:left;min-width:0;
    font-variant-numeric:tabular-nums}
  #todayView .prow .pv small{font-size:12px;margin-left:6px;color:var(--dim)}
  #todayView .prow .pb{height:10px;border-radius:5px;order:3}
  #todayView .prow .pb i{border-radius:5px}
  /* 对话排行两列并排 */
  #todayView .slist{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
  .cmp{grid-template-columns:1fr}
  .cmp .row{padding:12px 14px}
  /* 到期预警两列 */
  .exp{grid-template-columns:repeat(2,minmax(0,1fr))}
  /* 余额卡：三个核心指标横排，不再竖着占三行 */
  #balStats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:6px}
  #balStats .kpi{padding:10px 12px;text-align:left}
  #balStats .kpi .v{font-size:18px}
  /* 余额平台三色条与账号列表间留白收紧 */
  #balBox .balPlat{gap:10px}
}

/* 分平台效率与可用天数卡片 */
/* 加权等效横幅 */
.effWeight{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;
  background:linear-gradient(180deg,rgba(79,140,255,.10),rgba(79,140,255,.03));
  border:1px solid rgba(79,140,255,.28);border-radius:10px;padding:14px 18px;margin-bottom:12px}
.effWeight .wMain{display:flex;align-items:baseline;gap:8px}
.effWeight .wDays{font-size:36px;font-weight:700;color:#fff;line-height:1}
.effWeight .wUnit{font-size:14px;color:#8ea3bd}
.effWeight .wLabel{font-size:12.5px;color:#8ea3bd;margin-left:6px}
.effWeight .wStats{display:flex;gap:18px;font-size:12.5px;color:#8ea3bd;flex-wrap:wrap}
.effWeight .wStats b{color:#dbe7f5;font-weight:600}
.effGrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
@media(max-width:820px){.effGrid{grid-template-columns:1fr}.effWeight{flex-direction:column;align-items:flex-start;gap:8px}}
.effCard{background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.07);border-radius:10px;padding:14px}
.effHd{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:600;color:#c9d6e5;margin-bottom:8px}
.effHd .dot{width:9px;height:9px;border-radius:2px;display:inline-block}
.effDays{font-size:28px;font-weight:700;color:#fff;margin-bottom:10px;line-height:1}
.effDays small{font-size:12px;font-weight:400;color:#8ea3bd;margin-left:4px}
.effRow{display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:3px 0;color:#8ea3bd}
.effRow b{color:#dbe7f5;font-weight:600}

/* ---------- 登录 ---------- */
#login{position:fixed;inset:0;background:var(--bg);display:flex;align-items:center;
  justify-content:center;padding:20px;z-index:50}
#login .card{width:100%;max-width:340px}
#login h2{font-size:19px;margin:0 0 4px}
#login .sub{color:var(--dim);font-size:13px;margin:0 0 18px}
#error{color:var(--bad);font-size:13px;min-height:18px;margin:10px 0 0}
.toast{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom) + 22px);
  background:#0f1c30;border:1px solid var(--line);color:var(--fg);padding:11px 16px;
  border-radius:10px;font-size:13.5px;z-index:99;box-shadow:0 8px 26px rgba(0,0,0,.45);
  max-width:88vw;text-align:center;opacity:0;pointer-events:none;transition:opacity .25s}
.toast.show{opacity:1}
@media(min-width:900px){
  header{padding:6px 18px}
  header h1{font-size:14px}
  .pill{padding:3px 9px;font-size:11px}
  /* 桌面端 hero 压扁：总额与KPI一行，去掉多余留白 */
  .hero{padding:10px 16px;display:flex;align-items:center;gap:18px;flex-wrap:wrap}
  .hero .date{display:none}
  .hero .big{font-size:28px;margin:0}
  .hero .delta{margin-left:2px}
  .hero .kpis{margin-top:0;margin-left:auto;gap:10px}
  .hero .kpi{padding:6px 14px;text-align:left}
  .hero .kpi .v{font-size:15px;margin-top:0}
  /* 今日看板顶部总额与 hero 重复，桌面端隐藏 */
  #todayView .todaySum{display:none}
  .trend{margin-bottom:8px!important}
  .trend button{min-height:32px;padding:5px;font-size:12.5px}
  main{padding:14px 18px}
  .kpis{grid-template-columns:repeat(3,1fr)}
}
</style>
</head>
<body>

<div id="login">
  <div class="card">
    <h2>积分查询控制台</h2>
    <p class="sub">请使用用户名密码登录</p>
    <form id="loginForm" onsubmit="doLogin(event)">
      <label>用户名</label>
      <input id="u" name="u" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
      <div style="height:11px"></div>
      <label>密码</label>
      <input id="p" name="p" type="password" autocomplete="new-password">
      <div style="height:10px"></div>
      <label style="display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--dim);cursor:pointer">
        <input type="checkbox" id="remember" style="width:15px;height:15px;accent-color:#4f8cff">
        15 日内免登录
      </label>
      <div style="height:14px"></div>
      <button type="submit" style="width:100%">登录</button>
      <p id="error"></p>
    </form>
  </div>
</div>

<div id="app" style="display:none">
<header>
  <div class="hrow">
    <h1>积分查询控制台</h1>
    <span class="pill" id="status">—</span>
    <div class="btns" style="flex:0 1 auto;margin-left:auto">
      <a class="ghost mini" href="/" style="text-decoration:none;display:inline-flex;align-items:center" title="返回新版控制台">返回新版</a>
      <button class="ghost mini" onclick="refresh()" title="刷新页面">刷新</button>
      <button class="ghost mini" onclick="pollNow()" title="立即采集一次">轮询</button>
      <button class="ghost mini" onclick="logout()" title="退出登录">退出</button>
    </div>
  </div>
</header>

<main>
  <section class="hero wide">
    <div class="date">
      <span id="heroDate">今日看板</span>
      <span id="heroPoll" class="pill">—</span>
    </div>
    <div class="big" id="heroTotal">—<small>积分</small></div>
    <div class="delta" id="heroDelta">—</div>
    <div class="kpis">
      <div class="kpi"><div class="k">今日调用</div><div class="v" id="kpiCalls">—</div></div>
      <div class="kpi"><div class="k">账号总数</div><div class="v" id="kpiAcc">—</div></div>
      <div class="kpi"><div class="k">积分余额</div><div class="v" id="kpiBal">—</div></div>
    </div>
  </section>

  <section class="card wide">
    <div class="trend" style="margin-bottom:14px">
      <button class="ghost h24tab" id="h24Card" onclick="toggleH24()" aria-expanded="false">
        近 24 小时 <span id="h24Sum">—</span> ▾
      </button>
      <button class="ghost" data-d="0" onclick="setTrend(0)">今日</button>
      <button class="ghost" data-d="7" onclick="setTrend(7)">近 7 天</button>
      <button class="ghost" data-d="30" onclick="setTrend(30)">近 30 天</button>
    </div>
    <!-- 近 24 小时：复刻「今日时段分布」模式，展示最近 24 小时的 30 分钟槽 -->
    <div class="h24panel" id="h24Panel">
      <div class="chart">
        <div class="bars" id="h24Bars"></div>
        <div class="axis"><span id="h24AxStart">—</span><span id="h24Ax6">—</span><span id="h24Ax12">—</span><span id="h24Ax18">—</span><span id="h24AxEnd">—</span></div>
      </div>
      <p class="hint" style="margin-top:6px">每根柱代表 30 分钟；鼠标停在柱子上可查看该区间内各平台的消耗明细。共 <b id="h24Sub">—</b>。</p>
    </div>

    <!-- 今日视图：重点看各平台各账号今天花了多少 -->
    <div id="todayView">
      <div class="todaySum">
        <span class="big" id="tdTotal">—<small>积分</small></span>
        <span class="cmp2" id="tdCmp">—</span>
      </div>
      <div class="plist" id="tdPlat">—</div>
      <div class="sec">
        <h4>各账号今日消耗</h4>
        <div class="alist" id="tdAcct">—</div>
      </div>
      <div class="sec">
        <h4>今日最费积分的对话 <span class="tag">提问摘要</span></h4>
        <div class="slist" id="tdTop">—</div>
      </div>
    </div>

    <!-- 区间趋势视图 -->
    <div id="trendView">
      <h3>消耗趋势 <span class="tag" id="trendTag">近 7 天</span></h3>
      <div class="trendbox" id="trendBox">—</div>
      <div class="tlegend" id="trendLegend"></div>
      <div class="tstats">
        <div class="kpi"><div class="k">区间消耗合计</div><div class="v" id="tSum">—</div></div>
        <div class="kpi"><div class="k">日均(有消耗)</div><div class="v" id="tAvg">—</div></div>
        <div class="kpi"><div class="k">峰值日</div><div class="v" id="tPeak" style="font-size:14px">—</div></div>
      </div>

      <h3 style="margin-top:20px">获取趋势 <span class="tag" id="gTrendTag">近 7 天</span></h3>
      <div class="trendbox" id="gTrendBox">—</div>
      <div class="tlegend" id="gTrendLegend"></div>
      <div class="tstats">
        <div class="kpi"><div class="k">区间获取合计</div><div class="v" id="gSum">—</div></div>
        <div class="kpi"><div class="k">日均(有发放)</div><div class="v" id="gAvg">—</div></div>
        <div class="kpi"><div class="k">峰值日</div><div class="v" id="gPeak" style="font-size:14px">—</div></div>
      </div>
    </div>
  </section>

  <section class="card">
    <h3>今日 vs 昨日 <span class="tag">分平台对比</span></h3>
    <div class="cmp" id="cmpBox">—</div>
  </section>

  <section class="card">
    <h3>当日积分获取与消耗 <span class="tag">获取 / 实际消耗</span></h3>
    <div class="acq" id="acqBox">—</div>
    <p class="hint" id="acqHint"></p>
  </section>

  <section class="card">
    <h3>积分余额 <span class="tag" id="balTag">—</span></h3>
    <div class="stats" id="balStats"></div>
    <div class="bal" id="balBox"></div>
  </section>

  <section class="card">
    <h3>积分到期预警 <span class="tag" id="expTag">近 90 天</span></h3>
    <div class="exp" id="expBox">—</div>
    <p class="hint" id="expHint"></p>
  </section>

  <section class="card wide">
    <h3>平台构成 <span class="tag">今日</span></h3>
    <div class="plat" id="heroPlat"></div>
    <h3 style="margin-top:16px">今日时段分布 <span class="tag">按小时</span></h3>
    <div class="chart">
      <div class="bars" id="heroChart"></div>
      <div class="axis"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:30</span></div>
    </div>
    <p class="hint" style="margin-top:6px">每根柱代表 30 分钟；鼠标停在柱子上可查看该区间内各平台的消耗明细与具体发生时刻。
      MiniMax 按官方余额快照的相邻两轮差分定位到 10 分钟粒度。</p>
  </section>

  <details open>
    <summary>各账号余额 <span class="tag" id="balCount"></span></summary>
    <div class="dbody">
      <div class="tablewrap" id="balances">—</div>
      <div class="scroll-x">← 左右滑动查看更多 →</div>
      <div class="sec"><h4>7 天内即将到期</h4><div class="tablewrap" id="expiring">—</div></div>
    </div>
  </details>

  <details>
    <summary>查询消耗 <span class="tag">按维度分组</span></summary>
    <div class="dbody">
      <div class="grid c2">
        <div><label>维度</label><select id="group">
          <option value="day">按天</option><option value="hour">按小时</option>
          <option value="week">按周</option><option value="month">按月</option>
          <option value="session">按会话</option><option value="model">按模型</option>
          <option value="account">按账号</option></select></div>
        <div><label>平台</label><select id="platform">
          <option value="">全部</option><option value="WorkBuddy">WorkBuddy</option>
          <option value="Trae">Trae</option><option value="MiniMax">MiniMax</option></select></div>
        <div><label>起始日期</label><input id="from" type="date"></div>
        <div><label>结束日期</label><input id="to" type="date"></div>
      </div>
      <div class="actions"><button onclick="query()">查询</button>
        <button class="ghost" onclick="queryToday()">今日</button>
        <button class="ghost" onclick="query7d()">近 7 日</button></div>
      <pre id="result">—</pre>
    </div>
  </details>

  <details>
    <summary>账号与凭据 <span class="tag">脱敏</span></summary>
    <div class="dbody">
      <div class="tablewrap" id="creds">—</div>
      <p class="hint">如需更新凭据，可用 API Key 调用 <code>POST /api/credentials/update</code>，
        或直接修改宿主机凭据文件后重启容器。</p>
    </div>
  </details>

  <details>
    <summary>添加账号 <span class="tag">独立登录，与本机互不影响</span></summary>
    <div class="dbody">
      <p class="hint">MiniMax 与 Trae 的刷新是单活的：同一账号同一 grant，两端同时刷新会互相作废。
        这里让本服务（T430）走一次设备码登录，拿到<strong>独立 grant</strong>，
        之后两端各刷各的，互不干扰。</p>
      <div class="sec" style="border-top:0;padding-top:0">
        <h4>MiniMax 账号登录</h4>
        <div class="actions"><button onclick="startMMLogin()">获取设备码</button>
          <button class="ghost" onclick="pollMMLogin()">检查登录状态</button></div>
        <pre id="mmLoginOut">尚未发起</pre>
      </div>
    </div>
  </details>

  <details>
    <summary>API Key <span class="tag">用于 MCP 客户端</span></summary>
    <div class="dbody">
      <div class="grid c2">
        <div><label>用途名称</label><input id="keyName" placeholder="如 dsh-mcp" autocomplete="off"></div>
        <div><label>权限范围</label><select id="keyScope">
          <option value="read">read（只读查询）</option>
          <option value="read,write">read,write（含凭据更新）</option></select></div>
      </div>
      <div class="actions"><button onclick="createKey()">创建 API Key</button>
        <button class="ghost" onclick="loadKeys()">刷新列表</button></div>
      <pre id="keyOut">—</pre>
      <div class="sec"><h4>已有 Key</h4><div class="tablewrap" id="keyList">—</div></div>
    </div>
  </details>

  <details>
    <summary>轮询与审计</summary>
    <div class="dbody">
      <div class="tablewrap" id="history">—</div>
      <div class="sec"><h4>调用审计（最近 50 条）</h4><div class="tablewrap" id="audit">—</div></div>
    </div>
  </details>

  <details>
    <summary>今日明细 <span class="tag">按模型 / 按账号</span></summary>
    <div class="dbody">
      <div class="tablewrap" id="dModel">—</div>
      <div class="sec"><h4>按账号</h4><div class="tablewrap" id="dAccount">—</div></div>
    </div>
  </details>
</main>
</div>

<div class="toast" id="toast"></div>

<script>
// 免登录时长：勾选时 15 天，不勾 7 天（与服务端 session TTL 一致）。
const REMEMBER_MS = 15 * 86400000;
const DEFAULT_MS  = 7 * 86400000;
const LOGIN_EXP_KEY = 'ctokenExp';
function saveToken(token, remember){
  const exp = Date.now() + (remember ? REMEMBER_MS : DEFAULT_MS);
  localStorage.setItem('ctoken', token);
  localStorage.setItem('credit_atlas_token', token);
  localStorage.setItem(LOGIN_EXP_KEY, String(exp));
  localStorage.setItem('ctokenRemember', remember ? '1' : '0');
}
/** 本地记录是否仍在有效期内；过期则清掉，不再发起自动登录。 */
function tokenValidLocally(){
  const token = localStorage.getItem('ctoken') || localStorage.getItem('credit_atlas_token') || '';
  if(!token) return false;
  const exp = Number(localStorage.getItem(LOGIN_EXP_KEY) || 0);
  if(exp && Date.now() > exp){
    localStorage.removeItem('ctoken');
    localStorage.removeItem(LOGIN_EXP_KEY);
    return false;
  }
  return true;
}
/**
 * URL 传 token 快速登录：?token=xxx
 * 便于在别的设备/截图工具里直接打开已登录看板，不用先走登录框。
 * 只接受与登录接口同源的 token，服务端仍会校验，无安全损失。
 */
function tokenFromUrl(){
  try{
    const t = new URLSearchParams(location.search).get('token');
    return t && t.trim() ? t.trim() : '';
  }catch{ return ''; }
}
let TOKEN = tokenValidLocally() ? localStorage.getItem('ctoken') : '';
const URL_TOKEN = tokenFromUrl();
if (URL_TOKEN) {
  TOKEN = URL_TOKEN;
  localStorage.setItem('ctoken', URL_TOKEN);
  localStorage.setItem('credit_atlas_token', URL_TOKEN);
  localStorage.setItem('ctokenRemember', '1');
}
const $ = id => document.getElementById(id);
const cstDate = (ms) => new Date(ms + 8*3600*1000).toISOString().slice(0,10);

function esc(s){return String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}
function fmt(n){return (Number(n)||0).toLocaleString('zh-CN',{maximumFractionDigits:2})}
const PC = { WorkBuddy:'#4f8cff', Trae:'#34d399', MiniMax:'#fbbf24' };
function pcol(name){ return PC[name] || '#7d8fa8'; }
function ptag(name){ return '<span class="ptag" style="color:' + pcol(name) + ';border-color:' + pcol(name) + '55;background:' + pcol(name) + '14">' + esc(name) + '</span>'; }

function toast(msg){const t=$('toast');t.textContent=msg;t.classList.add('show');
  clearTimeout(t._h);t._h=setTimeout(()=>t.classList.remove('show'),2600)}

function table(rows, cols){
  if(!rows || !rows.length) return '<p class="hint">无数据</p>';
  const keys = cols || Object.keys(rows[0]);
  let s = '<table><thead><tr>' + keys.map(k=>'<th>'+esc(k)+'</th>').join('') + '</tr></thead><tbody>';
  for(const r of rows.slice(0,200)){
    s += '<tr>' + keys.map(k=>{
      const v = r[k]; const isNum = typeof v === 'number';
      if(!isNum && (k === 'platform' || k === '平台' || k === '状态' || PC[v])) return '<td>'+ptag(v)+'</td>';
      return '<td'+(isNum?' class="num"':'')+'>'+esc(isNum?fmt(v):v)+'</td>';
    }).join('') + '</tr>';
  }
  return s + '</tbody></table>';
}

async function api(path, opt={}){
  const silent401 = opt.silent401 === true;   // 后台静默校验：401 时不自动切界面
  const r = await fetch(path, {...opt, headers:{'Authorization':'Bearer '+TOKEN, ...(opt.headers||{})},
    cache:'no-store'});
  if(r.status === 401){
    if(!silent401) showLogin();
    const err = new Error('未授权，请重新登录'); err.status = 401; throw err;
  }
  const t = await r.text();
  try { return JSON.parse(t); } catch { throw new Error(t.slice(0,120)); }
}

async function doLogin(ev){
  if(ev){ if(ev.preventDefault) ev.preventDefault(); if(ev.stopPropagation) ev.stopPropagation(); }
  $('error').textContent = '';
  const user = $('u').value.trim(), pass = $('p').value;
  try{
    const remember = $('remember') ? $('remember').checked : false;
    const r = await fetch('/api/login', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({user, pass, u:user, p:pass, remember}), cache:'no-store'});
    const j = await r.json();
    if(j.token){
      TOKEN = j.token;
      // 优先用服务端返回的到期时间，保证前后端口径一致
      const exp = j.expiresAt ? Number(j.expiresAt) : Date.now() + (remember ? REMEMBER_MS : DEFAULT_MS);
      localStorage.setItem('ctoken', TOKEN);
      localStorage.setItem(LOGIN_EXP_KEY, String(exp));
      localStorage.setItem('ctokenRemember', remember ? '1' : '0');
      showApp(); loadAll(); startAutoRefresh();
    }
    else $('error').textContent = j.error || '登录失败';
  }catch(e){ $('error').textContent = String(e).slice(0,100); }
}

function showLogin(){ $('login').style.display='flex'; $('app').style.display='none'; }
function showApp(){ $('login').style.display='none'; $('app').style.display='block'; }
function logout(){
  localStorage.removeItem('ctoken');
  localStorage.removeItem('credit_atlas_token');
  localStorage.removeItem(LOGIN_EXP_KEY);
  localStorage.removeItem('ctokenRemember');
  TOKEN=''; showLogin();
}

// ---------- 今日看板 ----------
function renderHero(d){
  $('heroDate').textContent = d.date + ' · 今日看板';
  $('heroTotal').innerHTML = fmt(d.total) + '<small>积分</small>';
  const y = d.yesterday.total;
  let deltaTxt;
  if(y > 0){
    const pct = (d.total - y) / y * 100;
    const cls = pct > 0 ? 'up' : 'down';
    deltaTxt = '昨日 ' + fmt(y) + ' · <b class="' + cls + '">' +
      (pct >= 0 ? '+' : '') + pct.toFixed(1) + '%</b>';
  } else {
    deltaTxt = '昨日 ' + fmt(y) + ' · 无对比基准';
  }
  $('heroDelta').innerHTML = deltaTxt;
  $('kpiCalls').innerHTML = fmt(d.calls) + '<small> 次</small>';
  $('kpiAcc').innerHTML = fmt(d.accountCount) + '<small> 个</small>';
  $('kpiBal').innerHTML = fmt(d.balanceTotal);
  const pill = $('heroPoll');
  if(d.lastPoll){
    pill.textContent = '轮询 ' + (d.lastPoll.elapsed/1000).toFixed(1) + 's';
    pill.className = 'pill ' + (d.lastPoll.errors && d.lastPoll.errors.length ? 'bad' : 'ok');
    pill.title = '上次轮询 ' + d.lastPoll.at + '，' + d.lastPoll.rows + ' 行' +
      ((d.lastPoll.errors && d.lastPoll.errors.length) ? '，' + d.lastPoll.errors.length + ' 个错误' : '');
  }

  // 平台构成
  const max = Math.max(1, ...d.byPlatform.map(p => p.credit));
  const colors = {WorkBuddy:'#4f8cff', Trae:'#34d399', MiniMax:'#fbbf24'};
  $('heroPlat').innerHTML = d.byPlatform.map(p =>
    '<div class="row"><span class="nm">' + ptag(p.platform) + '</span>' +
    '<span class="bar"><i style="width:' + (p.credit/max*100).toFixed(1) + '%;background:' +
    (colors[p.platform]||'#4f8cff') + '"></i></span>' +
    '<span class="vv">' + fmt(p.credit) + '</span></div>').join('');

  // 48 根柱（每 30 分钟一根）：按平台堆叠，各段用平台颜色区分
  const PLATS = ['WorkBuddy','Trae','MiniMax'];
  // slot(0..47) -> { platform: credit }
  const hm = new Map();
  for (const r of (d.byHalfHourPlatform || [])) {
    const slot = r.hour * 2 + (r.half || 0);
    if (!hm.has(slot)) hm.set(slot, {});
    hm.get(slot)[r.platform] = (hm.get(slot)[r.platform] || 0) + r.credit;
  }
  const useStack = (d.byHalfHourPlatform || []).length > 0;
  // 后退路径：按小时数据折算成 30 分钟槽（每小时平分）
  const byH = new Map((d.byHour || []).map(h => [h.hour, h.credit]));
  const hmax = Math.max(1, ...(d.byHour || []).map(h => h.credit));
  const slotTotal = (slot) => {
    if (useStack) {
      const seg = hm.get(slot) || {};
      return PLATS.reduce((s, p) => s + (seg[p] || 0), 0);
    }
    const hh = Math.floor(slot / 2);
    return (byH.get(hh) || 0) / 2;
  };
  let smax = 0;
  for (let s = 0; s < 48; s++) smax = Math.max(smax, slotTotal(s));
  smax = Math.max(1, smax);

  let bars = '';
  for (let slot = 0; slot < 48; slot++) {
    const total = slotTotal(slot);
    const hh = Math.floor(slot / 2);
    const mm = (slot % 2) ? '30' : '00';
    const label = String(hh).padStart(2,'0') + ':' + mm;
    const seg = hm.get(slot) || {};
    const totalPct = total > 0 ? Math.max(4, total/smax*100) : 0;
    let inner = '';
    for (const p of PLATS) {
      const pv = seg[p] || 0;
      if (pv <= 0) continue;
      const sh = (total > 0 ? pv/total*100 : 0).toFixed(1);
      inner += '<b style="height:' + sh + '%;background:' + (C_USE[p]||'#4f8cff') + '"></b>';
    }
    const tip = useStack ? PLATS.map(p => p + ' ' + fmt(seg[p]||0)).join(' / ') : '';
    bars += '<i class="' + (total>0?'stack':'zero') + '" style="height:' + totalPct + '%" data-hour="' +
      String(hh).padStart(2,'0') + '" data-half="' + (slot%2) + '" title="' + label + ' 合计 ' +
      fmt(total) + (tip?'（'+tip+'）':'') + '">' + inner + '</i>';
  }
  $('heroChart').innerHTML = bars;
  bindHourTip();
}

/**
 * 「今日时段分布」的悬停明细。
 * 鼠标停在某一小时的柱子上，浮层列出该小时内所有有积分消耗的时间点：
 * 每行 = 具体时刻(时:分) + 平台 + 消耗积分 + 该小时内占比。
 */
const PLATS_TIP = ['WorkBuddy','Trae','MiniMax'];
let HOUR_TIP_BOUND = false;

function bindHourTip(){
  const chart = $('heroChart');
  if (!chart || HOUR_TIP_BOUND) return;
  HOUR_TIP_BOUND = true;

  const ensurePanel = () => {
    let p = document.getElementById('hourTip');
    if (!p) {
      p = document.createElement('div');
      p.id = 'hourTip';
      p.className = 'hourtip';
      document.body.appendChild(p);
    }
    return p;
  };

  const show = (e) => {
    const bar = e.target.closest && e.target.closest('i[data-hour]');
    if (!bar) return hide();
    const hh = Number(bar.getAttribute('data-hour'));
    const half = Number(bar.getAttribute('data-half') || 0);
    const d = DASH;
    if (!d) return hide();
    const rows = (d.byHalfHourPlatform || []).filter(r => r.hour === hh && (r.half || 0) === half && r.credit > 0);
    const seg = {};
    for (const r of rows) seg[r.platform] = (seg[r.platform] || 0) + r.credit;
    const total = PLATS_TIP.reduce((s, p) => s + (seg[p] || 0), 0);
    // 该区间内每个有消耗的具体时刻（分钟级）
    const lo = half ? 30 : 0, hi = half ? 60 : 30;
    const mins = (d.byMinutePlatform || []).filter(r =>
      r.hour === hh && r.minute >= lo && r.minute < hi && r.credit > 0);

    const p = ensurePanel();
    const from = String(hh).padStart(2,'0') + ':' + (half ? '30' : '00');
    const to = String(hh).padStart(2,'0') + ':' + (half ? '59' : '29');
    if (total <= 0) {
      // 该区间没有消耗：仍然给出说明，避免「悬停无反应」
      p.innerHTML = '<div class="ht-head"><b>' + from + ' – ' + to + '</b>' +
        '<span class="ht-total">0 分</span></div>' +
        '<div class="ht-plats">该区间无积分消耗</div>';
      p.style.display = 'block';
      const r0 = p.getBoundingClientRect();
      let x0 = e.clientX + 16, y0 = e.clientY + 14;
      if (x0 + r0.width > window.innerWidth - 8) x0 = e.clientX - r0.width - 14;
      if (y0 + r0.height > window.innerHeight - 8) y0 = Math.max(8, e.clientY - r0.height - 14);
      p.style.left = x0 + 'px';
      p.style.top = y0 + 'px';
      return;
    }

    const head = '<div class="ht-head">' +
      '<b>' + from + ' – ' + to + '</b>' +
      '<span class="ht-total">合计 ' + fmt(total) + ' 分</span></div>';
    const platLine = '<div class="ht-plats">' + PLATS_TIP.filter(x => seg[x] > 0).map(x =>
      '<span class="ht-p"><i style="background:' + (C_USE[x]||'#4f8cff') + '"></i>' +
      esc(L_USE[x]||x) + ' ' + fmt(seg[x]) + '</span>').join('') + '</div>';
    const body = (() => {
      // 该 30 分钟区间内每个有消耗的具体时刻（mins 已在上面算好）
      if (!mins.length) {
        // 没有分钟级明细（后端未提供）→ 退回按平台显示
        return rows.map(o => {
          const share = o.credit / total * 100;
          return '<div class="ht-row"><span class="ht-t">' +
            (half ? '后30分' : '前30分') + '</span><span class="ht-pn">' +
            '<i class="ht-dot" style="background:' + (C_USE[o.platform]||'#4f8cff') + '"></i>' +
            esc(L_USE[o.platform]||o.platform) + '</span>' +
            '<span class="ht-c">' + fmt(o.credit) + '</span>' +
            '<span class="ht-s">' + share.toFixed(1) + '%</span></div>';
        }).join('');
      }
      // 同一分钟多平台合并
      const byMin = new Map();
      for (const r of mins) {
        if (!byMin.has(r.minute)) byMin.set(r.minute, { minute: r.minute, credit: 0, plats: {} });
        const o = byMin.get(r.minute);
        o.credit += r.credit;
        o.plats[r.platform] = (o.plats[r.platform] || 0) + r.credit;
      }
      return [...byMin.values()].sort((a, b) => a.minute - b.minute).map(o => {
        const share = o.credit / total * 100;
        const dots = PLATS_TIP.filter(x => o.plats[x] > 0).map(x =>
          '<i class="ht-dot" style="background:' + (C_USE[x]||'#4f8cff') + '"></i>').join('');
        const names = PLATS_TIP.filter(x => o.plats[x] > 0).map(x => L_USE[x]||x).join('/');
        return '<div class="ht-row"><span class="ht-t">' + String(hh).padStart(2,'0') + ':' +
          String(o.minute).padStart(2,'0') + '</span><span class="ht-pn">' + dots + esc(names) + '</span>' +
          '<span class="ht-c">' + fmt(o.credit) + '</span>' +
          '<span class="ht-s">' + share.toFixed(1) + '%</span></div>';
      }).join('');
    })();
    p.innerHTML = head + platLine + '<div class="ht-list">' + body + '</div>';

    p.style.display = 'block';
    // 定位：跟随鼠标，靠边时翻转
    const r = p.getBoundingClientRect();
    let x = e.clientX + 16, y = e.clientY + 14;
    if (x + r.width > window.innerWidth - 8) x = e.clientX - r.width - 14;
    if (y + r.height > window.innerHeight - 8) y = Math.max(8, e.clientY - r.height - 14);
    p.style.left = x + 'px';
    p.style.top = y + 'px';
  };
  const hide = () => {
    const p = document.getElementById('hourTip');
    if (p) p.style.display = 'none';
  };
  chart.addEventListener('mousemove', show);
  chart.addEventListener('mouseleave', hide);
  document.addEventListener('scroll', hide, { passive: true });
}

function renderAcquire(d){
  const box = $('acqBox');
  if(!d.acquire || !d.acquire.length){ box.innerHTML = '<p class="hint">无数据</p>'; return; }
  box.innerHTML = d.acquire.map(a =>
    '<div class="row">' +
    '<span class="nm">' + ptag(a.platform) + '</span>' +
    '<span class="fig g"><div class="n">' + fmt(a.granted) + '</div><div class="l">当日获取</div></span>' +
    '<span class="vs">/</span>' +
    '<span class="fig c"><div class="n">' + fmt(a.consumed) + '</div><div class="l">当日消耗</div></span>' +
    '</div>').join('');
  $('acqHint').innerHTML = '当日共获取 <b>' + fmt(d.grantedTotal) + '</b> 积分，实际消耗 <b>' +
    fmt(d.total) + '</b> 积分';
}

function renderBalance(d){
  const C = {WorkBuddy:'#4f8cff', Trae:'#34d399', MiniMax:'#fbbf24'};
  const total = d.balanceTotal || 0;
  const eq = d.equivalent || null;
  const t = eq && eq.totals ? eq.totals : null;
  $('balTag').textContent = d.accountCount + ' 个账号 · 合计 ' + fmt(total);
  const platRows = Object.entries(d.balanceByPlatform || {})
    .sort((a,b) => b[1]-a[1]);

  // 三个 KPI：剩余积分 / 折合 DS 官方等值（元）/ 折合可交付 token
  // 口径说明：系数来自受控实测（probe_*.mjs），换算用同一套 token 构成与闲忙分布。
  const prof = eq && eq.profile ? eq.profile : null;
  const dsY = eq && eq.dsOfficialYuanPerMillion ? eq.dsOfficialYuanPerMillion : null;
  let tip = '按平台自己的单价折算（系数为实测值）';
  if (prof && dsY) {
    tip = '输入 ' + (prof.cacheHitShareOfInput * 100).toFixed(0) + '% 缓存命中、输出占 ' +
      (prof.outputShare * 100).toFixed(2) + '%、每天 ' + prof.activeHours[0] + ':00–' + prof.activeHours[1] +
      ':00 消耗（高峰占 ' + prof.peakShare + '%）→ DeepSeek 官方 ' +
      dsY.mixed.toFixed(4) + ' 元/百万交付token（闲时 ' + dsY.idle.toFixed(4) + '）';
  }
  $('balStats').innerHTML =
    '<div class="kpi"><div class="k">剩余积分</div><div class="v">' + fmt(total) + '</div></div>' +
    '<div class="kpi"><div class="k">折合 DS 官方等值<small style="font-size:10px"> 元</small></div>' +
      '<div class="v" title="' + esc(tip) + '">' + (t ? fmt(t.officialYuan) : '—') + '</div></div>' +
    '<div class="kpi"><div class="k">折合可交付 token<small style="font-size:10px"> 亿</small></div>' +
      '<div class="v" title="' + esc(tip) + '">' + (t ? t.deliverableYiTokens.toFixed(1) : '—') + '</div></div>';

  // 分平台：积分 / 官方等值 / 可交付 token
  let h = '<div class="balPlat">' + platRows.map(([p,v]) => {
    const e = eq && eq.perPlatform ? eq.perPlatform[p] : null;
    const pp = d.perPlatform && d.perPlatform[p];
    return '<div class="row"><span class="nm"><span style="display:inline-block;width:8px;height:8px;' +
      'border-radius:2px;background:' + (C[p]||'#4f8cff') + ';margin-right:6px"></span>' + esc(p) +
      '<span style="color:#7d8fa8;font-size:11px;margin-left:6px">' +
        (pp && pp.runwayDays !== null && pp.runwayDays !== undefined ? pp.runwayDays + '天' : '—') + '</span>' +
      '</span><span class="amt">' + fmt(v) +
        (e ? '<span style="color:#7d8fa8;font-size:11px;margin-left:8px">≈ ' +
             fmt(e.officialYuan) + ' 元 · ' + e.deliverableYiTokens.toFixed(1) + '亿token</span>' : '') +
      '</span></div>';
  }).join('') + '</div>';

  // 余额 top 账号（桌面端两列并排）
  const top = (d.balanceByAccount || []).slice(0, 8);
  if(top.length){
    h += '<div class="balAcct"><div class="balTitle">余额最高的账号</div>';
    for(const a of top){
      h += '<div class="row"><span class="nm">' + esc(a.account) +
        ' ' + ptag(a.platform) + '</span>' +
        '<span class="amt">' + fmt(a.balance) + '</span></div>';
    }
    h += '</div>';
  }
  $('balBox').innerHTML = h;
}


function renderCompare(d){
  const box = $('cmpBox');
  if(!d.compare || !d.compare.length){ box.innerHTML = '<p class="hint">无数据</p>'; return; }
  box.innerHTML = d.compare.map(c => {
    let cls = 'same', txt = '持平';
    if(c.yesterday > 0){
      const pct = (c.today - c.yesterday) / c.yesterday * 100;
      if(pct > 0.5){ cls='up'; txt = '+'+pct.toFixed(0)+'%'; }
      else if(pct < -0.5){ cls='down'; txt = pct.toFixed(0)+'%'; }
    } else if(c.today > 0){ cls='up'; txt='新增'; }
    return '<div class="row"><span class="nm">'+ptag(c.platform)+'</span>' +
      '<span class="v"><span class="t">'+fmt(c.today)+'</span>' +
      '<span class="y">昨 '+fmt(c.yesterday)+'</span></span>' +
      '<span class="d '+cls+'">'+txt+'</span></div>';
  }).join('');
}

function renderExpiry(d){
  const box = $('expBox');
  $('expTag').textContent = '近 90 天 · ' + (d.expiryCount || 0) + ' 笔';
  if(!d.expiry || !d.expiry.length){
    box.innerHTML = '<p class="hint">近期没有到期积分</p>';
    $('expHint').textContent = '';
    return;
  }
  const C = {WorkBuddy:'#4f8cff', Trae:'#34d399', MiniMax:'#fbbf24'};
  box.innerHTML = d.expiry.slice(0,12).map(e => {
    const days = Math.round((Date.parse(e.date+'T00:00:00Z') - Date.now()) / 86400000);
    const tags = Object.entries(e.platforms).map(([p,v]) =>
      '<span style="background:' + (C[p]||'#4f8cff') + '22;color:' + (C[p]||'#4f8cff') + '">' +
      p + ' ' + fmt(v) + '</span>').join('');
    return '<div class="row"><span class="dt">'+esc(e.date.slice(5)) +
      '<small>' + (days >= 0 ? days + ' 天后' : '已过期') + ' · ' + e.count + ' 笔</small></span>' +
      '<span class="amt">'+fmt(e.amount)+'</span><span class="tags">'+tags+'</span></div>';
  }).join('');
  $('expHint').textContent = '合计 ' + fmt(d.expiryTotal) + ' 积分即将到期，请优先使用（按各平台积分包的剩余额度与到期时间统计，仅预警、非到期日承诺）';
}

// ---------- 趋势图（SVG 堆叠柱 + 总量折线） ----------
let TREND_DAYS = 0;   // 0 = 今日（默认）；7 / 30 = 区间趋势
let DASH = null;

function setTrend(n){
  TREND_DAYS = n;
  // 切到今日/近7天/近30天时，「近24小时」面板整体收起（两者互斥）
  if (H24_OPEN) {
    H24_OPEN = false;
    $('h24Card').classList.remove('on');
    $('h24Card').setAttribute('aria-expanded', 'false');
    $('h24Panel').classList.remove('open');
  }
  renderTrend();
  toast(n === 0 ? '已切换到今日' : '已切换近 ' + n + ' 天');
}

/** 今日视图：平台 → 账号 → 最费积分的对话 */
function renderToday(){
  const d = DASH;
  const plat = (d.byPlatform || []).filter(p => p.calls > 0 || p.credit > 0);
  const total = d.total || 0;
  const y = d.yesterday || {};

  $('tdTotal').innerHTML = fmt(total) + '<small>积分</small>';
  const diff = (y.total != null) ? (total - y.total) : null;
  $('tdCmp').innerHTML = '今日 ' + (d.calls || 0).toLocaleString('zh-CN') + ' 次调用'
    + (diff == null ? '' : ' · 较昨日 ' + (diff >= 0 ? '+' : '') + fmt(Math.round(diff * 100) / 100)
        + '（昨日 ' + fmt(y.total) + '）');

  // 平台条
  // MiniMax 的历史消耗不完整：服务 2026-12-10 才开始采集，且 12-10 当天的
  // 额度包增量因首见归零+覆盖 bug 丢失。趋势图里 MiniMax 的历史为 0 是
  // 「未采集」而非「没消耗」，必须标明，避免误读。
  const MM_HISTORY_NOTE = '（12-10 为官方余额重建，12-09 前未采集）';
  $('tdPlat').innerHTML = plat.length ? plat.map(p => {
    const share = total > 0 ? (p.credit / total * 100) : 0;
    const note = (p.platform === 'MiniMax' && TREND_DAYS > 0)
      ? '<small style="color:#c8a24a;margin-left:4px">' + MM_HISTORY_NOTE + '</small>' : '';
    return '<div class="prow"><span class="pn">' + ptag(L_USE[p.platform] || p.platform) + note + '</span>'
      + '<span class="pb"><i style="width:' + share.toFixed(1) + '%;background:'
      + (C_USE[p.platform] || '#4f8cff') + '"></i></span>'
      + '<span class="pv">' + fmt(p.credit) + '<small>' + (p.calls || 0) + '次</small></span></div>';
  }).join('') : '<p class="hint">今日暂无消耗</p>';

  // 账号明细
  const accts = (d.byAccount || []).slice().sort((a, b) => (b.credit || 0) - (a.credit || 0));
  $('tdAcct').innerHTML = accts.length ? accts.map(a => {
    const parts = String(a.key || '').split('/');
    const p = parts[0], acc = parts.slice(1).join('/');
    const share = total > 0 ? (a.credit / total * 100) : 0;
    return '<div class="arow"><span class="an">' + esc(acc || p)
      + '<em>' + ptag(L_USE[p] || p) + ' · ' + share.toFixed(1) + '%</em></span>'
      + '<span class="av">' + fmt(a.credit) + '<small>' + (a.calls || 0) + '次</small></span></div>';
  }).join('') : '<p class="hint">今日暂无消耗</p>';

  // 最费积分的对话（prompt = 平台侧记录的提问摘要）
  const tops = (d.topSessions || []).filter(x => (x.credit || 0) > 0).slice(0, 8);
  $('tdTop').innerHTML = tops.length ? tops.map(x => {
    const t = x.last_ts ? new Date(x.last_ts * 1000) : null;
    const hh = t ? String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0') : '';
    let q = String(x.prompt || '').replace(/\s+/g, ' ').trim();
    // Trae 平台的 user_input_preview 恒为占位符 "Prompt"，没有真实内容，不显示
    if (q === 'Prompt' || q === 'prompt') q = '';
    // 主机·会话名优先；映射缺失时回退到账号名
    // 会话名过长时截断并保留全文到 title，避免撑出卡片（移动端尤甚）
    const label = String(x.display || x.account || '');
    const short = label.length > 24 ? label.slice(0, 23) + '…' : label;
    return '<div class="srow"><div class="sh">'
      + '<span class="sp" title="' + esc(label) + '"><span class="badge" style="background:'
      + (C_USE[x.platform] || '#4f8cff') + '22;color:' + (C_USE[x.platform] || '#4f8cff') + '">'
      + esc(L_USE[x.platform] || x.platform) + '</span> ' + esc(short) + '</span>'
      + '<span class="sv">' + fmt(x.credit) + '</span></div>'
      + (q ? '<div class="sq">' + esc(q.slice(0, 110)) + '</div>' : '')
      + '<div class="sm">' + esc(x.model || '') + (hh ? ' · ' + hh : '')
      + ' · ' + (x.calls || 1) + ' 次</div></div>';
  }).join('') : '<p class="hint">今日暂无可展示的对话</p>';
}

function drawTrend(boxId, legendId, rows, keys, colors, labels) {
  const box = $(boxId);
  if(!rows.length){ box.innerHTML = '<p class="hint">暂无数据</p>'; return null; }

  const W = 720, H = 200, PL = 42, PR = 10, PT = 12, PB = 26;
  const iw = W - PL - PR, ih = H - PT - PB;
  const max = Math.max(1, ...rows.map(r => keys.reduce((a,k)=>a+(r[k]||0),0)));
  const niceMax = niceCeil(max);
  const n = rows.length;
  const bw = Math.max(2, Math.min(28, iw / n * 0.66));
  const step = iw / n;

  let bars = '', linePts = '';
  rows.forEach((r, i) => {
    const x = PL + step * i + (step - bw) / 2;
    let acc = 0;
    for(const k of keys){
      const v = r[k] || 0;
      if(v <= 0) continue;
      const h = v / niceMax * ih;
      const y = PT + ih - (acc / niceMax * ih) - h;
      bars += '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + bw.toFixed(1) +
        '" height="' + Math.max(1,h).toFixed(1) + '" fill="' + colors[k] + '" rx="2"><title>' +
        esc(r.date) + ' ' + labels[k] + ' = ' + fmt(v) + '</title></rect>';
      acc += v;
    }
    const cx = PL + step * i + step / 2;
    const cy = PT + ih - (acc / niceMax * ih);
    linePts += (i ? ' L' : 'M') + cx.toFixed(1) + ',' + cy.toFixed(1);
  });

  const area = 'M' + PL + ',' + (PT+ih) + ' L' + linePts.slice(1) + ' L' +
    (PL + step * (n-1) + step/2).toFixed(1) + ',' + (PT+ih) + ' Z';

  let grid = '';
  for(let g=0; g<=4; g++){
    const v = niceMax * g / 4;
    const y = PT + ih - ih * g / 4;
    grid += '<line x1="' + PL + '" y1="' + y.toFixed(1) + '" x2="' + (W-PR) + '" y2="' + y.toFixed(1) +
      '" stroke="rgba(255,255,255,.07)" stroke-width="1"/>' +
      '<text x="' + (PL-6) + '" y="' + (y+3.5).toFixed(1) + '" fill="#93a4bf" font-size="10" text-anchor="end">' +
      (v >= 1000 ? (v/1000).toFixed(1)+'k' : Math.round(v)) + '</text>';
  }

  let xlab = '';
  const every = Math.max(1, Math.ceil(n / 6));
  rows.forEach((r, i) => {
    if(i % every !== 0 && i !== n-1) return;
    const cx = PL + step * i + step / 2;
    xlab += '<text x="' + cx.toFixed(1) + '" y="' + (H-8) + '" fill="#93a4bf" font-size="10" text-anchor="middle">' +
      esc(r.date.slice(5)) + '</text>';
  });

  box.innerHTML =
    '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img">' +
    '<defs><linearGradient id="ag' + boxId + '" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="#4f8cff" stop-opacity=".26"/>' +
    '<stop offset="100%" stop-color="#4f8cff" stop-opacity="0"/></linearGradient></defs>' +
    grid + '<path d="' + area + '" fill="url(#ag' + boxId + ')"/>' + bars +
    '<path d="' + linePts + '" fill="none" stroke="#8ab4ff" stroke-width="1.6" ' +
    'stroke-linejoin="round" stroke-linecap="round" opacity=".85"/>' + xlab + '</svg>';

  const sums = {};
  for(const k of keys) sums[k] = rows.reduce((a,r)=>a+(r[k]||0),0);
  const tot = Object.values(sums).reduce((a,b)=>a+b,0) || 1;
  $(legendId).innerHTML = keys.map(k =>
    '<span><i style="background:' + colors[k] + '"></i>' + labels[k] + ' ' + fmt(sums[k]) +
    '（' + (sums[k]/tot*100).toFixed(0) + '%）</span>').join('');

  const sum = Object.values(sums).reduce((a,b)=>a+b,0);
  const active = rows.filter(r => keys.reduce((a,k)=>a+(r[k]||0),0) > 0);
  const avg = active.length ? sum/active.length : 0;
  const peak = rows.reduce((m,r) => {
    const t = keys.reduce((a,k)=>a+(r[k]||0),0);
    return t > (m?.t ?? -1) ? {t, date:r.date} : m;
  }, null);
  return { sum, avg, peak };
}

const C_USE = {WorkBuddy:'#4f8cff', Trae:'#34d399', MiniMax:'#fbbf24'};
const L_USE = {WorkBuddy:'WorkBuddy', Trae:'Trae', MiniMax:'MiniMax'};
const C_GET = {gWorkBuddy:'#4f8cff', gTrae:'#34d399', gMiniMax:'#fbbf24'};
const L_GET = {gWorkBuddy:'WorkBuddy', gTrae:'Trae', gMiniMax:'MiniMax'};

/**
 * 「近 24 小时」卡片：展开后画 24 根整点柱，每根按平台分色堆叠。
 * 窗口是「此刻往前 24 小时」，跨天连续（不是今日 0 点起算）。
 */
const H24_PLATS = ['WorkBuddy','Trae','MiniMax'];
let H24_OPEN = false;

function toggleH24(){
  H24_OPEN = !H24_OPEN;
  const c = $('h24Card');
  c.classList.toggle('on', H24_OPEN);
  c.setAttribute('aria-expanded', String(H24_OPEN));
  $('h24Panel').classList.toggle('open', H24_OPEN);
  // 「近24小时」与 今日/近7天/近30天 互斥：点它时取消其它按钮的高亮
  if (H24_OPEN) {
    document.querySelectorAll('.trend button[data-d]').forEach(b => b.classList.remove('on'));
  }
  if (H24_OPEN) renderH24();
}

/** 近24小时时段分布：48 根 30 分钟柱，与「今日时段分布」同构 */
function renderH24(){
  const d = DASH;
  if (!d) return;
  const rows = d.rolling24hHalfHours || [];
  const sum = d.rolling24hTotal || 0;
  $('h24Sum').textContent = fmt(sum) + ' 积分';

  const PLATS = H24_PLATS;
  let smax = 0;
  for (const r of rows) smax = Math.max(smax, r.credit || 0);
  smax = Math.max(1, smax);

  let bars = '';
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const total = r.credit || 0;
    const seg = r.platforms || {};
    const totalPct = total > 0 ? Math.max(4, total / smax * 100) : 0;
    let inner = '';
    for (const p of PLATS) {
      const v = seg[p] || 0;
      if (v <= 0) continue;
      const sh = total > 0 ? (v / total * 100).toFixed(1) : '0';
      inner += '<b style="height:' + sh + '%;background:' + (C_USE[p] || '#4f8cff') + '"></b>';
    }
    bars += '<span class="slot" data-h24="' + i + '">' +
      '<i class="' + (total > 0 ? 'stack' : 'zero') + '" style="height:' + totalPct.toFixed(1) + '%">' +
      inner + '</i></span>';
  }
  $('h24Bars').innerHTML = bars;
  bindH24Tip();

  // 时间轴：起点 / +6h / +12h / +18h / 终点
  const at = (i) => rows[i] ? rows[i].label : '—';
  $('h24AxStart').textContent = at(0);
  $('h24Ax6').textContent = at(Math.floor(rows.length * 0.25));
  $('h24Ax12').textContent = at(Math.floor(rows.length * 0.5));
  $('h24Ax18').textContent = at(Math.floor(rows.length * 0.75));
  $('h24AxEnd').textContent = at(rows.length - 1);

  const tot = {};
  for (const p of H24_PLATS) tot[p] = 0;
  for (const r of rows) for (const p of H24_PLATS) tot[p] += (r.platforms || {})[p] || 0;
  $('h24Sub').textContent = H24_PLATS.filter(p => tot[p] > 0)
    .map(p => L_USE[p] + ' ' + fmt(tot[p])).join(' · ') || '暂无消耗';
}

/** 近24小时 30 分钟柱的悬停明细，复用「今日时段分布」的 hourtip 浮层 */
let H24_TIP_BOUND = false;
function bindH24Tip(){
  const bars = $('h24Bars');
  if (!bars || H24_TIP_BOUND) return;
  H24_TIP_BOUND = true;
  const ensure = () => {
    let p = document.getElementById('hourTip');
    if (!p) {
      p = document.createElement('div');
      p.id = 'hourTip';
      p.className = 'hourtip';
      document.body.appendChild(p);
    }
    return p;
  };
  const hide = () => {
    const p = document.getElementById('hourTip');
    if (p) p.style.display = 'none';
  };
  const show = (e) => {
    const slot = e.target.closest && e.target.closest('[data-h24]');
    if (!slot) return hide();
    const d = DASH;
    if (!d) return hide();
    const i = Number(slot.getAttribute('data-h24'));
    const r = (d.rolling24hHalfHours || [])[i];
    if (!r) return hide();
    const seg = r.platforms || {};
    const total = r.credit || 0;
    const toH = r.half ? (r.hour + 1) % 24 : r.hour;
    const endLabel = String(toH).padStart(2,'0') + ':' + (r.half ? '00' : '30');
    const p = ensure();
    const head = '<div class="ht-head"><b>' + esc(r.date || '') + ' ' + r.label + ' – ' + endLabel + '</b>' +
      '<span class="ht-total">合计 ' + fmt(total) + ' 分</span></div>';
    const platLine = '<div class="ht-plats">' +
      (total > 0 ? H24_PLATS.filter(x => (seg[x] || 0) > 0).map(x =>
        '<span class="ht-p"><i style="background:' + (C_USE[x]||'#4f8cff') + '"></i>' +
        esc(L_USE[x]||x) + ' ' + fmt(seg[x]) + ' · ' + (seg[x] / total * 100).toFixed(1) + '%</span>').join('')
        : '<span style="color:var(--dim)">该时段无积分消耗</span>') + '</div>';
    // 该 30 分钟区间内每个有消耗的具体时刻
    const lo = r.half ? 30 : 0, hi = r.half ? 60 : 30;
    const mins = (d.rolling24hMinutes || []).filter(m =>
      m.date === r.date && m.hour === r.hour && m.minute >= lo && m.minute < hi && m.credit > 0);
    let body = '';
    if (mins.length) {
      const byMin = new Map();
      for (const m of mins) {
        if (!byMin.has(m.minute)) byMin.set(m.minute, { minute: m.minute, credit: 0, plats: {} });
        const o = byMin.get(m.minute);
        o.credit += m.credit;
        o.plats[m.platform] = (o.plats[m.platform] || 0) + m.credit;
      }
      body = '<div class="ht-list">' + [...byMin.values()].sort((a,b)=>a.minute-b.minute).map(o => {
        const share = o.credit / total * 100;
        const dots = H24_PLATS.filter(x => o.plats[x] > 0).map(x =>
          '<i class="ht-dot" style="background:' + (C_USE[x]||'#4f8cff') + '"></i>').join('');
        const names = H24_PLATS.filter(x => o.plats[x] > 0).map(x => L_USE[x]||x).join('/');
        return '<div class="ht-row"><span class="ht-t">' + String(r.hour).padStart(2,'0') + ':' +
          String(o.minute).padStart(2,'0') + '</span><span class="ht-pn">' + dots + esc(names) + '</span>' +
          '<span class="ht-c">' + fmt(o.credit) + '</span>' +
          '<span class="ht-s">' + share.toFixed(1) + '%</span></div>';
      }).join('') + '</div>';
    }
    p.innerHTML = head + platLine + body;
    p.style.display = 'block';
    const r0 = p.getBoundingClientRect();
    let x = e.clientX + 16, y = e.clientY + 14;
    if (x + r0.width > window.innerWidth - 8) x = e.clientX - r0.width - 14;
    if (y + r0.height > window.innerHeight - 8) y = Math.max(8, e.clientY - r0.height - 14);
    p.style.left = x + 'px';
    p.style.top = y + 'px';
  };
  let touchTimer = null;
  bars.addEventListener('pointermove', show, { passive: true });
  bars.addEventListener('pointerdown', (e) => {
    show(e);
    if (e.pointerType === 'touch') {
      if (touchTimer) clearTimeout(touchTimer);
      touchTimer = setTimeout(hide, 2600);
    }
  }, { passive: true });
  bars.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') hide(); }, { passive: true });
  bars.addEventListener('pointercancel', hide, { passive: true });
  bars.addEventListener('scroll', hide, { passive: true });
}

function renderH24(){
  const d = DASH;
  if (!d) return;
  const rows = d.rolling24hHalfHours || [];
  const sum = d.rolling24hTotal || 0;
  $('h24Sum').textContent = fmt(sum) + ' 积分';

  let smax = 0;
  for (const r of rows) smax = Math.max(smax, r.credit || 0);
  smax = Math.max(1, smax);

  let bars = '';
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const total = r.credit || 0;
    const seg = r.platforms || {};
    const totalPct = total > 0 ? Math.max(4, total / smax * 100) : 0;
    let inner = '';
    for (const p of H24_PLATS) {
      const v = seg[p] || 0;
      if (v <= 0) continue;
      const sh = total > 0 ? (v / total * 100).toFixed(1) : '0';
      inner += '<b style="height:' + sh + '%;background:' + (C_USE[p] || '#4f8cff') + '"></b>';
    }
    bars += '<span class="slot" data-h24="' + i + '">' +
      '<i class="' + (total > 0 ? 'stack' : 'zero') + '" style="height:' + totalPct.toFixed(1) + '%">' +
      inner + '</i></span>';
  }
  $('h24Bars').innerHTML = bars;
  bindH24Tip();

  const at = (i) => rows[i] ? rows[i].label : '—';
  $('h24AxStart').textContent = at(0);
  $('h24Ax6').textContent = at(Math.floor(rows.length * 0.25));
  $('h24Ax12').textContent = at(Math.floor(rows.length * 0.5));
  $('h24Ax18').textContent = at(Math.floor(rows.length * 0.75));
  $('h24AxEnd').textContent = at(rows.length - 1);

  const tot = {};
  for (const p of H24_PLATS) tot[p] = 0;
  for (const r of rows) for (const p of H24_PLATS) tot[p] += (r.platforms || {})[p] || 0;
  $('h24Sub').textContent = H24_PLATS.filter(p => tot[p] > 0)
    .map(p => L_USE[p] + ' ' + fmt(tot[p])).join(' · ') || '暂无消耗';
}

function renderTrend(){
  if(!DASH) return;
  document.querySelectorAll('.trend button[data-d]').forEach(b =>
    b.classList.toggle('on', Number(b.dataset.d) === TREND_DAYS));
  if(TREND_DAYS === 0){
    $('todayView').hidden = false;
    $('trendView').hidden = true;
    renderToday();
    return;
  }
  $('todayView').hidden = true;
  $('trendView').hidden = false;
  const rows = (DASH.trend || []).slice(-TREND_DAYS);
  $('trendTag').textContent = '近 ' + TREND_DAYS + ' 天 · ' + rows.length + ' 个数据点';
  $('gTrendTag').textContent = '近 ' + TREND_DAYS + ' 天';

  const u = drawTrend('trendBox','trendLegend', rows, ['WorkBuddy','Trae','MiniMax'], C_USE, L_USE);
  if(u){
    $('tSum').innerHTML = fmt(u.sum) + '<small> 积分</small>';
    $('tAvg').innerHTML = fmt(u.avg) + '<small> /天</small>';
    $('tPeak').innerHTML = u.peak ? esc(u.peak.date.slice(5)) + ' · ' + fmt(u.peak.t) : '—';
  }
  const g = drawTrend('gTrendBox','gTrendLegend', rows, ['gWorkBuddy','gTrae','gMiniMax'], C_GET, L_GET);
  if(g){
    $('gSum').innerHTML = fmt(g.sum) + '<small> 积分</small>';
    $('gAvg').innerHTML = fmt(g.avg) + '<small> /天</small>';
    $('gPeak').innerHTML = g.peak ? esc(g.peak.date.slice(5)) + ' · ' + fmt(g.peak.t) : '—';
  }
}

function niceCeil(v){
  if(v <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / mag;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * mag;
}

let autoRefreshTimer = null;
function startAutoRefresh(){
  if(autoRefreshTimer) clearInterval(autoRefreshTimer);
  // 每小时自动刷新一次看板（30 天窗口随新数据滚动，结果随之更新）
  autoRefreshTimer = setInterval(() => { loadAll().catch(() => {}); }, 3600 * 1000);
}

async function loadAll(){
  try{
    const d = await api('/api/dashboard');
    DASH = d;
    renderHero(d);
    renderH24();
    renderTrend();
    renderCompare(d);
    renderAcquire(d);
    renderBalance(d);
    renderExpiry(d);
    $('status').textContent = '已更新 ' + new Date().toLocaleTimeString('zh-CN',{hour12:false});
    $('status').className = 'pill ok';

    $('balCount').textContent = d.accountCount + ' 个账号 · 余额合计 ' + fmt(d.balanceTotal);
    $('balances').innerHTML = table((await api('/api/balances')).data,
      ['platform','account','balance','status']);
    $('expiring').innerHTML = table((await api('/api/expiring?days=7')).data,
      ['platform','account','balance','nearest_expiry_ms']);
    $('dModel').innerHTML = table(d.byModel, ['key','credit','calls']);
    $('dAccount').innerHTML = table(d.byAccount, ['key','credit','calls']);
    $('history').innerHTML = table((await api('/api/poll/history')).data,
      ['started_at','elapsed_ms','trae_rows','wb_rows','mm_rows','balance_rows']);
    $('creds').innerHTML = table((await api('/api/credentials')).data,
      ['platform','account','masked','expiresAtMs']);
    $('audit').innerHTML = table((await api('/api/audit?limit=50')).data,
      ['ts','actor','kind','action','ok']);
  }catch(e){
    $('status').textContent = String(e).slice(0,40);
    $('status').className = 'pill bad';
  }
}

async function query(){
  const q = new URLSearchParams({
    group: $('group').value, platform: $('platform').value,
    from: $('from').value, to: $('to').value, limit: 2000 });
  const box = $('result');
  try{
    const rows = (await api('/api/query?'+q)).data || [];
    if(!rows.length){ box.innerHTML = '<p class="hint">该范围内无数据</p>'; return; }
    // 渲染成可读表格，而不是原始 JSON
    const cols = Object.keys(rows[0]);
    const label = {key:'分组', credit:'消耗积分', calls:'调用次数',
      cache_read:'缓存读', cache_write:'缓存写', input_tokens:'输入token', output_tokens:'输出token'};
    const shown = rows.slice(0, 300);
    let h = '<div class="tablewrap"><table><thead><tr>' +
      cols.map(c => '<th>' + esc(label[c] || c) + '</th>').join('') + '</tr></thead><tbody>';
    for(const r of shown){
      h += '<tr>' + cols.map(c => {
        const v = r[c]; const isNum = typeof v === 'number';
        return '<td' + (isNum ? ' class="num"' : '') + '>' + esc(isNum ? fmt(v) : v) + '</td>';
      }).join('') + '</tr>';
    }
    h += '</tbody></table></div>';
    h += '<p class="hint">共 ' + rows.length + ' 组' +
      (rows.length > shown.length ? '，显示前 ' + shown.length + ' 组' : '') + '</p>';
    box.innerHTML = h;
  }catch(e){ box.innerHTML = '<p class="hint">' + esc(String(e)) + '</p>'; }
}
function queryToday(){ const d=cstDate(Date.now()); $('from').value=d; $('to').value=d; query(); }
function query7d(){ $('from').value=cstDate(Date.now()-6*86400000); $('to').value=cstDate(Date.now()); query(); }
async function refresh(){ await loadAll(); toast('已刷新'); }
async function pollNow(){
  try{ const r = await api('/api/poll/now',{method:'POST'});
    toast('轮询完成 · ' + (r.elapsed/1000).toFixed(1) + 's · ' + (r.rows||0) + ' 行');
    loadAll();
  }catch(e){ toast(String(e).slice(0,60)); }
}
async function createKey(){
  try{
    const r = await fetch('/api/keys', {method:'POST', headers:{'Content-Type':'application/json',
      Authorization:'Bearer '+TOKEN}, body: JSON.stringify({
      name: $('keyName').value || 'key', scopes: $('keyScope').value.split(',')}), cache:'no-store'});
    const j = await r.json();
    if(j.secret){
      $('keyOut').textContent = '请立即保存（只显示这一次）：\\n\\n' + j.secret +
        '\\n\\nID: ' + j.id + '\\n权限: ' + (j.scopes||[]).join(',');
      $('keyName').value=''; loadKeys(); toast('API Key 已创建');
    } else $('keyOut').textContent = JSON.stringify(j);
  }catch(e){ $('keyOut').textContent = String(e); }
}
let MM_SESSION = null;
async function startMMLogin(){
  const out = $('mmLoginOut');
  out.textContent = '正在申请设备码…';
  try{
    const r = await fetch('/api/login/minimax/start', {method:'POST',
      headers:{'Content-Type':'application/json', Authorization:'Bearer '+TOKEN},
      body: JSON.stringify({label: ''}), cache:'no-store'});
    const j = await r.json();
    if(j.error){ out.textContent = '失败：' + j.error; return; }
    MM_SESSION = j;
    out.innerHTML = '请在浏览器打开下面的链接并输入验证码：\\n\\n' +
      (j.verificationUriComplete || j.verificationUri) + '\\n\\n' +
      '验证码：' + (j.userCode || '(见链接)') + '\\n\\n' +
      '有效期 ' + j.expiresInSec + ' 秒。授权后点「检查登录状态」。';
    toast('设备码已生成');
  }catch(e){ out.textContent = String(e); }
}
async function pollMMLogin(){
  const out = $('mmLoginOut');
  if(!MM_SESSION){ out.textContent = '请先点「获取设备码」'; return; }
  try{
    const r = await fetch('/api/login/minimax/poll', {method:'POST',
      headers:{'Content-Type':'application/json', Authorization:'Bearer '+TOKEN},
      body: JSON.stringify({sessionId: MM_SESSION.sessionId}), cache:'no-store'});
    const j = await r.json();
    if(j.state === 'signed-in'){
      out.textContent = '登录成功：账号 ' + j.account + '（' + j.masked + '）\\n已写入本机凭据池，与本机 DSH 互不影响。';
      MM_SESSION = null; toast('登录成功'); loadAll(); startAutoRefresh();
    } else {
      out.textContent = j.state + '：' + (j.message || '');
      if(j.state === 'expired' || j.state === 'denied') MM_SESSION = null;
    }
  }catch(e){ out.textContent = String(e); }
}

async function loadKeys(){
  try{ $('keyList').innerHTML = table((await api('/api/keys')).data,
    ['id','name','scopes','prefix','lastUsedAt','revoked']); }
  catch(e){ $('keyList').innerHTML = '<p class="hint">'+esc(String(e))+'</p>'; }
}

(async ()=>{
  if(TOKEN){
    // 本地仍在有效期内 → 先直接显示主界面，绝不闪登录框。
    // 校验放到后台：401 时才退回登录（token 被服务端重置/吊销的情况）。
    showApp();
    try{
      await api('/api/dashboard', { silent401: true });
      loadAll(); loadKeys();
    }catch(e){
      // 只有服务端明确返回 401 才退回登录；网络抖动不打断界面
      if(e && e.status === 401) logout();
    }
  } else showLogin();
})();

// 窗口尺寸变化时更新「近24小时」的滑动提示（窄屏才显示）
let H24_RT = null;
window.addEventListener('resize', () => {
  if (!H24_OPEN) return;
  clearTimeout(H24_RT);
  H24_RT = setTimeout(renderH24, 150);
});
</script>
</body>
</html>`;
}
