/** 种子数据：全新部署只建默认超级管理员（admin / admin@123，首次登录强制改密）；内置 Wiki 页面。 */
import crypto from 'node:crypto'
import { db, nowIso } from './db.js'
import { getUser, setPassword, verifyPassword } from './security.js'
import {
  DEFAULT_ADMIN_PASS, DEFAULT_ADMIN_USER, initialAdminPass, initialAdminUser,
  isBootstrapDone, markBootstrapDone, setMustChangePassword,
} from './bootstrap.js'

export function ensureSeed(): void {
  const d = db()
  const n = (d.prepare('SELECT COUNT(*) AS n FROM users').get() as any).n as number
  if (!n) {
    // 全新部署：只建默认超级管理员，并要求首次登录强制改密
    const salt = crypto.randomBytes(16).toString('hex')
    const hash = crypto.pbkdf2Sync(initialAdminPass(), salt, 120000, 32, 'sha256').toString('hex')
    d.prepare(`INSERT OR IGNORE INTO users (username, salt, hash, pbkdf2_iterations, role, parent_admin, disabled, allow_web_login, credits, total_credits, used_credits, created_at, updated_at, must_change_password) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(initialAdminUser(), salt, hash, 120000, 'superadmin', '', 0, 1, 0, 0, 0, nowIso(), nowIso(), 1)
  }
  ensureConfiguredAdmin()
  // Wiki 内置页面（幂等 upsert）
  const wikiCount = (d.prepare('SELECT COUNT(*) AS n FROM wiki_pages').get() as any).n as number
  if (!wikiCount) seedWiki()
}

function seedWiki(): void {
  const d = db()
  const pages: Array<[string, string, string, string, number]> = [
    ['quickstart', '快速开始', 'public', '## 快速开始\n\n在「模型管理」或「接入点」页生成 `cp_` 开头的虚拟 Key，Base URL 以「接入点」页显示的地址为准（形如 `http://<部署地址>:<端口>/v1`），在客户端里选择模型即可。\n', 1],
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
  if (isBootstrapDone()) return // 引导完成后不再碰任何账号口令（admin@123 已失效且不可恢复）
  const name = initialAdminUser()
  const pass = initialAdminPass()
  const target = getUser(name)
  if (!target) {
    const salt = crypto.randomBytes(16).toString('hex')
    const hash = crypto.pbkdf2Sync(pass, salt, 120000, 32, 'sha256').toString('hex')
    d.prepare(`INSERT OR IGNORE INTO users (username, salt, hash, pbkdf2_iterations, role, parent_admin, disabled, allow_web_login, credits, total_credits, used_credits, created_at, updated_at, must_change_password) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(name, salt, hash, 120000, 'superadmin', '', 0, 1, 0, 0, 0, nowIso(), nowIso(), 1)
    return
  }
  // 引导尚未完成：确保默认超级管理员仍是初始口令且必须改密
  const ok = verifyPassword(pass, target as any)
  if (!ok) setPassword(name, pass)
  d.prepare("UPDATE users SET role='superadmin', disabled=0, allow_web_login=1, must_change_password=1, updated_at=? WHERE username=?").run(nowIso(), name)
}

/** 引导完成标记（改密成功后调用）。 */
export function completeBootstrap(adminUsername: string): void {
  markBootstrapDone(adminUsername)
  setMustChangePassword(adminUsername, false)
}
