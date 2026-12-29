// Trae 供应商插件：凭据/采集/签到/刷新/agent-v3 直连。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { collectTraeAccount, collectTraeBalances, dedupeTrae, displayName } from '../collectors.js';
import { checkinTrae } from '../checkins.js';
export { importTrae, updateTraeCredential } from '../credentials.js';
import { importTrae, updateTraeCredential } from '../credentials.js';
import { startTraeLogin, acceptTraeCallback, pollLogin as pollTraeLogin, cancelLogin as cancelTraeLogin, getLogin as getTraeLogin, submitLoginCode as submitTraeCode } from '../account-login.js';
import { chatWithTraeAccount, readTraeDirectCredentials, deriveTraeConversationId as deriveStableConversationId } from '../trae-direct.js';

const mask = v => !v ? '' : (String(v).length <= 12 ? '****' : `${String(v).slice(0, 6)}…${String(v).slice(-4)}(len=${String(v).length})`);
const credDir = () => process.env.CRED_DIR || '/app/credentials';
const traePool = () => process.env.TRAE_POOL || path.join(credDir(), '.trae-auth.cn.json');

export const traeProvider = {
  id: 'trae', name: 'Trae', color: '#3ddba8', glyph: 'TR',
  ui: { region: false, authCode: true, authCodeLabel: 'Trae 授权码（授权页上显示的 10 分钟有效码）：',
    loginHint: 'Trae 授权完成后页面会显示 10 分钟有效的授权码，请复制并粘贴到下方。' },
  credentials: {
    list() {
      const out = [];
      try {
        const pool = JSON.parse(fs.readFileSync(traePool(), 'utf8'));
        const seen = new Set();
        for (const c of pool.credentials || []) {
          const key = String(c.accountName);
          const dup = seen.has(key); seen.add(key);
          out.push({ platform: 'Trae', account: c.accountName, accountId: c.userId,
            file: '.trae-auth.cn.json', masked: mask(c.accessToken), expiresAtMs: c.expiresAtMs, duplicated: dup });
        }
      } catch (e) { out.push({ platform: 'Trae', error: String(e).slice(0, 80) }); }
      return out;
    },
    verify: async ({ accessToken }) => {
      try {
        const r = await fetch('https://api.trae.cn/trae/api/v1/pay/query_user_usage_group_by_session', {
          method: 'POST', headers: {
            Authorization: `Cloud-IDE-JWT ${accessToken}`, 'X-Ide-Token': accessToken,
            'x-plugin-channel': 'icube-ai', 'User-Agent': 'Trae/0.1.51',
            'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
            'x-custom-trace-id': crypto.randomBytes(16).toString('hex'),
            'request-traffic-type': 'prod', 'Content-Type': 'application/json',
            Origin: 'https://www.trae.cn', Referer: 'https://www.trae.cn/',
          }, body: JSON.stringify({ start_time: Math.floor(Date.now() / 1000) - 86400, end_time: Math.floor(Date.now() / 1000), page_size: 1, page_num: 1, usage_type: [7] }),
        });
        return { ok: r.ok, status: r.status, error: r.ok ? '' : '鉴权失败' };
      } catch (e) { return { ok: false, error: String(e).slice(0, 120) }; }
    },
    import: importTrae,
    delete: async ({ account, accountId }) => {
      const file = traePool();
      let pool; try { pool = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { ok: false, error: '凭据文件不存在' }; }
      const before = (pool.credentials || []).length;
      pool.credentials = (pool.credentials || []).filter(c => !(
        (accountId && String(c.userId) === String(accountId)) || (account && c.accountName === account)
      ));
      if (pool.credentials.length === before) return { ok: false, error: '账号不存在' };
      const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
      fs.writeFileSync(tmp, JSON.stringify(pool, null, 2), { mode: 0o600 }); fs.renameSync(tmp, file);
      return { ok: true, platform: 'Trae', removed: before - pool.credentials.length };
    },
    update: updateTraeCredential,
  },
  collectUsage({ cfg, tasks, stats, counts, emitRows }) {
    try {
      const creds = dedupeTrae(JSON.parse(fs.readFileSync(cfg.traePool, 'utf8')).credentials || []);
      for (const c of creds) tasks.push(() => collectTraeAccount(c, cfg.days || 30, emitRows, stats).then(n => { counts.Trae = (counts.Trae || 0) + n; }));
    } catch (e) { stats.errors.push(`Trae池: ${String(e).slice(0, 60)}`); }
  },
  collectBalances({ cfg, balances, lots, grantedLots, stats }) {
    return collectTraeBalances(cfg, balances, stats, lots, grantedLots);
  },
  collectAccountUsage: async ({ accountId, accountName, days, cfg }) => {
    const stats = { errors: [], skipped: [], pages: 0 };
    const rows = [];
    const pool = JSON.parse(fs.readFileSync(cfg.traePool, 'utf8'));
    const cred = (pool.credentials || []).find(c => String(c.userId) === String(accountId) || c.accountName === accountName);
    if (!cred) return { ok: false, error: '找不到 Trae 凭据', rows: [], stats };
    await collectTraeAccount(cred, days, r => rows.push(...r), stats);
    return { ok: true, rows, stats };
  },
  checkin: checkinTrae,
  login: { start: startTraeLogin, acceptCallback: acceptTraeCallback, poll: pollTraeLogin, cancel: cancelTraeLogin, get: getTraeLogin, submitCode: submitTraeCode, platformName: 'Trae', accountFromResult: acc => ({ platform: 'Trae', account: acc.accountName, accountId: acc.userId, accessToken: acc.accessToken, refreshToken: acc.refreshToken, expiresAtMs: acc.expiresAtMs, host: acc.host }) },
  rateRefresh: async (opts) => (await import('../rate-refresh.js')).fetchTraeRates(opts),
  relay: { directEnabledKey: 'traeDirectEnabled', chat: chatWithTraeAccount, readCredentials: readTraeDirectCredentials, deriveStableConversationId },
};
