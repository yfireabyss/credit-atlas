// 插件：多用户管理（三角色、Web 登录许可、API Key 与积分）
export const plugin = {
  id: 'user-management', version: '1.0.0', capabilities: ['users', 'roles', 'apikeys', 'credits'],
  meta: { name: '多用户管理插件', description: '超级管理员/普通管理员/普通用户、allowWebLogin、API Key 与系统积分' },
  onLoad(ctx) {
    ctx.registerRoute('GET', '/api/plugins/user-management', async () => {
      const users = ctx.auth.listUsers();
      return { ok: true, plugin: 'user-management', userCount: users.length, roles: [...new Set(users.map(u => u.role))], keys: ctx.platform.listVirtualKeys().length };
    });
  },
};
