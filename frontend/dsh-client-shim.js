/**
 * DSH Client Slot 兼容层：让 DSH 模型供应插件的 lib/client.js 在中转平台控制台运行。
 *
 * 不部署 DSH；仅提供 __ModuleLoader__、最小 require 表（react/slots/locale）与
 * ctx.slots.inject/register/entries 兼容实现，把插件卡片渲染进控制台指定槽位。
 */
(function (global) {
  'use strict';

  var factories = Object.create(null);
  var slotEntries = Object.create(null);
  var cleanups = [];

  function camelToKebab(name) {
    return String(name || '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  }

  function jsx(type, props) {
    props = props || {};
    var children = [];
    for (var i = 2; i < arguments.length; i++) children.push(arguments[i]);
    return { type: type, props: Object.assign({}, props, { children: children }) };
  }

  // 最小虚拟 DOM：把 React 元素（含函数组件/hooks 子集）渲染成 HTML 字符串
  function renderNode(node) {
    if (node === null || node === undefined || node === false || node === true) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(renderNode).join('');
    if (typeof node === 'object' && node.type) {
      var t = node.type;
      if (typeof t === 'function') {
        try { return renderNode(t(node.props || {})); } catch (e) { return ''; }
      }
      var tag = String(t);
      if (tag === 'React.Fragment' || tag === Symbol.for('react.fragment')) return renderNode(node.props.children);
      var p = node.props || {};
      var attrs = '';
      Object.keys(p).forEach(function (k) {
        if (k === 'children' || k === 'key' || k === 'ref' || k === 'dangerouslySetInnerHTML') return;
        var v = p[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'className') attrs += ' class="' + esc(String(v)) + '"';
        else if (k === 'style' && typeof v === 'object') {
          var st = Object.keys(v).map(function (sk) { return camelToKebab(sk) + ':' + v[sk]; }).join(';');
          attrs += ' style="' + esc(st) + '"';
        } else if (k === 'onClick' || k.startsWith('on')) return;
        else if (v === true) attrs += ' ' + esc(k);
        else attrs += ' ' + esc(k) + '="' + esc(String(v)) + '"';
      });
      var inner = p.dangerouslySetInnerHTML && p.dangerouslySetInnerHTML.__html
        ? p.dangerouslySetInnerHTML.__html : renderNode(p.children);
      var voidTags = { input: 1, img: 1, br: 1, hr: 1, meta: 1, link: 1 };
      if (voidTags[tag.toLowerCase()]) return '<' + tag + attrs + '>';
      return '<' + tag + attrs + '>' + inner + '</' + tag + '>';
    }
    return '';
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function ReactHooksStub() {}
  var hooks = {
    useState: function (init) { return [typeof init === 'function' ? init() : init, function () {}]; },
    useEffect: function () {},
    useMemo: function (fn) { return fn(); },
    useCallback: function (fn) { return fn; },
    useRef: function (v) { return { current: v }; },
    useContext: function () { return {}; },
    useReducer: function (r, init) { return [typeof init === 'function' ? init() : init, function () {}]; },
    createContext: function (v) { return { Provider: function () {}, Consumer: function () {}, _currentValue: v }; },
    memo: function (c) { return c; },
    forwardRef: function (c) { return c; },
    Fragment: Symbol.for('react.fragment'),
    version: '18.3.1'
  };
  var ReactShim = Object.assign(function () {}, hooks);
  var ReactDOMShim = {
    createRoot: function (el) {
      return { render: function (node) { if (el) el.innerHTML = renderNode(node); }, unmount: function () { if (el) el.innerHTML = ''; } };
    },
    render: function (node, el) { if (el) el.innerHTML = renderNode(node); },
    flushSync: function (fn) { fn(); }
  };

  function tryLoadReact() {
    try {
      if (global.React && global.ReactDOM) return { React: global.React, ReactDOM: global.ReactDOM };
      if (typeof document !== 'undefined') {
        var r = document.createElement('script');
        r.src = 'vendor/react.production.min.js';
        r.async = false;
        document.head.appendChild(r);
        var d = document.createElement('script');
        d.src = 'vendor/react-dom.production.min.js';
        d.async = false;
        document.head.appendChild(d);
        if (global.React && global.ReactDOM) return { React: global.React, ReactDOM: global.ReactDOM };
      }
    } catch (e) {}
    return { React: ReactShim, ReactDOM: ReactDOMShim };
  }

  var reactLibs = tryLoadReact();
  var jsxRuntime = {
    jsx: jsx, jsxs: jsx,
    Fragment: reactLibs.React.Fragment || Symbol.for('react.fragment')
  };

  // 最小 require 模块表：react / jsx-runtime 用真实 UMD，slots/locale 由 shim 提供
  function requireModule(name) {
    if (name === 'react') return reactLibs.React;
    if (name === 'react/jsx-runtime' || name === 'react/jsx-dev-runtime') return jsxRuntime;
    if (name === 'react-dom' || name === 'react-dom/client') return reactLibs.ReactDOM;
    if (name === 'slots') return slotService;
    if (name === 'locale') return localeService;
    throw new Error('DSH client shim: 不支持的模块 ' + name);
  }

  var slotService = {
    inject: function (name, cb) {
      if (typeof name === 'function') { cb = name; name = 'unknown'; }
      if (typeof cb === 'function') {
        try { cb(); } catch (e) {}
      }
      return function () {};
    },
    register: function (entry, component) {
      var spec = (typeof entry === 'string') ? { name: entry } : (entry || {});
      var comp = typeof component === 'function' ? component : (typeof entry === 'function' ? entry : null);
      var record = { spec: spec, component: comp, props: (typeof spec.inject === 'function' ? spec.inject() : {}),
                     key: spec.key || spec.id || comp && comp.name || '' };
      var key = String(spec.name || 'default');
      slotEntries[key] = slotEntries[key] || [];
      slotEntries[key].push(record);
      return function () {
        slotEntries[key] = (slotEntries[key] || []).filter(function (x) { return x !== record; });
      };
    },
    entries: function (key) { return slotEntries[key] || []; },
    spec: function (key) {
      return { key: key, kind: 'list', seat: 'list', store: {
        create: function () { return { actions: { openSection: function () {} } }; }
      } };
    },
    $mount: function () {}
  };

  var localeDict = Object.create(null);
  function translateKey(ns, key, params) {
    var d = localeDict[ns] || {};
    var val = (d.zh && d.zh[key]) || (d.en && d.en[key]);
    if (typeof val === 'function') { try { return val(params || {}); } catch (e) {} }
    if (typeof val === 'string') return val;
    return String(key || '');
  }
  var localeService = {
    register: function (ns, dict) {
      localeDict[ns] = dict || {};
      return function () { delete localeDict[ns]; };
    },
    bind: function (ns) {
      return function (key, params) { return translateKey(ns, key, params); };
    },
    resolveText: function (text) {
      if (typeof text === 'function') { try { return text(); } catch (e) { return ''; } }
      return typeof text === 'string' ? text : '';
    },
    t: function (key) { return String(key || ''); },
    translate: function (key) { return String(key || ''); },
    locale: function () { return 'zh-CN'; }
  };

  function makeCtx(pluginId) {
    var disposers = [];
    var ctx = {
      slots: slotService,
      locale: localeService,
      plugins: { register: function () {} },
      effect: function (fn) {
        if (typeof fn === 'function') {
          var d = fn();
          if (typeof d === 'function') disposers.push(d);
        }
        return function () {};
      },
      on: function () { return function () {}; },
      logger: { info: function () {}, warn: function () {}, error: function () {} },
      remoteAccess: {
        whenAccess: function (key, cb) {
          if (typeof cb === 'function') cb({ allowed: true, role: 'admin' });
          return function () {};
        }
      },
      fiber: { entry: function (name, fn) { if (typeof fn === 'function') fn(); return function () {}; } },
      get: function (name) {
        if (!name) return undefined;
        if (String(name).indexOf('settings') >= 0) {
          return { create: function () { return { actions: { openSection: function () {} } }; },
                   entries: function () { return []; } };
        }
        return undefined;
      },
      set: function () { return function () {}; },
      pluginId: pluginId,
      dispose: function () { while (disposers.length) { try { disposers.pop()(); } catch (e) {} } }
    };
    cleanups.push(ctx.dispose);
    return ctx;
  }

  var loaded = Object.create(null);
  var loadErrors = Object.create(null);

  global.__ModuleLoader__ = {
    load: function (mod) {
      if (mod && mod.id) factories[mod.id] = mod.factory;
      return mod;
    },
    factories: factories
  };

  async function loadDshClient(pluginId, assetUrl) {
    if (loaded[pluginId]) return loaded[pluginId];
    if (!factories[pluginId]) {
      var src = assetUrl || ('/api/dsh-plugins/' + encodeURIComponent(pluginId) + '/client');
      var headers = {};
      try {
        var tok = global.localStorage && global.localStorage.getItem('credit_atlas_token');
        if (tok) headers.Authorization = 'Bearer ' + tok;
      } catch (e) {}
      var resp = await fetch(src, { headers: headers, credentials: 'include' });
      if (!resp.ok) throw new Error('加载插件前端失败 HTTP ' + resp.status);
      var code = await resp.text();
      // client.js 注册 window.__ModuleLoader__.load({id, factory})；用 Function 执行同源代码
      (0, eval)(code);
    }
    var factory = factories[pluginId];
    if (typeof factory !== 'function') throw new Error('插件前端未注册工厂: ' + pluginId);
    // 真实 client.js 的 factory(require) 返回 module.exports（含 apply / inject / name）
    var exportsObj = factory(requireModule);
    if (!exportsObj || typeof exportsObj !== 'object') exportsObj = {};
    if (typeof exportsObj.apply === 'function') {
      var ctx = makeCtx(pluginId);
      exportsObj.apply(ctx);
      loaded[pluginId] = { ctx: ctx, exports: exportsObj };
    } else {
      loaded[pluginId] = { ctx: null, exports: exportsObj };
    }
    return loaded[pluginId];
  }

  function unloadDshClient(pluginId) {
    var rec = loaded[pluginId];
    if (rec && rec.ctx && rec.ctx.dispose) rec.ctx.dispose();
    delete loaded[pluginId];
    Object.keys(slotEntries).forEach(function (k) {
      slotEntries[k] = slotEntries[k].filter(function (e) {
        return !(e && String(e.name || '').indexOf(pluginId) >= 0);
      });
    });
  }

  function renderSlotReact(slotName, filterKey) {
    var entries = slotEntries[slotName] || [];
    return entries.filter(function (e) {
      return !filterKey || !e.key || String(e.key) === String(filterKey);
    }).map(function (e) {
      try {
        return e.component ? renderNode(e.component(e.props || {})) : '';
      } catch (err) { return ''; }
    }).join('');
  }

  global.DshClientShim = {
    loadErrors: loadErrors,
    loadDshClient: loadDshClient,
    unloadDshClient: unloadDshClient,
    renderSlotReact: renderSlotReact,
    slotEntries: slotEntries,
    renderNode: renderNode,
    disposeAll: function () { while (cleanups.length) { try { cleanups.pop()(); } catch (e) {} } }
  };
})(window);
