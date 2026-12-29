// 插件 Config JSON Schema 校验与持久化单元测试：使用临时文件，不触碰真实数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-config-'));
process.env.PLUGIN_CONFIG_FILE = path.join(root, 'plugin-configs.json');
const { validateConfig, PluginConfigStore } = await import('./plugin-config.js');

const schema = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 2, maxLength: 16, default: 'demo' },
    endpoint: { type: 'string', default: 'https://example.com' },
    retries: { type: 'integer', minimum: 0, maximum: 5, default: 2 },
    ratio: { type: 'number', minimum: 0, maximum: 1 },
    enabled: { type: 'boolean', default: true },
    mode: { type: 'string', enum: ['fast', 'safe'], default: 'safe' },
  },
  required: ['endpoint'],
  additionalProperties: false,
};

test('validateConfig：默认值填充与归一化后返回新对象', () => {
  const input = { endpoint: 'https://api.local' };
  const r = validateConfig(schema, input);
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, {
    endpoint: 'https://api.local',
    name: 'demo',
    retries: 2,
    enabled: true,
    mode: 'safe',
  });
  assert.deepEqual(input, { endpoint: 'https://api.local' }, '不修改调用方输入');
  r.value.name = 'changed';
  assert.equal(input.name, undefined, '返回对象应与输入隔离');
});

test('validateConfig：required 缺失报错', () => {
  const r = validateConfig(schema, { retries: 1 });
  assert.equal(r.ok, false);
  assert.match(r.error, /endpoint/);
  const noDefault = validateConfig({
    type: 'object',
    properties: { token: { type: 'string' } },
    required: ['token'],
  }, {});
  assert.equal(noDefault.ok, false);
  assert.match(noDefault.error, /token/);
});

test('validateConfig：类型错误（string/number/integer/boolean）', () => {
  for (const [key, bad] of [
    ['name', 123],
    ['retries', 1.5],
    ['ratio', '0.5'],
    ['enabled', 'true'],
    ['endpoint', null],
  ]) {
    const r = validateConfig(schema, { endpoint: 'https://api.local', [key]: bad });
    assert.equal(r.ok, false, `${key} 应拒绝 ${String(bad)}`);
    assert.match(r.error, /类型错误/);
  }
  assert.equal(validateConfig(schema, { endpoint: 'https://api.local', retries: 3 }).ok, true);
  assert.equal(validateConfig(schema, { endpoint: 'https://api.local', ratio: 0.25 }).ok, true);
});

test('validateConfig：enum、数值范围、字符串长度', () => {
  const badCases = [
    { mode: 'turbo' },
    { retries: -1 },
    { retries: 6 },
    { ratio: 1.2 },
    { name: 'a' },
    { name: 'a'.repeat(17) },
  ];
  for (const extra of badCases) {
    const r = validateConfig(schema, { endpoint: 'https://api.local', ...extra });
    assert.equal(r.ok, false, `应拒绝 ${JSON.stringify(extra)}`);
    assert.ok(r.error && typeof r.error === 'string');
  }
  assert.equal(validateConfig(schema, { endpoint: 'https://api.local', mode: 'fast', retries: 0, ratio: 0, name: 'ab' }).ok, true);
});

test('validateConfig：additionalProperties 控制未知字段', () => {
  const strict = validateConfig(schema, { endpoint: 'https://api.local', unknown: 42 });
  assert.equal(strict.ok, true);
  assert.equal(strict.value.unknown, undefined, 'additionalProperties 非 true 时去掉未知字段');

  const loose = validateConfig({ ...schema, additionalProperties: true }, { endpoint: 'https://api.local', unknown: { a: 1 } });
  assert.equal(loose.ok, true);
  assert.deepEqual(loose.value.unknown, { a: 1 });

  const noSchema = validateConfig({ type: 'object', properties: {} }, { extra: 'x' });
  assert.equal(noSchema.ok, true);
  assert.deepEqual(noSchema.value, {});
});

test('validateConfig：畸形输入绝不抛未捕获异常', () => {
  const weird = [null, undefined, 123, 'str', [], () => {}, Symbol('x')];
  for (const v of weird) {
    assert.equal(validateConfig(schema, v).ok, false);
    assert.equal(validateConfig(v, {}).ok, false);
  }
  assert.equal(validateConfig({ type: 'object', properties: { a: { type: 'integer' } } }, { a: Infinity }).ok, false);
  assert.equal(validateConfig({ type: 'object', properties: { a: { type: 'integer', default: 'bad' } } }, {}).ok, false);
  assert.equal(validateConfig({ type: 'object', properties: null }, {}).ok, false);
});

test('PluginConfigStore：持久化、校验失败不改文件、remove 与 list 副本', t => {
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new PluginConfigStore();
  assert.deepEqual(store.load(), {});
  assert.deepEqual(store.get('missing'), {});
  assert.deepEqual(store.list(), {});

  const first = store.set('plugin-a', schema, { endpoint: 'https://a.local', retries: 4, noise: 'drop-me' });
  assert.equal(first.ok, true);
  assert.deepEqual(first.value, { endpoint: 'https://a.local', retries: 4, name: 'demo', enabled: true, mode: 'safe' });

  // 文件权限 0o600，且内容已落盘
  assert.equal(fs.statSync(process.env.PLUGIN_CONFIG_FILE).mode & 0o777, 0o600);
  assert.deepEqual(store.load()['plugin-a'], first.value);

  // 校验失败时文件字节不变
  const before = fs.readFileSync(process.env.PLUGIN_CONFIG_FILE, 'utf8');
  const bad = store.set('plugin-b', schema, { endpoint: 'https://b.local', retries: 99 });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /最大值/);
  assert.equal(fs.readFileSync(process.env.PLUGIN_CONFIG_FILE, 'utf8'), before);
  assert.deepEqual(store.get('plugin-b'), {});

  // 另一插件可正常写入，list 返回全部配置的副本
  const second = store.set('plugin-b', schema, { endpoint: 'https://b.local', mode: 'fast' });
  assert.equal(second.ok, true);
  const listed = store.list();
  assert.deepEqual(listed, { 'plugin-a': first.value, 'plugin-b': second.value });
  listed['plugin-a'].name = 'tampered';
  assert.equal(store.get('plugin-a').name, 'demo', 'list 返回副本，修改不影响存储');

  // remove 删除配置并持久化
  assert.equal(store.remove('plugin-a'), true);
  assert.equal(store.remove('plugin-a'), false);
  assert.deepEqual(store.get('plugin-a'), {});
  assert.deepEqual(Object.keys(store.load()), ['plugin-b']);

  // 显式传入路径的构造方式
  const other = path.join(root, 'nested', 'other.json');
  const store2 = new PluginConfigStore(other);
  assert.equal(store2.set('p', schema, { endpoint: 'https://p.local' }).ok, true);
  assert.ok(fs.existsSync(other));
  assert.equal(store2.remove('p'), true);
  assert.deepEqual(store2.load(), {});
});
