/** 种子数据：从旧 users.json 导入用户（含三级角色与积分），无用户时建管理员；内置 Wiki 页面。 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { db, nowIso } from './db.js'
import { settings } from './config.js'
import { getUser, setPassword, verifyPassword } from './security.js'

export function ensureSeed(): void {
  const d = db()
  // 用户：优先从 data/users.json 导入（兼容旧库 salt/hash/pbkdf2Iterations）
  const n = (d.prepare('SELECT COUNT(*) AS n FROM users').get() as any).n as number
  if (!n) {
    const usersFile = path.join(settings.dataDir, 'users.json')
    let imported = 0
    try {
      const doc = JSON.parse(fs.readFileSync(usersFile, 'utf8')) as Record<string, any>
      for (const [username, u] of Object.entries(doc || {})) {
        if (!u || typeof u !== 'object') continue
        d.prepare(`INSERT OR IGNORE INTO users (username, salt, hash, pbkdf2_iterations, role, parent_admin, disabled, allow_web_login, credits, total_credits, used_credits, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(username, String(u.salt || ''), String(u.hash || ''), Number(u.pbkdf2Iterations || 120000), String(u.role || 'user'), String(u.parentAdmin || u.parent_admin || ''), u.disabled ? 1 : 0, u.allowWebLogin === false ? 0 : 1, Number(u.credits || 0), Number(u.totalCredits || 0), Number(u.usedCredits || 0), String(u.createdAt || nowIso()), nowIso())
        imported++
      }
    } catch { /* 文件不存在 */ }
    if (!imported) {
      const salt = crypto.randomBytes(16).toString('hex')
      const hash = crypto.pbkdf2Sync(settings.adminPass, salt, 120000, 32, 'sha256').toString('hex')
      d.prepare(`INSERT OR IGNORE INTO users (username, salt, hash, pbkdf2_iterations, role, parent_admin, disabled, allow_web_login, credits, total_credits, used_credits, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(settings.adminUser, salt, hash, 120000, 'superadmin', '', 0, 1, 0, 0, 0, nowIso(), nowIso())
    }
  }
  ensureConfiguredAdmin()
  // Wiki 内置页面（幂等 upsert）
  const wikiCount = (d.prepare('SELECT COUNT(*) AS n FROM wiki_pages').get() as any).n as number
  if (!wikiCount) seedWiki()
}

function seedWiki(): void {
  const d = db()
  const pages: Array<[string, string, string, string, number]> = [
    ['quickstart', '快速开始', 'public', '## 快速开始\n\n在 **设置 → API Key** 生成 `cp_` 开头的虚拟 Key，Base URL 填 `http://<host>:3100/v1`，在客户端里选择模型即可。\n', 1],
    ['models-rates', '模型与倍率', 'public', '## 模型与倍率\n\n模型列表来自「模型管理」中对外暴露的模型；每个模型按**倍率**扣积分：请求消耗 = token 用量 × 倍率。\n', 2],
    ['credits', '积分规则', 'public', '## 积分规则\n\n调用 `/v1/*` 会按倍率从你的账户余额扣积分；余额不足返回 `402 insufficient_credits`。管理员可在「用户与积分」为你充值。\n', 3],
    ['faq', '常见问题', 'public', '## 常见问题\n\n- 403 `user_suspended`：账号被临时禁用\n- 403 `model_forbidden_for_user`：模型被禁止\n- 402：积分不足\n', 4],
    ['admin-users', '用户与积分管理', 'admin', '## 管理员指南\n\n管理员只能管理自己名下（parent_admin）的普通用户：充值/扣减积分、查看流水、封堵。\n', 10],
    ['admin-blocks', '封堵与限额', 'admin', '## 封堵\n\n在「封堵管理」可按 用户 / 用户×模型 / 用户×供应商 三种粒度临时禁用，到期自动恢复。\n', 11],
    ['super-settings', '系统设置与运维', 'superadmin', '## 超级管理员指南\n\n系统设置、DSH 插件市场、备份迁移、排障。\n', 20],
  ]
  const ins = d.prepare('INSERT INTO wiki_pages (slug, title, content, visibility, ord, updated_at) VALUES (?,?,?,?,?,?)')
  for (const [slug, title, visibility, content, ord] of pages) ins.run(slug, title, content, visibility, ord, nowIso())
}

/**
 * 让 .env 里的管理员账号在库里始终可用（部署后改口令/改用户名，无需手工改库）：
 * - 配置的用户名不存在，且库里只有自动建的默认 superadmin（口令仍是默认值）→ 重命名并设置口令；
 * - 配置的用户名存在，但口令与 .env 不一致 → 重置为 .env 口令（.env 是唯一真源）。
 */
export function ensureConfiguredAdmin(): void {
  const d = db()
  const name = String(settings.adminUser || '').trim()
  const pass = String(settings.adminPass || '')
  if (!name || !pass) return
  const target = getUser(name)
  if (target) {
    if (!verifyPassword(pass, target as any)) {
      setPassword(name, pass)
      d.prepare("UPDATE users SET role='superadmin', disabled=0, allow_web_login=1, updated_at=? WHERE username=?").run(nowIso(), name)
    }
    return
  }
  const rows = d.prepare('SELECT username, role FROM users').all() as any[]
  if (rows.length !== 1) return
  const only = rows[0]
  if (only.role !== 'superadmin' || only.username !== 'admin') return
  d.prepare('UPDATE users SET username=?, updated_at=? WHERE username=?').run(name, nowIso(), only.username)
  setPassword(name, pass)
}
