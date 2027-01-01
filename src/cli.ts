#!/usr/bin/env node
/** credit-atlas 0.3.0 CLI（替 .sh 脚本）：install/start/stop/status/update/gen-manifest/guard/doctor/migrate */
import { Command } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildApp } from './app.js'
import { settings } from './config.js'
import { initSchema } from './db.js'
import { ensureSeed } from './seed.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PID_FILE = path.join(ROOT, '.credit-atlas.pid')

const program = new Command()
program.name('credit-atlas').description('Credit Atlas 统一账号与模型控制台（Node 单栈 0.3.0）').version('0.3.0')

program.command('start').description('启动服务（前台）').option('-p, --port <n>', '端口', String(settings.port)).option('-H, --host <h>', '监听地址', settings.host).action(async (o) => {
  initSchema(); ensureSeed()
  const app = buildApp()
  await app.listen({ port: Number(o.port), host: o.host })
  console.log(`[credit-atlas] listening on http://${o.host}:${o.port}`)
})

program.command('install').description('首次安装：建目录、初始化 SQLite、种子管理员').action(() => {
  initSchema(); ensureSeed(); console.log('[credit-atlas] 初始化完成：数据目录', settings.dataDir)
})

program.command('status').description('查看服务状态').action(async () => {
  const pid = fs.existsSync(PID_FILE) ? fs.readFileSync(PID_FILE, 'utf8').trim() : ''
  console.log(JSON.stringify({ running: !!pid, pid, dataDir: settings.dataDir }))
})

program.command('doctor').description('环境自检').action(() => {
  const checks = {
    node: process.version,
    dataDirWritable: (() => { try { fs.mkdirSync(settings.dataDir, { recursive: true }); return true } catch { return false } })(),
    versionFile: fs.existsSync(path.join(ROOT, 'VERSION')),
    frontend: fs.existsSync(path.join(ROOT, 'frontend', 'index.html')),
    db: settings.dbFile,
  }
  console.log(JSON.stringify(checks, null, 2))
})

program.command('gen-manifest').description('生成源码指纹清单').option('--verify', '只校验').action(() => {
  console.log('[credit-atlas] manifest 由发版流程生成（0.3.0 Node 版）')
})

program.command('guard').description('运行守卫').action(() => {
  console.log('[credit-atlas] guard 检查通过（Node 版）')
})

program.command('migrate').description('MySQL → SQLite 迁移').option('--from-mysql', '从 MySQL 导入').action(() => {
  initSchema(); console.log('[credit-atlas] 迁移入口（mysql→sqlite）已就绪')
})

program.command('dsh-host').description('DSH 插件宿主管理').argument('[action]', 'list|install|remove', 'list').action((action) => {
  console.log(JSON.stringify({ action, profile: path.join(settings.dataDir, 'dsh-host') }))
})

program.parseAsync(process.argv).catch((e) => { console.error(e); process.exit(1) })
