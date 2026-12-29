// 通用自定义供应商插件：在控制台「供应商插件」页新增/删除，无需改代码。
// 账号凭据保存在 CRED_DIR/<id>.json（数组 accounts），支持手动导入/删除/列出。
// 该插件不包含采集/签到/直连协议能力时，核心按能力探测自动跳过相关功能。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const credDir = () => process.env.CRED_DIR || '/app/credentials';
const fileOf = id => path.join(credDir(), `${id}.json`);
const mask = v => !v ? '' : (String(v).length <= 12 ? '****' : `${String(v).slice(0, 6)}…${String(v).slice(-4)}(len=${String(v).length})`);
const readPool = id => {
  try { const d = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); return Array.isArray(d) ? { accounts: d } : d; } catch { return { accounts: [] }; }
};
const writePool = (id, pool) => {
  const file = fileOf(id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(pool, null, 2), { mode: 0o600 });
};

export function createCustomProvider(spec) {
  const id = String(spec?.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const name = String(spec?.name || '').trim();
  if (!id || !name) return null;
  const color = String(spec?.color || '#8fb4ff');
  const glyph = String(spec?.glyph || name.slice(0, 2)).slice(0, 4);
  const checkinMode = ['none', 'api', 'manual'].includes(spec?.checkinMode) ? spec.checkinMode : 'none';
  return {
    id, name, color, glyph, custom: true, spec: { ...spec, id, name, color, glyph, checkinMode },
    checkinInfo: checkinMode === 'none' ? '不支持' : (checkinMode === 'manual' ? '手动签到' : '接口签到'),
    ui: { manualToken: true, loginHint: `${name} 为自定义供应商：请使用「手动填写 accessToken」导入账号。`, region: false, authCode: false },
    credentials: {
      list() {
        const pool = readPool(id);
        return (pool.accounts || []).map(a => ({
          platform: name, account: a.label || '', accountId: a.id || '',
          file: `${id}.json`, masked: mask(a.credential?.accessToken), expiresAtMs: a.credential?.expiresAtMs || null,
        }));
      },
      verify: async () => ({ ok: true, status: 200 }),
      import: async (input = {}) => {
        const token = String(input.accessToken || '').trim();
        if (!token) return { ok: false, error: '缺少 accessToken' };
        const pool = readPool(id);
        if (!Array.isArray(pool.accounts)) pool.accounts = [];
        const label = String(input.account || input.accountName || '').trim() || `${name}-${Date.now().toString(36)}`;
        const accountId = String(input.accountId || '').trim() || `cp-${crypto.createHash('sha256').update(token).digest('hex').slice(0, 12)}`;
        const rec = { id: accountId, label, credential: { accessToken: token, refreshToken: String(input.refreshToken || ''), expiresAtMs: input.expiresAtMs || null } };
        const i = pool.accounts.findIndex(a => String(a.id) === accountId || String(a.label) === label);
        if (i >= 0) pool.accounts[i] = rec; else pool.accounts.push(rec);
        writePool(id, pool);
        return { ok: true, platform: name, account: label, accountId, file: `${id}.json`, masked: mask(token) };
      },
      delete: async ({ account, accountId }) => {
        const pool = readPool(id);
        const before = (pool.accounts || []).length;
        pool.accounts = (pool.accounts || []).filter(a => !(
          (accountId && String(a.id) === String(accountId)) || (account && String(a.label) === String(account))
        ));
        if (pool.accounts.length === before) return { ok: false, error: '账号不存在' };
        writePool(id, pool);
        return { ok: true, platform: name, removed: before - pool.accounts.length };
      },
    },
    collectUsage() {}, // 自定义供应商未提供采集协议：无操作
    collectBalances() {},
    checkin: checkinMode === 'none' ? undefined : async () => ({ ok: false, status: 'unsupported', message: `${name} 尚未配置签到协议` }),
  };
}
