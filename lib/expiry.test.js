// 到期口径测试：7 天内即将到期只统计「仍有剩余额度的到期积分包」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from './store.js';
import { nearestTraeRemainingExpiry } from './collectors.js';

test('Trae 最近到期时间只统计仍有剩余额度的包：已用光的包不触发到期提醒', () => {
  const now = Date.now();
  const day = 86400000;
  const packs = [
    // 已用光的包，3 天后到期 —— 不应被计入
    { group_name: '每日签到', expire_time: Math.floor((now + 3 * day) / 1000), entitlement_base_info: { quota: { credits_limit: 100 } }, usage: { credits_amount: 100 } },
    // 无限额度包（limit null）2 天后到期 —— 不应被计入
    { group_name: '免费', expire_time: Math.floor((now + 2 * day) / 1000), entitlement_base_info: { quota: {} }, usage: { credits_amount: 0 } },
    // 仍有余额的包，10 天后到期 —— 应被计入
    { group_name: '每日签到', expire_time: Math.floor((now + 10 * day) / 1000), entitlement_base_info: { quota: { credits_limit: 100 } }, usage: { credits_amount: 20 } },
  ];
  const nearest = nearestTraeRemainingExpiry(packs);
  assert.equal(nearest, Math.floor((now + 10 * day) / 1000) * 1000, '只取仍有余额的包的最早到期时间');
  assert.equal(nearestTraeRemainingExpiry([]), null);
  // 只有已用光/无限包时返回 null，不误报即将到期
  assert.equal(nearestTraeRemainingExpiry([packs[0], packs[1]]), null);
});

test('Store.expiringLots / expiring：只有 7 天内到期且仍有余额的包才计入', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'expiry-test-'));
  const store = new Store(path.join(dir, 'usage.sqlite'));
  t.after(() => { store.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const day = 86400000;
  const pollAt = new Date().toISOString();
  // 两个账号：A 有 3 天后到期的余额包；B 的包 20 天后到期
  store.writeExpireLots([
    { platform: 'Trae', account: 'A', grantedAtMs: now - 1000, expireAtMs: now + 3 * day, amount: 50, label: '签到' },
    { platform: 'Trae', account: 'B', grantedAtMs: now - 1000, expireAtMs: now + 20 * day, amount: 80, label: '签到' },
  ], pollAt, ['Trae']);
  store.writeBalances([
    { platform: 'Trae', account: 'A', accountId: 'a', balance: 50, nearestExpiryMs: now + 3 * day, status: 'ok' },
    // B 的 nearestExpiryMs 故意记成 2 天后（模拟旧数据被已用光的包误触发），但到期包在 20 天后
    { platform: 'Trae', account: 'B', accountId: 'b', balance: 80, nearestExpiryMs: now + 2 * day, status: 'ok' },
  ], pollAt);
  const lots = store.expiringLots(7);
  assert.equal(lots.length, 1);
  assert.equal(lots[0].account, 'A');
  const expiring = store.expiring(7);
  assert.equal(expiring.length, 1, '不能把 nearest_expiry_ms 误触发的账号计入');
  assert.equal(expiring[0].account, 'A');
  assert.equal(expiring[0].expiring_amount, 50);
  // 30 天口径：两个账号的到期包都还在 30 天内
  assert.equal(store.expiring(30).length, 2);
});
