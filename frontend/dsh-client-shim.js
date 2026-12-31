/**
 * DSH Client Slot 兼容层：让 DSH 模型供应插件的 lib/client.js 在中转平台控制台运行。
 *
 * 不部署 DSH；提供 __ModuleLoader__、require 表（react/react-dom/slots/locale）、
 * ctx.slots / ctx.locale / ctx.get('configForms') 等宿主 seam，
 * 并用真实 React 渲染插件注册的配置页与卡片（settings.section / main 等 slot）。
 */
(function (global) {
  'use strict';

  var factories = Object.create(null);
  var slotEntries = Object.create(null);
  var cleanups = [];
  var scopes = Object.create(null);   // pluginId -> settingsScope

  // ---------------- React / ReactDOM ----------------
  function tryLoadReact() {
    try {
      if (global.React && global.ReactDOM) return { React: global.React, ReactDOM: global.ReactDOM };
    } catch (e) {}
    return { React: null, ReactDOM: null };
  }
  var reactLibs = tryLoadReact();

  function createElement(type, props) {
    if (reactLibs.React && typeof reactLibs.React.createElement === 'function') {
      var p = Object.assign({}, props || {});
      var children = [];
      for (var i = 2; i < arguments.length; i++) children.push(arguments[i]);
      if (children.length === 1) p.children = children[0];
      else if (children.length > 1) p.children = children;
      return reactLibs.React.createElement(type, p);
    }
    return { type: type, props: Object.assign({}, props || {}) };
  }

  var jsxRuntime = {
    jsx: function (type, props, key) {
      var p = Object.assign({}, props || {});
      if (key !== undefined && key !== null) p.key = key;
      return createElement(type, p);
    },
    jsxs: function (type, props, key) { return jsxRuntime.jsx(type, props, key); },
    Fragment: (reactLibs.React && reactLibs.React.Fragment) || Symbol.for('react.fragment')
  };

  // ---------------- 宿主 seam：locale ----------------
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

  // ---------------- 宿主 seam：settings scope / configForms ----------------
  function authHeaders() {
    var headers = {};
    try {
      var tok = global.localStorage && global.localStorage.getItem('credit_atlas_token');
      if (tok) headers.Authorization = 'Bearer ' + tok;
    } catch (e) {}
    return headers;
  }

  function apiBase(pluginId) { return '/api/dsh-plugins/' + encodeURIComponent(pluginId); }

  function makeSettingsScope(pluginId) {
    var value = {};
    var listeners = [];
    var loaded = false;

    function notify() {
      listeners.slice().forEach(function (fn) { try { fn({ value: value }); } catch (e) {} });
    }

    function load() {
      return fetch(apiBase(pluginId) + '/config', { headers: authHeaders(), credentials: 'include' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (d && d.config && typeof d.config === 'object') {
            value = d.config;
            loaded = true;
            notify();
          }
          return value;
        })
        .catch(function () { return value; });
    }

    var scope = {
      getSnapshot: function () { return { value: value }; },
      get: function (field) { return value ? value[field] : undefined; },
      subscribe: function (fn) {
        listeners.push(fn);
        try { fn({ value: value }); } catch (e) {}
        return function () { listeners = listeners.filter(function (x) { return x !== fn; }); };
      },
      set: function (field, next) {
        var patch = (typeof field === 'object' && field !== null) ? field : null;
        var body = patch ? { config: patch } : { config: (function () { var o = {}; o[field] = next; return o; })() };
        return fetch(apiBase(pluginId) + '/config', {
          method: 'PUT',
          headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders()),
          credentials: 'include',
          body: JSON.stringify(body)
        }).then(function (r) {
          if (!r.ok) return false;
          return r.json().then(function (d) {
            if (d && d.config && typeof d.config === 'object') value = d.config;
            notify();
            return true;
          });
        }).catch(function () { return false; });
      },
      refresh: load,
      isLoaded: function () { return loaded; }
    };
    scope.load = load;
    scopes[pluginId] = scope;
    return scope;
  }

  function makeConfigForms(pluginId) {
    var scope = scopes[pluginId] || makeSettingsScope(pluginId);
    var namespace = 'settings.' + pluginId.replace(/^dsh-connect-/, '');
    return {
      get: function () { return scope; },
      whileServed: function (candidates, cb) {
        var served = new Set([namespace]);
        if (typeof cb === 'function') { try { cb(served); } catch (e) {} }
        return function () {};
      },
      describe: function () { return Promise.resolve({ namespaces: [namespace] }); }
    };
  }

  // ---------------- 宿主 seam：slots ----------------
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
      var record = { spec: spec, component: comp, key: spec.key || spec.id || (comp && comp.name) || '' };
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

  // 最小 require 模块表：react / react-dom 用真实 UMD，slots/locale 由 shim 提供
  function requireModule(name) {
    if (name === 'react') return reactLibs.React || { createElement: createElement, Fragment: jsxRuntime.Fragment };
    if (name === 'react/jsx-runtime' || name === 'react/jsx-dev-runtime') return jsxRuntime;
    if (name === 'react-dom' || name === 'react-dom/client') return reactLibs.ReactDOM || { createRoot: null };
    if (name === 'slots') return slotService;
    if (name === 'locale') return localeService;
    throw new Error('DSH client shim: 不支持的模块 ' + name);
  }

  // ---------------- ctx ----------------
  function makeCtx(pluginId) {
    var disposers = [];
    var scope = makeSettingsScope(pluginId);
    var forms = makeConfigForms(pluginId);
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
        if (String(name) === 'configForms') return forms;
        if (String(name).indexOf('settings') >= 0) {
          return { create: function () { return { actions: { openSection: function () {} } }; },
                   entries: function () { return []; } };
        }
        return undefined;
      },
      set: function () { return function () {}; },
      pluginId: pluginId,
      settingsScope: scope,
      dispose: function () { while (disposers.length) { try { disposers.pop()(); } catch (e) {} } }
    };
    cleanups.push(ctx.dispose);
    return ctx;
  }

  // ---------------- 模块加载 ----------------
  var loaded = Object.create(null);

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
      var resp = await fetch(src, { headers: authHeaders(), credentials: 'include' });
      if (!resp.ok) throw new Error('加载插件前端失败 HTTP ' + resp.status);
      var code = await resp.text();
      (0, eval)(code);
    }
    var factory = factories[pluginId];
    if (typeof factory !== 'function') throw new Error('插件前端未注册工厂: ' + pluginId);
    var exportsObj = factory(requireModule);
    if (!exportsObj || typeof exportsObj !== 'object') exportsObj = {};
    var ctx = makeCtx(pluginId);
    if (typeof exportsObj.apply === 'function') {
      exportsObj.apply(ctx);
    }
    loaded[pluginId] = { ctx: ctx, exports: exportsObj, scope: ctx.settingsScope };
    try { await ctx.settingsScope.load(); } catch (e) {}
    return loaded[pluginId];
  }

  function unloadDshClient(pluginId) {
    var rec = loaded[pluginId];
    if (rec && rec.ctx && rec.ctx.dispose) rec.ctx.dispose();
    delete loaded[pluginId];
    delete scopes[pluginId];
    Object.keys(slotEntries).forEach(function (k) {
      slotEntries[k] = (slotEntries[k] || []).filter(function (e) {
        return !(e && String(e.key || '').indexOf(pluginId) >= 0);
      });
    });
  }

  // ---------------- React 渲染 ----------------
  var roots = Object.create(null);

  function slotRecord(slotName, filterKey) {
    var entries = slotEntries[slotName] || [];
    if (!entries.length) return null;
    if (filterKey) {
      var hit = entries.filter(function (e) { return String(e.key || '') === String(filterKey); })[0];
      if (hit) return hit;
    }
    return entries[0];
  }

  /** 用真实 React 把某个 slot 的组件渲染进容器；成功返回 true。 */
  function mountSlot(container, slotName, filterKey) {
    if (!container) return false;
    var rec = slotRecord(slotName, filterKey);
    if (!rec || !rec.component) return false;
    var props = {};
    try {
      if (typeof rec.spec.inject === 'function') props = rec.spec.inject() || {};
    } catch (e) { props = {}; }
    if (!reactLibs.React || !reactLibs.ReactDOM || typeof reactLibs.ReactDOM.createRoot !== 'function') {
      container.innerHTML = '<div class="muted">前端缺少 React 运行时，无法渲染该插件界面。</div>';
      return false;
    }
    var key = slotName + '::' + (filterKey || '');
    if (roots[key]) { try { roots[key].unmount(); } catch (e) {} }
    var root = reactLibs.ReactDOM.createRoot(container);
    roots[key] = root;
    root.render(createElement(rec.component, props));
    return true;
  }

  function unmountSlot(slotName, filterKey) {
    var key = slotName + '::' + (filterKey || '');
    if (roots[key]) { try { roots[key].unmount(); } catch (e) {} delete roots[key]; }
  }

  global.DshClientShim = {
    loadDshClient: loadDshClient,
    unloadDshClient: unloadDshClient,
    mountSlot: mountSlot,
    unmountSlot: unmountSlot,
    slotEntries: slotEntries,
    scopes: scopes,
    hasReact: function () { return !!(reactLibs.React && reactLibs.ReactDOM); },
    disposeAll: function () { while (cleanups.length) { try { cleanups.pop()(); } catch (e) {} } }
  };
})(window);
