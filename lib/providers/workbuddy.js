// WorkBuddy 供应商插件：凭据/采集/签到/刷新/直连/免费窗口/联网搜索。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  collectWbAccount, collectWbBalances, dedupeTrae, displayName,
} from '../collectors.js';
import { checkinWorkBuddy } from '../checkins.js';
import { readWorkBuddyVaultDocument, readWorkBuddySalt, deriveDeviceId, chatWithWorkBuddyAccount, searchWithWorkBuddyAccount, deriveStableConversationId } from '../workbuddy-direct.js';
export { updateWorkBuddyCredential, importWorkBuddy } from '../credentials.js';
import { updateWorkBuddyCredential, importWorkBuddy } from '../credentials.js';
import { startWorkBuddyLogin, pollLogin as pollWorkBuddyLogin, cancelLogin as cancelWorkBuddyLogin, getLogin as getWorkBuddyLogin, submitLoginCode as submitWorkBuddyCode } from '../account-login.js';

const mask = v => !v ? '' : (String(v).length <= 12 ? '****' : `${String(v).slice(0, 6)}…${String(v).slice(-4)}(len=${String(v).length})`);
const credDir = () => process.env.CRED_DIR || '/app/credentials';
const wbVault = () => process.env.WB_VAULT || path.join(credDir(), 'workbuddy-vault/cn');

export const workbuddyProvider = {
  id: 'workbuddy', name: 'WorkBuddy', color: '#6ea8ff', glyph: 'WB',
  ui: { region: true, regionLabel: 'WorkBuddy 区域', authCode: false,
    loginHint: 'WorkBuddy 授权完成后网页提示成功即可；无需授权码。' },
  credentials: {
    list() {
      const out = [];
      try {
        const dir = wbVault();
        for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
          const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          out.push({ platform: 'WorkBuddy', account: d.account?.nickname || f.replace('.json', ''),
            accountId: d.account?.uid || '', file: `workbuddy-vault/cn/${f}`,
            masked: mask(d.auth?.accessToken), expiresAtMs: d.auth?.expiresAt, domain: d.auth?.domain });
        }
      } catch (e) { out.push({ platform: 'WorkBuddy', error: String(e).slice(0, 80) }); }
      return out;
    },
    verify: async ({ accessToken }) => {
      try {
        const r = await fetch('https://www.codebuddy.cn/billing/meter/get-user-request-usage', {
          method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: '{}',
        });
        return { ok: r.ok, status: r.status, error: r.ok ? '' : '鉴权失败' };
      } catch (e) { return { ok: false, error: String(e).slice(0, 120) }; }
    },
    import: importWorkBuddy,
    delete: async ({ account, accountId }) => {
      let files = [];
      try { files = fs.readdirSync(wbVault()).filter(x => x.endsWith('.json')); } catch { return { ok: false, error: '凭据目录不存在' }; }
      let removed = 0;
      for (const f of files) {
        const full = path.join(wbVault(), f);
        let d; try { d = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { continue; }
        if ((accountId && String(d.account?.uid) === String(accountId)) || (account && d.account?.nickname === account)) { fs.rmSync(full, { force: true }); removed++; }
      }
      return removed ? { ok: true, platform: 'WorkBuddy', removed } : { ok: false, error: '账号不存在' };
    },
    update: updateWorkBuddyCredential,
  },
  collectUsage({ cfg, tasks, stats, counts, emitRows }) {
    try {
      const files = fs.readdirSync(cfg.wbVault).filter(f => f.endsWith('.json'));
      for (const f of files) {
        const d = JSON.parse(fs.readFileSync(`${cfg.wbVault}/${f}`, 'utf8'));
        tasks.push(() => collectWbAccount(d, cfg.days || 30, emitRows, stats).then(n => { counts.WorkBuddy = (counts.WorkBuddy || 0) + n; }));
      }
    } catch (e) { stats.errors.push(`WB凭据: ${String(e).slice(0, 60)}`); }
  },
  collectBalances({ cfg, balances, lots, grantedLots, stats }) {
    return collectWbBalances(cfg, balances, stats, lots, grantedLots);
  },
  collectAccountUsage: async ({ accountId, accountName, days, cfg }) => {
    const stats = { errors: [], skipped: [], pages: 0 };
    const rows = [];
    let doc = null;
    for (const f of fs.readdirSync(cfg.wbVault).filter(x => x.endsWith('.json'))) {
      try {
        const d = JSON.parse(fs.readFileSync(`${cfg.wbVault}/${f}`, 'utf8'));
        if (!d?.account?.uid) continue;
        if (String(d.account.uid) === String(accountId) || d.account.nickname === accountName) { doc = d; break; }
        if (!doc) doc = d;
      } catch { /* 跳过损坏文件 */ }
    }
    if (!doc) return { ok: false, error: '找不到 WorkBuddy 凭据', rows: [], stats };
    await collectWbAccount(doc, days, r => rows.push(...r), stats);
    return { ok: true, rows, stats };
  },
  checkin: checkinWorkBuddy,
  login: { start: startWorkBuddyLogin, poll: pollWorkBuddyLogin, cancel: cancelWorkBuddyLogin, get: getWorkBuddyLogin, submitCode: submitWorkBuddyCode, platformName: 'WorkBuddy', accountFromResult: acc => ({ platform: 'WorkBuddy', account: acc.nickname, accountId: acc.uid, accessToken: acc.accessToken, refreshToken: acc.refreshToken, expiresAtMs: acc.expiresAtMs, domain: acc.domain }) },
  rateRefresh: async (opts) => (await import('../rate-refresh.js')).fetchWorkBuddyRates(opts),
  webSearch: searchWithWorkBuddyAccount,
  freeQuotaWindow: true,
  relay: {
    directEnabledKey: 'workbuddyDirectEnabled',
    scopeKey: 'workbuddyDirectScope',
    noteFreeModelWindow: true,
    deriveStableConversationId,
    chat: chatWithWorkBuddyAccount,
    search: searchWithWorkBuddyAccount,
    readCredentials: readWorkBuddyVaultDocument,
    readSalt: readWorkBuddySalt,
    deriveDeviceId,
  },
  deriveDeviceIdentity(accountId, salt, overrides = {}) {
    const ns = 'dsh-connect-workbuddy/device/v1';
    const hash = purpose => crypto.createHash('sha256').update(`${ns}\0${salt}\0${purpose}\0${accountId}`, 'utf8').digest('hex').slice(0, 36);
    return { machineId: hash('machine'), sessionId: hash('session') };
  },
};
