// 促销与权益标签解析：来自 WorkBuddy /v3/config 的 modelPromotions 与 modelTiers，
// 保存为「未按时间定死」的候选列表，由调用方按当前时刻解析出真正生效的标签。
//  - 限时免费 / 限时折扣 / 夜间折扣：带 schedule（绝对有效期 + 每日时段）与 discount（折后倍率）
//  - 订阅优先：来自 modelTiers，无 schedule，表示仅订阅用户优先调度（标准权益标签）
//  - 免费：由倍率 0 推导，不依赖上游数据。
// 解析不虚构：只读取上游明确给出的字段，无法解析的字段直接丢弃。

const EFFORT_LABELS = { off: '关闭', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };

function record(v) { return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : undefined; }
function str(v) { return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined; }

function minutesOfClock(value) {
  if (typeof value !== 'string') return undefined;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return undefined;
  const h = Number(m[1]), mi = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(mi) || mi > 59 || h > 24) return undefined;
  if (h === 24) return mi === 0 ? 1440 : undefined;
  return h * 60 + mi;
}

function parseInstant(value) {
  const raw = str(value);
  if (raw === undefined) return undefined;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? undefined : ms;
}

function parseMultiplier(value) {
  const raw = str(value);
  if (raw === undefined) return undefined;
  const n = Number(raw.replace(/x$/i, '').trim());
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** 把上游一条促销或权益条目规整为本服务使用的精简形状；无效条目返回 undefined。 */
export function normalizePromo(raw, source = 'promotion') {
  const r = record(raw);
  if (!r || r.enabled === false) return undefined;
  const badge = record(r.badge);
  const label = badge ? (str(badge.label) || str(badge.labelEn) || str(badge.shortLabel)) : undefined;
  const modelIds = Array.isArray(r.modelIds) ? [...new Set(r.modelIds.filter(x => typeof x === 'string' && x.trim() !== ''))] : [];
  if (!label || !modelIds.length) return undefined;
  const hover = record(r.hover);
  const discount = record(r.discount);
  let discountMultiplier;
  if (discount) {
    discountMultiplier = parseMultiplier(discount.discountedCredits);
    if (discountMultiplier === undefined && typeof discount.factor === 'number' && Number.isFinite(discount.factor) && discount.factor >= 0) discountMultiplier = discount.factor;
  }
  const scheduleRaw = record(r.schedule);
  let schedule;
  if (scheduleRaw) {
    const scheduleOut = { timezone: str(scheduleRaw.timezone) || 'Asia/Shanghai' };
    const vf = parseInstant(scheduleRaw.validFrom);
    const vu = parseInstant(scheduleRaw.validUntil);
    if (vf !== undefined) scheduleOut.validFrom = vf;
    if (vu !== undefined) scheduleOut.validUntil = vu;
    if (Array.isArray(scheduleRaw.daily) && scheduleRaw.daily.length) {
      const daily = [];
      for (const w of scheduleRaw.daily) {
        const win = record(w);
        const start = win ? str(win.start) : undefined;
        const end = win ? str(win.end) : undefined;
        if (!start || !end || minutesOfClock(start) === undefined || minutesOfClock(end) === undefined) continue;
        daily.push({ start, end });
      }
      if (daily.length) scheduleOut.daily = daily;
      else scheduleOut.dailyUnusable = true;
    }
    schedule = scheduleOut;
  }
  return {
    id: str(r.id) || `${source}-${modelIds[0]}`,
    source,
    kind: str(r.kind) || source,
    label,
    ...(str(badge.color) ? { color: str(badge.color) } : {}),
    ...(badge.display === 'activeOnly' ? { display: 'activeOnly' } : {}),
    ...(str(badge.shortLabel) ? { shortLabel: str(badge.shortLabel) } : {}),
    modelIds,
    priority: Number.isFinite(Number(r.priority)) ? Number(r.priority) : 0,
    ...(hover && (str(hover.textZh) || str(hover.textEn)) ? { text: str(hover.textZh) || str(hover.textEn) } : {}),
    ...(discountMultiplier !== undefined ? { discountMultiplier } : {}),
    ...(discount && (discount.displayMode === 'replace' || discount.displayMode === 'strikethrough') ? { discountDisplayMode: discount.displayMode } : {}),
    ...(schedule ? { schedule } : {}),
    ...(str(r.requiredUserType) ? { requiredUserType: str(r.requiredUserType) } : {}),
  };
}

/** 解析整份促销与权益列表，按模型 id 归组。 */
export function normalizePromoFeed(rawPromotions, rawTiers) {
  const byModel = new Map();
  const add = (raw, source) => {
    const p = normalizePromo(raw, source);
    if (!p) return;
    for (const mid of p.modelIds) {
      const list = byModel.get(mid) || [];
      list.push(p);
      byModel.set(mid, list);
    }
  };
  for (const item of Array.isArray(rawPromotions) ? rawPromotions : []) add(item, 'promotion');
  for (const item of Array.isArray(rawTiers) ? rawTiers : []) add(item, 'tier');
  const out = {};
  for (const [mid, list] of byModel) out[mid] = list.sort((a, b) => b.priority - a.priority);
  return out;
}

/** 某时区下的「当日分钟数」。 */
function zonedMinutes(nowMs, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: timeZone || 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(nowMs));
    const h = Number(parts.find(p => p.type === 'hour')?.value ?? '0');
    const m = Number(parts.find(p => p.type === 'minute')?.value ?? '0');
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 0;
  } catch { return 0; }
}

function withinDaily(windows, mins) {
  return windows.some(w => {
    const s = minutesOfClock(w.start), e = minutesOfClock(w.end);
    if (s === undefined || e === undefined) return false;
    if (s === e) return true;
    if (e > s) return mins >= s && mins < e;
    return mins >= s || mins < e;
  });
}

/** 绝对有效期是否覆盖当前时刻。 */
export function promoWithinAbsoluteWindow(promo, nowMs) {
  const s = promo.schedule;
  if (!s) return true;
  if (s.validFrom !== undefined && nowMs < s.validFrom) return false;
  if (s.validUntil !== undefined && nowMs >= s.validUntil) return false;
  return true;
}

/** 每日优惠时段是否覆盖当前时刻。 */
export function promoWithinDailyWindow(promo, nowMs) {
  const s = promo.schedule;
  if (!s) return true;
  if (s.dailyUnusable === true) return false;
  if (!s.daily || !s.daily.length) return true;
  return withinDaily(s.daily, zonedMinutes(nowMs, s.timezone));
}

/** 促销当前是否处于生效中（绝对有效期 + 每日时段都满足）。 */
export function promoActiveAt(promo, nowMs) {
  return promoWithinAbsoluteWindow(promo, nowMs) && promoWithinDailyWindow(promo, nowMs);
}

function sortPromos(promos) {
  return [...promos].sort((a, b) => (b.priority - a.priority) || (a.source === b.source ? 0 : a.source === 'promotion' ? -1 : 1));
}

/**
 * 解析当前时刻真正生效的标签：
 *  1. 正在进行的促销（带 schedule 且当前生效），优先级最高者；
 *  2. 否则，仍在绝对有效期内的常驻标签（如「订阅优先」这类权益标签，以及深夜折扣白天仍展示的标签）。
 * 返回 { promo, running }；没有则返回 null。
 */
export function selectPromoBadge(promos, nowMs = Date.now()) {
  if (!Array.isArray(promos) || !promos.length) return null;
  const sorted = sortPromos(promos);
  const running = sorted.find(p => p.schedule && promoActiveAt(p, nowMs));
  if (running) return { promo: running, running: true };
  const standing = sorted.find(p => p.display !== 'activeOnly' && promoWithinAbsoluteWindow(p, nowMs) && p.schedule?.dailyUnusable !== true);
  return standing ? { promo: standing, running: false } : null;
}

/** 当前时刻生效的所有标签（折叠为精简形状，用于控制台与 /v1/models 的 badges 列表）。 */
export function activePromoBadges(promos, nowMs = Date.now()) {
  if (!Array.isArray(promos) || !promos.length) return [];
  const out = [];
  const seen = new Set();
  const seenLabel = new Map();
  for (const p of sortPromos(promos)) {
    const isRunning = !!p.schedule && promoActiveAt(p, nowMs);
    const isStanding = p.display !== 'activeOnly' && promoWithinAbsoluteWindow(p, nowMs) && p.schedule?.dailyUnusable !== true;
    if (!isRunning && !isStanding) continue;
    const key = `${p.id}:${isRunning ? 'on' : 'stand'}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // 同一模型上同一文案的标签（如夜间折扣的「夜间折扣」与「白天常驻徽章」两条）只展示一次：优先保留正在生效的那条
    const prev = seenLabel.get(p.label);
    if (prev !== undefined) {
      if (isRunning && !prev.running) {
        const idx = out.findIndex(x => x.id === prev.id);
        if (idx >= 0) out.splice(idx, 1);
      } else continue;
    }
    seenLabel.set(p.label, { id: p.id, running: isRunning });
    out.push({
      id: p.id, label: p.label, ...(p.color ? { color: p.color } : {}), kind: p.kind, source: p.source,
      running: isRunning, priority: p.priority,
      ...(p.text ? { text: p.text } : {}),
      ...(isRunning && p.discountMultiplier !== undefined ? { discount_multiplier: p.discountMultiplier } : {}),
    });
  }
  return out;
}

/** 当前正在生效的折扣倍率（仅正在进行的促销才改价；常驻标签不改价）。 */
export function selectPromoMultiplier(promos, nowMs = Date.now()) {
  if (!Array.isArray(promos) || !promos.length) return undefined;
  for (const p of sortPromos(promos)) {
    if (!p.schedule || !promoActiveAt(p, nowMs)) continue;
    if (p.discountMultiplier === undefined) continue;
    if (p.discountDisplayMode !== 'replace' && p.discountDisplayMode !== 'strikethrough') continue;
    return p.discountMultiplier;
  }
  return undefined;
}

/** 把当前标签拼成展示名后缀：例如「限时免费」「夜间折扣 · 5 折」「订阅优先」。 */
export function promoLabelSuffix(promos, baseRate, nowMs = Date.now()) {
  const chosen = selectPromoBadge(promos, nowMs);
  if (chosen) return chosen.promo.label;
  if (Number.isFinite(baseRate) && baseRate === 0) return '免费';
  return '';
}

/** 思考等级的中文显示。 */
export function effortLabel(effort) {
  return EFFORT_LABELS[String(effort || '').toLowerCase()] || String(effort || '');
}

// ================= 对外响应清洗：剔除内部轮换/上游异常提示 =================
// 某些上游/中间层会在回答正文里插入「[dsh-connect-workbuddy] 「182****8791」上游异常，已改用池中另一个账号回答」
// 这类机器信息。它们描述的是服务内部账号/平台切换，调用方不需要知道：只要请求最终成功，就只应拿到正常的模型回答。
const INTERNAL_NOTICE_PATTERNS = [
  /^[ \t>]*\[dsh-connect-workbuddy\][^\n]*已改用池中另一个账号回答[^\n]*\n?/gmu,
  /^[ \t>]*\[dsh-connect-workbuddy\][^\n]*账号回答[^\n]*\n?/gmu,
  /已改用池中另一个账号回答/g,
  /^[ \t>]*\[[^\]\n]*\]\s*「?[^」\n]*」?\s*上游异常[^\n]*\n?/gmu,
];

/**
 * 流式 chunk 用：只移除内部提示 token，不裁剪首尾空白/换行。
 * 流式 delta 经常是单独的 "\n" 或 "\n\n"；若用 stripInternalNotices 会把它 trim 成空串，
 * 导致 Markdown 标题/列表/代码块的换行全部丢失、整段挤成一行。
 */
export function stripInternalNoticesLoose(text) {
  if (typeof text !== 'string' || text === '') return text;
  let out = text;
  for (const re of INTERNAL_NOTICE_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, '');
  }
  return out;
}

/** 剔除文本中的内部轮换/上游异常提示（保留其余正文，连续空行收敛，去除遗留的空引用行）。 */
export function stripInternalNotices(text) {
  if (typeof text !== 'string' || text === '') return text;
  let out = text;
  for (const re of INTERNAL_NOTICE_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, '');
  }
  // 清掉只含引用符号/空白的残留行
  out = out.split('\n').filter(line => !/^[ \t]*>[ \t]*$/.test(line)).join('\n');
  return out.replace(/^\s*\n+/u, '').replace(/\n{3,}/g, '\n\n').trimEnd();
}

/** 判断一段文本是否只是内部提示（没有其他正文），用于整块丢弃。 */
export function isInternalNoticeText(text) {
  if (typeof text !== 'string') return false;
  let trimmed = text.replace(/^[ \t>]+/gmu, '').trim();
  if (!trimmed) return false;
  for (const re of INTERNAL_NOTICE_PATTERNS) {
    re.lastIndex = 0;
    const m = trimmed.match(re);
    if (m !== null && m.join('').replace(/^[ \t>]+/gmu, '').trim() === trimmed) return true;
  }
  return false;
}
