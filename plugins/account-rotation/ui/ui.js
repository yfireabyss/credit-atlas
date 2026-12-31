// 插件自带 UI 配置界面（通用配置面板）
export function mount(root, ctx) {
  var pid = "account-rotation";
  root.innerHTML = '<section class="card"><div class="card-head"><div><h3>'+ctx.esc("\u8d26\u53f7\u8f6e\u6362\u7b56\u7565\u63d2\u4ef6")+'</h3><p>'+ctx.esc("\u8d26\u53f7\u8f6e\u6362\u7b56\u7565\uff08\u591a\u7ea7\u4f18\u5148\u7ea7/\u6743\u91cd/\u8f6e\u8be2/\u6700\u4e45\u672a\u7528/\u81ea\u5b9a\u4e49\u7b56\u7565\uff09\u3001\u51b7\u5374\u9608\u503c\u4e0e\u8f6e\u6362\u8fd0\u884c\u6001\uff1b\u505c\u7528\u540e\u6838\u5fc3\u56de\u9000\u300c\u540c\u6a21\u578b\u79ef\u5206\u6700\u591a\u8d26\u53f7\u4f18\u5148\u300d")+'</p></div></div><div class="card-body" id="ui-cfg"><span class="muted">加载配置…</span></div></section>';
  Promise.all([ctx.api('/api/plugins/'+pid+'/config'), ctx.api('/api/plugins/'+encodeURIComponent(pid)+'/detail')]).then(function(res){
    var cfg=(res[0]&&res[0].config)||{};
    var schema=(res[0]&&res[0].configSchema)||(res[1]&&res[1].configSchema)||{};
    var body=document.getElementById('ui-cfg'); if(!body)return;
    var props=(schema.properties)||{};
    var keys=Object.keys(props);
    if(!keys.length){body.innerHTML='<div class="field-help">该插件无额外配置项，当前生效配置：<code>'+ctx.esc(JSON.stringify(cfg))+'</code></div>';return}
    body.innerHTML='<div class="form-grid">'+keys.map(function(k){
      var spec=props[k]||{},v=cfg[k]!==undefined?cfg[k]:spec.default;
      var label='<label>'+ctx.esc(spec.title||k)+'</label>';
      var ctrl;
      if(spec.type==='boolean')ctrl='<input type="checkbox" data-cfg="'+ctx.esc(k)+'" '+(v?'checked':'')+'>';
      else if(spec.enum)ctrl='<select data-cfg="'+ctx.esc(k)+'">'+spec.enum.map(function(o){return '<option value="'+ctx.esc(o)+'" '+(String(v)===String(o)?'selected':'')+'>'+ctx.esc(o)+'</option>'}).join('')+'</select>';
      else if(spec.type==='integer'||spec.type==='number')ctrl='<input type="number" data-cfg="'+ctx.esc(k)+'" value="'+ctx.esc(v!==undefined?v:'')+'">';
      else ctrl='<input type="text" data-cfg="'+ctx.esc(k)+'" value="'+ctx.esc(v!==undefined?v:'')+'">';
      return '<div class="field">'+label+ctrl+(spec.description?'<div class="field-help">'+ctx.esc(spec.description)+'</div>':'')+'</div>';
    }).join('')+'</div><div class="form-actions"><button type="button" class="btn primary" id="ui-cfg-save">保存配置</button></div>';
    document.getElementById('ui-cfg-save').addEventListener('click',function(){
      var next=Object.assign({},cfg);
      Array.from(body.querySelectorAll('[data-cfg]')).forEach(function(el){
        var k=el.getAttribute('data-cfg'),p=props[k]||{};
        next[k]=p.type==='boolean'?el.checked:(p.type==='integer'||p.type==='number'?Number(el.value):el.value);
      });
      ctx.api('/api/plugins/'+pid+'/config',{method:'PUT',body:{config:next}}).then(function(){
        ctx.toast('配置已保存',pid);
      }).catch(function(e){ctx.toast('保存失败',e.message||String(e),'error')});
    });
  }).catch(function(e){body.innerHTML='<span class="muted">配置加载失败：'+ctx.esc(e.message||String(e))+'</span>'});
  return function(){};
}
