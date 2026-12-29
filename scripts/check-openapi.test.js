// check-openapi.mjs 单元测试：使用临时 YAML 文件，不改动真实 docs/openapi.yaml
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkOpenApi, REQUIRED_PATHS } from './check-openapi.mjs';

function validYaml() {
  const lines = [
    'openapi: 3.0.3',
    'info:',
    '  title: Credit Atlas API',
    '  version: 1.0.0',
    'paths:',
  ];
  for (const p of REQUIRED_PATHS) {
    lines.push(`  ${p}:`);
    lines.push('    get:');
    lines.push('      summary: ok');
  }
  lines.push('components:');
  lines.push('  schemas: {}');
  return lines.join('\n') + '\n';
}

function withTempYaml(content, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-openapi-'));
  const file = path.join(dir, 'openapi.yaml');
  fs.writeFileSync(file, content, 'utf8');
  try {
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('有效 OpenAPI 文档通过校验且统计路径数', () => {
  withTempYaml(validYaml(), (file) => {
    const r = checkOpenApi(file);
    assert.equal(r.ok, true, r.errors.join('; '));
    assert.equal(r.pathCount, REQUIRED_PATHS.length);
    assert.deepEqual(r.missingPaths, []);
    assert.deepEqual(r.pathsWithoutMethod, []);
  });
});

test('缺失关键路径时校验失败并列出缺失项', () => {
  const yaml = validYaml()
    .replace('  /api/login:\n    get:\n      summary: ok\n', '')
    .replace('  /v1/chat/completions:\n    get:\n      summary: ok\n', '');
  withTempYaml(yaml, (file) => {
    const r = checkOpenApi(file);
    assert.equal(r.ok, false);
    assert.deepEqual(r.missingPaths, ['/api/login', '/v1/chat/completions']);
    assert.ok(r.errors.some((e) => e.includes('缺少关键路径：/api/login')));
  });
});

test('路径没有 HTTP 方法行时校验失败', () => {
  const yaml = validYaml().replace('  /api/dashboard:\n    get:\n      summary: ok\n', '  /api/dashboard:\n');
  withTempYaml(yaml, (file) => {
    const r = checkOpenApi(file);
    assert.equal(r.ok, false);
    assert.deepEqual(r.pathsWithoutMethod, ['/api/dashboard']);
  });
});

test('缺少顶层标记或文件不存在时校验失败', () => {
  withTempYaml('openapi: 3.0.3\ninfo:\npaths:\n', (file) => {
    const r = checkOpenApi(file);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes('缺少必需标记：components:')));
  });
  const r = checkOpenApi(path.join(os.tmpdir(), 'check-openapi-nonexistent-9999.yaml'));
  assert.equal(r.ok, false);
  assert.equal(r.missingPaths.length, REQUIRED_PATHS.length);
});
