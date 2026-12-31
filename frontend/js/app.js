function bootstrapCreditAtlas(){

'use strict';
var boot=window.__ATLAS_BOOT__||{adminUser:'管理员'};
var views={overview:['运行总览','积分、签到、账号健康与模型网关在同一页。'],accounts:['账号管理','添加账号、续期、删除、启停、路由权重、自动管理与签到。'],rotation:['轮换策略','账号轮换规则、失败冷却阈值与轮换运行态。'],devices:['凭证与设备','设备身份与凭据到期状态，仅做设备管理。'],analytics:['用量分析','积分趋势、时段分布、消耗排行榜与维度查询。'],ledger:['余额与账本','各平台余额、折算能力、到期预警与流水明细。'],models:['模型与路由','配置模型上游，调节优先级与流量权重。'],providers:['供应商','查看各插件声明的模型供应商并启停；登记/删除仅用于手动凭据的自定义供应商。'],keys:['访问密钥','网关虚拟 Key 与 MCP 客户端 API Key。'],usage:['请求与审计','网关请求记录、轮询历史与操作审计。'],freezes:['限流冻结看板','查看账号-模型限流/冻结倒计时并实测是否恢复。'],settings:['系统设置','自动化开关、网关策略、轮换规则与服务信息。'],security:['安全与扩展','认证与数据库基础状态、扩展能力入口。'],pluginmgr:['插件管理','安装/启停/卸载用户插件、查看能力与路由、管理前端 Slot 扩展；内置插件只读。'],users:['用户管理','多账号管理：超级管理员/普通管理员/普通用户、Web 登录许可、积分与角色。'],apiusage:['API 用量','账号与 API Key 的连接、模型、token 与积分消耗总览。'],monitor:['实时监控','实时刷新：每分钟调用量、Token/积分消耗、在线账号与 Key、最新请求流。'],me:['我的账户','我的积分余额、我的网关密钥与用量统计。'],help:['使用手册','接入使用端、账号轮换、模型中转与故障排查。']};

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
function rows(payload){if(Array.isArray(payload))return payload;if(payload&&Array.isArray(payload.data))return payload.data;if(payload&&Array.isArray(payload.accounts))return payload.accounts;return []}
function n(v,fallback){var x=Number(v);return Number.isFinite(x)?x:(fallback===undefined?0:fallback)}
function fmt(v){return new Intl.NumberFormat('zh-CN').format(n(v))}
function pct(v){var x=n(v);if(x>=0&&x<=1)x*=100;return x.toFixed(x>=99.95||x===0?0:1)+'%'}
function asDate(v){if(!v)return new Date(NaN);return new Date(typeof v==='number'?v:(/^\d+$/.test(String(v))?Number(v):v))}
function dt(v){if(!v)return '—';var d=asDate(v);if(isNaN(d.getTime()))return String(v);return new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(d)}
function fullDt(v){if(!v)return '—';var d=asDate(v);if(isNaN(d.getTime()))return String(v);return new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(d)}
// 供应商展示元数据由服务端 /api/platform/providers 提供（插件注册表驱动），控制台零硬编码。
var PROVIDERS=[],ALLPROVIDERS=[];
async function loadProviders(){try{var r=await api('/api/platform/providers');ALLPROVIDERS=(r&&r.providers)||[];PROVIDERS=ALLPROVIDERS.filter(function(p){return p.enabled!==false})}catch(e){PROVIDERS=[];ALLPROVIDERS=[]}}
var EXTRA_PLATFORM_NAMES={qoder:'Qoder',codearts:'CodeArts',budou:'豆包',doubao:'豆包',lingxi:'WPS 灵犀',xiaohuanxiong:'小浣熊',teleagent:'天翼 AI',officeace:'OfficeAce',dumate:'DuMate',astudio:'AStudio',openai:'OpenAI',anthropic:'Anthropic',ofm:'OFM',omniroute:'OmniRoute','external-gateway':'外部聚合网关'};
var EXTRA_PCOLOR={openai:'#9b8cff',anthropic:'#f2996a',ofm:'#5fd0e0',omniroute:'#e58bd8',qoder:'#b79cff',codearts:'#62c7ff',doubao:'#ff9a8a',lingxi:'#8fe388',xiaohuanxiong:'#ffd166',teleagent:'#79d7ff',officeace:'#c6a8ff',dumate:'#ffb38a',astudio:'#8fd3ff'};
function providerOf(v){var k=String(v||'').toLowerCase();return PROVIDERS.find(function(p){return String(p.id).toLowerCase()===k||String(p.name||'').toLowerCase()===k})||null}
function accountSupportsCheckin(a){var pl=providerOf(a&&a.platform);return !!(pl&&(pl.capabilities||[]).indexOf('checkin')>=0)}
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
function acctPhone(a){if(!a)return '';return a.phone||a.displayPhone||a.credentialPhone||''}
// 带文字的手机号复制按钮：需要明确「这是手机号、点它复制」的场景
function phoneCopyTextBtn(a,label){var ph=acctPhone(a);if(!ph)return '';return '<button type="button" class="btn small-btn subtle phone-copy-text" data-action="copy-text" data-copy="'+esc(ph)+'" title="复制手机号 '+esc(ph)+'">'+icon('copy',13)+esc(label||'复制手机号')+'</button>'}
// 手机号信息行：左侧标签 + 号码 + 一键复制，供弹窗顶部这类需要确认账号的场景
function phoneRow(a,label){
  var ph=acctPhone(a);if(!ph)return '';
  return '<div class="phone-row"><span class="phone-row-label">'+esc(label||'手机号')+'</span>'
    +'<code class="phone-row-value">'+esc(ph)+'</code>'
    +phoneCopyTextBtn(a)+'</div>';
}
function healthBadge(a){var st=(a&&a.healthState)||'';if(st==='disabled'||(!a.enabled&&st===''))return '<span class="badge">已停用</span>';if(st==='cooldown'){var cu=Number(a.cooldownUntil||0);return '<span class="badge bad no-dot" title="'+(cu?('冷却至 '+esc(new Date(cu).toLocaleString('zh-CN'))):'冷却中')+'">冷却中</span>'}if(st==='expired')return '<span class="badge bad no-dot" title="凭据已过期">已过期</span>';if(st==='invalid')return '<span class="badge bad" title="'+esc(a.healthReason||a.lastProbeError||'')+'">异常</span>';if(st==='unprobed')return '<span class="badge warn no-dot">待检测</span>';if(st==='healthy')return '<span class="badge ok">健康</span>';if(!a.enabled)return '<span class="badge">已停用</span>';if(Number(a.cooldownUntil||0)>Date.now())return '<span class="badge bad no-dot" title="冷却至 '+esc(new Date(Number(a.cooldownUntil)).toLocaleString('zh-CN'))+'">冷却中</span>';if(a.healthy===true&&a.lastProbeAt)return '<span class="badge ok">健康</span>';if(a.healthy===false)return '<span class="badge bad">异常</span>';if(a.healthy===true&&!a.lastProbeAt)return '<span class="badge warn">待检测</span>';return '<span class="badge warn">'+esc(a.status||'待检测')+'</span>'}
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
function updateNav(){$$('[data-nav]').forEach(function(b){var active=b.dataset.nav===state.view;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')});var tt=$('#topbar-title');if(tt)tt.textContent=t(views[state.view][0]);if(window.BT_NAV){window.BT_NAV.renderSidebar(state.view);window.BT_NAV.renderTabs(state.view)}}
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
function confirmReauthorizeTyping(){
  // 重新授权前的二次确认：必须输入「确认」二字并点击「确定」按钮才会继续。
  return new Promise(function(resolve){
    var done=false;
    var finish=function(v){if(done)return;done=true;resolve(v)};
    var layer=modal({title:'重新授权 · 二次确认',subtitle:'请完成输入确认后再继续',
      body:'<div class="modal-body"><div class="confirm-icon">'+icon('warning')+'</div>'
        +'<p class="confirm-text">你正在对该账号执行「重新授权」：完成授权后将以新令牌覆盖原凭据并刷新到期时间。请输入 <b style="display:inline;margin:0;color:var(--text)">确认</b> 两个字，再点击「确定」按钮继续。</p>'
        +'<div class="field" style="margin-top:12px"><label for="reauth-confirm-text">请输入「确认」</label>'
        +'<input id="reauth-confirm-text" type="text" autocomplete="off" placeholder="请输入：确认" maxlength="16"></div></div>'
        +'<div class="form-actions"><button type="button" class="btn subtle" data-modal-close>取消</button>'
        +'<button type="button" id="reauth-confirm-submit" class="btn danger" disabled>确定</button></div>'});
    var inp=layer.querySelector('#reauth-confirm-text'),okBtn=layer.querySelector('#reauth-confirm-submit');
    var sync=function(){okBtn.disabled=(inp.value.trim()!=='确认')};
    inp.addEventListener('input',sync);sync();
    inp.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();if(!okBtn.disabled)okBtn.click()}});
    okBtn.addEventListener('click',function(){
      if(inp.value.trim()!=='确认'){toast('请输入「确认」二字','确认文字不匹配，不会继续。','warn');return}
      finish(true);closeModal();
    });
    var obs=new MutationObserver(function(){if(!document.body.contains(layer)){obs.disconnect();finish(false)}});
    obs.observe(document.getElementById('modal-root'),{childList:true});
  });
}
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
    +'<div class="pulse-meta"><span><b>'+fmt(healthy)+'</b> / '+fmt(total)+' 健康</span><span><b>'+fmt(a.enabled)+'</b> 已启用</span><span>今日签到成功 <b>'+fmt(c.successAccounts)+'</b> 个账号</span></div>'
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
    +'<article class="card kpi" style="--accent:var(--amber);--glow:rgba(242,199,107,.07)"><div class="kpi-top"><span>今日签到成功</span><i class="kpi-icon">'+icon('checkin')+'</i></div><div class="kpi-value">'+fmt(c.successAccounts)+'</div><div class="kpi-foot">共 '+fmt(c.today)+' 次请求 · <b>'+fmt(c.successAccounts)+'</b> 个账号今天签到成功过（含重复请求）· <b style="color:var(--red)">'+fmt(c.failedAccounts)+'</b> 个账号失败</div></article>'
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
  var autoAcc=cache.accounts.filter(function(a){return a.enabled!==false&&a.present!==false&&(a.checkinEnabled!==undefined?a.checkinEnabled:(a.checkin&&a.checkin.enabled)!==false)&&accountSupportsCheckin(a)}).length;
  var refreshable=cache.accounts.filter(function(a){return a.refreshable===true}).length;
  var running=s.checkinEnabled===true||s.refreshEnabled===true;
  return '<section class="card" id="account-auto-manage" style="margin-bottom:16px;border-color:rgba(110,168,255,.28)"><div class="card-head"><div><h3>自动管理 <span class="badge '+(running?'ok':'no-dot')+'">'+(running?'运行中':'未启用')+'</span></h3>'
    +'<p>由本服务定时执行「自动签到」与「自动续期」；启用前请停止其它同账号的签到 / 续期程序，并勾选下方确认，确保本服务是唯一写入者。</p></div></div>'
    +'<div class="card-body"><form id="auto-manage-form" class="form-grid" novalidate>'
    +'<div class="field"><label for="auto-checkin-interval">账号逐一签到间隔（分钟）</label><input id="auto-checkin-interval" name="checkinIntervalMin" type="number" min="1" max="10080" step="1" value="'+Math.round(n(s.checkinIntervalMs,5*60000)/60000)+'"></div>'
    +'<div class="field"><label for="auto-refresh-ahead">到期前自动续期（分钟）</label><input id="auto-refresh-ahead" name="refreshAheadMin" type="number" min="1" max="43200" step="1" value="'+Math.round(n(s.refreshAheadMs,7*86400000)/60000)+'"></div>'
    +'<label class="check"><input type="checkbox" name="checkinEnabled" '+(s.checkinEnabled?'checked':'')+'>启用自动签到（每间隔按设定分钟逐一签到一个待签账号，当天已签跳过）</label>'
    +'<label class="check"><input type="checkbox" name="refreshEnabled" '+(s.refreshEnabled?'checked':'')+'>启用自动续期（各账号按自身到期时间，在到期前设定分钟数自动续期）</label>'
    +'<label class="check"><input type="checkbox" name="probeAfterGrantEnabled" '+(s.probeAfterGrantEnabled!==false?'checked':'')+'>授权 / 导入成功后立即探活（关闭后：新号在第一次真实对话前不向上游发任何请求）</label>'
    +'<label class="check"><input type="checkbox" name="checkinAfterGrantEnabled" '+(s.checkinAfterGrantEnabled!==false?'checked':'')+'>授权 / 导入成功后立即签到（关闭后：新号不自动领取当日签到额度）</label>'
    +'<label class="check"><input type="checkbox" name="ownerAck" '+(ack?'checked':'')+'>确认本服务是这些账号唯一的签到 / 续期写入者（其它程序已停止）</label>'
    +'<div class="field-help" style="grid-column:1/-1;margin-top:-2px">当前参与自动签到的账号 <b id="auto-manage-acc">'+fmt(autoAcc)+'</b> 个（可在账号「编辑」里单独开关「允许自动签到」）；可自动续期的账号 <b id="auto-manage-refreshable">'+fmt(refreshable)+'</b> 个（凭据带 refreshToken）。</div>'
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
  // 今日积分口径唯一来源：overview.checkins。前端不再自己按签到历史重算——
  // 历史上同一账号可能因为重新授权换了 accountId 留下多条记录，前端各自归并的结果
  // 与后端必然不一致，页面就会出现两个不一样的「今日积分」。
  var ovCheckins={};try{var ovRaw=await api('/api/platform/overview');ovCheckins=(ovRaw&&ovRaw.checkins)||{}}catch(e){}
  var enabled=cache.accounts.filter(function(a){return a.enabled!==false}).length;
  var healthy=cache.accounts.filter(function(a){return a.accountHealthy===true}).length;
  var expiring=cache.accounts.filter(function(a){return a.expiringSoon===true||(a.expiresAtMs&&a.expiresAtMs>Date.now()&&a.expiresAtMs-Date.now()<=7*86400000)}).length;
  var h=pageHead('账号管理','添加账号、可用性检测、重新授权、续期、删除、启停、路由权重、自动管理与签到都在这一页管理。','<button class="btn primary" data-action="add-account">'+icon('plus')+'添加账号</button><button class="btn" data-action="probe-all-accounts">'+icon('shield')+'一键检测全部账号</button><button class="btn" data-action="run-checkins">'+icon('play')+'全部账号签到</button><button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新状态</button>');
  var cards='<article class="card kpi" style="--accent:var(--blue)"><div class="kpi-top"><span>账号总数</span><i class="kpi-icon">'+icon('accounts')+'</i></div><div class="kpi-value" id="kpi-account-total">'+fmt(cache.accounts.length)+'</div><div class="kpi-foot"><b id="kpi-account-enabled">'+fmt(enabled)+'</b> 个已启用</div></article>'
    +'<article class="card kpi" style="--accent:var(--mint)"><div class="kpi-top"><span>健康账号</span><i class="kpi-icon">'+icon('shield')+'</i></div><div class="kpi-value" id="kpi-account-healthy">'+fmt(healthy)+'</div><div class="kpi-foot">共 '+fmt(cache.accounts.length)+' 个账号</div></article>'
    +'<article class="card kpi" style="--accent:var(--amber)"><div class="kpi-top"><span>凭据到期</span><i class="kpi-icon">'+icon('clock')+'</i></div><div class="kpi-value" id="kpi-account-expiring">'+fmt(expiring)+'</div><div class="kpi-foot">7 日内到期（含已到期）</div></article>'
    +'<article class="card kpi" style="--accent:var(--violet)"><div class="kpi-top"><span>可续期账号</span><i class="kpi-icon">'+icon('refresh')+'</i></div><div class="kpi-value" id="kpi-account-refreshable">'+fmt(cache.accounts.filter(function(a){return a.refreshable===true}).length)+'</div><div class="kpi-foot">带 refreshToken 的账号；当前凭据无 refreshToken，需重新授权才能获得可续期凭据</div></article>';
  h+='<section class="kpi-grid" style="margin-bottom:16px">'+cards+'</section>';
  // 今日积分获取统计（总积分 + 各平台）——直接取后端归并后的结果
  var gainByPlat=ovCheckins.gainByPlatform||{};var gainTotal=n(ovCheckins.gainedToday);var gainAccounts=n(ovCheckins.claimedAccounts);
  var gainPlatHtml=Object.keys(gainByPlat).length?Object.keys(gainByPlat).sort(function(a,b){return gainByPlat[b]-gainByPlat[a]}).map(function(pf){return '<span class="badge info no-dot" style="margin-right:6px">'+esc(pf)+' +'+fmt(gainByPlat[pf])+'</span>'}).join(''):'<span class="muted">今日暂无成功领取的积分</span>';
  h+='<section class="card" id="today-gain-card" style="margin-bottom:16px"><div class="card-head"><div><h3>今日积分获取</h3><p>按账号去重后累加成功领取的积分（已签不重复计）</p></div></div><div class="card-body" style="display:flex;gap:18px;flex-wrap:wrap;align-items:center"><div><div class="kpi-value" style="font-size:26px;line-height:1.1">'+fmt(gainTotal)+'</div><div class="muted" style="font-size:12px">今日总获取积分 · 成功领取账号 '+fmt(gainAccounts)+' 个</div></div><div style="display:flex;gap:6px;flex-wrap:wrap">'+gainPlatHtml+'</div></div></section>';
  h+='<section class="card" style="margin-top:16px"><div class="toolbar"><div class="search">'+icon('search')+'<input id="account-search" value="'+esc(state.accountQuery)+'" placeholder="搜索账号、平台或 ID…" aria-label="搜索账号"></div><select id="account-platform" aria-label="按平台筛选"><option value="">全部平台</option>'+Array.from(new Set(PROVIDERS.map(function(p){return p.name}).concat(cache.accounts.map(function(a){return a.platform}).filter(Boolean)))).sort().map(function(p){return '<option value="'+esc(p)+'" '+(state.accountPlatform===p?'selected':'')+' style="color:'+pcolor(p)+'">'+esc(platform(p))+'</option>'}).join('')+'</select><button type="button" id="account-search-btn" class="btn primary small-btn" title="按当前搜索词与平台筛选并刷新数据">'+icon('search',14)+'搜索</button><span id="account-count" class="result-count">'+esc(accountCountText())+'</span></div><div id="accounts-table">'+accountsTable()+'</div></section>';
  h+=checkinSection(cache.accounts,checkinHistory,settings,ovCheckins);
  h+=autoManagePanel(settings);
  return h;
}
async function refreshCheckinRow(id){
  try{
    var payload=await api('/api/platform/accounts');
    var list=rows(payload);
    if(Array.isArray(list)){cache.accounts=list;state.accounts=list}
    var a=cache.accounts.find(function(x){return String(x.id)===String(id)||String(x.accountId)===String(id)});
    var tr=document.querySelector('tr[data-checkin-account="'+String(id).replace(/"/g,'\\"')+'"]');
    if(a&&tr){tr.outerHTML=checkinRowHtml(a)}
    return a||null;
  }catch(e){return null}
}
async function checkinOneAccount(btn,id){
  return perform(btn,async function(){
    var res=await api('/api/platform/accounts/'+pathId(id)+'/checkin',{method:'POST'});
    var list=(res&&res.results)||[];
    var item=list.find(function(x){return String(x.accountId)===String(id)})||list[0]||null;
    var ok=item&&item.ok===true;
    toast(ok?'签到完成':'签到失败',(item&&item.message)||(res&&res.error)||'签到请求已执行。',ok?'ok':'error');
    await refreshCheckinRow(id);
    return res;
  });
}
function checkinRowHtml(a){
    var last=a.checkin||{};
    var ck=ckLabel(last.lastStatus||'');var ckCls=ckKind(last.lastStatus||'');
    var at=dt(last.lastRunAt);
    var autoOn=a.checkinEnabled!==false&&(a.checkin?a.checkin.enabled!==false:true);
  var rowHtml='<tr data-checkin-account="'+esc(a.id)+'"><td data-label="账号"><div class="account-cell">'+glyph(a.platform)+'<div style="min-width:0"><div class="cell-main ellipsis" title="'+esc(acctLabel(a))+'">'+esc(acctLabel(a)||a.id)+'</div><div class="cell-sub">'+ptag(a.platform)+'</div></div></div></td>'
      +'<td data-label="启用">'+healthBadge(a)+'</td>'
      +'<td data-label="自动签到"><label class="check" style="min-height:26px"><input type="checkbox" data-action="toggle-account-auto-checkin" data-id="'+esc(a.id)+'" '+(autoOn?'checked':'')+'><span class="faint" style="font-size:10.5px">'+(autoOn?'已开启':'已关闭')+'</span></label></td>'
      +'<td data-label="最近签到"><div class="tdv"><div class="ck-line ck-'+ckCls+'"><i></i>'+esc(last.lastStatus?ck:'未签到')+'</div><span class="acct-sub">'+esc(at)+'</span></div></td>'
      +'<td data-label="操作"><div class="row-actions"><button class="btn small-btn acct-checkin" data-action="checkin-account" data-id="'+esc(a.id)+'" title="'+(function(){var pl=providerOf(a.platform);return (pl&&(pl.capabilities||[]).indexOf('checkin')>=0)?'立即签到':'该供应商不支持签到'})()+'" '+((function(){var pl=providerOf(a.platform);return (pl&&(pl.capabilities||[]).indexOf('checkin')>=0)?'':'disabled'})())+'>'+icon('checkin',13)+'签到</button></div></td></tr>';
  return rowHtml;
}

function checkinSection(accounts,history,settings,summary){
  history=Array.isArray(history)?history:[];
  settings=settings||{};
  // 积分与账号口径统一取 overview.checkins（后端已按当前账号池过滤、按账号归并），
  // 前端只保留「记录条数」这类纯展示量，不再自己重算积分。
  summary=summary||{};
  var cstDay=function(v){var t=Date.parse(v||'');if(!Number.isFinite(t))return '';return new Date(t+8*3600e3).toISOString().slice(0,10)};
  var today=new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
  var todayList=history.filter(function(x){return cstDay(x.finishedAt||x.startedAt)===today});
  // 只统计「成功领取积分」：ok=true 且 claim 成功（claimed/success），已经签过（already）不重复计为成功领取
  var claimOkStatus=function(st){var k=String(st||'').toLowerCase();return k==='claimed'||k==='success'||k==='ok'||k==='成功'||k==='成功领取'};
  var okTodayList=todayList.filter(function(x){return x.ok===true&&claimOkStatus(x.status)});
  var okToday=summary.claimed!==undefined?n(summary.claimed):okTodayList.length;
  var successAcc=summary.successAccounts!==undefined?n(summary.successAccounts):okAccountKeys;
  var gainedToday=n(summary.gainedToday);
  // 参与自动签到的账号数（分母）；未启用/停用的不算
  var autoCount=accounts.filter(function(a){return a.enabled!==false&&a.present!==false&&(a.checkinEnabled!==undefined?a.checkinEnabled:(a.checkin&&a.checkin.enabled)!==false)}).length;
  // 自动签到已成功的账号数（按账号去重）
  var okAccountKeys=summary.claimedAccounts!==undefined?n(summary.claimedAccounts):Object.keys((function(){var m={};okTodayList.forEach(function(x){m[(x.platform||'')+'|'+(x.accountId||x.account||'')]=1});return m})()).length;
  var todayCount=summary.today!==undefined?n(summary.today):todayList.length;
  // 当前参与自动签到的账号数：账号启用 + 账号级允许自动签到 + 账号存在
  var autoEnabled=settings.checkinEnabled!==false;
  var autoReady=accounts.filter(function(a){return a.enabled!==false&&a.present!==false&&(a.checkinEnabled!==undefined?a.checkinEnabled:(a.checkin&&a.checkin.enabled)!==false)&&accountSupportsCheckin(a)}).length;
  var html='<section class="card" id="account-checkin" style="margin-top:16px"><div class="card-head"><div><h3>签到</h3><p>平台签到执行与签到记录：今日已执行 '+fmt(todayCount)+' 次、成功 '+fmt(okToday)+' 条；支持逐账号签到，或点页面顶部「全部账号签到」批量执行。</p></div></div>';
  // KPI 卡片行
  html+='<div class="kpi-grid" style="margin-bottom:14px">'
    +'<article class="card kpi" style="--accent:var(--amber)"><div class="kpi-top"><span>今日获取积分</span><i class="kpi-icon">'+icon('bolt')+'</i></div><div class="kpi-value">'+fmt(gainedToday)+'</div><div class="kpi-foot">今日签到成功领取累计（已领取不重复累计）</div></article>'
    +'<article class="card kpi" style="--accent:var(--blue)"><div class="kpi-top"><span>今日成功领取积分账号</span><i class="kpi-icon">'+icon('checkin')+'</i></div><div class="kpi-value">'+fmt(okAccountKeys)+'</div><div class="kpi-foot">今天真的领到积分的账号数（去重）</div></article>'
    +'<article class="card kpi" style="--accent:var(--mint)"><div class="kpi-top"><span>今日已签到账号</span><i class="kpi-icon">'+icon('success')+'</i></div><div class="kpi-value">'+fmt(successAcc)+'</div><div class="kpi-foot">今天签到成功过的账号数，含平台回「已经领过了」的重复请求</div></article>'
    +'<article class="card kpi" style="--accent:var(--violet)"><div class="kpi-top"><span>参与自动签到</span><i class="kpi-icon">'+icon('accounts')+'</i></div><div class="kpi-value" id="kpi-checkin-autoready">'+fmt(autoReady)+'</div><div class="kpi-foot">已启用且允许自动签到的账号</div></article>'
    +'</div>';
  // 分平台今日积分明细（后端 platformStats 已按平台归并去重）
  var pfStats=Array.isArray(summary.platformStats)?summary.platformStats.slice():[];
  pfStats.sort(function(a,b){return (b.gained||0)-(a.gained||0)});
  var pfRows=pfStats.map(function(s){
    return '<tr><td>'+ptag(s.platform||'')+'</td><td class="num">'+fmt(s.gained||0)+'</td><td class="num">'+fmt(s.claimedAccounts||0)+'</td><td class="num">'+fmt(s.successAccounts||0)+'</td><td class="num">'+fmt(s.failedAccounts||0)+'</td><td class="num">'+fmt(s.pendingAccounts||0)+'</td></tr>';
  }).join('');
  html+='<div class="card-head" style="margin-top:14px"><div><h4 style="margin:0">各平台今日积分</h4><p>每列都是「账号数」（同一账号当天重复签到只算一次）。今日获取积分按账号去重后累加，重复签到不重复计分。成功领取账号 ≤ 今日已签到账号（后者含平台回「已经领过了」的重复请求），失败 + 未签到 = 尚未签成的账号。</p></div></div>';
  html+=pfRows?('<div class="table-wrap" style="margin-bottom:14px"><table class="table responsive-table"><thead><tr><th>平台</th><th>今日获取积分</th><th>成功领取账号</th><th>今日已签到账号</th><th>失败账号</th><th>未签到账号</th></tr></thead><tbody>'+pfRows+'</tbody></table></div>'):empty('今日暂无平台签到数据','执行签到后按平台汇总显示。','checkin');
  // 自动签到总开关 + 每账号独立开关
  html+='<div class="card" style="border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin-bottom:14px;background:rgba(127,227,196,.03)">'
    +'<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">'
    +'<div><b style="font-size:13px">自动签到</b> <span id="auto-checkin-badge" class="badge '+(autoEnabled?'ok':'no-dot')+' no-dot">'+(autoEnabled?'已开启':'已关闭')+'</span>'
    +'<div class="field-help" style="margin:4px 0 0">默认开启，仅对「已启用且允许自动签到」的账号执行；关闭后停止全部自动签到（手动签到不受影响），可随时重新开启。</div></div>'
    +'<label class="check" style="min-height:28px"><input type="checkbox" data-action="toggle-auto-checkin" '+(autoEnabled?'checked':'')+'><span>启用自动签到</span></label>'
    +'</div></div>';
  var accRows=accounts.map(function(a){return checkinRowHtml(a)}).join('');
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
// 签到区与自动管理面板里的账号派生计数：改动账号开关后同样要就地跟着变，
// 不然局部刷新只换了表格，旁边几个数字还是旧的。
function updateAccountDerivedCounters(){
  var list=cache.accounts||[];
  var autoReady=list.filter(function(a){return a.enabled!==false&&a.present!==false&&(a.checkinEnabled!==undefined?a.checkinEnabled:(a.checkin&&a.checkin.enabled)!==false)&&accountSupportsCheckin(a)}).length;
  var refreshable=list.filter(function(a){return a.refreshable===true}).length;
  var set=function(id,v){var el=document.getElementById(id);if(el)el.textContent=fmt(v)};
  set('kpi-checkin-autoready',autoReady);
  set('auto-manage-acc',autoReady);
  set('auto-manage-refreshable',refreshable);
}
function reloadAccountsLocal(highlightId){
  return api('/api/platform/accounts').then(function(payload){
    var list=rows(payload);
    if(Array.isArray(list)&&list.length){cache.accounts=list;state.accounts=list}
    refreshAccountsTable();updateAccountKpis();updateAccountDerivedCounters();
    if(!highlightId)return null;
    var hit=cache.accounts.find(function(x){return String(x.id)===String(highlightId)})||null;
    var q=String(highlightId).replace(/"/g,'\\"');
    var ckTr=document.querySelector('tr[data-checkin-account="'+q+'"]');
    if(ckTr&&hit)ckTr.outerHTML=checkinRowHtml(hit);
    var tr=document.querySelector('tr[data-account-row="'+q+'"]');
    if(tr){tr.classList.add('row-fresh');setTimeout(function(){tr.classList.remove('row-fresh')},2400)}
    return hit;
  }).catch(function(){return null});
}
// 授权（新增或重新授权）成功后的就地刷新：只更新被授权的那一个账号，
// 表格、KPI 与签到行各自重绘，搜索词、平台筛选与页面滚动位置全部保留。
function updateAccountKpis(){
  var list=cache.accounts||[];var now=Date.now();
  var set=function(id,v){var el=document.getElementById(id);if(el)el.textContent=fmt(v)};
  set('kpi-account-total',list.length);
  set('kpi-account-enabled',list.filter(function(a){return a.enabled!==false}).length);
  set('kpi-account-healthy',list.filter(function(a){return a.accountHealthy===true}).length);
  set('kpi-account-expiring',list.filter(function(a){return a.expiringSoon===true||(a.expiresAtMs&&a.expiresAtMs>now&&a.expiresAtMs-now<=7*86400000)}).length);
  set('kpi-account-refreshable',list.filter(function(a){return a.refreshable===true}).length);
}
async function refreshAccountAfterGrant(accountId,account){
  var key=String(accountId||(account&&(account.id||account.accountId))||'');
  var fresh=null;
  try{
    // 以服务端列表为准：重新授权会改写凭据与到期时间，新增账号会多出一行，
    // 但只重绘账号表格与 KPI，不重建整页视图。
    var list=rows(await api('/api/platform/accounts'));
    if(Array.isArray(list)&&list.length){cache.accounts=list;state.accounts=list}
    if(key)fresh=cache.accounts.find(function(x){return String(x.id)===key||String(x.accountId||'')===key})||null;
    if(!fresh&&account)fresh=cache.accounts.find(function(x){return (account.account&&x.account===account.account&&String(x.platform)===String(account.platform))||(account.accountId&&String(x.accountId)===String(account.accountId))})||null;
    if(fresh)key=String(fresh.id);
  }catch(e){/* 拉取失败仍用轮询返回值做最小回填 */}
  if(!fresh&&key&&account){
    var idx=-1;
    for(var i=0;i<cache.accounts.length;i++){if(String(cache.accounts[i].id)===key){idx=i;break}}
    if(idx>=0){cache.accounts[idx]=Object.assign({},cache.accounts[idx],account,{id:cache.accounts[idx].id});fresh=cache.accounts[idx]}
  }
  refreshAccountsTable();updateAccountKpis();updateAccountDerivedCounters();
  if(fresh){
    var q=String(fresh.id).replace(/"/g,'\\"');
    var ckTr=document.querySelector('tr[data-checkin-account="'+q+'"]');
    if(ckTr)ckTr.outerHTML=checkinRowHtml(fresh);
    else{
      var ckBody=document.querySelector('#account-checkin tbody');
      if(ckBody)ckBody.insertAdjacentHTML('afterbegin',checkinRowHtml(fresh));
    }
  }
  if(key){
    var tr=document.querySelector('tr[data-account-row="'+key.replace(/"/g,'\\"')+'"]');
    if(tr){tr.classList.add('row-fresh');setTimeout(function(){tr.classList.remove('row-fresh')},2400);try{tr.scrollIntoView({block:'nearest'})}catch(e){}}
  }
  return fresh;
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
    var probeTxt=a.lastProbeAt?('<span class="acct-sub" title="'+esc(a.lastProbeError||'')+'">最近检测 '+esc(dt(a.lastProbeAt))+(a.lastProbeError?' · '+esc(String(a.lastProbeError).slice(0,40)):'')+'</span>'):'<span class="acct-sub">尚未检测</span>';var coolTxt=Number(a.cooldownUntil||0)>Date.now()?('<span class="acct-sub">冷却至 '+esc(fullDt(a.cooldownUntil))+'</span>'):'';
    return '<tr data-account-row="'+esc(a.id)+'">'
      +'<td data-label="账号" class="acct-first" style="--pc:'+pcolor(a.platform)+'"><div class="tdv"><div class="account-cell">'+glyph(a.platform)+'<div class="acct-id"><b class="acct-name" title="'+esc(acctLabel(a))+'">'+esc(acctLabel(a)||'未命名账号')+'</b><div class="acct-meta">'+ptag(a.platform)+'<span class="acct-uid" title="'+esc(a.id)+'">'+esc(shortId(a.id))+'</span>'+phoneCopyTextBtn(a,'复制手机号')+'</div></div></div></div></td>'
      +'<td data-label="状态"><div class="tdv"><div class="acct-state">'+healthBadge(a)+'</div>'+coolTxt+'<span class="acct-sub">'+esc(statusTxt)+'</span>'+probeTxt+'</div></td>'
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

  html+='<section class="card help-sec" id="help-client"><h3>2. 接入自己的使用端（OpenAI / Anthropic 双格式）</h3><p>固定供应商名称：<b>Credit Atlas</b>（模型列表 owned_by 也统一为 Credit Atlas）。支持 OpenAI 兼容接口与 Anthropic Messages 格式，客户端（ChatBox、Cherry Studio、Claude Code、脚本等）任选其一：</p>'
    +'<div class="help-code"><b>Base URL（OpenAI）</b><code>'+esc(base)+'</code><span class="copy-inline"><button type="button" class="btn small-btn subtle" data-action="copy-text" data-copy="'+esc(base)+'">一键复制</button></span><b>Base URL（Anthropic）</b><code>'+esc(base)+'</code><span class="copy-inline"><button type="button" class="btn small-btn subtle" data-action="copy-text" data-copy="'+esc(base)+'">一键复制</button></span><b>供应商名称</b><code>Credit Atlas</code><span class="copy-inline"><button type="button" class="btn small-btn subtle" data-action="copy-text" data-copy="Credit Atlas">一键复制</button></span><b>API Key</b><code>cp_你的虚拟Key</code><b>模型</b><code>GET /v1/models 可一键拉取；例如 auto-free</code></div>'
    +'<p class="small muted">Base URL 直接填 '+esc(base)+'；接口可用 <code>/chat/completions</code> 或 <code>/v1/chat/completions</code>、<code>/messages</code> 或 <code>/v1/messages</code>。Anthropic 客户端：Base URL 填 '+esc(base)+'，接口路径为 <code>/messages</code>（兼容 <code>/v1/messages</code>）（支持 <code>x-api-key</code> 或 <code>Authorization: Bearer cp_...</code>）；OpenAI 客户端填 '+esc(base)+'，接口为 <code>/chat/completions</code>、<code>/responses</code>（同路径也支持 <code>/v1/*</code> 前缀）。</p>'
    +'<div class="help-code"><b>Base URL</b><code>'+esc(base)+'</code><b>API Key</b><code>cp_你的虚拟Key</code><b>模型</b><code>在上游模型中声明的模型 ID，例如 workbuddy/deepseek-v4.1-flash</code></div>'
    +'<pre class="help-pre">curl '+esc(base)+'/v1/chat/completions \\\n  -H \'Authorization: Bearer cp_你的虚拟Key\' \\\n  -H \'Content-Type: application/json\' \\\n  -d \'{"model":"上游模型ID","messages":[{"role":"user","content":"你好"}],"stream":true}\'</pre>'
    +'<div class="help-qa"><b>模型名不用手敲：客户端可一键拉取</b><p>本服务实现了标准 OpenAI 模型列表接口 <code>GET '+esc(base)+'/v1/models</code>（带 <code>Authorization: Bearer cp_...</code>）。在 Cherry Studio / ChatBox / OneAPI / Dify / Open WebUI 等客户端里填好 Base URL 与 API Key 后，点「获取模型 / 刷新模型列表」即可自动列出当前已暴露的全部模型（含 <code>auto-free</code> / <code>auto-speed</code> / <code>auto-performance</code>）并一键选择，不需要手动输入模型 ID。返回项带 <code>context_length</code>、<code>max_output_tokens</code>、<code>credit_multiplier</code> 等元数据。浏览器类客户端也已支持 CORS 预检。</p><p>手工验证：<code>curl '+esc(base)+'/v1/models -H "Authorization: Bearer cp_你的Key"</code>。</p></div>'
    +'<ul><li>未配置健康上游时返回 503；Key 缺失或已冻结返回 401。</li><li>流式开关由客户端决定，服务端按 SSE 逐块转发。</li><li>如客户端只接受 <code>base_url + /chat/completions</code> 拼接，就填 <code>'+esc(base)+'/v1</code>。</li></ul></section>';

  html+='<section class="card help-sec" id="help-model"><h3>3. 模型从哪里来：平台原生接入，不依赖外部网关</h3>'
    +'<p>本服务是一个<b>对外提供模型的中转平台</b>：使用端（任意 OpenAI 兼容客户端）<b>主动连</b>本服务的 <code>/v1/*</code>，本服务用平台账号池里的凭据直接向各平台官方接口发起请求，并负责账号轮换。这里没有“本机”概念，客户端直接连接网关即可。</p>'
    +'<ul>'
    +'<li><b>WorkBuddy</b>：已实现<strong>直连轮换</strong>——用每个账号自己的 vault 凭据直连 WorkBuddy 官方接口，按「账号轮换逻辑」逐号尝试，失败自动换号。默认只对 0 倍率免费模型（<code>hy4flash-free</code>、<code>hy4.1-flash</code>）生效；可在「系统设置 → 网关与路由」切到「全部模型」。</li>'
    +'<li><b>Trae</b>：已接入平台模型目录并纳入自动模式与账号轮换；具体到聊天转发的直连适配仍在补齐中（当前部分 Trae 模型需要外部聚合网关才可实际调用）。</li>'
    +'<li><b>平台模型目录</b>：WorkBuddy 25 + Trae 38 条绑定，同名跨平台合并后共 50 条，逐条可配「对外暴露」与「轮换策略」。客户端只写合并后的模型名，例如 <code>glm-5.3</code>、<code>deepseek-v4.1-flash</code>，或直接写 <code>auto-free</code> / <code>auto-speed</code> / <code>auto-performance</code>。</li>'
    +'</ul>'
    +'<p><b>外部聚合网关是可选上游，不是必需。</b>如果确实已有一个外部 OpenAI 兼容网关（例如部署在别处的聚合服务），可在服务端环境变量里填 <code>EXTERNAL_GATEWAY_URL</code> 与 <code>EXTERNAL_GATEWAY_KEY</code>（或 <code>EXTERNAL_GATEWAY_KEY_FILE</code>），然后在「模型与路由 → 外部聚合网关（可选）」点「拉取外部网关模型」把它登记为普通上游；也可以直接「新增上游」填任何 OpenAI 兼容地址与 Key。两者都只是上游选项之一。</p>'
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
    +'<p>客户端调用 <code>GET /v1/models</code> 时，返回顺序固定为：<b>三档自动模式在最前</b>（<code>auto-free</code> 免费优先 → <code>auto-speed</code> 速度优先 → <code>auto-performance</code> 性能优先），其后是<b>所有已暴露模型按上游供应商顺序分组</b>（默认 WorkBuddy → Trae → MiniMax → DeepSeek web），同一个供应商内部按<b>模型名称 a-z</b> 排列，名称相同的再按<b>版本号</b>升序排列。</p>'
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
    +'<div class="help-qa"><b>「外部聚合网关（可选）」显示未启用？</b><p>这是正常状态：该面板只是对接外部 OpenAI 兼容网关的可选项，不配置不影响 WorkBuddy 直连与平台模型目录。需要时在服务端环境变量填 <code>EXTERNAL_GATEWAY_URL</code> 与 <code>EXTERNAL_GATEWAY_KEY</code>（或 KEY_FILE）后刷新容器。</p>'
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
  if(!(await confirmReauthorizeTyping()))return;
  // 「手机号 + 密码」平台（DeepSeek web 端）：先收集密码，再由后台无头浏览器登录
  var accPlat=providerOf(acc.platform);
  if(accPlat&&accPlat.ui&&accPlat.ui.passwordLogin){await openPasswordReauthorizeModal(acc);return}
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
    +(needAuthCode?'<div style="margin-top:10px"><div style="font-size:12px;color:var(--muted);margin-bottom:5px">'+esc((rpl.ui.authCodeLabel||'授权码'))+'</div><input id="reauth-code" type="text" autocomplete="off" spellcheck="false" placeholder="粘贴授权码，或授权后地址栏的整条回调链接" style="width:100%;font-size:12px;border-radius:8px;background:rgba(0,0,0,.28);color:var(--text);border:1px solid var(--line);padding:8px"></div>':'')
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
      if(r&&r.state==='done'){stop();setStatus('授权成功，已更新账号凭据。','ok');toast('重新授权成功',(acc.platform||'')+' · '+(acctLabel(acc)||'')+' 凭据已更新');closeModal();await refreshAccountAfterGrant(accountId,r.account);return}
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
async function openPasswordReauthorizeModal(acc){
  var plat=providerOf(acc.platform);
  var body='<div class="modal-body">'
    +'<p class="modal-lead">为账号 <b style="display:inline;margin:0;color:var(--text)">'+esc(acctLabel(acc))+'</b>（'+esc(acc.platform)+'）重新登录。输入该手机号的登录密码，后台会用无头浏览器跑完网页登录并覆盖原凭据。</p>'
    +phoneRow(acc,'登录手机号')
    +'<div class="form-grid" style="margin-top:10px">'
    +'<div class="field"><label for="reauth-phone"><span id="reauth-phone-label">手机号</span> <span class="req">*</span></label><input id="reauth-phone" name="phone" autocomplete="username" inputmode="numeric" maxlength="20" placeholder="11 位手机号" value="'+esc(acctPhone(acc)||'')+'"></div>'
    +'<div class="field"><label for="reauth-password"><span id="reauth-pass-label">密码</span> <span class="req">*</span></label><input id="reauth-password" name="password" type="password" autocomplete="current-password" maxlength="128" placeholder="登录密码"></div>'
    +'</div>'
    +'<div id="reauth-code-row" style="display:none;margin-top:10px"><div style="font-size:12px;color:var(--muted);margin-bottom:5px">短信验证码（未注册手机号首次登录需要）</div><input id="reauth-code" type="text" autocomplete="off" spellcheck="false" placeholder="填写收到的短信验证码" style="width:100%;font-size:12px;border-radius:8px;background:rgba(0,0,0,.28);color:var(--text);border:1px solid var(--line);padding:8px"></div>'
    +'<div id="reauth-status" style="margin-top:10px;font-size:12px;color:var(--amber)">填写密码后点「登录并更新」</div>'
    +'<div class="form-actions" style="justify-content:flex-start;border-top:0;padding:12px 0 0"><button type="button" class="btn primary" id="reauth-submit">'+icon('key',15)+'登录并更新</button><button type="button" class="btn subtle" id="reauth-cancel">取消</button></div>'
    +'</div>';
  var layer=modal({title:'重新授权',subtitle:esc(acc.platform||'')+' · '+esc(acctLabel(acc)||''),body:body,wide:true});
  var statusEl=layer.querySelector('#reauth-status');
  var setStatus=function(t,tone){statusEl.textContent=t;statusEl.style.color=tone==='ok'?'var(--mint)':tone==='err'?'var(--red)':'var(--amber)'};
  if(plat&&plat.ui&&plat.ui.phoneLabel)layer.querySelector('#reauth-phone-label').textContent=plat.ui.phoneLabel;
  if(plat&&plat.ui&&plat.ui.passwordLabel)layer.querySelector('#reauth-pass-label').textContent=plat.ui.passwordLabel;
  var timer=null,loginId=null;
  var stop=function(){if(timer){clearInterval(timer);timer=null}};
  var pollOnce=async function(){
    if(!loginId)return;
    try{
      var pb={};var ci=layer.querySelector('#reauth-code');
      if(ci&&ci.value.trim())pb.code=ci.value.trim();
      var r=await api('/api/platform/account-login/'+encodeURIComponent(loginId)+'/poll',{method:'POST',body:pb,timeout:60000});
      if(r&&r.state==='done'){stop();setStatus('授权成功，已更新账号凭据。','ok');toast('重新授权成功',(acc.platform||'')+' · '+(acctLabel(acc)||'')+' 凭据已更新');closeModal();await refreshAccountAfterGrant(acc.id,r.account);return}
      if(r&&r.state==='error'){stop();setStatus('授权失败：'+(r.error||'未知错误'),'err');return}
      if(r&&r.pendingMessage){
        setStatus(r.pendingMessage,'warn');
        if(/验证码/.test(r.pendingMessage))layer.querySelector('#reauth-code-row').style.display='block';
      }
    }catch(e){/* 轮询失败不阻断 */}
  };
  layer.querySelector('#reauth-submit').addEventListener('click',async function(){
    var ph=String(layer.querySelector('#reauth-phone').value||'').trim();
    var pw=String(layer.querySelector('#reauth-password').value||'');
    if(!/^\d{11}$/.test(ph)){setStatus('请填写 11 位手机号','err');return}
    if(!pw){setStatus('请填写登录密码','err');return}
    var codeIn=layer.querySelector('#reauth-code');
    var bodyOut={phone:ph,password:pw};
    if(codeIn&&codeIn.value.trim())bodyOut.code=codeIn.value.trim();
    var btn=layer.querySelector('#reauth-submit');btn.disabled=true;
    setStatus('正在启动无头浏览器登录…','warn');
    try{
      var res=await api('/api/platform/accounts/'+pathId(acc.id)+'/reauthorize',{method:'POST',body:bodyOut,timeout:150000});
      if(!res||!res.ok){setStatus('启动失败：'+((res&&res.error)||'未知错误'),'err');return}
      loginId=res.loginId;
      if(res.needSms){
        layer.querySelector('#reauth-code-row').style.display='block';
        btn.innerHTML=icon('key',15)+'提交验证码并登录';
        setStatus(res.pendingMessage||'验证码已发送，请填入短信验证码后再次点击。','warn');
        return;
      }
      if(res.error){setStatus('登录失败：'+res.error,'err');return}
      setStatus(res.instruction||'正在登录…','warn');
      stop();await pollOnce();
    }catch(e){setStatus('启动失败：'+(e.message||String(e)),'err')}
    finally{btn.disabled=false}
  });
  layer.querySelector('#reauth-cancel').addEventListener('click',async function(){stop();if(loginId){try{await api('/api/platform/account-login/'+encodeURIComponent(loginId)+'/cancel',{method:'POST',body:{}})}catch(e){}}closeModal()});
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
    +'<div class="form-grid" id="login-password-fields" style="margin-top:10px;display:none">'
    +'<div class="field"><label for="acct-phone"><span id="login-phone-label">手机号</span> <span class="req">*</span></label><input id="acct-phone" name="phone" autocomplete="username" inputmode="numeric" maxlength="20" placeholder="DeepSeek 网页端手机号"></div>'
    +'<div class="field"><label for="acct-password"><span id="login-pass-label">密码</span> <span class="req">*</span></label><input id="acct-password" name="password" type="password" autocomplete="current-password" maxlength="128" placeholder="登录密码"></div>'
    +'</div>'
    +'<div class="form-actions" style="justify-content:flex-start;border-top:0;padding:10px 0 0"><button type="button" class="btn primary" id="login-start-btn">'+icon('key',15)+'生成授权链接</button></div>'
    +'<div id="login-session-box" style="display:none;margin-top:10px;border:1px solid var(--line);border-radius:12px;padding:14px;background:rgba(127,227,196,.035)">'
    +'<div style="font-size:12px;color:var(--muted);margin-bottom:6px">授权链接（在浏览器打开并登录）：</div>'
    +'<div style="display:flex;gap:8px;align-items:flex-start"><textarea id="login-auth-url" readonly rows="3" style="flex:1;font-size:11px;word-break:break-all;border-radius:8px;background:rgba(0,0,0,.28);color:var(--text);border:1px solid var(--line);padding:8px"></textarea></div>'
    +'<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button type="button" class="btn primary" id="login-open-btn">'+icon('external',14)+'打开授权链接</button><button type="button" class="btn subtle" id="login-copy-btn">'+icon('copy',14)+'复制链接</button></div>'
    +'<div id="login-platform-hint" style="font-size:12px;color:var(--muted);margin-top:8px"></div>'
    +'<div id="login-code-row" style="display:none;margin-top:10px"><div id="login-code-row-label" style="font-size:12px;color:var(--muted);margin-bottom:5px">授权码：</div><input id="login-auth-code" type="text" autocomplete="off" spellcheck="false" placeholder="粘贴授权码，或授权后地址栏的整条回调链接" style="width:100%;font-size:12px;border-radius:8px;background:rgba(0,0,0,.28);color:var(--text);border:1px solid var(--line);padding:8px"></div>'
    +'<div style="margin-top:10px;font-size:12px;color:var(--muted)">授权会话号：<code id="login-device-code" style="font-size:12px">—</code> <span class="faint">（用于在后台定位本次授权请求）</span></div>'
    +'<div id="login-status-line" style="margin-top:8px;font-size:12px;color:var(--amber)">尚未生成授权链接</div>'
    +'<div class="form-actions" style="justify-content:flex-start;border-top:0;padding:12px 0 0"><button type="button" class="btn primary" id="login-done-btn" disabled>'+icon('success',15)+'我已完成授权</button><button type="button" class="btn subtle" id="login-cancel-btn" style="display:none">取消本次授权</button></div>'
    +'</div>'
    +'<details style="margin-top:12px"><summary class="muted" style="cursor:pointer;font-size:13px">没有可用的浏览器授权？改为手动填写 accessToken（备用）</summary>'
    +'<div class="form-grid" style="margin-top:10px">'
    +'<div class="field"><label for="acct-account">账号名称</label><input id="acct-account" name="account" maxlength="100" placeholder="例如 138****0000 或 DemoUser"></div>'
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
        closeModal(); await refreshAccountAfterGrant(r.account.id||r.account.accountId,r.account); return;
      }
      if(r&&r.state==='error'){ stopTimer(); setStatus('授权失败：'+(r.error||'未知错误'),'err'); return; }
      if(r&&r.pendingMessage){ if(spl&&spl.ui&&spl.ui.authCode&&!pollBody.code&&r.pendingMessage.indexOf('等待浏览器')===0)setStatus('请先在浏览器完成授权，并把页面显示的授权码粘贴到上方输入框，再点「我已完成授权」。','warn'); else setStatus(r.pendingMessage,'warn'); }
    }catch(e){ /* 轮询错误不阻断，继续等待 */ }
  };
  startBtn.addEventListener('click',async function(){
    var platform=layer.querySelector('#acct-platform').value;
    var region=layer.querySelector('#acct-region').value;
    var pl0=providerOf(platform);
    var isPwdLogin=Boolean(pl0&&pl0.ui&&pl0.ui.passwordLogin);
    var startBody={platform:platform,region:region};
    if(isPwdLogin){
      var ph=String((layer.querySelector('#acct-phone')||{}).value||'').trim();
      var pw=String((layer.querySelector('#acct-password')||{}).value||'');
      if(!/^\d{11}$/.test(ph))throw new Error('请填写 11 位手机号');
      if(!pw)throw new Error('请填写该手机号的登录密码');
      startBody.phone=ph;startBody.password=pw;
      var codeBox=layer.querySelector('#login-auth-code');
      if(codeBox&&codeBox.value.trim())startBody.code=codeBox.value.trim();
    }
    startBtn.disabled=true;
    try{
      var res=await api('/api/platform/account-login/start',{method:'POST',body:startBody,timeout:150000});
      if(!res||!res.ok)throw new Error((res&&res.error)||'登录失败');
      if(isPwdLogin){
        // 「手机号 + 密码」平台：后台一次调用内跑完无头浏览器登录
        state.loginId=res.loginId;state.platform=res.platform;
        layer.querySelector('#login-device-code').textContent=res.loginId||'—';
        if(res.needSms){
          var cr=layer.querySelector('#login-code-row');
          if(cr){cr.style.display='block';layer.querySelector('#login-code-row-label').textContent='短信验证码（未注册手机号首次登录需要）';}
          startBtn.innerHTML=icon('key',15)+'提交验证码并登录';
          setStatus(res.pendingMessage||'验证码已发送，请填入短信验证码后再次点击。','warn');
          return;
        }
        if(res.error){setStatus('登录失败：'+res.error,'err');return}
        setStatus('登录成功，正在写入账号池…','ok');
        await pollOnce();
        return;
      }
      stopTimer();
      state.loginId=res.loginId;state.platform=res.platform;state.expiresAtMs=Date.now()+(Number(res.expiresInSec)||600)*1000;
      box.style.display='block';
      urlEl.value=res.authUrl||'';
      layer.querySelector('#login-device-code').textContent=res.loginId||'—';
      var codeRow=layer.querySelector('#login-code-row');
      var pl=providerOf(res.platform);
      var wantCode=Boolean(pl&&pl.ui&&(pl.ui.authCode||pl.ui.smsCode));
      if(wantCode){codeRow.style.display='block';layer.querySelector('#login-code-row-label').textContent=(pl.ui.authCode?pl.ui.authCodeLabel||'授权码':'短信验证码（未注册手机号首次登录需要）');}else{codeRow.style.display='none';layer.querySelector('#login-auth-code').value='';}
      var regionField=layer.querySelector('#acct-region-field');if(regionField)regionField.hidden=!(pl&&pl.ui&&pl.ui.region);
      if(res.userCode){var codeRow2=layer.querySelector('#login-code-row');if(codeRow2){codeRow2.style.display='block';layer.querySelector('#login-code-row-label').textContent='用户码（在授权页输入）';var ci=layer.querySelector('#login-auth-code');if(ci)ci.value=res.userCode}}else if(!wantCode){var cr=layer.querySelector('#login-code-row');if(cr)cr.style.display='none';}
      doneBtn.disabled=false;cancelBtn.style.display='';
      setStatus((res.instruction||res.loginHint||'请打开授权链接并登录。')+(res.userCode?'（用户码：'+esc(res.userCode)+'）':'')+'（'+Math.round((Number(res.expiresInSec)||600)/60)+' 分钟内有效）','warn');
      if(!res.authUrl&&!isPwdLogin)throw new Error('平台未返回授权链接');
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
    var pwFields=layer.querySelector('#login-password-fields');
    if(pwFields){
      var isPwd=Boolean(pl&&pl.ui&&pl.ui.passwordLogin);
      pwFields.style.display=isPwd?'grid':'none';
      if(isPwd){
        if(pl.ui.phoneLabel)layer.querySelector('#login-phone-label').textContent=pl.ui.phoneLabel;
        if(pl.ui.passwordLabel)layer.querySelector('#login-pass-label').textContent=pl.ui.passwordLabel;
      }
    }
    var loginHint=layer.querySelector('#login-platform-hint');
    if(loginHint)loginHint.textContent=(pl&&pl.ui&&pl.ui.loginHint)||'按平台官方授权页完成登录。';
    var canLogin=!!(pl&&Array.isArray(pl.capabilities)&&pl.capabilities.indexOf('login')>=0);
    var lbtn=layer.querySelector('#login-start-btn');
    if(lbtn){
      lbtn.style.display=canLogin?'':'none';lbtn.disabled=!canLogin;
      lbtn.innerHTML=icon('key',15)+(pl&&pl.ui&&pl.ui.passwordLogin?'登录并添加':'生成授权链接');
    }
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
    +'<button class="btn small-btn subtle" data-action="auto-mode-edit" data-id="auto-free">'+icon('edit')+'编辑免费优先</button><button class="btn small-btn subtle" data-action="auto-mode-edit" data-id="auto-speed">'+icon('edit')+'编辑速度优先</button><button class="btn small-btn subtle" data-action="auto-mode-edit" data-id="auto-performance">'+icon('edit')+'编辑性能优先</button><button class="btn small-btn subtle" data-action="auto-mode-preview">'+icon('route')+'查看候选明细</button></div>'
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
  var fq={data:[]};try{var fqr=await api('/api/platform/free-quota');fq=(fqr&&fqr.data)?fqr:{data:Array.isArray(fqr)?fqr:[]}}catch(e){}
  var fqList=(fq&&fq.data)||[];
  var fqNow=Date.now();
  var fqRows=fqList.map(function(w){
    var remain=Math.max(0,Number(w.nextAt||0)-fqNow);
    var isDone=remain<=0;
    return '<tr data-quota-row data-quota-model="'+esc(w.modelId||'')+'">'
      +'<td data-label="账号"><div class="cell-main">'+esc(maskAccountLabel(w.accountId||'—'))+'</div><div class="cell-sub">'+esc(w.platform||'workbuddy')+'</div></td>'
      +'<td data-label="模型"><div class="cell-main mono">'+esc(w.modelId||'')+'</div></td>'
      +'<td data-label="状态">'+(isDone?'<span class="badge warn no-dot">待重新激活</span>':(w.lastResult==='ok'?'<span class="badge ok no-dot">已激活</span>':'<span class="badge info no-dot">配额窗口</span>'))+(w.lastResult&&w.lastResult!=='ok'?'<div class="cell-sub">'+esc(String(w.lastResult).slice(0,60))+'</div>':'')+'</td>'
      +'<td data-label="下次激活时间"><div class="mono">'+esc(fullDt(w.nextAt))+'</div></td>'
      +'<td data-label="倒计时"><b class="mono quota-countdown" data-until="'+String(Number(w.nextAt||0))+'">'+esc(isDone?'可立即激活':fmtRemain(remain))+'</b></td>'
      +'<td data-label="已激活次数"><span class="mono">'+fmt(w.activatedCount||0)+'</span></td></tr>';
  }).join('');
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
    +'<article class="card kpi" style="--accent:var(--red)"><div class="kpi-top"><span>冻结中</span><i class="kpi-icon">'+icon('shield')+'</i></div><div class="kpi-value" id="kpi-freeze-active">'+fmt(active.length)+'</div><div class="kpi-foot">账号-模型冻结中（仅影响该账号该模型）</div></article>'
    +'<article class="card kpi" style="--accent:var(--mint)"><div class="kpi-top"><span>已到期待恢复</span><i class="kpi-icon">'+icon('checkin')+'</i></div><div class="kpi-value" id="kpi-freeze-expired">'+fmt(expired.length)+'</div><div class="kpi-foot">到期后下次巡检/调用自动恢复</div></article>'
    +'<article class="card kpi" style="--accent:var(--amber)"><div class="kpi-top"><span>冻结记录总数</span><i class="kpi-icon">'+icon('audit')+'</i></div><div class="kpi-value" id="kpi-freeze-total">'+fmt(list.length)+'</div><div class="kpi-foot">'+(lp?'最近巡检 '+esc(dt(lp.lastRunAt)):'尚未巡检')+'</div></article>'
    +'</section>';
  html+='<section class="card" id="freezes-card"><div class="card-head"><div><h3>限流/冻结账号-模型</h3><p>倒计时每秒刷新；「测试」会以该账号发一次最小请求验证是否可用，可用则立即解冻。</p></div>'
    +'<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">'
    +'<label class="muted" style="font-size:12px">平台</label><select id="freeze-filter-platform" class="field-input" style="min-width:140px"><option value="">全部平台</option>'+platforms.map(function(p){return '<option value="'+esc(p)+'">'+esc(p)+'</option>'}).join('')+'</select>'
    +'<label class="muted" style="font-size:12px">模型</label><select id="freeze-filter-model" class="field-input" style="min-width:180px"><option value="">全部模型</option>'+models.map(function(m){return '<option value="'+esc(m)+'">'+esc(m)+'</option>'}).join('')+'</select>'
    +'<span id="freeze-filter-count" class="muted" style="font-size:12px"></span></div></div>'
    +'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>账号</th><th>模型</th><th>原因</th><th>恢复时间</th><th>倒计时</th><th>操作</th></tr></thead><tbody>'
    +(rowsHtml||'<tr><td colspan="6" class="muted">当前没有冻结的账号-模型。</td></tr>')+'</tbody></table></div></section>';
  // 平台/模型级联筛选：先按平台过滤，再让模型下拉只显示该平台下存在的模型。
  // 筛选直接读当前表格里的行，避免解冻后拿渲染期的快照当成真值。
  function applyFreezeFilter(){
    var fp=document.getElementById('freeze-filter-platform');
    var fm=document.getElementById('freeze-filter-model');
    var fc=document.getElementById('freeze-filter-count');
    if(!fp||!fm)return;
    var trs=Array.prototype.slice.call(document.querySelectorAll('[data-freeze-row]'));
    var p=fp.value,m=fm.value,n=0;
    var avail=[...new Set(trs.filter(function(tr){return !p||(tr.getAttribute('data-freeze-platform')||'')===p}).map(function(tr){return tr.getAttribute('data-freeze-model-name')||''}).filter(Boolean))].sort();
    if(m&&!avail.includes(m)){fm.value='';m='';}
    fm.querySelectorAll('option:not([value=""])').forEach(function(o){o.hidden=!avail.includes(o.value)});
    trs.forEach(function(tr){
      var rp=tr.getAttribute('data-freeze-platform')||'',rm=tr.getAttribute('data-freeze-model-name')||'';
      var show=(!p||rp===p)&&(!m||rm===m);tr.style.display=show?'':'none';if(show)n++;
    });
    if(fc)fc.textContent='显示 '+n+' / '+trs.length+' 条';
  }
  // renderFreezes 只返回 HTML 字符串，此刻筛选节点还没进 DOM，取不到就绑不上；
  // 因此把应用函数挂到 window，由全局 change 委托在切换时调用。
  window.__applyFreezeFilter=applyFreezeFilter;
  setTimeout(applyFreezeFilter,0);
  // 确保倒计时定时器运行
  if(window.__freezeTimer)clearInterval(window.__freezeTimer);
  window.__freezeTimer=setInterval(function(){
    var els=document.querySelectorAll('.freeze-countdown,.quota-countdown');if(!els.length)return;
    var t=Date.now();els.forEach(function(el){var u=Number(el.getAttribute('data-until')||0);var ms=u-t;el.textContent=ms<=0?(el.classList.contains('quota-countdown')?'可立即激活':'已到期'):fmtRemainMs(ms)});
  },1000);
  html+='<section class="card" id="free-quota-card" style="margin-top:16px"><div class="card-head"><div><h3>WorkBuddy 免费模型配额窗口 <span class="badge info no-dot">'+fmt(fqList.length)+'</span></h3><p>免费模型（0 倍率）24 小时配额窗口的倒计时：到点后后台自动发一次最小请求重新激活计时；也可点「立即刷新」手动触发。</p></div><button class="btn small-btn subtle" data-action="free-quota-tick">'+icon('refresh')+'立即刷新</button></div>'
    +'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>账号</th><th>模型</th><th>状态</th><th>下次激活时间</th><th>倒计时</th><th>已激活次数</th></tr></thead><tbody>'
    +(fqRows||'<tr><td colspan="6" class="muted">暂无免费模型配额窗口记录（调用一次 0 倍率 WorkBuddy 模型后自动生成）。</td></tr>')+'</tbody></table></div></section>';
  return html;
}
// 解冻/测试通过后就地摘掉那一行：平台/模型筛选、计数与滚动位置全部保留，
// 不再整页重渲染把用户刚选的筛选条件重置掉。
function dropFreezeRow(accountId,modelId){
  var hit=null;
  document.querySelectorAll('tr[data-freeze-row]').forEach(function(tr){
    if(hit)return;
    if(String(tr.getAttribute('data-account-id'))===String(accountId)&&String(tr.getAttribute('data-model-id'))===String(modelId))hit=tr;
  });
  if(!hit)return false;
  var tbody=hit.parentElement;
  hit.remove();
  var left=Array.prototype.slice.call(document.querySelectorAll('tr[data-freeze-row]'));
  var now=Date.now(),act=0;
  left.forEach(function(tr){if(Number(tr.getAttribute('data-until')||0)>now)act++});
  var setKpi=function(id,v){var el=document.getElementById(id);if(el)el.textContent=fmt(v)};
  setKpi('kpi-freeze-active',act);
  setKpi('kpi-freeze-expired',left.length-act);
  setKpi('kpi-freeze-total',left.length);
  if(!left.length&&tbody)tbody.innerHTML='<tr><td colspan="6" class="muted">当前没有冻结的账号-模型。</td></tr>';
  if(window.__applyFreezeFilter)window.__applyFreezeFilter();
  return true;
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
    function capBtn(id,plat,cap,label,active){
      return '<button type="button" class="btn small-btn '+(active?'primary':'subtle')+'" data-action="toggle-model-capability" data-id="'+esc(id)+'" data-platform="'+esc(plat)+'" data-cap="'+cap+'" aria-pressed="'+(active?'true':'false')+'" title="'+label+(active?'：已启用，点击关闭':'：已关闭，点击启用')+'" style="min-height:22px;padding:1px 6px;font-size:10px">'+label+'</button>';
    }
    function capsOf(b){
      var inp=(Array.isArray(b.input)&&b.input.length)?b.input:['text','image'];
      var outp=(Array.isArray(b.output)&&b.output.length)?b.output:['text'];
      return {vision:inp.indexOf('image')>=0, tools:b.tools!==false,
              image_gen:outp.indexOf('image')>=0, video_gen:outp.indexOf('video')>=0,
              tts:outp.indexOf('audio')>=0, stt:inp.indexOf('audio')>=0};
    }
    var platCells=binds.map(function(p){
      var b=e.bindings[p]||{};
      var on=b.enabled!==false&&!e.hidden;
      var cs=capsOf(b);
      var extra='';
      if(cs.image_gen)extra+=capBtn(e.id,p,'image_gen','文生图',true);
      if(cs.video_gen)extra+=capBtn(e.id,p,'video_gen','视频生成',true);
      if(cs.tts)extra+=capBtn(e.id,p,'tts','语音合成',true);
      if(cs.stt)extra+=capBtn(e.id,p,'stt','语音转写',true);
      var cwVal=(b.contextWindow!==undefined&&b.contextWindow!==null&&b.contextWindow!=='')?String(b.contextWindow):'';
      var cwEdit='<label class="cell-sub" style="display:flex;align-items:center;gap:4px;margin-top:3px" title="该平台绑定的上下文窗口（tokens）；手工保存后以自定义值为准，不再被上游自动刷新覆盖"><span style="font-size:10px;white-space:nowrap">上下文</span><input type="number" min="0" step="1000" data-context-window-input data-id="'+esc(e.id)+'" data-platform="'+esc(p)+'" value="'+esc(cwVal)+'" placeholder="如 300000" style="width:88px;font-size:10.5px;padding:2px 5px;min-height:24px"><button type="button" class="btn small-btn subtle" data-action="save-model-context-window" data-id="'+esc(e.id)+'" data-platform="'+esc(p)+'" style="min-height:22px;padding:1px 6px;font-size:10px">保存</button></label>'
        +'<label class="cell-sub" style="display:flex;align-items:center;gap:4px;margin-top:3px" title="可选上下文长度（tokens，逗号分隔）；声明后 /v1/models 暴露 context_length_options，请求 context_length 必须取自该列表"><span style="font-size:10px;white-space:nowrap">可选长度</span><input type="text" data-context-options-input data-id="'+esc(e.id)+'" data-platform="'+esc(p)+'" value="'+esc((Array.isArray(b.contextOptions)?b.contextOptions:[]).join(','))+'" placeholder="如 1000000,2000000" style="width:132px;font-size:10.5px;padding:2px 5px;min-height:24px"><button type="button" class="btn small-btn subtle" data-action="save-model-context-options" data-id="'+esc(e.id)+'" data-platform="'+esc(p)+'" style="min-height:22px;padding:1px 6px;font-size:10px">保存</button></label>';
      return '<div class="plat-toggle" style="display:flex;align-items:center;gap:5px;margin-bottom:4px;flex-wrap:wrap">'+ptag(p)+toggleBtn('toggle-model-platform',e.id,p,on,e.hidden,'')
        +capBtn(e.id,p,'vision','识图',cs.vision)+capBtn(e.id,p,'tools','工具',cs.tools)+extra+cwEdit+'</div>';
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
  return '<section class="card model-catalog-card"><div class="card-head"><div><h3>平台模型目录</h3><p>WorkBuddy 与 Trae 各自独立启用模型：每个平台绑定可单独启用/停用（可同时启用、只启用其一或全部停用），整条模型另有独立的对外启用开关；每个平台绑定后面的「识图」「工具」按钮可单独开关该平台模型的多模态与工具调用能力（默认都开启）。每个模型可设置自定义对外名称，填写后模型列表、请求与响应均使用该名称；留空则使用原模型名。当前对外启用 <b>'+fmt(sum.exposed)+'</b> / '+fmt(sum.total)+'，合并模型 '+fmt(sum.merged)+' 个'+(bp.workbuddy?' · WorkBuddy 已启用 '+fmt(bp.workbuddy.enabled)+'/'+fmt(bp.workbuddy.total):'')+(bp.trae?' · Trae 已启用 '+fmt(bp.trae.enabled)+'/'+fmt(bp.trae.total):'')+'</p></div>'
    +'<div class="row-actions"><button class="btn small-btn subtle" data-action="rates-refresh">'+icon('refresh')+'刷新实时费率</button><button class="btn small-btn subtle" data-action="models-expose-all">全部暴露</button><button class="btn small-btn subtle" data-action="models-hide-all">全部收起</button><button class="btn small-btn subtle" data-action="models-reset-runtime">重置运行态</button></div></div>'
    +'<div class="table-wrap"><table class="table responsive-table model-catalog-table"><thead><tr><th>模型 / 对外名称</th><th>平台独立启用</th><th>对外启用</th><th>费率</th><th>轮换策略</th><th>运行态</th></tr></thead><tbody>'+(rows||'<tr><td colspan="6" class="muted">目录为空</td></tr>')+'</tbody></table></div></section>';
}
function renderLocalGatewayPanel(local){
  var configured=!!local.configured, ok=!!local.ok, models=Array.isArray(local.models)?local.models:[];
  var state=!configured?'<span class="badge no-dot">未启用</span>':(ok?'<span class="badge ok no-dot">已连通</span>':'<span class="badge bad no-dot">连通失败</span>');
  var body='';
  if(!configured){
    body='<p class="field-help" style="margin:0">这是<b>可选</b>的外部聚合上游：当已有其他 OpenAI 兼容网关时，可在服务端环境变量里填 <code>EXTERNAL_GATEWAY_URL</code> 与 <code>EXTERNAL_GATEWAY_KEY</code>（或 <code>EXTERNAL_GATEWAY_KEY_FILE</code>），刷新容器后在这里拉取模型。没有配置也不影响正常使用——平台账号（WorkBuddy / Trae）的模型可直接由「平台模型目录」转发；也可以点「新增上游」接入任何外部 OpenAI 兼容服务。</p>';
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
    var origin=pl.custom?'<span class="badge warn no-dot">自定义·仅凭据</span>':(pl.builtin?'<span class="badge info no-dot">内置插件</span>':'<span class="badge info no-dot">供应商插件</span>');
    var ops='<button class="btn small-btn" data-action="toggle-provider" data-id="'+esc(pl.id)+'" data-enabled="'+(pl.enabled===false?'1':'0')+'">'+icon('sync',12)+(pl.enabled===false?'启用':'停用')+'</button> '
      + (pl.custom?'<button class="btn small-btn subtle" data-action="delete-provider" data-id="'+esc(pl.id)+'">'+icon('trash',12)+'删除</button>':'<button class="btn small-btn subtle" data-nav="pluginmgr">插件管理</button>');
    return '<tr><td data-label="供应商"><div class="account-cell">'+glyph(pl.name)+'<div style="min-width:0"><b class="cell-main">'+esc(pl.name)+'</b><div class="cell-sub mono">'+esc(pl.id)+'</div></div></div></td>'
      +'<td data-label="来源">'+origin+'</td>'
      +'<td data-label="状态">'+status+'</td>'
      +'<td data-label="签到方式">'+esc(pl.checkinInfo||'不支持')+'</td>'
      +'<td data-label="能力">'+caps+'</td>'
      +'<td data-label="说明"><span class="cell-sub">'+esc((pl.ui&&pl.ui.loginHint)||'')+'</span></td>'
      +'<td data-label="操作"><div class="row-actions">'+ops+'</div></td></tr>';
  }).join('');
  var html=pageHead('供应商','模型供应商由已加载的插件声明；这里可启停全部供应商，仅手动凭据型自定义供应商可删除。安装或卸载可执行插件请到「插件管理」。','<button class="btn" data-action="new-provider">'+icon('plus')+'登记自定义供应商</button><button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新</button><button class="btn primary" data-nav="pluginmgr">前往插件管理</button>');
  html+='<section class="card"><div class="card-head"><div><h3>已接入供应商</h3><p>供应商来自插件清单；内置/已安装插件不能在此删除，只能停用或前往「插件管理」操作；自定义供应商仅登记手动凭据元数据，删除不会自动清理已有账号记录。</p></div></div><div class="card-body" style="padding:0"><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>供应商</th><th>来源</th><th>状态</th><th>签到方式</th><th>能力</th><th>说明</th><th>操作</th></tr></thead><tbody>'+(rows||'<tr><td colspan="7" class="muted">暂无供应商</td></tr>')+'</tbody></table></div></div></section>';
  return html;
}

async function renderModels(){var payload=await api('/api/platform/upstreams');cache.upstreams=rows(payload);var local={ok:false,configured:false,models:[],upstream:null};try{var lr=await api('/api/platform/model-gateway/local');local=Object.assign(local,lr||{})}catch(e){}var catalog={entries:[],summary:{total:0,exposed:0,merged:0,platforms:[]}};try{var cr=await api('/api/platform/models');catalog=cr||catalog}catch(e){};cache.catalog=catalog;var amf={entries:[],lastProbe:null};try{var afr=await api('/api/platform/account-models');amf=afr||amf}catch(e){};var autoModes={modes:[]};try{var am=await api('/api/platform/auto-modes');autoModes=am||autoModes}catch(e){};cache.autoModes=autoModes;var html=pageHead('模型与路由','模型目录由已加载插件自动注册，可按平台绑定合并暴露；下方同时管理直连上游与访问控制。','<button class="btn" data-action="sync-local-gateway">'+icon('sync')+'拉取外部网关模型</button><button class="btn primary" data-action="new-upstream">'+icon('plus')+'新增上游</button>');var webSearch={enabled:true,workbuddyAccounts:0,workbuddyReady:0,defaultLimit:10,defaultAgentic:false};try{var wsr=await api('/api/platform/web-search/status');webSearch=Object.assign(webSearch,wsr||{})}catch(e){}cache.webSearch=webSearch;html+=renderWebSearchPanel(webSearch);html+=renderAutoModesPanel(autoModes);html+=renderAccountModelFreezePanel(amf);html+=renderModelCatalogPanel(catalog);html+=renderLocalGatewayPanel(local);html+=upstreamsTable(cache.upstreams);return html}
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
  html+='<section class="card" style="margin-top:16px"><div class="card-head"><div><h3>MCP 客户端 API Key</h3><p>用于 MCP 客户端访问查询与凭据接口，与网关虚拟 Key 分开管理 · <b>冻结</b>=立即失效但保留记录，可随时<b>恢复</b>；<b>删除</b>=永久移除</p></div><button class="btn primary small-btn" data-action="mcp-key-new">'+icon('plus',14)+'新建 MCP Key</button></div><div class="card-body" style="padding:0">'+mcpKeysTable(mcpList)+'</div></section>';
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
      +'<td data-label="来源">'+(p.builtin?'<span class="badge no-dot">内置只读</span>':'<span class="badge info no-dot">用户安装</span>')+'</td>'
      +'<td data-label="状态">'+boolBadge(enabled,'已启用','已停用')+(errs[p.id]?'<div class="cell-sub" style="color:var(--red)">'+esc(errs[p.id])+'</div>':'')+'</td>'
      +'<td data-label="操作"><div class="row-actions"><button class="btn small-btn subtle" data-action="plugin-detail" data-id="'+esc(p.id)+'" title="查看/编辑插件源码与 UI 模块">'+icon('edit',12)+'源码</button>'
      +'<button class="btn small-btn subtle" data-action="plugin-config" data-id="'+esc(p.id)+'" title="在线修改插件配置（按 configSchema 校验）">'+icon('settings',12)+'配置</button>'
      +'<button class="btn small-btn subtle" data-action="plugin-toggle" data-id="'+esc(p.id)+'" data-flag="'+(enabled?'0':'1')+'">'+(enabled?'停用':'启用')+'</button>'
      +(!p.builtin?'<button class="btn small-btn danger" data-action="plugin-uninstall" data-id="'+esc(p.id)+'">卸载</button>':'')+'</div></td></tr>';
  }).join('');
  var html=pageHead('插件管理','管理服务端 Python 插件：安装、启停、卸载与热重载；内置插件只读（可启停、不可卸载）。','<button class="btn primary" data-action="plugin-install">'+icon('plus')+'安装插件</button>');
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>插件列表</h3><p>共 '+fmt(list.length)+' 个插件 · '+Object.keys(errs||{}).length+' 个加载错误</p></div><button class="btn small-btn" data-action="plugin-reload">'+icon('refresh')+'重载插件</button></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>插件</th><th>能力</th><th>路由</th><th>来源</th><th>状态</th><th>操作</th></tr></thead><tbody>'+(rows||'<tr><td colspan="6" class="muted">暂无插件</td></tr>')+'</tbody></table></div></section>';
  var failedIds=Object.keys(errs||{}).filter(function(k){return !list.some(function(p){return p.id===k;});});
  if(failedIds.length){var detmap=(d&&d.errorDetails)||{};var failHtml=failedIds.map(function(k){var det=detmap[k]||{};return '<div style="padding:10px 0;border-top:1px solid rgba(255,255,255,.06)"><b class="mono">'+esc(k)+'</b> <span class="badge no-dot">'+esc(det.stage||'error')+'</span>'+(det.quarantined?' <span class="badge no-dot">已隔离·等待修复</span>':'')+'<div class="mono" style="color:var(--red);white-space:pre-wrap;margin-top:6px">'+esc(errs[k])+'</div>'+(det.traceback?'<details style="margin-top:6px"><summary class="muted">堆栈详情</summary><pre class="mono" style="white-space:pre-wrap;font-size:11px;overflow:auto">'+esc(det.traceback)+'</pre></details>':'')+'</div>';}).join('');html+='<section class="card" style="margin-bottom:16px;border-color:rgba(255,122,156,.35)"><div class="card-head"><div><h3>加载失败 / 已隔离插件</h3><p>加载或启动校验失败后会屏蔽该插件并写入 data/plugin-errors.log；修复源码并重载后自动解除隔离重新校验</p></div></div><div class="card-body">'+failHtml+'</div></section>';}
  html+='<section class="card"><div class="card-head"><div><h3>前端 Slot 扩展点</h3><p>UI 插件可通过 slots 导出挂载到这些位置</p></div></div><div class="card-body"><div class="model-list">'+(slots.map(function(s){return '<span class="model-tag">'+esc(s.name)+' · '+esc(s.description||'')+'</span>'}).join('')||'<span class="muted">无</span>')+'</div></div></section>';
  html+='<section class="card" id="dsh-plugins-section"><div class="card-head"><div><h3>DSH 模型供应插件</h3><p>安装与管理本机 DSH 的 WorkBuddy / Trae 供应插件；不在中转平台部署 DSH；「配置」直接打开插件自带配置页面。</p></div><button class="btn small-btn" data-action="dsh-plugin-sync">'+icon('refresh')+'刷新状态</button></div><div class="card-body" id="dsh-plugins-body"><span class="muted">加载中…</span></div></section>';
  setTimeout(loadDshPluginsSection,0);
  return html;
}

// ================= DSH 模型供应插件（安装 / 管理 / 前端 Slot 显示兼容）=================
var DSH_PLUGIN_STATE=null;var DSH_UI_LOADED={};
async function loadDshPluginsSection(){
  var box=document.getElementById('dsh-plugins-body');if(!box)return;
  try{
    var st=await api('/api/dsh-plugins/status');var cat=await api('/api/dsh-plugins/catalog');
    DSH_PLUGIN_STATE=st;
    var mode=st.bridgeMode||'off';
    var head='<div class="field-help" style="margin-bottom:10px">桥接模式：<b>'+esc(mode)+'</b>'+(st.writable?' · 可写':' · 只读（未配置 DSH_PROFILE_DIR / DSH_SSH_ALIAS，写操作会返回 503）')
      +' · DSH 版本 '+esc(st.dsVersion||'-')+' · Profile '+esc(st.profileDir||'-')+'</div>';
    var rows=(cat.plugins||[]).map(function(p){
      var cur=(st.installed||[]).find(function(x){return x.id===p.id})||{};
      var on=!!cur.enabled;
      return '<tr data-label="'+esc(p.id)+'"><td data-label="插件"><div class="cell-main">'+esc(p.name||p.id)+'</div><div class="cell-sub mono">'+esc(p.id)+' · v'+esc(cur.version||p.installedVersion||'-')+'</div></td>'
        +'<td data-label="Provider 路由">'+esc((p.providerRoutes||[]).join(', '))+'</td>'
        +'<td data-label="engines.dsh"><span class="mono">'+esc(p.enginesDsh||'未声明')+'</span></td>'
        +'<td data-label="状态">'+(on?'<span class="badge ok no-dot">已启用</span>':(cur.installed?'<span class="badge warn no-dot">已安装·停用</span>':'<span class="badge no-dot">未安装</span>'))
        +(p.compatible===false?' <span class="badge no-dot">版本不兼容</span>':'')+'</td>'
        +'<td data-label="操作"><div class="row-actions">'
        +(cur.installed?'':'<button class="btn small-btn primary" data-action="dsh-plugin-install" data-id="'+esc(p.id)+'">安装</button>')
        +(cur.installed?'<button class="btn small-btn subtle" data-action="dsh-plugin-toggle" data-id="'+esc(p.id)+'" data-flag="'+(on?'0':'1')+'">'+(on?'停用':'启用')+'</button>':'')
        +(cur.installed?'<button class="btn small-btn subtle" data-action="dsh-plugin-config" data-id="'+esc(p.id)+'">配置</button>':'')
        +(cur.installed?'<button class="btn small-btn subtle" data-action="dsh-plugin-update" data-id="'+esc(p.id)+'">更新</button>':'')
        +(cur.installed?'<button class="btn small-btn danger" data-action="dsh-plugin-uninstall" data-id="'+esc(p.id)+'">卸载</button>':'')
        +'</div></td></tr>';
    }).join('');
    box.innerHTML=head+'<div class="table-wrap"><table class="table responsive-table"><thead><tr><th>插件</th><th>Provider 路由</th><th>engines.dsh</th><th>状态</th><th>操作</th></tr></thead><tbody>'+(rows||'<tr><td colspan="5" class="muted">暂无可管理的 DSH 插件</td></tr>')+'</tbody></table></div>';
  }catch(e){box.innerHTML='<div class="field-help" style="color:var(--red)">读取 DSH 插件状态失败：'+esc(e.message||String(e))+'</div>'}
}
// DSH 主题变量 → 控制台主题变量的映射（DSH 组件按 --dsw-alias-* 取色）
var DSH_THEME_CSS='.dsh-slot-host,.dsh-settings-host{--dsw-alias-brand-primary:var(--accent,#3b82f6);--dsw-alias-bg-layer-1:var(--panel,#141821);--dsw-alias-bg-layer-2:var(--panel-2,#1b2029);--dsw-alias-bg-layer-3:var(--panel-3,#222834);--dsw-alias-border-l1:rgba(255,255,255,.12);--dsw-alias-border-l2:rgba(255,255,255,.2);--dsw-alias-label-primary:var(--text,#e6e8ec);--dsw-alias-label-secondary:rgba(230,232,236,.78);--dsw-alias-label-tertiary:rgba(230,232,236,.55);--dsw-alias-label-dimmed:rgba(230,232,236,.4);--dsw-alias-radius:10px;color:var(--text,#e6e8ec);font-size:13px}';

var DSH_UI_LOADED={};
async function loadDshPluginUi(id){
  if(!window.DshClientShim)return null;
  if(DSH_UI_LOADED[id])return DSH_UI_LOADED[id];
  var rec=await window.DshClientShim.loadDshClient(id);
  DSH_UI_LOADED[id]=rec;
  return rec;
}
async function openDshSettingsPage(id){
  try{await loadDshPluginUi(id);}catch(e){toast('插件前端加载失败',e.message||String(e),'error');return}
  var body='<div class="modal-body" style="max-height:72vh;overflow:auto">'
    +'<style>'+DSH_THEME_CSS+'</style>'
    +'<div id="dsh-settings-root" class="dsh-settings-host"><div class="muted">加载插件配置界面…</div></div>'
    +'<details style="margin-top:16px"><summary class="muted" style="cursor:pointer">高级：原始配置 JSON（cordis.patch.yml 对应行）</summary>'
    +'<div class="field" style="margin-top:8px"><textarea id="dsh-settings-json" rows="10" class="mono" style="font-size:11px"></textarea></div>'
    +'<div class="form-actions"><button type="button" class="btn subtle" data-modal-close>关闭</button><button type="button" class="btn primary" id="dsh-settings-save">保存 JSON</button></div>'
    +'</details></div>';
  modal({title:'DSH 配置页面 · '+id,subtitle:'插件自带配置界面（DSH Client Slot）· 保存即写入本机 DSH profile',body:body,wide:true});
  setTimeout(async function(){
    var root=document.getElementById('dsh-settings-root');
    if(root){
      var ok=window.DshClientShim&&window.DshClientShim.mountSlot(root,'settings.section',id);
      if(!ok)root.innerHTML='<div class="muted">该插件未提供配置页 slot，或前端缺少 React 运行时。</div>';
    }
    var ta=document.getElementById('dsh-settings-json');
    if(ta){try{var r=await api('/api/dsh-plugins/'+pathId(id)+'/config');ta.value=JSON.stringify((r&&r.config)||{},null,2);}catch(e){}}
  },80);
  var save=document.getElementById('dsh-settings-save');
  if(save)save.addEventListener('click',async function(){
    try{
      var ta=document.getElementById('dsh-settings-json');var obj=JSON.parse(ta.value||'{}');
      var res=await api('/api/dsh-plugins/'+pathId(id)+'/config',{method:'PUT',body:{config:obj}});
      if(!res.ok)throw new Error(res.error||'保存失败');
      toast('配置已写入 DSH profile',id);
      if(window.DshClientShim&&window.DshClientShim.scopes[id]&&window.DshClientShim.scopes[id].refresh)window.DshClientShim.scopes[id].refresh();
    }catch(e){toast('保存失败',e.message||String(e),'error')}
  });
}

/** 按插件 configSchema 生成配置表单（string/number/integer/boolean/enum/object/array）。 */
function pluginConfigFormHtml(schema, config){
  var props=(schema&&schema.properties)||{};
  var keys=Object.keys(props);
  if(!keys.length)return '<p class="muted">该插件未声明 configSchema，无需配置。</p>';
  var required=Array.isArray(schema&&schema.required)?schema.required:(schema&&schema.required?[schema.required]:[]);
  return '<div class="form-grid">'+keys.map(function(k){
    var spec=props[k]||{};
    var v=config&&config[k]!==undefined?config[k]:(spec.default!==undefined?spec.default:'');
    var id='pcfg-'+k.replace(/[^a-zA-Z0-9_-]/g,'_');
    var label=esc(spec.title||k)+(required.indexOf(k)>=0?' <span class="req">*</span>':'');
    var help=spec.description?'<div class="field-help">'+esc(spec.description)+'</div>':'';
    var ctl;
    if(Array.isArray(spec.enum)){
      ctl='<select id="'+id+'" data-cfg-key="'+esc(k)+'" data-cfg-type="string">'+spec.enum.map(function(o){return '<option value="'+esc(o)+'" '+(String(o)===String(v)?'selected':'')+'>'+esc(o)+'</option>'}).join('')+'</select>';
    } else if(spec.type==='boolean'){
      ctl='<label class="check"><input type="checkbox" id="'+id+'" data-cfg-key="'+esc(k)+'" data-cfg-type="boolean" '+(v?'checked':'')+'>启用</label>';
    } else if(spec.type==='integer'||spec.type==='number'){
      ctl='<input type="number" id="'+id+'" data-cfg-key="'+esc(k)+'" data-cfg-type="'+spec.type+'" value="'+esc(v)+'"'+(spec.minimum!==undefined?' min="'+esc(spec.minimum)+'"':'')+(spec.maximum!==undefined?' max="'+esc(spec.maximum)+'"':'')+'>';
    } else if(spec.type==='object'||spec.type==='array'){
      ctl='<textarea id="'+id+'" data-cfg-key="'+esc(k)+'" data-cfg-type="'+spec.type+'" rows="4" class="mono" style="font-size:11px">'+esc(JSON.stringify(v===undefined?(spec.type==='array'?[]:{}):v,null,2))+'</textarea>';
    } else {
      ctl='<input type="text" id="'+id+'" data-cfg-key="'+esc(k)+'" data-cfg-type="'+(spec.type==='string'?'string':'string')+'" value="'+esc(v)+'">';
    }
    return '<div class="field'+(spec.type==='object'||spec.type==='array'?' full':'')+'"><label for="'+id+'">'+label+'</label>'+ctl+help+'</div>';
  }).join('')+'</div>';
}

/** 从配置表单收集值（按 data-cfg-type 转类型）。 */
function collectPluginConfig(root){
  var out={};
  root.querySelectorAll('[data-cfg-key]').forEach(function(el){
    var k=el.getAttribute('data-cfg-key'), t=el.getAttribute('data-cfg-type'), v;
    if(t==='boolean')v=el.checked;
    else if(t==='integer'){if(el.value==='')return;v=parseInt(el.value,10);if(isNaN(v))throw new Error('配置项 '+k+' 需要整数')}
    else if(t==='number'){if(el.value==='')return;v=Number(el.value);if(isNaN(v))throw new Error('配置项 '+k+' 需要数字')}
    else if(t==='object'||t==='array'){
      var txt=String(el.value||'').trim();
      if(!txt){v=t==='array'?[]:{}}
      else {try{v=JSON.parse(txt)}catch(e){throw new Error('配置项 '+k+' 不是合法 JSON：'+e.message)}}
    }
    else v=el.value;
    out[k]=v;
  });
  return out;
}

async function renderSecurity(){
  var st=await api('/api/security/status');
  var loc=await api('/api/security/i18n?lang=zh');
  var html=pageHead('安全与扩展','认证与数据库基础状态、扩展能力入口；扩展项以服务端实际返回为准。','<button class="btn" data-action="refresh-view">'+icon('refresh')+'刷新</button>');
  html+='<section class="kpi-grid" style="margin-bottom:16px">'
    +'<article class="card kpi"><div class="kpi-top"><span>缓存模式</span></div><div class="kpi-value" style="font-size:20px">'+esc(st.cacheMode||'memory')+'</div><div class="kpi-foot">当前运行配置</div></article>'
    +'<article class="card kpi"><div class="kpi-top"><span>数据库驱动</span></div><div class="kpi-value" style="font-size:20px">'+esc(st.dbDriver||'mysql')+'</div><div class="kpi-foot">当前连接的数据源</div></article>'
    +'<article class="card kpi"><div class="kpi-top"><span>RBAC 规则</span></div><div class="kpi-value">'+fmt((st.rbacRules||[]).length)+'</div><div class="kpi-foot">subject · resource · action</div></article>'
    +'<article class="card kpi"><div class="kpi-top"><span>任务插件</span></div><div class="kpi-value">'+fmt((st.taskPlugins||[]).length)+'</div><div class="kpi-foot">当前已注册任务插件</div></article></section>';
  var srows=(st.sessions||[]).slice(0,20).map(function(x){return '<tr><td data-label="SID">'+esc(String(x.sid||'').slice(0,12))+'</td><td data-label="用户">'+esc(x.user)+'</td><td data-label="方式">'+esc(x.login_method||'')+'</td><td data-label="IP">'+esc(x.ip||'')+'</td><td data-label="到期">'+esc(dt(x.expires_at))+'</td><td data-label="状态">'+(x.revoked?'<span class="badge bad no-dot">已撤销</span>':'<span class="badge ok no-dot">有效</span>')+'</td></tr>'}).join('');
  var rrows=(st.reservations||[]).slice(0,20).map(function(x){return '<tr><td data-label="ID">'+esc(String(x.id||'').slice(0,10))+'</td><td data-label="账号">'+esc(x.owner||'')+'</td><td data-label="模型">'+esc(x.model||'')+'</td><td data-label="预扣">'+fmt(x.reserved)+'</td><td data-label="结算">'+fmt(x.settled)+'</td><td data-label="状态">'+esc(x.status||'')+'</td></tr>'}).join('');
  var prows=(st.taskPlugins||[]).map(function(p){return '<tr><td data-label="Key">'+esc(p.key)+'</td><td data-label="名称">'+esc(p.name)+'</td><td data-label="模型">'+esc((p.models||[]).join(', '))+'</td><td data-label="路由">'+fmt((p.routes||[]).length)+'</td></tr>'}).join('');
  var rbrows=(st.rbacRules||[]).map(function(r){return '<tr><td>'+esc(r.subject)+'</td><td>'+esc(r.resource)+'</td><td>'+esc(r.action)+'</td></tr>'}).join('');
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>登录会话控制面</h3><p>JWT 短效 Access Token + HttpOnly Refresh Cookie 轮换</p></div><div class="row-actions"><button class="btn small-btn" data-action="security-totp">'+icon('key',12)+'设置 TOTP</button><button class="btn small-btn" data-action="security-passkey">'+icon('shield',12)+'注册 Passkey</button><button class="btn small-btn" data-action="security-oauth">'+icon('route',12)+'OAuth PKCE</button></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>SID</th><th>用户</th><th>方式</th><th>IP</th><th>到期</th><th>状态</th></tr></thead><tbody>'+(srows||'<tr><td colspan="6" class="muted">暂无会话</td></tr>')+'</tbody></table></div></section>';
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>计费结算单（预扣费 / 结算 / 退款）</h3><p>按上游实际积分 1:1 结算</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>ID</th><th>账号</th><th>模型</th><th>预扣</th><th>结算</th><th>状态</th></tr></thead><tbody>'+(rrows||'<tr><td colspan="6" class="muted">暂无结算单</td></tr>')+'</tbody></table></div></section>';
  html+='<section class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>RBAC 策略</h3><p>subject / resource / action</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>Subject</th><th>Resource</th><th>Action</th></tr></thead><tbody>'+rbrows+'</tbody></table></div></section>';
  html+='<section class="card"><div class="card-head"><div><h3>任务插件</h3><p>由安全与扩展接口返回的任务插件清单；未注册时为空</p></div></div><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>Key</th><th>名称</th><th>模型</th><th>路由数</th></tr></thead><tbody>'+(prows||'<tr><td colspan="4" class="muted">暂无任务插件</td></tr>')+'</tbody></table></div></section>';
  return html;
}


async function loadSystemVersion(){
  var box=document.getElementById('sys-version-box');if(!box)return;
  try{var v=await api('/api/system/version');box.innerHTML='<div class="cell-main">Credit Atlas v'+esc(String(v.version||'-'))+'</div><div class="cell-sub mono">'+esc(String(v.commit||'未记录提交'))+' · 指纹 '+esc(String(v.files||0))+' 文件</div>';}catch(e){box.innerHTML='<span class="muted">版本信息不可用</span>'}
}
async function checkSystemUpdate(btn){
  var box=document.getElementById('sys-update-box');if(!box)return;
  box.innerHTML='<span class="muted">检测中…</span>';
  try{var r=await api('/api/system/update/check?force=1');if(!r.ok){box.innerHTML='<span class="muted">检测失败：'+esc(String(r.error||''))+'</span>';return}
    if(r.updateAvailable){var n=(r.latest&&r.latest.notes)?('<pre style="white-space:pre-wrap;font-size:11px;max-height:160px;overflow:auto">'+esc(r.latest.notes)+'</pre>'):'';box.innerHTML='<span class="badge warn no-dot">发现新版本 '+esc(String(r.latest.version))+'</span>'+n}
    else{box.innerHTML='<span class="badge ok no-dot">已是最新</span>'}
  }catch(e){box.innerHTML='<span class="muted">检测失败：'+esc(e.message||String(e))+'</span>'}
}

async function renderSettings(){var s=await api('/api/platform/settings')||{};if(s.data&&typeof s.data==='object')s=s.data;var origins=Array.isArray(s.allowedOrigins)?s.allowedOrigins.join('\n'):(s.allowedOrigins||'');var html=pageHead('系统设置','调整全局自动化开关、默认网关与数据采集运维。','');html+='<form id="settings-form" class="settings-layout" novalidate><section class="card settings-section"><h3>平台偏好</h3><p>保存后立即提交至服务端，请核对公开地址和跨域来源。</p><div class="settings-group"><h4>自动化任务</h4><p class="field-help" style="margin-top:-8px">自动签到与自动续期开关已移至「账号管理 → 自动管理」；轮换规则在「轮换策略」页面；这里仅保留网关与路由相关设置。</p></div><div class="settings-group"><h4>联网搜索</h4><label class="check" style="margin-bottom:10px"><input type="checkbox" name="webSearchEnabled" '+(s.webSearchEnabled!==false?'checked':'')+'>启用独立联网搜索 API（/v1/search）</label><div class="field-help" style="margin-top:-6px;margin-bottom:10px">直接调用 WorkBuddy 搜索接口返回结果列表，不经过模型对话、不消耗模型 token；关闭后 /v1/search 返回 403 web_search_disabled。</div><div class="settings-inline" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;max-width:540px;margin-bottom:10px"><div class="field"><label for="ws-limit">默认返回条数（1-20）</label><input id="ws-limit" name="webSearchDefaultLimit" type="number" min="1" max="20" value="'+esc(String(s.webSearchDefaultLimit||10))+'"></div><div class="field"><label for="ws-agentic">默认搜索模式</label><select id="ws-agentic" name="webSearchDefaultAgentic"><option value="0" '+(s.webSearchDefaultAgentic!==true?'selected':'')+'>精简（仅结果列表，快）</option><option value="1" '+(s.webSearchDefaultAgentic===true?'selected':'')+'>综述（带引用总结，较慢）</option></select></div></div><div class="field-help" style="margin-top:-4px">调用方仍可在单次请求中用 <code>agentic:true/false</code>、<code>limit:1-20</code> 覆盖。</div></div><div class="settings-group"><h4>授权后的自动动作（WorkBuddy 账号易被上游风控，建议先关）</h4><label class="check" style="margin-bottom:14px"><input type="checkbox" name="probeAfterGrantEnabled" '+(s.probeAfterGrantEnabled!==false?'checked':'')+'>授权 / 导入成功后立即探活（关闭后：新号在第一次真实对话前不向上游发任何请求）</label><label class="check" style="margin-bottom:14px"><input type="checkbox" name="checkinAfterGrantEnabled" '+(s.checkinAfterGrantEnabled!==false?'checked':'')+'>授权 / 导入成功后立即签到（关闭后：新号不自动领取当日签到额度）</label><label class="check" style="margin-bottom:14px"><input type="checkbox" name="modelProbeEnabled" '+(s.modelProbeEnabled!==false?'checked':'')+'>后台定时巡检账号（关闭后：不再周期性探活所有账号）</label><div class="field-help" style="margin-top:-8px;margin-bottom:10px">上游会把「刚授权就连续打 billing 端点」识别成异常行为并吊销该账号的 API 会话。排查账号可用性时建议全部关闭，改用「账号管理 → 检测」按需手动检测。</div></div><div class="settings-group"><h4>网关与路由</h4><label class="check" style="margin-bottom:14px"><input type="checkbox" name="gatewayEnabled" '+(s.gatewayEnabled?'checked':'')+'>启用统一模型网关</label><label class="check" style="margin-bottom:14px"><input type="checkbox" name="workbuddyDirectEnabled" '+(s.workbuddyDirectEnabled?'checked':'')+'>WorkBuddy 直连模式（按账号轮换，用账号自己的凭据直连平台调用免费模型）</label><div class="field-help" style="margin-top:-8px;margin-bottom:10px">开启后，WorkBuddy 平台的模型请求由本服务用各账号自己的 vault 凭据直连 WorkBuddy 官方接口，按「账号轮换逻辑」挑号，失败自动换下一个账号。</div><div class="field" style="max-width:320px;margin-bottom:10px"><label for="wb-direct-scope">直连范围</label><select id="wb-direct-scope" name="workbuddyDirectScope"><option value="free" '+(String(s.workbuddyDirectScope||'free')==='free'?'selected':'')+'>仅 0 倍率免费模型（推荐，不耗积分）</option><option value="all" '+(String(s.workbuddyDirectScope||'free')==='all'?'selected':'')+'>全部 WorkBuddy 模型（付费模型会消耗账号积分）</option></select></div><label class="check" style="margin-bottom:14px"><input type="checkbox" name="deepseekWebDirectEnabled" '+(s.deepseekWebDirectEnabled?'checked':'')+'>DeepSeek web端直连模式（按账号轮换，用 web 端登录态直连官方接口调用免费模型）</label><div class="field-help" style="margin-top:-8px;margin-bottom:10px">开启后，DeepSeek web端模型的请求由本服务用各账号的 userToken + 设备身份直连官方接口，按账号轮换挑号，失败自动换下一个账号。</div><div class="field" style="max-width:320px"><label for="web-up-timeout">Web 上游请求超时（毫秒）</label><input id="web-up-timeout" name="webUpstreamTimeoutMs" type="number" min="5000" max="300000" step="1000" value="'+esc(String(s.webUpstreamTimeoutMs||300000))+'"></div><div class="field"><label for="default-strategy">默认路由策略</label><input id="default-strategy" name="defaultStrategy" maxlength="80" value="'+esc(s.defaultStrategy||'')+'" placeholder="例如 priority / round-robin"></div></div><div class="settings-group"><h4>服务地址（当前仅内网）</h4><div class="field"><label for="public-url">服务地址</label><input id="public-url" name="publicBaseUrl" type="url" value="'+esc(s.publicBaseUrl||'')+'" placeholder="https://credit.example.com"></div><div class="field full"><label for="allowed-origins">允许的跨域来源</label><textarea id="allowed-origins" name="allowedOrigins" placeholder="https://console.example.com">'+esc(origins)+'</textarea><div class="field-help">每行一个来源，也支持英文逗号分隔；留空表示不额外开放。</div></div></div><div class="form-actions"><button type="submit" class="btn primary">'+icon('checkin')+'保存设置</button></div></section><aside class="settings-aside"><div class="card settings-note"><b>配置生效范围</b>这些选项作用于整个账号池与网关，不是单个账号的局部偏好。<ul><li>账号级开关请在账号池调整</li><li>上游路由请在模型与路由维护</li><li>历史用量数据与新版页面实时同步</li></ul></div><div class="card settings-note"><b>凭据维护</b><p>账号凭据在「账号管理」页添加、续期或删除；控制台只展示脱敏状态，不展示原始访问令牌。</p><a class="btn block" href="#/accounts">前往账号管理</a></div><div class="card settings-note"><b>版本与更新</b><div id="sys-version-box" style="margin-top:8px"><span class="muted">读取中…</span></div><div style="display:flex;gap:8px;margin-top:10px"><button type="button" class="btn small-btn" data-action="check-update">检测更新</button></div><div id="sys-update-box" style="margin-top:8px"></div></div></aside></form>';
  var keyRes=await api('/api/keys');state.mcpKeys=rows(keyRes);
  html+='<section class="card settings-section" style="margin-top:16px"><h3>数据采集与运维</h3><p>积分采集、MCP 密钥与独立设备登录集中管理。</p>'
    +'<div class="settings-group"><h4>积分采集</h4><div class="row-actions" style="justify-content:flex-start"><button type="button" class="btn primary" data-action="poll-now">'+icon('sync')+'立即采集一次</button></div><div class="field-help">采集已启用供应商插件的积分与余额，写入账本；数据源多时可能需要数十秒。</div></div>'
    +'<div class="settings-group"><h4>MCP 客户端 API Key</h4><p class="field-help">用于 MCP 客户端访问查询与凭据接口，与网关虚拟密钥分开管理。</p><div class="row-actions" style="justify-content:flex-start;margin-bottom:10px"><button type="button" class="btn" data-action="mcp-key-new">'+icon('plus')+'新建 MCP Key</button></div>'+mcpKeysTable(state.mcpKeys||[])+'</div>'
    +'</section>';setTimeout(loadSystemVersion,0);return html}

function openAccountRotationForm(){
  api('/api/platform/account-rotation').then(function(res){
    var st=(res&&res.state)||[];
    var rows=st.length?st.map(function(x){return '<tr><td><div class="mono" style="font-size:11px">'+esc(x.key||'')+'</div></td><td>'+esc(String(x.successCount||0))+'</td><td>'+esc(String(x.failureCount||0))+'</td><td>'+esc(String(x.consecutiveFailures||0))+'</td><td class="mono">'+(x.cooldownUntil&&x.cooldownUntil>Date.now()?esc(new Date(x.cooldownUntil).toLocaleString('zh-CN')):'—')+'</td></tr>'}).join(''):'<tr><td colspan="5" class="muted">还没有轮换记录：执行一次账号签到/刷新后产生。</td></tr>';
    modal({title:'账号轮换运行态',subtitle:'成功清零连续失败并解除冷却；失败达到阈值后按设置时间冷却，冷却中账号不再被选中。',wide:true,body:'<div class="modal-body"><div class="table-wrap"><table class="table responsive-table"><thead><tr><th>账号键</th><th>成功</th><th>失败</th><th>连续失败</th><th>冷却截止</th></tr></thead><tbody>'+rows+'</tbody></table></div></div><div class="form-actions"><button type="button" class="btn subtle" data-modal-close>关闭</button></div>'});
  }).catch(function(e){toast('加载失败',e.message||String(e),'error')});
}

function openProviderForm(){
  var fields='<div class="form-grid">'
    +'<div class="field"><label for="pv-id">供应商 ID <span class="req">*</span></label><input id="pv-id" name="id" required maxlength="32" pattern="[a-zA-Z0-9_-]+" placeholder="仅小写字母/数字/-/_，例如 myprovider"></div>'
    +'<div class="field"><label for="pv-name">显示名称 <span class="req">*</span></label><input id="pv-name" name="name" required maxlength="40" placeholder="例如 MyProvider"></div>'
    +'<div class="field"><label for="pv-color">主题色</label><input id="pv-color" name="color" type="text" maxlength="16" value="#8fb4ff" placeholder="#8fb4ff"></div>'
    +'<div class="field"><label for="pv-glyph">图标字母</label><input id="pv-glyph" name="glyph" type="text" maxlength="4" placeholder="留空取名称前两字"></div>'
    +'<div class="field full"><label for="pv-note">备注</label><input id="pv-note" name="note" maxlength="200" placeholder="说明该供应商的用途"></div>'
    +'</div><p class="field-help">登记后可在「账号管理 → 添加账号」中选择该供应商并手动导入 accessToken。自定义供应商仅提供凭据池登记，不具备插件代码、模型自动注册、自动采集、签到或模型转发能力；如需完整能力，请在「插件管理」安装供应商插件。</p>';
  formModal({title:'登记自定义供应商',subtitle:'仅写入 providers.json 的供应商元数据，不安装或加载可执行插件，也不会自动注册模型',fields:fields,submitLabel:'登记供应商',onSubmit:async function(form){
    var fd=new FormData(form);
    var body={id:String(fd.get('id')||'').trim(),name:String(fd.get('name')||'').trim(),color:String(fd.get('color')||'').trim()||undefined,glyph:String(fd.get('glyph')||'').trim()||undefined,note:String(fd.get('note')||'').trim()};
    await api('/api/platform/providers',{method:'POST',body:body});
    closeModal();toast('供应商已登记','已加入自定义供应商列表，可在账号管理中手动导入该供应商账号。');await loadProviders();await loadView();
  }});
}

function openAccountForm(a){perform(null,function(){return api('/api/platform/upstreams').then(function(payload){cache.upstreams=rows(payload);var fields='<div class="form-grid"><div class="field full"><label>账号</label><input disabled value="'+esc(acctLabel(a)||a.id)+'" data-platform="'+esc(a.platform)+'"></div><div class="field"><label for="account-priority">路由优先级</label><input id="account-priority" name="priority" type="number" required min="0" max="100000" step="1" value="'+esc(n(a.priority))+'"></div><div class="field"><label for="account-weight">路由权重</label><input id="account-weight" name="weight" type="number" required min="0" max="100000" step="1" value="'+esc(n(a.weight,1))+'"></div><div class="field full"><label for="account-upstream">指定上游</label><select id="account-upstream" name="upstreamId"><option value="">跟随默认路由</option>'+cache.upstreams.map(function(u){return '<option value="'+esc(u.id)+'" '+(String(a.upstreamId)===String(u.id)?'selected':'')+'>'+esc(u.name||u.id)+'</option>'}).join('')+'</select></div><label class="check"><input type="checkbox" name="enabled" '+(a.enabled?'checked':'')+'>允许账号参与调度</label><label class="check"><input type="checkbox" name="checkinEnabled" '+((a.checkinEnabled!==undefined?a.checkinEnabled:a.checkin&&a.checkin.enabled)?'checked':'')+'>允许自动签到</label></div>';formModal({title:'编辑账号策略',subtitle:'仅更新调度与任务选项，不修改账号凭据。',fields:fields,onSubmit:async function(form){var fd=new FormData(form);var body={enabled:fd.has('enabled'),priority:Number(fd.get('priority')),weight:Number(fd.get('weight')),upstreamId:fd.get('upstreamId')||null,checkinEnabled:fd.has('checkinEnabled')};await api('/api/platform/accounts/'+pathId(a.id),{method:'PATCH',body:body});closeModal();toast('账号已更新','调度与签到策略已保存。');await reloadAccountsLocal(a.id)}})})}).catch(function(){})}
function openDeviceForm(a){var d=a.device||{};var mode=d.mode||a.deviceMode||'derived';var fields='<div class="radio-cards"><div class="radio-card"><input id="mode-derived" type="radio" name="mode" value="derived" '+(mode!=='custom'?'checked':'')+'><label for="mode-derived"><b>派生设备</b><span>由服务端根据账号生成稳定设备身份</span></label></div><div class="radio-card"><input id="mode-custom" type="radio" name="mode" value="custom" '+(mode==='custom'?'checked':'')+'><label for="mode-custom"><b>自定义设备</b><span>明确指定机器与会话标识</span></label></div></div><div id="custom-device-fields"><div class="field"><label for="machine-id">Machine ID <span class="req">*</span></label><input id="machine-id" name="machineId" maxlength="256" value="'+esc(d.machineId||'')+'" placeholder="自定义机器标识"></div><div class="field"><label for="session-id">Session ID <span class="req">*</span></label><input id="session-id" name="sessionId" maxlength="256" value="'+esc(d.sessionId||'')+'" placeholder="自定义会话标识"></div></div>';var form=formModal({title:'配置设备身份',subtitle:acctLabel(a)+' · 修改身份可能触发平台重新验证。',fields:fields,submitLabel:'保存设备身份',onSubmit:async function(f){var fd=new FormData(f);var selected=fd.get('mode');var body={mode:selected};if(selected==='custom'){body.machineId=String(fd.get('machineId')||'').trim();body.sessionId=String(fd.get('sessionId')||'').trim();if(!body.machineId||!body.sessionId)throw new Error('自定义模式必须填写 Machine ID 和 Session ID')}await api('/api/platform/accounts/'+pathId(a.id)+'/device',{method:'POST',body:body});closeModal();toast('设备身份已更新','服务端已接受新的设备配置。');await loadView()}});function toggleDevice(){var custom=form.elements.mode.value==='custom';$('#custom-device-fields',form).style.display=custom?'block':'none';$('#machine-id',form).required=custom;$('#session-id',form).required=custom}$$('input[name=mode]',form).forEach(function(r){r.addEventListener('change',toggleDevice)});toggleDevice()}
function openUpstreamForm(u){var editing=!!u;u=u||{};var types=['openai','anthropic','ofm','omniroute'];var models=Array.isArray(u.models)?u.models.join('\n'):(u.models||'');var fields='<div class="form-grid"><div class="field"><label for="up-name">上游名称 <span class="req">*</span></label><input id="up-name" name="name" required maxlength="128" value="'+esc(u.name||'')+'" placeholder="例如：生产 OpenAI"></div><div class="field"><label for="up-type">接口类型 <span class="req">*</span></label><select id="up-type" name="type" required>'+types.map(function(t){return '<option value="'+t+'" '+((u.type||'openai')===t?'selected':'')+' style="color:'+pcolor(t)+'">'+esc(platform(t))+'</option>'}).join('')+'</select></div><div class="field full"><label for="up-url">Base URL <span class="req">*</span></label><input id="up-url" name="baseUrl" type="url" required maxlength="2048" value="'+esc(u.baseUrl||'')+'" placeholder="https://api.example.com/v1"></div><div class="field full"><label for="up-key">API Key'+(editing?'（留空则保持不变）':' <span class="req">*</span>')+'</label><input id="up-key" name="apiKey" type="password" autocomplete="off" '+(editing?'':'required')+' maxlength="4096" value="" placeholder="'+(editing?'不修改现有密钥':'输入上游 API Key')+'"></div><div class="field"><label for="up-priority">优先级</label><input id="up-priority" name="priority" type="number" min="0" max="100000" step="1" required value="'+esc(n(u.priority))+'"></div><div class="field"><label for="up-weight">权重</label><input id="up-weight" name="weight" type="number" min="0" max="100000" step="1" required value="'+esc(n(u.weight,1))+'"></div><div class="field full"><label for="up-models">模型清单</label><textarea id="up-models" name="models" placeholder="每行一个模型 ID，也支持逗号分隔">'+esc(models)+'</textarea></div><label class="check full"><input type="checkbox" name="enabled" '+(u.enabled!==false?'checked':'')+'>启用此上游参与调度</label></div>';formModal({title:editing?'编辑模型上游':'新增模型上游',subtitle:'密钥仅用于本次安全提交，界面不会回显已保存的上游密钥。',fields:fields,wide:true,submitLabel:editing?'保存上游':'创建上游',onSubmit:async function(form){var fd=new FormData(form);var url=String(fd.get('baseUrl')||'').trim();var parsed;try{parsed=new URL(url)}catch(e){throw new Error('Base URL 必须是完整合法的 URL')}if(!/^https?:$/.test(parsed.protocol))throw new Error('Base URL 仅支持 http 或 https');var body={name:String(fd.get('name')).trim(),type:String(fd.get('type')),baseUrl:url,enabled:fd.has('enabled'),priority:Number(fd.get('priority')),weight:Number(fd.get('weight')),models:String(fd.get('models')||'').split(/[\n,]/).map(function(x){return x.trim()}).filter(Boolean)};var key=String(fd.get('apiKey')||'').trim();if(key)body.apiKey=key;await api(editing?'/api/platform/upstreams/'+pathId(u.id):'/api/platform/upstreams',{method:editing?'PATCH':'POST',body:body});closeModal();toast(editing?'上游已更新':'上游已创建',body.name+' 已写入路由配置。');await loadView()}})}
function openKeyForm(){var fields='<div class="field"><label for="key-name">密钥名称 <span class="req">*</span></label><input id="key-name" name="name" required maxlength="128" placeholder="例如：生产环境中继"></div><div class="form-grid"><div class="field"><label for="key-owner">所属用户（可选）</label><input id="key-owner" name="owner" maxlength="64" placeholder="留空=管理员自用；填用户名则按该用户积分扣费"></div><div class="field"><label for="key-rate">速率限制（次/分钟）</label><input id="key-rate" name="rateLimit" type="number" min="1" max="10000000" step="1" placeholder="留空不限制"></div><div class="field"><label for="key-budget">Token 预算</label><input id="key-budget" name="budgetTokens" type="number" min="1" max="1000000000000" step="1" placeholder="留空不限制"></div></div><div class="field"><label>访问范围</label><input value="relay（模型中继）" disabled></div>';formModal({title:'创建访问密钥',subtitle:'密钥明文仅在创建成功后的弹窗中显示一次。',fields:fields,submitLabel:'创建并显示密钥',onSubmit:async function(form){var fd=new FormData(form);var body={name:String(fd.get('name')).trim(),scopes:['relay']};if(String(fd.get('owner')||'').trim())body.owner=String(fd.get('owner')).trim();if(fd.get('rateLimit'))body.rateLimit=Number(fd.get('rateLimit'));if(fd.get('budgetTokens'))body.budgetTokens=Number(fd.get('budgetTokens'));var result=await api('/api/platform/virtual-keys',{method:'POST',body:body});var plain=result&&(result.key||result.token||result.virtualKey||result.secret||(result.data&&(result.data.key||result.data.token||result.data.virtualKey||result.data.secret)));if(plain)showSecret(plain,body.name);else{closeModal();toast('密钥已创建','服务端未返回明文，因此界面不生成或推测密钥。','warn')}await loadView()}})}
function showSecret(secret,name){var body='<div class="modal-body"><div class="once-note">'+icon('warning')+'<span>请立即复制并安全保存。关闭此窗口后，无法再次从本控制台查看完整密钥。</span></div><div class="secret-box"><label>'+esc(name)+' · API KEY</label><div class="secret-line"><input id="created-secret" readonly value="'+esc(secret)+'" aria-label="新建密钥明文"><button class="btn primary" data-action="copy-secret">'+icon('copy')+'复制密钥</button></div></div><p class="small muted">访问范围：relay。请避免将密钥写入代码仓库、日志或公开文档。</p></div><div class="form-actions"><button class="btn primary" data-modal-close>我已安全保存</button></div>';modal({title:'密钥创建成功',subtitle:'这是一次性明文展示',body:body})}
async function actionFor(action,id,btn){
if(action==='plugin-detail'){await perform(btn,async function(){
  var r=await api('/api/plugins/'+pathId(id)+'/detail');
  var body='<div class="modal-body">'
    +'<p class="field-help" style="margin-top:0">'+esc(r.plugin&&r.plugin.name||id)+' · '+esc(id)+((r.plugin&&r.plugin.version)?' · v'+esc(r.plugin.version):'')+(r.builtin?' · <span class="badge no-dot">内置只读</span>':' · <span class="badge info no-dot">用户安装</span>')+'</p>'
    +(r.builtin?'<div class="field-help" style="color:var(--amber);margin-bottom:8px">内置插件只读，不能直接修改；如需编辑，请在「安装插件」中用同 ID 安装用户目录副本覆盖。</div>':'')
    +'<div class="field"><label>后端插件源码（Python）</label><textarea id="pd-code" rows="16" class="mono" style="font-size:11px" '+(r.builtin?'readonly':'')+'>'+esc(r.code||'')+'</textarea>'+(r.file?'<div class="field-help">'+esc(r.file)+'</div>':'')+'</div>'
    +'<div class="field"><label>浏览器端 UI 模块（JavaScript）</label><textarea id="pd-uicode" rows="10" class="mono" style="font-size:11px" '+(r.builtin?'readonly':'')+'>'+esc(r.uiCode||'')+'</textarea>'+(!r.hasUi?'<div class="field-help">该插件当前没有 UI 模块；填入代码保存后会写入 plugins/ui/&lt;id&gt;.js。</div>':'')+'</div>'
    +'</div><div class="form-actions"><button type="button" class="btn subtle" data-modal-close>关闭</button>'
    +(!r.builtin?'<button type="button" class="btn primary" id="pd-save">保存并重载</button>':'')+'</div>';
  modal({title:'插件源码 · '+id,wide:true,body:body});
  var sv=document.getElementById('pd-save');
  if(sv)sv.addEventListener('click',async function(){
    var code=document.getElementById('pd-code').value,uicode=document.getElementById('pd-uicode').value;
    try{await perform(sv,async function(){
      var res=await api('/api/plugins/'+pathId(id),{method:'PUT',body:{code:code,uiCode:uicode}});
      if(res&&res.ok===false)throw new Error(res.error||'保存失败');
      toast('插件已更新','源码已保存并热重载。');closeModal();await loadView();
    })}catch(e){}
  });
});return}
if(action==='plugin-config'){await perform(btn,async function(){
  var r=await api('/api/plugins/'+pathId(id)+'/config');
  var body='<div class="modal-body"><p class="field-help" style="margin-top:0">'+esc(id)+' · 配置按插件 configSchema 校验，保存后热重载生效。</p>'+pluginConfigFormHtml(r.configSchema||{},r.config||{})+'</div><div class="form-actions"><button type="button" class="btn subtle" data-modal-close>取消</button><button type="button" class="btn primary" id="pc-save">保存配置</button></div>';
  modal({title:'插件配置 · '+id,wide:true,body:body});
  var sv=document.getElementById('pc-save');
  if(sv)sv.addEventListener('click',async function(){
    try{await perform(sv,async function(){
      var layer=sv.closest('.modal');
      var config=collectPluginConfig(layer);
      var res=await api('/api/plugins/'+pathId(id)+'/config',{method:'PUT',body:{config:config}});
      if(res&&res.ok===false)throw new Error(res.error||'保存失败');
      toast('插件配置已保存','');closeModal();await loadView();
    })}catch(e){}
  });
});return}
if(action==='plugin-toggle'){await perform(btn,async function(){var en=btn.getAttribute('data-flag')==='1';await api('/api/plugins/'+pathId(id)+'/'+(en?'enable':'disable'),{method:'POST',body:{}});toast(en?'插件已启用':'插件已停用','');await loadView()});return}
if(action==='plugin-uninstall'){confirmModal({title:'卸载插件',text:'确定卸载插件「'+id+'」吗？',confirmLabel:'确认卸载',danger:true,onConfirm:async function(){await api('/api/plugins/'+pathId(id),{method:'DELETE'});closeModal();toast('插件已卸载','');await loadView()}});return}
if(action==='plugin-reload'){await perform(btn,async function(){await api('/api/hot-reload/apply',{method:'POST',body:{}});toast('插件已重载','');await loadView()});return}
if(action==='dsh-plugin-sync'){await perform(btn,async function(){await loadDshPluginsSection();toast('DSH 插件状态已刷新','')});return}
if(action==='dsh-plugin-install'){await perform(btn,async function(){var cat=await api('/api/dsh-plugins/catalog');var p=(cat.plugins||[]).find(function(x){return x.id===id})||{};var r=await api('/api/dsh-plugins/install',{method:'POST',body:{id:id,source:(p.dshBundle&&p.dshBundle.source)||p.source||''}});if(!r.ok)throw new Error(r.error||'安装失败');toast('DSH 插件已安装',id);await loadView()});return}
if(action==='dsh-plugin-toggle'){await perform(btn,async function(){var en=btn.getAttribute('data-flag')==='1';var r=await api('/api/dsh-plugins/'+pathId(id)+'/'+(en?'enable':'disable'),{method:'POST',body:{}});if(!r.ok)throw new Error(r.error||'操作失败');if(!en&&window.DshClientShim)window.DshClientShim.unloadDshClient(id);delete DSH_UI_LOADED[id];toast(en?'DSH 插件已启用':'DSH 插件已停用','');await loadView()});return}
if(action==='dsh-plugin-config'){await perform(btn,async function(){await openDshSettingsPage(id)});return}
if(action==='dsh-plugin-update'){await perform(btn,async function(){var r=await api('/api/dsh-plugins/'+pathId(id)+'/update',{method:'POST',body:{}});if(!r.ok)throw new Error(r.error||'更新失败');toast('DSH 插件已更新',id);await loadView()});return}
if(action==='dsh-plugin-uninstall'){confirmModal({title:'卸载 DSH 插件',text:'确定从本机 DSH profile 卸载「'+id+'」吗？会保留备份。',confirmLabel:'确认卸载',danger:true,onConfirm:async function(){var r=await api('/api/dsh-plugins/'+pathId(id),{method:'DELETE'});if(!r.ok)throw new Error(r.error||'卸载失败');if(window.DshClientShim)window.DshClientShim.unloadDshClient(id);delete DSH_UI_LOADED[id];closeModal();toast('DSH 插件已卸载','');await loadView()}});return}
if(action==='plugin-install'){var fb='<div class="form-grid"><div class="field"><label>插件 ID</label><input id="pl-id" required placeholder="my-plugin"></div><div class="field full"><label>后端插件代码（Python）</label><textarea id="pl-code" rows="6" required placeholder="def on_load(ctx):\n    ctx.register_route(\&quot;GET\&quot;, \&quot;/api/plugins/my-plugin\&quot;, lambda request: {\&quot;ok\&quot;: True})\n\nplugin = {\&quot;id\&quot;: \&quot;my-plugin\&quot;, \&quot;name\&quot;: \&quot;My Plugin\&quot;, \&quot;version\&quot;: \&quot;1.0.0\&quot;, \&quot;apiVersion\&quot;: 1, \&quot;description\&quot;: \&quot;demo\&quot;, \&quot;capabilities\&quot;: [], \&quot;on_load\&quot;: on_load}"></textarea></div><div class="field full"><label>浏览器端 UI 模块（可选，JavaScript）</label><textarea id="pl-uicode" rows="4" placeholder="export function mount(root, ctx) {}"></textarea></div></div>';formModal({title:'安装插件',subtitle:'源码保存到 data/plugins（权限 0600）；安装后立即热加载，无需重启后端容器。',fields:fb,submitLabel:'安装',onSubmit:async function(form){var fd=new FormData(form);await api('/api/plugins',{method:'POST',body:{id:String(fd.get('id')||document.getElementById('pl-id').value).trim(),code:document.getElementById('pl-code').value,uiCode:document.getElementById('pl-uicode').value}});closeModal();toast('插件已安装','');await loadView()}});return}
if(action==='security-totp'){await perform(btn,async function(){var r=await api('/api/security/totp/setup',{method:'POST',body:{}});modal({title:'TOTP 双因素认证',body:'<div class="modal-body"><p>密钥：<code>'+esc(r.secret)+'</code></p><p>URI：<code>'+esc(r.uri)+'</code></p><p>当前验证码：<b>'+esc(r.code)+'</b></p><p>在验证器中添加后，输入 6 位码启用：</p><input id="totp-code" placeholder="6 位验证码" style="width:100%;padding:8px"></div><div class="form-actions"><button class="btn primary" id="totp-enable">启用 TOTP</button></div>'});var b=document.getElementById('totp-enable');if(b)b.addEventListener('click',async function(){var v=document.getElementById('totp-code').value;var rr=await api('/api/security/totp/enable',{method:'POST',body:{code:v}});toast('TOTP 已启用','');closeModal();await loadView()})});return}
if(action==='security-passkey'){await perform(btn,async function(){var r=await api('/api/security/passkey/challenge',{method:'POST',body:{}});toast('Passkey 挑战已生成',r.challenge.slice(0,12)+'…；请在支持 WebAuthn 的设备上完成注册。')});return}
if(action==='security-oauth'){await perform(btn,async function(){var r=await api('/api/security/oauth/start',{method:'POST',body:{}});toast('OAuth PKCE 已生成','state='+r.state+' · challenge='+String(r.codeChallenge).slice(0,16)+'…')});return}
if(action==='new-provider'){openProviderForm();return}
if(action==='toggle-provider'){var wp=(ALLPROVIDERS||[]).find(function(p){return String(p.id)===String(id)});var want=!(wp&&wp.enabled===false);await perform(btn,async function(){await api('/api/platform/providers/'+pathId(id),{method:'PATCH',body:{enabled:want}});toast(want?'已启用供应商':'已停用供应商',(wp&&wp.name||id)+' 已更新；账号与添加账号列表会自动跟随。');await loadProviders();await loadView()}).catch(function(){});return}
if(action==='delete-provider'){var dp=(ALLPROVIDERS||[]).find(function(p){return String(p.id)===String(id)});confirmModal({title:'删除自定义供应商',text:'确定删除自定义供应商「'+((dp&&dp.name)||id)+'」吗？仅移除供应商元数据，不会自动删除已有账号记录。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/platform/providers/'+pathId(id),{method:'DELETE'});closeModal();toast('已移除自定义供应商','仅移除了供应商元数据，已有账号记录不会自动删除。');await loadProviders();await loadView()}});return}
if(action==='me-key-new'){var sel=prompt('密钥名称（例如：我的客户端）：','my-key');if(sel===null)return;await perform(btn,async function(){var r=await api('/api/me/keys',{method:'POST',body:{name:String(sel||'my-key').slice(0,60)}});var plain=r&&r.secret;if(plain){var body='<div class="modal-body"><div class="once-note">'+icon('warning')+'<span>请立即复制并安全保存。关闭此窗口后，无法再次查看完整密钥。</span></div><div class="secret-box"><label>我的网关密钥</label><div class="secret-line"><input id="created-secret" readonly value="'+esc(plain)+'" aria-label="新密钥明文"><button class="btn primary" data-action="copy-secret">'+icon('copy')+'复制密钥</button></div></div><p class="small muted">调用方式：Authorization: Bearer &lt;密钥&gt;，Base URL：'+esc(location.origin)+'/v1</p></div><div class="form-actions"><button class="btn primary" data-modal-close>我已安全保存</button></div>';modal({title:'密钥创建成功',subtitle:'一次性明文展示',body:body});await loadView()}else{toast('创建失败','响应缺少密钥明文','error')}}).catch(function(){});return}
if(action==='me-key-revoke'){await perform(btn,async function(){await api('/api/me/keys/'+pathId(id),{method:'DELETE'});toast('密钥已冻结','该密钥已失效，可随时恢复。');await loadView()}).catch(function(){});return}
if(action==='me-key-restore'){await perform(btn,async function(){await api('/api/me/keys/'+pathId(id)+'/restore',{method:'POST'});toast('密钥已恢复','该密钥已重新生效。');await loadView()}).catch(function(){});return}
if(action==='me-key-delete'){confirmModal({title:'删除密钥',text:'确定永久删除这把密钥吗？删除后无法恢复。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/me/keys/'+pathId(id)+'/permanent',{method:'DELETE'});closeModal();toast('密钥已删除','');await loadView()}});return}
if(action==='test-freeze-model'){var accId=id||btn.getAttribute('data-id');var mdl=btn.getAttribute('data-model');await perform(btn,async function(){var r=await api('/api/platform/account-model-freezes/test',{method:'POST',body:{accountId:accId,modelId:mdl},timeout:90000});toast(r.ok?'测试通过':'测试仍失败',(r.ok?'该账号该模型已恢复可用，已解冻。':('原因：'+(r.error||'仍不可用'))));if(r.ok)dropFreezeRow(accId,mdl)}).catch(function(){});return}
if(action==='unfreeze-account-model'){var ufModel=btn.getAttribute('data-model');await perform(btn,async function(){await api('/api/platform/account-model-freezes/unfreeze',{method:'POST',body:{accountId:id,modelId:ufModel}});toast('已解冻','该账号该模型已恢复为可调用。');dropFreezeRow(id,ufModel)}).catch(function(){});return}
if(action==='new-user'){openUserModal(null);return}
if(action==='user-edit'){var uu=(window.__usersList||[]).find(function(u){return u.name===id})||{name:id,role:'user',credits:0};uu.__edit=true;openUserModal(uu);return}
if(action==='user-topup'){var tu=(window.__usersList||[]).find(function(u){return u.name===id})||{name:id,credits:0};var val=prompt('为 '+id+' 充值积分（当前 '+fmt(tu.credits||0)+'，输入增量，可为负）：','100');if(val===null)return;var delta=Number(val);if(!Number.isFinite(delta)||!delta)return;await perform(btn,async function(){await api('/api/users/'+pathId(id),{method:'PATCH',body:{addCredits:delta}});toast('积分已更新','已为 '+id+' 调整 '+fmt(delta)+' 积分。');await loadView()}).catch(function(){});return}
if(action==='user-delete'){confirmModal({title:'删除用户',text:'确定删除用户「'+id+'」吗？该用户将无法继续登录，其虚拟密钥也将失效。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/users/'+pathId(id),{method:'DELETE'});closeModal();toast('用户已删除','');await loadView()}});return}
if(action==='probe-account-models'){await perform(btn,async function(){var r=await api('/api/platform/accounts/model-probe',{method:'POST',body:{},timeout:240000});toast('账号-模型检测完成','巡检 '+fmt(r.checked||0)+' 个账号：冻结 '+fmt(r.frozen||0)+' 个账号-模型，恢复 '+fmt(r.recovered||0)+' 个。');await loadView()}).catch(function(){});return}
if(action==='probe-all-accounts'){await perform(btn,async function(){toast('正在检测','正在逐个调用平台只读接口验证凭据可用性（不消耗积分）…');var res=await api('/api/platform/accounts/probe',{method:'POST',body:{},timeout:180000});toast('检测完成','共 '+fmt(res.total||0)+' 个账号：可用 '+fmt(res.available||0)+' 个，不可用 '+fmt(res.unavailable||0)+' 个。');await reloadAccountsLocal()}).catch(function(){});return}
if(action==='probe-account'){await perform(btn,async function(){var r=await api('/api/platform/accounts/probe',{method:'POST',body:{id:id},timeout:60000});toast(r.ok?'账号可用':'账号不可用',(r.account||'')+' · '+(r.ok?'凭据有效':'原因：'+(r.error||'未知')));await reloadAccountsLocal(id)}).catch(function(){});return}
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
if(action==='toggle-model-capability'){var cpPlat=btn.getAttribute('data-platform');var cpCap=btn.getAttribute('data-cap');var cpOn=btn.getAttribute('aria-pressed')==='true';await perform(btn,async function(){var ent=null;((cache.catalog&&cache.catalog.entries)||[]).forEach(function(x){if(String(x.id)===String(id))ent=x});var cb=(ent&&(ent.bindings||{}))||{};var b=cb[cpPlat]||{};var inp=(Array.isArray(b.input)&&b.input.length)?b.input.slice():['text','image'];var outp=(Array.isArray(b.output)&&b.output.length)?b.output.slice():['text'];var patch={};if(cpCap==='vision'||cpCap==='stt'){var key=cpCap==='vision'?'image':'audio';if(cpOn&&inp.indexOf(key)>=0)inp=inp.filter(function(x){return x!==key});if(!cpOn&&inp.indexOf(key)<0)inp.push(key);patch.input=inp}else if(cpCap==='image_gen'||cpCap==='video_gen'||cpCap==='tts'){var key2=cpCap==='image_gen'?'image':cpCap==='video_gen'?'video':'audio';if(cpOn&&outp.indexOf(key2)>=0)outp=outp.filter(function(x){return x!==key2});if(!cpOn&&outp.indexOf(key2)<0)outp.push(key2);patch.output=outp}else{patch.tools=!cpOn}var cbody={};cbody[cpPlat]=patch;await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{bindings:cbody}});toast(({vision:'识图',stt:'语音转写'})[cpCap]?(({vision:'识图',stt:'语音转写'})[cpCap]+(cpOn?'已关闭':'已开启')):(cpCap==='tools'?(cpOn?'已关闭工具调用':'已开启工具调用'):(({image_gen:'文生图',video_gen:'视频生成',tts:'语音合成'})[cpCap]||cpCap)+(cpOn?'已关闭':'已开启')),cpPlat+' · '+id);await loadView()}).catch(function(){});return}
if(action==='save-model-context-options'){var coPlat=btn.getAttribute('data-platform');var cq=document.querySelector('[data-context-options-input][data-id="'+String(id).replace(/"/g,'\"')+'"][data-platform="'+coPlat+'"]');var craw=cq?String(cq.value||'').trim():'';var copts=craw?craw.split(/[,，\s]+/).map(function(x){return parseInt(x,10)}).filter(function(x){return Number.isFinite(x)&&x>0}):[];await perform(btn,async function(){var patch={};patch[coPlat]={contextOptions:copts};await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{bindings:patch}});toast('可选上下文长度已保存',coPlat+' · '+id+(copts.length?(' → '+copts.join(' / ')):' 已清除'));await loadView()}).catch(function(){});return}if(action==='save-model-context-window'){var cpPlat=btn.getAttribute('data-platform');var q=document.querySelector('[data-context-window-input][data-id="'+String(id).replace(/"/g,'\\"')+'"][data-platform="'+cpPlat+'"]');var raw=q?String(q.value||'').trim():'';var val=raw?parseInt(raw,10):null;if(raw&&(!Number.isFinite(val)||val<=0)){toast('上下文窗口无效','请输入正整数 tokens','warn');return}await perform(btn,async function(){var patch={};patch[cpPlat]=raw?{contextWindow:val,contextWindowCustom:true}:{contextWindow:null,contextWindowCustom:false};await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{bindings:patch}});toast('上下文窗口已保存',cpPlat+' · '+id+(raw?' → '+val+' tokens':' 已恢复自动刷新'));await loadView()}).catch(function(){});return}if(action==='save-model-name'){var inp=document.querySelector('[data-custom-name-input][data-id="'+String(id).replace(/"/g,'\\"')+'"]');var val=inp?String(inp.value||'').trim():'';await perform(btn,async function(){await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{customName:val}});toast(val?'自定义模型名已保存':'已恢复原模型名',val?(val+' 将作为对外模型名'):(id+' 现在以原模型名对外'));await loadView()}).catch(function(){});return}if(action==='check-update'){await checkSystemUpdate(btn);return}if(action==='refresh-view'){await perform(btn,function(){return loadView({toast:true})}).catch(function(){});return}if(action==='web-search-toggle'){var cur=!!(cache.webSearch&&cache.webSearch.enabled);await perform(btn,async function(){await api('/api/platform/settings',{method:'PATCH',body:{webSearchEnabled:!cur}});toast(!cur?'联网搜索已开启':'联网搜索已关闭',!cur?'/v1/search 已可用。':'/v1/search 将返回 403 web_search_disabled。');await loadView()}).catch(function(){});return}if(action==='web-search-test'){var qEl=$('#web-search-test-input'),q=qEl?String(qEl.value||'').trim():'';var box=$('#web-search-test-result');if(!q){if(box)box.innerHTML='<span class="muted">请先输入搜索词。</span>';return}if(box)box.innerHTML='<span class="muted">正在搜索…</span>';await perform(btn,async function(){var r=await api('/api/platform/web-search/test',{method:'POST',body:{query:q}});renderWebSearchTestResult(box,r)}).catch(function(e){if(box)box.innerHTML='<span style="color:var(--red)">搜索失败：'+esc(e.message||String(e))+'</span>'});return}if(action==='analytics-range'){var rv=Number(btn.getAttribute('data-range'));refreshTrendRange(rv);return}if(action==='analytics-query'){var rr=btn.getAttribute('data-range');var nowMs=Date.now()+8*3600e3;var from=rr==='today'?new Date(nowMs).toISOString().slice(0,10):rr==='7d'?new Date(nowMs-6*86400000).toISOString().slice(0,10):'';var to=rr==='today'?from:rr==='7d'?new Date(nowMs).toISOString().slice(0,10):'';if(from){var fi=document.getElementById('aq-from');var ti=document.getElementById('aq-to');if(fi)fi.value=from;if(ti)ti.value=to}runAnalyticsQuery();return}if(action==='poll-now'){await perform(btn,async function(){var res=await api('/api/poll/now',{method:'POST',timeout:300000});toast('采集完成',res&&res.elapsed?'耗时 '+Math.round(res.elapsed/1000)+' 秒 · '+(res.rows||0)+' 行':'已触发');await loadView()}).catch(function(){});return}if(action==='mcp-key-new'){openMcpKeyForm();return}if(action==='mcp-key-revoke'){var ok=confirm('确定冻结该 MCP API Key？冻结后立即失效，但记录保留，可随时点「恢复」重新启用。');if(!ok)return;await perform(btn,async function(){await api('/api/keys/'+pathId(id),{method:'DELETE'});toast('API Key 已冻结','该密钥已立即失效，可随时恢复。');await loadView()}).catch(function(){});return}if(action==='mcp-key-restore'){await perform(btn,async function(){await api('/api/keys/'+pathId(id)+'/restore',{method:'POST'});toast('API Key 已恢复','该密钥已重新生效。');await loadView()}).catch(function(){});return}if(action==='mcp-key-delete'){confirmModal({title:'删除 MCP API Key',text:'确定永久删除该 MCP API Key 吗？删除后记录将从列表中移除，无法恢复。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/keys/'+pathId(id)+'/permanent',{method:'DELETE'});closeModal();toast('API Key 已删除','该密钥已从列表永久移除。');await loadView()}});return}if(action==='add-account'){openAddAccountModal();return}if(action==='delete-account'){var da=accountById(id);var dname=(da&&(da.account||da.accountId))||id;modal({title:'删除账号',subtitle:'需要验证当前登录密码',body:'<div class="modal-body"><div class="confirm-icon">'+icon('warning')+'</div><p class="confirm-text">确定删除「'+esc(dname)+'」吗？该账号凭据会从本服务凭据目录移除，无法恢复。</p><div class="field"><label for="del-account-password">当前账户登录密码</label><input id="del-account-password" type="password" autocomplete="current-password" placeholder="请输入当前登录账户的密码"></div></div><div class="form-actions"><button type="button" class="btn subtle" data-modal-close>取消</button><button type="button" id="del-account-submit" class="btn danger">确认删除</button></div>'});var dsub=document.getElementById('del-account-submit');if(dsub)dsub.addEventListener('click',async function(){var dpw=String((document.getElementById('del-account-password')||{}).value||'');if(!dpw){toast('请输入密码','删除账号需要输入当前账户登录密码','warn');return}try{await api('/api/platform/accounts/'+pathId(id),{method:'DELETE',body:{password:dpw}});closeModal();toast('账号已删除','凭据已从本服务移除。');await loadView()}catch(e){toast('删除失败',(e&&e.message)||'密码验证失败','error')}});return}if(action==='copy-text'){await copyText(btn.getAttribute('data-copy')||'',btn);return}if(action==='open-sidebar'){openSidebar();return}if(action==='close-sidebar'){closeSidebar();return}if(action==='logout'){try{await fetch(apiUrl('/api/auth/logout'),{method:'POST',credentials:'include'})}catch(e){}state.token='';localStorage.removeItem('credit_atlas_token');localStorage.removeItem('ctoken');showLogin();return}if(action==='copy-secret'){await copyText($('#created-secret').value,btn);return}if(action==='run-checkins'){await perform(btn,async function(){var result=await api('/api/platform/checkins/run',{method:'POST'});toast('签到任务已完成','服务端已返回本次执行结果。');await loadView();return result}).catch(function(){});return}if(action==='edit-account'){var a=accountById(id);if(a)openAccountForm(a);return}if(action==='device-account'){var da=accountById(id);if(da)openDeviceForm(da);return}if(action==='checkin-account'){await checkinOneAccount(btn,id).catch(function(){});return}if(action==='rotate-device'){var ra=accountById(id);if(!ra)return;confirmModal({title:'轮换设备身份',text:'确定轮换「'+(ra.account||ra.accountId||ra.id)+'」的设备标识吗？原会话可能失效，并可能要求重新验证。',confirmLabel:'确认轮换',onConfirm:async function(){await api('/api/platform/accounts/'+pathId(id)+'/device/rotate',{method:'POST'});closeModal();toast('设备身份已轮换','新的设备身份已生成并保存。');await loadView()}});return}if(action==='auto-mode-edit'){var amd=cache.autoModes||{modes:[]};var mm=(amd.modes||[]).find(function(x){return String(x.id)===String(id)});if(!mm)return;var lib=mm.library||[];var bodyHtml='<div class="modal-body"><p class="field-help">每行一个模型 ID（可填平台模型如 deepseek-v4.1-flash-trae 或基础 ID）。按从上到下的顺序尝试，失败自动换下一个。</p><textarea id="automode-lib" rows="10" style="width:100%" placeholder="模型 ID，每行一个">'+esc(lib.join('\n'))+'</textarea><p class="field-help" style="margin-top:8px">可选模型（点击复制后粘贴到上方）：</p><div class="model-list" id="automode-available"><span class="muted">加载中…</span></div></div><div class="form-actions"><button type="button" class="btn subtle" data-modal-close>取消</button><button type="button" class="btn primary" id="automode-save">保存</button></div>';modal({title:'编辑 '+mm.name+' 模型库',subtitle:mm.description,wide:true,body:bodyHtml});api('/api/platform/auto-modes/available').then(function(r){var box=document.getElementById('automode-available');if(!box)return;var ms=(r&&r.models)||[];if(!ms.length){box.innerHTML='<span class="muted">暂无已暴露模型</span>';return}box.innerHTML=ms.map(function(m){return '<button type="button" class="model-tag" style="cursor:pointer" data-copy="'+esc(m.id)+'" title="点击填入">'+esc(m.id)+'</button>'}).join('')}).catch(function(){var b=document.getElementById('automode-available');if(b)b.textContent='加载失败'});var sv=document.getElementById('automode-save');if(sv)sv.addEventListener('click',async function(){var el=document.getElementById('automode-lib');var vals=String(el&&el.value||'').split(/[\n,]/).map(function(x){return x.trim()}).filter(Boolean);try{await api('/api/platform/auto-modes/library',{method:'PUT',body:(function(){var o={};o[id]=vals;return o})()});toast('模型库已保存',id+' 现在按自定义顺序尝试。');closeModal();await loadView()}catch(e){toast('保存失败',e.message||String(e),'error')}});return}if(action==='free-quota-tick'){await perform(btn,async function(){var r=await api('/api/platform/free-quota/tick',{method:'POST',body:{}});toast('已检查免费窗口','检查 '+((r&&r.checked)||0)+' 个，重新激活 '+((r&&r.activated)||0)+' 个');await loadView()}).catch(function(){});return}if(action==='auto-mode-preview'){var am=cache.autoModes||{modes:[]};var bodyHtml='<div class="modal-body">'+(am.modes||[]).map(function(m){return '<h4 style="margin:0 0 6px;font-size:12px">'+esc(m.name)+' <code style="font-size:10px;color:var(--mint)">'+esc(m.id)+'</code></h4><p class="field-help" style="margin:0 0 8px">'+esc(m.description)+'</p><div class="model-list" style="margin-top:0">'+((m.candidates||[]).map(function(id){return '<span class="model-tag">'+esc(id)+'</span>'}).join('')||'<span class="muted">无候选</span>')+'</div><div style="height:14px"></div>'}).join('')+'</div><div class="form-actions"><button type="button" class="btn subtle" data-modal-close>关闭</button></div>';modal({title:'自动模式候选明细',subtitle:'候选只统计已暴露且平台绑定启用的模型',wide:true,body:bodyHtml});return}if(action==='collapse-help'){collapseHelpCard();return}if(action==='rates-refresh'){await perform(btn,async function(){var res=await api('/api/platform/rates/refresh',{method:'POST',timeout:90000});var parts=[];if(res.workbuddy)parts.push('WorkBuddy '+(res.workbuddy.ok?res.workbuddy.count+' 个倍率':'失败 '+res.workbuddy.error));if(res.trae)parts.push('Trae '+(res.trae.ok?res.trae.count+' 个倍率':'失败 '+res.trae.error));toast(res.ok?'费率已刷新':'费率刷新失败','更新 '+res.updated+' 条 · '+parts.join(' · '));await loadView()}).catch(function(){});return}if(action==='wb-direct-test'){await perform(btn,async function(){var res=await api('/api/platform/workbuddy/direct/test',{method:'POST',body:{},timeout:90000});var first=(res.results||[])[0];if(res.ok){toast('直连测试成功','模型 '+(res.modelId||'')+'：'+((res.results||[]).filter(function(r){return r.ok}).length)+' 个账号可用，示例回复「'+((first&&first.content)||'').slice(0,20)+'」')}else{toast('直连测试失败',(first&&first.error)||'请检查 WorkBuddy 账号凭据','error')}}).catch(function(){});return}if(action==='models-expose-all'){await perform(btn,async function(){await api('/api/platform/models/bulk',{method:'POST',body:{exposed:true}});toast('已全部暴露','模型目录中的全部模型现已对外提供。');await loadView()}).catch(function(){});return}if(action==='models-hide-all'){await perform(btn,async function(){await api('/api/platform/models/bulk',{method:'POST',body:{exposed:false}});toast('已全部收起','对外模型清单已清空；未暴露时不提供目录模式服务。');await loadView()}).catch(function(){});return}if(action==='models-reset-runtime'){await perform(btn,async function(){await api('/api/platform/models/runtime/reset',{method:'POST'});toast('已重置','模型运行时冷却与失败计数已清除。');await loadView()}).catch(function(){});return}if(action==='sync-local-gateway'){await perform(btn,async function(){var res=await api('/api/platform/model-gateway/local',{method:'POST',timeout:60000});if(res&&res.ok){toast('外部网关模型已接入','已注册为上游并同步 '+(res.models||[]).length+' 个模型。')}else{toast('接入失败',(res&&res.error)||'请检查外部网关配置','error')}await loadView()}).catch(function(){});return}if(action==='save-account-rotation'){openAccountRotationForm();return}if(action==='reset-account-rotation'){await perform(btn,async function(){await api('/api/platform/account-rotation/reset',{method:'POST'});toast('已重置','全部账号冷却与失败计数已清除。');await loadView()}).catch(function(){});return}if(action==='new-upstream'){openUpstreamForm();return}if(action==='edit-upstream'){var u=upstreamById(id);if(u)openUpstreamForm(u);return}if(action==='test-upstream'){await perform(btn,async function(){var result=await api('/api/platform/upstreams/'+pathId(id)+'/test',{method:'POST',body:{},timeout:45000});var msg=result&&(result.message||result.error);toast('连通测试完成',msg||'测试请求成功完成。',result&&result.success===false?'warn':'ok')}).catch(function(){});return}if(action==='delete-upstream'){var du=upstreamById(id);if(!du)return;confirmModal({title:'删除模型上游',text:'确定删除「'+(du.name||du.id)+'」吗？绑定该上游的账号可能无法继续路由。',confirmLabel:'删除上游',onConfirm:async function(){await api('/api/platform/upstreams/'+pathId(id),{method:'DELETE'});closeModal();toast('上游已删除','路由配置已更新。');await loadView()}});return}if(action==='new-key'){openKeyForm();return}if(action==='delete-key'){var list=rows(await api('/api/platform/virtual-keys'));var key=list.find(function(k){return String(k.id)===String(id)});confirmModal({title:'冻结访问密钥',text:'确定冻结「'+((key&&key.name)||id)+'」吗？冻结后该密钥立即失效、调用方将失去访问能力，但记录保留在列表中，可随时点「恢复」重新启用。',confirmLabel:'确认冻结',danger:true,onConfirm:async function(){await api('/api/platform/virtual-keys/'+pathId(id),{method:'DELETE'});closeModal();toast('密钥已冻结','该虚拟密钥已立即失效，可随时恢复。');await loadView()}});return}if(action==='restore-key'){await perform(btn,async function(){await api('/api/platform/virtual-keys/'+pathId(id)+'/restore',{method:'POST'});toast('密钥已恢复','该虚拟密钥已重新启用。');await loadView()}).catch(function(){});return}if(action==='purge-key'){confirmModal({title:'删除访问密钥',text:'确定删除该虚拟 Key 吗？记录将从列表中永久移除、无法恢复；若它仍在被使用，也会立即失效。',confirmLabel:'确认删除',danger:true,onConfirm:async function(){await api('/api/platform/virtual-keys/'+pathId(id)+'/permanent',{method:'DELETE'});closeModal();toast('密钥已删除','该虚拟密钥已从列表永久移除。');await loadView()}});return}}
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
// 限流冻结看板的平台/模型级联筛选：renderFreezes 只产出 HTML 字符串，
// 渲染期取不到节点、绑不上监听，统一走这条全局委托。
document.addEventListener('change',function(e){
  var t=e.target;if(!t)return;
  if(t.id!=='freeze-filter-platform'&&t.id!=='freeze-filter-model')return;
  if(window.__applyFreezeFilter)window.__applyFreezeFilter();
});
document.addEventListener('change',async function(e){var el=e.target.closest('[data-action]');if(!el)return;var act=el.getAttribute('data-action'),id=el.getAttribute('data-id');if(act==='toggle-auto-checkin'){var want=el.checked;try{await perform(el,async function(){await api('/api/platform/settings',{method:'PATCH',body:{checkinEnabled:want,checkinOwnerAcknowledged:true}});toast(want?'自动签到已开启':'自动签到已关闭',want?'由本服务每日自动为已允许自动签到的账号签到。':'关闭后不再自动签到，手动签到不受影响。');var ab=document.getElementById('auto-checkin-badge');if(ab){ab.className='badge '+(want?'ok':'no-dot')+' no-dot';ab.textContent=want?'已开启':'已关闭'}}).catch(function(){el.checked=!want})}catch(err){}return}if(act==='toggle-account-auto-checkin'){var wantAcc=el.checked;try{await perform(el,async function(){await api('/api/platform/accounts/'+pathId(id),{method:'PATCH',body:{checkinEnabled:wantAcc}});toast(wantAcc?'该账号自动签到已开启':'该账号自动签到已关闭','');await reloadAccountsLocal(id)}).catch(function(){el.checked=!wantAcc})}catch(err){}return}if(act==='toggle-auto-mode'){var keyMap={'auto-free':'autoModeFreeEnabled','auto-speed':'autoModeSpeedEnabled','auto-performance':'autoModePerformanceEnabled'};var patch={};patch[keyMap[id]]=el.checked;try{await perform(el,async function(){await api('/api/platform/settings',{method:'PATCH',body:patch});toast('自动模式已'+(el.checked?'启用':'关闭'),id+' 已更新。');await loadView()}).catch(function(){el.checked=!el.checked})}catch(err){toast('操作失败',err.message||String(err),'error')}return}try{if(act==='toggle-model-exposed'){var wasPressed=el.getAttribute('aria-pressed')==='true';await perform(el,async function(){await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{exposed:!wasPressed}});var rowEl=el.closest('[data-model-row]');var anyPlat=rowEl&&Array.from(rowEl.querySelectorAll('[data-action="toggle-model-platform"]')).some(function(b){return b.getAttribute('aria-pressed')==='true'});toast(!wasPressed?'已启用模型':'已停用模型',(id)+' 对外状态已保存。'+(!wasPressed&&!anyPlat?' 注意：该模型当前没有启用的平台，仍不会对外提供。':''));await loadView()}).catch(function(){})}else if(act==='toggle-model-platform'){var plat=el.getAttribute('data-platform');var wasOn=el.getAttribute('aria-pressed')==='true';await perform(el,async function(){var body={};body[plat]={enabled:!wasOn};await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{bindings:body}});toast(!wasOn?'已启用平台':'已停用平台',plat+' · '+id);await loadView()}).catch(function(){})}else if(act==='set-model-strategy'){await perform(el,async function(){await api('/api/platform/models/'+pathId(id),{method:'PATCH',body:{rotation:{strategy:el.value}}});toast('轮换策略已更新',(id)+' → '+el.value);await loadView()}).catch(function(){})}}catch(err){toast('操作失败',err.message||String(err),'error')}});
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
document.addEventListener('submit',async function(e){if(e.target.id==='analytics-query'){e.preventDefault();runAnalyticsQuery();return}if(e.target.id==='auth-settings-form'){e.preventDefault();var af2=e.target;var ab2=af2.querySelector('[type=submit]');try{await perform(ab2,async function(){await api('/api/auth/settings',{method:'PATCH',body:{registrationEnabled:af2.querySelector('[name=registrationEnabled]').checked,welcomeCredits:Number(af2.querySelector('[name=welcomeCredits]').value||0)}});toast('注册设置已保存','');await loadView()})}catch(err){}return}if(e.target.id==='rotation-form'){e.preventDefault();var rf=e.target;if(!rf.reportValidity())return;var rb=rf.querySelector('[type=submit]');try{await perform(rb,async function(){var fd=new FormData(rf);await api('/api/platform/account-rotation',{method:'PATCH',body:{strategy:String(fd.get('accountRotationStrategy')||'priority'),priorityLevels:collectPriorityLevels('rotation-levels'),cooldownMs:Number(fd.get('accountRotationCooldownMin')||0)*60000,failureThreshold:Number(fd.get('accountRotationFailureThreshold')||3),enabled:fd.has('accountRotationEnabled')}});toast('轮换规则已保存','新规则立即生效。');await loadView()})}catch(err){}return}if(e.target.id==='auto-manage-form'){e.preventDefault();var af=e.target;if(!af.reportValidity())return;var ab=af.querySelector('[type=submit]');try{await perform(ab,async function(){var fd=new FormData(af);var ack=fd.has('ownerAck');var body={checkinEnabled:fd.has('checkinEnabled'),refreshEnabled:fd.has('refreshEnabled'),checkinIntervalMs:Math.max(1,Number(fd.get('checkinIntervalMin')||5))*60000,refreshAheadMs:Math.max(1,Number(fd.get('refreshAheadMin')||10080))*60000,refreshIntervalMs:60000,probeAfterGrantEnabled:fd.has('probeAfterGrantEnabled'),checkinAfterGrantEnabled:fd.has('checkinAfterGrantEnabled')};if(ack){body.checkinOwnerAcknowledged=true;body.refreshOwnerAcknowledged=true}await api('/api/platform/settings',{method:'PATCH',body:body});toast('自动管理已保存','定时任务已按新配置生效。');await loadView()})}catch(err){}return}if(e.target.id!=='settings-form')return;e.preventDefault();var form=e.target;if(!form.reportValidity())return;var btn=form.querySelector('[type=submit]');try{await perform(btn,async function(){var fd=new FormData(form);var publicUrl=String(fd.get('publicBaseUrl')||'').trim();if(publicUrl){var parsed=new URL(publicUrl);if(!/^https?:$/.test(parsed.protocol))throw new Error('公开地址仅支持 http 或 https')}var body={gatewayEnabled:fd.has('gatewayEnabled'),probeAfterGrantEnabled:fd.has('probeAfterGrantEnabled'),checkinAfterGrantEnabled:fd.has('checkinAfterGrantEnabled'),modelProbeEnabled:fd.has('modelProbeEnabled'),publicBaseUrl:publicUrl,allowedOrigins:String(fd.get('allowedOrigins')||'').split(/[\n,]/).map(function(x){return x.trim()}).filter(Boolean),defaultStrategy:String(fd.get('defaultStrategy')||'').trim(),workbuddyDirectEnabled:fd.has('workbuddyDirectEnabled'),workbuddyDirectScope:String(fd.get('workbuddyDirectScope')||'free'),deepseekWebDirectEnabled:fd.has('deepseekWebDirectEnabled'),webUpstreamTimeoutMs:Number(fd.get('webUpstreamTimeoutMs')||300000),webSearchEnabled:fd.has('webSearchEnabled'),webSearchDefaultLimit:Number(fd.get('webSearchDefaultLimit')||10),webSearchDefaultAgentic:String(fd.get('webSearchDefaultAgentic')||'0')==='1'};if(form.querySelector('[name=checkinEnabled]')){body.checkinEnabled=fd.has('checkinEnabled');body.checkinOwnerAcknowledged=fd.has('checkinEnabled')}if(form.querySelector('[name=refreshEnabled]')){body.refreshEnabled=fd.has('refreshEnabled');body.refreshOwnerAcknowledged=fd.has('refreshEnabled')}if(form.querySelector('[name=checkinIntervalMin]'))body.checkinIntervalMs=Number(fd.get('checkinIntervalMin'))*60000;if(form.querySelector('[name=accountRotationEnabled]')){body.accountRotationEnabled=fd.has('accountRotationEnabled');body.accountRotationStrategy=String(fd.get('accountRotationStrategy')||'priority');body.accountRotationCooldownMs=Number(fd.get('accountRotationCooldownMin')||0)*60000;body.accountRotationFailureThreshold=Number(fd.get('accountRotationFailureThreshold')||3)}await api('/api/platform/settings',{method:'PATCH',body:body});toast('设置已保存','全局平台偏好已更新。');await loadView()})}catch(err){if(err instanceof TypeError)toast('设置校验失败','公开服务地址不是合法 URL。','error')}});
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
function openRegisterModal(){
  var fields='<div class="form-grid"><div class="field"><label for="reg-user">用户名</label><input id="reg-user" name="user" required maxlength="64" placeholder="登录用户名"></div><div class="field"><label for="reg-pass">密码</label><input id="reg-pass" name="pass" type="password" required minlength="8" maxlength="128" placeholder="8-128 位"></div></div><p class="field-help">注册需要管理员在「用户管理」中开启自助注册。注册后默认普通用户。</p>';
  formModal({title:'注册新用户',subtitle:'创建后使用用户名密码登录',fields:fields,submitLabel:'注册',onSubmit:async function(form){var fd=new FormData(form);var r=await api('/api/register',{method:'POST',body:{user:String(fd.get('user')).trim(),pass:String(fd.get('pass'))}});closeModal();toast('注册成功','请使用新账号登录。欢迎积分：'+fmt((r.user&&r.user.welcomeCredits)||0));}});
}

}
