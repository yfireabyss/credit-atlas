// 插件管理器：内置只读插件 + 运行期安装插件 + 启停状态持久化 + Config 校验。
// 参考 DSH Cordis：清单驱动、状态持久化、启停/安装/卸载不重启核心。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function safeJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export class PluginManager {
  constructor({ builtinDir = process.env.PLUGIN_DIR || '/app/plugins',
    userDir = process.env.USER_PLUGIN_DIR || '/app/data/plugins',
    stateFile = process.env.PLUGIN_STATE_FILE || '/app/data/plugin-manager.json',
    configStore = null } = {}) {
    this.builtinDir = builtinDir;
    this.userDir = userDir;
    this.stateFile = stateFile;
    this.configStore = configStore;
    this.manifests = [];
    this.routes = new Map();
    this.errors = {};
    this.slotDefs = [
      { name: 'sidebar.plugins', description: '侧栏「插件」分组下的扩展入口' },
      { name: 'overview.top', description: '运行总览页顶部扩展区' },
      { name: 'topbar.actions', description: '顶部操作栏扩展区' },
    ];
  }

  loadState() {
    const st = safeJson(this.stateFile, { disabled: [] });
    return { disabled: new Set(Array.isArray(st.disabled) ? st.disabled : []) };
  }
  saveState(disabled) {
    atomicWrite(this.stateFile, JSON.stringify({ disabled: [...disabled], updatedAt: new Date().toISOString() }, null, 2));
  }

  isDisabled(id) { return this.loadState().disabled.has(String(id)); }
  setEnabled(id, enabled) {
    if (!ID_RE.test(String(id))) return { ok: false, error: '插件 ID 非法' };
    const st = this.loadState();
    if (enabled) st.disabled.delete(String(id)); else st.disabled.add(String(id));
    this.saveState(st.disabled);
    return { ok: true, id: String(id), enabled: Boolean(enabled) };
  }

  listFiles() {
    const out = new Map();
    for (const dir of [this.builtinDir, this.userDir]) {
      let names = [];
      try { names = fs.readdirSync(dir).filter(n => n.endsWith('.js') && !n.startsWith('.')); } catch { continue; }
      for (const name of names) {
        const id = name.replace(/\.js$/, '');
        if (!ID_RE.test(id)) continue;
        out.set(id, { id, file: path.join(dir, name), writable: dir === this.userDir });
      }
    }
    return [...out.values()];
  }

  uiModulePath(id) {
    if (!ID_RE.test(String(id))) return null;
    for (const dir of [this.userDir, this.builtinDir]) {
      const file = path.join(dir, 'ui', `${id}.js`);
      if (fs.existsSync(file) && fs.statSync(file).size > 0) return file;
    }
    return null;
  }

  install({ id, code, uiCode }) {
    id = String(id || '').trim();
    if (!ID_RE.test(id)) return { ok: false, error: '插件 ID 只允许字母/数字/下划线/连字符，1-64 位' };
    if (!code || typeof code !== 'string') return { ok: false, error: '缺少插件代码 code' };
    const file = path.join(this.userDir, `${id}.js`);
    atomicWrite(file, code);
    if (typeof uiCode === 'string' && uiCode.trim()) atomicWrite(path.join(this.userDir, 'ui', `${id}.js`), uiCode);
    const st = this.loadState(); st.disabled.delete(id); this.saveState(st.disabled);
    return { ok: true, id, installedAt: this.uiModulePath(id) ? this.uiModulePath(id) : file, hasUi: Boolean(uiCode) };
  }

  uninstall(id) {
    id = String(id || '').trim();
    if (!ID_RE.test(id)) return { ok: false, error: '插件 ID 非法' };
    let removed = false;
    for (const f of [path.join(this.userDir, `${id}.js`), path.join(this.userDir, 'ui', `${id}.js`)]) {
      try { if (fs.existsSync(f)) { fs.unlinkSync(f); removed = true; } } catch { /* ignore */ }
    }
    if (!removed) {
      // 内置插件不可删除，只能停用
      const st = this.loadState(); st.disabled.add(id); this.saveState(st.disabled);
      return { ok: true, id, disabledInstead: true };
    }
    const st = this.loadState(); st.disabled.delete(id); this.saveState(st.disabled);
    return { ok: true, id, removed: true };
  }

  /** 加载所有插件，返回 { routes: Map<string,handler>, manifests: [], errors: {} } */
  async load({ platform, auth, cache, store, rbac, taskPlugins, logger = console }) {
    const disabled = this.loadState().disabled;
    const nextRoutes = new Map();
    const nextManifests = [];
    const errors = {};
    for (const item of this.listFiles()) {
      const id = item.id;
      if (disabled.has(id)) continue;
      try {
        const mod = await import(item.file + '?v=' + Date.now() + '-' + crypto.randomBytes(2).toString('hex'));
        const pl = mod.plugin || mod.default || (typeof mod.apply === 'function' ? { id, apply: mod.apply, inject: mod.inject, Config: mod.Config } : null);
        if (!pl) continue;
        if (pl.apiVersion !== undefined && Number(pl.apiVersion) !== 1) throw new Error('apiVersion 仅支持 1');
        const config = this.configStore ? this.configStore.get(id) : {};
        if (pl.Config && this.configStore) {
          const v = this.configStore.set(id, pl.Config, config || {});
          if (!v.ok) throw new Error(`Config 校验失败: ${v.error}`);
        }
        const meta = {
          id, name: pl.name || pl.meta?.name || id, version: pl.version || '1.0.0',
          description: pl.description || pl.meta?.description || '',
          capabilities: Array.isArray(pl.capabilities) ? pl.capabilities : [],
          apiVersion: 1, routes: [], ui: pl.ui || null,
          configSchema: pl.Config || null, config: config || {},
          builtin: !item.writable, enabled: true,
          inject: Array.isArray(pl.inject) ? pl.inject : [],
        };
        const register = (method, routePath, handler) => nextRoutes.set(`${String(method).toUpperCase()} ${routePath}`, handler);
        const ctx = { registerRoute: register, platform, auth, cache, store, rbac, taskPlugins, effect: () => () => {}, on: () => () => {}, logger, config };
        if (typeof pl.apply === 'function') await pl.apply(ctx, config);
        else if (typeof pl.onLoad === 'function') pl.onLoad(ctx);
        meta.routes = [...nextRoutes.keys()].filter(k => k.includes(`/api/plugins/${id}`));
        nextManifests.push(meta);
      } catch (e) { errors[id] = String(e?.message || e).slice(0, 200); logger.error?.('[plugins] load failed', id, errors[id]); }
    }
    for (const id of disabled) {
      if (this.listFiles().some(x => x.id === id)) {
        nextManifests.push({ id, name: id, version: '-', description: '已停用', capabilities: [], apiVersion: 1, routes: [], ui: null, configSchema: null, config: {}, builtin: false, enabled: false, inject: [] });
      }
    }
    this.routes = nextRoutes;
    this.manifests = nextManifests;
    this.errors = errors;
    return { routes: nextRoutes, manifests: nextManifests, errors };
  }

  summary() {
    return {
      plugins: this.manifests,
      slots: this.slotDefs,
      routes: [...this.routes.keys()],
      errors: this.errors,
      disabled: [...this.loadState().disabled],
    };
  }
}
