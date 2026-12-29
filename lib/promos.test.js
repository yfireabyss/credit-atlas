// 促销/权益标签与思考等级解析的单元测试；不访问外网。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePromo, normalizePromoFeed, promoActiveAt, selectPromoBadge, selectPromoMultiplier,
  activePromoBadges, promoLabelSuffix, effortLabel,
} from './promos.js';
import { parseWorkBuddyReasoning, REASONING_EFFORT_LADDER } from './rate-refresh.js';

const samplePromotions = [
  { id: 'hy4-flash-free-trial-202612', kind: 'discount', enabled: true, priority: 200, modelIds: ['hy4.1-flash'],
    badge: { label: '限时免费', color: '#FF0000', display: 'activeOnly' }, discount: { discountedCredits: '0x', displayMode: 'replace', factor: 0 },
    hover: { textZh: '12月1日–1月31日，每日赠送免费额度' },
    schedule: { timezone: 'Asia/Shanghai', validFrom: '2026-12-01T00:00:00+08:00', validUntil: '2027-02-01T00:00:00+08:00' } },
  { id: 'glm-52-night-discount-202607', kind: 'discount', enabled: true, priority: 100, modelIds: ['glm-5.2'],
    badge: { label: '夜间折扣', color: '#009273' }, discount: { discountedCredits: '0.50x', displayMode: 'strikethrough', factor: 0.5 },
    schedule: { timezone: 'Asia/Shanghai', daily: [{ start: '23:00', end: '7:50' }] } },
  { id: 'glm-52-night-discount-daytime-badge', kind: 'discount', enabled: true, priority: 50, modelIds: ['glm-5.2'],
    badge: { label: '夜间折扣', color: '#009273' }, schedule: { timezone: 'Asia/Shanghai', daily: [{ start: '7:50', end: '23:00' }] } },
  { id: 'not-a-promo', kind: 'discount', enabled: true, modelIds: [], badge: {} },
  { id: 'disabled-promo', enabled: false, priority: 999, modelIds: ['glm-5.2'], badge: { label: '已停用' } },
];
const sampleTiers = [
  { id: 'tier-standard-2026q3', enabled: true, priority: 20, modelIds: ['glm-5.3', 'kimi-k3.1-pro'], badge: { label: '订阅优先' }, requiredUserType: 'standard',
    hover: { textZh: '资源紧张，订阅会员享受优先调度。' } },
];

test('促销解析：只保留带标签与 modelIds 的有效条目，过滤无效/停用条目', () => {
  const feed = normalizePromoFeed(samplePromotions, sampleTiers);
  assert.ok(feed['hy4.1-flash'] && feed['hy4.1-flash'].length === 1);
  assert.equal(feed['hy4.1-flash'][0].label, '限时免费');
  assert.equal(feed['hy4.1-flash'][0].discountMultiplier, 0);
  assert.equal(feed['hy4.1-flash'][0].display, 'activeOnly');
  assert.equal(feed['hy4.1-flash'][0].discountDisplayMode, 'replace');
  assert.equal(feed['glm-5.2'].length, 2, '同模型的夜间折扣与白天常驻徽章都应保留');
  assert.equal(feed['glm-5.2'].some(p => p.id === 'disabled-promo'), false);
  assert.equal(feed['glm-5.3'][0].label, '订阅优先');
  assert.equal(feed['glm-5.3'][0].source, 'tier');
  const night = normalizePromo(samplePromotions[1]);
  assert.equal(night.discountMultiplier, 0.5);
  assert.equal(night.discountDisplayMode, 'strikethrough');
  assert.deepEqual(night.schedule.daily, [{ start: '23:00', end: '7:50' }]);
});

test('按时间解析标签与折后倍率：夜间折扣只在夜间打折，白天仍显示常驻徽章但不改价', () => {
  const night = normalizePromo(samplePromotions[1]);
  const dayBadge = normalizePromo(samplePromotions[2]);
  // 北京时间 2026-12-28 23:30
  const nightMs = Date.parse('2026-12-28T23:30:00+08:00');
  assert.equal(promoActiveAt(night, nightMs), true);
  assert.equal(selectPromoBadge([night, dayBadge], nightMs).promo.id, 'glm-52-night-discount-202607');
  assert.equal(selectPromoMultiplier([night, dayBadge], nightMs), 0.5);
  // 北京时间 2026-12-28 10:00（白天）
  const dayMs = Date.parse('2026-12-28T10:00:00+08:00');
  assert.equal(promoActiveAt(night, dayMs), false);
  const chosen = selectPromoBadge([night, dayBadge], dayMs);
  assert.equal(chosen.promo.id, 'glm-52-night-discount-daytime-badge');
  assert.equal(chosen.promo.discountMultiplier, undefined, '白天的常驻徽章不带折扣倍率');
  assert.equal(selectPromoMultiplier([night, dayBadge], dayMs), undefined, '白天不改价');
  assert.equal(activePromoBadges([night, dayBadge], dayMs)[0].discount_multiplier, undefined, '白天对外不报折扣倍率');
  assert.equal(activePromoBadges([night, dayBadge], nightMs)[0].discount_multiplier, 0.5);
});

test('限时免费：绝对有效期内显示徽章并覆盖为 0 倍率，过期后自动消失', () => {
  const free = normalizePromo(samplePromotions[0]);
  const inside = Date.parse('2026-12-28T12:00:00+08:00');
  const after = Date.parse('2027-02-02T12:00:00+08:00');
  assert.equal(promoActiveAt(free, inside), true);
  assert.equal(selectPromoBadge([free], inside).promo.label, '限时免费');
  assert.equal(selectPromoMultiplier([free], inside), 0);
  assert.equal(promoLabelSuffix([free], 0.03, inside), '限时免费');
  assert.equal(promoActiveAt(free, after), false);
  assert.equal(promoLabelSuffix([free], 0.03, after), '', '过期后不再带限时免费标签');
});

test('订阅优先：无 schedule 的权益标签常驻显示，但不产生折扣倍率', () => {
  const tier = normalizePromo(sampleTiers[0], 'tier');
  const now = Date.parse('2026-12-28T12:00:00+08:00');
  const chosen = selectPromoBadge([tier], now);
  assert.equal(chosen.promo.label, '订阅优先');
  assert.equal(chosen.running, false);
  assert.equal(selectPromoMultiplier([tier], now), undefined);
  assert.equal(activePromoBadges([tier], now)[0].label, '订阅优先');
});

test('同名标签去重：夜间折扣的生效项与常驻项同时命中的时段只展示一次（保留生效项）', () => {
  const night = normalizePromo(samplePromotions[1]);
  const dayBadge = normalizePromo(samplePromotions[2]);
  const atNight = Date.parse('2026-12-28T23:30:00+08:00');
  const badges = activePromoBadges([night, dayBadge], atNight);
  assert.equal(badges.filter(b => b.label === '夜间折扣').length, 1, '同名标签只保留一条');
  assert.equal(badges[0].discount_multiplier, 0.5, '保留的是正在打折的那条');
  const atDay = Date.parse('2026-12-28T10:00:00+08:00');
  const dayBadges = activePromoBadges([night, dayBadge], atDay);
  assert.equal(dayBadges.filter(b => b.label === '夜间折扣').length, 1);
  assert.equal(dayBadges[0].discount_multiplier, undefined, '白天不带折扣倍率');
});

test('思考等级解析：复数写法与单数 effort 写法都能归一化，effortLabel 输出中文', () => {
  assert.deepEqual(parseWorkBuddyReasoning({ canDisableThinking: true, defaultEffort: 'high', supportedEfforts: ['low', 'high', 'max'] }),
    { supportedEfforts: ['low', 'high', 'max'], defaultEffort: 'high', canDisableThinking: true, allowOff: true });
  const singular = parseWorkBuddyReasoning({ effort: 'medium', summary: 'auto' });
  assert.deepEqual(singular.supportedEfforts, REASONING_EFFORT_LADDER);
  assert.equal(singular.defaultEffort, 'medium');
  assert.equal(parseWorkBuddyReasoning({ canDisableThinking: false, defaultEffort: 'high', supportedEfforts: ['high'] }).allowOff, false);
  assert.equal(parseWorkBuddyReasoning({}), undefined);
  assert.equal(parseWorkBuddyReasoning(null), undefined);
  assert.equal(effortLabel('low'), '低');
  assert.equal(effortLabel('high'), '高');
  assert.equal(effortLabel('max'), '最高');
  assert.equal(effortLabel('off'), '关闭');
});

test('WorkBuddy 三档内置模式不对外暴露：种子隐藏、历史数据被纠正、无法重新暴露、接口层拦截', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path'); const http = await import('node:http'); const { once } = await import('node:events');
  const { PlatformService } = await import('./platform.js');
  const { seedModelCatalog } = await import('./model-catalog.js');
  for (const id of ['fast-model', 'balanced-model', 'deep-model']) {
    const e = seedModelCatalog().find(x => x.id === id);
    assert.equal(e.exposed, false, `${id} 种子应为不暴露`);
    assert.equal(e.hidden, true, `${id} 应带平台内部标记`);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'internal-only-'));
  const dataDir = path.join(root, 'data'); fs.mkdirSync(dataDir, { recursive: true });
  // 模拟历史数据：三档模式曾被暴露过
  fs.writeFileSync(path.join(dataDir, 'platform.json'), JSON.stringify({ models: { entries: seedModelCatalog().map(e => ({ ...e, exposed: ['fast-model','balanced-model','deep-model'].includes(e.id) ? true : e.exposed })) } }));
  const service = new PlatformService({ dataDir, credDir: path.join(root, 'cred'), credentials: { listCredentials: () => [] }, requestTimeoutMs: 1000, modelsTimeoutMs: 1000 });
  try {
    for (const id of ['fast-model', 'balanced-model', 'deep-model']) {
      const e = service.listModelCatalog().entries.find(x => x.id === id);
      assert.equal(e.exposed, false, `${id} 历史 exposed=true 应被强制纠正为不暴露`);
      assert.equal(e.hidden, true);
      service.updateModelCatalogEntry(id, { exposed: true });
      assert.equal(service.listModelCatalog().entries.find(x => x.id === id).exposed, false, '单条更新无法把三档模式重新暴露');
    }
    service.updateModelCatalogEntry('glm-5.3', { exposed: true });
    const bulk = service.bulkUpdateModelCatalog({ exposed: true });
    assert.ok(bulk.skippedInternalOnly >= 3, '批量暴露应跳过三档模式');
    for (const id of ['fast-model', 'balanced-model', 'deep-model']) {
      assert.equal(service.listModelCatalog().entries.find(x => x.id === id).exposed, false, '批量暴露后三档模式仍不暴露');
    }
    service.updateSettings({ gatewayEnabled: true });
    const key = service.createVirtualKey({ name: 'internal-only', scopes: ['relay'] });
    const srv = http.createServer((req, res) => { void service.handleRelay(req, res, null, req.url); });
    srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
    const base = `http://127.0.0.1:${srv.address().port}`;
    try {
      const list = await (await fetch(base + '/v1/models', { headers: { authorization: `Bearer ${key.secret}` } })).json();
      const ids = list.data.map(m => m.id);
      for (const id of ['fast-model', 'balanced-model', 'deep-model']) {
        assert.equal(ids.includes(id), false, `${id} 不应出现在 /v1/models`);
      }
      // 直接调用三档模式应返回 404
      for (const id of ['fast-model', 'balanced-model', 'deep-model']) {
        const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: id, messages: [{ role: 'user', content: 'hi' }] }) });
        assert.equal(r.status, 404, `${id} 直接调用应 404`);
        const j = await r.json();
        assert.equal(j.error.code, 'model_not_found');
      }
      // 三档自动模式名称与顺序保持正确
      const modes = list.data.filter(m => m.auto).slice(0, 3);
      assert.deepEqual(modes.map(m => m.name), ['免费优先', '速度优先', '性能优先']);
      assert.deepEqual(modes.map(m => m.id), ['auto-free', 'auto-speed', 'auto-performance']);
    } finally { srv.close(); }
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('对外响应清洗：内部轮换/上游异常提示被剔除，正常正文保留', async () => {
  const { stripInternalNotices, isInternalNoticeText } = await import('./promos.js');
  const raw = '葛根茶可以适量喝。\n\n> [dsh-connect-workbuddy] 「182****8791」上游异常，已改用池中另一个账号回答\n\n注意脾胃虚寒者少喝。';
  const cleaned = stripInternalNotices(raw);
  assert.ok(!/dsh-connect-workbuddy|池中另一个账号|上游异常|182\*\*\*\*8791/.test(cleaned), '内部提示必须被剔除：' + cleaned);
  assert.match(cleaned, /葛根茶可以适量喝/);
  assert.match(cleaned, /注意脾胃虚寒者少喝/);
  assert.equal(stripInternalNotices('正常回答，没有任何内部提示。'), '正常回答，没有任何内部提示。');
  assert.equal(stripInternalNotices(''), '');
  assert.equal(isInternalNoticeText('> [dsh-connect-workbuddy] 「182****8791」上游异常，已改用池中另一个账号回答'), true);
  assert.equal(isInternalNoticeText('葛根茶可以适量喝。'), false);
  assert.equal(stripInternalNotices('正常回答\n\n> [dsh-connect-workbuddy] 「138****0000」上游异常，已改用池中另一个账号回答\n\n继续回答').includes('池中'), false);
});

test('默认自动管理号池：自动签到默认开启且每日只签一次（已签到跳过、失败按间隔重试），自动续期默认开启', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-manage-'));
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-1', accountId: 'wb-1', file: 'wb1.json', masked: 'x…1' },
    { platform: 'Trae', account: 'tr-1', accountId: 'tr-1', file: 'tr1.json', masked: 'y…1' },
  ];
  const calls = [];
  let wbFail = true;
  const service = new PlatformService({
    dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed },
    requestTimeoutMs: 1000, modelsTimeoutMs: 1000,
    checkinHandler: async (account) => {
      calls.push(account.account);
      if (account.account === 'wb-1' && wbFail) return { ok: false, status: 'failed', message: '上游 500' };
      return { ok: true, status: 'claimed', credit: 100, message: '签到成功' };
    },
    refreshAllCredentials: async () => ({ results: [] }),
  });
  try {
    const s = service.getSettings();
    assert.equal(s.checkinEnabled, true, '自动签到默认开启');
    assert.equal(s.refreshEnabled, true, '自动续期默认开启');
    assert.equal(s.checkinOwnerAcknowledged, true, '默认已确认唯一写入者');

    // 新语义：每一轮只签一个待签账号（按设定间隔逐一错峰签到）
    await service.automaticCheckinTick();
    assert.equal(calls.length, 1, '首轮只签一个账号');
    assert.equal(calls[0], 'wb-1');
    await service.automaticCheckinTick();
    assert.equal(calls.length, 2, '失败后立即轮到下一账号 tr-1，不空等');
    // 等待失败重试间隔（默认 checkinIntervalMs=300000；测试内调小以便快速验证逐一错峰）
    const wb = service.state.accounts.find(a => a.account === 'wb-1');
    wbFail = false;
    wb.checkin.lastRunAt = new Date(Date.now() - 2 * 3600_000).toISOString();
    const tr = service.state.accounts.find(a => a.account === 'tr-1');
    tr.checkin.lastRunAt = new Date(Date.now() - 2 * 3600_000).toISOString();
    tr.checkin.lastStatus = 'failed';
    await service.automaticCheckinTick();
    assert.equal(calls.length, 3, '到期待签账号按间隔逐一重试');
    assert.equal(calls.at(-1), 'wb-1');
    await service.automaticCheckinTick();
    assert.equal(calls.length, 4, '按间隔轮到另一个待签账号');
    assert.equal(calls.at(-1), 'tr-1');
    assert.equal(service.state.accounts.find(a => a.account === 'tr-1').checkin.lastStatus, 'claimed');
    // 当天已成功的账号不再重复请求
    await service.automaticCheckinTick();
    assert.equal(calls.length, 4, '当天已成功的账号不再重复请求');
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('平台模型按平台独立启用：WorkBuddy 与 Trae 可分别启停、全部停用自动取消对外启用；模型对外启用/停用为手动切换', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const { MODEL_CATALOG_SEED } = await import('./model-catalog.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-toggle-'));
  const listed = [
    { platform: 'WorkBuddy', account: 'wb', accountId: 'wb', file: 'wb.json', masked: 'w…1' },
    { platform: 'Trae', account: 'tr', accountId: 'tr', file: 'tr.json', masked: 't…1' },
  ];
  const service = new PlatformService({
    dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed },
    requestTimeoutMs: 1000, modelsTimeoutMs: 1000,
    checkinHandler: async () => ({ ok: true, status: 'already', credit: 100, message: '已领取' }),
    refreshAllCredentials: async () => ({ results: [] }),
  });
  try {
    const cat = service.ensureModelCatalog();
    // 找一个双平台合并模型
    const merged = cat.entries.find(e => e.bindings.workbuddy && e.bindings.trae);
    assert.ok(merged, '目录中应存在双平台合并模型');
    // 初始：默认暴露规则由 seed 决定；先确保两平台都启用
    service.updateModelCatalogEntry(merged.id, { exposed: true, bindings: { workbuddy: { enabled: true }, trae: { enabled: true } } });
    let entry = service.listModelCatalog().entries.find(e => e.id === merged.id);
    assert.equal(entry.exposed, true);
    assert.equal(entry.bindings.workbuddy.enabled, true);
    assert.equal(entry.bindings.trae.enabled, true);
    assert.deepEqual(entry.platforms.sort(), ['trae', 'workbuddy']);

    // 只停用 WorkBuddy，Trae 仍可用，模型仍对外暴露
    service.updateModelCatalogEntry(merged.id, { bindings: { workbuddy: { enabled: false } } });
    entry = service.listModelCatalog().entries.find(e => e.id === merged.id);
    assert.equal(entry.bindings.workbuddy.enabled, false);
    assert.equal(entry.bindings.trae.enabled, true, '停用 WorkBuddy 不应影响 Trae');
    assert.deepEqual(entry.platforms, ['trae'], '只有一个平台可用');
    assert.equal(entry.exposed, true, '仍有一个平台启用时保持对外暴露');

    // 再停用 Trae → 两平台皆停用，整条模型自动停止对外暴露
    service.updateModelCatalogEntry(merged.id, { bindings: { trae: { enabled: false } } });
    entry = service.listModelCatalog().entries.find(e => e.id === merged.id);
    assert.equal(entry.bindings.trae.enabled, false);
    assert.equal(entry.exposed, false, '所有平台都停用后不再对外暴露');
    assert.equal(service.listExposedModels().some(m => m.id === merged.id), false);

    // 重新只启用 WorkBuddy → 模型恢复对外启用
    service.updateModelCatalogEntry(merged.id, { bindings: { workbuddy: { enabled: true } } });
    entry = service.listModelCatalog().entries.find(e => e.id === merged.id);
    assert.equal(entry.exposed, true, '重新启用任一平台即恢复对外暴露');
    assert.deepEqual(entry.platforms, ['workbuddy'], '只启用 WorkBuddy 时 platforms 仅含 workbuddy');

    // 手动关闭对外启用，平台开关保持原样
    service.updateModelCatalogEntry(merged.id, { exposed: false });
    entry = service.listModelCatalog().entries.find(e => e.id === merged.id);
    assert.equal(entry.exposed, false);
    assert.equal(entry.bindings.workbuddy.enabled, true, '关闭对外启用不改平台绑定');

    // 批量按平台启停
    const traeRich = cat.entries.find(e => e.bindings.trae && !e.bindings.workbuddy);
    assert.ok(traeRich, '目录中应存在仅 Trae 模型');
    service.bulkUpdateModelCatalog({ platform: 'trae', exposed: false });
    const tr = service.listModelCatalog().entries.find(e => e.id === traeRich.id);
    assert.equal(tr.bindings.trae.enabled, false, '按平台批量停用应只作用于该平台绑定');
    assert.equal(tr.exposed, false);
    service.bulkUpdateModelCatalog({ platform: 'trae', exposed: true });
    const tr2 = service.listModelCatalog().entries.find(e => e.id === traeRich.id);
    assert.equal(tr2.bindings.trae.enabled, true);
    assert.equal(tr2.exposed, true);

    // 摘要按平台统计启用数
    const sum = service.listModelCatalog().summary;
    assert.ok(sum.byPlatform && sum.byPlatform.workbuddy && sum.byPlatform.trae, 'summary 应带分平台统计');
    assert.ok(sum.byPlatform.workbuddy.enabled <= sum.byPlatform.workbuddy.total);
    assert.ok(sum.byPlatform.trae.enabled <= sum.byPlatform.trae.total);
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('自定义模型名称：设置后在 /v1/models 与请求/响应中以自定义名对外，原 id 仍可调用，冲突与保留名校验', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path'); const http = await import('node:http'); const { once } = await import('node:events');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-name-'));
  // 外部网关 mock：返回一段固定回复，并记录收到的 model
  const seen = [];
  const gw = http.createServer(async (req, res) => { for await (const _ of req) {} const body = req.body; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'ignored', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })); });
  gw.listen(0, '127.0.0.1'); await once(gw, 'listening');
  process.env.DSH_MODEL_GATEWAY_URL = `http://127.0.0.1:${gw.address().port}`; process.env.DSH_MODEL_GATEWAY_KEY = 'k';
  const listed = [{ platform: 'Trae', account: 'tr', accountId: 'tr', file: 'tr.json', masked: 't…1' }];
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, requestTimeoutMs: 2000, modelsTimeoutMs: 1000, checkinHandler: async () => ({ ok: true, status: 'already', credit: 100, message: '已签' }), refreshAllCredentials: async () => ({ results: [] }) });
  const srv = http.createServer((req, res) => { void service.handleRelay(req, res, null, req.url); });
  srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    service.updateModelCatalogEntry('glm-5.3', { exposed: true });
    assert.throws(() => service.updateModelCatalogEntry('glm-5.3', { customName: 'auto-free' }), /保留名称/);
    assert.throws(() => service.updateModelCatalogEntry('glm-5.3', { customName: 'glm-5.3-flash' }), /已被模型|占用|保留/);
    const updated = service.updateModelCatalogEntry('glm-5.3', { customName: 'my-custom-glm' });
    assert.equal(updated.customName, 'my-custom-glm');
    assert.equal(updated.externalId, 'my-custom-glm');
    // /v1/models 以自定义名对外
    const key = service.createVirtualKey({ name: 'cn', scopes: ['relay'] });
    const list = await (await fetch(base + '/v1/models', { headers: { authorization: `Bearer ${key.secret}` } })).json();
    const items = list.data.map(m => m.id);
    assert.ok(items.includes('my-custom-glm-wb') && items.includes('my-custom-glm-trae'), '/v1/models 应展示带平台标注的自定义模型名');
    assert.ok(!items.includes('glm-5.3'), '/v1/models 不应再显示原 id');
    // 用自定义名请求：成功并回显自定义名
    const r1 = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'my-custom-glm', messages: [{ role: 'user', content: 'hi' }] }) });
    assert.equal(r1.status, 200);
    assert.equal((await r1.json()).model, 'my-custom-glm', '响应 model 应为自定义名');
    // 原 id 仍可调用（兼容别名）
    const r2 = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'glm-5.3', messages: [{ role: 'user', content: 'hi' }] }) });
    assert.equal(r2.status, 200);
    assert.equal((await r2.json()).model, 'my-custom-glm', '原 id 调用时响应仍回显自定义名');
    // 清空自定义名恢复原 id
    service.updateModelCatalogEntry('glm-5.3', { customName: '' });
    const list2 = await (await fetch(base + '/v1/models', { headers: { authorization: `Bearer ${key.secret}` } })).json();
    assert.ok(list2.data.some(m => (m.id === 'glm-5.3-wb' || m.id === 'glm-5.3-trae') && !m.customName));
    // 三档内置模式不允许自定义名
    assert.throws(() => service.updateModelCatalogEntry('fast-model', { customName: 'fast-alias' }), /内置三档模式/);
  } finally { srv.close(); gw.close(); service.close(); delete process.env.DSH_MODEL_GATEWAY_URL; delete process.env.DSH_MODEL_GATEWAY_KEY; fs.rmSync(root, { recursive: true, force: true }); }
});

test('轮换策略增强：多级优先级（积分包到期优先/余额优先/多级排序）与多策略方案 CRUD/启用生效', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rot-profiles-'));
  const now = Date.now();
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-a', accountId: 'a', file: 'a.json', masked: 'a…' },
    { platform: 'WorkBuddy', account: 'wb-b', accountId: 'b', file: 'b.json', masked: 'b…' },
    { platform: 'Trae', account: 'tr-a', accountId: 'ta', file: 'ta.json', masked: 'ta…' },
  ];
  // 积分包到期时间：a 晚（10 天后）、b 早（2 天后）；余额 b 多、a 少
  const balanceLookup = () => ([
    { platform: 'WorkBuddy', account: 'wb-a', account_id: 'a', balance: 50, nearest_expiry_ms: now + 10 * 86400000 },
    { platform: 'WorkBuddy', account: 'wb-b', account_id: 'b', balance: 200, nearest_expiry_ms: now + 2 * 86400000 },
    { platform: 'Trae', account: 'tr-a', account_id: 'ta', balance: 10, nearest_expiry_ms: now + 5 * 86400000 },
  ]);
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, balanceLookup, requestTimeoutMs: 1000, modelsTimeoutMs: 1000 });
  try {
    // 默认多级：priority(相同100) → lastUsedAt(都0) → createdAt → 稳定取首个 a
    const fields = service.getRotationPriorityFields().map(f => f.id);
    assert.ok(fields.includes('packageExpiry') && fields.includes('balance'), '字段清单应包含积分包到期时间与余额');

    // 1) 按积分包到期时间优先：b（2 天后到期）应排第一、a 第二
    let s = service.updateAccountRotationSettings({ strategy: 'priority', priorityLevels: [{ field: 'packageExpiry', direction: 'asc' }] });
    assert.deepEqual(s.priorityLevels, [{ field: 'packageExpiry', direction: 'asc' }]);
    let pick = service.pickNextAccount({ platform: 'WorkBuddy', purpose: 'model' });
    assert.equal(pick.ok, true);
    assert.equal(pick.account.account, 'wb-b', '按积分包到期升序应先选快到期账号');
    assert.equal(pick.candidates[0].nearestExpiryMs, now + 2 * 86400000, '候选应带最近到期时间');
    assert.equal(pick.candidates[1].nearestExpiryMs, now + 10 * 86400000);

    // 2) 按余额降序优先：b（200）先于 a（50）
    service.updateAccountRotationSettings({ priorityLevels: [{ field: 'balance', direction: 'desc' }] });
    pick = service.pickNextAccount({ platform: 'WorkBuddy', purpose: 'model' });
    assert.equal(pick.account.account, 'wb-b', '按余额降序应选余额多账号');

    // 3) 多级：先 priority 升序，再积分包到期升序（给 a 设更小优先级 → a 先，即使 b 到期更早）
    service.updateAccount(idOf(service, 'wb-a'), { priority: 10 });
    service.updateAccountRotationSettings({ priorityLevels: [{ field: 'priority', direction: 'asc' }, { field: 'packageExpiry', direction: 'asc' }] });
    pick = service.pickNextAccount({ platform: 'WorkBuddy', purpose: 'model' });
    assert.equal(pick.account.account, 'wb-a', '第一级 priority 决定 a 优先');
    assert.deepEqual(pick.priorityLevels.map(l => l.field), ['priority', 'packageExpiry']);
    // 第二级在 priority 相同后才生效：把 a 的 priority 调回与 b 相同(100) → 按到期升序应是 b
    service.updateAccount(idOf(service, 'wb-a'), { priority: 100 });
    pick = service.pickNextAccount({ platform: 'WorkBuddy', purpose: 'model' });
    assert.equal(pick.account.account, 'wb-b', '第一级打平后第二级积分包到期升序生效');

    // 校验：空层级拒绝
    assert.throws(() => service.updateAccountRotationSettings({ priorityLevels: [] }), /至少需要一级/);

    // 4) 多策略方案 CRUD 与启用
    const pExpiry = service.createRotationProfile({ name: '临期优先', description: '积分包先到期先用', strategy: 'priority', priorityLevels: [{ field: 'packageExpiry', direction: 'asc' }], platformScope: ['WorkBuddy'], purpose: { model: true, checkin: true, search: false } });
    assert.ok(pExpiry.id);
    assert.throws(() => service.createRotationProfile({ name: '临期优先' }), /同名方案/);
    const pBalance = service.createRotationProfile({ name: '余额优先', strategy: 'priority', priorityLevels: [{ field: 'balance', direction: 'desc' }] });
    assert.equal(service.listRotationProfiles().length, 2);
    // 未激活时，按平台匹配到「临期优先」（WorkBuddy）→ 选 b
    const eff1 = service.effectiveRotationFor({ platform: 'WorkBuddy', purpose: 'model' });
    assert.equal(eff1.profileId, pExpiry.id, '应按平台匹配到 WorkBuddy 方案');
    pick = service.pickNextAccount({ platform: 'WorkBuddy', purpose: 'model' });
    assert.equal(pick.account.account, 'wb-b');
    // 激活「余额优先」→ 全局被覆盖；查询 Trae 时应命中激活方案（不是平台方案），选 tr-a
    const act = service.activateRotationProfile(pBalance.id);
    assert.equal(act.active, true);
    const eff2 = service.effectiveRotationFor({ platform: 'Trae', purpose: 'model' });
    assert.equal(eff2.profileId, pBalance.id, '激活方案应最先生效');
    pick = service.pickNextAccount({ platform: 'Trae', purpose: 'model' });
    assert.equal(pick.account.account, 'tr-a');
    // 搜索用途：激活方案 purpose.search 默认 true → 生效
    const effSearch = service.effectiveRotationFor({ platform: 'WorkBuddy', purpose: 'search' });
    assert.equal(effSearch.profileId, pBalance.id);
    // 更新与删除
    const upd = service.updateRotationProfile(pBalance.id, { description: '余额多先用', priorityLevels: [{ field: 'balance', direction: 'desc' }, { field: 'packageExpiry', direction: 'asc' }] });
    assert.equal(upd.description, '余额多先用');
    assert.equal(upd.priorityLevels.length, 2);
    assert.equal(service.deleteRotationProfile(pExpiry.id), true);
    assert.equal(service.listRotationProfiles().length, 1);
    assert.equal(service.deleteRotationProfile('missing'), false);
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
function idOf(service, accountName) {
  return service.listAccounts().find(a => a.account === accountName).id;
}

test('账号可用性检测：单账号与一键全部检测（只读接口判定可用/不可用并写入状态），重新授权返回授权链接', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'account-probe-'));
  const credDir = path.join(root, 'cred');
  // WorkBuddy vault：好账号 token=good-tok，坏账号 token=bad-tok
  const wbDir = path.join(credDir, 'workbuddy-vault', 'cn'); fs.mkdirSync(wbDir, { recursive: true });
  fs.writeFileSync(path.join(wbDir, 'good.json'), JSON.stringify({ accountId: 'good', account: { uid: 'good', nickname: 'wb-good' }, auth: { accessToken: 'good-tok', domain: 'www.codebuddy.cn', expiresAt: 9999999999 } }));
  fs.writeFileSync(path.join(wbDir, 'bad.json'), JSON.stringify({ accountId: 'bad', account: { uid: 'bad', nickname: 'wb-bad' }, auth: { accessToken: 'bad-tok', domain: 'www.codebuddy.cn', expiresAt: 9999999999 } }));
  // Trae pool
  fs.writeFileSync(path.join(credDir, '.trae-auth.cn.json'), JSON.stringify({ version: 2, credentials: [
    { accessToken: 'trae-ok', userId: 'tu1', accountName: 'trae-good', host: 'https://api.trae.cn', expiresAtMs: Date.now() + 86400000 },
    { accessToken: 'trae-dead', userId: 'tu2', accountName: 'trae-bad', host: 'https://api.trae.cn', expiresAtMs: Date.now() + 86400000 },
  ] }));
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-good', accountId: 'good', file: 'good.json', masked: 'g…' },
    { platform: 'WorkBuddy', account: 'wb-bad', accountId: 'bad', file: 'bad.json', masked: 'b…' },
    { platform: 'Trae', account: 'trae-good', accountId: 'tu1', file: '.trae-auth.cn.json', masked: 't…' },
    { platform: 'Trae', account: 'trae-bad', accountId: 'tu2', file: '.trae-auth.cn.json', masked: 't…' },
  ];
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url); const auth = (init.headers || {}).Authorization || '';
    calls.push({ u, auth });
    if (u.includes('checkin-activity-status')) {
      if (auth.includes('good-tok')) return new Response(JSON.stringify({ code: 0, data: { today_checked_in: false, active: true } }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ code: 12153, msg: 'Offline user session not found' }), { status: 401, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('query_user_usage_group_by_session')) {
      if (auth.includes('trae-ok')) return new Response(JSON.stringify({ total: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response('unauthorized', { status: 401 });
    }
    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir, credentials: { listCredentials: () => listed }, requestTimeoutMs: 2000, modelsTimeoutMs: 1000, fetchImpl });
  try {
    const all = service.listAccounts();
    const goodWb = all.find(a => a.account === 'wb-good');
    const badWb = all.find(a => a.account === 'wb-bad');
    const goodTr = all.find(a => a.account === 'trae-good');
    const badTr = all.find(a => a.account === 'trae-bad');

    // 单账号检测：好账号可用、坏账号不可用并写明原因
    const okProbe = await service.probeAccount(goodWb.id);
    assert.equal(okProbe.ok, true);
    assert.equal(okProbe.status, 'active');
    assert.equal(service.getAccount(goodWb.id).lastProbeAt != null, true, '应记录最近检测时间');
    const badProbe = await service.probeAccount(badWb.id);
    assert.equal(badProbe.ok, false);
    assert.equal(badProbe.status, 'invalid');
    assert.match(badProbe.error, /鉴权失败|401/);
    const badTrProbe = await service.probeAccount(badTr.id);
    assert.equal(badTrProbe.ok, false);
    assert.equal(badTrProbe.status, 'invalid');

    // 一键检测全部：2 可用（wb-good/trae-good）、2 不可用
    const before = calls.length;
    const res = await service.probeAllAccounts();
    assert.equal(res.total, 4);
    assert.equal(res.available, 2, '可用账号应为 2 个');
    assert.equal(res.unavailable, 2, '不可用账号应为 2 个');
    assert.ok(calls.length - before >= 4, '每个账号都应调用一次平台只读接口');
    const states = Object.fromEntries(res.results.map(r => [r.account, r.ok]));
    assert.deepEqual(states, { 'wb-good': true, 'wb-bad': false, 'trae-good': true, 'trae-bad': false });
    // 检测不改权重/优先级
    assert.equal(service.getAccount(goodTr.id).priority, 100);
    // 不存在的账号
    assert.equal(await service.probeAccount('missing-id'), null);

    // 重新授权：返回模块级 start* 的结果（这里只验证账号不存在与不支持的情形）
    const none = await service.reauthorizeAccount('missing-id');
    assert.equal(none.ok, false);
    assert.match(none.error, /账号不存在/);
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('账号显示手机号：platform 从 dataDir/phone-map.json 读取平台映射，优先用 accountId 映射手机号作 displayName', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-display-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'phone-map.json'), JSON.stringify({ trae: { tu1: '18653762913' }, workbuddy: { '18543319462824d21458c725': '15264713762' } }));
  const listed = [
    { platform: 'Trae', account: '用户019933', accountId: 'tu1', file: '.trae-auth.cn.json', masked: 't…1' },
    { platform: 'WorkBuddy', account: '路漫求索', accountId: '18543319462824d21458c725', file: 'a.json', masked: 'w…1' },
    { platform: 'WorkBuddy', account: 'wb-nomap', accountId: 'wb-nomap', file: 'b.json', masked: 'w…2' },
    { platform: 'Trae', account: '无映射账号', accountId: 'tu-unknown', file: '.trae-auth.cn.json', masked: 't…2' },
  ];
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, requestTimeoutMs: 1000, modelsTimeoutMs: 1000 });
  try {
    const accounts = service.listAccounts();
    const tr = accounts.find(a => a.accountId === 'tu1');
    assert.equal(tr.displayPhone, '18653762913', 'Trae 账号应映射到手机号');
    assert.equal(tr.displayName, '18653762913', 'displayName 以手机号优先');
    const wb = accounts.find(a => a.accountId === '18543319462824d21458c725');
    assert.equal(wb.displayPhone, '15264713762', 'WorkBuddy 也带手机号字段供检索');
    assert.equal(wb.displayName, '15264713762', '所有账号显示名统一为手机号');
    const wbNoMap = accounts.find(a => a.accountId === 'wb-nomap');
    assert.equal(wbNoMap ? wbNoMap.displayName : '', wbNoMap ? 'wb-nomap' : '');
    const unknown = accounts.find(a => a.accountId === 'tu-unknown');
    assert.equal(unknown.displayPhone, '', '无映射时 displayPhone 为空');
    assert.equal(unknown.displayName, '无映射账号', '无映射时回退原账号名');
    assert.equal(service.getAccount(tr.id).displayPhone, '18653762913', 'getAccount 同样带手机号字段');
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});


test('账号级自动签到开关默认开启：新账号与历史缺失字段的账号均为 enabled=true，可单独关闭', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-checkin-default-'));
  const listed = [
    { platform: 'Trae', account: 'tr-new', accountId: 'tr-new', file: '.trae-auth.cn.json', masked: 't…1' },
    { platform: 'WorkBuddy', account: 'wb-old', accountId: 'wb-old', file: 'wb.json', masked: 'w…1' },
  ];
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, requestTimeoutMs: 1000, modelsTimeoutMs: 1000 });
  try {
    let accounts = service.listAccounts();
    for (const a of accounts) {
      assert.equal(a.checkinEnabled, true, `${a.platform} 新账号默认应开启自动签到`);
      assert.equal(a.checkin.enabled, true);
    }
    // 模拟历史账号没有 checkin 字段（如旧版本保存的数据）
    const old = service.state.accounts.find(a => a.account === 'wb-old');
    delete old.checkin;
    delete old.checkinEnabled;
    // 通过写文件再重建服务，验证 loadState + reloadAccounts 会补默认开启
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'data', 'platform.json'), 'utf8'));
    const rawOld = raw.accounts.find(a => a.account === 'wb-old');
    delete rawOld.checkin; delete rawOld.checkinEnabled;
    fs.writeFileSync(path.join(root, 'data', 'platform.json'), JSON.stringify(raw));
    const service2 = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, requestTimeoutMs: 1000, modelsTimeoutMs: 1000 });
    try {
      const reloaded = service2.listAccounts().find(a => a.account === 'wb-old');
      assert.equal(reloaded.checkinEnabled, true, '历史账号缺失自动签到字段时应默认开启');
      assert.equal(reloaded.checkin.enabled, true);
      // 单独关闭仍可生效
      service2.updateAccount(reloaded.id, { checkinEnabled: false });
      assert.equal(service2.listAccounts().find(a => a.account === 'wb-old').checkinEnabled, false, '可单独关闭某个账号的自动签到');
    } finally { service2.close(); }
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('账号-模型级冻结：只冻结该账号该模型（同账号其它模型可用）、积分耗尽冻结该账号非免费模型保留免费模型、到期后探测恢复', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-model-freeze-'));
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-1', accountId: 'wb-1', file: 'wb1.json', masked: 'w…1' },
    { platform: 'Trae', account: 'tr-1', accountId: 'tr-1', file: '.trae-auth.cn.json', masked: 't…1' },
  ];
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, requestTimeoutMs: 1000, modelsTimeoutMs: 1000 });
  try {
    const cat = service.ensureModelCatalog();
    // 选一个 WorkBuddy 付费模型与一个 WorkBuddy 免费(0 倍率)模型
    const wbPaid = cat.entries.find(e => e.bindings.workbuddy && Number(e.bindings.workbuddy.creditMultiplier) > 0 && !e.hidden);
    const wbFree = cat.entries.find(e => e.bindings.workbuddy && Number(e.bindings.workbuddy.creditMultiplier) === 0 && !e.hidden);
    assert.ok(wbPaid && wbFree, '应存在 WorkBuddy 付费与免费模型');
    const wbAcc = service.listAccounts().find(a => a.platform === 'WorkBuddy');
    const trAcc = service.listAccounts().find(a => a.platform === 'Trae');

    // 1) 单模型失败：只冻结该账号该模型，同账号其它模型、账号本身都不受影响
    service.recordAccountModelOutcome(wbAcc.id, wbPaid.id, { ok: false, status: 500, error: '上游 500', platform: 'WorkBuddy' });
    let fz = service.getAccountModelFreeze(wbAcc.id, wbPaid.id);
    assert.ok(fz && fz.active, '该账号该模型应被冻结');
    assert.ok(fz.frozenUntil > Date.now(), '应记录恢复时间');
    assert.equal(fz.reason, 'unavailable');
    assert.equal(service.listAccounts().find(a => a.id === wbAcc.id).healthy, true, '账号本身仍健康（不能因一个模型不可用冻结整个账号）');
    assert.equal(service.getAccountModelFreeze(wbAcc.id, wbFree.id), null, '同账号其它模型不应被冻结');
    assert.equal(service.isAccountModelFrozen(wbAcc.id, wbPaid.id) !== null, true, '跳过该账号该模型');

    // 2) 积分耗尽：该账号所有非免费模型全部冻结、免费模型保留；Trae（无免费模型）全部被冻结
    const wbNonFree = cat.entries.filter(e => e.bindings.workbuddy && Number(e.bindings.workbuddy.creditMultiplier) > 0 && !e.hidden).map(e => e.id);
    const frozenList = service.freezeAccountNonFreeModels(wbAcc.id, { error: '额度已用尽' });
    assert.ok(frozenList.length > 0);
    for (const id of wbNonFree) assert.ok(service.getAccountModelFreeze(wbAcc.id, id), `非免费模型 ${id} 应被冻结`);
    assert.equal(service.getAccountModelFreeze(wbAcc.id, wbFree.id), null, '免费模型不应因积分耗尽被冻结');
    const trFrozen = service.freezeAccountNonFreeModels(trAcc.id, { error: '额度已用尽' });
    assert.ok(trFrozen.length > 0, 'Trae 没有免费模型，积分耗尽时其模型全部冻结');
    // 账号级 healthy 仍为 true（不冻结账号）
    assert.equal(service.listAccounts().find(a => a.id === wbAcc.id).healthy, true);

    // 3) 到期后放行探测；成功则自动解冻
    const map = service.state.accountModelFreeze;
    const key = Object.keys(map).find(k => map[k].accountId === wbAcc.id && map[k].modelId === wbPaid.id);
    map[key].frozenUntil = Date.now() - 1000; // 设为已到期
    assert.equal(service.isAccountModelFrozen(wbAcc.id, wbPaid.id), null, '到期后不再视为冻结，允许本次探测');
    service.recordAccountModelOutcome(wbAcc.id, wbPaid.id, { ok: true });
    assert.equal(service.getAccountModelFreeze(wbAcc.id, wbPaid.id), null, '探测成功后自动解冻恢复');

    // 4) 连续冻结指数退避，封顶 maxCooldownMs
    service.freezeAccountModel(wbAcc.id, wbPaid.id, { reason: 'unavailable', error: 'x' });
    const first = service.getAccountModelFreeze(wbAcc.id, wbPaid.id);
    map[key].frozenUntil = Date.now() - 1;
    service.freezeAccountModel(wbAcc.id, wbPaid.id, { reason: 'unavailable', error: 'x' });
    const second = service.getAccountModelFreeze(wbAcc.id, wbPaid.id);
    assert.ok(second.consecutiveFreezes >= 2, '连续冻结次数应递增');
    assert.ok(second.frozenUntil - Date.now() <= 24 * 3600 * 1000 + 1000, '冻结时长不超过 24 小时封顶');
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('账号-模型可用性目录：列出可调用/冻结账号与冻结恢复时间；冻结只影响该账号该模型', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'avail-list-'));
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-1', accountId: 'wb-1', file: 'wb1.json', masked: 'w…1' },
    { platform: 'WorkBuddy', account: 'wb-2', accountId: 'wb-2', file: 'wb2.json', masked: 'w…2' },
  ];
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, requestTimeoutMs: 1000, modelsTimeoutMs: 1000 });
  try {
    const accs = service.listAccounts();
    const [a1, a2] = accs;
    service.freezeAccountModel(a1.id, 'hy4.1-flash', { reason: 'rate_limit', error: 'HTTP 429', platform: 'WorkBuddy' });
    const av = service.listAccountModelAvailability();
    assert.ok(av.entries.length > 0, '应返回账号-模型可用性条目');
    const hit = av.entries.find(e => e.id === 'hy4.1-flash' && e.platform === 'workbuddy');
    assert.ok(hit, '应包含 hy4.1-flash');
    assert.equal(hit.frozenCount, 1, '冻结 1 个账号');
    assert.equal(hit.availableCount, 1, '另 1 个账号仍可用');
    assert.equal(hit.frozen[0].accountId, a1.id);
    assert.ok(hit.frozen[0].frozenUntil > Date.now(), '冻结条目应带恢复时间');
    // 同账号其它模型仍可供调用
    const other = av.entries.find(e => e.id !== 'hy4.1-flash' && e.platform === 'workbuddy' && e.availableCount === 2);
    assert.ok(other, '其它模型两个账号均可调用（不被牵连同账号）');
    // 解冻后恢复
    service.unfreezeAccountModel(a1.id, 'hy4.1-flash');
    const av2 = service.listAccountModelAvailability().entries.find(e => e.id === 'hy4.1-flash' && e.platform === 'workbuddy');
    assert.equal(av2.frozenCount, 0);
    assert.equal(av2.availableCount, 2);
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('多用户与积分：创建/充值/角色/禁用、积分扣减、网关密钥按积分检查与扣费', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multiuser-'));
  process.env.USERS_FILE = path.join(root, 'users.json');
  process.env.KEYS_FILE = path.join(root, 'apikeys.json');
  process.env.SESSIONS_FILE = path.join(root, 'sessions.json');
  process.env.AUDIT_FILE = path.join(root, 'audit.log');
  process.env.AUTH_SETTINGS_FILE = path.join(root, 'auth-settings.json');
  const auth = await import('./auth.js?mu=' + Date.now());
  auth.seedUser('root', 'root-pass-123');
  assert.equal(auth.checkPassword('root', 'root-pass-123'), true);
  const u = auth.createUser({ name: 'alice', pass: 'alice-pass-1', role: 'user', credits: 5 });
  assert.equal(u.role, 'user'); assert.equal(u.credits, 5);
  assert.equal(auth.checkPassword('alice', 'alice-pass-1'), true);
  // 充值
  let updated = auth.updateUser('alice', { addCredits: 10 });
  assert.equal(updated.credits, 15); assert.equal(updated.totalCredits, 15);
  // 提升管理员再降级
  updated = auth.updateUser('alice', { role: 'admin' }); assert.equal(updated.role, 'admin');
  updated = auth.updateUser('alice', { role: 'user' }); assert.equal(updated.role, 'user');
  // 扣积分：余额足够扣、超过余额失败
  let r = auth.chargeUserCredits('alice', 5); assert.equal(r.ok, true); assert.equal(r.credits, 10);
  r = auth.chargeUserCredits('alice', 999); assert.equal(r.ok, false);
  // 禁用后密码校验失败
  auth.updateUser('alice', { disabled: true }); assert.equal(auth.checkPassword('alice', 'alice-pass-1'), false);
  auth.updateUser('alice', { disabled: false }); assert.equal(auth.checkPassword('alice', 'alice-pass-1'), true);
  // 不能删掉唯一管理员
  assert.throws(() => auth.deleteUser('root'), /至少保留一个管理员/);
  // 注册开关
  assert.throws(() => auth.registerUser({ name: 'bob', pass: 'bob-pass-12' }), /未开放自助注册/);
  auth.updateAuthSettings({ registrationEnabled: true, welcomeCredits: 7 });
  const bob = auth.registerUser({ name: 'bob', pass: 'bob-pass-12' });
  assert.equal(bob.role, 'user'); assert.equal(bob.credits, 7); assert.equal(bob.welcomeCredits, 7);

  // 网关虚拟密钥绑定 owner + 用户积分检查与扣费（1 积分 = 1000 tokens）
  const { PlatformService } = await import('./platform.js');
  const listed = [{ platform: 'Trae', account: 'tr-user', accountId: 'tr-user', file: '.trae-auth.cn.json', masked: 't…1' }];
  const charged = [];
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, requestTimeoutMs: 1000, modelsTimeoutMs: 1000,
    userHooks: { check: (owner) => { const uu = auth.getUser(owner); if (!uu) return { ok: false, error: '用户不存在' }; return uu.credits > 0 || uu.role === 'admin' ? { ok: true } : { ok: false, error: '积分不足' }; }, charge: (owner, cost, info) => { charged.push({ owner, cost, tokens: info.tokens }); return auth.chargeUserCredits(owner, cost); } } });
  try {
    const key = service.createVirtualKey({ name: 'alice-key', scopes: ['relay'], owner: 'alice' });
    assert.equal(key.owner, 'alice');
    assert.ok(service.listVirtualKeys().find(k => k.id === key.id).owner === 'alice');
    // 直接模拟扣费路径：充值为 0 的用户应被拦截
    const bobKey = service.createVirtualKey({ name: 'bob-empty', scopes: ['relay'], owner: 'bob' });
    auth.updateUser('bob', { credits: 0 });
    let capturedStatus = 0;
    const fakeRes = { writeHead(s) { capturedStatus = s; }, setHeader() {}, end() {}, writableEnded: false, destroyed: false, headersSent: false };
    await service.handleRelay({ method: 'POST', headers: { authorization: 'Bearer ' + bobKey.secret, 'content-type': 'application/json' }, }, fakeRes, null, '/v1/chat/completions').catch(() => {});
    // handleRelay 内部捕获错误并写响应；密码错误/积分不足路径在 #consumeRateAndCheckBudget 阶段抛出 402
    assert.equal(capturedStatus, 402, '积分为 0 的用户调用应被拦截');
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('冻结看板测试功能：测试某账号-模型时临时解除冻结，成功则恢复可用、失败则重新冻结保留恢复时间', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freeze-test-'));
  const listed = [{ platform: 'Trae', account: 'tr-1', accountId: 'tr-1', file: '.trae-auth.cn.json', masked: 't…1' }];
  let okResp = false;
  process.env.DSH_MODEL_GATEWAY_URL = 'http://gateway.test';
  process.env.DSH_MODEL_GATEWAY_KEY = 'k';
  const fetchImpl = async () => new Response(JSON.stringify(okResp ? { id: 'x', choices: [] } : { error: { message: 'rate limited' } }), { status: okResp ? 200 : 429, headers: { 'content-type': 'application/json' } });
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, requestTimeoutMs: 1000, modelsTimeoutMs: 1000, fetchImpl });
  try {
    const acc = service.listAccounts().find(a => a.platform === 'Trae');
    service.freezeAccountModel(acc.id, 'glm-5.3', { reason: 'rate_limit', error: 'HTTP 429', platform: 'Trae' });
    const before = service.getAccountModelFreeze(acc.id, 'glm-5.3');
    assert.ok(before && before.active);
    // 测试失败：仍冻结且保留原恢复时间
    okResp = false;
    const fail = await service.testAccountModelRecovery(acc.id, 'glm-5.3');
    assert.equal(fail.ok, false);
    const afterFail = service.getAccountModelFreeze(acc.id, 'glm-5.3');
    assert.ok(afterFail && afterFail.active, '测试失败应仍处于冻结');
    assert.equal(afterFail.frozenUntil, before.frozenUntil, '失败时保留原恢复时间');
    // 测试成功：自动解冻
    okResp = true;
    const ok = await service.testAccountModelRecovery(acc.id, 'glm-5.3');
    assert.equal(ok.ok, true);
    assert.equal(service.getAccountModelFreeze(acc.id, 'glm-5.3'), null, '测试成功应解冻恢复');
  } finally { service.close(); delete process.env.DSH_MODEL_GATEWAY_URL; delete process.env.DSH_MODEL_GATEWAY_KEY; fs.rmSync(root, { recursive: true, force: true }); }
});

test('多用户网关扣费：带 owner 的虚拟密钥成功调用后按上游 credit 1:1 扣减用户积分，请求日志带 owner', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multiuser-charge-'));
  const listed = [{ platform: 'Trae', account: 'tr-1', accountId: 'tr-1', file: '.trae-auth.cn.json', masked: 't…1' }];
  const charges = [];
  const hooks = { check: () => ({ ok: true }), charge: (owner, cost, info) => { charges.push({ owner, cost, tokens: info?.tokens }); return { ok: true }; } };
  process.env.DSH_MODEL_GATEWAY_URL = 'http://gw.test'; process.env.DSH_MODEL_GATEWAY_KEY = 'k';
  const fetchImpl = async () => new Response(JSON.stringify({ id: 'c1', object: 'chat.completion', model: 'x', choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1200, completion_tokens: 500, credit: 3.25 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, requestTimeoutMs: 2000, modelsTimeoutMs: 1000, fetchImpl, userHooks: hooks });
  try {
    const cat = service.ensureModelCatalog();
    const entry = cat.entries.find(e => e.bindings?.trae && !e.hidden);
    assert.ok(entry, '应有 Trae 模型');
    service.updateModelCatalogEntry(entry.id, { exposed: true });
    const key = service.createVirtualKey({ name: 'alice', scopes: ['relay'], owner: 'alice' });
    const chunks = []; const req = { method: 'POST', headers: { authorization: 'Bearer ' + key.secret, 'content-type': 'application/json' } };
    // 构造可读请求体
    const payload = JSON.stringify({ model: entry.id, messages: [{ role: 'user', content: 'hi' }] });
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(payload); };
    const fakeRes = { writeHead() {}, setHeader() {}, end(b) { if (b) chunks.push(String(b)); }, write(b) { chunks.push(String(b)); return true; }, writableEnded: false, destroyed: false, headersSent: false };
    await service.handleRelay(req, fakeRes, null, '/v1/chat/completions');
    assert.ok(charges.length === 1, '成功调用应扣减用户积分一次');
    assert.equal(charges[0].owner, 'alice');
    assert.equal(charges[0].tokens, 1700, '按 usage 统计 input+output tokens');
    assert.equal(charges[0].cost, 3.25, '按上游 credit 1:1 扣减 3.25 积分');
    const log = service.getGatewayLogs({ limit: 5 })[0];
    assert.equal(log.owner, 'alice', '请求日志应记录 owner');
    assert.equal(log.inputTokens, 1200); assert.equal(log.outputTokens, 500);
  } finally { service.close(); delete process.env.DSH_MODEL_GATEWAY_URL; delete process.env.DSH_MODEL_GATEWAY_KEY; fs.rmSync(root, { recursive: true, force: true }); }
});

test('自定义轮换策略：可新增/编辑/删除，选为全局策略后账号选号按自定义条件逐级排序，删除后回退多级优先级', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { PlatformService } = await import('./platform.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-strategy-'));
  const listed = [
    { platform: 'WorkBuddy', account: 'wb-a', accountId: 'wb-a', file: 'a.json', masked: 'x…1' },
    { platform: 'WorkBuddy', account: 'wb-b', accountId: 'wb-b', file: 'b.json', masked: 'x…2' },
  ];
  const service = new PlatformService({ dataDir: path.join(root, 'data'), credDir: path.join(root, 'cred'), credentials: { listCredentials: () => listed }, requestTimeoutMs: 1000, modelsTimeoutMs: 1000 });
  try {
    const accounts = service.listAccounts();
    const a = accounts.find(x => x.account === 'wb-a'), b = accounts.find(x => x.account === 'wb-b');
    service.updateAccount(a.id, { weight: 1 });
    service.updateAccount(b.id, { weight: 9 });
    // 1) 校验：空名称/空条件/同名
    assert.throws(() => service.createCustomStrategy({ name: '', levels: [{ field: 'weight', direction: 'desc' }] }), /策略名称不能为空/);
    assert.throws(() => service.createCustomStrategy({ name: '空条件', levels: [] }), /至少需要一级条件/);
    // 2) 创建自定义策略：按权重降序 → 最久未用升序
    const cs = service.createCustomStrategy({ name: '权重优先', description: '高权重先上', levels: [{ field: 'weight', direction: 'desc' }, { field: 'lastUsedAt', direction: 'asc' }] });
    assert.ok(cs.id.startsWith('cs_'));
    assert.equal(cs.levels.length, 2);
    assert.throws(() => service.createCustomStrategy({ name: '权重优先', levels: [{ field: 'weight', direction: 'desc' }] }), /已存在同名策略/);
    // 3) 设为全局策略并按自定义条件选号：权重高的 b 应排第一
    service.updateAccountRotationSettings({ strategy: cs.id });
    assert.equal(service.getAccountRotationSettings().strategy, cs.id);
    const pick = service.pickNextAccount({ platform: 'WorkBuddy', purpose: 'model' });
    assert.equal(pick.strategy, 'custom');
    assert.equal(pick.candidates[0].account, 'wb-b', '按自定义策略（权重降序）应选权重高的账号');
    assert.equal(pick.customStrategyId, cs.id);
    // 4) 编辑自定义策略：改为优先级升序并调低 b 的 priority，使 b 仍排前；再改 b 高 priority 验证顺序变化
    service.updateAccount(b.id, { priority: 200 });
    service.updateCustomStrategy(cs.id, { name: '优先级优先', levels: [{ field: 'priority', direction: 'asc' }, { field: 'lastUsedAt', direction: 'asc' }] });
    const pick2 = service.pickNextAccount({ platform: 'WorkBuddy', purpose: 'model' });
    assert.equal(pick2.candidates[0].account, 'wb-a', '编辑后的自定义策略应按 priority 升序选 a');
    // 5) 未注册的自定义策略 id 在校验时被拒绝
    assert.throws(() => service.updateAccountRotationSettings({ strategy: 'cs_not_exist' }), /自定义策略/);
    // 6) 删除策略：自动回退多级优先级
    assert.equal(service.deleteCustomStrategy(cs.id), true);
    assert.equal(service.isValidStrategyKey(cs.id), false);
    assert.equal(service.getAccountRotationSettings().strategy, 'priority');
    // 7) 多策略方案也可引用自定义策略：创建→启用→按该策略选号
    const cs2 = service.createCustomStrategy({ name: '余额少优先', levels: [{ field: 'balance', direction: 'asc' }] });
    const profile = service.createRotationProfile({ name: '方案用自定义', strategy: cs2.id, priorityLevels: [{ field: 'weight', direction: 'desc' }], purpose: { model: true, checkin: true, search: true } });
    assert.equal(profile.strategy, cs2.id);
    service.activateRotationProfile(profile.id);
    assert.equal(service.getAccountRotationSettings().strategy, cs2.id);
    service.deleteCustomStrategy(cs2.id);
    assert.equal(service.getAccountRotationSettings().strategy, 'priority', '删除被引用的自定义策略后回退内置策略');
  } finally { service.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('流式清洗不删除纯换行 chunk', async () => {
  const { stripInternalNoticesLoose } = await import('./promos.js');
  assert.equal(stripInternalNoticesLoose('\n'), '\n');
  assert.equal(stripInternalNoticesLoose('\n\n'), '\n\n');
  assert.equal(stripInternalNoticesLoose('## 标题\n'), '## 标题\n');
  assert.equal(stripInternalNoticesLoose('已改用池中另一个账号回答\n正文'), '\n正文');
});
