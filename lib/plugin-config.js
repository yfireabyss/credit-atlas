// 插件 Config JSON Schema 校验与持久化（借鉴 DSH 插件 Config Schema 思路）。
// 仅依赖 Node 内置模块，校验过程不抛未捕获异常；持久化采用 tmp + rename 原子写。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SUPPORTED_TYPES = new Set(['string', 'number', 'integer', 'boolean']);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function cloneJson(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

function safeSet(target, key, value) {
  Object.defineProperty(target, key, {
    value, enumerable: true, writable: true, configurable: true,
  });
}

function typeOfValue(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    return Number.isInteger(v) ? 'integer' : 'number';
  }
  return typeof v;
}

function checkConstraint(key, rule, value) {
  const expected = rule.type;
  if (expected) {
    if (!SUPPORTED_TYPES.has(expected)) return `字段 ${key} 的 schema type 不支持：${String(expected)}`;
    const actual = typeOfValue(value);
    // JSON Schema 语义：integer 是 number 的子类型，number 接受整数与有限小数
    const matched = actual === expected || (expected === 'number' && actual === 'integer');
    if (!matched) {
      const want = expected === 'integer' ? '整数' : expected === 'number' ? '有限数字' : expected;
      return `字段 ${key} 类型错误：期望 ${want}，实际 ${actual || String(value)}`;
    }
  }
  if (Object.prototype.hasOwnProperty.call(rule, 'enum')) {
    const choices = rule.enum;
    if (!Array.isArray(choices) || choices.length === 0) return `字段 ${key} 的 enum 必须是非空数组`;
    if (!choices.some(c => c === value)) {
      return `字段 ${key} 的值不在 enum 允许范围内：${JSON.stringify(value)}，允许：${JSON.stringify(choices)}`;
    }
  }
  if (expected === 'number' || expected === 'integer') {
    if (rule.minimum !== undefined && value < rule.minimum) {
      return `字段 ${key} 小于最小值 ${rule.minimum}：${value}`;
    }
    if (rule.maximum !== undefined && value > rule.maximum) {
      return `字段 ${key} 大于最大值 ${rule.maximum}：${value}`;
    }
  }
  if (expected === 'string') {
    if (rule.minLength !== undefined && value.length < rule.minLength) {
      return `字段 ${key} 长度小于 minLength ${rule.minLength}：${value.length}`;
    }
    if (rule.maxLength !== undefined && value.length > rule.maxLength) {
      return `字段 ${key} 长度大于 maxLength ${rule.maxLength}：${value.length}`;
    }
  }
  return null;
}

/**
 * 按简化 JSON Schema 校验并归一化插件配置。
 * @param {object} schema { type:'object', properties:{...}, required:[...], additionalProperties?:boolean }
 * @param {object} config 待校验的配置
 * @returns {{ok:true, value:object} | {ok:false, error:string}}
 */
export function validateConfig(schema, config) {
  try {
    if (!isPlainObject(schema)) return { ok: false, error: 'schema 必须是对象' };
    if (schema.type !== undefined && schema.type !== 'object') {
      return { ok: false, error: `schema.type 必须是 object，实际 ${String(schema.type)}` };
    }
    if (!isPlainObject(config)) return { ok: false, error: 'config 必须是配置对象' };

    const properties = schema.properties === undefined ? {} : schema.properties;
    if (!isPlainObject(properties)) return { ok: false, error: 'schema.properties 必须是对象' };
    const required = schema.required === undefined ? [] : schema.required;
    if (!Array.isArray(required)) return { ok: false, error: 'schema.required 必须是数组' };

    // required 必须在输入中显式提供，default 仅用于补齐可选字段
    for (const key of required) {
      if (typeof key !== 'string' || UNSAFE_KEYS.has(key) || !Object.prototype.hasOwnProperty.call(config, key)) {
        return { ok: false, error: `缺少必填字段：${String(key)}` };
      }
    }

    const keepAdditional = schema.additionalProperties === true;
    const value = {};
    const sourceKeys = Object.keys(config);

    for (const key of sourceKeys) {
      if (UNSAFE_KEYS.has(key)) continue;
      const rule = Object.prototype.hasOwnProperty.call(properties, key) ? properties[key] : null;
      if (!rule) {
        if (keepAdditional) safeSet(value, key, cloneJson(config[key]));
        continue;
      }
      if (!isPlainObject(rule)) return { ok: false, error: `字段 ${key} 的 schema 规则必须是对象` };
      const err = checkConstraint(key, rule, config[key]);
      if (err) return { ok: false, error: err };
      safeSet(value, key, cloneJson(config[key]));
    }

    for (const key of Object.keys(properties)) {
      if (UNSAFE_KEYS.has(key)) continue;
      const rule = properties[key];
      if (!isPlainObject(rule)) return { ok: false, error: `字段 ${key} 的 schema 规则必须是对象` };
      if (Object.prototype.hasOwnProperty.call(value, key)) continue;
      if (Object.prototype.hasOwnProperty.call(rule, 'default')) {
        const err = checkConstraint(key, rule, rule.default);
        if (err) return { ok: false, error: `字段 ${key} 的默认值无效：${err}` };
        safeSet(value, key, cloneJson(rule.default));
      }
    }

    for (const key of required) {
      if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(value, key)) {
        return { ok: false, error: `缺少必填字段：${String(key)}` };
      }
    }

    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: `配置校验失败：${String(e?.message || e)}` };
  }
}

/** 插件配置持久化存储：每个插件一份经 schema 校验的配置。 */
export class PluginConfigStore {
  constructor(file = process.env.PLUGIN_CONFIG_FILE || '/app/data/plugin-configs.json') {
    this.file = file;
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) return {};
      const raw = fs.readFileSync(this.file, 'utf8');
      if (!raw.trim()) return {};
      const parsed = JSON.parse(raw);
      return isPlainObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  saveAll(obj) {
    if (!isPlainObject(obj)) throw new TypeError('saveAll 需要普通对象');
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* tmp 可能未创建 */ }
      throw e;
    }
    return true;
  }

  get(pluginId) {
    const all = this.load();
    const cfg = Object.prototype.hasOwnProperty.call(all, String(pluginId)) ? all[String(pluginId)] : null;
    return isPlainObject(cfg) ? cloneJson(cfg) : {};
  }

  set(pluginId, schema, config) {
    const id = String(pluginId ?? '');
    if (!id || UNSAFE_KEYS.has(id)) return { ok: false, error: 'pluginId 无效' };
    const checked = validateConfig(schema, config);
    if (!checked.ok) return checked;
    try {
      const all = this.load();
      safeSet(all, id, checked.value);
      this.saveAll(all);
      return { ok: true, value: checked.value };
    } catch (e) {
      return { ok: false, error: `配置写入失败：${String(e?.message || e)}` };
    }
  }

  remove(pluginId) {
    const id = String(pluginId ?? '');
    if (!id || UNSAFE_KEYS.has(id)) return false;
    const all = this.load();
    if (!Object.prototype.hasOwnProperty.call(all, id)) return false;
    delete all[id];
    this.saveAll(all);
    return true;
  }

  list() {
    return cloneJson(this.load());
  }
}
