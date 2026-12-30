#!/usr/bin/env node
/**
 * 本机凭据快照服务（方案 D 的本机端）
 *
 * 只读地把三个平台的当前凭据暴露给 T430 上的 credit-mcp 容器。
 * 刷新权唯一归本机：MiniMax / Trae 的 refreshToken 一次性轮换，
 * 容器若自行刷新会把本机踢掉（2026-12-09 已实际发生）。
 *
 * 用法：node host-snapshot-server.mjs
 *   环境变量：
 *     SNAPSHOT_PORT  监听端口，默认 3199
 *     SNAPSHOT_TOKEN 访问令牌，必须与容器的 CRED_SYNC_TOKEN 一致
 *     DSH_HOME       默认 ~/.dsh
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PORT = Number(process.env.SNAPSHOT_PORT || 3199);
const TOKEN = process.env.SNAPSHOT_TOKEN || '';
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
// 2026-12-23：MiniMax 号池的权威副本由签到机（dev）推送到这里。
// 本机 DSH 插件内存态会用自己的旧 token 覆盖 ~/.dsh/.minimax-code-pool.json，
// 而 refreshToken 一次性轮换，两边各自刷新会互相踢，导致看板采集全 401。
// 因此快照服务优先读这个不受插件内存态影响的权威副本，没有才回退默认号池。
const AUTHORITATIVE_MM_POOL = process.env.AUTHORITATIVE_MM_POOL ||
  join(DSH_HOME, 'authoritative', '.minimax-code-pool.json');

const readJson = async (name) => {
  try {
    const file = name === '.minimax-code-pool.json' ? AUTHORITATIVE_MM_POOL : join(DSH_HOME, name);
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  if (url.pathname !== '/snapshot') {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
    return;
  }
  if (TOKEN) {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
  }
  const [minimax, trae] = await Promise.all([
    readJson('.minimax-code-pool.json'),
    readJson('.trae-auth.cn.json'),
  ]);
  const body = {
    generatedAtMs: Date.now(),
    minimax: minimax === undefined ? null : {
      schemaVersion: minimax.schemaVersion ?? 1,
      enabled: minimax.enabled === true,
      ...(minimax.currentId === undefined ? {} : { currentId: minimax.currentId }),
      accounts: (minimax.accounts || []).map((a) => ({
        id: a.id, label: a.label, region: a.region, credential: a.credential,
      })),
    },
    trae: trae === undefined ? null : trae,
  };
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[snapshot] listening on 0.0.0.0:${PORT}, DSH_HOME=${DSH_HOME}, auth=${TOKEN ? 'on' : 'off'}`);
});
