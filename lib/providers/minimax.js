// MiniMax 供应商插件：额度包账本采集、余额差分、签到、刷新与凭据管理。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { collectMiniMaxAccount, collectMmBalances, collectMiniMaxCalls, readLotSnapshot, writeLotSnapshot, readLotBaseline, writeLotBaseline, todayCst } from '../collectors.js';
import { checkinMiniMax } from '../checkins.js';
import { listCredentials, verifyCredential, importMiniMax } from '../credentials.js';
import { refreshMiniMax } from '../refresh.js';
import { startMiniMaxLogin, pollMiniMaxLogin, cancelMiniMaxLogin, getMiniMaxLogin } from '../minimax-login.js';

const mask = v => !v ? '' : (String(v).length <= 12 ? '****' : `${String(v).slice(0, 6)}…${String(v).slice(-4)}(len=${String(v).length})`);
const credDir = () => process.env.CRED_DIR || '/app/credentials';
const mmPool = () => process.env.MM_POOL || path.join(credDir(), '.minimax-code-pool.json');

export const minimaxProvider = {
  id: 'minimax', name: 'MiniMax', color: '#ff7a9c', glyph: 'MM',
  ui: { region: false, authCode: false, loginHint: 'MiniMax 使用 OAuth 设备码授权：打开授权页并输入页面显示的用户码。', manualToken: true },
  credentials: {
    list() {
      const out = [];
      try {
        const pool = JSON.parse(fs.readFileSync(mmPool(), 'utf8'));
        for (const a of pool.accounts || []) out.push({ platform: 'MiniMax', account: a.label || '', accountId: a.id || '',
          file: '.minimax-code-pool.json', masked: mask(a.credential?.accessToken), expiresAtMs: a.credential?.expiresAtMs, refreshable: !!a.credential?.refreshToken });
      } catch (e) { out.push({ platform: 'MiniMax', error: String(e).slice(0, 80) }); }
      return out;
    },
    verify: ({ accessToken }) => verifyCredential('MiniMax', { accessToken }),
    import: importMiniMax,
    delete: async ({ account, accountId }) => {
      const file = mmPool();
      let pool; try { pool = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { ok: false, error: '凭据文件不存在' }; }
      const before = (pool.accounts || []).length;
      pool.accounts = (pool.accounts || []).filter(a => !(
        (accountId && String(a.id) === String(accountId)) || (account && String(a.label) === String(account))
      ));
      if (pool.accounts.length === before) return { ok: false, error: '账号不存在' };
      const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
      fs.writeFileSync(tmp, JSON.stringify(pool, null, 2), { mode: 0o600 }); fs.renameSync(tmp, file);
      return { ok: true, platform: 'MiniMax', removed: before - pool.accounts.length };
    },
  },
  collectUsage({ cfg, tasks, stats, counts, emitRows }) {
    const lotSnap = readLotSnapshot();
    const today = todayCst();
    const baseline = readLotBaseline();
    let baselineLots = baseline.date === today ? (baseline.lots || {}) : lotSnap;
    if (baseline.date !== today) writeLotBaseline({ date: today, lots: baselineLots });
    try {
      const pool = JSON.parse(fs.readFileSync(cfg.mmPool || cfg.mmAuth, 'utf8'));
      const accts = Array.isArray(pool.accounts) ? pool.accounts : [pool];
      for (const a of accts) {
        if (!a?.credential?.accessToken) continue;
        tasks.push(() => collectMiniMaxAccount(a, emitRows, stats, lotSnap, baselineLots).then(n => { counts.MiniMax = (counts.MiniMax || 0) + n; }));
      }
    } catch (e) { stats.errors.push(`MiniMax池: ${String(e).slice(0, 60)}`); }
    counts.MiniMaxCalls = collectMiniMaxCalls(emitRows);
    // 采集任务完成后写回快照
    tasks.push(() => { writeLotSnapshot(lotSnap); return Promise.resolve(0); });
  },
  collectBalances({ cfg, balances, lots, grantedLots, stats }) {
    return collectMmBalances(cfg, balances, stats, lots, grantedLots);
  },
  checkin: checkinMiniMax,
  refresh: refreshMiniMax,
  login: { start: startMiniMaxLogin, poll: pollMiniMaxLogin, cancel: cancelMiniMaxLogin, get: getMiniMaxLogin,
    platformName: 'MiniMax', accountFromResult: acc => ({ platform: 'MiniMax', account: acc.accountName || acc.nickname,
      accountId: acc.userId, accessToken: acc.accessToken, refreshToken: acc.refreshToken, expiresAtMs: acc.expiresAtMs }) },
};
