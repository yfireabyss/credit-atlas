// Credit Atlas：零依赖服务端内嵌的统一账号与模型控制台。
// 本文件只负责返回 HTML；所有业务数据均来自 /api/platform/* 实时接口。
export function consoleHtml({ adminUser, apiBase } = {}) {
  const boot = JSON.stringify({ adminUser: String(adminUser || '管理员'), apiBase: String(apiBase || '') }).replace(/</g, '\\u003c');
  return String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#080b12">
<meta name="color-scheme" content="dark">
<meta name="format-detection" content="telephone=no">
<title>Credit Atlas / 统一账号与模型控制台</title>
<style>
:root{--bg:#0a0d11;--panel:#12171d;--panel2:#171d25;--panel3:#1d242d;--line:#252e39;--line2:#33404f;--text:#eef2f6;--muted:#8d99a8;--faint:#5c6877;--mint:#7fe3c4;--mint2:#2fbf98;--blue:#86b6ff;--violet:#b6a4ff;--amber:#f2c76b;--red:#ff8a93;--cyan:#76d6e8;--sidebar:272px;--radius:14px;--shadow:0 24px 70px rgba(0,0,0,.4);--display:'Fraunces','Songti SC','Noto Serif SC',ui-serif,Georgia,serif;--body:'IBM Plex Sans','PingFang SC','Noto Sans SC',ui-sans-serif,system-ui,sans-serif;--mono:'IBM Plex Mono',ui-monospace,SFMono-Regular,Consolas,monospace}
*{box-sizing:border-box}html{background:var(--bg);scroll-behavior:smooth}body{margin:0;color:var(--text);background:radial-gradient(ellipse 80% 50% at 78% -12%,rgba(127,227,196,.08),transparent 62%),radial-gradient(ellipse 55% 40% at 0% 100%,rgba(134,182,255,.05),transparent 70%),var(--bg);font:14px/1.6 var(--body);-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}button,input,select,textarea{font:inherit}button,a,input,select,textarea{-webkit-tap-highlight-color:transparent}button{color:inherit}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--mint);outline-offset:2px}a{color:inherit;text-decoration:none}[hidden]{display:none!important}::selection{background:rgba(115,226,189,.24)}::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-thumb{background:#2a3546;border-radius:20px}::-webkit-scrollbar-track{background:transparent}.mono,.num{font-variant-numeric:tabular-nums}.mono{font-family:var(--mono)}.mono{font-family:"SFMono-Regular",Consolas,"Liberation Mono",monospace}.muted{color:var(--muted)}.faint{color:var(--faint)}.small{font-size:12px}.danger-text{color:var(--red)!important}.ok-text{color:var(--mint)!important}.ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
/* 登录 */
.login-screen{min-height:100dvh;display:grid;place-items:center;padding:28px;position:relative;overflow:hidden;background:radial-gradient(circle at 24% 22%,rgba(115,226,189,.09),transparent 28%),radial-gradient(circle at 78% 70%,rgba(120,169,255,.07),transparent 32%)}.login-screen:before{content:"";position:absolute;inset:0;pointer-events:none;opacity:.16;background-image:linear-gradient(rgba(255,255,255,.055) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.055) 1px,transparent 1px);background-size:54px 54px;mask-image:linear-gradient(to bottom,black,transparent 88%)}.login-wrap{width:min(1060px,100%);display:grid;grid-template-columns:1.25fr .75fr;position:relative;border:1px solid var(--line);border-radius:24px;overflow:hidden;background:rgba(12,17,26,.94);box-shadow:var(--shadow)}.login-art{padding:56px 52px;min-height:540px;display:flex;flex-direction:column;justify-content:space-between;border-right:1px solid var(--line);background:linear-gradient(145deg,rgba(115,226,189,.045),transparent 55%)}.login-art h1{font-size:clamp(34px,4.2vw,58px);font-weight:540;line-height:1.09;letter-spacing:-2px;margin:56px 0 20px;max-width:490px}.login-art h1 em{font-style:normal;color:var(--mint)}.login-art p{max-width:430px;color:var(--muted);font-size:15px}.orbit{width:84px;height:84px;color:var(--mint)}.login-meta{display:flex;gap:24px;color:var(--faint);font-size:11px;letter-spacing:1.5px;text-transform:uppercase}.login-box{padding:52px 38px;display:flex;flex-direction:column;justify-content:center}.login-box h2{font-size:23px;margin:26px 0 6px}.login-box>p{color:var(--muted);margin:0 0 30px}.login-foot{text-align:center;color:var(--faint);font-size:12px;margin-top:24px}
/* 框架 */
.skip-link{position:absolute;left:12px;top:-48px;z-index:200;padding:9px 14px;border-radius:8px;background:var(--mint);color:#062018;font-size:12px;font-weight:600;text-decoration:none;transition:top .15s}
.skip-link:focus{top:12px}
:focus-visible{outline:2px solid var(--mint);outline-offset:2px;border-radius:6px}
button,a,select,input,textarea{touch-action:manipulation}
.modal-layer,.drawer-mask,.sidebar{overscroll-behavior:contain}
@media (prefers-reduced-motion: reduce){*,*:before,*:after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
.app{min-height:100dvh}.sidebar{position:fixed;inset:0 auto 0 0;width:var(--sidebar);z-index:40;background:rgba(11,15,23,.97);border-right:1px solid var(--line);display:flex;flex-direction:column;padding:24px 16px 18px;backdrop-filter:blur(22px)}.brand{display:flex;align-items:center;gap:11px;padding:0 9px 25px}.brand-mark{width:35px;height:35px;flex:none;color:var(--mint)}.brand-name{font-family:var(--display);font-size:19px;font-weight:600;letter-spacing:-.3px}.brand-sub{font-size:9px;color:var(--muted);letter-spacing:1.55px;margin-top:1px}.nav-label{padding:16px 12px 7px;font-family:var(--mono);font-size:9.5px;letter-spacing:1.6px;color:var(--faint);text-transform:uppercase}.nav{display:grid;gap:4px}.nav-btn{border:0;background:transparent;width:100%;display:flex;align-items:center;gap:12px;padding:11px 12px;border-radius:10px;color:var(--muted);cursor:pointer;text-align:left;min-height:44px;transition:background .18s,color .18s}.nav-btn svg{width:18px;height:18px;flex:none}.nav-btn:hover{background:rgba(255,255,255,.035);color:var(--text)}.nav-btn.active{color:var(--text);background:linear-gradient(90deg,rgba(127,227,196,.13),rgba(127,227,196,.03));box-shadow:inset 2px 0 0 var(--mint)}.nav-btn.active:after{content:"";width:5px;height:5px;border-radius:50%;background:var(--mint);margin-left:auto;box-shadow:0 0 10px var(--mint)}.sidebar-bottom{margin-top:auto;padding-top:20px}.legacy-card{padding:14px;border:1px solid var(--line);border-radius:12px;background:linear-gradient(135deg,rgba(255,255,255,.025),transparent);margin-bottom:15px}.legacy-card b{display:block;font-size:12px;margin-bottom:4px}.legacy-card p{font-size:11px;color:var(--muted);margin:0 0 9px}.legacy-card a{font-size:11px;color:var(--mint);display:flex;align-items:center;gap:5px}.operator{display:flex;align-items:center;gap:10px;padding:10px 8px}.avatar{width:32px;height:32px;border-radius:10px;display:grid;place-items:center;background:linear-gradient(135deg,#27493f,#172c29);color:var(--mint);font-size:12px;border:1px solid rgba(115,226,189,.16)}.operator-info{min-width:0;flex:1}.operator-info b{display:block;font-size:12px}.operator-info span{display:block;font-size:10px;color:var(--faint)}.icon-btn{width:36px;height:36px;min-width:36px;padding:0;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--muted);cursor:pointer;display:inline-grid;place-items:center}.icon-btn:hover{color:var(--text);border-color:var(--line);background:var(--panel2)}.icon-btn svg{width:17px;height:17px}.shell{margin-left:var(--sidebar);min-height:100dvh}.topbar{height:64px;position:sticky;top:0;z-index:25;border-bottom:1px solid rgba(37,46,57,.85);background:rgba(10,13,17,.78);backdrop-filter:blur(18px);display:flex;align-items:center;padding:0 32px;gap:14px}.topbar-title{flex:1;min-width:0}.topbar-title .eyebrow{font-size:10px;color:var(--faint);letter-spacing:1.2px}.topbar-title h2{font-size:14px;margin:1px 0 0;font-weight:560;letter-spacing:.1px}.top-actions{display:flex;align-items:center;gap:9px}.live-chip{height:32px;display:flex;align-items:center;gap:7px;border:1px solid var(--line);border-radius:99px;padding:0 11px;color:var(--muted);font-size:11px}.live-dot{width:6px;height:6px;border-radius:50%;background:var(--mint);box-shadow:0 0 9px rgba(115,226,189,.55)}.menu-toggle{display:none}.content{width:100%;max-width:1500px;margin:0 auto;padding:34px 36px 64px}.page-head{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;margin-bottom:22px;padding-bottom:18px;border-bottom:1px solid rgba(37,46,57,.6)}.page-head h1{font-family:var(--display);font-size:32px;font-weight:560;letter-spacing:-.5px;margin:0 0 6px;text-wrap:balance}.page-head p{color:var(--muted);margin:0;font-size:13px;max-width:62ch;text-wrap:pretty}.page-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}.mobile-nav{display:none}.drawer-mask{display:none}
/* 组件 */
.btn{border:1px solid var(--line2);background:var(--panel2);border-radius:9px;min-height:38px;padding:8px 13px;display:inline-flex;align-items:center;justify-content:center;gap:7px;font-size:12px;font-weight:550;cursor:pointer;white-space:nowrap;transition:filter .15s,transform .15s,border-color .15s}.btn:hover{filter:brightness(1.15);border-color:#41516a}.btn:active{transform:translateY(1px)}.btn svg{width:15px;height:15px}.btn.primary{background:var(--mint);border-color:var(--mint);color:#09241c}.btn.subtle{background:transparent;border-color:var(--line);color:var(--muted)}.btn.danger{background:rgba(255,135,145,.07);border-color:rgba(255,135,145,.25);color:var(--red)}.btn.small-btn{min-height:30px;padding:5px 9px;font-size:11px}.btn.block{width:100%;min-height:43px}.btn:disabled,.icon-btn:disabled{cursor:wait;opacity:.58;transform:none}.spinner{width:14px;height:14px;border:1.7px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin .7s linear infinite;flex:none}@keyframes spin{to{transform:rotate(360deg)}}.card{background:linear-gradient(160deg,rgba(24,31,40,.9),rgba(15,20,27,.96) 62%);border:1px solid var(--line);border-radius:var(--radius);min-width:0;box-shadow:inset 0 1px 0 rgba(255,255,255,.025),0 1px 0 rgba(0,0,0,.2)}.card-head{padding:16px 20px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:12px}.card-head h3{font-size:13px;margin:0;font-weight:600}.card-head p{font-size:11px;color:var(--muted);margin:2px 0 0}.card-body{padding:18px 20px}.section-grid{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(320px,.9fr);gap:16px;margin-top:16px}.kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px}.kpi{position:relative;overflow:hidden;padding:20px;min-height:142px}.kpi:after{content:"";position:absolute;right:-30px;top:-35px;width:100px;height:100px;border-radius:50%;background:var(--glow,rgba(115,226,189,.04));filter:blur(5px)}.kpi-top{display:flex;justify-content:space-between;align-items:center;color:var(--muted);font-size:11px}.kpi-icon{width:29px;height:29px;border:1px solid var(--line);border-radius:8px;display:grid;place-items:center;color:var(--accent,var(--mint));background:rgba(255,255,255,.02)}.kpi-icon svg{width:15px;height:15px}.kpi-value{font-family:var(--display);font-size:36px;font-weight:560;line-height:1.08;letter-spacing:-.8px;margin-top:15px;font-variant-numeric:tabular-nums}.kpi-value small{font-size:13px;color:var(--muted);letter-spacing:0;font-weight:450}.kpi-foot{font-size:11px;color:var(--muted);margin-top:7px}.kpi-foot b{color:var(--text);font-weight:550}.atlas-banner{margin-bottom:16px;padding:24px 26px;position:relative;overflow:hidden;display:flex;align-items:center;justify-content:space-between;gap:20px;background:radial-gradient(circle at 85% 10%,rgba(115,226,189,.095),transparent 35%),linear-gradient(120deg,#111d22,#101722 60%,#11141e)}.atlas-banner:after{content:"";position:absolute;right:5%;top:-95px;width:250px;height:250px;border:1px solid rgba(115,226,189,.09);border-radius:50%;box-shadow:0 0 0 32px rgba(115,226,189,.018),0 0 0 66px rgba(115,226,189,.012);pointer-events:none}.atlas-banner h2{font-size:20px;font-weight:520;margin:0 0 5px;letter-spacing:-.4px}.atlas-banner p{margin:0;color:var(--muted);font-size:12px}.atlas-stats{display:flex;gap:26px;z-index:1}.atlas-stat{text-align:right}.atlas-stat b{display:block;font-size:20px;font-weight:550}.atlas-stat span{font-size:10px;color:var(--muted)}
/* 表格与数据 */
.table-wrap{overflow:auto;width:100%}.table{border-collapse:collapse;width:100%;min-width:760px}.table th{text-align:left;color:var(--faint);font-size:10px;font-weight:550;letter-spacing:.65px;padding:11px 16px;border-bottom:1px solid var(--line);white-space:nowrap;background:rgba(8,11,18,.22)}.table td{padding:13px 16px;border-bottom:1px solid rgba(34,44,60,.62);font-size:12px;vertical-align:middle}.table tr:last-child td{border-bottom:0}.table tbody tr{transition:background .15s}.table tbody tr:hover{background:rgba(255,255,255,.018)}.cell-main{color:var(--text);font-weight:520}.cell-sub{font-size:10px;color:var(--muted);margin-top:3px}.account-cell{display:flex;align-items:center;gap:10px;min-width:180px}.platform-glyph{width:31px;height:31px;border:1px solid var(--line2);background:var(--panel3);border-radius:9px;display:grid;place-items:center;font-size:10px;font-weight:700;color:var(--blue);flex:none;text-transform:uppercase}.platform-glyph.trae{color:var(--mint)}.platform-glyph.qoder,.platform-glyph.ofm{color:var(--violet)}.row-actions{display:flex;align-items:center;gap:5px;justify-content:flex-end}.badge{display:inline-flex;align-items:center;gap:5px;min-height:23px;padding:3px 8px;border-radius:99px;background:rgba(131,144,165,.08);color:var(--muted);font-size:10px;white-space:nowrap;border:1px solid rgba(131,144,165,.12)}.badge:before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor}.badge.ok{color:var(--mint);background:rgba(115,226,189,.065);border-color:rgba(115,226,189,.12)}.badge.bad{color:var(--red);background:rgba(255,135,145,.065);border-color:rgba(255,135,145,.12)}.badge.warn{color:var(--amber);background:rgba(244,200,118,.065);border-color:rgba(244,200,118,.12)}.badge.info{color:var(--blue);background:rgba(120,169,255,.065);border-color:rgba(120,169,255,.12)}.badge.no-dot:before{display:none}.accounts-table{min-width:880px}
.accounts-table td{padding:14px 18px;vertical-align:middle}
.accounts-table th{padding:12px 18px}
.help-card{padding:13px 14px;transition:padding .2s,border-color .2s}.help-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px}.help-card-head b{margin-bottom:0!important}.help-collapse-btn{width:22px!important;height:22px!important;min-height:22px!important;border-radius:6px!important;color:var(--faint)}.help-pill{display:none;align-items:center;gap:6px;padding:5px 10px;border:1px solid var(--line);border-radius:9px;background:rgba(255,255,255,.025);color:var(--mint);font-size:11px;cursor:pointer;min-height:30px;transition:border-color .15s,background .15s}.help-pill:hover{border-color:rgba(127,227,196,.4);background:rgba(127,227,196,.06)}.help-pill [data-icon]{display:inline-flex}.help-card.collapsed{padding:0;border:0;background:transparent}.help-card.collapsed .help-card-body{display:none}.help-card.collapsed .help-pill{display:inline-flex}.help-card{padding:13px 14px}
.help-card b{display:block;font-size:12px;margin-bottom:4px;color:var(--text)}
.help-card p{font-size:11px;color:var(--muted);margin:0 0 8px;line-height:1.5}
.help-card .nav-btn{font-size:12px;gap:7px;min-height:26px;padding:0}
.help-card .nav-btn:hover{background:transparent;color:var(--text)}
.help-card .nav-btn.active{color:var(--text);background:transparent}
.help-card .nav-btn.active:after{display:none}
.help-card [data-icon]{display:inline-flex}
.help-toc{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}
.help-toc a{font-size:11.5px;color:var(--mint);border:1px solid var(--line);border-radius:99px;padding:5px 11px;text-decoration:none;background:rgba(255,255,255,.02)}
.help-sec{margin-bottom:14px;padding:20px 22px}
.help-sec{scroll-margin-top:96px}
.help-sec h3{margin:0 0 10px;font-size:15px}
.help-sec p,.help-sec li{color:var(--muted);font-size:12.5px;line-height:1.8;margin:6px 0}
.help-sec ol,.help-sec ul{padding-left:20px;margin:8px 0}
.help-sec code{font-family:"SFMono-Regular",Consolas,monospace;font-size:11.5px;color:var(--mint);background:rgba(115,226,189,.07);padding:1px 5px;border-radius:4px;word-break:break-all}.help-sec{overflow-wrap:anywhere}.help-sec .help-code{overflow-x:auto}
.help-pre{background:#0a1019;border:1px solid var(--line);border-radius:9px;padding:12px 14px;color:var(--muted);font-size:11.5px;line-height:1.65;overflow:auto;white-space:pre-wrap;word-break:break-word}
.help-code{display:grid;grid-template-columns:110px minmax(0,1fr);gap:6px 10px;align-items:center;margin:10px 0;font-size:12px}
.help-code b{font-weight:500;color:var(--muted)}
.help-code code{font-size:11.5px;color:var(--mint);font-family:"SFMono-Regular",Consolas,monospace;word-break:break-all}
.help-qa b{display:block;margin-top:10px;font-size:12.5px;color:var(--text)}
.help-qa p{margin:3px 0 0}
.modal-lead{margin:0 0 14px;color:var(--muted);font-size:12px;line-height:1.7}
.copy-inline{margin-left:8px;display:inline-block}.add-account-step{padding:10px 0;border-top:1px solid var(--line)}
.add-account-step b{display:block;font-size:12px;color:var(--text);margin-bottom:3px}
.add-account-step p{margin:0;color:var(--muted);font-size:11.5px;line-height:1.65}
.add-account-step code{font-family:"SFMono-Regular",Consolas,monospace;font-size:10.5px;color:var(--mint);background:rgba(115,226,189,.06);padding:1px 4px;border-radius:4px}
.add-account-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:14px 0}
.add-account-card{border:1px solid var(--line);border-radius:11px;padding:12px;background:rgba(255,255,255,.016)}
.add-account-title{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.add-account-title b{font-size:12.5px;font-weight:600}
.add-account-card p{color:var(--muted);font-size:11px;line-height:1.6;margin:0}
.add-account-card code{font-family:"SFMono-Regular",Consolas,monospace;font-size:10px;color:var(--mint)}
.add-account-out{margin-top:0;white-space:pre-wrap;font-size:12px;color:var(--muted);min-height:52px}
@media(max-width:760px){.add-account-grid{grid-template-columns:1fr}}
.pulse-grid{display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:14px;margin-bottom:16px}
.pulse-main{padding:20px 22px;display:flex;flex-direction:column;gap:10px;background:linear-gradient(155deg,rgba(127,227,196,.07),rgba(15,20,27,.96) 58%)}
.pulse-kicker{font-family:var(--mono);font-size:10px;letter-spacing:1.2px;color:var(--faint);text-transform:uppercase}
.pulse-hero{display:flex;align-items:baseline;gap:10px}
.pulse-num{font-family:var(--display);font-size:46px;font-weight:560;letter-spacing:-1px;line-height:1}
.pulse-label{font-size:12px;color:var(--muted)}
.pulse-bar{height:6px;border-radius:99px;background:#1c2531;overflow:hidden}
.pulse-bar i{display:block;height:100%;border-radius:99px}
.pulse-bar i.ok{background:linear-gradient(90deg,var(--mint2),var(--mint))}
.pulse-bar i.warn{background:linear-gradient(90deg,#c79b3e,var(--amber))}
.pulse-bar i.bad{background:linear-gradient(90deg,#c95660,var(--red))}
.pulse-meta{display:flex;flex-wrap:wrap;gap:6px 16px;color:var(--muted);font-size:11.5px;margin-top:2px}
.pulse-meta b{color:var(--text);font-weight:600}
.pulse-chain{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.chain-step{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:5px;text-align:left;padding:14px 16px;border:1px solid var(--line);border-radius:12px;background:linear-gradient(160deg,rgba(24,31,40,.8),rgba(15,20,27,.9));cursor:pointer;color:var(--text);min-height:98px;transition:border-color .15s,transform .15s,background .15s}
.chain-step:hover{border-color:var(--line2);transform:translateY(-1px)}
.chain-step:active{transform:translateY(0)}
.chain-dot{width:8px;height:8px;border-radius:50%;background:var(--faint)}
.chain-step.ok .chain-dot{background:var(--mint);box-shadow:0 0 10px rgba(127,227,196,.5)}
.chain-step.warn .chain-dot{background:var(--amber);box-shadow:0 0 10px rgba(242,199,107,.45)}
.chain-step.bad .chain-dot{background:var(--red);box-shadow:0 0 10px rgba(255,138,147,.45)}
.chain-title{font-size:12.5px;font-weight:600}
.chain-detail{font-size:11px;color:var(--muted);line-height:1.45}
@media(max-width:1000px){.pulse-grid{grid-template-columns:1fr}.pulse-chain{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:520px){.pulse-num{font-size:38px}.chain-step{padding:12px 13px;min-height:86px}}
.auto-modes-card{margin-bottom:16px;border-color:rgba(110,168,255,.28)}.auto-mode-table{min-width:860px}.auto-mode-table td[data-label="规则"]{max-width:360px}.wb-direct-card{margin-bottom:16px;border-color:rgba(115,226,189,.25)}.wb-direct-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1px;background:var(--line);border-bottom:1px solid var(--line)}.wb-direct-stats>div{background:var(--panel);padding:14px 20px}.wb-direct-stats span{display:block;font-size:10px;color:var(--muted)}.wb-direct-stats b{display:block;font-size:17px;font-weight:560;margin-top:4px}.local-gateway-card{margin-bottom:16px;border-color:rgba(115,226,189,.25);background:linear-gradient(135deg,rgba(115,226,189,.05),rgba(14,19,29,.92))}
.local-gw-meta{display:flex;flex-wrap:wrap;gap:6px 18px;color:var(--muted);font-size:11.5px;margin-bottom:8px}
.local-gw-meta code{font-family:"SFMono-Regular",Consolas,monospace;color:var(--mint);font-size:11px;background:rgba(115,226,189,.07);padding:1px 5px;border-radius:4px}
.local-gw-meta b{color:var(--text);font-weight:600}
.accounts-table .tdv{min-width:0}
.acct-first{position:relative}
.acct-first:before{content:"";position:absolute;left:0;top:14px;bottom:14px;width:2px;border-radius:2px;background:var(--pc,var(--line))}
.acct-id{min-width:0;flex:1}
.acct-name{display:block;font-size:13.5px;font-weight:600;color:var(--text);line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:280px}
.acct-meta{display:flex;align-items:center;gap:8px;margin-top:5px;min-width:0}
.phone-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:12px 0 2px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:rgba(127,227,196,.04)}
.phone-row-label{font-size:11px;color:var(--muted);flex:none}
.phone-row-value{font-family:var(--mono);font-size:14px;font-weight:600;color:var(--text);letter-spacing:.4px}
.phone-copy-text{gap:6px;min-height:28px;padding:4px 10px;font-size:11.5px;margin-left:auto;flex:none}
.phone-copy-text svg{width:13px;height:13px}
.acct-uid{font-family:"SFMono-Regular",Consolas,monospace;font-size:10px;color:var(--faint);opacity:.75}
.acct-sub{display:block;margin-top:4px;font-size:10.5px;color:var(--muted);line-height:1.35}
.acct-state{display:flex}
.stat-line{display:flex;align-items:center;gap:5px;color:var(--text);font-size:12px}
.stat-chip{display:inline-flex;align-items:baseline;gap:2px;padding:1px 6px;border-radius:5px;background:rgba(255,255,255,.045);border:1px solid var(--line);font-size:10px;color:var(--faint)}
.stat-chip b{font-size:11.5px;font-weight:600;color:var(--text)}
.ck-line{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:560;color:var(--muted)}
.ck-line i{width:6px;height:6px;border-radius:50%;background:var(--faint);flex:none}
.ck-line.ck-ok{color:var(--mint)}.ck-line.ck-ok i{background:var(--mint)}
.ck-line.ck-win{color:var(--mint)}.ck-line.ck-win i{background:var(--mint);box-shadow:0 0 8px rgba(115,226,189,.6)}
.ck-line.ck-bad{color:var(--red)}.ck-line.ck-bad i{background:var(--red)}
.ck-line.ck-none{color:var(--faint)}
.acct-checkin{color:var(--text)}
.analytics-chart svg{width:100%;height:auto;display:block}
.analytics-legend{display:flex;flex-wrap:wrap;gap:6px 16px;color:var(--muted);font-size:11px;margin-top:4px}
.analytics-legend i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px}
.seg-btns{display:flex;gap:6px;flex-wrap:wrap}
.slot-bars{display:flex;align-items:flex-end;gap:2px;height:140px;overflow-x:auto;padding-bottom:16px;position:relative}
.slot-col{flex:1 0 8px;min-width:8px;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;position:relative}
.slot-stack{width:100%;display:flex;flex-direction:column-reverse;border-radius:2px 2px 0 0;overflow:hidden;min-height:0}
.slot-stack b{display:block;width:100%}
.slot-label{position:absolute;bottom:-15px;font-size:9px;color:var(--faint);white-space:nowrap}
.session-row{padding:11px 0;border-bottom:1px solid var(--line)}
.session-row:last-child{border-bottom:0}
.session-top{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:center}
.cmp-list{display:grid;gap:8px}
.cmprow{display:grid;grid-template-columns:auto 1fr auto;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--line);font-size:12px}
.cmprow:last-child{border-bottom:0}
.cmpval{display:flex;gap:8px;align-items:baseline;justify-content:flex-end}
.cmpdelta{font-size:11px;font-weight:600;min-width:48px;text-align:right}
.cmpdelta.up{color:var(--red)}.cmpdelta.down{color:var(--mint)}.cmpdelta.flat{color:var(--faint)}
.ledger-row{display:grid;grid-template-columns:minmax(120px,1fr) minmax(200px,1.4fr) auto;gap:12px;align-items:center;padding:12px 0;border-bottom:1px solid var(--line)}
.ledger-row:last-child{border-bottom:0}
.ledger-name{display:flex;align-items:center;gap:8px}
.ledger-name i{display:inline-block;width:8px;height:8px;border-radius:2px}
.ledger-amt{display:flex;flex-direction:column;gap:2px}
.ledger-meta{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.qa-row{display:grid;grid-template-columns:minmax(150px,1.2fr) 90px minmax(110px,1fr) 90px;gap:12px;align-items:center;padding:11px 0;border-bottom:1px solid var(--line);font-size:12px}
.qa-row:last-child{border-bottom:0}
@media(max-width:800px){.ledger-row{grid-template-columns:1fr;gap:6px}.ledger-meta{justify-content:flex-start}.qa-row{grid-template-columns:1fr 1fr;gap:6px 10px}}
.ptag{display:inline-flex;align-items:center;padding:1px 8px;border:1px solid transparent;border-radius:999px;font-size:10px;font-weight:650;line-height:18px;white-space:nowrap;vertical-align:middle;letter-spacing:.2px}.platform-list{display:grid;gap:18px}.platform-row{display:grid;grid-template-columns:100px 1fr 45px;align-items:center;gap:12px}.platform-name{display:flex;align-items:center;gap:8px;font-size:12px}.platform-name i{width:7px;height:7px;border-radius:2px;background:var(--blue)}.bar-track{height:5px;background:#202a39;border-radius:99px;overflow:hidden}.bar-fill{height:100%;background:linear-gradient(90deg,var(--mint2),var(--mint));border-radius:99px;min-width:0}.platform-count{text-align:right;font-size:12px}.mini-meta{display:flex;gap:14px;flex-wrap:wrap;margin-top:22px;padding-top:16px;border-top:1px solid var(--line);color:var(--muted);font-size:11px}.empty{padding:42px 20px;text-align:center;color:var(--muted)}.empty-icon{width:44px;height:44px;margin:0 auto 12px;border-radius:13px;border:1px solid var(--line);display:grid;place-items:center;color:var(--faint);background:rgba(255,255,255,.018)}.empty-icon svg{width:20px;height:20px}.empty b{display:block;color:var(--text);font-size:13px;font-weight:530;margin-bottom:4px}.empty p{margin:0;font-size:11px}.error-box{padding:32px;text-align:center}.error-box h3{color:var(--red);font-size:15px;margin:0 0 7px}.error-box p{color:var(--muted);font-size:12px;margin:0 0 18px;word-break:break-word}.skeleton{border-radius:7px;background:linear-gradient(90deg,#151d29 25%,#1c2634 50%,#151d29 75%);background-size:200% 100%;animation:shimmer 1.3s infinite}@keyframes shimmer{to{background-position:-200% 0}}.loading-page{display:grid;gap:14px}.loading-page .skeleton{height:140px}.loading-title{height:38px!important;width:280px;max-width:80%;margin-bottom:14px}.toolbar{padding:13px 15px;display:flex;align-items:center;gap:9px;border-bottom:1px solid var(--line);flex-wrap:wrap}.toolbar .search{position:relative;flex:1;min-width:190px;max-width:360px}.search svg{position:absolute;left:11px;top:50%;transform:translateY(-50%);width:15px;height:15px;color:var(--faint);pointer-events:none}.search input{padding-left:34px;min-height:35px}.toolbar select{width:auto;min-width:130px;min-height:35px;padding-top:6px;padding-bottom:6px}.result-count{margin-left:auto;color:var(--faint);font-size:11px}.filtersummary{padding:12px 16px;border-bottom:1px solid var(--line);font-size:11px;color:var(--muted)}
/* 表单 */
.field{margin-bottom:16px}.field label,.field-label{display:block;color:var(--muted);font-size:11px;margin-bottom:6px}.field label .req{color:var(--red)}input,select,textarea{width:100%;color:var(--text);background:#0b111b;border:1px solid var(--line2);border-radius:9px;padding:9px 11px;min-height:40px;transition:border-color .15s,box-shadow .15s}input::placeholder,textarea::placeholder{color:#465369}input:hover,select:hover,textarea:hover{border-color:#425069}input:focus,select:focus,textarea:focus{border-color:var(--mint2);box-shadow:0 0 0 3px rgba(115,226,189,.06);outline:0}input:disabled,select:disabled,textarea:disabled{opacity:.6}textarea{resize:vertical;min-height:84px}.field-help{font-size:10px;color:var(--faint);margin-top:5px}.form-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 14px}.form-grid .full{grid-column:1/-1}.check{display:flex;align-items:center;gap:9px;min-height:40px;cursor:pointer;color:var(--muted);font-size:12px}.check input{appearance:none;width:34px;min-width:34px;height:19px;min-height:19px;padding:0;border-radius:99px;background:#263143;border:1px solid #344157;position:relative;cursor:pointer;transition:background .18s;margin:0}.check input:after{content:"";position:absolute;left:2px;top:2px;width:13px;height:13px;border-radius:50%;background:#8995a7;transition:transform .18s,background .18s}.check input:checked{background:rgba(43,189,145,.24);border-color:var(--mint2)}.check input:checked:after{transform:translateX(15px);background:var(--mint)}.radio-cards{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:17px}.radio-card{position:relative}.radio-card input{position:absolute;opacity:0;pointer-events:none}.radio-card label{display:block;padding:13px;border:1px solid var(--line2);border-radius:10px;cursor:pointer;color:var(--muted);margin:0}.radio-card label b{display:block;color:var(--text);font-size:12px;margin-bottom:3px}.radio-card label span{font-size:10px}.radio-card input:checked+label{border-color:var(--mint2);background:rgba(115,226,189,.055)}.form-actions{display:flex;justify-content:flex-end;gap:8px;padding-top:18px;margin-top:4px;border-top:1px solid var(--line)}
/* 专项页面 */
.upstream-table{min-width:900px}.upstream-table td .account-cell{gap:8px}.up-table-card{margin-top:16px}.key-table{min-width:900px}.key-table td .account-cell{gap:8px}.key-table td:last-child .row-actions{flex-wrap:nowrap}.checkin-hero{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--line);border-bottom:1px solid var(--line)}.checkin-stat{background:var(--panel);padding:18px 20px}.checkin-stat span{font-size:10px;color:var(--muted)}.checkin-stat b{display:block;font-size:24px;font-weight:550;margin-top:5px}.device-grid,.upstream-grid,.key-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:13px}.device-list{display:grid;min-width:0}.device-list-head,.device-row{display:grid;grid-template-columns:minmax(185px,1.15fr) 92px minmax(150px,1.15fr) minmax(145px,1fr) 155px 190px;gap:14px;align-items:center;padding:14px 18px;min-width:0}.device-list-head{color:var(--faint);font-size:10px;letter-spacing:.65px;border-bottom:1px solid var(--line);background:rgba(8,11,18,.22)}.device-row{border-bottom:1px solid rgba(34,44,60,.62);transition:background .15s}.device-row:last-child{border-bottom:0}.device-row:hover{background:rgba(255,255,255,.018)}.device-account{display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap}.device-account .account-cell{flex:1;min-width:0}.device-field{min-width:0;display:flex;flex-direction:column;gap:3px}.device-code{display:block;font-family:"SFMono-Regular",Consolas,"Liberation Mono",monospace;font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.device-row-actions{display:flex;justify-content:flex-end;align-items:center;gap:6px}.device-card,.upstream-card,.key-card{padding:18px}.device-top,.upstream-top,.key-top{display:flex;align-items:flex-start;gap:11px}.device-top .platform-glyph,.upstream-top .platform-glyph,.key-top .platform-glyph{width:35px;height:35px}.device-info{flex:1;min-width:0}.device-info b{display:block;font-size:13px}.device-info span{display:block;color:var(--muted);font-size:10px;margin-top:2px}.device-hash{background:#0a1019;border:1px solid var(--line);padding:10px 11px;border-radius:9px;margin:15px 0 10px;min-width:0}.hash-row{display:grid;grid-template-columns:67px minmax(0,1fr);gap:8px;font-size:10px;padding:3px 0}.hash-row span{color:var(--faint)}.hash-row code{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:inherit}.device-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}.model-list{display:flex;gap:5px;flex-wrap:wrap;margin-top:14px;min-height:23px}.model-tag{font-size:9px;color:var(--muted);background:rgba(255,255,255,.035);border:1px solid var(--line);border-radius:5px;padding:2px 6px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.upstream-url{font-size:10px;color:var(--muted);margin-top:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sync-banner{display:flex;align-items:center;justify-content:space-between;gap:18px;padding:18px 20px;margin-bottom:16px}.sync-banner h3{font-size:13px;margin:0 0 3px}.sync-banner p{font-size:11px;color:var(--muted);margin:0}.usage-grid{display:grid;gap:16px}.audit-list{display:grid}.audit-item{display:grid;grid-template-columns:150px 160px minmax(0,1fr);gap:16px;padding:14px 18px;border-bottom:1px solid var(--line);font-size:11px;align-items:start}.audit-item:last-child{border-bottom:0}.audit-action{color:var(--blue)}.audit-detail{color:var(--muted);word-break:break-word;white-space:pre-wrap;max-height:120px;overflow:auto}.settings-layout{display:grid;grid-template-columns:minmax(0,1fr) 270px;gap:16px}.settings-section{padding:22px}.settings-section h3{margin:0 0 3px;font-size:14px}.settings-section>p{margin:0 0 22px;color:var(--muted);font-size:11px}.settings-group{padding:18px 0;border-top:1px solid var(--line)}.settings-group:first-of-type{border-top:0;padding-top:0}.settings-group h4{font-size:12px;margin:0 0 15px}.settings-note{padding:18px;margin-top:14px;color:var(--muted);font-size:11px}.settings-note b{color:var(--text);display:block;margin-bottom:6px}.settings-note ul{padding-left:16px;margin:8px 0 0}.secret-box{background:#080e16;border:1px solid rgba(115,226,189,.25);padding:16px;border-radius:11px;margin:16px 0}.secret-box label{font-size:10px;color:var(--mint);display:block;margin-bottom:7px}.secret-line{display:flex;gap:8px}.secret-line input{font-family:"SFMono-Regular",Consolas,monospace;color:var(--mint);font-size:12px}.once-note{display:flex;gap:9px;color:var(--amber);background:rgba(244,200,118,.05);border:1px solid rgba(244,200,118,.14);padding:11px;border-radius:9px;font-size:11px}.once-note svg{width:17px;flex:none}
/* 弹窗与通知 */
.modal-layer{position:fixed;inset:0;z-index:100;display:grid;place-items:center;padding:22px;background:rgba(2,5,9,.72);backdrop-filter:blur(8px);animation:fadein .16s}.modal{width:min(540px,100%);max-height:min(88dvh,820px);overflow:auto;background:#101722;border:1px solid var(--line2);border-radius:17px;box-shadow:0 28px 100px rgba(0,0,0,.6);animation:slideup .18s}.modal.wide{width:min(680px,100%)}.modal-head{display:flex;align-items:flex-start;gap:15px;padding:21px 22px 17px;border-bottom:1px solid var(--line)}.modal-title{flex:1}.modal-title h3{font-size:16px;margin:0 0 3px}.modal-title p{font-size:11px;color:var(--muted);margin:0}.modal-body{padding:21px 22px}.modal .form-actions{padding:16px 22px;margin:0}.confirm-icon{width:42px;height:42px;border-radius:12px;background:rgba(255,135,145,.07);color:var(--red);display:grid;place-items:center;margin-bottom:16px}.confirm-icon svg{width:21px;height:21px}.confirm-text{font-size:13px;color:var(--muted);line-height:1.75;margin:0}.toast-stack{position:fixed;right:20px;top:20px;z-index:150;width:min(360px,calc(100vw - 32px));display:grid;gap:9px;pointer-events:none}.toast{pointer-events:auto;display:flex;align-items:flex-start;gap:11px;background:rgba(17,24,35,.97);border:1px solid var(--line2);border-radius:12px;padding:13px 14px;box-shadow:0 14px 44px rgba(0,0,0,.4);animation:toastin .2s}.toast svg{width:17px;height:17px;flex:none;margin-top:1px;color:var(--blue)}.toast.ok svg{color:var(--mint)}.toast.error svg{color:var(--red)}.toast.warn svg{color:var(--amber)}.toast-text{flex:1;min-width:0}.toast-text b{display:block;font-size:12px;margin-bottom:2px}.toast-text p{font-size:11px;color:var(--muted);margin:0;word-break:break-word}.toast .icon-btn{width:23px;height:23px;min-width:23px}.toast.leaving{opacity:0;transform:translateX(15px);transition:.2s}@keyframes fadein{from{opacity:0}}@keyframes slideup{from{transform:translateY(9px);opacity:.5}}@keyframes toastin{from{transform:translateX(18px);opacity:0}}
@media(min-width:1400px){.device-grid,.upstream-grid,.key-grid{grid-template-columns:repeat(4,minmax(0,1fr))}.content{padding-left:38px;padding-right:38px}}
@media(max-width:1180px){.kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.device-grid,.upstream-grid,.key-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.settings-layout{grid-template-columns:1fr}.settings-aside{display:grid;grid-template-columns:1fr 1fr;gap:14px}.settings-note{margin-top:0}.atlas-stats{gap:16px}}
@media(max-width:800px){:root{--sidebar:268px}.sidebar{transform:translateX(-100%);transition:transform .22s;z-index:70}.sidebar.open{transform:translateX(0)}.drawer-mask{display:block;position:fixed;inset:0;background:rgba(2,5,9,.65);z-index:60;backdrop-filter:blur(3px)}.shell{margin-left:0}.topbar{height:65px;padding:0 17px}.menu-toggle{display:inline-grid}.live-chip{display:none}.content{padding:22px 17px calc(92px + env(safe-area-inset-bottom))}.mobile-nav{position:fixed;display:grid;grid-template-columns:repeat(5,1fr);left:0;right:0;bottom:0;z-index:50;padding:7px 6px calc(6px + env(safe-area-inset-bottom));background:rgba(11,15,23,.96);border-top:1px solid var(--line);backdrop-filter:blur(18px)}.mobile-nav button{border:0;background:transparent;color:var(--faint);font-size:9px;display:flex;flex-direction:column;align-items:center;gap:3px;min-height:48px;padding:4px 2px;cursor:pointer}.mobile-nav button svg{width:19px;height:19px}.mobile-nav button.active{color:var(--mint)}.page-head{align-items:flex-start;margin-bottom:19px}.page-head h1{font-size:23px}.page-head p{font-size:11px}.page-actions .btn .btn-label.optional{display:none}.section-grid{grid-template-columns:1fr}.atlas-banner{padding:21px}.atlas-stats{display:none}.audit-item{grid-template-columns:110px 1fr}.audit-detail{grid-column:1/-1}.toast-stack{top:auto;bottom:calc(72px + env(safe-area-inset-bottom));right:12px;width:min(360px,calc(100vw - 24px))}.login-wrap{grid-template-columns:1fr;max-width:480px}.login-art{display:none}.login-box{padding:38px 28px;min-height:480px}.topbar-title .eyebrow{display:none}}
@media(max-width:1180px){.device-list-head,.device-row{grid-template-columns:minmax(160px,1fr) 88px minmax(120px,1fr) minmax(120px,1fr) 130px 170px;gap:10px;padding:12px 14px}.device-row-actions .small-btn{padding:5px 8px}}
@media(max-width:900px){.device-list-head{display:none}.device-row{grid-template-columns:1fr;gap:8px;padding:15px 16px}.device-account{flex-wrap:nowrap}.device-field{display:grid;grid-template-columns:88px minmax(0,1fr);align-items:center;gap:8px}.device-field:before{content:attr(data-label);color:var(--faint);font-size:10px;letter-spacing:.4px}.device-row-actions{justify-content:flex-start;padding-top:4px}.device-field .cell-sub,.device-field .cell-main{grid-column:2}.sync-banner{gap:12px;flex-wrap:wrap;padding:14px 16px}.sync-banner .badge{display:none}}
@media(max-width:800px){
  .table-wrap{border-radius:14px}
  .responsive-table{min-width:0}
  .responsive-table thead{display:none}
  .responsive-table,.responsive-table tbody{display:block;width:100%}
  .responsive-table tr{display:block;padding:12px 14px;border-bottom:1px solid var(--line)}
  .responsive-table tr:last-child{border-bottom:0}
  .responsive-table td{display:grid;grid-template-columns:76px minmax(0,1fr);gap:8px;align-items:center;border:0!important;padding:3px 0;font-size:12px;min-height:26px}
  .responsive-table td:before{content:attr(data-label);color:var(--faint);font-size:10px;letter-spacing:.3px}
  .responsive-table td:first-child{display:block;padding-bottom:8px}.accounts-table td{display:grid;grid-template-columns:68px minmax(0,1fr);gap:8px;align-items:start;padding:11px 14px}.accounts-table td:before{padding-top:2px}.accounts-table td[data-label="账号"]{display:block;padding-bottom:8px}.accounts-table td[data-label="账号"]:before{display:none}.accounts-table .tdv{min-width:0}.accounts-table .acct-name{max-width:100%;font-size:15px}.accounts-table .acct-meta{margin-top:6px}.accounts-table .acct-first:before{top:12px;bottom:12px}.accounts-table .row-actions{padding-top:0}.accounts-table .acct-sub{margin-top:3px}
  .responsive-table td:first-child:before{display:none}
  .responsive-table td[data-label="操作"]{display:block}
  .responsive-table td[data-label="操作"]:before{display:none}
  .responsive-table td[data-label="账号"] .account-cell{min-width:0}
  .responsive-table td .row-actions{justify-content:flex-start;padding-top:6px}
  .responsive-table td .row-actions .btn{min-height:34px}
  .responsive-table td .cell-main{overflow-wrap:anywhere}
  .responsive-table .ellipsis{white-space:normal;overflow:visible;text-overflow:clip}
  .responsive-table td .cell-sub{overflow-wrap:anywhere}
  .card-head{flex-wrap:wrap}
  .card-head>.row-actions{flex-wrap:wrap;justify-content:flex-start}
  .row-actions{flex-wrap:wrap}
}
@media(max-width:520px){.kpi-grid{gap:9px}.kpi{padding:15px;min-height:130px}.kpi-value{font-size:26px}.kpi-top{font-size:10px}.kpi-foot{font-size:10px}.device-grid,.upstream-grid,.key-grid{grid-template-columns:1fr}.page-head{display:block}.page-actions{justify-content:flex-start;margin-top:14px}.checkin-hero{grid-template-columns:repeat(2,1fr)}.form-grid{grid-template-columns:1fr}.form-grid .full{grid-column:auto}.radio-cards{grid-template-columns:1fr}.settings-aside{grid-template-columns:1fr}.modal-layer{padding:0;align-items:end}.modal,.modal.wide{width:100%;max-height:92dvh;border-radius:18px 18px 0 0;border-bottom:0}.modal-head{padding:19px 18px 15px}.modal-body{padding:18px}.modal .form-actions{padding:14px 18px calc(14px + env(safe-area-inset-bottom))}.secret-line{flex-wrap:wrap}.secret-line .btn{width:100%}.toolbar .search{max-width:none;min-width:100%}.result-count{margin-left:0}.platform-row{grid-template-columns:84px 1fr 35px}.atlas-banner h2{font-size:18px}.content{padding-left:12px;padding-right:12px}.topbar{padding-left:12px;padding-right:12px}.card-head{padding:15px 16px}.card-body{padding:17px 15px}.login-screen{padding:14px}.login-box{padding:32px 23px}}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
/* ===== 手机端专用界面（≤760px）：更像原生 App，对比度更高、信息更紧凑 ===== */
@media (max-width:760px){
  /* 配色提亮：压暗的灰变亮，状态色更饱和 */
  :root{--bg:#070a0f;--panel:#121923;--panel2:#1a2330;--panel3:#223044;--line:#2d3a4c;--line2:#41516a;--text:#f6f9fc;--muted:#a9b6c7;--faint:#7b8a9e;--mint:#5ff0c4;--mint2:#25c99e;--blue:#8ab8ff;--violet:#c4b6ff;--amber:#ffd166;--red:#ff7b88;--cyan:#7ee6f5;--radius:16px}
  html,body{height:auto}
  body{font-size:15px;line-height:1.55;-webkit-text-size-adjust:100%}
  /* 顶栏：左标题 + 右刷新，背景更实 */
  .topbar{height:56px;padding:0 14px;background:rgba(7,10,15,.94);gap:10px}
  .topbar-title h2{font-size:17px;font-weight:650}
  .topbar-title .eyebrow{display:none}
  .top-actions .icon-btn{width:40px;height:40px;color:var(--text)}
  .content{padding:14px 12px calc(96px + env(safe-area-inset-bottom))}
  .page-head{margin-bottom:12px;padding-bottom:12px;border-bottom:0}
  .page-head h1{font-size:24px;letter-spacing:-.3px;margin:0 0 4px}
  .page-head p{display:none}
  .page-actions{gap:8px;flex-wrap:wrap;margin-top:10px}
  .page-actions .btn{min-height:40px;font-size:13px;padding:8px 12px;border-radius:11px}
  .page-actions .btn svg{width:16px;height:16px}
  /* KPI：信息压缩成紧凑横条网格 */
  .kpi-grid{gap:8px;margin-bottom:10px!important}
  .kpi{padding:12px 13px;min-height:0;border-radius:14px;background:linear-gradient(160deg,#151e2a,#101721)}
  .kpi-top{font-size:11px;letter-spacing:.2px}
  .kpi-top span{font-weight:600;color:var(--muted)}
  .kpi-icon{width:24px;height:24px;border-radius:7px}
  .kpi-icon svg{width:13px;height:13px}
  .kpi-value{font-size:30px;margin-top:4px;font-family:var(--body);font-weight:700;letter-spacing:-.5px}
  .kpi-foot{display:none}
  /* 卡片：去掉大圆角与发光，紧凑 */
  .card{border-radius:16px;background:#111821;border-color:#2a3647}
  .card-head{padding:13px 14px 10px}
  .card-head h3{font-size:15px;font-weight:650}
  .card-head p{font-size:12px;line-height:1.45;color:var(--muted);margin-top:3px}
  .card-body{padding:12px 14px}
  /* 工具条：搜索 + 平台筛选并排，作为粘性条 */
  .toolbar{padding:10px 12px;gap:8px}
  .toolbar .search{flex:1;min-width:0}
  .toolbar .search input{font-size:16px;padding:10px 12px;border-radius:12px}
  .toolbar select{font-size:16px;padding:10px 10px;border-radius:12px;min-width:112px}
  .result-count{display:none}
  /* 账号列表：改成紧凑卡片，不用 td 表格布局 */
  .accounts-table,.accounts-table tbody,.accounts-table tr,.accounts-table td{display:block}
  .accounts-table thead{display:none}
  .accounts-table{min-width:0}
  .accounts-table tr{margin:10px 12px;border:1px solid #2a3647;border-radius:14px;background:#151e2a;padding:0;overflow:hidden}
  .accounts-table td{display:none;border:0!important;padding:0;margin:0}
  .accounts-table td[data-label="账号"]{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 13px 8px}
  .accounts-table td[data-label="账号"] .tdv{flex:1;min-width:0}
  .accounts-table td[data-label="账号"]:before{display:none}
  .accounts-table td[data-label="状态"]{display:flex;align-items:center;gap:8px;padding:0 13px 9px}
  .accounts-table td[data-label="状态"]:before{display:none}
  .accounts-table td[data-label="状态"] .tdv{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
  .accounts-table td[data-label="状态"] .acct-sub{display:none}
  .accounts-table td[data-label="操作"]{display:block;padding:0 8px 8px}
  .accounts-table td[data-label="操作"]:before{display:none}
  .accounts-table td[data-label="操作"] .row-actions{display:flex;flex-wrap:nowrap;gap:2px;justify-content:space-between;padding:0}
  .accounts-table td[data-label="操作"] .btn{flex:1;min-height:38px;font-size:13px;justify-content:center;border-radius:10px}
  .accounts-table td[data-label="操作"] .icon-btn{width:38px;height:38px;min-width:38px}
  .accounts-table .acct-name{font-size:17px;font-weight:700;max-width:100%;color:#ffffff}
  .accounts-table .acct-meta{margin-top:2px;gap:6px}
  .accounts-table .phone-copy-text{min-height:34px;padding:5px 10px;font-size:12px}
  .accounts-table .acct-uid{font-size:10px;color:#6f7f94}
  .accounts-table .acct-first:before{display:none}
  .accounts-table .stat-chip{padding:1px 6px;font-size:10px;background:#0e151e}
  .accounts-table .stat-line{font-size:11px;color:var(--muted)}
  /* 账号卡片里"路由配置/到期时间"两列并排成一行小信息 */
  .accounts-table td[data-label="路由配置"],.accounts-table td[data-label="到期时间"]{display:inline-flex;align-items:center;gap:4px;padding:0 6px 8px 13px;vertical-align:middle;max-width:50%}
  .accounts-table td[data-label="路由配置"]{width:42%}
  .accounts-table td[data-label="到期时间"]{width:56%}
  .accounts-table td[data-label="路由配置"]:before,.accounts-table td[data-label="到期时间"]:before{display:none}
  .accounts-table td[data-label="路由配置"] .stat-line{gap:3px}
  .accounts-table td[data-label="到期时间"] .tdv{display:flex;align-items:baseline;gap:6px}
  .accounts-table td[data-label="到期时间"] .stat-line{font-size:11px;color:var(--muted)}
  .accounts-table td[data-label="到期时间"] .acct-sub{display:inline;margin:0;font-size:11px;color:var(--faint)}
  /* 其余卡片表格的移动端兜底（保留 data-label 但字号加大） */
  .responsive-table td{font-size:14px;grid-template-columns:82px minmax(0,1fr);gap:9px;padding:5px 0}
  .responsive-table td:before{font-size:12px;color:var(--muted)}
  .responsive-table tr{padding:12px 13px}
  .responsive-table td .cell-main{font-size:14px}
  .responsive-table td .cell-sub{font-size:12px}
  /* 自动管理表单：输入大号，勾选行高亮成块 */
  .form-grid{gap:10px}
  .field label{font-size:13px;color:var(--muted);font-weight:550}
  .field input,.field select,.field textarea{font-size:16px;padding:11px 12px;border-radius:12px}
  .check{font-size:14px;gap:9px;min-height:40px;align-items:center}
  .check input{width:20px;height:20px;accent-color:#5ff0c4}
  .field-help{font-size:12px;color:var(--muted);line-height:1.5}
  .btn{font-size:14px;min-height:42px;border-radius:12px;padding:9px 14px}
  .btn.small-btn{font-size:13px;min-height:36px}
  .badge{font-size:12px;min-height:26px;padding:3px 9px}
  .ptag{font-size:12px;padding:1px 9px;line-height:20px}
  .platform-glyph{width:38px;height:38px;font-size:12px;border-radius:11px}
  /* 底部导航：更高、更清晰 */
  .mobile-nav{height:64px;padding:4px 4px calc(2px + env(safe-area-inset-bottom));background:rgba(7,10,15,.97);border-top:1px solid #2a3647}
  .mobile-nav button{font-size:12px;min-height:54px;gap:3px;color:var(--muted);font-weight:550}
  .mobile-nav button svg{width:23px;height:23px}
  .mobile-nav button.active{color:var(--mint)}
  /* 提示条 */
  .toast{font-size:14px}
  /* 登录 */
  .login-box h2{font-size:24px}
  .login-box input{font-size:16px}
  /* 弹窗底部抽屉：更大标题与触控 */
  .modal-head h3{font-size:17px}
  .modal-body{font-size:14px}
  /* 顶部提示：隐藏长说明段落以省空间 */
  .atlas-banner p{display:none}
}
@media (max-width:400px){
  .kpi-value{font-size:26px}
  .accounts-table tr{margin:9px 8px}
  .content{padding-left:8px;padding-right:8px}
  .topbar{padding:0 10px}
}
.platform-list-compact{display:flex;flex-direction:column;gap:6px}.platform-list-compact .platform-row{display:flex;align-items:center;gap:8px;font-size:12px}.platform-list-compact .bar-track{flex:1;height:6px;min-width:60px}.platform-list-compact .platform-name{min-width:88px}
</style>
</head>
<body>
<div id="login-screen" class="login-screen" hidden>
  <div class="login-wrap">
    <section class="login-art">
      <svg class="orbit" viewBox="0 0 84 84" fill="none" aria-hidden="true"><circle cx="42" cy="42" r="10" stroke="currentColor" stroke-width="1.5"/><ellipse cx="42" cy="42" rx="35" ry="17" stroke="currentColor" stroke-width="1.2" transform="rotate(-35 42 42)"/><ellipse cx="42" cy="42" rx="35" ry="17" stroke="currentColor" stroke-width="1.2" transform="rotate(35 42 42)"/><circle cx="69" cy="22" r="3" fill="currentColor"/><circle cx="18" cy="63" r="2.5" fill="currentColor"/></svg>
      <div><h1>让每一份算力<br>各归其位，<em>尽在掌握。</em></h1><p>跨平台账号、签到任务、模型上游与访问密钥，汇聚于同一张实时运行星图。</p></div>
      <div class="login-meta"><span>Credit Atlas</span><span>Unified Control Plane</span></div>
    </section>
    <section class="login-box">
      <div class="brand" style="padding:0"><svg class="brand-mark" viewBox="0 0 40 40" fill="none"><path d="M20 4 34 12v16L20 36 6 28V12L20 4Z" stroke="currentColor" stroke-width="1.4"/><path d="m12 16 8-5 8 5-8 5-8-5Zm0 8 8 5 8-5M20 21v10" stroke="currentColor" stroke-width="1.4"/></svg><div><div class="brand-name">Credit Atlas</div><div class="brand-sub">CONTROL PLANE</div></div></div>
      <h2>欢迎回来</h2><p>验证管理员身份以进入控制台</p>
      <form id="login-form" novalidate>
        <div class="field"><label for="login-user">管理员账号</label><input id="login-user" name="user" autocomplete="username" required maxlength="128" placeholder="请输入管理员账号"></div>
        <div class="field"><label for="login-pass">管理员密码</label><input id="login-pass" name="pass" type="password" autocomplete="current-password" required maxlength="256" placeholder="请输入管理员密码"></div>
        <div class="field" id="totp-field" hidden><label for="login-totp">TOTP 验证码（已启用两步验证必填）</label><input id="login-totp" name="totp" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6 位验证码"></div>
        <div id="login-error" class="small danger-text" role="alert" style="min-height:22px;margin-bottom:8px"></div>
        <button class="btn primary block" type="submit">进入控制台</button>
      </form>
      <div class="login-foot">会话凭据仅保存在当前浏览器 · Bearer 认证 · <a href="#" id="goto-register" style="color:var(--mint)">注册新用户</a></div>
    </section>
  </div>
</div>
<div id="app" class="app" hidden>
  <a class="skip-link" href="#main">跳到主内容</a>
  <aside id="sidebar" class="sidebar" aria-label="主导航">
    <div class="brand"><svg class="brand-mark" viewBox="0 0 40 40" fill="none"><path d="M20 4 34 12v16L20 36 6 28V12L20 4Z" stroke="currentColor" stroke-width="1.4"/><path d="m12 16 8-5 8 5-8 5-8-5Zm0 8 8 5 8-5M20 21v10" stroke="currentColor" stroke-width="1.4"/></svg><div><div class="brand-name">Credit Atlas</div><div class="brand-sub">CONTROL PLANE</div></div></div>
    <div class="nav-label">工作台</div>
    <nav class="nav" aria-label="工作台">
      <button class="nav-btn" data-nav="me" data-user-nav><span data-icon="key"></span>我的账户</button>
      <button class="nav-btn" data-nav="overview" data-admin-nav><span data-icon="overview"></span>总览</button>
      <button class="nav-btn" data-nav="analytics" data-admin-nav><span data-icon="audit"></span>用量分析</button>
      <button class="nav-btn" data-nav="usage" data-admin-nav><span data-icon="bolt"></span>请求与审计</button>
      <button class="nav-btn" data-nav="monitor" data-admin-nav><span data-icon="bolt"></span>实时监控</button>
    </nav>
    <div class="nav-label">账号与凭据</div>
    <nav class="nav" aria-label="账号与凭据">
      <button class="nav-btn" data-nav="accounts" data-admin-nav><span data-icon="accounts"></span>账号管理</button>
      <button class="nav-btn" data-nav="rotation" data-admin-nav><span data-icon="sync"></span>轮换策略</button>
      <button class="nav-btn" data-nav="devices" data-admin-nav><span data-icon="device"></span>凭证与设备</button>
      <button class="nav-btn" data-nav="ledger" data-admin-nav><span data-icon="inbox"></span>余额与账本</button>
    </nav>
    <div class="nav-label">模型网关</div>
    <nav class="nav" aria-label="模型网关">
      <button class="nav-btn" data-nav="models" data-admin-nav><span data-icon="route"></span>模型与路由</button>
      <button class="nav-btn" data-nav="providers" data-admin-nav><span data-icon="shield"></span>供应商插件</button>
      <button class="nav-btn" data-nav="keys" data-admin-nav><span data-icon="key"></span>访问密钥</button>
      <button class="nav-btn" data-nav="freezes" data-admin-nav><span data-icon="shield"></span>限流冻结看板</button>
    </nav>
    <div class="nav-label">系统</div>
    <nav class="nav" aria-label="系统">
      <button class="nav-btn" data-nav="users" data-admin-nav><span data-icon="accounts"></span>用户管理</button>
      <button class="nav-btn" data-nav="apiusage" data-admin-nav><span data-icon="bolt"></span>API 用量</button>
      <button class="nav-btn" data-nav="settings" data-admin-nav><span data-icon="settings"></span>系统设置</button>
      <button class="nav-btn" data-nav="security" data-admin-nav><span data-icon="shield"></span>安全与扩展</button>
      <button class="nav-btn" data-nav="pluginmgr" data-admin-nav><span data-icon="bolt"></span>插件管理</button>
    </nav>
    <div class="sidebar-bottom">
      <div class="legacy-card help-card" id="help-card"><div class="help-card-body"><div class="help-card-head"><b>使用手册</b><button type="button" class="icon-btn help-collapse-btn" data-action="collapse-help" aria-label="收起使用手册" title="收起使用手册"><span data-icon="close"></span></button></div><p>接入自己的使用端、账号轮换与模型中转配置。</p><button class="nav-btn" data-nav="help" style="padding:0;min-height:24px;color:var(--mint)"><span data-icon="info"></span>打开使用手册</button></div><button type="button" class="help-pill" data-nav="help" aria-label="打开使用手册"><span data-icon="info"></span><span>使用手册</span></button></div>
      <div class="operator"><div id="avatar" class="avatar">管</div><div class="operator-info"><b id="admin-name" class="ellipsis">管理员</b><span>系统管理员</span></div><button class="icon-btn" data-action="logout" title="退出登录" aria-label="退出登录"><span data-icon="logout"></span></button></div>
    </div>
  </aside>
  <div id="drawer-mask" class="drawer-mask" data-action="close-sidebar" hidden></div>
  <div class="shell">
    <header class="topbar"><button class="icon-btn menu-toggle" data-action="open-sidebar" aria-label="打开导航"><span data-icon="menu"></span></button><div class="topbar-title"><div class="eyebrow">CREDIT ATLAS / WORKSPACE</div><h2 id="topbar-title">运行总览</h2></div><div class="top-actions"><div class="live-chip"><i class="live-dot"></i><span>API 实时数据</span></div><button class="icon-btn" data-action="refresh-view" title="刷新当前页面" aria-label="刷新当前页面"><span data-icon="refresh"></span></button></div></header>
    <main id="main" class="content" tabindex="-1"></main>
  </div>
  <div class="sidebar-bottom" style="padding:8px 12px"><label class="faint" style="font-size:10px">语言 / Language</label><select id="lang-select" style="width:100%;margin-top:4px;background:var(--panel2);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px"><option value="zh">简体中文</option><option value="en">English</option><option value="zh-TW">繁體中文</option><option value="fr">Français</option><option value="ru">Русский</option><option value="ja">日本語</option><option value="vi">Tiếng Việt</option></select></div>
  <nav class="mobile-nav" aria-label="移动端导航">
    <button data-nav="overview"><span data-icon="overview"></span>总览</button>
    <button data-nav="accounts"><span data-icon="accounts"></span>账号</button>
    <button data-nav="monitor"><span data-icon="bolt"></span>实时</button>
    <button data-nav="analytics"><span data-icon="audit"></span>分析</button>
    <button data-action="open-sidebar"><span data-icon="menu"></span>更多</button>
  </nav>
</div>
<div id="modal-root"></div><div id="toast-stack" class="toast-stack" aria-live="polite" aria-atomic="false"></div>
<script>
function bootstrapCreditAtlas(){
'use strict';
var boot=window.__ATLAS_BOOT__||{adminUser:'管理员'};
var views={overview:['运行总览','积分、签到、账号健康与模型网关在同一页。'],accounts:['账号管理','添加账号、续期、删除、启停、路由权重、自动管理与签到。'],rotation:['轮换策略','账号轮换规则、失败冷却阈值与轮换运行态。'],devices:['凭证与设备','设备身份与凭据到期状态，仅做设备管理。'],analytics:['用量分析','积分趋势、时段分布、消耗排行榜与维度查询。'],ledger:['余额与账本','各平台余额、折算能力、到期预警与流水明细。'],models:['模型与路由','配置模型上游，调节优先级与流量权重。'],providers:['供应商插件','管理已接入的模型供应商：启停、新增自定义供应商、删除与查看签到/采集能力。'],keys:['访问密钥','网关虚拟 Key 与 MCP 客户端 API Key。'],usage:['请求与审计','网关请求记录、轮询历史与操作审计。'],freezes:['限流冻结看板','查看账号-模型限流/冻结倒计时并实测是否恢复。'],settings:['系统设置','自动化开关、网关策略、轮换规则与服务信息。'],security:['安全与扩展','JWT/TOTP/Passkey/OAuth、RBAC、多节点缓存、任务插件、i18n、多数据库与结算单。'],pluginmgr:['插件管理','安装/启停/卸载插件、查看能力、路由、配置 Schema 与前端 Slot 扩展。'],users:['用户管理','多账号管理：超级管理员/普通管理员/普通用户、Web 登录许可、积分与角色。'],apiusage:['API 用量','账号与 API Key 的连接、模型、token 与积分消耗总览。'],monitor:['实时监控','实时刷新：每分钟调用量、Token/积分消耗、在线账号与 Key、最新请求流。'],me:['我的账户','我的积分余额、我的网关密钥与用量统计。'],help:['使用手册','接入使用端、账号轮换、模型中转与故障排查。']};

// ---------- i18n（en/zh/zh-TW/fr/ru/ja/vi）----------
var I18N={lang:localStorage.getItem('credit_atlas_lang')||'zh',dict:{},locales:['en','zh','zh-TW','fr','ru','ja','vi']};
function t(k){return (I18N.dict&&I18N.dict[k])||k}
async function loadI18n(lang){
  try{var d=await api('/api/security/i18n?lang='+encodeURIComponent(lang||I18N.lang));if(d&&d.dict){I18N.lang=d.lang||lang||'zh';I18N.dict=d.dict;localStorage.setItem('credit_atlas_lang',I18N.lang);applyI18n()}}catch(e){}
}
function applyI18n(){
  document.querySelectorAll('[data-i18n]').forEach(function(el){var k=el.getAttribute('data-i18n');var v=t(k);if(v)el.textContent=v});
  document.querySelectorAll('[data-nav]').forEach(function(b){var v=views[b.dataset.nav];if(!v)return;var tr=t(v[0]);if(tr===v[0])return;b.childNodes.forEach(function(n){if(n.nodeType===3&&n.textContent.trim())n.textContent=' '+tr})});
  var h=document.querySelector('.page-head h1');if(h&&views[state.view]){h.textContent=t(views[state.view][0])}
  document.documentElement.lang=I18N.lang;
}
async function setLang(lang){await loadI18n(lang);await loadView({toast:false});}

var state={view:'overview',token:localStorage.getItem('credit_atlas_token')||localStorage.getItem('ctoken')||'',adminUser:boot.adminUser||'管理员',role:localStorage.getItem('credit_atlas_role')||'admin',accounts:[],accountQuery:'',accountPlatform:'',accountSortKey:'account',accountSortDir:'asc',sequence:0};
var cache={accounts:[],upstreams:[],rotationFields:[]};
var busy=new WeakSet();
var ICONS={overview:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',accounts:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',checkin:'<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',device:'<rect x="4" y="2" width="16" height="20" rx="3"/><path d="M9 18h6M9 6h6"/>',route:'<circle cx="6" cy="5" r="2"/><circle cx="18" cy="19" r="2"/><path d="M8 5h5a3 3 0 0 1 3 3v8M13 12l3 3 3-3M6 7v12"/>',key:'<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M14 9l3 3"/>',audit:'<path d="M3 3v18h18"/><path d="m7 15 4-5 4 3 5-7"/>',settings:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V21h-4v-.09A1.7 1.7 0 0 0 9 19.36a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.63 15 1.7 1.7 0 0 0 3.09 14H3v-4h.09A1.7 1.7 0 0 0 4.64 9a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.63h.01A1.7 1.7 0 0 0 10 3.09V3h4v.09A1.7 1.7 0 0 0 15 4.64a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.37 9v.01A1.7 1.7 0 0 0 20.91 10H21v4h-.09A1.7 1.7 0 0 0 19.4 15Z"/>',arrow:'<path d="M5 12h14m-6-6 6 6-6 6"/>',logout:'<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',refresh:'<path d="M20 11a8 8 0 1 0-2.34 5.66M20 4v7h-7"/>',menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',plus:'<path d="M12 5v14M5 12h14"/>',search:'<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',edit:'<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z"/>',trash:'<path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6M10 11v6M14 11v6"/>',play:'<path d="m5 3 14 9-14 9Z"/>',sync:'<path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5"/>',copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',close:'<path d="M18 6 6 18M6 6l12 12"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',error:'<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>',success:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',warning:'<path d="M10.3 3.7 2.2 18a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 3.7a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',external:'<path d="M15 3h6v6M10 14 21 3M18 13v7a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h7"/>',bolt:'<path d="m13 2-9 12h8l-1 8 9-12h-8Z"/>',shield:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',inbox:'<path d="M4 4h16v16H4z"/><path d="M4 14h4l2 3h4l2-3h4"/>',more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'};
function $(s,r){return (r||document).querySelector(s)}
function $$(s,r){return Array.from((r||document).querySelectorAll(s))}
function esc(v){return String(v===null||v===undefined?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function icon(name,size){return '<svg width="'+esc(size||18)+'" height="'+esc(size||18)+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(ICONS[name]||ICONS.info)+'</svg>'}
function hydrateIcons(root){$$('[data-icon]',root).forEach(function(el){el.innerHTML=icon(el.getAttribute('data-icon'),18)})}
function rows(payload){if(Array.isArray(payload))return payload;if(payload&&Array.isArray(payload.data))return payload.data;return []}
function n(v,fallback){var x=Number(v);return Number.isFinite(x)?x:(fallback===undefined?0:fallback)}
function fmt(v){return new Intl.NumberFormat('zh-CN').format(n(v))}
function pct(v){var x=n(v);if(x>=0&&x<=1)x*=100;return x.toFixed(x>=99.95||x===0?0:1)+'%'}
function asDate(v){if(!v)return new Date(NaN);return new Date(typeof v==='number'?v:(/^\d+$/.test(String(v))?Number(v):v))}
function dt(v){if(!v)return '—';var d=asDate(v);if(isNaN(d.getTime()))return String(v);return new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(d)}
function fullDt(v){if(!v)return '—';var d=asDate(v);if(isNaN(d.getTime()))return String(v);return new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(d)}
// 供应商展示元数据由服务端 /api/platform/providers 提供（插件注册表驱动），控制台零硬编码。
var PROVIDERS=[],ALLPROVIDERS=[];
async function loadProviders(){try{var r=await api('/api/platform/providers');ALLPROVIDERS=(r&&r.providers)||[];PROVIDERS=ALLPROVIDERS.filter(function(p){return p.enabled!==false})}catch(e){PROVIDERS=[];ALLPROVIDERS=[]}}
var EXTRA_PLATFORM_NAMES={qoder:'Qoder',codearts:'CodeArts',budou:'豆包',doubao:'豆包',lingxi:'WPS 灵犀',xiaohuanxiong:'小浣熊',teleagent:'天翼 AI',officeace:'OfficeAce',dumate:'DuMate',astudio:'AStudio',openai:'OpenAI',anthropic:'Anthropic',ofm:'OFM',omniroute:'OmniRoute','local-dsh':'DSH 聚合网关'};
var EXTRA_PCOLOR={openai:'#9b8cff',anthropic:'#f2996a',ofm:'#5fd0e0',omniroute:'#e58bd8',qoder:'#b79cff',codearts:'#62c7ff',doubao:'#ff9a8a',lingxi:'#8fe388',xiaohuanxiong:'#ffd166',teleagent:'#79d7ff',officeace:'#c6a8ff',dumate:'#ffb38a',astudio:'#8fd3ff'};
function providerOf(v){var k=String(v||'').toLowerCase();return PROVIDERS.find(function(p){return String(p.id).toLowerCase()===k||String(p.name||'').toLowerCase()===k})||null}
function platform(v){var p=providerOf(v);return p?p.name:(EXTRA_PLATFORM_NAMES[String(v||'').toLowerCase()]||v||'unknown')}
function pcolor(v){var p=providerOf(v);return p?(p.color||'var(--muted)'):(EXTRA_PCOLOR[String(v||'').toLowerCase()]||'var(--muted)')}
function ptag(v){var name=platform(v),col=pcolor(v);return '<span class="ptag" style="color:'+col+';border-color:'+col+'55;background:'+col+'18">'+esc(name)+'</span>'}
function glyph(v){var p=String(v||'?').toLowerCase();var pl=providerOf(v);var cls=pl?pl.id:(EXTRA_PCOLOR[p]?p:'other');var letters=pl?(pl.glyph||String(pl.name).slice(0,2)):String(platform(v)).slice(0,2);return '<span class="platform-glyph '+cls+'" style="color:'+pcolor(v)+';border-color:'+pcolor(v)+'55;background:'+pcolor(v)+'14">'+esc(letters)+'</span>'}
function providerOptions(){return PROVIDERS.map(function(p){return '<option value="'+esc(p.name)+'">'+esc(p.name)+'</option>'}).join('')}

function boolBadge(v,yes,no){return v?'<span class="badge ok">'+esc(yes||'已启用')+'</span>':'<span class="badge">'+esc(no||'已停用')+'</span>'}
// 账号标识脱敏：手机号只留前3后4；长 ID / 哈希只留前6后4；普通账号名中段打码。
function maskAccountLabel(text){
  var v=String(text||'');if(!v)return '';
  // 账号名一律用手机号完整显示（需求：账号名=手机号）；只对长 ID / 哈希打码
  if(/^\d{11}$/.test(v))return v;
  if(/^[0-9a-fA-F]{16,}$/.test(v))return v.slice(0,6)+'…'+v.slice(-4);
  if(v.length<=6)return v.slice(0,1)+'***';
  return v.slice(0,3)+'****'+v.slice(-2);
}
function roleLabel(r){return r==='superadmin'?'超级管理员':(r==='admin'?'普通管理员':'普通用户')}
function roleOptions(cur,actorRole){var list=(actorRole==='superadmin'||actorRole==='admin')?['user','admin']:['user'];return list.map(function(r){return '<option value="'+r+'" '+(cur===r?'selected':'')+'>'+roleLabel(r)+'</option>'}).join('')}
function acctLabel(a){if(!a)return '';return a.displayName||(a.platform==='Trae'?a.displayPhone:'')||a.account||a.accountId||''}
function acctPhone(a){if(!a)return '';return a.phone||a.displayPhone||''}
// 带文字的手机号复制按钮：需要明确「这是手机号、点它复制」的场景
function phoneCopyTextBtn(a,label){var ph=acctPhone(a);if(!ph)return '';return '<button type="button" class="btn small-btn subtle phone-copy-text" data-action="copy-text" data-copy="'+esc(ph)+'" title="复制手机号 '+esc(ph)+'">'+icon('copy',13)+esc(label||'复制手机号')+'</button>'}
// 手机号信息行：左侧标签 + 号码 + 一键复制，供弹窗顶部这类需要确认账号的场景
function phoneRow(a,label){
  var ph=acctPhone(a);if(!ph)return '';
  return '<div class="phone-row"><span class="phone-row-label">'+esc(label||'手机号')+'</span>'
    +'<code class="phone-row-value">'+esc(ph)+'</code>'
    +phoneCopyTextBtn(a)+'</div>';
}
function healthBadge(a){if(!a.enabled)return '<span class="badge">已停用</span>';if(a.healthy===true)return '<span class="badge ok">健康</span>';if(a.healthy===false)return '<span class="badge bad">异常</span>';return '<span class="badge warn">'+esc(a.status||'待检测')+'</span>'}
function empty(title,text,name){return '<div class="empty"><div class="empty-icon">'+icon(name||'inbox')+'</div><b>'+esc(title)+'</b><p>'+esc(text)+'</p></div>'}
function errorBox(err){return '<div class="card error-box"><h3>数据加载失败</h3><p>'+esc(err.message||err)+'</p><button class="btn" data-action="refresh-view">'+icon('refresh')+'重新加载</button></div>'}
function loading(){return '<div class="loading-page"><div class="skeleton loading-title"></div><div class="kpi-grid"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div><div class="skeleton" style="height:330px"></div></div>'}
function pageHead(title,desc,actions){return '<div class="page-head"><div><h1>'+esc(title)+'</h1><p>'+esc(desc)+'</p></div><div class="page-actions">'+(actions||'')+'</div></div>'}
function toast(title,message,type){type=type||'ok';var stack=$('#toast-stack');var el=document.createElement('div');el.className='toast '+type;el.setAttribute('role',type==='error'?'alert':'status');el.innerHTML=icon(type==='error'?'error':type==='warn'?'warning':'success')+'<div class="toast-text"><b>'+esc(title)+'</b><p>'+esc(message||'')+'</p></div><button class="icon-btn" aria-label="关闭通知">'+icon('close',13)+'</button>';stack.appendChild(el);var timer=setTimeout(remove,type==='error'?8000:4500);function remove(){clearTimeout(timer);el.classList.add('leaving');setTimeout(function(){el.remove()},210)}el.querySelector('button').addEventListener('click',remove)}
async function copyText(text,btn){try{if(navigator.clipboard&&window.isSecureContext)await navigator.clipboard.writeText(text);else{var ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();if(!document.execCommand('copy'))throw new Error('浏览器未允许复制');ta.remove()}toast('已复制','内容已写入剪贴板。')}catch(e){toast('复制失败',e.message,'error')}finally{if(btn)btn.blur()}}
var API_BASE=(window.__ATLAS_BOOT__&&window.__ATLAS_BOOT__.apiBase)||'';
function apiUrl(path){return API_BASE?API_BASE+path:path}
async function api(path,options){options=options||{};var headers=Object.assign({accept:'application/json'},options.headers||{});if(state.token)headers.authorization='Bearer '+state.token;var init={method:options.method||'GET',headers:headers,credentials:'include'};if(options.body!==undefined){headers['content-type']='application/json';init.body=JSON.stringify(options.body)}var controller=new AbortController();var timer=setTimeout(function(){controller.abort()},options.timeout||90000);init.signal=controller.signal;try{var res=await fetch(apiUrl(path),init);var text=await res.text();var data=null;if(text){try{data=JSON.parse(text)}catch(e){data=text}}if(res.status===401){if(path==='/api/login'){var lmsg=data&&typeof data==='object'?(data.message||data.error||data.detail):data;throw new Error(lmsg||'用户名或密码错误')}if(!options.__retried&&path!=='/api/auth/refresh'){var rf=await fetch(apiUrl('/api/auth/refresh'),{method:'POST',credentials:'include'});if(rf.ok){var rd=await rf.json().catch(function(){return {}});if(rd&&rd.token){state.token=rd.token;localStorage.setItem('credit_atlas_token',rd.token);headers.authorization='Bearer '+state.token;init.headers=headers;var retry=await fetch(apiUrl(path),init);var rtext=await retry.text();var rdata=null;if(rtext){try{rdata=JSON.parse(rtext)}catch(e){rdata=rtext}}if(retry.ok)return rdata;if(retry.status!==401){var rmsg=rdata&&typeof rdata==='object'?(rdata.message||rdata.error||rdata.detail):rdata;throw new Error(rmsg||('HTTP '+retry.status+' '+retry.statusText))}}}}state.token='';localStorage.removeItem('credit_atlas_token');localStorage.removeItem('ctoken');closeModal();showLogin();throw new Error('登录已失效，请重新登录')}if(!res.ok){var msg=data&&typeof data==='object'?(data.message||data.error||data.detail):data;throw new Error(msg||('HTTP '+res.status+' '+res.statusText))}return data}catch(e){if(e.name==='AbortError')throw new Error('请求超时，请检查服务连接后重试');throw e}finally{clearTimeout(timer)}}
function setButtonBusy(btn,on){if(!btn)return;if(on){if(busy.has(btn))return false;busy.add(btn);btn.dataset.original=btn.innerHTML;btn.style.minWidth=btn.getBoundingClientRect().width+'px';btn.disabled=true;btn.innerHTML='<span class="spinner"></span><span>处理中</span>';return true}btn.disabled=false;btn.innerHTML=btn.dataset.original||btn.innerHTML;busy.delete(btn);btn.style.minWidth='';return true}
async function perform(btn,task){if(btn&&!setButtonBusy(btn,true))return;try{return await task()}catch(e){toast('操作失败',e.message||String(e),'error');throw e}finally{if(btn)setButtonBusy(btn,false)}}
function showLogin(){$('#app').hidden=true;$('#login-screen').hidden=false;$('#login-error').textContent='';var u=$('#login-user');setTimeout(function(){u.focus()},50)}
function showApp(){$('#login-screen').hidden=true;$('#app').hidden=false;$('#admin-name').textContent=state.adminUser;$('#avatar').textContent=Array.from(state.adminUser)[0]||'管';applyRoleUI();scheduleHelpCardCollapse()}
function applyRoleUI(){var admin=state.role!=='user';$$('[data-admin-nav]').forEach(function(b){b.style.display=admin?'':'none'});var usersNav=$$('[data-nav="users"]')[0];if(usersNav)usersNav.style.display=admin?'':'none';if(!admin){state.view='me'}}
function setMain(html){$('#main').innerHTML=html;hydrateIcons($('#main'));try{applyI18n()}catch(e){};window.scrollTo({top:0,behavior:'instant'})}
function updateNav(){$$('[data-nav]').forEach(function(b){var active=b.dataset.nav===state.view;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')});$('#topbar-title').textContent=t(views[state.view][0])}
var helpCardTimer=null;
function collapseHelpCard(){var c=$('#help-card');if(!c)return;c.classList.add('collapsed');if(helpCardTimer){clearTimeout(helpCardTimer);helpCardTimer=null}}
function expandHelpCard(){var c=$('#help-card');if(!c)return;c.classList.remove('collapsed');if(helpCardTimer)clearTimeout(helpCardTimer);helpCardTimer=setTimeout(collapseHelpCard,20000)}
function scheduleHelpCardCollapse(){var c=$('#help-card');if(!c)return;c.classList.remove('collapsed');if(helpCardTimer)clearTimeout(helpCardTimer);helpCardTimer=setTimeout(collapseHelpCard,20000)}
function navigate(view){if(state.role==='user'&&view!=='me')view='me';if(!views[view])view='overview';closeSidebar();if(location.hash==='#/'+view){state.view=view;updateNav();loadView()}else location.hash='/'+view}
function openSidebar(){$('#sidebar').classList.add('open');$('#drawer-mask').hidden=false;document.body.style.overflow='hidden'}
function closeSidebar(){$('#sidebar').classList.remove('open');$('#drawer-mask').hidden=true;if(!$('#modal-root').children.length)document.body.style.overflow=''}
function closeModal(){var root=$('#modal-root');root.innerHTML='';document.body.style.overflow=''}
function modal(opts){var root=$('#modal-root');root.innerHTML='<div class="modal-layer"><section class="modal '+(opts.wide?'wide':'')+'" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><div class="modal-title"><h3 id="modal-title">'+esc(opts.title)+'</h3>'+(opts.subtitle?'<p>'+esc(opts.subtitle)+'</p>':'')+'</div><button type="button" class="icon-btn" data-modal-close aria-label="关闭弹窗">'+icon('close')+'</button></div>'+opts.body+'</section></div>';document.body.style.overflow='hidden';var layer=root.firstElementChild;layer.addEventListener('click',function(e){if(e.target===layer||e.target.closest('[data-modal-close]'))closeModal()});setTimeout(function(){var f=root.querySelector('input:not([type=checkbox]):not([type=radio]),select,textarea,button');if(f)f.focus()},40);return layer}
function formModal(opts){var body='<form id="modal-form" novalidate><div class="modal-body">'+opts.fields+'</div><div class="form-actions"><button type="button" class="btn subtle" data-modal-close>取消</button><button type="submit" class="btn primary">'+esc(opts.submitLabel||'保存')+'</button></div></form>';var layer=modal({title:opts.title,subtitle:opts.subtitle,body:body,wide:opts.wide});var form=$('#modal-form',layer);form.addEventListener('submit',async function(e){e.preventDefault();if(!form.reportValidity())return;var btn=form.querySelector('[type=submit]');try{await perform(btn,function(){return opts.onSubmit(form)})}catch(err){/* perform 已显示具体错误，保留表单供修正 */}});return form}
function confirmModal(opts){var layer=modal({title:opts.title,subtitle:opts.subtitle,body:'<div class="modal-body"><div class="confirm-icon">'+icon('warning')+'</div><p class="confirm-text">'+esc(opts.text)+'</p></div><div class="form-actions"><button class="btn subtle" data-modal-close>取消</button><button id="confirm-submit" class="btn '+(opts.danger===false?'primary':'danger')+'">'+esc(opts.confirmLabel||'确认')+'</button></div>'});$('#confirm-submit',layer).addEventListener('click',async function(e){try{await perform(e.currentTarget,opts.onConfirm)}catch(err){}})}
function pathId(id){return encodeURIComponent(String(id))}
function accountById(id){return cache.accounts.find(function(a){return String(a.id)===String(id)})}
function upstreamById(id){return cache.upstreams.find(function(a){return String(a.id)===String(id)})}
function reqTime(r){return r.createdAtMs||r.timestamp||r.time||r.createdAt||r.at}
function reqStatus(r){return r.statusCode!==undefined?r.statusCode:r.status!==undefined?r.status:r.code}
function reqOk(r){if(typeof r.success==='boolean')return r.success;var s=n(reqStatus(r),-1);return s>=200&&s<400}
function requestRows(list,limit){var data=list.slice(0,limit||list.length);if(!data.length)return empty('暂无请求记录','网关收到流量后，请求明细会显示在这里。','audit');return '<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>时间</th><th>模型 / 路径</th><th>上游 / 账号</th><th>状态</th><th>耗时</th><th> tokens </th></tr></thead><tbody>'+data.map(function(r){var status=reqStatus(r);var latency=r.latencyMs!==undefined?r.latencyMs:r.durationMs;var tokens=r.totalTokens!==undefined?r.totalTokens:(r.inputTokens!==undefined||r.outputTokens!==undefined?n(r.inputTokens)+n(r.outputTokens):r.tokens);var model=r.model||r.path||r.endpoint||'—';var upstream=r.accountName||r.account||r.accountId||r.upstreamName||r.upstream||r.upstreamId||'—';return '<tr><td class="muted mono" data-label="时间">'+esc(dt(reqTime(r)))+'</td><td data-label="模型 / 路径"><div class="cell-main ellipsis" style="max-width:260px" title="'+esc(model)+'">'+esc(model)+'</div><div class="cell-sub mono">'+esc(r.method||'')+'</div></td><td class="muted" data-label="上游 / 账号">'+esc(upstream)+'</td><td data-label="状态"><span class="badge '+(reqOk(r)?'ok':status===undefined?'':'bad')+'">'+esc(status===undefined?(r.success?'成功':'未知'):status)+'</span></td><td class="mono" data-label="耗时">'+esc(latency===undefined?'—':fmt(latency)+' ms')+'</td><td class="mono" data-label="tokens">'+esc(tokens===undefined?'—':fmt(typeof tokens==='object'?tokens.total:tokens))+'</td></tr>'}).join('')+'</tbody></table></div>'}
async function loadView(options){options=options||{};var seq=++state.sequence;if(window.__monitorES){try{window.__monitorES.close()}catch(e){}window.__monitorES=null}setMain(loading());try{await loadUiPlugins();var html=await renderView(state.view);if(seq!==state.sequence)return;setMain(html);if(options.toast)toast('刷新完成',views[state.view][0]+'已更新为最新数据。')}catch(e){if(seq!==state.sequence)return;setMain(errorBox(e));toast('加载失败',e.message,'error')}}
var UI_PLUGINS=[];var UI_PLUGIN_CLEANUP=null;
// 前端细粒度 slot 扩展点：插件可在模块中导出 slots 对象，按槽位名注入 HTML 片段
var UI_SLOTS={};var UI_SLOT_CLEANUPS=[];
function registerUiSlot(name,fn){UI_SLOTS[name]=UI_SLOTS[name]||[];UI_SLOTS[name].push(fn);return function(){UI_SLOTS[name]=UI_SLOTS[name].filter(function(x){return x!==fn})}}
function renderUiSlot(name,ctx){return (UI_SLOTS[name]||[]).map(function(fn){try{return fn(ctx)||''}catch(e){return ''}}).join('')}
window.UI_SLOTS=UI_SLOTS;window.registerUiSlot=registerUiSlot;window.renderUiSlot=renderUiSlot;
function clearUiSlotRegistrations(){while(UI_SLOT_CLEANUPS.length){try{UI_SLOT_CLEANUPS.pop()()}catch(e){}}}
function renderUiChromeSlots(){
  var topActions=document.querySelector('.top-actions');
  if(topActions){
    var topHost=document.getElementById('ui-slot-topbar-actions');
    if(!topHost){topHost=document.createElement('span');topHost.id='ui-slot-topbar-actions';topActions.insertBefore(topHost,topActions.firstChild)}
    topHost.innerHTML=renderUiSlot('topbar.actions',{});
  }
  var side=document.getElementById('sidebar');
  if(side){
    var sideHost=document.getElementById('ui-slot-sidebar-plugins');
    if(!sideHost){sideHost=document.createElement('div');sideHost.id='ui-slot-sidebar-plugins';sideHost.className='ui-slot-sidebar-plugins';var bottomBefore=side.querySelector('.sidebar-bottom');side.insertBefore(sideHost,bottomBefore||null)}
    sideHost.innerHTML=renderUiSlot('sidebar.plugins',{});
  }
}
async function loadUiPlugins(){
  if(!state.token)return;
  clearUiSlotRegistrations();
  var side=document.getElementById('sidebar');var nav=document.getElementById('plugin-nav');
  try{
    var r=await api('/api/ui/plugins');UI_PLUGINS=(r&&r.plugins)||[];
    UI_PLUGINS.forEach(function(p){views['plugin:'+p.id]=[p.title||p.id,p.description||'']});
    if(!side){
      UI_SLOT_CLEANUPS.length=0;
      renderUiChromeSlots();
      return;
    }
    if(nav)nav.remove();
    if(!UI_PLUGINS.length){renderUiChromeSlots();return}
    // 预加载插件模块以注册 slots；无 slots 的模块保留原 mount 行为，由 renderUiView 负责挂载
    await Promise.allSettled(UI_PLUGINS.map(function(p){
      return import(apiUrl(p.module)).then(function(m){
        if(!m||!m.slots||typeof m.slots!=='object')return;
        Object.keys(m.slots).forEach(function(slotName){
          var fn=m.slots[slotName];
          if(typeof fn!=='function')return;
          UI_SLOT_CLEANUPS.push(registerUiSlot(slotName,fn));
        });
      }).catch(function(){});
    }));
    renderUiChromeSlots();
    var label=document.createElement('div');label.className='nav-label';label.id='plugin-nav-label';label.textContent='插件';
    nav=document.createElement('nav');nav.className='nav';nav.id='plugin-nav';nav.setAttribute('aria-label','插件');
    nav.innerHTML=UI_PLUGINS.map(function(p){return '<button class="nav-btn" data-nav="plugin:'+esc(p.id)+'"><span data-icon="bolt"></span>'+esc(p.title||p.id)+'</button>'}).join('');
    var bottom=side.querySelector('.sidebar-bottom');
    side.insertBefore(nav,bottom||null);side.insertBefore(label,bottom||null);
    hydrateIcons(nav);
  }catch(e){renderUiChromeSlots();/* 插件清单不可用时不影响主界面 */}
}
function renderUiView(id){
  var p=UI_PLUGINS.find(function(x){return String(x.id)===String(id)});
  if(!p)return empty('插件页不存在','该插件可能已停用。','bolt');
  setTimeout(function(){
    var root=document.getElementById('ui-plugin-root');if(!root)return;
    import(apiUrl(p.module)).then(function(m){
      if(UI_PLUGIN_CLEANUP){try{UI_PLUGIN_CLEANUP()}catch(e){};UI_PLUGIN_CLEANUP=null;}
      if(typeof m.mount==='function'){var ret=m.mount(root,{api:api,apiUrl:apiUrl,toast:toast,esc:esc,icon:icon,state:state});if(typeof ret==='function')UI_PLUGIN_CLEANUP=ret;}
      else root.innerHTML='<div class="card"><div class="card-body">插件模块未导出 mount()。</div></div>';
    }).catch(function(e){root.innerHTML='<div class="card"><div class="card-body">插件模块加载失败：'+esc(e.message||String(e))+'</div></div>'});
  },0);
  return pageHead(p.title||p.id,p.description||'')+'<div id="ui-plugin-root"></div>';
}
async function renderView(view){if(view.indexOf('plugin:')===0)return renderUiView(view.slice(7));if(view==='overview')return renderOverview();if(view==='accounts')return renderAccounts();if(view==='rotation')return renderRotation();if(view==='devices')return renderDevices();if(view==='analytics')return renderAnalytics();if(view==='ledger')return renderLedger();if(view==='models')return renderModels();if(view==='providers')return renderProviders();if(view==='keys')return renderKeys();if(view==='usage')return renderUsage();if(view==='freezes')return renderFreezes();if(view==='users')return renderUsers();if(view==='apiusage')return renderApiUsage();if(view==='monitor')return renderMonitor();if(view==='me')return renderMe();if(view==='settings')return renderSettings();if(view==='security')return renderSecurity();if(view==='pluginmgr')return renderPluginManager();if(view==='help')return renderHelp();return renderOverview()}
async function renderOverview(){
  var results=await Promise.allSettled([api('/api/platform/overview'),api('/api/platform/gateway/requests')]);
  if(results[0].status==='rejected')throw results[0].reason;
  var d=results[0].value||{};var a=d.accounts||{},c=d.checkins||{},g=d.gateway||{};
  var recent=results[1].status==='fulfilled'?rows(results[1].value):(Array.isArray(g.requests)?g.requests:[]);
  if(results[1].status==='rejected')toast('最近请求未加载',results[1].reason.message,'warn');
  var total=n(a.total),healthy=n(a.healthy),rate=total?healthy/total*100:0;
  var entries=Array.isArray(a.byPlatform)?a.byPlatform.map(function(x){return [x.platform,x.total]}):Object.entries(a.byPlatform||{});
  var sum=entries.reduce(function(s,x){return s+n(x[1])},0);
  var upstreams=Array.isArray(g.upstreams)?g.upstreams:[];
  var activeUpstreams=upstreams.filter(function(u){return u.enabled!==false&&u.status==='healthy'}).length;
  var upstreamCount=g.activeUpstreams!==undefined?g.activeUpstreams:activeUpstreams;
  var okRate=n(g.successRate);
  var healthTone=rate>=90?'ok':rate>=60?'warn':'bad';
  var dist=entries.length?'<div class="platform-list platform-list-compact">'+entries.sort(function(x,y){return n(y[1])-n(x[1])}).map(function(x){
    var width=sum?Math.max(0,Math.min(100,n(x[1])/sum*100)):0;
    return '<div class="platform-row"><div class="platform-name"><i style="background:'+pcolor(x[0])+'"></i>'+ptag(x[0])+'</div><div class="bar-track"><div class="bar-fill" style="width:'+width.toFixed(2)+'%;background:'+pcolor(x[0])+'"></div></div><div class="platform-count num">'+fmt(x[1])+'</div></div>'
  }).join('')+'</div><div class="mini-meta"><span>覆盖 '+entries.length+' 个平台</span><span>共 '+fmt(sum)+' 个账号</span></div>':'';
  var html=pageHead('运行总览','账号、凭据、模型网关与流量在同一条运行链路上。','<button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新</button>');

  // 1) 态势开篇：一个主数字 + 三段运行链路
  html+='<section class="pulse-grid">'
    +'<article class="card pulse-main"><div class="pulse-kicker">运行态势 · '+esc(new Date().toLocaleDateString('zh-CN',{month:'2-digit',day:'2-digit',weekday:'short'}))+'</div>'
    +'<div class="pulse-hero"><span class="pulse-num">'+pct(rate)+'</span><span class="pulse-label">账号健康度</span></div>'
    +'<div class="pulse-bar"><i class="'+healthTone+'" style="width:'+Math.max(0,Math.min(100,rate)).toFixed(1)+'%"></i></div>'
    +'<div class="pulse-meta"><span><b>'+fmt(healthy)+'</b> / '+fmt(total)+' 健康</span><span><b>'+fmt(a.enabled)+'</b> 已启用</span><span>今日签到 <b>'+fmt(c.today)+'</b></span></div>'
    +'</article>'
    +'<div class="pulse-chain" aria-label="运行链路">'
    +chainStep('账号','ok',fmt(total)+' 个账号', 'accounts')
    +chainStep('凭据','ok' ,'来自凭据目录','devices')
    +chainStep('模型网关',activeUpstreams>0?'ok':(upstreamCount>0?'warn':'bad'),activeUpstreams+' / '+upstreams.length+' 上游健康','models')
    +chainStep('请求',okRate>=95?'ok':okRate>=60?'warn':'bad',fmt(g.requests24h)+' 次 / 24h','usage')
    +'</div></section>';

  // 2) 四个关键指标
  html+='<section class="kpi-grid">'
    +'<article class="card kpi" style="--accent:var(--blue);--glow:rgba(134,182,255,.07)"><div class="kpi-top"><span>账号总数</span><i class="kpi-icon">'+icon('accounts')+'</i></div><div class="kpi-value">'+fmt(total)+'</div><div class="kpi-foot"><b>'+fmt(a.enabled)+'</b> 个已启用</div></article>'
    +'<article class="card kpi" style="--accent:var(--mint);--glow:rgba(127,227,196,.06)"><div class="kpi-top"><span>账号健康度</span><i class="kpi-icon">'+icon('shield')+'</i></div><div class="kpi-value">'+pct(rate)+'</div><div class="kpi-foot"><b>'+fmt(healthy)+'</b> / '+fmt(total)+' 个健康账号</div></article>'
    +'<article class="card kpi" style="--accent:var(--amber);--glow:rgba(242,199,107,.07)"><div class="kpi-top"><span>今日签到</span><i class="kpi-icon">'+icon('checkin')+'</i></div><div class="kpi-value">'+fmt(c.today)+'</div><div class="kpi-foot"><b>'+fmt(c.claimed)+'</b> 已领取 · '+fmt(c.already)+' 已签 · '+fmt(c.failed)+' 失败</div></article>'
    +'<article class="card kpi" style="--accent:var(--violet);--glow:rgba(182,164,255,.07)"><div class="kpi-top"><span>24h 网关请求</span><i class="kpi-icon">'+icon('bolt')+'</i></div><div class="kpi-value">'+fmt(g.requests24h)+'</div><div class="kpi-foot">成功率 <b>'+pct(okRate)+'</b></div></article></section>';

  // 3) 双栏明细
  html+='<section class="section-grid" style="grid-template-columns:minmax(240px,.62fr) minmax(0,1.38fr)"><article class="card"><div class="card-head"><div><h3>平台账号分布</h3><p>按账号所属平台统计</p></div><button class="icon-btn" data-nav="accounts" aria-label="查看账号管理">'+icon('arrow')+'</button></div><div class="card-body">'+(dist||empty('还没有账号分布','接入账号后，这里会显示平台构成。','accounts'))+'</div></article>'
    +'<article class="card"><div class="card-head"><div><h3>最近网关请求</h3><p>最新流量与上游响应</p></div><button class="icon-btn" data-nav="usage" aria-label="查看请求与审计">'+icon('arrow')+'</button></div>'+requestRows(recent,6)+'</article></section>';
  return renderUiSlot('overview.top',{}) + html;
}
function chainStep(title,tone,detail,view){
  return '<button class="chain-step '+tone+'" data-nav="'+view+'"><span class="chain-dot"></span><span class="chain-title">'+esc(title)+'</span><span class="chain-detail">'+esc(detail)+'</span></button>';
}
function autoManagePanel(s){
  s=s||{};
  var ack=s.checkinOwnerAcknowledged===true&&s.refreshOwnerAcknowledged===true;
  var autoAcc=cache.accounts.filter(function(a){return a.enabled!==false&&a.present!==false&&(a.checkinEnabled!==undefined?a.checkinEnabled:(a.checkin&&a.checkin.enabled)!==false)}).length;
  var refreshable=cache.accounts.filter(function(a){return a.refreshable===true}).length;
  var running=s.checkinEnabled===true||s.refreshEnabled===true;
  return '<section class="card" id="account-auto-manage" style="margin-bottom:16px;border-color:rgba(110,168,255,.28)"><div class="card-head"><div><h3>自动管理 <span class="badge '+(running?'ok':'no-dot')+'">'+(running?'运行中':'未启用')+'</span></h3>'
    +'<p>由本服务定时执行「自动签到」与「自动续期」；启用前请停止其它同账号的签到 / 续期程序，并勾选下方确认，确保本服务是唯一写入者。</p></div></div>'
    +'<div class="card-body"><form id="auto-manage-form" class="form-grid" novalidate>'
    +'<div class="field"><label for="auto-checkin-interval">账号逐一签到间隔（分钟）</label><input id="auto-checkin-interval" name="checkinIntervalMin" type="number" min="1" max="10080" step="1" value="'+Math.round(n(s.checkinIntervalMs,5*60000)/60000)+'"></div>'
    +'<div class="field"><label for="auto-refresh-ahead">到期前自动续期（分钟）</label><input id="auto-refresh-ahead" name="refreshAheadMin" type="number" min="1" max="43200" step="1" value="'+Math.round(n(s.refreshAheadMs,7*86400000)/60000)+'"></div>'
    +'<label class="check"><input type="checkbox" name="checkinEnabled" '+(s.checkinEnabled?'checked':'')+'>启用自动签到（每间隔按设定分钟逐一签到一个待签账号，当天已签跳过）</label>'
    +'<label class="check"><input type="checkbox" name="refreshEnabled" '+(s.refreshEnabled?'checked':'')+'>启用自动续期（各账号按自身到期时间，在到期前设定分钟数自动续期）</label>'
    +'<label class="check"><input type="checkbox" name="ownerAck" '+(ack?'checked':'')+'>确认本服务是这些账号唯一的签到 / 续期写入者（其它程序已停止）</label>'
    +'<div class="field-help" style="grid-column:1/-1;margin-top:-2px">当前参与自动签到的账号 <b>'+fmt(autoAcc)+'</b> 个（可在账号「编辑」里单独开关「允许自动签到」）；可自动续期的账号 <b>'+fmt(refreshable)+'</b> 个（凭据带 refreshToken）。</div>'
    +'<div class="form-actions" style="grid-column:1/-1;border-top:0;padding-top:0"><button type="submit" class="btn primary">'+icon('checkin')+'保存自动管理</button></div></form></div></section>';
}
async function renderAccounts(){
  var payload=await api('/api/platform/accounts');
  cache.accounts=rows(payload);state.accounts=cache.accounts;
  var settingsRaw=await api('/api/platform/settings');
  var settings=(settingsRaw&&settingsRaw.data&&typeof settingsRaw.data==='object')?settingsRaw.data:(settingsRaw||{});
  cache.settings=settings;
  var checkinHistory=[];try{var ckRaw=await api('/api/platform/checkins');checkinHistory=rows(ckRaw)}catch(e){}
  cache.checkins=checkinHistory;
  var enabled=cache.accounts.filter(function(a){return a.enabled!==false}).length;
  var healthy=cache.accounts.filter(function(a){return a.healthy===true}).length;
  var expiring=cache.accounts.filter(function(a){return a.expiringSoon===true||(a.expiresAtMs&&a.expiresAtMs>Date.now()&&a.expiresAtMs-Date.now()<=7*86400000)}).length;
  var h=pageHead('账号管理','添加账号、可用性检测、重新授权、续期、删除、启停、路由权重、自动管理与签到都在这一页管理。','<button class="btn primary" data-action="add-account">'+icon('plus')+'添加账号</button><button class="btn" data-action="probe-all-accounts">'+icon('shield')+'一键检测全部账号</button><button class="btn" data-action="run-checkins">'+icon('play')+'全部账号签到</button><button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新状态</button>');
  var cards='<article class="card kpi" style="--accent:var(--blue)"><div class="kpi-top"><span>账号总数</span><i class="kpi-icon">'+icon('accounts')+'</i></div><div class="kpi-value">'+fmt(cache.accounts.length)+'</div><div class="kpi-foot"><b>'+fmt(enabled)+'</b> 个已启用</div></article>'
    +'<article class="card kpi" style="--accent:var(--mint)"><div class="kpi-top"><span>健康账号</span><i class="kpi-icon">'+icon('shield')+'</i></div><div class="kpi-value">'+fmt(healthy)+'</div><div class="kpi-foot">共 '+fmt(cache.accounts.length)+' 个账号</div></article>'
    +'<article class="card kpi" style="--accent:var(--amber)"><div class="kpi-top"><span>凭据到期</span><i class="kpi-icon">'+icon('clock')+'</i></div><div class="kpi-value">'+fmt(expiring)+'</div><div class="kpi-foot">7 日内到期（含已到期）</div></article>'
    +'<article class="card kpi" style="--accent:var(--violet)"><div class="kpi-top"><span>可续期账号</span><i class="kpi-icon">'+icon('refresh')+'</i></div><div class="kpi-value">'+fmt(cache.accounts.filter(function(a){return a.refreshable===true}).length)+'</div><div class="kpi-foot">带 refreshToken 的账号；当前凭据无 refreshToken，需重新授权才能获得可续期凭据</div></article>';
  h+='<section class="kpi-grid" style="margin-bottom:16px">'+cards+'</section>';
  // 今日积分获取统计（总积分 + 各平台）
  var todayStr=new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
  var todayClaimed={};
  (checkinHistory||[]).forEach(function(x){var day=String(x.finishedAt||x.startedAt||'');if(!day)return;var d8=new Date(Date.parse(day)+8*3600e3).toISOString().slice(0,10);if(d8!==todayStr)return;var st=String(x.status||'').toLowerCase();if(x.ok===true&&['claimed','success','ok','成功','成功领取'].includes(st)){var k=(x.platform||'')+'|'+(x.accountId||x.account||'');todayClaimed[k]=Math.max(Number(todayClaimed[k]||0),Number(x.credit||0))}});
  var gainByPlat={};var gainTotal=0;var gainAccounts=Object.keys(todayClaimed).length;
  Object.keys(todayClaimed).forEach(function(k){var pf=k.split('|')[0]||'未知';gainByPlat[pf]=(gainByPlat[pf]||0)+todayClaimed[k];gainTotal+=todayClaimed[k]});
  var gainPlatHtml=Object.keys(gainByPlat).length?Object.keys(gainByPlat).sort(function(a,b){return gainByPlat[b]-gainByPlat[a]}).map(function(pf){return '<span class="badge info no-dot" style="margin-right:6px">'+esc(pf)+' +'+fmt(gainByPlat[pf])+'</span>'}).join(''):'<span class="muted">今日暂无成功领取的积分</span>';
  h+='<section class="card" id="today-gain-card" style="margin-bottom:16px"><div class="card-head"><div><h3>今日积分获取</h3><p>按账号去重后累加成功领取的积分（已签不重复计）</p></div></div><div class="card-body" style="display:flex;gap:18px;flex-wrap:wrap;align-items:center"><div><div class="kpi-value" style="font-size:26px;line-height:1.1">'+fmt(gainTotal)+'</div><div class="muted" style="font-size:12px">今日总获取积分 · 成功领取账号 '+fmt(gainAccounts)+' 个</div></div><div style="display:flex;gap:6px;flex-wrap:wrap">'+gainPlatHtml+'</div></div></section>';
  h+='<section class="card" style="margin-top:16px"><div class="toolbar"><div class="search">'+icon('search')+'<input id="account-search" value="'+esc(state.accountQuery)+'" placeholder="搜索账号、平台或 ID…" aria-label="搜索账号"></div><select id="account-platform" aria-label="按平台筛选"><option value="">全部平台</option>'+Array.from(new Set(PROVIDERS.map(function(p){return p.name}).concat(cache.accounts.map(function(a){return a.platform}).filter(Boolean)))).sort().map(function(p){return '<option value="'+esc(p)+'" '+(state.accountPlatform===p?'selected':'')+' style="color:'+pcolor(p)+'">'+esc(platform(p))+'</option>'}).join('')+'</select><button type="button" id="account-search-btn" class="btn primary small-btn" title="按当前搜索词与平台筛选并刷新数据">'+icon('search',14)+'搜索</button><span id="account-count" class="result-count">'+esc(accountCountText())+'</span></div><div id="accounts-table">'+accountsTable()+'</div></section>';
  h+=checkinSection(cache.accounts,checkinHistory,settings);
  h+=autoManagePanel(settings);
  return h;
}
function checkinSection(accounts,history,settings){
  history=Array.isArray(history)?history:[];
  settings=settings||{};
  var cstDay=function(v){var t=Date.parse(v||'');if(!Number.isFinite(t))return '';return new Date(t+8*3600e3).toISOString().slice(0,10)};
  var today=new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
  var todayList=history.filter(function(x){return cstDay(x.finishedAt||x.startedAt)===today});
  // 只统计「成功领取积分」：ok=true 且 claim 成功（claimed/success），已经签过（already）不重复计为成功领取
  var claimOkStatus=function(st){var k=String(st||'').toLowerCase();return k==='claimed'||k==='success'||k==='ok'||k==='成功'||k==='成功领取'};
  var okTodayList=todayList.filter(function(x){return x.ok===true&&claimOkStatus(x.status)});
  var okToday=okTodayList.length;
  // 今日获取积分：按账号取今日成功领取记录中的最大值再求和，避免同账号多次记录重复累计
  var gainedByAccount={};
  todayList.forEach(function(x){var st=String(x.status||'');if(x.ok===true&&claimOkStatus(st)){var k=(x.platform||'')+'|'+(x.accountId||x.account||'');gainedByAccount[k]=Math.max(Number(gainedByAccount[k]||0),Number(x.credit||0))}});
  var gainedToday=Object.keys(gainedByAccount).reduce(function(sum,k){return sum+gainedByAccount[k]},0);
  // 参与自动签到的账号数（分母）；未启用/停用的不算
  var autoCount=accounts.filter(function(a){return a.enabled!==false&&a.present!==false&&(a.checkinEnabled!==undefined?a.checkinEnabled:(a.checkin&&a.checkin.enabled)!==false)}).length;
  // 自动签到已成功的账号数（按账号去重）
  var okAccountKeys=Object.keys(gainedByAccount).length;
  // 今日积分按平台拆解
  var gainedByPlatform={};
  Object.keys(gainedByAccount).forEach(function(k){var pf=k.split('|')[0]||'未知';gainedByPlatform[pf]=(gainedByPlatform[pf]||0)+gainedByAccount[k]});
  // 当前参与自动签到的账号数：账号启用 + 账号级允许自动签到 + 账号存在
  var autoEnabled=settings.checkinEnabled!==false;
  var autoReady=accounts.filter(function(a){return a.enabled!==false&&a.present!==false&&(a.checkinEnabled!==undefined?a.checkinEnabled:(a.checkin&&a.checkin.enabled)!==false)}).length;
  var html='<section class="card" id="account-checkin" style="margin-top:16px"><div class="card-head"><div><h3>签到</h3><p>平台签到执行与签到记录：今日已执行 '+fmt(todayList.length)+' 次、成功 '+fmt(okToday)+' 条；支持逐账号签到，或点页面顶部「全部账号签到」批量执行。</p></div></div>';
  // KPI 卡片行
  html+='<div class="kpi-grid" style="margin-bottom:14px">'
    +'<article class="card kpi" style="--accent:var(--amber)"><div class="kpi-top"><span>今日获取积分</span><i class="kpi-icon">'+icon('bolt')+'</i></div><div class="kpi-value">'+fmt(gainedToday)+'</div><div class="kpi-foot">今日签到成功领取累计（已领取不重复累计）</div></article>'
    +'<article class="card kpi" style="--accent:var(--blue)"><div class="kpi-top"><span>今日成功领取积分账号</span><i class="kpi-icon">'+icon('checkin')+'</i></div><div class="kpi-value">'+fmt(okAccountKeys)+'</div><div class="kpi-foot">成功领取积分的账号数（去重）</div></article>'
    +'<article class="card kpi" style="--accent:var(--mint)"><div class="kpi-top"><span>今日已成功签到</span><i class="kpi-icon">'+icon('success')+'</i></div><div class="kpi-value">'+fmt(okToday)+'</div><div class="kpi-foot">仅统计成功领取积分的记录（不含已签）</div></article>'
    +'<article class="card kpi" style="--accent:var(--violet)"><div class="kpi-top"><span>参与自动签到</span><i class="kpi-icon">'+icon('accounts')+'</i></div><div class="kpi-value">'+fmt(autoReady)+'</div><div class="kpi-foot">已启用且允许自动签到的账号</div></article>'
    +'</div>';
  // 自动签到总开关 + 每账号独立开关
  html+='<div class="card" style="border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin-bottom:14px;background:rgba(127,227,196,.03)">'
    +'<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">'
    +'<div><b style="font-size:13px">自动签到</b> <span class="badge '+(autoEnabled?'ok':'no-dot')+' no-dot">'+(autoEnabled?'已开启':'已关闭')+'</span>'
    +'<div class="field-help" style="margin:4px 0 0">默认开启，仅对「已启用且允许自动签到」的账号执行；关闭后停止全部自动签到（手动签到不受影响），可随时重新开启。</div></div>'
    +'<label class="check" style="min-height:28px"><input type="checkbox" data-action="toggle-auto-checkin" '+(autoEnabled?'checked':'')+'><span>启用自动签到</span></label>'
    +'</div></div>';
  var accRows=accounts.map(function(a){
    var last=a.checkin||{};
    var ck=ckLabel(last.lastStatus||'');var ckCls=ckKind(last.lastStatus||'');
    var at=dt(last.lastRunAt);
    var autoOn=a.checkinEnabled!==false&&(a.checkin?a.checkin.enabled!==false:true);
    return '<tr data-checkin-account="'+esc(a.id)+'"><td data-label="账号"><div class="account-cell">'+glyph(a.platform)+'<div style="min-width:0"><div class="cell-main ellipsis" title="'+esc(acctLabel(a))+'">'+esc(acctLabel(a)||a.id)+'</div><div class="cell-sub">'+ptag(a.platform)+'</div></div></div></td>'
      +'<td data-label="启用">'+healthBadge(a)+'</td>'
      +'<td data-label="自动签到"><label class="check" style="min-height:26px"><input type="checkbox" data-action="toggle-account-auto-checkin" data-id="'+esc(a.id)+'" '+(autoOn?'checked':'')+'><span class="faint" style="font-size:10.5px">'+(autoOn?'已开启':'已关闭')+'</span></label></td>'
      +'<td data-label="最近签到"><div class="tdv"><div class="ck-line ck-'+ckCls+'"><i></i>'+esc(last.lastStatus?ck:'未签到')+'</div><span class="acct-sub">'+esc(at)+'</span></div></td>'
      +'<td data-label="操作"><div class="row-actions"><button class="btn small-btn acct-checkin" data-action="checkin-account" data-id="'+esc(a.id)+'" title="'+(function(){var pl=providerOf(a.platform);return (pl&&(pl.capabilities||[]).indexOf('checkin')>=0)?'立即签到':'该供应商不支持签到'})()+'" '+((function(){var pl=providerOf(a.platform);return (pl&&(pl.capabilities||[]).indexOf('checkin')>=0)?'':'disabled'})())+'>'+icon('checkin',13)+'签到</button></div></td></tr>';
  }).join('');
  html+='<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>账号</th><th>状态</th><th>自动签到</th><th>最近签到</th><th>操作</th></tr></thead><tbody>'+(accRows||'<tr><td colspan="5" class="muted">暂无账号</td></tr>')+'</tbody></table></div>';
  var histRows=history.slice(0,50).map(function(x){var acc=accounts.find(function(a){return a.platform===x.platform&&(a.account===x.account||a.accountId===x.accountId)});var nm=(acc&&acctLabel(acc))||x.account||'';return '<tr><td class="mono muted" data-label="完成时间">'+esc(fullDt(x.finishedAt||x.startedAt))+'</td><td data-label="平台">'+ptag(x.platform||'')+'</td><td data-label="账号"><div class="cell-main">'+esc(nm)+'</div></td><td data-label="结果">'+(x.ok?'<span class="badge ok no-dot">'+esc(ckLabel(x.status))+'</span>':'<span class="badge bad no-dot">'+esc(ckLabel(x.status||'failed'))+'</span>')+'</td><td data-label="积分" class="num">'+fmt(x.credit||0)+'</td><td data-label="说明" class="muted">'+esc(x.message||'')+'</td></tr>'}).join('');
  html+='<div class="card-head" style="margin-top:14px"><div><h4 style="margin:0">签到记录</h4><p>最近 '+fmt(Math.min(50,history.length))+' 条</p></div></div>'+(histRows?'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>完成时间</th><th>平台</th><th>账号</th><th>结果</th><th>积分</th><th>说明</th></tr></thead><tbody>'+histRows+'</tbody></table></div>':empty('暂无签到记录','点「全部账号签到」或某一行的「签到」后产生记录。','checkin'));
  return html+'</section>';
}
function ckLabel(raw){var v=String(raw===undefined||raw===null?'':raw).trim();var k=v.toLowerCase();if(!k)return '未签到';if(k==='already'||k==='checked'||k==='已签'||k==='已签到')return '已签到';if(k==='claimed'||k==='success'||k==='ok'||k==='成功'||k==='成功领取')return '成功领取';if(k==='failed'||k==='fail'||k==='error'||k==='失败')return '失败';if(k==='skipped'||k==='disabled')return '已跳过';return v}
function ckKind(raw){var k=String(raw||'').toLowerCase();if(!k)return 'none';if(k==='already'||k==='checked'||k==='已签'||k==='已签到')return 'ok';if(k==='claimed'||k==='success'||k==='ok'||k==='成功'||k==='成功领取')return 'win';if(k==='failed'||k==='fail'||k==='error'||k==='失败')return 'bad';return 'none'}
function shortId(v){var s=String(v||'');if(s.length<=12)return s;return s.slice(0,8)+'…'+s.slice(-4)}
function filteredAccounts(){
  var q=state.accountQuery.trim().toLowerCase();
  return cache.accounts.filter(function(a){
    var matchesQ=!q||[a.account,a.accountId,a.platform,a.id,a.upstreamId,a.displayPhone,a.displayName].join(' ').toLowerCase().includes(q);
    return matchesQ&&(!state.accountPlatform||a.platform===state.accountPlatform);
  });
}
// 账号表格的局部刷新：搜索、排序、平台筛选共用这一条路径，
// 保证表格内容与「显示 N / M 个账号」计数始终来自同一份筛选结果。
function accountCountText(){
  return '显示 '+filteredAccounts().length+' / '+cache.accounts.length+' 个账号';
}
function refreshAccountsTable(){
  var box=document.getElementById('accounts-table');
  if(box){box.innerHTML=accountsTable();hydrateIcons(box)}
  var count=document.getElementById('account-count');
  if(count)count.textContent=accountCountText();
}
function accountsTable(){
  var list=filteredAccounts();
  // 排序：默认按账号名称正向（A-Z）；点击列头在正向/逆向间切换
  var sortKey=state.accountSortKey||'account',sortDir=state.accountSortDir||'asc';
  function sortVal(a){
    if(sortKey==='account')return String(acctLabel(a)||a.account||'').toLowerCase();
    if(sortKey==='status')return String(a.enabled===false?'已停用':(a.status||'')).toLowerCase()+'|'+(a.healthy?'0':'1');
    if(sortKey==='route'){var up=a.upstreamId||'默认路由';return (a.priority===undefined?'999999':String(a.priority).padStart(6,'0'))+'|'+String(a.weight===undefined?'0':a.weight).padStart(6,'0')+'|'+String(up).toLowerCase();}
    if(sortKey==='expires')return Number(a.expiresAtMs||0);
    return '';
  }
  list=list.slice().sort(function(a,b){var va=sortVal(a),vb=sortVal(b);var r=(typeof va==='number'||typeof vb==='number')?(Number(va)-Number(vb)):String(va).localeCompare(String(vb),'zh-CN');return sortDir==='desc'?-r:r});
  if(!list.length)return empty(cache.accounts.length?'没有匹配的账号':'账号池为空',cache.accounts.length?'尝试更换搜索词或平台筛选。':'点「添加账号」即可导入凭据。','accounts');
  function th(key,label,extra){var active=sortKey===key;return '<th class="acct-sort-th'+(active?' is-sorted':'')+'" data-action="sort-accounts" data-sort="'+key+'" style="cursor:pointer;user-select:none;'+(extra||'')+'">'+esc(label)+(active?'<span class="sort-tri">'+(sortDir==='asc'?'▲':'▼')+'</span>':'')+'</th>';}
  return '<div class="table-wrap"><table class="table accounts-table responsive-table"><thead><tr>'+th('account','账号')+th('status','状态')+th('route','路由配置')+th('expires','到期时间')+'<th style="text-align:right">操作</th></tr></thead><tbody>'+list.map(function(a){
    var upStream=a.upstreamId||'默认路由';
    var refreshTxt=a.refreshRevoked===true?'refreshToken 已失效，请重新授权':(a.refreshable?'支持自动刷新':'不可自动刷新（无 refreshToken）');
    var statusTxt=a.enabled===false?'已停用':(a.status==='active'?'已启用':(a.status==='invalid'?'凭据无效':(a.status==='expired'?'已过期':(a.status||''))));
    var probeTxt=a.lastProbeAt?('<span class="acct-sub" title="'+esc(a.lastProbeError||'')+'">最近检测 '+esc(dt(a.lastProbeAt))+(a.lastProbeError?' · '+esc(String(a.lastProbeError).slice(0,40)):'')+'</span>'):'<span class="acct-sub">尚未检测</span>';
    return '<tr>'
      +'<td data-label="账号" class="acct-first" style="--pc:'+pcolor(a.platform)+'"><div class="tdv"><div class="account-cell">'+glyph(a.platform)+'<div class="acct-id"><b class="acct-name" title="'+esc(acctLabel(a))+'">'+esc(acctLabel(a)||'未命名账号')+'</b><div class="acct-meta">'+ptag(a.platform)+'<span class="acct-uid" title="'+esc(a.id)+'">'+esc(shortId(a.id))+'</span>'+phoneCopyTextBtn(a,'复制手机号')+'</div></div></div></div></td>'
      +'<td data-label="状态"><div class="tdv"><div class="acct-state">'+healthBadge(a)+'</div><span class="acct-sub">'+esc(statusTxt)+'</span>'+probeTxt+'</div></td>'
      +'<td data-label="路由配置"><div class="tdv"><div class="stat-line"><span class="stat-chip" title="优先级">P<b>'+esc(a.priority===undefined?'—':a.priority)+'</b></span><span class="stat-chip" title="权重">W<b>'+esc(a.weight===undefined?'—':a.weight)+'</b></span></div><span class="acct-sub" title="'+esc(upStream)+'">'+esc(upStream)+'</span></div></td>'
      +'<td data-label="到期时间"><div class="tdv"><div class="stat-line mono">'+esc(dt(a.expiresAtMs))+'</div><span class="acct-sub">'+esc(refreshTxt)+'</span></div></td>'
      +'<td data-label="操作"><div class="tdv"><div class="row-actions"><button class="btn small-btn subtle" data-action="probe-account" data-id="'+esc(a.id)+'" title="检测该账号是否可用（只读请求，不消耗积分）">'+icon('shield',12)+'检测</button><button class="btn small-btn subtle" data-action="reauthorize-account" data-id="'+esc(a.id)+'" title="为该账号重新发起平台授权登录">'+icon('key',12)+'重新授权</button><button class="icon-btn" data-action="edit-account" data-id="'+esc(a.id)+'" title="编辑账号" aria-label="编辑账号">'+icon('edit')+'</button><button class="icon-btn danger-text" data-action="delete-account" data-id="'+esc(a.id)+'" title="删除账号" aria-label="删除账号">'+icon('trash')+'</button></div></div></td>'
      +'</tr>'}).join('')+'</tbody></table></div>'}

// ================= 用量分析（今日看板 / 趋势 / 时段分布 / 对比）=================

// ================= 轮换策略（账号轮换规则 + 失败冷却 + 轮换运行态） =================
function rotStrategyNames(){var m={priority:'多级优先级',weighted:'按权重随机','round-robin':'轮询','least-recently-used':'最久未使用优先'};(window.__customStrategies||[]).forEach(function(c){m[c.id]='自定义：'+c.name});return m}
function rotDirName(d){return d==='desc'?'降序':'升序'}
function rotFieldLabel(fields,id){var f=(fields||[]).find(function(x){return x.id===id});return f?f.label:id}
function priorityLevelRowHtml(fields,level){
  level=level||{field:'priority',direction:'asc'};
  var fieldOpts=(fields&&fields.length?fields:[{id:'priority',label:'账号优先级数值'}]).map(function(f){return '<option value="'+esc(f.id)+'" '+(f.id===level.field?'selected':'')+'>'+esc(f.label)+'</option>'}).join('');
  return '<div class="pt-level-row" style="display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap"><span class="faint" style="font-size:11px;min-width:42px">条件</span><select name="plField" style="flex:1;min-width:150px;min-height:32px;padding:4px 8px;font-size:11.5px">'+fieldOpts+'</select><select name="plDir" style="min-width:86px;min-height:32px;padding:4px 8px;font-size:11.5px"><option value="asc" '+(level.direction==='asc'?'selected':'')+'>升序（小/早优先）</option><option value="desc" '+(level.direction==='desc'?'selected':'')+'>降序（大/晚优先）</option></select><button type="button" class="btn small-btn subtle" data-action="rotation-remove-level" title="移除这一级条件" aria-label="移除这一级条件">移除</button></div>';
}
function priorityLevelsEditorHtml(fields,levels,containerId){
  levels=(levels&&levels.length)?levels:[{field:'priority',direction:'asc'}];
  return '<div id="'+esc(containerId)+'" data-pt-levels="1">'+levels.map(function(l){return priorityLevelRowHtml(fields,l)}).join('')+'</div>'
    +'<div style="display:flex;gap:8px;align-items:center"><button type="button" class="btn small-btn subtle" data-action="rotation-add-level" data-target="'+esc(containerId)+'">'+icon('plus',12)+'添加一级条件</button><span class="field-help" style="margin:0">按顺序逐级比较：前一级相同才看下一级；无数据的账号始终排最后。最多 8 级。</span></div>';
}
function collectPriorityLevels(containerId){
  var box=document.getElementById(containerId);if(!box)return [];
  return Array.from(box.querySelectorAll('.pt-level-row')).map(function(row){
    var f=row.querySelector('[name=plField]'),d=row.querySelector('[name=plDir]');
    return {field:f?f.value:'priority',direction:d?d.value:'asc'};
  }).filter(function(x){return x.field});
}
function rotProfileSummary(p,fields){
  var strat=rotStrategyNames()[p.strategy]||p.strategy||'多级优先级';
  var extra='';
  if(p.strategy==='priority'&&Array.isArray(p.priorityLevels)&&p.priorityLevels.length){extra='<div class="cell-sub">'+p.priorityLevels.map(function(l,i){return (i+1)+'. '+esc(rotFieldLabel(fields,l.field))+'（'+rotDirName(l.direction)+'）'}).join(' → ')+'</div>'}
  var scope=(Array.isArray(p.platformScope)&&p.platformScope.length)?p.platformScope.map(function(x){return ptag(x)}).join(' '):'<span class="badge no-dot">不限平台</span>';
  var purpose=[];if(!p.purpose||p.purpose.model!==false)purpose.push('模型请求');if(!p.purpose||p.purpose.checkin!==false)purpose.push('签到');if(!p.purpose||p.purpose.search!==false)purpose.push('搜索');
  return {strat:strat,extra:extra,scope:scope,purpose:purpose.join(' / ')||'—'};
}
async function renderRotation(){
  var results=await Promise.allSettled([api('/api/platform/accounts'),api('/api/platform/account-rotation')]);
  var accounts=results[0].status==='fulfilled'?rows(results[0].value):[];
  var rot=results[1].status==='fulfilled'?(results[1].value||{}):{};
  var rotSet=rot.settings||{enabled:true,strategy:'priority',cooldownMs:1800000,failureThreshold:3,priorityLevels:[{field:'priority',direction:'asc'}]};
  var fields=Array.isArray(rot.priorityFields)?rot.priorityFields:[];cache.rotationFields=fields;
  var profiles=Array.isArray(rot.profiles)?rot.profiles:[];window.__rotationProfiles=profiles;
  var customStrategies=Array.isArray(rot.customStrategies)?rot.customStrategies:[];window.__customStrategies=customStrategies;
  var priorityLevels=Array.isArray(rotSet.priorityLevels)&&rotSet.priorityLevels.length?rotSet.priorityLevels:[{field:'priority',direction:'asc'}];
  var rotState=Array.isArray(rot.state)?rot.state:[];
  var cooling=rotState.filter(function(x){return x.cooldownUntil&&x.cooldownUntil>Date.now()}).length;
  var strategyNames=rotStrategyNames();
  var activeProfile=profiles.find(function(p){return p.active});
  var html=pageHead('轮换策略','账号轮换规则、多级优先级与多策略方案管理；作用于签到、续期与模型请求选号。模型只有一个上游平台时只在该平台账号内轮换；模型在多个平台都存在时，把这些平台的全部账号合并成一个池子一起轮换。','<button class="btn" data-action="rotation-profile-new">'+icon('plus')+'新增策略方案</button><button class="btn" data-action="reset-account-rotation">'+icon('refresh')+'重置冷却</button><button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新状态</button>');
  html+='<section class="kpi-grid" style="margin-bottom:16px">'
    +'<article class="card kpi" style="--accent:var(--mint)"><div class="kpi-top"><span>轮换状态</span><i class="kpi-icon">'+icon('sync')+'</i></div><div class="kpi-value" style="font-size:22px;padding-top:8px">'+((rotSet.enabled!==false)?'已启用':'已关闭')+'</div><div class="kpi-foot">关闭后不做冷却与健康过滤</div></article>'
    +'<article class="card kpi" style="--accent:var(--blue)"><div class="kpi-top"><span>当前策略</span><i class="kpi-icon">'+icon('route')+'</i></div><div class="kpi-value" style="font-size:22px;padding-top:8px">'+esc(strategyNames[rotSet.strategy]||rotSet.strategy||'priority')+'</div><div class="kpi-foot">'+esc(rotSet.strategy||'priority')+(activeProfile?' · 方案「'+esc(activeProfile.name)+'」':'')+'</div></article>'
    +'<article class="card kpi" style="--accent:var(--violet)"><div class="kpi-top"><span>失败冷却中</span><i class="kpi-icon">'+icon('clock')+'</i></div><div class="kpi-value">'+fmt(cooling)+'</div><div class="kpi-foot">连续失败 <b>'+fmt(rotSet.failureThreshold||3)+'</b> 次进入冷却</div></article>'
    +'<article class="card kpi" style="--accent:var(--amber)"><div class="kpi-top"><span>策略方案</span><i class="kpi-icon">'+icon('audit')+'</i></div><div class="kpi-value">'+fmt(profiles.length)+'</div><div class="kpi-foot">已保存 '+fmt(profiles.length)+' 套 · 激活 '+(activeProfile?'1':'0')+' 套 · 轮换记录 '+fmt(rotState.length)+' 条</div></article></section>';

  // ---- 自定义轮换策略 ----
  function csLevelsSummary(c){return (c.levels||[]).map(function(l){return esc(rotFieldLabel(fields,l.field))+'（'+rotDirName(l.direction)+'）'}).join(' → ')||'—'}
  var csRows=customStrategies.length?customStrategies.map(function(c){
    var inUse=(rotSet.strategy===c.id);
    return '<tr data-custom-strategy-row="'+esc(c.id)+'"><td data-label="策略名称"><div class="cell-main">'+esc(c.name)+(inUse?' <span class="badge ok no-dot">当前启用</span>':'')+'</div>'+(c.description?'<div class="cell-sub">'+esc(c.description)+'</div>':'')+'<div class="cell-sub mono">'+esc(c.id)+'</div></td>'
      +'<td data-label="条件（按序逐级比较）"><div class="cell-sub" style="color:var(--muted)">'+csLevelsSummary(c)+'</div></td>'
      +'<td data-label="创建时间"><span class="mono muted">'+esc(dt(c.createdAt))+'</span></td>'
      +'<td data-label="操作"><div class="row-actions"><button class="btn small-btn '+(inUse?'primary':'subtle')+'" data-action="custom-strategy-activate" data-id="'+esc(c.id)+'" '+(inUse?'disabled':'')+'>'+(inUse?'已启用':'启用')+'</button><button class="btn small-btn subtle" data-action="custom-strategy-edit" data-id="'+esc(c.id)+'">编辑</button><button class="btn small-btn subtle danger-text" data-action="custom-strategy-delete" data-id="'+esc(c.id)+'">删除</button></div></td></tr>';
  }).join(''):'<tr><td colspan="4" class="muted">还没有自定义策略：点击右上角「新增自定义策略」，自定义名称与逐级比较条件（如：余额多优先 → 最近使用时间早优先）。</td></tr>';
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>自定义策略</h3><p>自定义轮换策略 = 名称 + 按顺序逐级比较的条件列表；可在此新增 / 编辑 / 删除，并在下方「全局轮换规则」或多策略方案的策略下拉中直接选用。启用某个自定义策略后，账号选号就按它的条件逐级排序。</p></div><button class="btn small-btn primary" data-action="custom-strategy-new">'+icon('plus',14)+'新增自定义策略</button></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>策略名称</th><th>条件（按序逐级比较）</th><th>创建时间</th><th>操作</th></tr></thead><tbody>'+csRows+'</tbody></table></div></section>';

  // ---- 多策略方案管理 ----
  var profRows=profiles.length?profiles.map(function(p){
    var sum=rotProfileSummary(p,fields);
    return '<tr data-profile-row="'+esc(p.id)+'"><td data-label="方案"><div class="cell-main">'+esc(p.name)+(p.active?' <span class="badge ok no-dot">当前启用</span>':'')+'</div>'+(p.description?'<div class="cell-sub">'+esc(p.description)+'</div>':'')+'</td>'
      +'<td data-label="策略"><span class="badge '+(p.strategy==='priority'?'info':'')+' no-dot">'+esc(sum.strat)+'</span>'+(sum.extra||'')+'</td>'
      +'<td data-label="适用平台">'+sum.scope+'</td>'
      +'<td data-label="适用用途"><div class="cell-sub">'+esc(sum.purpose)+'</div></td>'
      +'<td data-label="失败冷却"><div class="cell-sub">连续失败 '+esc(String(p.failureThreshold||3))+' 次 · 冷却 '+esc(String(Math.round((Number(p.cooldownMs)||0)/60000)))+' 分钟</div></td>'
      +'<td data-label="操作"><div class="row-actions"><button class="btn small-btn '+(p.active?'primary':'subtle')+'" data-action="rotation-profile-activate" data-id="'+esc(p.id)+'" '+(p.active?'disabled':'')+'>'+(p.active?'已启用':'启用')+'</button><button class="btn small-btn subtle" data-action="rotation-profile-edit" data-id="'+esc(p.id)+'">编辑</button><button class="btn small-btn subtle danger-text" data-action="rotation-profile-delete" data-id="'+esc(p.id)+'">删除</button></div></td></tr>';
  }).join(''):'<tr><td colspan="6" class="muted">还没有策略方案：点击右上角「新增策略方案」保存一套规则，可随时启用或切换。</td></tr>';
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>多策略方案管理</h3><p>可保存多套轮换规则（按平台/用途/优先级条件不同），点「启用」把该方案应用到全局轮换设置；同一时间只有一套方案处于激活状态。未激活时按全局规则（下方表单）执行。</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>方案</th><th>策略</th><th>适用平台</th><th>适用用途</th><th>冷却</th><th>操作</th></tr></thead><tbody>'+profRows+'</tbody></table></div></section>';

  // ---- 全局轮换规则（含多级优先级）----
  var strategyOpts=[['priority','多级优先级（按下方条件逐级比较）'],['weighted','按权重随机'],['round-robin','轮询（最久未用先上）'],['least-recently-used','最久未使用优先']];
  customStrategies.forEach(function(c){strategyOpts.push([c.id,'自定义策略：'+c.name+'（'+csLevelsSummary(c).replace(/<[^>]+>/g,'')+'）'])});
  html+='<section class="card"><div class="card-head"><div><h3>全局轮换规则</h3><p>保存后立即生效；作用于签到、续期、模型请求与搜索选号。账号级优先级与权重在「账号管理 → 编辑」设置。</p></div></div><div class="card-body"><form id="rotation-form" class="form-grid" novalidate>'
    +'<div class="field"><label for="task-rot-strategy">轮换策略</label><select id="task-rot-strategy" name="accountRotationStrategy">'+strategyOpts.map(function(o){return '<option value="'+o[0]+'" '+((rotSet.strategy||'priority')===o[0]?'selected':'')+'>'+esc(o[1])+'</option>'}).join('')+'</select></div>'
    +'<div class="field"><label for="task-rot-cooldown">失败冷却时间（分钟）</label><input id="task-rot-cooldown" name="accountRotationCooldownMin" type="number" min="0" max="10080" step="1" value="'+Math.round(n(rotSet.cooldownMs,1800000)/60000)+'"></div>'
    +'<div class="field"><label for="task-rot-threshold">连续失败几次进入冷却</label><input id="task-rot-threshold" name="accountRotationFailureThreshold" type="number" min="1" max="100" step="1" value="'+n(rotSet.failureThreshold,3)+'"></div>'
    +'<div class="field" style="display:flex;align-items:flex-end"><label class="check"><input type="checkbox" name="accountRotationEnabled" '+(rotSet.enabled!==false?'checked':'')+'>启用账号轮换（关闭后不做冷却与健康过滤）</label></div>'
    +'<div class="field full" style="grid-column:1/-1"><label>多级优先级条件（仅「多级优先级」策略生效；若选择「自定义策略」，则按该策略自身的条件逐级比较）</label>'+priorityLevelsEditorHtml(fields,priorityLevels,'rotation-levels')+'</div>'
    +'<div class="form-actions" style="grid-column:1/-1;border-top:0;padding-top:0"><button type="submit" class="btn primary">'+icon('checkin')+'保存轮换规则</button></div></form></div></section>';

  // ---- 轮换运行态 ----
  var nameOf={}; accounts.forEach(function(a){nameOf[String(a.id)]=acctLabel(a)||a.id});
  var parsed=rotState.map(function(x){var parts=String(x.key||'').split(':');var id=parts.length>1?parts.slice(1).join(':'):parts[0];return {key:x.key||'',name:nameOf[id]||'',platform:parts.length>1?parts[0]:'',state:x}});
  parsed.sort(function(a,b){return (n(b.state.consecutiveFailures,0)-n(a.state.consecutiveFailures,0))||(n(b.state.failureCount,0)-n(a.state.failureCount,0))});
  var stateRows=parsed.length?parsed.map(function(it){var x=it.state;var cd=x.cooldownUntil&&x.cooldownUntil>Date.now();return '<tr><td data-label="账号"><div class="cell-main">'+esc(maskAccountLabel(it.name||it.key))+'</div><div class="cell-sub mono">'+esc(maskAccountLabel(it.key))+'</div></td><td data-label="成功" class="num">'+fmt(x.successCount||0)+'</td><td data-label="失败" class="num">'+fmt(x.failureCount||0)+'</td><td data-label="连续失败" class="num">'+fmt(x.consecutiveFailures||0)+'</td><td data-label="冷却截止">'+(cd?'<span class="badge bad no-dot">冷却中</span> <span class="mono muted">'+esc(new Date(x.cooldownUntil).toLocaleString('zh-CN'))+'</span>':'<span class="muted">—</span>')+'</td><td data-label="最近使用" class="mono muted">'+(x.lastUsedAt?esc(new Date(x.lastUsedAt).toLocaleString('zh-CN')):'—')+'</td></tr>'}).join(''):'<tr><td colspan="6" class="muted">还没有轮换记录：执行一次账号签到或模型请求后产生。</td></tr>';
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>轮换运行态</h3><p>每个账号的成功 / 失败次数与冷却截止时间；成功后清零连续失败并解除冷却，连续失败达到阈值后按设置时间冷却。</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>账号</th><th>成功</th><th>失败</th><th>连续失败</th><th>冷却截止</th><th>最近使用</th></tr></thead><tbody>'+stateRows+'</tbody></table></div></section>';
  return html;
}
function openCustomStrategyModal(strategy){
  var fields=(cache.rotationFields||[]).length?cache.rotationFields:[{id:'priority',label:'账号优先级数值'},{id:'lastUsedAt',label:'最近使用时间'},{id:'createdAt',label:'加入账号池时间'},{id:'packageExpiry',label:'积分包最近到期时间'},{id:'balance',label:'剩余积分余额'},{id:'tokenExpiry',label:'凭据到期时间'}];
  var c=strategy||{name:'',description:'',levels:[{field:'priority',direction:'asc'}]};
  var fieldsHtml='<div class="form-grid">'
    +'<div class="field"><label for="cs-name">策略名称 <span class="req">*</span></label><input id="cs-name" name="name" required maxlength="40" value="'+esc(c.name||'')+'" placeholder="例如：余额优先 / 临期优先 / 高权重优先"></div>'
    +'<div class="field"><label for="cs-desc">说明（可选）</label><input id="cs-desc" name="description" maxlength="200" value="'+esc(c.description||'')+'" placeholder="这套策略用在什么场景"></div>'
    +'<div class="field full"><label>条件（按序逐级比较，前一级相同才比较下一级；无数据的账号始终排最后；最多 8 级）</label>'+priorityLevelsEditorHtml(fields,c.levels||[{field:'priority',direction:'asc'}],'custom-strategy-levels')+'</div>'
    +'</div>';
  formModal({title:strategy?'编辑自定义策略':'新增自定义策略',subtitle:'保存后可在「全局轮换规则」或多策略方案的策略下拉中选用。',fields:fieldsHtml,wide:true,submitLabel:strategy?'保存策略':'创建策略',onSubmit:async function(form){
    var name=String(form.querySelector('[name=name]').value||'').trim();
    if(!name)throw new Error('请填写策略名称');
    var levels=collectPriorityLevels('custom-strategy-levels');
    if(!levels.length)throw new Error('至少添加一级条件');
    var body={name:name,description:String(form.querySelector('[name=description]').value||'').trim(),levels:levels};
    if(strategy){await api('/api/platform/rotation-strategies/'+pathId(strategy.id),{method:'PATCH',body:body})}else{await api('/api/platform/rotation-strategies',{method:'POST',body:body})}
    closeModal();toast(strategy?'自定义策略已更新':'自定义策略已创建',name+' 已保存');await loadView();
  }});
}
function openRotationProfileModal(profile){
  var fields=(cache.rotationFields||[]).length?cache.rotationFields:[{id:'priority',label:'账号优先级数值'},{id:'lastUsedAt',label:'最近使用时间'},{id:'createdAt',label:'加入账号池时间'},{id:'packageExpiry',label:'积分包最近到期时间'},{id:'balance',label:'剩余积分余额'},{id:'tokenExpiry',label:'凭据到期时间'}];
  var p=profile||{name:'',description:'',strategy:'priority',priorityLevels:[{field:'priority',direction:'asc'}],platformScope:[],purpose:{model:true,checkin:true,search:true},cooldownMs:1800000,failureThreshold:3,enabled:true};
  var stratOpts=[['priority','多级优先级'],['weighted','按权重随机'],['round-robin','轮询'],['least-recently-used','最久未使用优先']];
  (window.__customStrategies||[]).forEach(function(c){stratOpts.push([c.id,'自定义策略：'+c.name])});
  var scope=p.platformScope||[];
  var purpose=p.purpose||{};
  var fieldsHtml='<div class="form-grid">'
    +'<div class="field"><label for="rp-name">方案名称 <span class="req">*</span></label><input id="rp-name" name="name" required maxlength="60" value="'+esc(p.name||'')+'" placeholder="例如：积分包临期优先"></div>'
    +'<div class="field"><label for="rp-strategy">轮换策略</label><select id="rp-strategy" name="strategy">'+stratOpts.map(function(o){return '<option value="'+o[0]+'" '+(p.strategy===o[0]?'selected':'')+'>'+o[1]+'</option>'}).join('')+'</select></div>'
    +'<div class="field full"><label for="rp-desc">说明（可选）</label><input id="rp-desc" name="description" maxlength="200" value="'+esc(p.description||'')+'" placeholder="这套方案用在什么场景"></div>'
    +'<div class="field"><label>适用平台（不勾选 = 不限平台）</label><label class="check"><input type="checkbox" name="rpScope" value="WorkBuddy" '+(scope.indexOf('WorkBuddy')>=0?'checked':'')+'>WorkBuddy</label><label class="check"><input type="checkbox" name="rpScope" value="Trae" '+(scope.indexOf('Trae')>=0?'checked':'')+'>Trae</label></div>'
    +'<div class="field"><label>适用用途</label><label class="check"><input type="checkbox" name="rpPurpose" value="model" '+(purpose.model!==false?'checked':'')+'>模型请求选号</label><label class="check"><input type="checkbox" name="rpPurpose" value="checkin" '+(purpose.checkin!==false?'checked':'')+'>自动签到 / 签到</label><label class="check"><input type="checkbox" name="rpPurpose" value="search" '+(purpose.search!==false?'checked':'')+'>联网搜索选号</label></div>'
    +'<div class="field"><label for="rp-cooldown">失败冷却时间（分钟）</label><input id="rp-cooldown" name="cooldownMin" type="number" min="0" max="10080" step="1" value="'+Math.round((Number(p.cooldownMs)||1800000)/60000)+'"></div>'
    +'<div class="field"><label for="rp-threshold">连续失败几次进入冷却</label><input id="rp-threshold" name="failureThreshold" type="number" min="1" max="100" step="1" value="'+esc(String(p.failureThreshold||3))+'"></div>'
    +'<div class="field full"><label>多级优先级条件（「多级优先级」策略生效）</label>'+priorityLevelsEditorHtml(fields,p.priorityLevels,'profile-levels')+'</div>'
    +'</div>';
  formModal({title:profile?'编辑策略方案':'新增策略方案',subtitle:'方案保存后可在列表中一键启用；启用会覆盖当前全局轮换设置。',fields:fieldsHtml,wide:true,submitLabel:profile?'保存方案':'创建方案',onSubmit:async function(form){
    var name=String(form.querySelector('[name=name]').value||'').trim();
    if(!name)throw new Error('请填写方案名称');
    var scope=Array.from(form.querySelectorAll('[name=rpScope]:checked')).map(function(x){return x.value});
    var purpose={model:false,checkin:false,search:false};Array.from(form.querySelectorAll('[name=rpPurpose]:checked')).forEach(function(x){purpose[x.value]=true});
    var body={name:name,description:String(form.querySelector('[name=description]').value||'').trim(),strategy:form.querySelector('[name=strategy]').value,priorityLevels:collectPriorityLevels('profile-levels'),platformScope:scope,purpose:purpose,cooldownMs:Math.max(0,Number(form.querySelector('[name=cooldownMin]').value||30))*60000,failureThreshold:Math.max(1,Number(form.querySelector('[name=failureThreshold]').value||3)),enabled:true};
    if(profile){await api('/api/platform/rotation-profiles/'+pathId(profile.id),{method:'PATCH',body:body})}else{await api('/api/platform/rotation-profiles',{method:'POST',body:body})}
    closeModal();toast(profile?'方案已更新':'方案已创建',name+' 已保存'+(profile?'':'，点「启用」即可应用'));await loadView();
  }});
}
function renderHelp(){
  var base=(location&&location.origin)?location.origin:(window.__ATLAS_BOOT__&&window.__ATLAS_BOOT__.apiBase)||'';
  var html=pageHead('使用手册','从零接入自己的使用端、配置账号轮换、拉取平台模型并做故障排查。本服务的固定供应商名称是 Credit Atlas。','');
  html+='<div class="help-toc"><a href="#help-start">1. 快速开始</a><a href="#help-client">2. 接入使用端</a><a href="#help-model">3. 模型中转</a><a href="#help-model-catalog">3b. 模型暴露</a><a href="#help-auto-modes">3c. 自动模式</a><a href="#help-model-order">3d. 排序与费率</a><a href="#help-rotation">4. 账号轮换</a><a href="#help-mcp">5. MCP 与 API</a><a href="#help-trouble">6. 常见问题</a></div>';

  html+='<section class="card help-sec" id="help-start"><h3>1. 快速开始</h3><ol>'
    +'<li><b>登录控制台</b>：浏览器打开 <code>'+esc(base)+'</code>，用管理员账号密码登录。控制台读账号、凭据、路由配置。</li>'
    +'<li><b>确认账号池有账号</b>：进入「账号管理」应看到各平台账号及健康状态。列表为空时，在「账号管理」点「添加账号」手动导入凭据。</li>'
    +'<li><b>创建访问密钥</b>：进入「访问密钥」创建虚拟 Key，或创建 MCP API Key。明文只显示一次，立即复制保存。</li>'
    +'<li><b>接入模型上游</b>：进入「模型与路由」：WorkBuddy / Trae 平台模型已在「平台模型目录」中，按需打开暴露开关即可使用；如需对接外部 OpenAI 兼容服务，点「新增上游」填地址与 Key。</li>'
    +'<li><b>客户端改 Base URL</b>：直接填 <code>'+esc(base)+'</code> 即可（也可带 <code>/v1</code>），模型名用「模型与路由」里上游声明的模型 ID，密钥用刚创建的 <code>cp_...</code> 虚拟 Key。</li>'
    +'</ol></section>';

  html+='<section class="card help-sec" id="help-client"><h3>2. 接入自己的使用端（OpenAI / Anthropic 双格式）</h3><p>固定供应商名称：<b>Credit Atlas</b>（模型列表 owned_by 也统一为 Credit Atlas）。支持 OpenAI 兼容接口与 Anthropic Messages 格式，客户端（DSH、ChatBox、Cherry Studio、Claude Code、脚本等）任选其一：</p>'
    +'<div class="help-code"><b>Base URL（OpenAI）</b><code>'+esc(base)+'</code><span class="copy-inline"><button type="button" class="btn small-btn subtle" data-action="copy-text" data-copy="'+esc(base)+'">一键复制</button></span><b>Base URL（Anthropic）</b><code>'+esc(base)+'</code><span class="copy-inline"><button type="button" class="btn small-btn subtle" data-action="copy-text" data-copy="'+esc(base)+'">一键复制</button></span><b>供应商名称</b><code>Credit Atlas</code><span class="copy-inline"><button type="button" class="btn small-btn subtle" data-action="copy-text" data-copy="Credit Atlas">一键复制</button></span><b>API Key</b><code>cp_你的虚拟Key</code><b>模型</b><code>GET /v1/models 可一键拉取；例如 auto-free</code></div>'
    +'<p class="small muted">Base URL 直接填 '+esc(base)+'；接口可用 <code>/chat/completions</code> 或 <code>/v1/chat/completions</code>、<code>/messages</code> 或 <code>/v1/messages</code>。Anthropic 客户端：Base URL 填 '+esc(base)+'，接口路径为 <code>/messages</code>（兼容 <code>/v1/messages</code>）（支持 <code>x-api-key</code> 或 <code>Authorization: Bearer cp_...</code>）；OpenAI 客户端填 '+esc(base)+'，接口为 <code>/chat/completions</code>、<code>/responses</code>（同路径也支持 <code>/v1/*</code> 前缀）。</p>'
    +'<div class="help-code"><b>Base URL</b><code>'+esc(base)+'</code><b>API Key</b><code>cp_你的虚拟Key</code><b>模型</b><code>在上游模型中声明的模型 ID，例如 workbuddy/deepseek-v4.1-flash</code></div>'
    +'<pre class="help-pre">curl '+esc(base)+'/v1/chat/completions \\\n  -H \'Authorization: Bearer cp_你的虚拟Key\' \\\n  -H \'Content-Type: application/json\' \\\n  -d \'{"model":"上游模型ID","messages":[{"role":"user","content":"你好"}],"stream":true}\'</pre>'
    +'<div class="help-qa"><b>模型名不用手敲：客户端可一键拉取</b><p>本服务实现了标准 OpenAI 模型列表接口 <code>GET '+esc(base)+'/v1/models</code>（带 <code>Authorization: Bearer cp_...</code>）。在 Cherry Studio / ChatBox / OneAPI / Dify / Open WebUI 等客户端里填好 Base URL 与 API Key 后，点「获取模型 / 刷新模型列表」即可自动列出当前已暴露的全部模型（含 <code>auto-free</code> / <code>auto-speed</code> / <code>auto-performance</code>）并一键选择，不需要手动输入模型 ID。返回项带 <code>context_length</code>、<code>max_output_tokens</code>、<code>credit_multiplier</code> 等元数据。浏览器类客户端也已支持 CORS 预检。</p><p>手工验证：<code>curl '+esc(base)+'/v1/models -H "Authorization: Bearer cp_你的Key"</code>。</p></div>'
    +'<ul><li>未配置健康上游时返回 503；Key 缺失或已冻结返回 401。</li><li>流式开关由客户端决定，服务端按 SSE 逐块转发。</li><li>如客户端只接受 <code>base_url + /chat/completions</code> 拼接，就填 <code>'+esc(base)+'/v1</code>。</li></ul></section>';

  html+='<section class="card help-sec" id="help-model"><h3>3. 模型从哪里来：平台原生接入，不依赖外部网关</h3>'
    +'<p>本服务是一个<b>对外提供模型的中转平台</b>：使用端（任意 OpenAI 兼容客户端）<b>主动连</b>本服务的 <code>/v1/*</code>，本服务用平台账号池里的凭据直接向各平台官方接口发起请求，并负责账号轮换。这里没有“本机”概念，也不需要把 DSH 塞进容器。</p>'
    +'<ul>'
    +'<li><b>WorkBuddy</b>：已实现<strong>直连轮换</strong>——用每个账号自己的 vault 凭据直连 WorkBuddy 官方接口，按「账号轮换逻辑」逐号尝试，失败自动换号。默认只对 0 倍率免费模型（<code>hy4flash-free</code>、<code>hy4.1-flash</code>）生效；可在「系统设置 → 网关与路由」切到「全部模型」。</li>'
    +'<li><b>Trae</b>：已接入平台模型目录并纳入自动模式与账号轮换；具体到聊天转发的直连适配仍在补齐中（当前部分 Trae 模型需要外部聚合网关才可实际调用）。</li>'
    +'<li><b>平台模型目录</b>：WorkBuddy 25 + Trae 38 条绑定，同名跨平台合并后共 50 条，逐条可配「对外暴露」与「轮换策略」。客户端只写合并后的模型名，例如 <code>glm-5.3</code>、<code>deepseek-v4.1-flash</code>，或直接写 <code>auto-free</code> / <code>auto-speed</code> / <code>auto-performance</code>。</li>'
    +'</ul>'
    +'<p><b>外部聚合网关是可选上游，不是必需。</b>如果确实已有一个外部 OpenAI 兼容网关（例如部署在别处的聚合服务），可在服务端环境变量里填 <code>DSH_MODEL_GATEWAY_URL</code> 与 <code>DSH_MODEL_GATEWAY_KEY</code>（或 <code>DSH_MODEL_GATEWAY_KEY_FILE</code>），然后在「模型与路由 → 外部聚合网关（可选）」点「拉取外部网关模型」把它登记为普通上游；也可以直接「新增上游」填任何 OpenAI 兼容地址与 Key。两者都只是上游选项之一。</p>'
    +'<p><b>关于账号接入与模型接入的关系</b>：平台账号凭据（WorkBuddy vault、Trae 登录态）在账号池里；WorkBuddy 的模型转发直接使用这些账号凭据，不需要额外登记上游；Trae 与其它平台可由目录/上游补齐。</p></section>';

  html+='<section class="card help-sec" id="help-rotation"><h3>4. 账号轮换逻辑设置</h3>'
    +'<p>进入「轮换策略」页可配置（多策略方案、多级优先级、开关、冷却、阈值与运行态都在这一页）：</p><ul>'
    +'<li><b>轮换策略</b>：<code>多级优先级</code>（按多级条件逐级比较，支持积分包到期时间、余额、账号优先级、权重、最近使用、凭据到期、连续失败次数等）、<code>按权重随机</code>、<code>轮询</code>（最久未用的先上）、<code>最久未使用优先</code>。</li>'
    +'<li><b>多级优先级</b>：可添加最多 8 级条件，每级可选择字段与升序/降序；前一级相同才比较下一级，无数据的账号始终排最后。例如「积分包最近到期时间 升序」让快到期积分包先用完，避免过期浪费。</li>'
    +'<li><b>多策略方案管理</b>：可保存多套方案（名称、策略、多级优先级、适用平台 WorkBuddy/Trae、适用用途 模型请求/签到/搜索、冷却与失败阈值），列表中一键「启用」即应用到全局轮换设置；同一时间只有一套方案处于激活状态。</li>'
    +'<li><b>失败冷却时间（分钟）</b>：同一账号连续失败达到阈值后，在冷却窗口内不再被选中，避免继续撞坏账号。</li>'
    +'<li><b>连续失败阈值</b>：多少次连续失败触发冷却；成功后自动清零并解除冷却。</li>'
    +'<li><b>启用账号轮换</b>：关闭后不做健康过滤与冷却，仅按已启用账号执行。</li>'
    +'</ul><p>设置页下方还有「查看当前轮换状态」和「重置全部冷却」；轮换状态按账号记录成功/失败次数与冷却截止时间，并随平台状态文件持久化。</p>'
    +'<p>账号的添加 / 续期 / 删除 / 优先级与权重、自动签到与自动续期、签到执行与记录均在「账号管理」管理（签到已并入账号管理页的「签到」区块）；账号轮换规则、失败冷却与轮换运行态在「轮换策略」管理；设备身份在「凭证与设备」管理。</p></section>';

  html+='<section class="card help-sec" id="help-model-order"><h3>3d. 模型列表排序与实时费率</h3>'
    +'<p>客户端调用 <code>GET /v1/models</code> 时，返回顺序固定为：<b>三档自动模式在最前</b>（<code>auto-free</code> 免费优先 → <code>auto-speed</code> 速度优先 → <code>auto-performance</code> 性能优先），其后是<b>所有已暴露模型按信用倍率由低到高</b>排列（0 倍率免费模型排最前，无倍率数据的排最后）。</p>'
    +'<p><b>费率跟着平台走：</b>本服务定时（默认每 6 小时，启动后也会先刷新一次）从 WorkBuddy 的 <code>/v3/config</code> 与 <code>/v2/enterprises/personal/models</code>、Trae 的 <code>/api/ide/v1/get_detail_param</code> 读取实时信用倍率并写回模型目录；平台调整倍率或免费/收费状态变化后，模型列表排序与各自动模式的候选顺序都会随之更新。也可以在「模型与路由 → 平台模型目录」点「刷新实时费率」立即手动刷新。</p>'
    +'<p>刷新失败（网络抖动、凭据失效）不会清空或改写已有倍率；状态接口 <code>GET /api/platform/rates</code> 可查看最近一次刷新时间、各平台成功/失败与更新条数。</p></section>';
  html+='<section class="card help-sec" id="help-auto-modes"><h3>3c. 三档自动模式</h3>'
    +'<p>除了直接写模型名，调用方还可以把 <code>model</code> 写成以下三个自动模式之一，由平台按规则自动挑选模型；候选失败会自动换下一个。</p>'
    +'<div class="table-wrap" style="margin-top:10px"><table class="table" style="min-width:520px"><thead><tr><th>模型名</th><th>规则</th></tr></thead><tbody>'
    +'<tr><td><code>auto-free</code></td><td><b>免费优先</b>：先选 0 倍率免费模型（同系列只留版本最新，如 <code>hy4.1-flash</code> 优先，4.0 等旧版不进候选池），再按费率从低到高。</td></tr>'
    +'<tr><td><code>auto-speed</code></td><td><b>速度优先</b>：首选中 <code>deepseek-v4.1-flash</code>，再选其他 Flash 模型（费用低的优先）。</td></tr>'
    +'<tr><td><code>auto-performance</code></td><td><b>性能优先</b>：按倍率从高到低选择。</td></tr>'
    +'</tbody></table></div>'
    +'<p>三档都在「模型与路由 → 自动模式」里，各自有开关，可单独启用或关闭；关闭后的档位会从 <code>GET /v1/models</code> 消失，直接调用返回 <code>403 auto_mode_disabled</code>。候选只统计已在「平台模型目录」暴露且平台绑定启用的模型。</p>'
    +'<p>候选全部失败时返回 <code>503 auto_mode_exhausted</code>，带每个候选的失败详情与自救建议；可调大「单次最多尝试候选数」（默认 8）。</p></section>';
  html+='<section class="card help-sec" id="help-model-catalog"><h3>3b. 平台模型目录：暴露与轮换</h3>'
    +'<p>「模型与路由 → 平台模型目录」收录了 WorkBuddy（25 条）与 Trae（38 条）平台提供的全部模型；<b>同名模型已经跨平台合并为一条</b>（共 50 条，其中 13 条合并模型同时绑定两个平台）。</p>'
    +'<ul><li><b>对外暴露</b>：每条模型有一个开关，只有打开（已暴露）的模型才会出现在 <code>GET /v1/models</code> 并被 /v1/chat/completions 接受。顶部有「全部暴露」「全部收起」。</li>'
    +'<li><b>轮换策略</b>：每条模型可单独设置「跟随全局 / 按平台顺序 / 按权重 / 轮询 / 最久未用」；平台顺序与权重记录在该模型的 rotation 字段里。</li>'
    +'<li><b>运行态</b>：记录该模型的请求数、失败数与冷却状态；「重置运行态」可清除全部冷却与计数。</li>'
    +'</ul><p>调用方只需要写合并后的模型名，例如 <code>glm-5.3</code> 或 <code>deepseek-v4.1-flash</code>；本服务会按该模型的轮换策略在 WorkBuddy / Trae 的平台绑定与实际启用的账号之间调度。</p></section>';

    html+='<section class="card help-sec" id="help-mcp"><h3>5. MCP 与 REST API</h3>'
    +'<p>控制台有两类 Key：<b>虚拟 Key</b>（<code>cp_...</code>，用于 <code>/v1/*</code> 模型转发）与 <b>MCP API Key</b>（用于 <code>/api/*</code> 与 <code>/mcp/*</code> 管理接口）。两者都在「访问密钥」页创建、冻结、恢复与删除。</p>'
    +'<ul><li>OpenAI 兼容：<code>GET '+esc(base)+'/v1/models</code>、<code>POST '+esc(base)+'/v1/chat/completions</code>、<code>POST '+esc(base)+'/v1/responses</code>。</li><li>Anthropic 兼容：<code>POST '+esc(base)+'/v1/messages</code>、<code>POST '+esc(base)+'/v1/messages/count_tokens</code>（请求可用 <code>x-api-key: cp_...</code> 或 <code>Authorization: Bearer cp_...</code>）。</li>'
    +'<li>MCP：SSE 入口 <code>GET '+esc(base)+'/mcp/sse?key=API_KEY</code>，消息 <code>POST /mcp/message</code>。</li>'
    +'<li>只读/写权限：MCP Key 的权限在创建时选择 <code>read</code> 或 <code>read,write</code>。</li></ul></section>';

  html+='<section class="card help-sec" id="help-trouble"><h3>6. 常见问题</h3>'
    +'<div class="help-qa"><b>「外部聚合网关（可选）」显示未启用？</b><p>这是正常状态：该面板只是对接外部 OpenAI 兼容网关的可选项，不配置不影响 WorkBuddy 直连与平台模型目录。需要时在服务端环境变量填 <code>DSH_MODEL_GATEWAY_URL</code> 与 <code>DSH_MODEL_GATEWAY_KEY</code>（或 KEY_FILE）后刷新容器。</p>'
    +'<b>调用 /v1/models 返回 503 没有可用的健康上游？</b><p>到「模型与路由」确认至少一个上游是启用且健康的；刚配置完先点一次「连通测试」。</p>'
    +'<b>账号池里没有新添加的账号？</b><p>在「账号管理」点「添加账号」，直接填入该平台的 accessToken 导入即可；已有账号可在行内点「续期」。</p>'
    +'<b>夹带 <code>Authorization: Bearer cp_...</code> 仍返回 401？</b><p>Key 可能被冻结或前缀不是 <code>cp_</code>；被冻结的可在「访问密钥」页点「恢复」重新启用，或重新创建并确认已复制完整明文。</p></div>'
    +'</section>';
  return html;
}

async function renderAnalytics(){
  var r=await api('/api/dashboard');var d=r||{};cache.dashboard=d;
  var f=state.analytics||(state.analytics={range:7});
  var allTrend=Array.isArray(d.trend)?d.trend:[];var todayStr=new Date(Date.now()+8*3600e3).toISOString().slice(0,10);var trendDays=f.range===0?allTrend.filter(function(x){return x.date===todayStr}):allTrend.slice(-f.range);
  var total=trendDays.reduce(function(a,x){return a+n(x.total)},0);
  var granted=trendDays.reduce(function(a,x){return a+n(x.granted)},0);
  var active=trendDays.filter(function(x){return n(x.total)>0}).length;
  var peak=trendDays.reduce(function(m,x){return !m||n(x.total)>n(m.total)?x:m},null);
  var html=pageHead('用量分析','今日看板、区间趋势、时段分布、平台对比与维度查询。',
    '<button class="btn primary" data-action="poll-now">'+icon('sync')+'立即采集</button>');
  html+='<section class="kpi-grid"><article class="card kpi"><div class="kpi-top"><span>今日消耗</span><i class="kpi-icon">'+icon('bolt')+'</i></div><div class="kpi-value">'+fmt(d.total)+'</div><div class="kpi-foot">昨日 '+fmt(d.yesterday?d.yesterday.total:0)+' · '+fmt(d.calls)+' 次调用</div></article>'
    +'<article class="card kpi" id="kpi-range-use" style="--accent:var(--mint)"><div class="kpi-top"><span>区间消耗合计</span><i class="kpi-icon">'+icon('audit')+'</i></div><div class="kpi-value">'+fmt(total)+'</div><div class="kpi-foot">'+(f.range===0?'今日':'近 '+f.range+' 天')+' · 活跃 '+active+' 天</div></article>'
    +'<article class="card kpi" id="kpi-range-grant" style="--accent:var(--amber)"><div class="kpi-top"><span>区间获取合计</span><i class="kpi-icon">'+icon('checkin')+'</i></div><div class="kpi-value">'+fmt(granted)+'</div><div class="kpi-foot">签到与发放入账</div></article>'
    +'<article class="card kpi" id="kpi-range-peak" style="--accent:var(--violet)"><div class="kpi-top"><span>峰值日</span><i class="kpi-icon">'+icon('clock')+'</i></div><div class="kpi-value" style="font-size:22px">'+(peak?esc(peak.date.slice(5))+' · '+fmt(peak.total):'—')+'</div><div class="kpi-foot">日均 '+fmt(active?total/active:0)+'</div></article></section>';

  // 今日平台构成 + 今日 vs 昨日
  var platRows=(d.byPlatform||[]).map(function(x){return '<div class="platform-row"><div class="platform-name"><i style="background:'+pcolor(x.platform)+'"></i>'+ptag(x.platform)+'</div><div class="bar-track"><div class="bar-fill" style="width:'+(n(d.total)>0?Math.min(100,n(x.credit)/n(d.total)*100):0).toFixed(2)+'%;background:'+pcolor(x.platform)+'"></div></div><div class="platform-count num">'+fmt(x.credit)+'</div></div>'}).join('');
  var cmpRows=(d.compare||[]).map(function(c){var pctv=n(c.yesterday)>0?(n(c.today)-n(c.yesterday))/n(c.yesterday)*100:null;var cls=pctv===null?'flat':pctv>0.5?'up':pctv<-0.5?'down':'flat';var txt=pctv===null?(n(c.today)>0?'新增':'—'):(pctv>0?'+':'')+pctv.toFixed(0)+'%';return '<div class="cmprow"><span>'+ptag(c.platform)+'</span><span class="cmpval"><b>'+fmt(c.today)+'</b><span class="faint">昨 '+fmt(c.yesterday)+'</span></span><span class="cmpdelta '+cls+'">'+txt+'</span></div>'}).join('');
  html+='<section class="section-grid"><article class="card"><div class="card-head"><div><h3>今日平台构成</h3><p>按平台统计今日消耗</p></div></div><div class="card-body"><div class="platform-list">'+(platRows||empty('今日暂无消耗','采集完成后这里显示平台分布。','bolt'))+'</div></div></article>'
    +'<article class="card"><div class="card-head"><div><h3>今日 vs 昨日</h3><p>分平台对比</p></div></div><div class="card-body"><div class="cmp-list">'+(cmpRows||empty('暂无对比数据','','audit'))+'</div></div></article></section>';

  // 当日获取与消耗
  var acqRows=(d.acquire||[]).map(function(a){return '<tr><td data-label="平台">'+ptag(a.platform)+'</td><td data-label="当日获取" class="num ok-text">+'+fmt(a.granted)+'</td><td data-label="当日消耗" class="num">'+fmt(a.consumed)+'</td><td data-label="昨日获取" class="num">'+fmt(a.grantedYesterday)+'</td><td data-label="昨日消耗" class="num">'+fmt(a.consumedYesterday)+'</td></tr>'}).join('');
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>当日积分获取与消耗</h3><p>当日共获取 '+fmt(d.grantedTotal)+' 积分，实际消耗 '+fmt(d.total)+' 积分</p></div></div><div class="card-body" style="padding:0">'+(acqRows?'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>平台</th><th>当日获取</th><th>当日消耗</th><th>昨日获取</th><th>昨日消耗</th></tr></thead><tbody>'+acqRows+'</tbody></table></div>':empty('暂无获取与消耗数据','采集几轮后产生对比。','bolt'))+'</div></section>';

  // 区间趋势：消耗与获取两张 SVG
  html+='<section class="card" id="trend-card" style="margin-top:16px"><div class="card-head"><div><h3>趋势</h3><p>按天堆叠：消耗与获取</p></div><div class="seg-btns" id="trend-range-btns">'+[0,7,30].map(function(nn){return '<button class="btn small-btn '+(f.range===nn?'primary':'subtle')+'" data-action="analytics-range" data-range="'+nn+'">'+(nn===0?'今日':nn+' 天')+'</button>'}).join('')+'</div></div><div class="card-body"><div class="analytics-chart" id="trend-use">'+analyticsSvg(d,f.range,'use')+'</div><div class="analytics-legend">'+analyticsLegend(d,f.range,'use')+'</div><div class="analytics-chart" id="trend-get" style="margin-top:18px">'+analyticsSvg(d,f.range,'get')+'</div><div class="analytics-legend">'+analyticsLegend(d,f.range,'get')+'</div></div></section>';

  // 今日时段分布（30 分钟堆叠柱）
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>今日时段分布</h3><p>每根柱 30 分钟，按平台堆叠；悬停查看区间明细</p></div></div><div class="card-body"><div class="slot-chart" id="slot-chart">'+slotChartHtml(d)+'</div><div class="analytics-legend" style="margin-top:8px">'+['WorkBuddy','Trae','MiniMax'].map(function(pp){return '<span><i style="background:'+pcolor(pp)+'"></i>'+esc(pp)+'</span>'}).join('')+'</div></div></section>';

  // 今日最费积分对话 + 按账号/模型
  var tops=(d.topSessions||[]).filter(function(x){return n(x.credit)>0}).slice(0,10).map(function(x){var q=String(x.prompt||'').replace(/\s+/g,' ').trim();if(q==='Prompt'||q==='prompt')q='';var label=String(x.display||x.account||'');var short=label.length>28?label.slice(0,27)+'…':label;var ms=Array.isArray(x.models)?x.models:[];var paid=ms.filter(function(m){return n(m.credit)>0}).slice(0,3).map(function(m){return esc(m.model||'')+' '+fmt(m.credit)+'分'});var freeCalls=ms.filter(function(m){return !(n(m.credit)>0)}).reduce(function(a,m){return a+n(m.calls)},0);var detail=paid.join(' + ');if(freeCalls>0&&paid.length>0)detail+=' · 免费调用 '+fmt(freeCalls)+' 次(0 分)';if(!detail)detail=esc(x.model||'')+' · '+fmt(x.calls||1)+' 次';return '<div class="session-row"><div class="session-top">'+ptag(x.platform)+'<span class="cell-main ellipsis" title="'+esc(label)+'">'+esc(short)+'</span><span class="mono">'+fmt(x.credit)+'</span></div>'+(q?'<div class="cell-sub">'+esc(q.slice(0,130))+'</div>':'')+'<div class="cell-sub faint">'+detail+' · 共 '+fmt(x.calls||1)+' 次</div></div>'}).join('');
  var byAcct=(d.byAccount||[]).slice(0,12).map(function(a){var parts=String(a.key||'').split('/');var pp=parts[0],acc=parts.slice(1).join('/');return '<tr><td data-label="账号"><div class="cell-main">'+esc(acc||pp)+'</div></td><td data-label="平台">'+ptag(pp)+'</td><td data-label="消耗" class="num">'+fmt(a.credit)+'</td><td data-label="调用" class="num">'+fmt(a.calls)+'</td></tr>'}).join('');
  html+='<section class="section-grid" style="margin-top:16px"><article class="card"><div class="card-head"><div><h3>今日最费积分的对话</h3><p>平台侧记录的提问摘要（截断显示）</p></div></div><div class="card-body">'+(tops||empty('今日暂无对话','','audit'))+'</div></article>'
    +'<article class="card"><div class="card-head"><div><h3>按账号消耗</h3><p>今日 Top 账号</p></div></div><div class="card-body" style="padding:0"><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>账号</th><th>平台</th><th>消耗</th><th>调用</th></tr></thead><tbody>'+byAcct+'</tbody></table></div></div></article></section>';

  // 维度查询
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>维度查询</h3><p>按天 / 小时 / 周 / 月 / 会话 / 模型 / 账号 分组查询</p></div></div><div class="card-body">'
    +'<form id="analytics-query" class="form-grid" novalidate>'
    +'<div class="field"><label for="aq-group">维度</label><select id="aq-group" name="group"><option value="day">按天</option><option value="hour">按小时</option><option value="week">按周</option><option value="month">按月</option><option value="session">按会话</option><option value="model">按模型</option><option value="account">按账号</option></select></div>'
    +'<div class="field"><label for="aq-platform">平台</label><select id="aq-platform" name="platform"><option value="">全部</option><option value="WorkBuddy">WorkBuddy</option><option value="Trae">Trae</option></select></div>'
    +'<div class="field"><label for="aq-from">起始日期</label><input id="aq-from" name="from" type="date"></div>'
    +'<div class="field"><label for="aq-to">结束日期</label><input id="aq-to" name="to" type="date"></div>'
    +'<div class="form-actions" style="grid-column:1/-1;border-top:0;padding-top:0"><button type="button" class="btn subtle" data-action="analytics-query" data-range="today">今日</button><button type="button" class="btn subtle" data-action="analytics-query" data-range="7d">近 7 日</button><button type="submit" class="btn primary">'+icon('search')+'查询</button></div></form>'
    +'<div id="analytics-result" style="margin-top:14px"></div></div></section>';
  return html;
}
function rangeOf(rows,nn){if(nn===0)return rows.filter(function(r){return r.date===new Date(Date.now()+8*3600e3).toISOString().slice(0,10)});return rows.slice(-nn)}
/** 局部刷新用量分析的区间视图：只重算趋势图与区间 KPI（用缓存数据，不请求接口、不重绘整页）。 */
function refreshTrendRange(nn){
  nn=Number(nn)||0;
  state.analytics=state.analytics||{range:7};state.analytics.range=nn;
  var d=cache.dashboard;if(!d)return;
  var allTrend=Array.isArray(d.trend)?d.trend:[];var todayStr=new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
  var trendDays=nn===0?allTrend.filter(function(x){return x.date===todayStr}):allTrend.slice(-nn);
  var total=trendDays.reduce(function(a,x){return a+n(x.total)},0);
  var granted=trendDays.reduce(function(a,x){return a+n(x.granted)},0);
  var active=trendDays.filter(function(x){return n(x.total)>0}).length;
  var peak=trendDays.reduce(function(m,x){return !m||n(x.total)>n(m.total)?x:m},null);
  var kb=$('#trend-range-btns');if(kb){var bs=kb.querySelectorAll('button[data-action="analytics-range"]');for(var i=0;i<bs.length;i++){var b=bs[i];var on=Number(b.getAttribute('data-range'))===nn;b.className='btn small-btn '+(on?'primary':'subtle');}}
  var u=$('#trend-use'),g=$('#trend-get');if(u)u.innerHTML=analyticsSvg(d,nn,'use');if(g)g.innerHTML=analyticsSvg(d,nn,'get');
  var card=$('#trend-card');if(card){var legs=card.querySelectorAll('.analytics-legend');if(legs.length>=2){legs[0].innerHTML=analyticsLegend(d,nn,'use');legs[1].innerHTML=analyticsLegend(d,nn,'get');}}
  var k1=$('#kpi-range-use');if(k1){var v1=k1.querySelector('.kpi-value'),f1=k1.querySelector('.kpi-foot');if(v1)v1.textContent=fmt(total);if(f1)f1.textContent=(nn===0?'今日':'近 '+nn+' 天')+' · 活跃 '+active+' 天';}
  var k2=$('#kpi-range-grant');if(k2){var v2=k2.querySelector('.kpi-value');if(v2)v2.textContent=fmt(granted);}
  var k3=$('#kpi-range-peak');if(k3){var v3=k3.querySelector('.kpi-value'),f3=k3.querySelector('.kpi-foot');if(v3)v3.textContent=peak?peak.date.slice(5)+' · '+fmt(peak.total):'—';if(f3)f3.textContent='日均 '+fmt(active?total/active:0);}
}
function analyticsSvg(d,nn,mode){
  var all=Array.isArray(d.trend)?d.trend:[];var rows=nn===0?rangeOf(all,0):all.slice(-nn);
  if(!rows.length)return empty('暂无趋势数据','采集几轮后产生按天数据。','audit');
  var keys=mode==='use'?['WorkBuddy','Trae']:['gWorkBuddy','gTrae'];
  var labels=mode==='use'?{'WorkBuddy':'WorkBuddy','Trae':'Trae'}:{'gWorkBuddy':'WorkBuddy','gTrae':'Trae'};
  var max=1;rows.forEach(function(r){var t=0;keys.forEach(function(k){t+=n(r[k])});if(t>max)max=t});
  var mag=Math.pow(10,Math.floor(Math.log10(max)));var stepv=max/mag<=1?1:max/mag<=2?2:max/mag<=5?5:10;var nice=Math.max(1,stepv*mag);
  var W=760,H=220,PL=48,PR=16,PT=14,PB=28,iw=W-PL-PR,ih=H-PT-PB;var n0=rows.length;var bw=Math.max(3,Math.min(30,iw/n0*0.66));var step=iw/n0;
  var bars='',ell=[];
  rows.forEach(function(r,i){var x=PL+step*i+(step-bw)/2;var acc=0;keys.forEach(function(k){var v=n(r[k]);if(v<=0)return;var h=v/nice*ih;var y=PT+ih-(acc/nice*ih)-h;bars+='<rect x="'+x.toFixed(1)+'" y="'+y.toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+Math.max(1,h).toFixed(1)+'" fill="'+pcolor(labels[k])+'" rx="2"><title>'+esc(r.date)+' '+esc(labels[k])+' = '+fmt(v)+'</title></rect>';acc+=v});var tt=0;keys.forEach(function(k){tt+=n(r[k])});var cx=PL+step*i+step/2;var cy=PT+ih-(tt/nice*ih);ell.push((i?' L':'M')+cx.toFixed(1)+','+cy.toFixed(1))});
  var grid='';for(var g=0;g<=4;g++){var v=nice*g/4;var y=PT+ih-ih*g/4;grid+='<line x1="'+PL+'" y1="'+y.toFixed(1)+'" x2="'+(W-PR)+'" y2="'+y.toFixed(1)+'" stroke="rgba(255,255,255,.07)" stroke-width="1"/><text x="'+(PL-6)+'" y="'+(y+3.5).toFixed(1)+'" fill="#93a4bf" font-size="10" text-anchor="end">'+(v>=1000?(v/1000).toFixed(1)+'k':Math.round(v))+'</text>'}
  var xl='';var every=Math.max(1,Math.ceil(n0/8));rows.forEach(function(r,i){if(i%every!==0&&i!==n0-1)return;var cx=PL+step*i+step/2;xl+='<text x="'+cx.toFixed(1)+'" y="'+(H-8)+'" fill="#93a4bf" font-size="10" text-anchor="middle">'+esc(String(r.date).slice(5))+'</text>'});
  return '<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="xMidYMid meet" role="img">'+grid+bars+'<path d="'+ell.join(' ')+'" fill="none" stroke="#8ab4ff" stroke-width="1.6" opacity=".75"/>' +xl+'</svg>';
}
function analyticsLegend(d,nn,mode){
  var all=Array.isArray(d.trend)?d.trend:[];var rows=nn===0?rangeOf(all,0):all.slice(-nn);
  var keys=mode==='use'?['WorkBuddy','Trae']:['gWorkBuddy','gTrae'];var labels={'WorkBuddy':'WorkBuddy','Trae':'Trae','gWorkBuddy':'WorkBuddy','gTrae':'Trae'};
  var sums={};keys.forEach(function(k){sums[k]=0});rows.forEach(function(r){keys.forEach(function(k){sums[k]+=n(r[k])})});var tt=0;keys.forEach(function(k){tt+=sums[k]});tt=tt||1;
  return keys.map(function(k){return '<span><i style="background:'+pcolor(labels[k])+'"></i>'+esc(labels[k])+' '+fmt(sums[k])+'（'+(sums[k]/tt*100).toFixed(0)+'%）</span>'}).join('');
}
function slotChartHtml(d){
  var rows=Array.isArray(d.byHalfHourPlatform)?d.byHalfHourPlatform:[];
  if(!rows.length)return empty('暂无时段数据','采集后按 30 分钟粒度显示。','clock');
  var slots={};rows.forEach(function(r){var k=r.hour*2+(r.half||0);if(!slots[k])slots[k]={total:0,plat:{}};slots[k].total+=n(r.credit);slots[k].plat[r.platform]=(slots[k].plat[r.platform]||0)+n(r.credit)});
  var max=1;Object.keys(slots).forEach(function(k){if(slots[k].total>max)max=slots[k].total});
  var html='';for(var slot=0;slot<48;slot++){var s=slots[slot]||{total:0,plat:{}};var pctv=s.total>0?Math.max(4,s.total/max*100):0;var inner='';['WorkBuddy','Trae'].forEach(function(pp){var v=s.plat[pp]||0;if(v<=0)return;inner+='<b style="height:'+(s.total>0?v/s.total*100:0).toFixed(1)+'%;background:'+pcolor(pp)+'"></b>'});var label=String(Math.floor(slot/2)).padStart(2,'0')+':'+(slot%2?'30':'00');html+='<div class="slot-col" title="'+label+' · 合计 '+fmt(s.total)+' 分'+Object.keys(s.plat).filter(function(pp){return s.plat[pp]>0}).map(function(pp){return ' · '+pp+' '+fmt(s.plat[pp])}).join('')+'"><div class="slot-stack" style="height:'+pctv.toFixed(1)+'%">'+inner+'</div><span class="slot-label">'+(slot%12===0?String(Math.floor(slot/2)).padStart(2,'0')+':00':'')+'</span></div>'}
  return '<div class="slot-bars">'+html+'</div>';
}

// ================= 余额与账本（余额 / 折算 / 到期 / 流水 / 账号明细）=================
async function renderLedger(){
  var results=await Promise.allSettled([api('/api/dashboard'),api('/api/balances'),api('/api/expiring?days=30')]);
  if(results[0].status==='rejected')throw results[0].reason;
  var d=results[0].value||{};var balances=results[1].status==='fulfilled'?rows(results[1].value):[];var expiring=results[2].status==='fulfilled'?rows(results[2].value):[];
  var eq=d.equivalent||null;var tot=eq&&eq.totals?eq.totals:null;
  var html=pageHead('余额与账本','各平台积分余额、折算能力、到期预警与账号明细。','<button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新</button>');
  html+='<section class="kpi-grid"><article class="card kpi"><div class="kpi-top"><span>剩余积分合计</span><i class="kpi-icon">'+icon('bolt')+'</i></div><div class="kpi-value">'+fmt(d.balanceTotal)+'</div><div class="kpi-foot">'+fmt(d.accountCount)+' 个账号 · 加权可用 '+fmt(d.weighted?d.weighted.runwayDays:'—')+' 天</div></article>'
    +'<article class="card kpi" style="--accent:var(--mint)"><div class="kpi-top"><span>折合官方等值</span><i class="kpi-icon">'+icon('shield')+'</i></div><div class="kpi-value">'+(tot?'¥'+fmt(tot.officialYuan):'—')+'</div><div class="kpi-foot">按实测系数折算</div></article>'
    +'<article class="card kpi" style="--accent:var(--violet)"><div class="kpi-top"><span>折合可交付 token</span><i class="kpi-icon">'+icon('audit')+'</i></div><div class="kpi-value">'+(tot?fmt(tot.deliverableYiTokens)+'<small>亿</small>':'—')+'</div><div class="kpi-foot">闲忙综合口径</div></article>'
    +'<article class="card kpi" style="--accent:var(--amber)"><div class="kpi-top"><span>即将到期</span><i class="kpi-icon">'+icon('clock')+'</i></div><div class="kpi-value">'+fmt(d.expiringSoon)+'</div><div class="kpi-foot">7 天内到期的积分包'+(d.expiringSoonAmount?' · 合计 '+fmt(d.expiringSoonAmount)+' 积分':'')+'</div></article></section>';

  // 分平台余额
  var platRows=Object.entries(d.balanceByPlatform||{}).sort(function(a,b){return b[1]-a[1]}).map(function(kv){var pp=kv[0],v=kv[1];var per=d.perPlatform&&d.perPlatform[pp];var e=eq&&eq.perPlatform?eq.perPlatform[pp]:null;return '<div class="ledger-row"><div class="ledger-name"><i style="background:'+pcolor(pp)+'"></i>'+ptag(pp)+'</div><div class="ledger-amt"><b>'+fmt(v)+'</b><span class="faint">'+(e?'≈ ¥'+fmt(e.officialYuan)+' · '+fmt(e.deliverableYiTokens)+'亿token':'')+'</span></div><div class="ledger-meta"><span class="badge no-dot">余额 '+fmt(v)+'</span>'+(per&&per.runwayDays!==null&&per.runwayDays!==undefined?'<span class="badge warn no-dot">可用 '+per.runwayDays+' 天</span>':'')+'</div></div>'}).join('');
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>分平台余额</h3><p>余额、官方等值、可用天数</p></div></div><div class="card-body">'+(platRows||empty('暂无余额数据','等待首次采集。','bolt'))+'</div></section>';

  // 到期预警
  var expRows=(d.expiry||[]).slice(0,12).map(function(e){var days=Math.round((Date.parse(e.date+'T00:00:00Z')-Date.now())/86400000);var tags=Object.entries(e.platforms||{}).map(function(kv){return '<span class="ptag" style="color:'+pcolor(kv[0])+';border-color:'+pcolor(kv[0])+'55;background:'+pcolor(kv[0])+'14">'+esc(kv[0])+' '+fmt(kv[1])+'</span>'}).join(' ');return '<tr><td data-label="到期日"><div class="cell-main">'+esc(String(e.date).slice(5))+'</div><div class="cell-sub">'+(days>=0?days+' 天后':'已过期')+' · '+e.count+' 笔</div></td><td data-label="积分" class="num">'+fmt(e.amount)+'</td><td data-label="平台">'+tags+'</td></tr>'}).join('');
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>积分到期预警</h3><p>近 90 天 · 合计 '+fmt(d.expiryTotal)+' 积分 · '+fmt(d.expiryCount)+' 笔</p></div></div><div class="card-body" style="padding:0">'+(expRows?'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>到期日</th><th>积分</th><th>平台</th></tr></thead><tbody>'+expRows+'</tbody></table></div>':empty('近期没有到期积分','','clock'))+'</div></section>';

  // 各账号余额明细
  var balRows=balances.map(function(b){return '<tr><td data-label="平台">'+ptag(b.platform)+'</td><td data-label="账号"><div class="cell-main">'+esc(maskAccountLabel(b.account))+'</div></td><td data-label="余额" class="num">'+fmt(b.balance)+'</td><td data-label="最近到期">'+esc(dt(b.nearest_expiry_ms))+'</td><td data-label="状态">'+esc(b.status||'')+'</td></tr>'}).join('');
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>各账号余额</h3><p>最近一轮采集快照</p></div></div><div class="card-body" style="padding:0">'+(balRows?'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>平台</th><th>账号</th><th>余额</th><th>最近到期</th><th>状态</th></tr></thead><tbody>'+balRows+'</tbody></table></div>':empty('暂无余额快照','等待采集。','bolt'))+'</div></section>';

  // 30 天内即将到期账号
  var expAcctRows=expiring.map(function(b){return '<tr><td data-label="平台">'+ptag(b.platform)+'</td><td data-label="账号"><div class="cell-main">'+esc(maskAccountLabel(b.account))+'</div></td><td data-label="余额" class="num">'+fmt(b.balance)+'</td><td data-label="最近到期">'+esc(dt(b.nearest_expiry_ms))+'</td></tr>'}).join('');
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>30 天内即将到期账号</h3><p>按账号聚合的到期余额</p></div></div><div class="card-body" style="padding:0">'+(expAcctRows?'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>平台</th><th>账号</th><th>余额</th><th>最近到期</th></tr></thead><tbody>'+expAcctRows+'</tbody></table></div>':empty('近 30 天没有到期','','clock'))+'</div></section>';
  return html;
}


// ---------- 辅助：维度查询、MCP Key、设置页扩展数据 ----------
function runAnalyticsQuery(){
  var box=document.getElementById('analytics-result');if(!box)return;
  var q=new URLSearchParams();
  ['group','platform','from','to'].forEach(function(id){var el=document.getElementById('aq-'+id);if(el&&el.value)q.set(id,el.value)});
  q.set('limit','300');
  box.innerHTML='<div class="skeleton" style="height:120px"></div>';
  api('/api/query?'+q.toString()).then(function(res){
    var list=rows(res);if(!list.length){box.innerHTML=empty('该范围内无数据','换一个维度或日期范围再试。','search');return}
    var cols=list[0]?Object.keys(list[0]):[];
    box.innerHTML='<div class="table-wrap"><table class="table responsive-table"><thead><tr>'+cols.map(function(c){return '<th>'+esc(c)+'</th>'}).join('')+'</tr></thead><tbody>'+list.slice(0,200).map(function(r){return '<tr>'+cols.map(function(c){var v=r[c];var isNum=typeof v==='number';return '<td data-label="'+esc(c)+'"'+(isNum?' class="num"':'')+'>'+esc(isNum?fmt(v):v)+'</td>'}).join('')+'</tr>'}).join('')+'</tbody></table></div><p class="field-help">共 '+list.length+' 组'+(list.length>200?'，显示前 200 组':'')+'</p>';
  }).catch(function(e){box.innerHTML=empty('查询失败',e.message||String(e),'error')});
}
function mcpKeysTable(list){
  if(!list||!list.length)return '<p class="field-help">还没有 MCP API Key。</p>';
  return '<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>名称</th><th>权限</th><th>前缀</th><th>最近使用</th><th>状态</th><th>操作</th></tr></thead><tbody>'+list.map(function(k){
    var scopes=Array.isArray(k.scopes)?k.scopes.join(','):String(k.scopes||'');
    return '<tr><td data-label="名称"><div class="cell-main">'+esc(k.name||k.id)+'</div></td><td data-label="权限" class="mono">'+esc(scopes)+'</td><td data-label="前缀" class="mono">'+esc(k.prefix||'')+'</td><td data-label="最近使用">'+esc(dt(k.lastUsedAt))+'</td><td data-label="状态">'+(k.revoked?'<span class="badge bad">已冻结</span>':'<span class="badge ok">有效</span>')+'</td><td data-label="操作"><div class="row-actions" style="justify-content:flex-start;gap:6px">'+(k.revoked?'<button type="button" class="btn small-btn primary" data-action="mcp-key-restore" data-id="'+esc(k.id)+'">恢复</button>':'<button type="button" class="btn small-btn danger" data-action="mcp-key-revoke" data-id="'+esc(k.id)+'">冻结</button>')+'<button type="button" class="btn small-btn subtle" data-action="mcp-key-delete" data-id="'+esc(k.id)+'">删除</button></div></td></tr>'
  }).join('')+'</tbody></table></div>';
}
async function openReauthorizeModal(accountId){
  var acc=accountById(accountId);
  if(!acc){toast('账号不存在','请刷新后重试','error');return}
  var res;
  try{res=await api('/api/platform/accounts/'+pathId(accountId)+'/reauthorize',{method:'POST',body:{},timeout:60000})}
  catch(e){toast('重新授权启动失败',e.message||String(e),'error');return}
  if(!res||!res.ok){toast('重新授权启动失败',(res&&res.error)||'未知错误','error');return}
  var rpl=providerOf(res.platform);
  var needAuthCode=Boolean(rpl&&rpl.ui&&rpl.ui.authCode);
  var body='<div class="modal-body">'
    +'<p class="modal-lead">正在为账号 <b style="display:inline;margin:0;color:var(--text)">'+esc(acctLabel(acc))+'</b>（'+esc(acc.platform)+'）重新发起授权登录。完成授权后将以新令牌覆盖原凭据，并刷新到期时间。</p>'
    +phoneRow(acc,'登录手机号')
    +'<div class="add-account-step"><b>① 打开授权链接</b><p>复制或打开下方授权链接，在浏览器登录该账号并确认授权。</p></div>'
    +'<div style="border:1px solid var(--line);border-radius:12px;padding:14px;background:rgba(127,227,196,.035)">'
    +'<textarea id="reauth-url" readonly rows="3" style="width:100%;font-size:11px;word-break:break-all;border-radius:8px;background:rgba(0,0,0,.28);color:var(--text);border:1px solid var(--line);padding:8px"></textarea>'
    +'<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button type="button" class="btn primary" id="reauth-open">'+icon('external',14)+'打开授权链接</button><button type="button" class="btn subtle" id="reauth-copy">'+icon('copy',14)+'复制链接</button></div>'
    +(needAuthCode?'<div style="margin-top:10px"><div style="font-size:12px;color:var(--muted);margin-bottom:5px">'+esc((rpl.ui.authCodeLabel||'授权码'))+'</div><input id="reauth-code" type="text" autocomplete="off" spellcheck="false" placeholder="粘贴授权页显示的授权码" style="width:100%;font-size:12px;border-radius:8px;background:rgba(0,0,0,.28);color:var(--text);border:1px solid var(--line);padding:8px"></div>':'')
    +'<div id="reauth-status" style="margin-top:10px;font-size:12px;color:var(--amber)">'+esc(res.instruction||'请打开授权链接并登录。')+'</div>'
    +'<div class="form-actions" style="justify-content:flex-start;border-top:0;padding:12px 0 0"><button type="button" class="btn primary" id="reauth-done">'+icon('success',15)+'我已完成授权</button><button type="button" class="btn subtle" id="reauth-cancel">取消</button></div>'
    +'</div></div>';
  var layer=modal({title:'重新授权',subtitle:esc(acc.platform||'')+' · '+esc(acctLabel(acc)||''),body:body,wide:true});
  var urlEl=layer.querySelector('#reauth-url');urlEl.value=res.authUrl||'';
  var statusEl=layer.querySelector('#reauth-status');
  var setStatus=function(t,tone){statusEl.textContent=t;statusEl.style.color=tone==='ok'?'var(--mint)':tone==='err'?'var(--red)':'var(--amber)'};
  var loginId=res.loginId;var timer=null;
  var stop=function(){if(timer){clearInterval(timer);timer=null}};
  var pollOnce=async function(){
    try{
      var pb={};var ci=layer.querySelector('#reauth-code');if(needAuthCode&&ci&&ci.value.trim())pb.code=ci.value.trim();
      var r=await api('/api/platform/account-login/'+encodeURIComponent(loginId)+'/poll',{method:'POST',body:pb,timeout:60000});
      if(r&&r.state==='done'){stop();setStatus('授权成功，已更新账号凭据。','ok');toast('重新授权成功',(acc.platform||'')+' · '+(acctLabel(acc)||'')+' 凭据已更新');closeModal();await loadView();return}
      if(r&&r.state==='error'){stop();setStatus('授权失败：'+(r.error||'未知错误'),'err');return}
      if(r&&r.pendingMessage)setStatus(r.pendingMessage,'warn');
    }catch(e){/* 轮询失败不阻断 */}
  };
  layer.querySelector('#reauth-open').addEventListener('click',function(){if(urlEl.value)window.open(urlEl.value,'_blank','noopener')});
  layer.querySelector('#reauth-copy').addEventListener('click',function(ev){copyText(urlEl.value,ev.currentTarget)});
  layer.querySelector('#reauth-done').addEventListener('click',pollOnce);
  layer.querySelector('#reauth-cancel').addEventListener('click',async function(){stop();try{await api('/api/platform/account-login/'+encodeURIComponent(loginId)+'/cancel',{method:'POST',body:{}})}catch(e){}closeModal()});
  timer=setInterval(pollOnce,4000);
  layer.addEventListener('click',function(e){if(e.target===layer||e.target.closest('[data-modal-close]'))stop()});
}
function openAddAccountModal(){
  var body='<div class="modal-body">'
    +'<p class="modal-lead">通过平台官方授权页登录：选择平台后，系统自动生成<b style="display:inline;margin:0;color:var(--text)">授权链接</b>；你在浏览器登录并授权后，回到这里点一下即可自动获取令牌并写入账号池。</p>'
    +'<div class="add-account-step"><b>① 选择平台并生成授权链接</b><p>支持浏览器授权的平台点击「生成授权链接」；不支持的平台请用下方手动导入。</p></div>'
    +'<div class="add-account-step"><b>② 浏览器登录该平台账号并授权</b><p>点击「打开授权链接」或复制到浏览器打开，登录要添加的账号并确认授权；具体提示随平台插件而变。</p></div>'
    +'<div class="add-account-step"><b>③ 回到控制台点击授权完毕</b><p>如平台要求授权码，先粘贴到下方输入框，再点「我已完成授权」；成功后自动写入凭据目录并出现在「账号管理」。</p></div>'
    +'<div class="form-grid" style="margin-top:4px">'
    +'<div class="field"><label for="acct-platform">平台 <span class="req">*</span></label><select id="acct-platform" name="platform">'+providerOptions()+'</select></div>'
    +'<div class="field" id="acct-region-field" hidden><label id="acct-region-label" for="acct-region">区域</label><select id="acct-region" name="region"><option value="cn">中国大陆（www.codebuddy.cn）</option><option value="global">国际版（www.workbuddy.ai）</option></select></div>'
    +'</div>'
    +'<div class="form-actions" style="justify-content:flex-start;border-top:0;padding:10px 0 0"><button type="button" class="btn primary" id="login-start-btn">'+icon('key',15)+'生成授权链接</button></div>'
    +'<div id="login-session-box" style="display:none;margin-top:10px;border:1px solid var(--line);border-radius:12px;padding:14px;background:rgba(127,227,196,.035)">'
    +'<div style="font-size:12px;color:var(--muted);margin-bottom:6px">授权链接（在浏览器打开并登录）：</div>'
    +'<div style="display:flex;gap:8px;align-items:flex-start"><textarea id="login-auth-url" readonly rows="3" style="flex:1;font-size:11px;word-break:break-all;border-radius:8px;background:rgba(0,0,0,.28);color:var(--text);border:1px solid var(--line);padding:8px"></textarea></div>'
    +'<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button type="button" class="btn primary" id="login-open-btn">'+icon('external',14)+'打开授权链接</button><button type="button" class="btn subtle" id="login-copy-btn">'+icon('copy',14)+'复制链接</button></div>'
    +'<div id="login-platform-hint" style="font-size:12px;color:var(--muted);margin-top:8px"></div>'
    +'<div id="login-code-row" style="display:none;margin-top:10px"><div id="login-code-row-label" style="font-size:12px;color:var(--muted);margin-bottom:5px">授权码：</div><input id="login-auth-code" type="text" autocomplete="off" spellcheck="false" placeholder="粘贴授权页显示的授权码" style="width:100%;font-size:12px;border-radius:8px;background:rgba(0,0,0,.28);color:var(--text);border:1px solid var(--line);padding:8px"></div>'
    +'<div style="margin-top:10px;font-size:12px;color:var(--muted)">授权会话号：<code id="login-device-code" style="font-size:12px">—</code> <span class="faint">（用于在后台定位本次授权请求）</span></div>'
    +'<div id="login-status-line" style="margin-top:8px;font-size:12px;color:var(--amber)">尚未生成授权链接</div>'
    +'<div class="form-actions" style="justify-content:flex-start;border-top:0;padding:12px 0 0"><button type="button" class="btn primary" id="login-done-btn" disabled>'+icon('success',15)+'我已完成授权</button><button type="button" class="btn subtle" id="login-cancel-btn" style="display:none">取消本次授权</button></div>'
    +'</div>'
    +'<details style="margin-top:12px"><summary class="muted" style="cursor:pointer;font-size:13px">没有可用的浏览器授权？改为手动填写 accessToken（备用）</summary>'
    +'<div class="form-grid" style="margin-top:10px">'
    +'<div class="field"><label for="acct-account">账号名称</label><input id="acct-account" name="account" maxlength="100" placeholder="例如 186****5089 或 Fireabyss"></div>'
    +'<div class="field"><label for="acct-id">账号 ID / UID</label><input id="acct-id" name="accountId" maxlength="120" placeholder="留空自动生成"></div>'
    +'<div class="field full"><label for="acct-token">accessToken</label><textarea id="acct-token" name="accessToken" rows="2" placeholder="粘贴 accessToken；仅保存到服务端凭据目录，界面不回显"></textarea></div>'
    +'<div class="field"><label for="acct-refresh">refreshToken（可选）</label><input id="acct-refresh" name="refreshToken" type="password" autocomplete="off" maxlength="4096" placeholder="可选，用于后续自动续期"></div>'
    +'</div>'
    +'<div class="form-actions" style="justify-content:flex-start;border-top:0;padding:10px 0 0"><button type="button" class="btn" id="login-manual-btn">'+icon('checkin',14)+'手动导入</button></div>'
    +'</details>'
    +'</div>';
  var layer=modal({title:'添加账号',subtitle:'授权链接登录 · 浏览器授权 · 自动获取令牌',body:body,wide:true});
  var state={loginId:null,platform:null,expiresAtMs:0,timer:null};
  var box=layer.querySelector('#login-session-box');
  var urlEl=layer.querySelector('#login-auth-url');
  var statusEl=layer.querySelector('#login-status-line');
  var doneBtn=layer.querySelector('#login-done-btn');
  var cancelBtn=layer.querySelector('#login-cancel-btn');
  var startBtn=layer.querySelector('#login-start-btn');
  var setStatus=function(txt,tone){statusEl.textContent=txt;statusEl.style.color=tone==='ok'?'var(--mint)':tone==='err'?'var(--red)':'var(--amber)';};
  var stopTimer=function(){if(state.timer){clearInterval(state.timer);state.timer=null}};
  var pollOnce=async function(){
    if(!state.loginId)return;
    try{
      var codeInput=layer.querySelector('#login-auth-code');
      var pollBody={};var spl=providerOf(state.platform);if(spl&&spl.ui&&spl.ui.authCode&&codeInput&&codeInput.value.trim())pollBody.code=codeInput.value.trim();
      var r=await api('/api/platform/account-login/'+encodeURIComponent(state.loginId)+'/poll',{method:'POST',body:pollBody,timeout:60000});
      if(r&&r.state==='done'&&r.account){
        stopTimer();
        setStatus('授权成功：已写入账号「'+(r.account.account||r.account.accountId||'新账号')+'」。','ok');
        toast('账号已添加',(r.account.platform||'')+' · '+(r.account.account||'')+' 已加入账号池。');
        closeModal(); await loadView(); return;
      }
      if(r&&r.state==='error'){ stopTimer(); setStatus('授权失败：'+(r.error||'未知错误'),'err'); return; }
      if(r&&r.pendingMessage){ if(spl&&spl.ui&&spl.ui.authCode&&!pollBody.code&&r.pendingMessage.indexOf('等待浏览器')===0)setStatus('请先在浏览器完成授权，并把页面显示的授权码粘贴到上方输入框，再点「我已完成授权」。','warn'); else setStatus(r.pendingMessage,'warn'); }
    }catch(e){ /* 轮询错误不阻断，继续等待 */ }
  };
  startBtn.addEventListener('click',async function(){
    var platform=layer.querySelector('#acct-platform').value;
    var region=layer.querySelector('#acct-region').value;
    startBtn.disabled=true;
    try{
      var res=await api('/api/platform/account-login/start',{method:'POST',body:{platform:platform,region:region},timeout:60000});
      if(!res||!res.ok)throw new Error((res&&res.error)||'生成授权链接失败');
      stopTimer();
      state.loginId=res.loginId;state.platform=res.platform;state.expiresAtMs=Date.now()+(Number(res.expiresInSec)||600)*1000;
      box.style.display='block';
      urlEl.value=res.authUrl||'';
      layer.querySelector('#login-device-code').textContent=res.loginId||'—';
      var codeRow=layer.querySelector('#login-code-row');
      var pl=providerOf(res.platform);
      if(pl&&pl.ui&&pl.ui.authCode){codeRow.style.display='block';layer.querySelector('#login-code-row-label').textContent=pl.ui.authCodeLabel||'授权码';}else{codeRow.style.display='none';layer.querySelector('#login-auth-code').value='';}
      var regionField=layer.querySelector('#acct-region-field');if(regionField)regionField.hidden=!(pl&&pl.ui&&pl.ui.region);
      if(res.userCode){var codeRow2=layer.querySelector('#login-code-row');if(codeRow2){codeRow2.style.display='block';layer.querySelector('#login-code-row-label').textContent='用户码（在授权页输入）';var ci=layer.querySelector('#login-auth-code');if(ci)ci.value=res.userCode}}else if(!(pl&&pl.ui&&pl.ui.authCode)){var cr=layer.querySelector('#login-code-row');if(cr)cr.style.display='none';}
      doneBtn.disabled=false;cancelBtn.style.display='';
      setStatus((res.instruction||res.loginHint||'请打开授权链接并登录。')+(res.userCode?'（用户码：'+esc(res.userCode)+'）':'')+'（'+Math.round((Number(res.expiresInSec)||600)/60)+' 分钟内有效）','warn');
      if(!res.authUrl)throw new Error('平台未返回授权链接');
      // 自动尝试轮询，用户也可以随时点“我已完成授权”
      state.timer=setInterval(function(){ if(Date.now()>state.expiresAtMs){stopTimer();setStatus('授权链接已过期，请重新生成。','err');return;} pollOnce(); },3000);
    }catch(e){ setStatus('生成失败：'+(e.message||String(e)),'err'); }
    finally{ startBtn.disabled=false; }
  });
  layer.querySelector('#login-open-btn').addEventListener('click',function(){ var u=urlEl.value; if(u)window.open(u,'_blank','noopener'); });
  layer.querySelector('#login-copy-btn').addEventListener('click',function(ev){ copyText(urlEl.value,ev.currentTarget); });
  doneBtn.addEventListener('click',pollOnce);
  cancelBtn.addEventListener('click',async function(){ if(state.loginId){try{await api('/api/platform/account-login/'+encodeURIComponent(state.loginId)+'/cancel',{method:'POST',body:{}});}catch(e){}} stopTimer(); box.style.display='none'; setStatus('已取消本次授权。','warn'); doneBtn.disabled=true; });
  var regionField=layer.querySelector('#acct-region').closest('.field');
  var syncPlatformUI=function(){
    var pl=providerOf(this.value);
    regionField.style.display=(pl&&pl.ui&&pl.ui.region)?'block':'none';
    if(pl&&pl.ui&&pl.ui.regionLabel)layer.querySelector('#acct-region-label').textContent=pl.ui.regionLabel;
    var loginHint=layer.querySelector('#login-platform-hint');
    if(loginHint)loginHint.textContent=(pl&&pl.ui&&pl.ui.loginHint)||'按平台官方授权页完成登录。';
    var canLogin=!!(pl&&Array.isArray(pl.capabilities)&&pl.capabilities.indexOf('login')>=0);
    var lbtn=layer.querySelector('#login-start-btn');
    if(lbtn){lbtn.style.display=canLogin?'':'none';lbtn.disabled=!canLogin}
    var manual=layer.querySelector('details');
    if(manual&&!canLogin)manual.open=true;
  };
  layer.querySelector('#acct-platform').addEventListener('change',syncPlatformUI);
  syncPlatformUI.call(layer.querySelector('#acct-platform'));
  layer.querySelector('#login-manual-btn').addEventListener('click',async function(){
    var platform=layer.querySelector('#acct-platform').value;
    var account=String(layer.querySelector('#acct-account').value||'').trim();
    var accessToken=String(layer.querySelector('#acct-token').value||'').trim();
    if(!account)throw new Error('请填写账号名称');
    if(!accessToken)throw new Error('请填写 accessToken');
    var body={platform:platform,account:account,accessToken:accessToken};
    var accountId=String(layer.querySelector('#acct-id').value||'').trim();if(accountId)body.accountId=accountId;
    var rt=String(layer.querySelector('#acct-refresh').value||'').trim();if(rt)body.refreshToken=rt;
    await api('/api/platform/accounts/import',{method:'POST',body:body});
    closeModal();toast('账号已导入',platform+' · '+account+' 已加入账号池。');await loadView();
  });
  // 关闭弹窗时清理轮询
  layer.addEventListener('click',function(e){if(e.target===layer||e.target.closest('[data-modal-close]'))stopTimer()});
}
function renderWebSearchTestResult(box, r){
  if(!box)return;
  var rows=(r&&Array.isArray(r.results))?r.results:[];
  var html='<div class="cell-sub" style="margin-bottom:6px">模式：'+(r.mode==='agentic'?'综述':'精简')+' · 返回 '+rows.length+' 条 · 耗时 '+fmt(r.latencyMs||0)+' ms</div>';
  if(r.summary)html+='<div style="white-space:pre-wrap;font-size:12px;line-height:1.7;margin-bottom:8px">'+esc(r.summary)+'</div>';
  if(!rows.length)html+='<div class="muted" style="font-size:12px">没有返回结果。</div>';
  html+='<div style="display:flex;flex-direction:column;gap:6px">'+rows.map(function(x){
    return '<div style="border:1px solid var(--line);border-radius:9px;padding:8px 10px"><a href="'+esc(x.url)+'" target="_blank" rel="noopener noreferrer" style="font-size:12px;font-weight:600;color:var(--mint)">'+esc(x.title||x.url)+'</a><div class="mono" style="font-size:10.5px;color:var(--muted);word-break:break-all">'+esc(x.url)+'</div>'+(x.snippet?'<div style="font-size:11.5px;color:var(--text);line-height:1.6;margin-top:3px">'+esc(x.snippet)+'</div>':'')+'</div>';
  }).join('')+'</div>';
  box.innerHTML=html;
}
function openMcpKeyForm(){
  var fields='<div class="field"><label for="mcp-name">用途名称 <span class="req">*</span></label><input id="mcp-name" name="name" required maxlength="60" placeholder="如 dsh-mcp"></div>'
    +'<div class="field"><label for="mcp-scope">权限范围</label><select id="mcp-scope" name="scope"><option value="read">read（只读查询）</option><option value="read,write">read,write（含凭据更新）</option></select></div>'
    +'<div class="field-help">用于 MCP 客户端访问 /mcp/* 接口，与网关虚拟密钥相互独立。</div>';
  formModal({title:'新建 MCP API Key',subtitle:'明文只显示一次，请及时保存。',fields:fields,submitLabel:'创建',onSubmit:async function(form){
    var fd=new FormData(form);var scopes=String(fd.get('scope')||'read').split(',');
    var created=await api('/api/keys',{method:'POST',body:{name:String(fd.get('name')||'key'),scopes:scopes}});
    closeModal();showSecret(created.secret,created.name||String(fd.get('name')));
    await loadView();
  }});
}

async function renderDevices(){var payload=await api('/api/platform/accounts');cache.accounts=rows(payload);var html=pageHead('凭证与设备','设备身份模式、Machine ID / Session ID 与凭据到期状态。账号添加、续期、删除请到「账号管理」。','');if(!cache.accounts.length)return html+'<section class="card">'+empty('暂无账号','请先到「账号管理」导入 WorkBuddy / Trae / MiniMax 账号凭据。','device')+'</section>';html+='<section class="card"><div class="device-list"><div class="device-list-head"><span>账号</span><span>身份模式</span><span>Machine ID</span><span>Session ID</span><span>凭据到期</span><span style="text-align:right">操作</span></div>';html+=cache.accounts.map(function(a){var d=a.device||{};var mode=d.mode||a.deviceMode||'derived';return '<article class="device-row">'+'<div class="device-account"><div class="account-cell">'+glyph(a.platform)+'<div style="min-width:0"><div class="cell-main ellipsis" title="'+esc(acctLabel(a))+'">'+esc(acctLabel(a)||a.id)+'</div><div class="cell-sub">'+ptag(a.platform)+'</div></div></div>'+healthBadge(a)+'</div>'+'<div class="device-field" data-label="身份模式"><span class="badge '+(mode==='custom'?'info':'')+' no-dot">'+esc(mode==='custom'?'自定义设备':'派生设备')+'</span></div>'+'<div class="device-field" data-label="Machine ID"><code class="device-code" title="'+esc(d.machineId)+'">'+esc(d.machineId||'—')+'</code></div>'+'<div class="device-field" data-label="Session ID"><code class="device-code" title="'+esc(d.sessionId)+'">'+esc(d.sessionId||'—')+'</code></div>'+'<div class="device-field" data-label="凭据到期"><span class="cell-main">'+esc(fullDt(a.expiresAtMs))+'</span><span class="cell-sub">'+esc(a.refreshable?'允许刷新':'不支持刷新')+'</span></div>'+'<div class="device-row-actions"><button class="btn small-btn" data-action="device-account" data-id="'+esc(a.id)+'">'+icon('device',12)+'设备</button><button class="icon-btn" data-action="rotate-device" data-id="'+esc(a.id)+'" title="轮换设备" aria-label="轮换设备">'+icon('sync')+'</button></div>'+'</article>'}).join('');html+='</div></section>';return html}
function renderWebSearchPanel(ws){
  var st=ws||{};
  return '<section class="card" id="web-search-panel" style="margin-bottom:16px;border-color:rgba(115,226,189,.28)"><div class="card-head"><div><h3>联网搜索 <span class="badge '+(st.enabled!==false?'ok':'no-dot')+'">'+(st.enabled!==false?'已启用':'已关闭')+'</span></h3>'
    +'<p>独立搜索 API：直接调用 WorkBuddy 搜索接口并按账号轮换返回结构化结果，<b>不经过模型对话、不消耗模型 token</b>。</p></div>'
    +'<div class="row-actions"><button class="btn small-btn subtle" data-action="web-search-toggle">'+(st.enabled!==false?'关闭联网搜索':'开启联网搜索')+'</button></div></div>'
    +'<div class="wb-direct-stats" style="padding:0 20px 10px"><div><span>可用 WorkBuddy 账号</span><b>'+fmt(st.workbuddyReady||0)+' / '+fmt(st.workbuddyAccounts||0)+'</b></div><div><span>默认返回条数</span><b>'+fmt(st.defaultLimit||10)+' 条</b></div><div><span>默认模式</span><b>'+(st.defaultAgentic?'综述（带引用总结）':'精简（仅结果列表）')+'</b></div></div>'
    +'<div style="padding:0 20px 12px"><div class="cell-sub" style="margin-bottom:4px">接口：<code>POST /v1/search</code>（兼容 <code>/v1/web_search</code>、<code>/search</code>），使用虚拟密钥 <code>cp_...</code> 鉴权</div>'
    +'<div class="cell-sub">请求体：<code>{"query":"搜索词","limit":10,"agentic":false}</code>；返回：<code>{"ok":true,"query":"…","mode":"snippet","results":[{"title","url","snippet","date?"}],"truncated":false}</code>。agentic=true 时额外返回 <code>summary</code>（带引用的综述）。</div></div>'
    +'<div style="padding:0 20px 16px"><div style="display:flex;gap:8px;flex-wrap:wrap"><input id="web-search-test-input" placeholder="输入搜索词测试联网搜索（不耗模型 token）" maxlength="200" style="flex:1;min-width:220px"><button type="button" class="btn primary" data-action="web-search-test">'+icon('search',14)+'测试搜索</button></div><div id="web-search-test-result" style="margin-top:10px"></div></div></section>';
}
function renderAutoModesPanel(am){
  var modes=(am&&Array.isArray(am.modes))?am.modes:[];
  var rows=modes.map(function(m){
    var cand=(m.candidates||[]).slice(0,4).map(function(id){return '<span class="model-tag">'+esc(id)+'</span>'}).join('');
    if((m.candidates||[]).length>4)cand+='<span class="model-tag">+'+(m.candidates.length-4)+'</span>';
    return '<tr>'
      +'<td data-label="模式"><b class="cell-main">'+esc(m.name)+'</b><div class="cell-sub mono">'+esc(m.id)+'</div></td>'
      +'<td data-label="规则"><span class="cell-sub" style="font-size:11.5px;color:var(--muted)">'+esc(m.description)+'</span></td>'
      +'<td data-label="候选"><div class="model-list" style="margin-top:0">'+(cand||'<span class="muted">无可用候选</span>')+'</div></td>'
      +'<td data-label="数量"><span class="mono">'+fmt(m.candidateCount||0)+'</span></td>'
      +'<td data-label="启用"><label class="check" style="min-height:24px"><input type="checkbox" data-action="toggle-auto-mode" data-id="'+esc(m.id)+'" '+(m.enabled?'checked':'')+'><span class="faint" style="font-size:10.5px">'+(m.enabled?'已启用':'已关闭')+'</span></label></td>'
      +'</tr>';
  }).join('');
  return '<section class="card auto-modes-card"><div class="card-head"><div><h3>自动模式 <span class="badge info no-dot">3 档</span></h3>'
    +'<p>客户端调用 <code>auto-free</code> / <code>auto-speed</code> / <code>auto-performance</code> 时，按规则自动选模型；候选失败自动换下一个。</p></div>'
    +'<button class="btn small-btn subtle" data-action="auto-mode-preview">'+icon('route')+'查看候选明细</button></div>'
    +'<div class="table-wrap"><table class="table responsive-table auto-mode-table"><thead><tr><th>模式</th><th>规则</th><th>候选（前 4 个）</th><th>数量</th><th>启用</th></tr></thead><tbody>'+(rows||'<tr><td colspan="5" class="muted">暂无自动模式</td></tr>')+'</tbody></table></div></section>';
}
function openUserModal(u){
  var editing=!!(u&&u.name&&u.__edit);
  var name=u&&u.name?u.name:'';
  var isEdit=!!name;
  var curRole=(u&&u.role)||'user';
  var fields='<div class="form-grid">'
    +'<div class="field"><label for="user-name">用户名</label><input id="user-name" name="name" required maxlength="64" '+(isEdit?'disabled':'')+' value="'+esc(name)+'" placeholder="例如 zhangsan"></div>'
    +'<div class="field"><label for="user-pass">密码'+(isEdit?'（留空则不修改）':'')+'</label><input id="user-pass" name="pass" type="password" autocomplete="new-password" '+(isEdit?'':'required')+' minlength="8" maxlength="128" placeholder="8-128 位"></div>'
    +'<div class="field"><label for="user-role">角色</label><select id="user-role" name="role">'+roleOptions(curRole,state.role)+'</select></div>'
    +'<div class="field"><label for="user-credits">'+(isEdit?'赠送积分（增量）':'初始积分')+'</label><input id="user-credits" name="credits" type="number" step="0.01" value="'+(isEdit?'0':(u&&u.credits)||0)+'"></div>'
    +'<div class="field full"><label class="check"><input type="checkbox" name="allowWebLogin" '+((u&&u.allowWebLogin===false)?'':'checked')+'>允许从 Web 端登录（超级管理员默认关闭）</label></div>'
    +'</div>';
  formModal({title:isEdit?'编辑用户':'创建用户',subtitle:'系统积分按上游实际扣费 1:1 扣减（上游扣多少积分，账号就扣多少）。',fields:fields,submitLabel:isEdit?'保存':'创建',onSubmit:async function(form){
    var fd=new FormData(form);
    if(isEdit){var patch={};if(fd.get('pass'))patch.pass=String(fd.get('pass'));if(fd.get('role'))patch.role=String(fd.get('role'));var cr=Number(fd.get('credits')||0);if(cr)patch.addCredits=cr;patch.allowWebLogin=fd.has('allowWebLogin');await api('/api/users/'+pathId(name),{method:'PATCH',body:patch});toast('用户已更新','');}
    else{await api('/api/users',{method:'POST',body:{name:String(fd.get('name')).trim(),pass:String(fd.get('pass')),role:String(fd.get('role')||'user'),credits:Number(fd.get('credits')||0),allowWebLogin:fd.has('allowWebLogin')}});toast('用户已创建','');}
    closeModal();await loadView();
  }});
}

/** 普通用户「我的账户」：积分余额、我的网关密钥（自建/冻结/恢复/删除）、用量统计与接入说明。 */
async function renderMe(){
  var res=await api('/api/me');var u=(res&&res.user)||{};var usage=(res&&res.usage)||{};var keys=(res&&res.keys)||[];var recent=(res&&res.recent)||[];
  var html=pageHead('我的账户','我的积分余额、我的网关密钥与用量统计。','<button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新</button>');
  html+='<section class="kpi-grid" style="margin-bottom:16px">'
    +'<article class="card kpi" style="--accent:var(--amber)"><div class="kpi-top"><span>剩余积分</span><i class="kpi-icon">'+icon('bolt')+'</i></div><div class="kpi-value">'+fmt(u.credits||0)+'</div><div class="kpi-foot">按上游实际扣费 1:1 扣减 · 累计充值 '+fmt(u.totalCredits||0)+' · 已用 '+fmt(u.usedCredits||0)+'</div></article>'
    +'<article class="card kpi" style="--accent:var(--blue)"><div class="kpi-top"><span>我的请求数</span><i class="kpi-icon">'+icon('audit')+'</i></div><div class="kpi-value">'+fmt(usage.requests||0)+'</div><div class="kpi-foot">通过我的密钥的网关请求累计</div></article>'
    +'<article class="card kpi" style="--accent:var(--mint)"><div class="kpi-top"><span>累计 tokens</span><i class="kpi-icon">'+icon('route')+'</i></div><div class="kpi-value">'+fmt(n(usage.inputTokens)+n(usage.outputTokens))+'</div><div class="kpi-foot">输入 '+fmt(usage.inputTokens)+' · 输出 '+fmt(usage.outputTokens)+'</div></article>'
    +'<article class="card kpi" style="--accent:var(--violet)"><div class="kpi-top"><span>我的密钥</span><i class="kpi-icon">'+icon('key')+'</i></div><div class="kpi-value">'+fmt(keys.length)+'</div><div class="kpi-foot">角色：'+esc(roleLabel(u.role))+(u.disabled?' · 已禁用':'')+'</div></article>'
    +'</section>';
  // 接入说明
  var base=location.origin;
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>接入说明</h3><p>用我的密钥调用网关（OpenAI 兼容 / Anthropic 兼容）</p></div></div><div class="card-body">'
    +'<div class="help-code"><b>Base URL</b><code>'+esc(base)+'</code><b>接口</b><code>POST /v1/chat/completions · /v1/responses · /v1/messages</code><b>模型列表</b><code>GET /v1/models</code><b>认证</b><code>Authorization: Bearer &lt;我的密钥&gt;</code></div>'
    +'<p class="field-help" style="margin:8px 0 0">每次调用按 token 扣减我的积分（1 积分 = 1000 tokens，向上取整）；积分耗尽后密钥会返回 402。密钥明文只在创建时显示一次。</p></div></section>';
  // keys table
  var keyRows=keys.map(function(k){return '<tr><td data-label="名称"><b>'+esc(k.name||k.id)+'</b><div class="cell-sub mono">'+esc(shortId(k.id))+'</div></td><td data-label="前缀"><code class="mono">'+esc(k.prefix||'—')+'</code></td><td data-label="已用 tokens"><span class="mono">'+fmt(k.usedTokens||0)+'</span></td><td data-label="状态">'+(k.revokedAt?'<span class="badge bad no-dot">已冻结</span>':'<span class="badge ok no-dot">可用</span>')+'</td><td data-label="操作"><div class="row-actions">'+(k.revokedAt?'<button class="btn small-btn primary" data-action="me-key-restore" data-id="'+esc(k.id)+'">恢复</button>':'<button class="btn small-btn danger" data-action="me-key-revoke" data-id="'+esc(k.id)+'">冻结</button>')+'<button class="btn small-btn subtle" data-action="me-key-delete" data-id="'+esc(k.id)+'">删除</button></div></td></tr>'}).join('');
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>我的网关密钥</h3><p>用于调用模型网关；创建后明文只显示一次</p></div><button class="btn primary small-btn" data-action="me-key-new" '+(u.role!=='admin'&&n(u.credits)<=0?'disabled title="积分为 0，请先联系管理员充值"':'')+'>'+icon('plus')+'创建密钥</button></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>名称</th><th>前缀</th><th>已用 tokens</th><th>状态</th><th>操作</th></tr></thead><tbody>'+(keyRows||'<tr><td colspan="5" class="muted">还没有密钥，点右上角「创建密钥」。</td></tr>')+'</tbody></table></div></section>';
  var recentRows=recent.map(function(r){return '<tr><td class="mono muted">'+esc(dt(r.createdAt))+'</td><td>'+esc(r.model||'—')+'</td><td><span class="badge '+(n(r.status)>=200&&n(r.status)<400?'ok':'bad')+' no-dot">'+esc(r.status)+'</span></td><td class="num">'+fmt(r.inputTokens)+'</td><td class="num">'+fmt(r.outputTokens)+'</td><td class="num">'+fmt(n(r.latencyMs)/1000)+'s</td></tr>'}).join('');
  html+='<section class="card"><div class="card-head"><div><h3>最近请求</h3><p>我最近 20 条网关请求</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>时间</th><th>模型</th><th>状态</th><th>输入 tokens</th><th>输出 tokens</th><th>耗时</th></tr></thead><tbody>'+(recentRows||'<tr><td colspan="6" class="muted">还没有请求记录。</td></tr>')+'</tbody></table></div></section>';
  return html;
}

/** 限流/冻结看板：列出全部账号-模型冻结记录，带实时倒计时与测试（探测是否恢复）。 */
async function renderFreezes(){
  var res=await api('/api/platform/account-model-freezes');
  var list=rows(res)||[];
  if(list.length===0&&Array.isArray(res&&res.data))list=res.data;
  var now=Date.now();
  var active=list.filter(function(f){return f.active}); var expired=list.filter(function(f){return !f.active});
  var lp=res&&res.lastProbe;
  function fmtRemain(ms){if(ms<=0)return '已到期';var s=Math.floor(ms/1000),h=Math.floor(s/3600),m=Math.floor((s%3600)/60),sec=s%60;return (h?h+'h ':'')+(h||m?m+'m ':'')+sec+'s'}
  var allRows=active.concat(expired);
  var platforms=[...new Set(allRows.map(function(f){return String(f.platform||'')}).filter(Boolean))].sort();
  var models=[...new Set(allRows.map(function(f){return String(f.modelId||'')}).filter(Boolean))].sort();
  var rowsHtml=allRows.map(function(f,idx){
    var acct=maskAccountLabel(f.account||f.accountIdText||f.accountId||'—');
    var remain=Math.max(0,Number(f.frozenUntil||0)-now);
    var reasonTxt=f.reason==='quota'?'积分耗尽':f.reason==='rate_limit'?'限流':f.reason==='unavailable'?'不可用':(f.reason||'冻结');
    var isDone=remain<=0;
    return '<tr data-freeze-row data-freeze-platform="'+esc(f.platform||'')+'" data-freeze-model-name="'+esc(f.modelId||'')+'" data-account-id="'+esc(f.accountId||'')+'" data-model-id="'+esc(f.modelId||'')+'" data-until="'+String(Number(f.frozenUntil||0))+'">'
      +'<td data-label="账号"><div class="cell-main">'+esc(acct)+'</div><div class="cell-sub">'+esc(f.platform||'')+'</div></td>'
      +'<td data-label="模型"><div class="cell-main mono">'+esc(f.modelId||'')+'</div></td>'
      +'<td data-label="原因"><span class="badge '+(f.reason==='quota'?'warn':f.reason==='rate_limit'?'info':'bad')+' no-dot">'+esc(reasonTxt)+'</span>'+(f.error?'<div class="cell-sub" title="'+esc(f.error)+'">'+esc(String(f.error).slice(0,70))+'</div>':'')+'</td>'
      +'<td data-label="恢复时间"><div class="mono">'+esc(fullDt(f.frozenUntil))+'</div></td>'
      +'<td data-label="倒计时"><b class="mono freeze-countdown" data-until="'+String(Number(f.frozenUntil||0))+'">'+esc(isDone?'已到期':fmtRemain(remain))+'</b></td>'
      +'<td data-label="操作"><div class="row-actions"><button class="btn small-btn subtle" data-action="test-freeze-model" data-id="'+esc(f.accountId||'')+'" data-model="'+esc(f.modelId||'')+'" title="发一次最小测试请求验证是否已恢复">测试</button><button class="btn small-btn subtle" data-action="unfreeze-account-model" data-id="'+esc(f.accountId||'')+'" data-model="'+esc(f.modelId||'')+'">解冻</button></div></td></tr>';
  }).join('');
  var html=pageHead('限流冻结看板','查看各账号-模型的限流/冻结状态、恢复倒计时，并可一键测试是否恢复。','<button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新</button>');
  html+='<section class="kpi-grid" style="margin-bottom:16px">'
    +'<article class="card kpi" style="--accent:var(--red)"><div class="kpi-top"><span>冻结中</span><i class="kpi-icon">'+icon('shield')+'</i></div><div class="kpi-value">'+fmt(active.length)+'</div><div class="kpi-foot">账号-模型冻结中（仅影响该账号该模型）</div></article>'
    +'<article class="card kpi" style="--accent:var(--mint)"><div class="kpi-top"><span>已到期待恢复</span><i class="kpi-icon">'+icon('checkin')+'</i></div><div class="kpi-value">'+fmt(expired.length)+'</div><div class="kpi-foot">到期后下次巡检/调用自动恢复</div></article>'
    +'<article class="card kpi" style="--accent:var(--amber)"><div class="kpi-top"><span>冻结记录总数</span><i class="kpi-icon">'+icon('audit')+'</i></div><div class="kpi-value">'+fmt(list.length)+'</div><div class="kpi-foot">'+(lp?'最近巡检 '+esc(dt(lp.lastRunAt)):'尚未巡检')+'</div></article>'
    +'</section>';
  html+='<section class="card" id="freezes-card"><div class="card-head"><div><h3>限流/冻结账号-模型</h3><p>倒计时每秒刷新；「测试」会以该账号发一次最小请求验证是否可用，可用则立即解冻。</p></div>'
    +'<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">'
    +'<label class="muted" style="font-size:12px">平台</label><select id="freeze-filter-platform" class="field-input" style="min-width:140px"><option value="">全部平台</option>'+platforms.map(function(p){return '<option value="'+esc(p)+'">'+esc(p)+'</option>'}).join('')+'</select>'
    +'<label class="muted" style="font-size:12px">模型</label><select id="freeze-filter-model" class="field-input" style="min-width:180px"><option value="">全部模型</option>'+models.map(function(m){return '<option value="'+esc(m)+'">'+esc(m)+'</option>'}).join('')+'</select>'
    +'<span id="freeze-filter-count" class="muted" style="font-size:12px"></span></div></div>'
    +'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>账号</th><th>模型</th><th>原因</th><th>恢复时间</th><th>倒计时</th><th>操作</th></tr></thead><tbody>'
    +(rowsHtml||'<tr><td colspan="6" class="muted">当前没有冻结的账号-模型。</td></tr>')+'</tbody></table></div></section>';
  // 平台/模型级联筛选：先按平台过滤，再让模型下拉只显示该平台下存在的模型
  var fp=document.getElementById('freeze-filter-platform');
  var fm=document.getElementById('freeze-filter-model');
  var fc=document.getElementById('freeze-filter-count');
  function applyFreezeFilter(){
    if(!fp||!fm)return;
    var p=fp.value,m=fm.value,n=0;
    var avail=[...new Set(allRows.filter(function(r){return !p||String(r.platform||'')===p}).map(function(r){return String(r.modelId||'')}).filter(Boolean))].sort();
    if(m&&!avail.includes(m)){fm.value='';m='';}
    fm.querySelectorAll('option:not([value=""])').forEach(function(o){o.hidden=!avail.includes(o.value)});
    document.querySelectorAll('[data-freeze-row]').forEach(function(tr){
      var rp=tr.getAttribute('data-freeze-platform')||'',rm=tr.getAttribute('data-freeze-model-name')||'';
      var show=(!p||rp===p)&&(!m||rm===m);tr.style.display=show?'':'none';if(show)n++;
    });
    if(fc)fc.textContent='显示 '+n+' / '+allRows.length+' 条';
  }
  if(fp)fp.addEventListener('change',applyFreezeFilter);
  if(fm)fm.addEventListener('change',applyFreezeFilter);
  applyFreezeFilter();
  // 确保倒计时定时器运行
  if(window.__freezeTimer)clearInterval(window.__freezeTimer);
  window.__freezeTimer=setInterval(function(){
    var els=document.querySelectorAll('.freeze-countdown');if(!els.length)return;
    var t=Date.now();els.forEach(function(el){var u=Number(el.getAttribute('data-until')||0);var ms=u-t;el.textContent=ms<=0?'已到期':fmtRemainMs(ms)});
  },1000);
  return html;
}
function fmtRemainMs(ms){if(ms<=0)return '已到期';var s=Math.floor(ms/1000),h=Math.floor(s/3600),m=Math.floor((s%3600)/60),sec=s%60;return (h?h+'h ':'')+(h||m?m+'m ':'')+sec+'s'}

/** 用户管理视图（仅管理员）：创建/禁用/删除用户、切换角色、充值积分、注册开关。 */

async function renderMonitor(){
  var html=pageHead('实时监控','每 1.5 秒自动刷新：近 60 秒调用量、输入/输出 Token、积分消耗、在线账号与 API Key，以及最新请求流。','<button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新</button>');
  html+='<section class="kpi-grid" id="mon-live-kpis">'
    +'<article class="card kpi" style="--accent:var(--blue)"><div class="kpi-top"><span>近 60 秒调用</span></div><div class="kpi-value" id="mon-calls">—</div><div class="kpi-foot">实时请求数 / 分钟</div></article>'
    +'<article class="card kpi" style="--accent:var(--mint)"><div class="kpi-top"><span>Tokens / 分钟</span></div><div class="kpi-value" id="mon-tokens">—</div><div class="kpi-foot" id="mon-tokens-sub">输入 — · 输出 —</div></article>'
    +'<article class="card kpi" style="--accent:var(--amber)"><div class="kpi-top"><span>积分消耗 / 分钟</span></div><div class="kpi-value" id="mon-credit">—</div><div class="kpi-foot" id="mon-cache">缓存读 —</div></article>'
    +'<article class="card kpi" style="--accent:var(--violet)"><div class="kpi-top"><span>在线账号 / Key</span></div><div class="kpi-value" id="mon-online">—</div><div class="kpi-foot" id="mon-online-sub">近 5 分钟活跃</div></article>'
    +'</section>';
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>最新请求流</h3><p id="mon-updated">等待数据…</p></div><span class="badge ok no-dot">实时</span></div><div class="card-body" style="padding:0"><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>时间</th><th>账号</th><th>Key</th><th>供应商</th><th>模型 / 上游模型</th><th>状态</th><th>Tokens</th><th>积分</th><th>耗时</th></tr></thead><tbody id="mon-recent"><tr><td colspan="9" class="muted">等待实时数据…</td></tr></tbody></table></div></div></section>';
  setTimeout(function(){ startMonitorStream(); }, 0);
  return html;
}
function startMonitorStream(){
  if(window.__monitorES){try{window.__monitorES.close()}catch(e){}window.__monitorES=null}
  if(typeof EventSource==='undefined'||!state.token)return;
  var es=new EventSource(apiUrl('/api/monitor/stream?token='+encodeURIComponent(state.token)));
  window.__monitorES=es;
  es.onmessage=function(ev){
    var d;try{d=JSON.parse(ev.data)}catch(e){return}
    function setText(id,val){var el=document.getElementById(id);if(el)el.textContent=val}
    function fmtN(v){var n=Number(v)||0;return n>=1000000?((n/1000000).toFixed(2)+'M'):(n>=1000?((n/1000).toFixed(1)+'K'):String(n))}
    setText('mon-calls',fmtN(d.callsPerMin));
    setText('mon-tokens',fmtN((Number(d.inputTokensPerMin)||0)+(Number(d.outputTokensPerMin)||0)));
    setText('mon-tokens-sub','输入 '+fmtN(d.inputTokensPerMin)+' · 输出 '+fmtN(d.outputTokensPerMin));
    setText('mon-credit',(Number(d.creditPerMin)||0).toFixed(2));
    setText('mon-cache','缓存读 '+fmtN(d.cacheReadPerMin)+' · 待账单回填 '+fmtN(d.pendingBillCount)+' 笔');
    setText('mon-online',fmtN(d.onlineAccounts)+' / '+fmtN(d.onlineKeys));
    setText('mon-online-sub','近 5 分钟活跃请求 '+fmtN(d.callsLast5Min)+' 次');
    setText('mon-updated','上次更新：'+new Date(d.ts||Date.now()).toLocaleTimeString('zh-CN'));
    var tb=document.getElementById('mon-recent');if(!tb)return;
    var rows=(d.recent||[]).map(function(r){
      var t=r.createdAt?new Date(r.createdAt).toLocaleTimeString('zh-CN'):'—';
      var st=Number(r.status)===200?'<span class="badge ok no-dot">200</span>':('<span class="badge bad no-dot">'+esc(String(r.status||''))+'</span>');
      return '<tr><td data-label="时间" class="mono muted">'+esc(t)+'</td><td data-label="账号">'+esc(r.owner||'—')+'</td><td data-label="Key">'+esc(r.keyName||'—')+'</td><td data-label="供应商">'+ptag(r.provider||'')+'</td><td data-label="模型">'+esc(r.model||'—')+(r.upstreamModel?' <span class="cell-sub">→ '+esc(r.upstreamModel)+'</span>':'')+'</td><td data-label="状态">'+st+'</td><td data-label="Tokens" class="mono">'+(Number(r.inputTokens)||0)+' / '+(Number(r.outputTokens)||0)+'</td><td data-label="积分" class="mono">'+(Number(r.credit)||0).toFixed(2)+'</td><td data-label="耗时">'+(Number(r.latencyMs)||0)+' ms</td></tr>';
    }).join('');
    tb.innerHTML=rows||'<tr><td colspan="9" class="muted">暂无请求</td></tr>';
  };
  es.onerror=function(){
    var el=document.getElementById('mon-updated');if(el)el.textContent='实时连接断开，3 秒后自动重连…';
    try{es.close()}catch(e){}
    setTimeout(function(){if(state.view==='monitor'&&document.getElementById('mon-recent'))startMonitorStream()},3000);
  };
}

async function renderApiUsage(){
  var res=await api('/api/usage/apiconnections');
  var accounts=(res&&res.accounts)||[]; var keys=(res&&res.keys)||[];
  function shortModel(m){return (m.provider||'—')+' / '+(m.upstreamModel||m.model||'—')}
  var accRows=accounts.map(function(a){
    return '<tr data-label="'+esc(a.name)+'"><td data-label="账号"><div class="cell-main">'+esc(a.name)+'</div><div class="cell-sub">'+esc(roleLabel(a.role))+(a.connected?' · 在线连接中':' · 未连接')+'</div></td>'
      +'<td data-label="角色">'+esc(roleLabel(a.role))+'</td>'
      +'<td data-label="API Key"><span class="badge '+(a.keyCount?'ok':'no-dot')+' no-dot">'+fmt(a.keyCount)+' 个（启用 '+fmt(a.activeKeyCount)+'）</span></td>'
      +'<td data-label="调用">'+fmt(a.requests)+'</td>'
      +'<td data-label="Tokens">'+fmt(n(a.inputTokens)+n(a.outputTokens))+'<div class="cell-sub">入 '+fmt(a.inputTokens)+' · 出 '+fmt(a.outputTokens)+'</div></td>'
      +'<td data-label="积分">'+fmt(a.credit)+'</td>'
      +'<td data-label="余额积分">'+fmt(a.credits)+'</td></tr>';
  }).join('');
  var keyRows=keys.map(function(k){
    var models=(k.models||[]).map(function(m){return '<div class="cell-sub">'+esc(shortModel(m))+' · '+fmt(m.requests)+' 次 · 入 '+fmt(m.inputTokens)+' 出 '+fmt(m.outputTokens)+' · '+fmt(m.credit)+' 积分</div>'}).join('');
    return '<tr data-label="'+esc(k.name||k.id)+'"><td data-label="Key"><div class="cell-main">'+esc(k.name||k.id)+'</div><div class="cell-sub mono">'+esc(shortId(k.id))+'</div></td>'
      +'<td data-label="所属账号">'+esc(k.owner||'—')+'</td>'
      +'<td data-label="状态">'+(k.revoked?'<span class="badge bad no-dot">已冻结</span>':'<span class="badge ok no-dot">启用</span>')+'</td>'
      +'<td data-label="模型">'+(models||'<span class="muted">暂无调用</span>')+'</td>'
      +'<td data-label="Tokens">'+fmt(n(k.inputTokens)+n(k.outputTokens))+'</td>'
      +'<td data-label="积分">'+fmt(k.credit)+'</td>'
      +'<td data-label="最近调用">'+esc(k.lastUsedAt?dt(k.lastUsedAt):'—')+'</td></tr>';
  }).join('');
  var html=pageHead('API 连接与用量','账号 → API Key → 模型 的实时连接情况：每个账号有多少 Key、每个 Key 调用了哪些模型、用了多少 token 与积分。','<button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新</button>');
  html+='<section class="kpi-grid" style="margin-bottom:16px">'
    +'<article class="card kpi"><div class="kpi-top"><span>在线账号</span></div><div class="kpi-value">'+fmt((res&&res.onlineAccountCount)||0)+'</div><div class="kpi-foot">近 24 小时有 API 调用的账号 / 共 '+fmt((res&&res.totalAccountCount)||accounts.length)+' 个账号</div></article>'
    +'<article class="card kpi"><div class="kpi-top"><span>API Key 总数</span></div><div class="kpi-value">'+fmt((res&&res.totalKeyCount)||keys.length)+'</div><div class="kpi-foot">启用 '+fmt((res&&res.activeKeyCount)||0)+' 个</div></article></section>';
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>账号连接总览</h3><p>共 '+fmt(accounts.length)+' 个账号 · '+fmt(keys.length)+' 个 API Key</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>账号</th><th>角色</th><th>API Key</th><th>调用</th><th>Tokens</th><th>消耗积分</th><th>剩余积分</th></tr></thead><tbody>'+(accRows||'<tr><td colspan="7" class="muted">暂无账号</td></tr>')+'</tbody></table></div></section>';
  html+='<section class="card"><div class="card-head"><div><h3>API Key 明细</h3><p>每个 Key 连接的模型与消耗（上游模型口径）</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>Key</th><th>所属账号</th><th>状态</th><th>模型 / 上游</th><th>Tokens</th><th>消耗积分</th><th>最近调用</th></tr></thead><tbody>'+(keyRows||'<tr><td colspan="7" class="muted">暂无 API Key</td></tr>')+'</tbody></table></div></section>';
  return html;
}

async function renderUsers(){
  var res=await api('/api/users');
  var list=rows(res)||[];window.__usersList=list;var st=(res&&res.authSettings)||{registrationEnabled:false,welcomeCredits:0};
  var html=pageHead('用户管理','多账号体系：超级管理员 > 普通管理员 > 普通用户；系统积分按上游实际扣费 1:1 扣减；可单独设置是否允许 Web 登录。','<button class="btn primary" data-action="new-user">'+icon('plus')+'创建用户</button>');
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>注册设置</h3><p>自助注册开关与欢迎积分（管理员账号使用系统环境变量登录）</p></div><form id="auth-settings-form" class="row-actions" style="gap:10px;align-items:center"><label class="check"><input type="checkbox" name="registrationEnabled" '+(st.registrationEnabled?'checked':'')+'><span>开放自助注册</span></label><label class="check"><span>欢迎积分</span><input name="welcomeCredits" type="number" min="0" step="1" value="'+esc(st.welcomeCredits||0)+'" style="width:90px;margin-left:6px"></label><button class="btn small-btn primary" type="submit">保存</button></form></div></section>';
  var rowsHtml=list.map(function(u){
    var canEdit=(state.role==='superadmin'||state.role==='admin')&&u.role!=='superadmin';
    return '<tr><td data-label="用户"><div class="cell-main">'+esc(u.name)+'</div><div class="cell-sub">'+esc(roleLabel(u.role))+(u.disabled?' · 已禁用':'')+(u.allowWebLogin===false?' · 禁止 Web 登录':'')+'</div></td>'
      +'<td data-label="积分">'+fmt(u.credits||0)+'</td>'
      +'<td data-label="累计充值">'+fmt(u.totalCredits||0)+'</td>'
      +'<td data-label="已用积分">'+fmt(u.usedCredits||0)+'</td>'
      +'<td data-label="最近登录">'+esc(u.lastLoginAt?dt(u.lastLoginAt):'—')+'</td>'
      +'<td data-label="操作"><div class="row-actions">'+(canEdit?'<button class="btn small-btn subtle" data-action="user-topup" data-id="'+esc(u.name)+'">充值</button><button class="btn small-btn subtle" data-action="user-edit" data-id="'+esc(u.name)+'">编辑</button>'+(u.name!==state.adminUser?'<button class="btn small-btn subtle" data-action="user-delete" data-id="'+esc(u.name)+'">删除</button>':''):'<span class="muted">无管理权限</span>')+'</div></td></tr>';
  }).join('');
  html+='<section class="card"><div class="card-head"><div><h3>全部用户</h3><p>共 '+fmt(list.length)+' 位用户</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>用户</th><th>剩余积分</th><th>累计充值</th><th>已用</th><th>最近登录</th><th>操作</th></tr></thead><tbody>'+(rowsHtml||'<tr><td colspan="6" class="muted">暂无用户</td></tr>')+'</tbody></table></div></section>';
  return html;
}

function renderAccountModelFreezePanel(data){
  var entries=Array.isArray(data&&data.entries)?data.entries:[];
  var lp=data&&data.lastProbe;
  var frozenTotal=entries.reduce(function(a,e){return a+(e.frozenCount||0)},0);
  var availTotal=entries.reduce(function(a,e){return a+(e.availableCount||0)},0);
  var rows=entries.filter(function(e){return e.frozenCount>0}).slice(0,80).map(function(e){
    var fr=(e.frozen||[]).map(function(f){return '<div class="cell-sub" title="'+esc(f.error||'')+'">'+esc(maskAccountLabel(f.account||f.accountIdText||f.accountId))+' · '+esc(f.reason||'')+' · 截至 '+esc(new Date(f.frozenUntil).toLocaleString('zh-CN'))+'</div>'}).join('');
    return '<tr><td data-label="模型"><div class="cell-main">'+esc(e.name)+'</div><div class="cell-sub mono">'+esc(e.id)+'</div></td><td data-label="平台">'+ptag(e.platformName||e.platform)+'</td><td data-label="状态"><span class="badge bad no-dot">暂时冻结 '+fmt(e.frozenCount)+'</span> <span class="badge ok no-dot">可用 '+fmt(e.availableCount)+'</span></td><td data-label="冻结账号">'+fr+'</td></tr>';
  }).join('');
  return '<section class="card" id="account-model-freeze" style="margin-bottom:16px"><div class="card-head"><div><h3>账号-模型可用性 <span class="badge '+(frozenTotal?'warn':'ok')+' no-dot">'+(frozenTotal?'有 '+fmt(frozenTotal)+' 个账号-模型冻结':'全部可用')+'</span></h3><p>按「账号-模型」粒度判断：可调用 '+(fmt(availTotal))+'、暂时冻结 '+(fmt(frozenTotal))+'；冻结只影响该账号的该模型，不影响同账号其它模型；积分耗尽时该账号非免费模型全部冻结、免费模型保留。'+(lp?' 最近巡检 '+esc(fullDt(lp.lastRunAt))+'（账号 '+fmt(lp.accounts||0)+'）':'')+'</p></div><div class="row-actions"><button class="btn small-btn subtle" data-action="probe-account-models">'+icon('shield')+'立即检测账号-模型</button></div></div>'
    +'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>模型</th><th>平台</th><th>可用/冻结</th><th>冻结账号（恢复时间）</th></tr></thead><tbody>'+(rows||'<tr><td colspan="4" class="muted">当前没有冻结的账号-模型。</td></tr>')+'</tbody></table></div></section>';
}
function renderModelCatalogPanel(catalog){
  var entries=Array.isArray(catalog.entries)?catalog.entries:[];
  var sum=catalog.summary||{total:entries.length,exposed:entries.filter(function(e){return e.exposed}).length,merged:entries.filter(function(e){return Object.keys(e.bindings||{}).length>1}).length};
  function toggleBtn(action,id,platform,on,hidden,title){
    if(hidden)return '<span class="badge no-dot" title="'+esc(title||'平台内置三档模式，不对外启用')+'">平台内部</span><div class="cell-sub">不对外启用</div>';
    return '<button type="button" class="btn small-btn'+(on?' primary':' subtle')+'" data-action="'+action+'" data-id="'+esc(id)+'"'+(platform?' data-platform="'+esc(platform)+'"':'')+' aria-pressed="'+(on?'true':'false')+'" title="点击切换为'+(on?'未启用':'已启用')+'">'+(on?'已启用':'未启用')+'</button>';
  }
  var rows=entries.map(function(e){
    var binds=Object.keys(e.bindings||{});
    var rot=e.rotation||{};
    var rt=e.runtime||{};
    var cooling=rt.cooldownUntil&&rt.cooldownUntil>Date.now();
    var promo=e.promo||{badges:[]};
    var badges=(promo.badges||[]).map(function(b){
      var col=b.label==='免费'?'badge ok no-dot':b.kind==='tier'?'badge info no-dot':(b.label==='限时免费'?'badge bad no-dot':'badge warn no-dot');
      return '<span class="'+col+'" title="'+esc(b.text||b.label)+'">'+esc(b.label)+'</span>';
    }).join(' ');
    var reasoning=e.reasoning;
    var effortTxt='';
    if(reasoning&&reasoning.supported){effortTxt='<div class="cell-sub" title="可用思考等级">思考 '+(reasoning.efforts||[]).map(function(x){return esc(x.label||x.id)}).join('/')+(reasoning.defaultEffort?' · 默认 '+esc(reasoning.defaultEffort):'')+(reasoning.allowOff?' · 可关闭':'')+'</div>';}
    var platCells=binds.map(function(p){
      var b=e.bindings[p]||{};
      var on=b.enabled!==false&&!e.hidden;
      return '<div class="plat-toggle" style="display:flex;align-items:center;gap:6px;margin-bottom:4px;flex-wrap:wrap">'+ptag(p)+toggleBtn('toggle-model-platform',e.id,p,on,e.hidden,'')+'</div>';
    }).join('')||'<span class="muted">—</span>';
    var mergedTag=binds.length>1?'<span class="badge info no-dot" style="margin-left:6px">合并</span>':'';
    var exposedBtn=toggleBtn('toggle-model-exposed',e.id,null,e.exposed===true&&!e.hidden,e.hidden,e.hiddenReason);
    var cn=e.customName||'';
    var nameEdit='<label class="cell-sub" style="display:flex;align-items:center;gap:4px;margin-top:4px" title="对外模型名称：留空使用默认名；填写后在模型列表与请求/响应中以此名称对外"><input type="text" data-custom-name-input data-id="'+esc(e.id)+'" value="'+esc(cn)+'" maxlength="80" placeholder="'+esc(e.id)+'" style="min-width:130px;max-width:190px;font-size:10.5px;padding:2px 6px;min-height:24px" aria-label="自定义模型名称"><button type="button" class="btn small-btn subtle" data-action="save-model-name" data-id="'+esc(e.id)+'" style="min-height:24px;padding:2px 7px;font-size:10px">保存</button></label>';
    var freeRate=(function(){var rs=binds.map(function(p){var b=e.bindings[p]||{};return Number(b.creditMultiplier)}).filter(function(x){return Number.isFinite(x)});return rs.length?Math.min.apply(null,rs)===0:false})();
    var dispName=String(cn||e.name||e.id);if(freeRate&&!/-free$/i.test(dispName))dispName+='-free';
    return '<tr data-model-row="'+esc(e.id)+'">'
      +'<td data-label="模型"><div class="cell-main">'+esc(dispName)+' '+badges+'</div><div class="cell-sub mono">'+esc(e.id)+'</div>'+nameEdit+effortTxt+'</td>'
      +'<td data-label="平台独立启用">'+platCells+mergedTag+'</td>'
      +'<td data-label="对外启用">'+exposedBtn+'</td>'
      +'<td data-label="费率">'+(function(){var rs=binds.map(function(p){var b=e.bindings[p]||{};return Number(b.creditMultiplier)}).filter(function(x){return Number.isFinite(x)});if(!rs.length)return '<span class="muted">—</span>';var min=Math.min.apply(null,rs);var eff=(promo&&promo.discountMultiplier!==undefined)?promo.discountMultiplier:min;return (min===0?'<span class="badge ok no-dot">免费 x0</span>':'<span class="mono">x'+min+'</span>')+(eff!==min?'<span class="badge ok no-dot" style="margin-left:6px" title="当前促销折后倍率">现 x'+eff+'</span>':'')+'<div class="cell-sub">'+(binds.length>1?binds.map(function(p){var b=e.bindings[p]||{};return p+':'+Number(b.creditMultiplier)}).join(' · '):'实时倍率')+'</div>'})()+'</td>'
      +'<td data-label="轮换策略"><select data-action="set-model-strategy" data-id="'+esc(e.id)+'" style="min-width:110px;min-height:30px;padding:4px 8px;font-size:11px">'+['inherit','priority','weighted','round-robin','least-recently-used'].map(function(v){return '<option value="'+v+'" '+(String(rot.strategy||'inherit')===v?'selected':'')+'>'+({inherit:'跟随全局',priority:'按平台顺序',weighted:'按权重', 'round-robin':'轮询', 'least-recently-used':'最久未用'})[v]+'</option>'}).join('')+'</select></td>'
      +'<td data-label="运行态">'+(cooling?'<span class="badge warn no-dot">冷却中</span>':'<span class="badge '+(rt.lastError?'bad no-dot':'ok no-dot')+'">'+(rt.lastError?'最近失败':'可用')+'</span>')+'<div class="cell-sub">请求 '+(rt.requestCount||0)+' · 失败 '+(rt.failureCount||0)+'</div></td>'
      +'</tr>';
  }).join('');
  var bp=sum.byPlatform||{};
  return '<section class="card model-catalog-card"><div class="card-head"><div><h3>平台模型目录</h3><p>WorkBuddy 与 Trae 各自独立启用模型：每个平台绑定可单独启用/停用（可同时启用、只启用其一或全部停用），整条模型另有独立的对外启用开关。每个模型可设置自定义对外名称，填写后模型列表、请求与响应均使用该名称；留空则使用原模型名。当前对外启用 <b>'+fmt(sum.exposed)+'</b> / '+fmt(sum.total)+'，合并模型 '+fmt(sum.merged)+' 个'+(bp.workbuddy?' · WorkBuddy 已启用 '+fmt(bp.workbuddy.enabled)+'/'+fmt(bp.workbuddy.total):'')+(bp.trae?' · Trae 已启用 '+fmt(bp.trae.enabled)+'/'+fmt(bp.trae.total):'')+'</p></div>'
    +'<div class="row-actions"><button class="btn small-btn subtle" data-action="rates-refresh">'+icon('refresh')+'刷新实时费率</button><button class="btn small-btn subtle" data-action="models-expose-all">全部暴露</button><button class="btn small-btn subtle" data-action="models-hide-all">全部收起</button><button class="btn small-btn subtle" data-action="models-reset-runtime">重置运行态</button></div></div>'
    +'<div class="table-wrap"><table class="table responsive-table model-catalog-table"><thead><tr><th>模型 / 对外名称</th><th>平台独立启用</th><th>对外启用</th><th>费率</th><th>轮换策略</th><th>运行态</th></tr></thead><tbody>'+(rows||'<tr><td colspan="6" class="muted">目录为空</td></tr>')+'</tbody></table></div></section>';
}
function renderLocalGatewayPanel(local){
  var configured=!!local.configured, ok=!!local.ok, models=Array.isArray(local.models)?local.models:[];
  var state=!configured?'<span class="badge no-dot">未启用</span>':(ok?'<span class="badge ok no-dot">已连通</span>':'<span class="badge bad no-dot">连通失败</span>');
  var body='';
  if(!configured){
    body='<p class="field-help" style="margin:0">这是<b>可选</b>的外部聚合上游：当已有 DSH 或其他 OpenAI 兼容网关时，可在服务端环境变量里填 <code>DSH_MODEL_GATEWAY_URL</code> 与 <code>DSH_MODEL_GATEWAY_KEY</code>（或 <code>DSH_MODEL_GATEWAY_KEY_FILE</code>），刷新容器后在这里拉取模型。没有配置也不影响正常使用——平台账号（WorkBuddy / Trae）的模型可直接由「平台模型目录」转发；也可以点「新增上游」接入任何外部 OpenAI 兼容服务。</p>';
  } else if(ok){
    body='<div class="local-gw-meta"><span>地址 <code>'+esc(local.url||'')+'</code></span><span>发现 <b>'+models.length+'</b> 个模型</span>'+(local.upstream?'<span>已注册上游 <b>'+esc(local.upstream.name||local.upstream.id)+'</b>（'+esc(local.upstream.status||'unknown')+'）</span>':'<span>尚未注册为本服务上游</span>')+'</div>'
      +'<div class="model-list">'+models.map(function(m){return '<span class="model-tag" title="'+esc(m)+'">'+esc(m)+'</span>'}).join('')+'</div>';
  } else {
    body='<p class="field-help" style="margin:0">已配置上游地址，但探测失败：<b class="danger-text">'+esc(local.error||'未知错误')+'</b>。请确认该地址的网络连通性与网关进程在线后重试。</p>';
  }
  return '<section class="card local-gateway-card"><div class="card-head"><div><h3>外部聚合网关（可选）<span style="margin-left:6px">'+state+'</span></h3><p>外部 OpenAI 兼容网关的模型清单；仅作为可选上游，不是本服务的必需依赖</p></div></div><div class="card-body">'+body+'</div></section>';
}
function upstreamsTable(list){
  if(!list||!list.length)return '<section class="card">'+empty('尚未配置模型上游','新增一个上游，即可进行连通测试并参与账号路由。','route')+'</section>';
  var rows=list.map(function(u){
    var models=Array.isArray(u.models)?u.models:[];
    var tags=models.slice(0,5).map(function(m){return '<span class="model-tag" title="'+esc(m)+'">'+esc(m)+'</span>'}).join('');
    if(models.length>5)tags+='<span class="model-tag">+'+(models.length-5)+'</span>';
    if(!models.length)tags='<span class="model-tag">未声明模型清单</span>';
    return '<tr>'
      +'<td data-label="名称"><div class="account-cell">'+glyph(u.type)+'<div style="min-width:0"><b class="cell-main ellipsis" title="'+esc(u.name)+'">'+esc(u.name||u.id)+'</b><div class="cell-sub mono" title="'+esc(u.baseUrl)+'">'+esc(u.baseUrl||'—')+'</div></div></div></td>'
      +'<td data-label="类型">'+ptag(u.type)+'</td>'
      +'<td data-label="路由">'+boolBadge(u.enabled,'启用','停用')+'<div class="cell-sub">优先级 '+esc(u.priority===undefined?'—':u.priority)+' · 权重 '+esc(u.weight===undefined?'—':u.weight)+'</div></td>'
      +'<td data-label="模型"><div class="model-list" style="margin-top:0">'+tags+'</div></td>'
      +'<td data-label="状态"><span class="badge '+(u.status==='healthy'?'ok':u.status==='unhealthy'?'bad':'')+' no-dot">'+(u.status==='healthy'?'健康':u.status==='unhealthy'?'异常':esc(u.status||'未知'))+'</span></td>'
      +'<td data-label="操作"><div class="row-actions" style="justify-content:flex-end;gap:6px"><button class="btn small-btn subtle" data-action="test-upstream" data-id="'+esc(u.id)+'">'+icon('bolt',12)+'测试</button><button class="icon-btn" data-action="edit-upstream" data-id="'+esc(u.id)+'" title="编辑上游" aria-label="编辑上游">'+icon('edit')+'</button><button class="icon-btn danger-text" data-action="delete-upstream" data-id="'+esc(u.id)+'" title="删除上游" aria-label="删除上游">'+icon('trash')+'</button></div></td>'
      +'</tr>';
  }).join('');
  return '<section class="card up-table-card"><div class="card-head"><div><h3>模型上游</h3><p>共 '+fmt(list.length)+' 个 · 外部 OpenAI 兼容网关与直连上游</p></div></div><div class="table-wrap"><table class="table responsive-table upstream-table"><thead><tr><th>名称</th><th>类型</th><th>路由</th><th>模型</th><th>状态</th><th style="text-align:right">操作</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
}

// ================= 供应商插件（可插拔）=================
async function renderProviders(){
  await loadProviders();
  var list=ALLPROVIDERS||[];
  var rows=list.map(function(pl){
    var caps=(pl.capabilities||[]).map(function(c){var m={credentials:'账号凭据',collectUsage:'用量采集',collectBalances:'余额采集',checkin:'签到',refresh:'续期',login:'授权登录',relay:'模型转发'};return '<span class="badge no-dot">'+(m[c]||c)+'</span>'}).join(' ');
    var status=pl.enabled===false?'<span class="badge bad no-dot">已停用</span>':'<span class="badge ok no-dot">已启用</span>';
    var origin=pl.builtin?'<span class="badge info no-dot">内置</span>':'<span class="badge warn no-dot">自定义</span>';
    var ops='<button class="btn small-btn" data-action="toggle-provider" data-id="'+esc(pl.id)+'" data-enabled="'+(pl.enabled===false?'1':'0')+'">'+icon('sync',12)+(pl.enabled===false?'启用':'停用')+'</button> '
      + (pl.builtin?'':'<button class="btn small-btn subtle" data-action="delete-provider" data-id="'+esc(pl.id)+'">'+icon('trash',12)+'删除</button>');
    return '<tr><td data-label="供应商"><div class="account-cell">'+glyph(pl.name)+'<div style="min-width:0"><b class="cell-main">'+esc(pl.name)+'</b><div class="cell-sub mono">'+esc(pl.id)+'</div></div></div></td>'
      +'<td data-label="来源">'+origin+'</td>'
      +'<td data-label="状态">'+status+'</td>'
      +'<td data-label="签到方式">'+esc(pl.checkinInfo||'不支持')+'</td>'
      +'<td data-label="能力">'+caps+'</td>'
      +'<td data-label="说明"><span class="cell-sub">'+esc((pl.ui&&pl.ui.loginHint)||'')+'</span></td>'
      +'<td data-label="操作"><div class="row-actions">'+ops+'</div></td></tr>';
  }).join('');
  var html=pageHead('供应商插件','接入哪些模型供应商由插件注册表决定；启用/停用/新增/删除均在此页完成，账号管理与添加账号会自动跟随。','<button class="btn primary" data-action="new-provider">'+icon('plus')+'新增供应商</button><button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新</button>');
  html+='<section class="card"><div class="card-head"><div><h3>已接入供应商</h3><p>内置插件可停用/启用；自定义插件可删除。停用后该平台不再出现在账号、添加账号、统计与转发中。</p></div></div><div class="card-body" style="padding:0"><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>供应商</th><th>来源</th><th>状态</th><th>签到方式</th><th>能力</th><th>说明</th><th>操作</th></tr></thead><tbody>'+(rows||'<tr><td colspan="7" class="muted">暂无供应商插件</td></tr>')+'</tbody></table></div></div></section>';
  return html;
}

async function renderModels(){var payload=await api('/api/platform/upstreams');cache.upstreams=rows(payload);var local={ok:false,configured:false,models:[],upstream:null};try{var lr=await api('/api/platform/model-gateway/local');local=Object.assign(local,lr||{})}catch(e){}var catalog={entries:[],summary:{total:0,exposed:0,merged:0,platforms:[]}};try{var cr=await api('/api/platform/models');catalog=cr||catalog}catch(e){};cache.catalog=catalog;var amf={entries:[],lastProbe:null};try{var afr=await api('/api/platform/account-models');amf=afr||amf}catch(e){};var autoModes={modes:[]};try{var am=await api('/api/platform/auto-modes');autoModes=am||autoModes}catch(e){};cache.autoModes=autoModes;var html=pageHead('模型与路由','平台完整模型目录（WorkBuddy + Trae）可合并暴露；下方同时管理直连上游与访问控制。','<button class="btn" data-action="sync-local-gateway">'+icon('sync')+'拉取外部网关模型</button><button class="btn primary" data-action="new-upstream">'+icon('plus')+'新增上游</button>');var webSearch={enabled:true,workbuddyAccounts:0,workbuddyReady:0,defaultLimit:10,defaultAgentic:false};try{var wsr=await api('/api/platform/web-search/status');webSearch=Object.assign(webSearch,wsr||{})}catch(e){}cache.webSearch=webSearch;html+=renderWebSearchPanel(webSearch);html+=renderAutoModesPanel(autoModes);html+=renderAccountModelFreezePanel(amf);html+=renderModelCatalogPanel(catalog);html+=renderLocalGatewayPanel(local);html+=upstreamsTable(cache.upstreams);return html}
function keysTable(list){
  if(!list||!list.length)return '<div class="card">'+empty('没有访问密钥','创建第一把虚拟密钥，为调用方提供受控的中继访问。','key')+'</div>';
  var rows=list.map(function(k){
    var scopes=Array.isArray(k.scopes)?k.scopes:[];
    return '<tr>'
      +'<td data-label="名称"><div class="account-cell">'+glyph('key')+'<div style="min-width:0"><b class="cell-main ellipsis" title="'+esc(k.name||k.id)+'">'+esc(k.name||k.id)+'</b><div class="cell-sub mono" title="'+esc(k.id)+'">'+esc(shortId(k.id))+'</div></div></div></td>'
      +'<td data-label="前缀"><code class="mono">'+esc(k.prefix||k.maskedKey||'—')+'</code></td>'
      +'<td data-label="所属用户"><span class="cell-sub">'+esc(k.owner||'管理员自用')+'</span></td>'
      +'<td data-label="权限"><div class="model-list" style="margin-top:0">'+(scopes.length?scopes.map(function(x){return '<span class="model-tag">'+esc(x)+'</span>'}).join(''):'<span class="muted">—</span>')+'</div></td>'
      +'<td data-label="速率"><span class="mono">'+(k.rateLimit===undefined||k.rateLimit===null||Number(k.rateLimit)===0?'不限':esc(k.rateLimit)+'/min')+'</span></td>'
      +'<td data-label="预算"><span class="mono">'+(k.budgetTokens===undefined||k.budgetTokens===null||Number(k.budgetTokens)===0?'不限':fmt(k.budgetTokens))+'</span></td>'
      +'<td data-label="状态">'+(k.revokedAt?'<span class="badge bad no-dot">已冻结</span>':boolBadge(k.enabled!==false,'可用','停用'))+'</td>'
      +'<td data-label="创建时间"><span class="mono muted">'+esc(dt(k.createdAtMs||k.createdAt))+'</span></td>'
      +'<td data-label="操作"><div class="row-actions" style="justify-content:flex-end;gap:6px">'+(k.revokedAt
        ?'<button class="btn small-btn primary" data-action="restore-key" data-id="'+esc(k.id)+'">'+icon('refresh',12)+'恢复</button>'
        :'<button class="btn small-btn danger" data-action="delete-key" data-id="'+esc(k.id)+'">'+icon('trash',12)+'冻结</button>')+'<button class="btn small-btn subtle" data-action="purge-key" data-id="'+esc(k.id)+'">删除</button></div></td>'
      +'</tr>';
  }).join('');
  return '<section class="card"><div class="card-head"><div><h3>虚拟密钥</h3><p>共 '+fmt(list.length)+' 把 · 仅用于 <code>/v1/*</code> 模型转发 · 明文只在创建时显示一次 · <b>冻结</b>=立即失效但保留记录，之后可随时<b>恢复</b>；<b>删除</b>=从列表永久移除、不可恢复</p></div></div><div class="table-wrap"><table class="table responsive-table key-table"><thead><tr><th>名称</th><th>前缀</th><th>权限</th><th>速率</th><th>预算</th><th>状态</th><th>创建时间</th><th style="text-align:right">操作</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
}
async function renderKeys(){var payload=await api('/api/platform/virtual-keys');var list=rows(payload);var html=pageHead('访问密钥','虚拟密钥仅用于 relay 中继；明文只会在创建时显示一次。','<button class="btn primary" data-action="new-key">'+icon('plus')+'创建密钥</button>');html+=keysTable(list);
  var mcpRes=await api('/api/keys');var mcpList=rows(mcpRes);state.mcpKeys=mcpList;
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>MCP 客户端 API Key</h3><p>用于 DSH / MCP 客户端访问查询与凭据接口，与网关虚拟 Key 分开管理 · <b>冻结</b>=立即失效但保留记录，可随时<b>恢复</b>；<b>删除</b>=永久移除</p></div><button class="btn primary small-btn" data-action="mcp-key-new">'+icon('plus',14)+'新建 MCP Key</button></div><div class="card-body" style="padding:0">'+mcpKeysTable(mcpList)+'</div></section>';
  return html}
async function renderUsage(){var results=await Promise.allSettled([api('/api/platform/gateway/requests'),api('/api/platform/audit'),api('/api/poll/history'),api('/api/credentials')]);if(results[0].status==='rejected'&&results[1].status==='rejected')throw results[0].reason;var requests=results[0].status==='fulfilled'?rows(results[0].value):[];var audits=results[1].status==='fulfilled'?rows(results[1].value):[];results.forEach(function(r,i){if(r.status==='rejected')toast(i===0?'请求记录未加载':'审计日志未加载',r.reason.message,'warn')});var html=pageHead('请求与审计','网关请求记录、轮询历史、凭据状态与操作审计。','<button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新记录</button>');html+='<section class="usage-grid"><article class="card"><div class="card-head"><div><h3>网关请求</h3><p>'+requests.length+' 条最近返回记录</p></div><span class="badge info no-dot">24H TRAFFIC</span></div>'+requestRows(requests,100)+'</article><article class="card"><div class="card-head"><div><h3>操作审计</h3><p>管理动作与系统事件</p></div></div>'+(audits.length?'<div class="audit-list">'+audits.map(function(a){var detail=a.detail!==undefined?a.detail:a.metadata!==undefined?a.metadata:a.data;var text=typeof detail==='string'?detail:detail===undefined?'':JSON.stringify(detail,null,2);return '<div class="audit-item"><div class="mono muted">'+esc(fullDt(a.ts||a.at||a.time||a.createdAtMs||a.timestamp))+'</div><div><div class="audit-action">'+esc(a.action||a.type||a.event||'系统事件')+'</div><div class="cell-sub">'+esc(a.actor||a.user||a.operator||'')+'</div></div><div class="audit-detail mono">'+esc(text||a.message||'—')+'</div></div>'}).join('')+'</div>':empty('暂无审计事件','关键配置与系统操作发生后，会在这里留下记录。','audit'))+'</article></section>';
  var polls=results[2].status==='fulfilled'?rows(results[2].value):[];var credList=results[3].status==='fulfilled'?rows(results[3].value):[];
  var pollRows=polls.slice(0,20).map(function(x){return '<tr><td data-label="开始" class="mono muted">'+esc(fullDt(x.started_at))+'</td><td data-label="耗时" class="num">'+fmt(Math.round(n(x.elapsed_ms)/100)/10)+' s</td><td data-label="Trae" class="num">'+fmt(x.trae_rows)+'</td><td data-label="WorkBuddy" class="num">'+fmt(x.wb_rows)+'</td><td data-label="余额" class="num">'+fmt(x.balance_rows)+'</td></tr>'}).join('');
  html+='<section class="usage-grid" style="margin-top:16px"><article class="card"><div class="card-head"><div><h3>轮询历史</h3><p>最近 '+Math.min(20,polls.length)+' 轮采集</p></div></div>'+(pollRows?'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>开始</th><th>耗时</th><th>Trae</th><th>WorkBuddy</th><th>余额</th></tr></thead><tbody>'+pollRows+'</tbody></table></div>':empty('暂无轮询记录','','sync'))+'</article></section>';
  var credRows=credList.map(function(c){return '<tr><td data-label="平台">'+ptag(c.platform)+'</td><td data-label="账号"><div class="cell-main">'+esc(c.account||c.accountId||'—')+'</div></td><td data-label="凭据" class="mono">'+esc(c.masked||'')+'</td><td data-label="到期">'+esc(dt(c.expiresAtMs))+'</td></tr>'}).join('');
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>凭据状态</h3><p>脱敏展示，到期前自动续期</p></div></div><div class="card-body" style="padding:0">'+(credRows?'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>平台</th><th>账号</th><th>凭据</th><th>到期</th></tr></thead><tbody>'+credRows+'</tbody></table></div>':empty('暂无凭据','','device'))+'</div></section>';
  return html}

async function renderPluginManager(){
  var d=await api('/api/plugins');
  var list=(d&&d.plugins)||[];var slots=(d&&d.slots)||[];var errs=(d&&d.errors)||{};
  var rows=list.map(function(p){
    var enabled=p.enabled!==false;
    return '<tr data-label="'+esc(p.id)+'"><td data-label="插件"><div class="cell-main">'+esc(p.name||p.id)+'</div><div class="cell-sub mono">'+esc(p.id)+' · v'+esc(p.version||'-')+'</div></td>'
      +'<td data-label="能力">'+esc((p.capabilities||[]).join(', ')||'—')+'</td>'
      +'<td data-label="路由">'+fmt((p.routes||[]).length)+'</td>'
      +'<td data-label="来源">'+(p.builtin?'<span class="badge no-dot">内置只读</span>':'<span class="badge info no-dot">已安装</span>')+'</td>'
      +'<td data-label="状态">'+boolBadge(enabled,'已启用','已停用')+(errs[p.id]?'<div class="cell-sub" style="color:var(--red)">'+esc(errs[p.id])+'</div>':'')+'</td>'
      +'<td data-label="操作"><div class="row-actions"><button class="btn small-btn subtle" data-action="plugin-toggle" data-id="'+esc(p.id)+'" data-flag="'+(enabled?'0':'1')+'">'+(enabled?'停用':'启用')+'</button>'
      +(!p.builtin?'<button class="btn small-btn danger" data-action="plugin-uninstall" data-id="'+esc(p.id)+'">卸载</button>':'')+'</div></td></tr>';
  }).join('');
  var html=pageHead('插件管理','按 DSH Cordis 风格管理后端插件与前端 UI 模块：安装、启停、卸载与持久化配置。','<button class="btn primary" data-action="plugin-install">'+icon('plus')+'安装插件</button>');
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>插件列表</h3><p>共 '+fmt(list.length)+' 个插件 · '+Object.keys(errs||{}).length+' 个加载错误</p></div><button class="btn small-btn" data-action="plugin-reload">'+icon('refresh')+'重载插件</button></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>插件</th><th>能力</th><th>路由</th><th>来源</th><th>状态</th><th>操作</th></tr></thead><tbody>'+(rows||'<tr><td colspan="6" class="muted">暂无插件</td></tr>')+'</tbody></table></div></section>';
  html+='<section class="card"><div class="card-head"><div><h3>前端 Slot 扩展点</h3><p>UI 插件可通过 slots 导出挂载到这些位置</p></div></div><div class="card-body"><div class="model-list">'+(slots.map(function(s){return '<span class="model-tag">'+esc(s.name)+' · '+esc(s.description||'')+'</span>'}).join('')||'<span class="muted">无</span>')+'</div></div></section>';
  return html;
}

async function renderSecurity(){
  var st=await api('/api/security/status');
  var loc=await api('/api/security/i18n?lang=zh');
  var html=pageHead('安全与扩展','按 new-api 规范实现的认证安全、计费结算、RBAC、任务插件、国际化与多数据库控制面。','<button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新</button>');
  html+='<section class="kpi-grid" style="margin-bottom:16px">'
    +'<article class="card kpi"><div class="kpi-top"><span>缓存模式</span></div><div class="kpi-value" style="font-size:20px">'+esc(st.cacheMode||'memory')+'</div><div class="kpi-foot">Redis 多节点 / 内存降级</div></article>'
    +'<article class="card kpi"><div class="kpi-top"><span>数据库驱动</span></div><div class="kpi-value" style="font-size:20px">'+esc(st.dbDriver||'mysql')+'</div><div class="kpi-foot">SQLite / MySQL / PostgreSQL 兼容层</div></article>'
    +'<article class="card kpi"><div class="kpi-top"><span>RBAC 规则</span></div><div class="kpi-value">'+fmt((st.rbacRules||[]).length)+'</div><div class="kpi-foot">subject · resource · action</div></article>'
    +'<article class="card kpi"><div class="kpi-top"><span>任务插件</span></div><div class="kpi-value">'+fmt((st.taskPlugins||[]).length)+'</div><div class="kpi-foot">'+fmt((loc.locales||[]).length)+' 种语言</div></article></section>';
  var srows=(st.sessions||[]).slice(0,20).map(function(x){return '<tr><td data-label="SID">'+esc(String(x.sid||'').slice(0,12))+'</td><td data-label="用户">'+esc(x.user)+'</td><td data-label="方式">'+esc(x.login_method||'')+'</td><td data-label="IP">'+esc(x.ip||'')+'</td><td data-label="到期">'+esc(dt(x.expires_at))+'</td><td data-label="状态">'+(x.revoked?'<span class="badge bad no-dot">已撤销</span>':'<span class="badge ok no-dot">有效</span>')+'</td></tr>'}).join('');
  var rrows=(st.reservations||[]).slice(0,20).map(function(x){return '<tr><td data-label="ID">'+esc(String(x.id||'').slice(0,10))+'</td><td data-label="账号">'+esc(x.owner||'')+'</td><td data-label="模型">'+esc(x.model||'')+'</td><td data-label="预扣">'+fmt(x.reserved)+'</td><td data-label="结算">'+fmt(x.settled)+'</td><td data-label="状态">'+esc(x.status||'')+'</td></tr>'}).join('');
  var prows=(st.taskPlugins||[]).map(function(p){return '<tr><td data-label="Key">'+esc(p.key)+'</td><td data-label="名称">'+esc(p.name)+'</td><td data-label="模型">'+esc((p.models||[]).join(', '))+'</td><td data-label="路由">'+fmt((p.routes||[]).length)+'</td></tr>'}).join('');
  var rbrows=(st.rbacRules||[]).map(function(r){return '<tr><td>'+esc(r.subject)+'</td><td>'+esc(r.resource)+'</td><td>'+esc(r.action)+'</td></tr>'}).join('');
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>登录会话控制面</h3><p>JWT 短效 Access Token + HttpOnly Refresh Cookie 轮换</p></div><div class="row-actions"><button class="btn small-btn" data-action="security-totp">'+icon('key',12)+'设置 TOTP</button><button class="btn small-btn" data-action="security-passkey">'+icon('shield',12)+'注册 Passkey</button><button class="btn small-btn" data-action="security-oauth">'+icon('route',12)+'OAuth PKCE</button></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>SID</th><th>用户</th><th>方式</th><th>IP</th><th>到期</th><th>状态</th></tr></thead><tbody>'+(srows||'<tr><td colspan="6" class="muted">暂无会话</td></tr>')+'</tbody></table></div></section>';
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>计费结算单（预扣费 / 结算 / 退款）</h3><p>按上游实际积分 1:1 结算</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>ID</th><th>账号</th><th>模型</th><th>预扣</th><th>结算</th><th>状态</th></tr></thead><tbody>'+(rrows||'<tr><td colspan="6" class="muted">暂无结算单</td></tr>')+'</tbody></table></div></section>';
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>RBAC 策略</h3><p>subject / resource / action</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>Subject</th><th>Resource</th><th>Action</th></tr></thead><tbody>'+rbrows+'</tbody></table></div></section>';
  html+='<section class="card"><div class="card-head"><div><h3>JavaScript 任务插件</h3><p>隔离 vm 上下文执行，usage 事实统一上界校验</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>Key</th><th>名称</th><th>模型</th><th>路由数</th></tr></thead><tbody>'+(prows||'<tr><td colspan="4" class="muted">暂无任务插件</td></tr>')+'</tbody></table></div></section>';
  return html;
}

async function renderSettings(){var s=await api('/api/platform/settings')||{};if(s.data&&typeof s.data==='object')s=s.data;var origins=Array.isArray(s.allowedOrigins)?s.allowedOrigins.join('\n'):(s.allowedOrigins||'');var html=pageHead('系统设置','调整全局自动化开关、默认网关与数据采集运维。','');html+='<form id="settings-form" class="settings-layout" novalidate><section class="card settings-section"><h3>平台偏好</h3><p>保存后立即提交至服务端，请核对公开地址和跨域来源。</p><div class="settings-group"><h4>自动化任务</h4><p class="field-help" style="margin-top:-8px">自动签到与自动续期开关已移至「账号管理 → 自动管理」；轮换规则在「轮换策略」页面；这里仅保留网关与路由相关设置。</p></div><div class="settings-group"><h4>联网搜索</h4><label class="check" style="margin-bottom:10px"><input type="checkbox" name="webSearchEnabled" '+(s.webSearchEnabled!==false?'checked':'')+'>启用独立联网搜索 API（/v1/search）</label><div class="field-help" style="margin-top:-6px;margin-bottom:10px">直接调用 WorkBuddy 搜索接口返回结果列表，不经过模型对话、不消耗模型 token；关闭后 /v1/search 返回 403 web_search_disabled。</div><div class="settings-inline" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;max-width:540px;margin-bottom:10px"><div class="field"><label for="ws-limit">默认返回条数（1-20）</label><input id="ws-limit" name="webSearchDefaultLimit" type="number" min="1" max="20" value="'+esc(String(s.webSearchDefaultLimit||10))+'"></div><div class="field"><label for="ws-agentic">默认搜索模式</label><select id="ws-agentic" name="webSearchDefaultAgentic"><option value="0" '+(s.webSearchDefaultAgentic!==true?'selected':'')+'>精简（仅结果列表，快）</option><option value="1" '+(s.webSearchDefaultAgentic===true?'selected':'')+'>综述（带引用总结，较慢）</option></select></div></div><div class="field-help" style="margin-top:-4px">调用方仍可在单次请求中用 <code>agentic:true/false</code>、<code>limit:1-20</code> 覆盖。</div></div><div class="settings-group"><h4>网关与路由</h4><label class="check" style="margin-bottom:14px"><input type="checkbox" name="gatewayEnabled" '+(s.gatewayEnabled?'checked':'')+'>启用统一模型网关</label><label class="check" style="margin-bottom:14px"><input type="checkbox" name="workbuddyDirectEnabled" '+(s.workbuddyDirectEnabled?'checked':'')+'>WorkBuddy 直连模式（按账号轮换，用账号自己的凭据直连平台调用免费模型）</label><div class="field-help" style="margin-top:-8px;margin-bottom:10px">开启后，WorkBuddy 平台的模型请求由本服务用各账号自己的 vault 凭据直连 WorkBuddy 官方接口，按「账号轮换逻辑」挑号，失败自动换下一个账号。</div><div class="field" style="max-width:320px;margin-bottom:10px"><label for="wb-direct-scope">直连范围</label><select id="wb-direct-scope" name="workbuddyDirectScope"><option value="free" '+(String(s.workbuddyDirectScope||'free')==='free'?'selected':'')+'>仅 0 倍率免费模型（推荐，不耗积分）</option><option value="all" '+(String(s.workbuddyDirectScope||'free')==='all'?'selected':'')+'>全部 WorkBuddy 模型（付费模型会消耗账号积分）</option></select></div><label class="check" style="margin-bottom:14px"><input type="checkbox" name="deepseekWebDirectEnabled" '+(s.deepseekWebDirectEnabled?'checked':'')+'>DeepSeek web端直连模式（按账号轮换，用 web 端登录态直连官方接口调用免费模型）</label><div class="field-help" style="margin-top:-8px;margin-bottom:10px">开启后，DeepSeek web端模型的请求由本服务用各账号的 userToken + 设备身份直连官方接口，按账号轮换挑号，失败自动换下一个账号。</div><div class="field" style="max-width:320px"><label for="web-up-timeout">Web 上游请求超时（毫秒）</label><input id="web-up-timeout" name="webUpstreamTimeoutMs" type="number" min="5000" max="300000" step="1000" value="'+esc(String(s.webUpstreamTimeoutMs||45000))+'"></div><div class="field"><label for="default-strategy">默认路由策略</label><input id="default-strategy" name="defaultStrategy" maxlength="80" value="'+esc(s.defaultStrategy||'')+'" placeholder="例如 priority / round-robin"></div></div><div class="settings-group"><h4>服务地址（当前仅内网）</h4><div class="field"><label for="public-url">服务地址</label><input id="public-url" name="publicBaseUrl" type="url" value="'+esc(s.publicBaseUrl||'')+'" placeholder="https://credit.example.com"></div><div class="field full"><label for="allowed-origins">允许的跨域来源</label><textarea id="allowed-origins" name="allowedOrigins" placeholder="https://console.example.com">'+esc(origins)+'</textarea><div class="field-help">每行一个来源，也支持英文逗号分隔；留空表示不额外开放。</div></div></div><div class="form-actions"><button type="submit" class="btn primary">'+icon('checkin')+'保存设置</button></div></section><aside class="settings-aside"><div class="card settings-note"><b>配置生效范围</b>这些选项作用于整个账号池与网关，不是单个账号的局部偏好。<ul><li>账号级开关请在账号池调整</li><li>上游路由请在模型与路由维护</li><li>历史用量数据与新版页面实时同步</li></ul></div><div class="card settings-note"><b>凭据维护</b><p>账号凭据在「账号管理」页添加、续期或删除；控制台只展示脱敏状态，不展示原始访问令牌。</p><a class="btn block" href="#/accounts">前往账号管理</a></div></aside></form>';
  var keyRes=await api('/api/keys');state.mcpKeys=rows(keyRes);
  html+='<section class="card settings-section" style="margin-top:16px"><h3>数据采集与运维</h3><p>积分采集、MCP 密钥与独立设备登录集中管理。</p>'
    +'<div class="settings-group"><h4>积分采集</h4><div class="row-actions" style="justify-content:flex-start"><button type="button" class="btn primary" data-action="poll-now">'+icon('sync')+'立即采集一次</button></div><div class="field-help">采集 Trae / WorkBuddy 两平台积分与余额，写入账本；可能需要数十秒。</div></div>'
    +'<div class="settings-group"><h4>MCP 客户端 API Key</h4><p class="field-help">用于 DSH / MCP 客户端访问查询与凭据接口，与网关虚拟密钥分开管理。</p><div class="row-actions" style="justify-content:flex-start;margin-bottom:10px"><button type="button" class="btn" data-action="mcp-key-new">'+icon('plus')+'新建 MCP Key</button></div>'+mcpKeysTable(state.mcpKeys||[])+'</div>'
    +'</section>';return html}

function openAccountRotationForm(){
  api('/api/platform/account-rotation').then(function(res){
    var st=(res&&res.state)||[];
    var rows=st.length?st.map(function(x){return '<tr><td><div class="mono" style="font-size:11px">'+esc(x.key||'')+'</div></td><td>'+esc(String(x.successCount||0))+'</td><td>'+esc(String(x.failureCount||0))+'</td><td>'+esc(String(x.consecutiveFailures||0))+'</td><td class="mono">'+(x.cooldownUntil&&x.cooldownUntil>Date.now()?esc(new Date(x.cooldownUntil).toLocaleString('zh-CN')):'—')+'</td></tr>'}).join(''):'<tr><td colspan="5" class="muted">还没有轮换记录：执行一次账号签到/刷新后产生。</td></tr>';
    modal({title:'账号轮换运行态',subtitle:'成功清零连续失败并解除冷却；失败达到阈值后按设置时间冷却，冷却中账号不再被选中。',wide:true,body:'<div class="modal-body"><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>账号键</th><th>成功</th><th>失败</th><th>连续失败</th><th>冷却截止</th></tr></thead><tbody>'+rows+'</tbody></table></div></div><div class="form-actions"><button type="button" class="btn subtle" data-modal-close>关闭</button></div>'});
  }).catch(function(e){toast('加载失败',e.message||String(e),'error')});
}

function openProviderForm(){
  var fields='<div class="form-grid">'
    +'<div class="field"><label for="pv-id">插件 ID <span class="req">*</span></label><input id="pv-id" name="id" required maxlength="32" pattern="[a-zA-Z0-9_-]+" placeholder="仅小写字母/数字/-/_，例如 myprovider"></div>'
    +'<div class="field"><label for="pv-name">显示名称 <span class="req">*</span></label><input id="pv-name" name="name" required maxlength="40" placeholder="例如 MyProvider"></div>'
    +'<div class="field"><label for="pv-color">主题色</label><input id="pv-color" name="color" type="text" maxlength="16" value="#8fb4ff" placeholder="#8fb4ff"></div>'
    +'<div class="field"><label for="pv-glyph">图标字母</label><input id="pv-glyph" name="glyph" type="text" maxlength="4" placeholder="留空取名称前两字"></div>'
    +'<div class="field full"><label for="pv-note">备注</label><input id="pv-note" name="note" maxlength="200" placeholder="说明该供应商的用途"></div>'
    +'</div><p class="field-help">新增后可在「账号管理 → 添加账号」中选择该供应商并手动导入 accessToken；未实现采集/签到/转发的插件，对应能力会自动留空（显示「不支持」）。</p>';
  formModal({title:'新增供应商插件',subtitle:'由插件注册表动态接入，无需修改代码或重启服务',fields:fields,submitLabel:'创建供应商',onSubmit:async function(form){
    var fd=new FormData(form);
    var body={id:String(fd.get('id')||'').trim(),name:String(fd.get('name')||'').trim(),color:String(fd.get('color')||'').trim()||undefined,glyph:String(fd.get('glyph')||'').trim()||undefined,note:String(fd.get('note')||'').trim()};
    await api('/api/platform/providers',{method:'POST',body:body});
    closeModal();toast('供应商已新增','已加入插件注册表，可在账号管理中导入该供应商账号。');await loadProviders();await loadView();
  }});
}

function openAccountForm(a){perform(null,function(){return api('/api/platform/upstreams').then(function(payload){cache.upstreams=rows(payload);var fields='<div class="form-grid"><div class="field full"><label>账号</label><input disabled value="'+esc(acctLabel(a)||a.id)+'" data-platform="'+esc(a.platform)+'"></div><div class="field"><label for="account-priority">路由优先级</label><input id="account-priority" name="priority" type="number" required min="0" max="100000" step="1" value="'+esc(n(a.priority))+'"></div><div class="field"><label for="account-weight">路由权重</label><input id="account-weight" name="weight" type="number" required min="0" max="100000" step="1" value="'+esc(n(a.weight,1))+'"></div><div class="field full"><label for="account-upstream">指定上游</label><select id="account-upstream" name="upstreamId"><option value="">跟随默认路由</option>'+cache.upstreams.map(function(u){return '<option value="'+esc(u.id)+'" '+(String(a.upstreamId)===String(u.id)?'selected':'')+'>'+esc(u.name||u.id)+'</option>'}).join('')+'</select></div><label class="check"><input type="checkbox" name="enabled" '+(a.enabled?'checked':'')+'>允许账号参与调度</label><label class="check"><input type="checkbox" name="checkinEnabled" '+((a.checkinEnabled!==undefined?a.checkinEnabled:a.checkin&&a.checkin.enabled)?'checked':'')+'>允许自动签到</label></div>';formModal({title:'编辑账号策略',subtitle:'仅更新调度与任务选项，不修改账号凭据。',fields:fields,onSubmit:async function(form){var fd=new FormData(form);var body={enabled:fd.has('enabled'),priority:Number(fd.get('priority')),weight:Number(fd.get('weight')),upstreamId:fd.get('upstreamId')||null,checkinEnabled:fd.has('checkinEnabled')};await api('/api/platform/accounts/'+pathId(a.id),{method:'PATCH',body:body});closeModal();toast('账号已更新','调度与签到策略已保存。');await loadView()}})})}).catch(function(){})}
function openDeviceForm(a){var d=a.device||{};var mode=d.mode||a.deviceMode||'derived';var fields='<div class="radio-cards"><div class="radio-card"><input id="mode-derived" type="radio" name="mode" value="derived" '+(mode!=='custom'?'checked':'')+'><label for="mode-derived"><b>派生设备</b><span>由服务端根据账号生成稳定设备身份</span></label></div><div class="radio-card"><input id="mode-custom" type="radio" name="mode" value="custom" '+(mode==='custom'?'checked':'')+'><label for="mode-custom"><b>自定义设备</b><span>明确指定机器与会话标识</span></label></div></div><div id="custom-device-fields"><div class="field"><label for="machine-id">Machine ID <span class="req">*</span></label><input id="machine-id" name="machineId" maxlength="256" value="'+esc(d.machineId||'')+'" placeholder="自定义机器标识"></div><div class="field"><label for="session-id">Session ID <span class="req">*</span></label><input id="session-id" name="sessionId" maxlength="256" value="'+esc(d.sessionId||'')+'" placeholder="自定义会话标识"></div></div>';var form=formModal({title:'配置设备身份',subtitle:acctLabel(a)+' · 修改身份可能触发平台重新验证。',fields:fields,submitLabel:'保存设备身份',onSubmit:async function(f){var fd=new FormData(f);var selected=fd.get('mode');var body={mode:selected};if(selected==='custom'){body.machineId=String(fd.get('machineId')||'').trim();body.sessionId=String(fd.get('sessionId')||'').trim();if(!body.machineId||!body.sessionId)throw new Error('自定义模式必须填写 Machine ID 和 Session ID')}await api('/api/platform/accounts/'+pathId(a.id)+'/device',{method:'POST',body:body});closeModal();toast('设备身份已更新','服务端已接受新的设备配置。');await loadView()}});function toggleDevice(){var custom=form.elements.mode.value==='custom';$('#custom-device-fields',form).style.display=custom?'block':'none';$('#machine-id',form).required=custom;$('#session-id',form).required=custom}$$('input[name=mode]',form).forEach(function(r){r.addEventListener('change',toggleDevice)});toggleDevice()}
function openUpstreamForm(u){var editing=!!u;u=u||{};var types=['openai','anthropic','ofm','omniroute'];var models=Array.isArray(u.models)?u.models.join('\n'):(u.models||'');var fields='<div class="form-grid"><div class="field"><label for="up-name">上游名称 <span class="req">*</span></label><input id="up-name" name="name" required maxlength="128" value="'+esc(u.name||'')+'" placeholder="例如：生产 OpenAI"></div><div class="field"><label for="up-type">接口类型 <span class="req">*</span></label><select id="up-type" name="type" required>'+types.map(function(t){return '<option value="'+t+'" '+((u.type||'openai')===t?'selected':'')+' style="color:'+pcolor(t)+'">'+esc(platform(t))+'</option>'}).join('')+'</select></div><div class="field full"><label for="up-url">Base URL <span class="req">*</span></label><input id="up-url" name="baseUrl" type="url" required maxlength="2048" value="'+esc(u.baseUrl||'')+'" placeholder="https://api.example.com/v1"></div><div class="field full"><label for="up-key">API Key'+(editing?'（留空则保持不变）':' <span class="req">*</span>')+'</label><input id="up-key" name="apiKey" type="password" autocomplete="off" '+(editing?'':'required')+' maxlength="4096" value="" placeholder="'+(editing?'不修改现有密钥':'输入上游 API Key')+'"></div><div class="field"><label for="up-priority">优先级</label><input id="up-priority" name="priority" type="number" min="0" max="100000" step="1" required value="'+esc(n(u.priority))+'"></div><div class="field"><label for="up-weight">权重</label><input id="up-weight" name="weight" type="number" min="0" max="100000" step="1" required value="'+esc(n(u.weight,1))+'"></div><div class="field full"><label for="up-models">模型清单</label><textarea id="up-models" name="models" placeholder="每行一个模型 ID，也支持逗号分隔">'+esc(models)+'</textarea></div><label class="check full"><input type="checkbox" name="enabled" '+(u.enabled!==false?'checked':'')+'>启用此上游参与调度</label></div>';formModal({title:editing?'编辑模型上游':'新增模型上游',subtitle:'密钥仅用于本次安全提交，界面不会回显已保存的上游密钥。',fields:fields,wide:true,submitLabel:editing?'保存上游':'创建上游',onSubmit:async function(form){var fd=new FormData(form);var url=String(fd.get('baseUrl')||'').trim();var parsed;try{parsed=new URL(url)}catch(e){throw new Error('Base URL 必须是完整合法的 URL')}if(!/^https?:$/.test(parsed.protocol))throw new Error('Base URL 仅支持 http 或 https');var body={name:String(fd.get('name')).trim(),type:String(fd.get('type')),baseUrl:url,enabled:fd.has('enabled'),priority:Number(fd.get('priority')),weight:Number(fd.get('weight')),models:String(fd.get('models')||'').split(/[\n,]/).map(function(x){return x.trim()}).filter(Boolean)};var key=String(fd.get('apiKey')||'').trim();if(key)body.apiKey=key;await api(editing?'/api/platform/upstreams/'+pathId(u.id):'/api/platform/upstreams',{method:editing?'PATCH':'POST',body:body});closeModal();toast(editing?'上游已更新':'上游已创建',body.name+' 已写入路由配置。');await loadView()}})}
function openKeyForm(){var fields='<div class="field"><label for="key-name">密钥名称 <span class="req">*</span></label><input id="key-name" name="name" required maxlength="128" placeholder="例如：生产环境中继"></div><div class="form-grid"><div class="field"><label for="key-owner">所属用户（可选）</label><input id="key-owner" name="owner" maxlength="64" placeholder="留空=管理员自用；填用户名则按该用户积分扣费"></div><div class="field"><label for="key-rate">速率限制（次/分钟）</label><input id="key-rate" name="rateLimit" type="number" min="1" max="10000000" step="1" placeholder="留空不限制"></div><div class="field"><label for="key-budget">Token 预算</label><input id="key-budget" name="budgetTokens" type="number" min="1" max="1000000000000" step="1" placeholder="留空不限制"></div></div><div class="field"><label>访问范围</label><input value="relay（模型中继）" disabled></div>';formModal({title:'创建访问密钥',subtitle:'密钥明文仅在创建成功后的弹窗中显示一次。',fields:fields,submitLabel:'创建并显示密钥',onSubmit:async function(form){var fd=new FormData(form);var body={name:String(fd.get('name')).trim(),scopes:['relay']};if(String(fd.get('owner')||'').trim())body.owner=String(fd.get('owner')).trim();if(fd.get('rateLimit'))body.rateLimit=Number(fd.get('rateLimit'));if(fd.get('budgetTokens'))body.budgetTokens=Number(fd.get('budgetTokens'));var result=await api('/api/platform/virtual-keys',{method:'POST',body:body});var plain=result&&(result.key||result.token||result.virtualKey||result.secret||(result.data&&(result.data.key||result.data.token||result.data.virtualKey||result.data.secret)));if(plain)showSecret(plain,body.name);else{closeModal();toast('密钥已创建','服务端未返回明文，因此界面不生成或推测密钥。','warn')}await loadView()}})}
function showSecret(secret,name){var body='<div class="modal-body"><div class="once-note">'+icon('warning')+'<span>请立即复制并安全保存。关闭此窗口后，无法再次从本控制台查看完整密钥。</span></div><div class="secret-box"><label>'+esc(name)+' · API KEY</label><div class="secret-line"><input id="created-secret" readonly value="'+esc(secret)+'" aria-label="新建密钥明文"><button class="btn primary" data-action="copy-secret">'+icon('copy')+'复制密钥</button></div></div><p class="small muted">访问范围：relay。请避免将密钥写入代码仓库、日志或公开文档。</p></div><div class="form-actions"><button class="btn primary" data-modal-close>我已安全保存</button></div>';modal({title:'密钥创建成功',subtitle:'这是一次性明文展示',body:body})}
async function actionFor(action,id,btn){
if(action==='plugin-toggle'){await perform(btn,async function(){var en=btn.getAttribute('data-flag')==='1';await api('/api/plugins/'+pathId(id)+'/'+(en?'enable':'disable'),{method:'POST',body:{}});toast(en?'插件已启用':'插件已停用','');await loadView()});return}
if(action==='plugin-uninstall'){confirmModal({title:'卸载插件',text:'确定卸载插件「'+id+'」吗？',confirmLabel:'确认卸载',danger:true,onConfirm:async function(){await api('/api/plugins/'+pathId(id),{method:'DELETE'});closeModal();toast('插件已卸载','');await loadView()}});return}
if(action==='plugin-reload'){await perform(btn,async function(){await api('/api/hot-reload/apply',{method:'POST',body:{}});toast('插件已重载','');await loadView()});return}
if(action==='plugin-install'){var fb='<div class="form-grid"><div class="field"><label>插件 ID</label><input id="pl-id" required placeholder="my-plugin"></div><div class="field full"><label>后端插件代码（ES Module）</label><textarea id="pl-code" rows="6" required placeholder="export const plugin = { id: \&quot;my-plugin\&quot;, ... };"></textarea></div><div class="field full"><label>前端 UI 模块（可选）</label><textarea id="pl-uicode" rows="4" placeholder="export function mount(root, ctx) {}"></textarea></div></div>';formModal({title:'安装插件',subtitle:'热安装，无需重启后端容器；配置将持久化到 data/plugins。',fields:fb,submitLabel:'安装',onSubmit:async function(form){var fd=new FormData(form);await api('/api/plugins',{method:'POST',body:{id:String(fd.get('id')||document.getElementById('pl-id').value).trim(),code:document.getElementById('pl-code').value,uiCode:document.getElementById('pl-uicode').value}});closeModal();toast('插件已安装','');await loadView()}});return}
if(action==='security-totp'){await perform(btn,async function(){var r=await api('/api/security/totp/setup',{method:'POST',body:{}});modal({title:'TOTP 双因素认证',body:'<div class="modal-body"><p>密钥：<code>'+esc(r.secret)+'</code></p><p>URI：<code>'+esc(r.uri)+'</code></p><p>当前验证码：<b>'+esc(r.code)+'</b></p><p>在验证器中添加后，输入 6 位码启用：</p><input id="totp-code" placeholder="6 位验证码" style="width:100%;padding:8px"></div><div class="form-actions"><button class="btn primary" id="totp-enable">启用 TOTP</button></div>'});var b=document.getElementById('totp-enable');if(b)b.addEventListener('click',async function(){var v=document.getElementById('totp-code').value;var rr=await api('/api/security/totp/enable',{method:'POST',body:{code:v}});toast('TOTP 已启用','');closeModal();await loadView()})});return}
if(action==='security-passkey'){await perform(btn,async function(){var r=await api('/api/security/passkey/challenge',{method:'POST',body:{}});toast('Passkey 挑战已生成',r.challenge.slice(0,12)+'…；请在支持 WebAuthn 的设备上完成注册。')});return}
if(action==='security-oauth'){await perform(btn,async function(){var r=await api('/api/security/oauth/start',{method:'POST',body:{}});toast('OAuth PKCE 已生成','state='+r.state+' · challenge='+String(r.codeChallenge).slice(0,16)+'…')});return}
if(action==='new-provider'){openProviderForm();return}
if(action==='toggle-provider'){var wp=(ALLPROVIDERS||[]).find(function(p){return String(p.id)===String(id)});var want=!(wp&&wp.enabled===false);await perform(btn,async function(){await api('/api/platform/providers/'+pathId(id),{method:'PATCH',body:{enabled:want}});toast(want?'已启用供应商':'已停用供应商',(wp&&wp.name||id)+' 已更新；账号与添加账号列表会自动跟随。');await loadProviders();await loadView()}).catch(function(){});return}
if(action==='delete-provider'){var dp=(ALLPROVIDERS||[]).find(function(p){return String(p.id)===String(id)});confirmModal({title:'删除供应商插件',text:'确定删除「'+((dp&&dp.name)||id)+'」吗？该供应商及其账号凭据将不再可用'+(dp&&dp.builtin?'（内置插件为停用处理）。':'，此操作不可恢复。'),confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/platform/providers/'+pathId(id),{method:'DELETE'});closeModal();toast('供应商已删除','已从插件注册表移除。');await loadProviders();await loadView()}});return}
if(action==='me-key-new'){var sel=prompt('密钥名称（例如：我的客户端）：','my-key');if(sel===null)return;await perform(btn,async function(){var r=await api('/api/me/keys',{method:'POST',body:{name:String(sel||'my-key').slice(0,60)}});var plain=r&&r.secret;if(plain){var body='<div class="modal-body"><div class="once-note">'+icon('warning')+'<span>请立即复制并安全保存。关闭此窗口后，无法再次查看完整密钥。</span></div><div class="secret-box"><label>我的网关密钥</label><div class="secret-line"><input id="created-secret" readonly value="'+esc(plain)+'" aria-label="新密钥明文"><button class="btn primary" data-action="copy-secret">'+icon('copy')+'复制密钥</button></div></div><p class="small muted">调用方式：Authorization: Bearer &lt;密钥&gt;，Base URL：'+esc(location.origin)+'/v1</p></div><div class="form-actions"><button class="btn primary" data-modal-close>我已安全保存</button></div>';modal({title:'密钥创建成功',subtitle:'一次性明文展示',body:body});await loadView()}else{toast('创建失败','响应缺少密钥明文','error')}}).catch(function(){});return}
if(action==='me-key-revoke'){await perform(btn,async function(){await api('/api/me/keys/'+pathId(id),{method:'DELETE'});toast('密钥已冻结','该密钥已失效，可随时恢复。');await loadView()}).catch(function(){});return}
if(action==='me-key-restore'){await perform(btn,async function(){await api('/api/me/keys/'+pathId(id)+'/restore',{method:'POST'});toast('密钥已恢复','该密钥已重新生效。');await loadView()}).catch(function(){});return}
if(action==='me-key-delete'){confirmModal({title:'删除密钥',text:'确定永久删除这把密钥吗？删除后无法恢复。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/me/keys/'+pathId(id)+'/permanent',{method:'DELETE'});closeModal();toast('密钥已删除','');await loadView()}});return}
if(action==='test-freeze-model'){var accId=id||btn.getAttribute('data-id');var mdl=btn.getAttribute('data-model');await perform(btn,async function(){var r=await api('/api/platform/account-model-freezes/test',{method:'POST',body:{accountId:accId,modelId:mdl},timeout:90000});toast(r.ok?'测试通过':'测试仍失败',(r.ok?'该账号该模型已恢复可用，已解冻。':('原因：'+(r.error||'仍不可用'))));await loadView()}).catch(function(){});return}
if(action==='unfreeze-account-model'){await perform(btn,async function(){await api('/api/platform/account-model-freezes/unfreeze',{method:'POST',body:{accountId:id,modelId:btn.getAttribute('data-model')}});toast('已解冻','该账号该模型已恢复为可调用。');await loadView()}).catch(function(){});return}
if(action==='new-user'){openUserModal(null);return}
if(action==='user-edit'){var uu=(window.__usersList||[]).find(function(u){return u.name===id})||{name:id,role:'user',credits:0};uu.__edit=true;openUserModal(uu);return}
if(action==='user-topup'){var tu=(window.__usersList||[]).find(function(u){return u.name===id})||{name:id,credits:0};var val=prompt('为 '+id+' 充值积分（当前 '+fmt(tu.credits||0)+'，输入增量，可为负）：','100');if(val===null)return;var delta=Number(val);if(!Number.isFinite(delta)||!delta)return;await perform(btn,async function(){await api('/api/users/'+pathId(id),{method:'PATCH',body:{addCredits:delta}});toast('积分已更新','已为 '+id+' 调整 '+fmt(delta)+' 积分。');await loadView()}).catch(function(){});return}
if(action==='user-delete'){confirmModal({title:'删除用户',text:'确定删除用户「'+id+'」吗？该用户将无法继续登录，其虚拟密钥也将失效。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/users/'+pathId(id),{method:'DELETE'});closeModal();toast('用户已删除','');await loadView()}});return}
if(action==='probe-account-models'){await perform(btn,async function(){var r=await api('/api/platform/accounts/model-probe',{method:'POST',body:{},timeout:240000});toast('账号-模型检测完成','巡检 '+fmt(r.checked||0)+' 个账号：冻结 '+fmt(r.frozen||0)+' 个账号-模型，恢复 '+fmt(r.recovered||0)+' 个。');await loadView()}).catch(function(){});return}
if(action==='probe-all-accounts'){await perform(btn,async function(){toast('正在检测','正在逐个调用平台只读接口验证凭据可用性（不消耗积分）…');var res=await api('/api/platform/accounts/probe',{method:'POST',body:{},timeout:180000});toast('检测完成','共 '+fmt(res.total||0)+' 个账号：可用 '+fmt(res.available||0)+' 个，不可用 '+fmt(res.unavailable||0)+' 个。');await loadView()}).catch(function(){});return}
if(action==='probe-account'){await perform(btn,async function(){var r=await api('/api/platform/accounts/probe',{method:'POST',body:{id:id},timeout:60000});toast(r.ok?'账号可用':'账号不可用',(r.account||'')+' · '+(r.ok?'凭据有效':'原因：'+(r.error||'未知')));await loadView()}).catch(function(){});return}
if(action==='reauthorize-account'){await openReauthorizeModal(id);return}
if(action==='sort-accounts'){var sk=btn.getAttribute('data-sort')||'account';if(state.accountSortKey===sk){state.accountSortDir=state.accountSortDir==='asc'?'desc':'asc'}else{state.accountSortKey=sk;state.accountSortDir='asc'}refreshAccountsTable();return}
if(action==='custom-strategy-new'){if(!cache.rotationFields||!cache.rotationFields.length){try{var rcs=await api('/api/platform/account-rotation');cache.rotationFields=rcs.priorityFields||[]}catch(e){}}openCustomStrategyModal(null);return}
if(action==='custom-strategy-edit'){var cs=(window.__customStrategies||[]).find(function(x){return String(x.id)===String(id)});if(!cs){try{var rcs2=await api('/api/platform/rotation-strategies');window.__customStrategies=rows(rcs2);cs=(window.__customStrategies||[]).find(function(x){return String(x.id)===String(id)})}catch(e){}}if(cs)openCustomStrategyModal(cs);return}
if(action==='custom-strategy-activate'){await perform(btn,async function(){await api('/api/platform/account-rotation',{method:'PATCH',body:{strategy:id}});toast('自定义策略已启用','全局轮换策略已切换为该自定义策略。');await loadView()}).catch(function(){});return}
if(action==='custom-strategy-delete'){confirmModal({title:'删除自定义策略',text:'确定删除该自定义策略吗？若正在使用，将自动回退为「多级优先级」。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/platform/rotation-strategies/'+pathId(id),{method:'DELETE'});closeModal();toast('自定义策略已删除','');await loadView()}});return}
if(action==='rotation-profile-new'){if(!cache.rotationFields||!cache.rotationFields.length){try{var rr=await api('/api/platform/account-rotation');cache.rotationFields=rr.priorityFields||[]}catch(e){}}openRotationProfileModal(null);return}
if(action==='rotation-profile-edit'){var rr2=cache.rotationFields||[];var prof=(window.__rotationProfiles||[]).find(function(p){return String(p.id)===String(id)});if(!prof){var r2=await api('/api/platform/account-rotation');window.__rotationProfiles=r2.profiles||[];prof=(window.__rotationProfiles||[]).find(function(p){return String(p.id)===String(id)})}if(prof)openRotationProfileModal(prof);return}
if(action==='rotation-profile-activate'){await perform(btn,async function(){await api('/api/platform/rotation-profiles/'+pathId(id)+'/activate',{method:'POST',body:{}});toast('策略方案已启用','该方案已应用到全局轮换设置。');await loadView()}).catch(function(){});return}
if(action==='rotation-profile-delete'){confirmModal({title:'删除策略方案',text:'确定删除该策略方案吗？若是当前启用方案，删除后回退到全局轮换设置。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/platform/rotation-profiles/'+pathId(id),{method:'DELETE'});closeModal();toast('方案已删除','');await loadView()}});return}
if(action==='rotation-add-level'){var target=btn.getAttribute('data-target')||'rotation-levels';var box=document.getElementById(target);if(!box)return;if(box.querySelectorAll('.pt-level-row').length>=8){toast('最多 8 级条件','','warn');return}var fields=cache.rotationFields||[];var holder=document.createElement('div');holder.innerHTML=priorityLevelRowHtml(fields,{field:'priority',direction:'asc'});box.appendChild(holder.firstElementChild);return}
if(action==='rotation-remove-level'){var row=btn.closest('.pt-level-row');var parent=row&&row.parentElement;if(parent&&parent.querySelectorAll('.pt-level-row').length<=1){toast('至少保留一级条件','','warn');return}if(row)row.remove();return}
if(action==='save-model-name'){var inp=document.querySelector('[data-custom-name-input][data-id="'+String(id).replace(/"/g,'\\"')+'"]');var val=inp?String(inp.value||'').trim():'';await perform(btn,async function(){await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{customName:val}});toast(val?'自定义模型名已保存':'已恢复原模型名',val?(val+' 将作为对外模型名'):(id+' 现在以原模型名对外'));await loadView()}).catch(function(){});return}if(action==='refresh-view'){await perform(btn,function(){return loadView({toast:true})}).catch(function(){});return}if(action==='web-search-toggle'){var cur=!!(cache.webSearch&&cache.webSearch.enabled);await perform(btn,async function(){await api('/api/platform/settings',{method:'PATCH',body:{webSearchEnabled:!cur}});toast(!cur?'联网搜索已开启':'联网搜索已关闭',!cur?'/v1/search 已可用。':'/v1/search 将返回 403 web_search_disabled。');await loadView()}).catch(function(){});return}if(action==='web-search-test'){var qEl=$('#web-search-test-input'),q=qEl?String(qEl.value||'').trim():'';var box=$('#web-search-test-result');if(!q){if(box)box.innerHTML='<span class="muted">请先输入搜索词。</span>';return}if(box)box.innerHTML='<span class="muted">正在搜索…</span>';await perform(btn,async function(){var r=await api('/api/platform/web-search/test',{method:'POST',body:{query:q}});renderWebSearchTestResult(box,r)}).catch(function(e){if(box)box.innerHTML='<span style="color:var(--red)">搜索失败：'+esc(e.message||String(e))+'</span>'});return}if(action==='analytics-range'){var rv=Number(btn.getAttribute('data-range'));refreshTrendRange(rv);return}if(action==='analytics-query'){var rr=btn.getAttribute('data-range');var nowMs=Date.now()+8*3600e3;var from=rr==='today'?new Date(nowMs).toISOString().slice(0,10):rr==='7d'?new Date(nowMs-6*86400000).toISOString().slice(0,10):'';var to=rr==='today'?from:rr==='7d'?new Date(nowMs).toISOString().slice(0,10):'';if(from){var fi=document.getElementById('aq-from');var ti=document.getElementById('aq-to');if(fi)fi.value=from;if(ti)ti.value=to}runAnalyticsQuery();return}if(action==='poll-now'){await perform(btn,async function(){var res=await api('/api/poll/now',{method:'POST',timeout:300000});toast('采集完成',res&&res.elapsed?'耗时 '+Math.round(res.elapsed/1000)+' 秒 · '+(res.rows||0)+' 行':'已触发');await loadView()}).catch(function(){});return}if(action==='mcp-key-new'){openMcpKeyForm();return}if(action==='mcp-key-revoke'){var ok=confirm('确定冻结该 MCP API Key？冻结后立即失效，但记录保留，可随时点「恢复」重新启用。');if(!ok)return;await perform(btn,async function(){await api('/api/keys/'+pathId(id),{method:'DELETE'});toast('API Key 已冻结','该密钥已立即失效，可随时恢复。');await loadView()}).catch(function(){});return}if(action==='mcp-key-restore'){await perform(btn,async function(){await api('/api/keys/'+pathId(id)+'/restore',{method:'POST'});toast('API Key 已恢复','该密钥已重新生效。');await loadView()}).catch(function(){});return}if(action==='mcp-key-delete'){confirmModal({title:'删除 MCP API Key',text:'确定永久删除该 MCP API Key 吗？删除后记录将从列表中移除，无法恢复。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/keys/'+pathId(id)+'/permanent',{method:'DELETE'});closeModal();toast('API Key 已删除','该密钥已从列表永久移除。');await loadView()}});return}if(action==='add-account'){openAddAccountModal();return}if(action==='delete-account'){var da=accountById(id);confirmModal({title:'删除账号',text:'确定删除「'+((da&&(da.account||da.accountId))||id)+'」吗？该账号凭据会从本服务凭据目录移除，无法恢复。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/platform/accounts/'+pathId(id),{method:'DELETE'});closeModal();toast('账号已删除','凭据已从本服务移除。');await loadView()}});return}if(action==='copy-text'){await copyText(btn.getAttribute('data-copy')||'',btn);return}if(action==='open-sidebar'){openSidebar();return}if(action==='close-sidebar'){closeSidebar();return}if(action==='logout'){try{await fetch(apiUrl('/api/auth/logout'),{method:'POST',credentials:'include'})}catch(e){}state.token='';localStorage.removeItem('credit_atlas_token');localStorage.removeItem('ctoken');showLogin();return}if(action==='copy-secret'){await copyText($('#created-secret').value,btn);return}if(action==='run-checkins'){await perform(btn,async function(){var result=await api('/api/platform/checkins/run',{method:'POST'});toast('签到任务已完成','服务端已返回本次执行结果。');await loadView();return result}).catch(function(){});return}if(action==='edit-account'){var a=accountById(id);if(a)openAccountForm(a);return}if(action==='device-account'){var da=accountById(id);if(da)openDeviceForm(da);return}if(action==='checkin-account'){await perform(btn,async function(){await api('/api/platform/accounts/'+pathId(id)+'/checkin',{method:'POST'});toast('账号签到完成','签到请求已成功执行。');await loadView()}).catch(function(){});return}if(action==='rotate-device'){var ra=accountById(id);if(!ra)return;confirmModal({title:'轮换设备身份',text:'确定轮换「'+(ra.account||ra.accountId||ra.id)+'」的设备标识吗？原会话可能失效，并可能要求重新验证。',confirmLabel:'确认轮换',onConfirm:async function(){await api('/api/platform/accounts/'+pathId(id)+'/device/rotate',{method:'POST'});closeModal();toast('设备身份已轮换','新的设备身份已生成并保存。');await loadView()}});return}if(action==='auto-mode-preview'){var am=cache.autoModes||{modes:[]};var bodyHtml='<div class="modal-body">'+(am.modes||[]).map(function(m){return '<h4 style="margin:0 0 6px;font-size:12px">'+esc(m.name)+' <code style="font-size:10px;color:var(--mint)">'+esc(m.id)+'</code></h4><p class="field-help" style="margin:0 0 8px">'+esc(m.description)+'</p><div class="model-list" style="margin-top:0">'+((m.candidates||[]).map(function(id){return '<span class="model-tag">'+esc(id)+'</span>'}).join('')||'<span class="muted">无候选</span>')+'</div><div style="height:14px"></div>'}).join('')+'</div><div class="form-actions"><button type="button" class="btn subtle" data-modal-close>关闭</button></div>';modal({title:'自动模式候选明细',subtitle:'候选只统计已暴露且平台绑定启用的模型',wide:true,body:bodyHtml});return}if(action==='collapse-help'){collapseHelpCard();return}if(action==='rates-refresh'){await perform(btn,async function(){var res=await api('/api/platform/rates/refresh',{method:'POST',timeout:90000});var parts=[];if(res.workbuddy)parts.push('WorkBuddy '+(res.workbuddy.ok?res.workbuddy.count+' 个倍率':'失败 '+res.workbuddy.error));if(res.trae)parts.push('Trae '+(res.trae.ok?res.trae.count+' 个倍率':'失败 '+res.trae.error));toast(res.ok?'费率已刷新':'费率刷新失败','更新 '+res.updated+' 条 · '+parts.join(' · '));await loadView()}).catch(function(){});return}if(action==='wb-direct-test'){await perform(btn,async function(){var res=await api('/api/platform/workbuddy/direct/test',{method:'POST',body:{},timeout:90000});var first=(res.results||[])[0];if(res.ok){toast('直连测试成功','模型 '+(res.modelId||'')+'：'+((res.results||[]).filter(function(r){return r.ok}).length)+' 个账号可用，示例回复「'+((first&&first.content)||'').slice(0,20)+'」')}else{toast('直连测试失败',(first&&first.error)||'请检查 WorkBuddy 账号凭据','error')}}).catch(function(){});return}if(action==='models-expose-all'){await perform(btn,async function(){await api('/api/platform/models/bulk',{method:'POST',body:{exposed:true}});toast('已全部暴露','模型目录中的全部模型现已对外提供。');await loadView()}).catch(function(){});return}if(action==='models-hide-all'){await perform(btn,async function(){await api('/api/platform/models/bulk',{method:'POST',body:{exposed:false}});toast('已全部收起','对外模型清单已清空；未暴露时不提供目录模式服务。');await loadView()}).catch(function(){});return}if(action==='models-reset-runtime'){await perform(btn,async function(){await api('/api/platform/models/runtime/reset',{method:'POST'});toast('已重置','模型运行时冷却与失败计数已清除。');await loadView()}).catch(function(){});return}if(action==='sync-local-gateway'){await perform(btn,async function(){var res=await api('/api/platform/model-gateway/local',{method:'POST',timeout:60000});if(res&&res.ok){toast('外部网关模型已接入','已注册为上游并同步 '+(res.models||[]).length+' 个模型。')}else{toast('接入失败',(res&&res.error)||'请检查外部网关配置','error')}await loadView()}).catch(function(){});return}if(action==='save-account-rotation'){openAccountRotationForm();return}if(action==='reset-account-rotation'){await perform(btn,async function(){await api('/api/platform/account-rotation/reset',{method:'POST'});toast('已重置','全部账号冷却与失败计数已清除。');await loadView()}).catch(function(){});return}if(action==='new-upstream'){openUpstreamForm();return}if(action==='edit-upstream'){var u=upstreamById(id);if(u)openUpstreamForm(u);return}if(action==='test-upstream'){await perform(btn,async function(){var result=await api('/api/platform/upstreams/'+pathId(id)+'/test',{method:'POST',body:{},timeout:45000});var msg=result&&(result.message||result.error);toast('连通测试完成',msg||'测试请求成功完成。',result&&result.success===false?'warn':'ok')}).catch(function(){});return}if(action==='delete-upstream'){var du=upstreamById(id);if(!du)return;confirmModal({title:'删除模型上游',text:'确定删除「'+(du.name||du.id)+'」吗？绑定该上游的账号可能无法继续路由。',confirmLabel:'删除上游',onConfirm:async function(){await api('/api/platform/upstreams/'+pathId(id),{method:'DELETE'});closeModal();toast('上游已删除','路由配置已更新。');await loadView()}});return}if(action==='new-key'){openKeyForm();return}if(action==='delete-key'){var list=rows(await api('/api/platform/virtual-keys'));var key=list.find(function(k){return String(k.id)===String(id)});confirmModal({title:'冻结访问密钥',text:'确定冻结「'+((key&&key.name)||id)+'」吗？冻结后该密钥立即失效、调用方将失去访问能力，但记录保留在列表中，可随时点「恢复」重新启用。',confirmLabel:'确认冻结',danger:true,onConfirm:async function(){await api('/api/platform/virtual-keys/'+pathId(id),{method:'DELETE'});closeModal();toast('密钥已冻结','该虚拟密钥已立即失效，可随时恢复。');await loadView()}});return}if(action==='restore-key'){await perform(btn,async function(){await api('/api/platform/virtual-keys/'+pathId(id)+'/restore',{method:'POST'});toast('密钥已恢复','该虚拟密钥已重新启用。');await loadView()}).catch(function(){});return}if(action==='purge-key'){confirmModal({title:'删除访问密钥',text:'确定删除该虚拟 Key 吗？记录将从列表中永久移除、无法恢复；若它仍在被使用，也会立即失效。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/platform/virtual-keys/'+pathId(id)+'/permanent',{method:'DELETE'});closeModal();toast('密钥已删除','该虚拟密钥已从列表永久移除。');await loadView()}});return}}
document.addEventListener('click',async function(e){var nav=e.target.closest('[data-nav]');if(nav){e.preventDefault();if(nav.dataset.nav==='help')collapseHelpCard();navigate(nav.dataset.nav);return}var el=e.target.closest('[data-action]');if(!el)return;e.preventDefault();try{await actionFor(el.dataset.action,el.dataset.id,el)}catch(err){toast('操作失败',err.message||String(err),'error')}});
// 搜索与平台筛选以「搜索」按钮点击为刷新信号：点击时读取输入值、重新拉取账号数据并把筛选结果写回表格
document.addEventListener('click',async function(e){
  var btn=e.target.closest&&e.target.closest('#account-search-btn');if(!btn)return;
  var inp=document.getElementById('account-search');var sel=document.getElementById('account-platform');
  state.accountQuery=inp?inp.value.trim():'';state.accountPlatform=sel?sel.value:'';
  try{await perform(btn,async function(){
    // renderAccounts 只返回 HTML 字符串，不写 DOM；它负责刷新 cache.accounts
    await renderAccounts();
    refreshAccountsTable();
    var key=document.getElementById('account-search');if(key)key.focus();
    toast('账号列表已筛选','按当前搜索词与平台重新加载。')
  })}catch(err){}
});
document.addEventListener('keydown',function(e){if(e.target.id==='account-search'&&e.key==='Enter'){var b=document.getElementById('account-search-btn');if(b)b.click()}});
// 平台下拉改值即筛选，不必再点「搜索」；搜索词仍以按钮为准
document.addEventListener('change',function(e){
  var sel=e.target&&e.target.id==='account-platform'?e.target:null;if(!sel)return;
  state.accountPlatform=sel.value;refreshAccountsTable();
});
document.addEventListener('change',async function(e){var el=e.target.closest('[data-action]');if(!el)return;var act=el.getAttribute('data-action'),id=el.getAttribute('data-id');if(act==='toggle-auto-checkin'){var want=el.checked;try{await perform(el,async function(){await api('/api/platform/settings',{method:'PATCH',body:{checkinEnabled:want,checkinOwnerAcknowledged:true}});toast(want?'自动签到已开启':'自动签到已关闭',want?'由本服务每日自动为已允许自动签到的账号签到。':'关闭后不再自动签到，手动签到不受影响。');await loadView()}).catch(function(){el.checked=!want})}catch(err){}return}if(act==='toggle-account-auto-checkin'){var wantAcc=el.checked;try{await perform(el,async function(){await api('/api/platform/accounts/'+pathId(id),{method:'PATCH',body:{checkinEnabled:wantAcc}});toast(wantAcc?'该账号自动签到已开启':'该账号自动签到已关闭','');await loadView()}).catch(function(){el.checked=!wantAcc})}catch(err){}return}if(act==='toggle-auto-mode'){var keyMap={'auto-free':'autoModeFreeEnabled','auto-speed':'autoModeSpeedEnabled','auto-performance':'autoModePerformanceEnabled'};var patch={};patch[keyMap[id]]=el.checked;try{await perform(el,async function(){await api('/api/platform/settings',{method:'PATCH',body:patch});toast('自动模式已'+(el.checked?'启用':'关闭'),id+' 已更新。');await loadView()}).catch(function(){el.checked=!el.checked})}catch(err){toast('操作失败',err.message||String(err),'error')}return}try{if(act==='toggle-model-exposed'){var wasPressed=el.getAttribute('aria-pressed')==='true';await perform(el,async function(){await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{exposed:!wasPressed}});var rowEl=el.closest('[data-model-row]');var anyPlat=rowEl&&Array.from(rowEl.querySelectorAll('[data-action="toggle-model-platform"]')).some(function(b){return b.getAttribute('aria-pressed')==='true'});toast(!wasPressed?'已启用模型':'已停用模型',(id)+' 对外状态已保存。'+(!wasPressed&&!anyPlat?' 注意：该模型当前没有启用的平台，仍不会对外提供。':''));await loadView()}).catch(function(){})}else if(act==='toggle-model-platform'){var plat=el.getAttribute('data-platform');var wasOn=el.getAttribute('aria-pressed')==='true';await perform(el,async function(){var body={};body[plat]={enabled:!wasOn};await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{bindings:body}});toast(!wasOn?'已启用平台':'已停用平台',plat+' · '+id);await loadView()}).catch(function(){})}else if(act==='set-model-strategy'){await perform(el,async function(){await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{rotation:{strategy:el.value}}});toast('轮换策略已更新',(id)+' → '+el.value);await loadView()}).catch(function(){})}}catch(err){toast('操作失败',err.message||String(err),'error')}});
document.addEventListener('keydown',function(e){if(e.key==='Escape'){if($('#modal-root').children.length)closeModal();else closeSidebar()}if(e.key==='Tab'&&$('#modal-root').children.length){var focusable=$$('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href]',$('#modal-root'));if(!focusable.length)return;var first=focusable[0],last=focusable[focusable.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}}});
var gr=$('#goto-register');if(gr)gr.addEventListener('click',function(e){e.preventDefault();openRegisterModal()});
function applyLoginResult(result,user){
  var token=result&&(result.token||(result.data&&result.data.token));
  if(!token)throw new Error('登录接口响应中缺少 token');
  state.token=token;localStorage.setItem('credit_atlas_token',token);
  state.adminUser=(result.user&&result.user.name)||result.adminUser||user;
  state.role=result.role||(result.user&&result.user.role)||'admin';
  localStorage.setItem('credit_atlas_role',state.role);
  showApp();loadProviders().then(function(){return loadUiPlugins()}).then(function(){return navigate(state.role==='admin'?'overview':'me')});
}
$('#login-form').addEventListener('submit',async function(e){
  e.preventDefault();var form=e.currentTarget;if(!form.reportValidity())return;
  var btn=form.querySelector('[type=submit]');var error=$('#login-error');error.textContent='';
  if(btn&&!setButtonBusy(btn,true))return;
  try{
    var fd=new FormData(form);var user=String(fd.get('user')||'').trim(),pass=String(fd.get('pass')||'');
    if(!user||!pass)throw new Error('请输入管理员账号和密码');
    var totpInput=form.querySelector('[name=totp]');var totp=totpInput?String(totpInput.value||'').trim():'';
    var result=await api('/api/login',{method:'POST',body:{user:user,pass:pass,totp:totp,remember:true}});
    applyLoginResult(result,user);
    form.reset();toast('登录成功','欢迎进入 Credit Atlas。')
  }catch(err){
    if(/TOTP/.test(err.message||'')){var tf=document.getElementById('totp-field');if(tf)tf.hidden=false}
    error.textContent=err.message||String(err)
  }finally{if(btn)setButtonBusy(btn,false)}
});
document.addEventListener('submit',async function(e){if(e.target.id==='analytics-query'){e.preventDefault();runAnalyticsQuery();return}if(e.target.id==='auth-settings-form'){e.preventDefault();var af2=e.target;var ab2=af2.querySelector('[type=submit]');try{await perform(ab2,async function(){await api('/api/auth/settings',{method:'PATCH',body:{registrationEnabled:af2.querySelector('[name=registrationEnabled]').checked,welcomeCredits:Number(af2.querySelector('[name=welcomeCredits]').value||0)}});toast('注册设置已保存','');await loadView()})}catch(err){}return}if(e.target.id==='rotation-form'){e.preventDefault();var rf=e.target;if(!rf.reportValidity())return;var rb=rf.querySelector('[type=submit]');try{await perform(rb,async function(){var fd=new FormData(rf);await api('/api/platform/account-rotation',{method:'PATCH',body:{strategy:String(fd.get('accountRotationStrategy')||'priority'),priorityLevels:collectPriorityLevels('rotation-levels'),cooldownMs:Number(fd.get('accountRotationCooldownMin')||0)*60000,failureThreshold:Number(fd.get('accountRotationFailureThreshold')||3),enabled:fd.has('accountRotationEnabled')}});toast('轮换规则已保存','新规则立即生效。');await loadView()})}catch(err){}return}if(e.target.id==='auto-manage-form'){e.preventDefault();var af=e.target;if(!af.reportValidity())return;var ab=af.querySelector('[type=submit]');try{await perform(ab,async function(){var fd=new FormData(af);var ack=fd.has('ownerAck');var body={checkinEnabled:fd.has('checkinEnabled'),refreshEnabled:fd.has('refreshEnabled'),checkinIntervalMs:Math.max(1,Number(fd.get('checkinIntervalMin')||5))*60000,refreshAheadMs:Math.max(1,Number(fd.get('refreshAheadMin')||10080))*60000,refreshIntervalMs:60000};if(ack){body.checkinOwnerAcknowledged=true;body.refreshOwnerAcknowledged=true}await api('/api/platform/settings',{method:'PATCH',body:body});toast('自动管理已保存','定时任务已按新配置生效。');await loadView()})}catch(err){}return}if(e.target.id!=='settings-form')return;e.preventDefault();var form=e.target;if(!form.reportValidity())return;var btn=form.querySelector('[type=submit]');try{await perform(btn,async function(){var fd=new FormData(form);var publicUrl=String(fd.get('publicBaseUrl')||'').trim();if(publicUrl){var parsed=new URL(publicUrl);if(!/^https?:$/.test(parsed.protocol))throw new Error('公开地址仅支持 http 或 https')}var body={gatewayEnabled:fd.has('gatewayEnabled'),publicBaseUrl:publicUrl,allowedOrigins:String(fd.get('allowedOrigins')||'').split(/[\n,]/).map(function(x){return x.trim()}).filter(Boolean),defaultStrategy:String(fd.get('defaultStrategy')||'').trim(),workbuddyDirectEnabled:fd.has('workbuddyDirectEnabled'),workbuddyDirectScope:String(fd.get('workbuddyDirectScope')||'free'),deepseekWebDirectEnabled:fd.has('deepseekWebDirectEnabled'),webUpstreamTimeoutMs:Number(fd.get('webUpstreamTimeoutMs')||45000),webSearchEnabled:fd.has('webSearchEnabled'),webSearchDefaultLimit:Number(fd.get('webSearchDefaultLimit')||10),webSearchDefaultAgentic:String(fd.get('webSearchDefaultAgentic')||'0')==='1'};if(form.querySelector('[name=checkinEnabled]')){body.checkinEnabled=fd.has('checkinEnabled');body.checkinOwnerAcknowledged=fd.has('checkinEnabled')}if(form.querySelector('[name=refreshEnabled]')){body.refreshEnabled=fd.has('refreshEnabled');body.refreshOwnerAcknowledged=fd.has('refreshEnabled')}if(form.querySelector('[name=checkinIntervalMin]'))body.checkinIntervalMs=Number(fd.get('checkinIntervalMin'))*60000;if(form.querySelector('[name=accountRotationEnabled]')){body.accountRotationEnabled=fd.has('accountRotationEnabled');body.accountRotationStrategy=String(fd.get('accountRotationStrategy')||'priority');body.accountRotationCooldownMs=Number(fd.get('accountRotationCooldownMin')||0)*60000;body.accountRotationFailureThreshold=Number(fd.get('accountRotationFailureThreshold')||3)}await api('/api/platform/settings',{method:'PATCH',body:body});toast('设置已保存','全局平台偏好已更新。');await loadView()})}catch(err){if(err instanceof TypeError)toast('设置校验失败','公开服务地址不是合法 URL。','error')}});
window.addEventListener('hashchange',function(){var view=location.hash.replace(/^#\//,'');if(view==='checkins'||view==='tasks'){location.replace(location.pathname+location.search+'#/accounts');return}if(state.role==='user'&&view!=='me')view='me';if(!views[view])view='overview';state.view=view;updateNav();loadView()});
hydrateIcons(document);var ls=document.getElementById('lang-select');if(ls){ls.value=I18N.lang;ls.addEventListener('change',function(){setLang(ls.value)})}if(I18N.lang!=='zh')loadI18n(I18N.lang);var initial=location.hash.replace(/^#\//,'');if(initial==='checkins'||initial==='tasks'){location.replace(location.pathname+location.search+'#/accounts');initial='accounts'}state.view=views[initial]?initial:(state.role==='admin'?'overview':'me');
// 自动登录：页面打开时先用 HttpOnly refresh cookie 静默换取新的 access token，
// 这样记住登录（15 天会话 / 30 天 refresh cookie）期间刷新页面不用重新输密码。
(async function(){
  try{
    var rf=await fetch(apiUrl('/api/auth/refresh'),{method:'POST',credentials:'include'});
    if(rf.ok){
      var rd=await rf.json().catch(function(){return null});
      if(rd&&rd.token){state.token=rd.token;localStorage.setItem('credit_atlas_token',rd.token)}
    }
  }catch(e){}
  if(state.token){showApp();updateNav();loadProviders().then(function(){return loadView()})}else showLogin();
})();
}
function openRegisterModal(){
  var fields='<div class="form-grid"><div class="field"><label for="reg-user">用户名</label><input id="reg-user" name="user" required maxlength="64" placeholder="登录用户名"></div><div class="field"><label for="reg-pass">密码</label><input id="reg-pass" name="pass" type="password" required minlength="8" maxlength="128" placeholder="8-128 位"></div></div><p class="field-help">注册需要管理员在「用户管理」中开启自助注册。注册后默认普通用户。</p>';
  formModal({title:'注册新用户',subtitle:'创建后使用用户名密码登录',fields:fields,submitLabel:'注册',onSubmit:async function(form){var fd=new FormData(form);var r=await api('/api/register',{method:'POST',body:{user:String(fd.get('user')).trim(),pass:String(fd.get('pass'))}});closeModal();toast('注册成功','请使用新账号登录。欢迎积分：'+fmt((r.user&&r.user.welcomeCredits)||0));}});
}
</script>
<script>window.__ATLAS_BOOT__=${boot};bootstrapCreditAtlas();</script>
</body>
</html>`;
}
