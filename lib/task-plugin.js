// JavaScript 任务插件运行时（借鉴 new-api pluginkit/v1.md 的 manifest + routes + usage 契约）。
// 插件提供 meta { apiVersion, key, name, models, routes } 与 native 处理器；
// 运行时在隔离的 vm 上下文中执行，无主机 I/O（仅可调用宿主注入的安全能力）。
import vm from 'node:vm';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const RESERVED_KEYS = new Set(['api', 'v1', 'v1beta', 'dashboard', 'mj', 'pg', 'assets']);

export class TaskPluginRuntime {
  constructor(dir = process.env.TASK_PLUGIN_DIR || '/app/data/task-plugins') {
    this.dir = dir;
    this.plugins = new Map();
    this.load();
  }
  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const name of fs.readdirSync(this.dir).filter(n => n.endsWith('.js'))) {
      try {
        const code = fs.readFileSync(path.join(this.dir, name), 'utf8');
        const sandbox = { crypto, console, Math, JSON, Date, URL, TextEncoder, TextDecoder };
        vm.createContext(sandbox);
        vm.runInContext(`${code.replace(/^export\s+(?=const|let|var|function|async)/gm, '')}\n;globalThis.__plugin = { meta: typeof meta !== 'undefined' ? meta : undefined, native: typeof native !== 'undefined' ? native : undefined };`, sandbox, { filename: name, timeout: 2000 });
        const mod = sandbox.__plugin || {};
        if (mod.meta?.apiVersion === 1 && mod.meta?.key && !RESERVED_KEYS.has(mod.meta.key)) {
          this.plugins.set(mod.meta.key.toLowerCase(), mod);
        }
      } catch (e) { console.error('[task-plugin] load failed', name, String(e?.message || e).slice(0, 120), String(e?.stack || '').slice(0, 200)); }
    }
  }
  list() {
    return [...this.plugins.values()].map(p => ({
      key: p.meta.key, name: p.meta.name, apiVersion: p.meta.apiVersion, models: p.meta.models || [],
      routes: p.meta.routes || [], protocols: p.meta.protocols || [], version: p.meta.version || '1.0.0',
    }));
  }
  match(method, urlPath) {
    for (const [key, pl] of this.plugins) {
      for (const route of pl.meta.routes || []) {
        if (String(route.method || '').toUpperCase() !== String(method || '').toUpperCase()) continue;
        const rp = String(route.path || '').split('/').filter(Boolean);
        const up = String(urlPath || '').split('/').filter(Boolean);
        if (rp.length !== up.length) continue;
        const params = {};
        let ok = true;
        for (let i = 0; i < rp.length; i += 1) {
          if (rp[i].startsWith(':')) params[rp[i].slice(1)] = decodeURIComponent(up[i]);
          else if (rp[i] !== up[i]) { ok = false; break; }
        }
        if (ok) return { key, plugin: pl, route, params };
      }
    }
    return null;
  }
  /** 执行插件路由处理器；usage 事实按 billing.md 上界约束后返回。 */
  async execute(method, urlPath, body = {}) {
    const m = this.match(method, urlPath);
    if (!m) return null;
    const { plugin, route, params, key } = m;
    const fn = plugin.native?.[route.type];
    if (typeof fn !== 'function') return { ok: false, error: `插件 ${key} 未实现 ${route.type}` };
    const result = await fn({ body, params, query: {}, pluginKey: key });
    const usage = result?.usage || {};
    const bounded = {};
    for (const f of ['input_tokens', 'output_tokens', 'total_tokens', 'seconds', 'count', 'image_count', 'credit']) {
      const v = Number(usage[f]);
      if (Number.isFinite(v) && v >= 0 && v <= 2_000_000) bounded[f] = v;
    }
    return { ...result, pluginKey: key, usage: bounded };
  }
}
