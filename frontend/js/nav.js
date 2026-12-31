/* 宝塔面板式导航：左窄栏主栏目 + 右顶部标签条（同栏目子功能平铺） */
(function(){
  'use strict';
  function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
  var NAV_GROUPS = [
    {label:'工作台',items:[['overview','总览','overview'],['analytics','用量分析','audit'],['usage','请求与审计','bolt'],['monitor','实时监控','bolt'],['me','我的账户','key']]},
    {label:'账号与凭据',items:[['accounts','账号管理','accounts'],['rotation','轮换策略','sync'],['devices','凭证与设备','device'],['ledger','余额与账本','inbox']]},
    {label:'模型网关',items:[['models','模型与路由','route'],['providers','供应商','shield'],['keys','访问密钥','key'],['freezes','限流冻结','shield']]},
    {label:'系统',items:[['settings','系统设置','settings'],['security','安全与扩展','shield'],['users','用户管理','accounts'],['apiusage','API 用量','bolt']]},
    {label:'帮助',items:[['help','使用手册','info']]}
  ];
  var PLUGIN_TOP={label:'插件管理',view:'pluginmgr',icon:'bolt'};

  var PLUGIN_GROUP={label:'插件管理',items:[['pluginmgr','已安装插件','bolt']]};
  function groupOf(view){
    if(view==='pluginmgr'||String(view||'').indexOf('plugin:')===0)return PLUGIN_GROUP;
    for(var i=0;i<NAV_GROUPS.length;i++){
      var g=NAV_GROUPS[i];
      for(var j=0;j<g.items.length;j++) if(g.items[j][0]===view) return g;
    }
    return NAV_GROUPS[0];
  }

  function renderSidebar(view){
    var host=document.querySelector('#sidebar .bt-nav');
    if(!host)return;
    var cur=view||"overview";
    var html=NAV_GROUPS.map(function(g){
      var first=g.items[0][0], active=groupOf(cur)===g;
      return '<button class="nav-btn bt-group'+(active?' active':'')+'" data-nav="'+first+'" data-group="'+esc(g.label)+'" data-admin-nav>'
        +'<span data-icon="'+g.items[0][2]+'"></span><span class="bt-group-label">'+esc(g.label)+'</span></button>';
    }).join('');
    var pActive=(cur==='pluginmgr'||String(cur).indexOf('plugin:')===0);
    html+='<button class="nav-btn bt-group bt-single'+(pActive?' active':'')+'" data-nav="'+PLUGIN_TOP.view+'" data-top="plugins" data-admin-nav>'
      +'<span data-icon="'+PLUGIN_TOP.icon+'"></span><span class="bt-group-label">'+esc(PLUGIN_TOP.label)+'</span></button>';
    host.innerHTML=html;
    if(window.hydrateIcons)window.hydrateIcons(host);
  }

  function renderTabs(view){
    var host=document.querySelector('#bt-tabs');
    if(!host)return;
    var g=groupOf(view||"overview");
    host.innerHTML=g.items.map(function(it){
      var active=(view||"overview")===it[0];
      return '<button class="bt-tab'+(active?' active':'')+'" data-nav="'+it[0]+'" data-group="'+esc(g.label)+'">'
        +esc(it[1])+'</button>';
    }).join('');
  }

  var _origUpdateNav = window.updateNav;
  window.updateNav = function(){
    if(typeof _origUpdateNav==='function') _origUpdateNav();
    renderSidebar();
    renderTabs();
  };
  window.BT_NAV_GROUPS = NAV_GROUPS;
  window.BT_PLUGIN_GROUP = PLUGIN_GROUP;
  window.BT_NAV = {renderSidebar:renderSidebar,renderTabs:renderTabs,groupOf:groupOf};

  // 退出按钮
  document.addEventListener('click', function(e){
    var btn=e.target.closest('[data-action="logout"]');
    if(!btn)return;
    fetch('/api/auth/logout',{method:'POST',credentials:'include'}).finally(function(){
      localStorage.removeItem('credit_atlas_token');localStorage.removeItem('ctoken');if(window.showLogin)window.showLogin();
    });
  });
})();
