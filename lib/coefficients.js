/**
 * 平台计价系数 —— 全部来自受控实测（probe_*.mjs），不是官方文档、也不是从总量反推。
 *
 * 实测方法（2026-12-12 闲时，脚本见仓库 probe_mult.mjs / probe_wb.mjs / probe_cache3.mjs）：
 *   同一模型发两次不同大小的请求（提示词唯一随机串 → 不命中缓存），
 *   扣分数从平台自己的逐次账单里精确配对（WB 按提示词前缀、Trae 按 session_id、
 *   MiniMax 按余额差分），解 credit = a + b×tokens：
 *     b = 每百万 token 扣多少分，a = 固定开销（实测 a ≈ 0，纯线性）。
 *
 * 关键结论（都与「目录里的 creditMultiplier」不一致）：
 *   - 平台扣分 = 该模型 token 单价(元) × 平台积分/元，倍率目录值不是计费因子
 *   - Trae 账单里 cost_money_float = credits ÷ 40，与 DeepSeek 官方定价逐项吻合
 *   - WorkBuddy 的重复前缀不额外计费（缓存≈免费）；Trae 缓存 0.02 元/M；MiniMax 缓存 0.1 元/M
 *
 * 重要（用户口径，2026-12-14 纠正）：
 *   - 全部 8 个 Trae 号、全部 WorkBuddy 号、全部 MiniMax 号都是**免费用户**
 *   - 所有积分都来自签到/活动/拉新奖励，**没有一分钱是买来的**
 *   - 因此本文件**不做任何会员/付费折算**：只有「这些积分能换多少 token、
 *     折合 DeepSeek 官方多少钱」这一个口径
 */

/** 工作量画像：token 构成与缓存命中（用户口径） */
export const PROFILE = {
  inputShare: 0.9879,        // 实测：输入占 98.79%
  outputShare: 0.0121,       //       输出占 1.21%
  cacheHitShareOfInput: 0.95, // 用户口径：输入 95% 命中缓存
  activeHours: [6, 24],      // 用户口径：每天 6:00–24:00 有消耗
};

/** DeepSeek 官方 deepseek-flash（= DeepSeek-V4.1-Flash-1017）元/百万 token */
export const DS_OFFICIAL = {
  idle: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
  peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
  // 高峰：北京时间周一至周五 09:00–12:00、14:00–18:00（与官方一致，含节假日除外）
  peakWindows: [[9, 12], [14, 18]],
  peakWeekdays: [1, 2, 3, 4, 5],
};

/**
 * 各平台实测系数。
 *   creditsPerYuan      —— 积分/元（= 每百万「新输入 token」扣多少分，新输入 1 元/M）
 *   cachePriceYuanPerMillion —— 缓存命中单价（元/百万 token）
 *   newInputYuanPerMillion / outputYuanPerMillion —— 该平台卖的新输入/输出单价
 */
export const PLATFORMS = {
  WorkBuddy: {
    label: 'WorkBuddy',
    referenceModel: 'deepseek-v4.1-flash',
    creditsPerYuan: 35.68,            // 实测 b=35.68 分/百万新token
    cachePriceYuanPerMillion: 0,      // 实测：重复前缀不额外计费
    newInputYuanPerMillion: 1.0,
    outputYuanPerMillion: 4.0,
  },
  Trae: {
    label: 'Trae',
    referenceModel: 'deepseek-v4.1-flash',
    creditsPerYuan: 39.99,            // 实测 b=39.99
    cachePriceYuanPerMillion: 0.02,   // 实测：cost_money 反解 0.0204 元/M
    newInputYuanPerMillion: 1.0,
    outputYuanPerMillion: 4.0,
  },
  MiniMax: {
    label: 'MiniMax',
    referenceModel: 'MiniMax-M3.1-Flash',
    creditsPerYuan: 139.0,            // 实测 b=139.0
    cachePriceYuanPerMillion: 0.1,    // 实测：缓存按输入价 10% 计费
    newInputYuanPerMillion: 1.0,
    outputYuanPerMillion: 4.0,
  },
};

/** 高峰小时在活跃小时中的占比（按 PROFILE.activeHours 与官方高峰窗口求交） */
export function peakShare(profile = PROFILE) {
  const [from, to] = profile.activeHours;
  const active = Math.max(1, to - from);
  let peak = 0;
  for (const [a, b] of DS_OFFICIAL.peakWindows) {
    const lo = Math.max(a, from), hi = Math.min(b, to);
    if (hi > lo) peak += hi - lo;
  }
  return peak / active;
}

/** 每百万「交付 token」里需要新计费的比例（输入未命中那部分） */
export function newTokenFraction(profile = PROFILE) {
  return profile.inputShare * (1 - profile.cacheHitShareOfInput);
}

/** DeepSeek 官方：每百万交付 token 的元价（含闲忙混合） */
export function dsYuanPerMillionTokens(profile = PROFILE, peakShareRatio = peakShare(profile)) {
  const idle =
    profile.inputShare *
      (profile.cacheHitShareOfInput * DS_OFFICIAL.idle.cacheHit +
       (1 - profile.cacheHitShareOfInput) * DS_OFFICIAL.idle.cacheMiss) +
    profile.outputShare * DS_OFFICIAL.idle.output;
  const peak =
    profile.inputShare *
      (profile.cacheHitShareOfInput * DS_OFFICIAL.peak.cacheHit +
       (1 - profile.cacheHitShareOfInput) * DS_OFFICIAL.peak.cacheMiss) +
    profile.outputShare * DS_OFFICIAL.peak.output;
  return {
    idle, peak,
    mixed: (1 - peakShareRatio) * idle + peakShareRatio * peak,
    peakShare: peakShareRatio,
  };
}

/** 某平台：每百万交付 token 的平台内部单价（元） */
export function yuanPerMillionDeliverable(plat, profile = PROFILE) {
  const p = PLATFORMS[plat];
  if (!p) return null;
  return (
    profile.inputShare *
      (profile.cacheHitShareOfInput * p.cachePriceYuanPerMillion +
       (1 - profile.cacheHitShareOfInput) * p.newInputYuanPerMillion) +
    profile.outputShare * p.outputYuanPerMillion
  );
}

/** 某平台：每百万交付 token 扣多少分（用该平台自己的缓存价与单价） */
export function creditsPerMillionDeliverable(plat, profile = PROFILE) {
  const yuanPerM = yuanPerMillionDeliverable(plat, profile);
  return yuanPerM === null ? null : yuanPerM * PLATFORMS[plat].creditsPerYuan;
}

/** 某平台：每积分能买到多少「交付 token」（含缓存命中的那部分） */
export function tokensPerCredit(plat, profile = PROFILE) {
  const perM = creditsPerMillionDeliverable(plat, profile);
  return perM > 0 ? 1e6 / perM : null;
}

/**
 * 余额 → 等效能力。
 *  - officialYuan：这些积分在自家平台能跑的 token，按 DeepSeek 官方定价值多少元
 *  - deliverableTokens：这些积分在自家平台还能交付多少 token
 */
export function equivalentFor(plat, balance, profile = PROFILE) {
  const p = PLATFORMS[plat];
  if (!p || !(balance > 0)) return null;
  const ds = dsYuanPerMillionTokens(profile);
  // 每百万交付 token 扣 c 分 → 余额能买 balance / (c/1e6) 个 token
  const deliverableTokens = balance / (creditsPerMillionDeliverable(plat, profile) / 1e6);
  const deliverableM = deliverableTokens / 1e6;   // 百万 token
  return {
    platform: plat,
    credits: balance,
    creditsPerMillionDeliverable: Math.round(creditsPerMillionDeliverable(plat, profile) * 1000) / 1000,
    deliverableTokens: Math.round(deliverableTokens),
    deliverableMTokens: Math.round(deliverableM * 100) / 100,
    deliverableYiTokens: Math.round(deliverableM / 100 * 100) / 100,
    officialYuan: Math.round(deliverableM * ds.mixed * 100) / 100,
    officialYuanIdle: Math.round(deliverableM * ds.idle * 100) / 100,
    newTokenTokens: Math.round(balance * 1e6 / p.creditsPerYuan),
    referenceModel: p.referenceModel,
  };
}

/** 看板用的完整等效视图 */
export function equivalentView(balances, profile = PROFILE) {
  const perPlatform = {};
  let credits = 0, officialYuan = 0, deliverable = 0;
  for (const plat of Object.keys(PLATFORMS)) {
    const bal = Number(balances[plat] || 0);
    const eq = equivalentFor(plat, bal, profile);
    if (!eq) continue;
    perPlatform[plat] = eq;
    credits += eq.credits;
    officialYuan += eq.officialYuan;
    deliverable += eq.deliverableTokens;
  }
  const ds = dsYuanPerMillionTokens(profile);
  return {
    profile: {
      cacheHitShareOfInput: PROFILE.cacheHitShareOfInput,
      activeHours: PROFILE.activeHours,
      inputShare: PROFILE.inputShare,
      outputShare: PROFILE.outputShare,
      peakShare: Math.round(ds.peakShare * 1000) / 10,
    },
    dsOfficialYuanPerMillion: {
      idle: Math.round(ds.idle * 1e5) / 1e5,
      peak: Math.round(ds.peak * 1e5) / 1e5,
      mixed: Math.round(ds.mixed * 1e5) / 1e5,
    },
    perPlatform,
    totals: {
      credits: Math.round(credits * 100) / 100,
      officialYuan: Math.round(officialYuan * 100) / 100,
      deliverableTokens: Math.round(deliverable),
      deliverableMTokens: Math.round(deliverable / 1e6 * 100) / 100,
      deliverableYiTokens: Math.round(deliverable / 1e8 * 100) / 100,
    },
  };
}
