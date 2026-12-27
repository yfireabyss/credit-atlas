// 基准测试：账号级并发采集 vs 串行采集
import { collectAll } from './lib/collectors.js';
import { Store } from './lib/store.js';
import fs from 'node:fs';

const cfg = {
  traePool: '/home/fireabyss/.dsh/.trae-auth.cn.json',
  wbVault: '/home/fireabyss/.dsh/workbuddy-vault/cn',
  mmPool: '/home/fireabyss/.dsh/.minimax-code-pool.json', mmAuth: '/home/fireabyss/.dsh/.minimaxcode-auth.json',
  dshBase: 'http://127.0.0.1:3080',
  days: 3,
};

const store = new Store('/tmp/credit-mcp-bench.sqlite');
const pollAt = new Date().toISOString();
let rows = [], balances = [];

const t0 = Date.now();
const result = await collectAll(
  cfg,
  r => { rows.push(...r); },
  b => { balances.push(...b); },
);
const tCollect = Date.now() - t0;

const t1 = Date.now();
store.writeRows(rows, pollAt);
store.writeBalances(balances, pollAt);
const tWrite = Date.now() - t1;

console.log(JSON.stringify({
  collectMs: tCollect,
  writeMs: tWrite,
  totalMs: Date.now() - t0,
  counts: result.counts,
  rows: rows.length,
  balances: balances.length,
}, null, 2));
