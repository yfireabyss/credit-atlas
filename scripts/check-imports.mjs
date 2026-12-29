// 静态扫描所有源码的相对 import，确认目标文件存在（防止漏同步文件导致容器启动崩溃）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '.tmp') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (/\.(m?js)$/.test(e.name)) files.push(full);
  }
}
for (const f of ['server.js', 'frontend']) { const full = path.join(ROOT, f); if (fs.existsSync(full)) fs.statSync(full).isDirectory() ? walk(full) : files.push(full); }
for (const d of ['lib', 'plugins']) walk(path.join(ROOT, d));
const missing = [];
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const re = /(?:from\s+|import\s*\(\s*)['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) {
    const spec = m[1].split('?')[0];
    let target = path.resolve(path.dirname(file), spec);
    const ok = fs.existsSync(target) || fs.existsSync(target + '.js') || fs.existsSync(target + '.mjs') || fs.existsSync(path.join(target, 'index.js'));
    if (!ok) missing.push(`${path.relative(ROOT, file)} -> ${spec}`);
  }
}
if (missing.length) { console.error('[guard] 缺失的本地模块：\n' + missing.join('\n')); process.exit(1); }
console.log(`[guard] 本地 import 全部存在（${files.length} 个文件）`);
