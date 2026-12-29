// 校验 docs/openapi.yaml 的基本结构、关键路径与每个 path 的 HTTP 方法定义
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_FILE = path.join(ROOT, 'docs', 'openapi.yaml');

export const REQUIRED_PATHS = [
  '/health',
  '/api/login',
  '/api/auth/refresh',
  '/api/users',
  '/api/platform/providers',
  '/api/platform/accounts',
  '/api/platform/account-login/start',
  '/api/dashboard',
  '/api/query',
  '/api/balances',
  '/api/credits/detail',
  '/api/monitor/stream',
  '/api/plugins',
  '/api/ui/plugins',
  '/api/hot-reload/apply',
  '/v1/chat/completions',
];

const HTTP_METHODS = ['get', 'post', 'patch', 'delete'];
const REQUIRED_MARKERS = ['openapi: 3.0.3', 'info:', 'paths:', 'components:'];

export function checkOpenApi(file = DEFAULT_FILE) {
  const result = {
    ok: false,
    errors: [],
    paths: [],
    pathCount: 0,
    missingPaths: [],
    pathsWithoutMethod: [],
  };

  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch (err) {
    result.errors.push(`无法读取 ${file}: ${err.message}`);
    result.missingPaths = [...REQUIRED_PATHS];
    return result;
  }

  if (!content.trim()) {
    result.errors.push('文档为空');
    result.missingPaths = [...REQUIRED_PATHS];
    return result;
  }

  for (const marker of REQUIRED_MARKERS) {
    if (!content.includes(marker)) result.errors.push(`缺少必需标记：${marker}`);
  }

  const lines = content.split(/\r?\n/);
  const methodByPath = new Map();
  let inPaths = false;

  for (const line of lines) {
    if (/^[A-Za-z_][\w-]*:/.test(line)) {
      inPaths = /^paths:\s*(?:#.*)?$/.test(line);
      continue;
    }
    if (!inPaths) continue;
    const pathMatch = /^ {2}(\/[^\s:]*):\s*(?:#.*)?$/.exec(line);
    if (pathMatch) {
      methodByPath.set(pathMatch[1], []);
      continue;
    }
    const methodMatch = /^ {4}(get|post|patch|delete):\s*(?:#.*)?$/.exec(line);
    if (methodMatch && methodByPath.size) {
      const lastPath = [...methodByPath.keys()].at(-1);
      const methods = methodByPath.get(lastPath);
      if (!methods.includes(methodMatch[1])) methods.push(methodMatch[1]);
    }
  }

  result.paths = [...methodByPath.keys()];
  result.pathCount = result.paths.length;
  result.missingPaths = REQUIRED_PATHS.filter((p) => !methodByPath.has(p));
  result.pathsWithoutMethod = result.paths.filter((p) =>
    !methodByPath.get(p).some((m) => HTTP_METHODS.includes(m)),
  );

  for (const p of result.missingPaths) result.errors.push(`缺少关键路径：${p}`);
  for (const p of result.pathsWithoutMethod) result.errors.push(`路径缺少 HTTP 方法：${p}`);

  result.ok = result.errors.length === 0;
  return result;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const file = process.argv[2] || DEFAULT_FILE;
  const result = checkOpenApi(file);
  if (result.ok) {
    console.log(`[openapi] PASS (${result.pathCount} paths)`);
  } else {
    for (const error of result.errors) console.error(`[openapi] ${error}`);
    process.exit(1);
  }
}
