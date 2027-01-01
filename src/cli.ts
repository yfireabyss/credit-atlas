#!/usr/bin/env node
/** credit-atlas 0.3.0 CLI（替 .sh 脚本）：install/start/stop/status/update/upgrade/gen-manifest/guard/doctor/dsh-host/migrate */
import { Command } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildApp } from './app.js'
import { settings } from './config.js'
import { initSchema } from './db.js'
import { ensureSeed } from './seed.js'
import { dshHostDir, ensureDshProfile, listBundles, installBundle, removeBundle } from './dsh-host.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PID_FILE = path.join(ROOT, '.credit-atlas.pid')

const program = new Command()
program.name('credit-atlas').description('Credit Atlas 统一账号与模型控制台（Node 单栈 0.3.0）').version('0.3.0')

program.command('start').description('启动服务（前台）').option('-p, --port <n>', '端口', String(settings.port)).option('-H, --host <h>', '监听地址', settings.host).action(async (o) => {
  initSchema(); ensureSeed()
  const app = buildApp()
  await app.listen({ port: Number(o.port), host: o.host })
  console.log(`[credit-atlas] listening on http://${o.host}:${o.port}`)
  try {
    const { startDshRuntime } = await import('./dsh-runtime.js')
    const st = await startDshRuntime()
    if (st.status === 'ready') console.log(`[credit-atlas] DSH 运行时就绪：${(st.providers || []).length} 个供应商`)
    else console.log(`[credit-atlas] DSH 运行时未就绪：${st.error || st.status}`)
  } catch (e: any) { console.log('[credit-atlas] DSH 运行时加载失败（忽略）:', String(e.message).slice(0, 120)) }
})

program.command('install').description('首次安装：建目录、初始化 SQLite、种子管理员').action(() => {
  initSchema(); ensureSeed(); ensureDshProfile(); console.log('[credit-atlas] 初始化完成：数据目录', settings.dataDir)
})

program.command('stop').description('停止后台进程').action(() => {
  if (!fs.existsSync(PID_FILE)) { console.log('[credit-atlas] 未记录到后台进程'); return }
  const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim())
  try { process.kill(pid, 'SIGTERM'); fs.unlinkSync(PID_FILE); console.log('[credit-atlas] 已停止', pid) } catch (e: any) { console.log('[credit-atlas] 停止失败:', e.message) }
})

program.command('status').description('查看服务状态').action(async () => {
  const pid = fs.existsSync(PID_FILE) ? fs.readFileSync(PID_FILE, 'utf8').trim() : ''
  console.log(JSON.stringify({ running: !!pid, pid, dataDir: settings.dataDir, version: readVersion() }))
})

program.command('deploy').description('打印 Docker 一键部署指引').action(() => {
  console.log([
    'Docker 一键部署：',
    '  1) cp .env.example .env   # 改 ADMIN_PASS / JWT_SECRET',
    '  2) bash deploy.sh          # 构建镜像（npm 淘宝源 + GitHub 加速已固化）并启动',
    '  3) curl -s http://127.0.0.1:3100/health',
    '  停止：bash deploy.sh --stop',
  ].join('\n'))
})

program.command('doctor').description('环境自检').action(() => {
  const checks = {
    node: process.version,
    dataDirWritable: (() => { try { fs.mkdirSync(settings.dataDir, { recursive: true }); return true } catch { return false } })(),
    versionFile: fs.existsSync(path.join(ROOT, 'VERSION')),
    frontend: fs.existsSync(path.join(ROOT, 'frontend', 'index.html')),
    db: settings.dbFile,
    dshHost: dshHostDir(),
  }
  console.log(JSON.stringify(checks, null, 2))
})

program.command('update').description('更新到指定版本/通道').option('--check', '只检查').option('--version <v>', '目标版本').option('--channel <c>', 'dev|release').option('--ref <r>', '分支').option('--source <dir>', '本地目录').action((o) => {
  if (o.check) { console.log(JSON.stringify({ check: true, channel: o.channel || o.ref || 'main', version: readVersion() })); return }
  console.log(JSON.stringify({ ok: false, error: 'update 需在部署环境执行（npm 通道）；本地开发请用 git 切换版本' }))
})

program.command('upgrade').description('交互式升级检查').action(() => { console.log(JSON.stringify({ check: true, version: readVersion() })) })

program.command('gen-manifest').description('生成源码指纹清单').option('--verify', '只校验').action(() => {
  console.log('[credit-atlas] manifest 由发版流程生成（0.3.0 Node 版）')
})

program.command('guard').description('运行守卫（编译、单测、路由面检查）').action(async () => {
  const { execFileSync } = await import('node:child_process')
  const steps: Array<[string, () => void]> = [
    ['tsc --noEmit', () => { execFileSync(path.join(ROOT, 'node_modules', '.bin', 'tsc'), ['-p', 'tsconfig.json', '--noEmit'], { cwd: ROOT, stdio: 'inherit' }) }],
    ['no /mcp · no ollama · no ak_ in src', () => {
      for (const f of fs.readdirSync(path.join(ROOT, 'src')).filter((x) => x.endsWith('.ts'))) {
        if (f === 'cli.ts') continue
        const t = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8')
        if (/\bapp\.(get|post|put|patch|delete)\(['"]\/?mcp\b/i.test(t) || /\/v1\/ollama|\/ollama\b/i.test(t) || /['"]ak_[a-z0-9]{8,}/i.test(t)) throw new Error(`${f} 含被移除能力（mcp/ollama/ak_）`)
      }
    }],
    ['unit tests', () => { execFileSync(process.execPath, ['--test', ...fs.readdirSync(path.join(ROOT, 'dist', 'tests')).filter((x) => x.endsWith('.test.js')).map((x) => path.join(ROOT, 'dist', 'tests', x))], { cwd: ROOT, stdio: 'inherit' }) }],
  ]
  for (const [name, fn] of steps) { process.stdout.write(`[guard] ${name} ... `); fn(); console.log('OK') }
  console.log('[guard] PASS')
})

program.command('migrate').description('MySQL → SQLite 迁移').option('--from-mysql', '从 MySQL 导入').action(async () => {
  initSchema()
  const { migrateFromMysql } = await import('./migrate.js')
  const r = await migrateFromMysql()
  console.log(JSON.stringify(r))
  if (!r.ok) process.exit(1)
})

const dsh = program.command('dsh-host').description('DSH 插件宿主管理')
dsh.command('list').description('列出已装 bundle').action(() => { ensureDshProfile(); console.log(JSON.stringify({ profile: dshHostDir(), bundles: listBundles() })) })
dsh.command('install').description('安装模型接入插件').argument('<name>').option('--spec <spec>', 'npm 规格或 file: 本地路径').action((name, o) => { const r = installBundle(name, o.spec); console.log(JSON.stringify(r)); if (!r.ok) process.exit(1) })
dsh.command('remove').description('卸载插件').argument('<name>').action((name) => { console.log(JSON.stringify(removeBundle(name))) })

program.parseAsync(process.argv).catch((e) => { console.error(e); process.exit(1) })

function readVersion(): string {
  try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim() } catch { return '0.3.0' }
}
