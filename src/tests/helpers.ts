/** 测试辅助：完成初始引导（测试环境用自定义 ADMIN_* 口令，不走默认 admin@123 流程）。 */
export async function finishBootstrapForTests(app?: any): Promise<void> {
  const { db } = await import('../db.js')
  const { nowIso } = await import('../db.js')
  // 标记引导完成 + 清除测试管理员的强制改密标记
  const rows = db().prepare('SELECT username FROM users').all() as any[]
  for (const r of rows) db().prepare('UPDATE users SET must_change_password=0 WHERE username=?').run(r.username)
  db().prepare(`INSERT INTO bootstrap_state (id, done, admin_username, completed_at, updated_at) VALUES ('bootstrap',1,?,?,?)
    ON CONFLICT(id) DO UPDATE SET done=1, admin_username=excluded.admin_username, completed_at=excluded.completed_at`)
    .run(rows[0]?.username || 'admin', nowIso(), nowIso())
  void app
}
