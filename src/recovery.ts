/**
 * 失败分类与恢复时间（可用性清单并行线）：
 * - 转发过程中某 provider 的某模型失败 → 分类失败类型，给出「何时可以再用」的时间
 *   · quota_exhausted（积分额度用完）→ 次日签到后（次日 00:10 本地时间）
 *   · rate_limited（限流）→ 解析 retry-after / reset 时间；解析不到则指数退避（60s 起，封顶 30 分钟）
 *   · auth（凭据失效/需重新授权）→ 次日（需人工重登）
 *   · transient / unknown / model_unavailable → 指数退避（60s 起，封顶 30 分钟）
 * - 只用于「模型 × 平台」这一层的可用性判断；账号选择交由上游插件自行处理。
 */

export type FailKind = 'quota_exhausted' | 'rate_limited' | 'auth' | 'transient' | 'unknown'
export const FAIL_KINDS: FailKind[] = ['quota_exhausted', 'rate_limited', 'auth', 'transient', 'unknown']

export interface FailureClass { kind: FailKind; recoverAt: number; note: string }

const QUOTA_PAT = /(quota|insufficient[_ ]?(quota|credit|balance)|credit\s*(?:s|es)?\s*(?:exhausted|depleted|run out|used up)|out of credit|额度|积分不足|积分用完|余额不足|次数已用完|今日.*(?:用完|上限)|日限额|daily limit|monthly limit|usage limit|exceeded.*(?:limit|quota)|ACCOUNT_QUOTA)/i
const RATE_PAT = /(rate[\s_-]?limit|too many requests|429|RESOURCE_EXHAUSTED|限流|频率|请求过于频繁|请稍后再试)/i
const AUTH_PAT = /(401|403|unauthori[sz]ed|invalid[_ ]?token|token\s*(?:expired|revoked|invalid)|未授权|登录.*过期|凭据.*(?:失效|过期)|重新授权|refreshRevoked)/i

function parseRetryAt(msg: string, now: number): number {
  // 1) retry-after: 秒
  let m = msg.match(/retry[-_ ]?after["\s:]*(\d+(?:\.\d+)?)/i)
  if (m) return now + Math.max(1, Math.round(Number(m[1]) * 1000))
  // 2) reset_at / resetAt / reset: epoch 秒或毫秒
  m = msg.match(/(?:reset[_ ]?at|resetAt|x-rate-?limit-?reset)["\s:=]*(\d{10,13})/i)
  if (m) {
    let v = Number(m[1])
    if (v < 1e12) v *= 1000
    if (v > now) return v
  }
  // 3) "N 秒后" / "N 小时后" / "N 分钟后"
  m = msg.match(/(\d+)\s*(秒|分钟|小时)\s*(?:后|后再试|后重试)/)
  if (m) {
    const n = Number(m[1]); const unit = m[2]
    return now + n * (unit === '秒' ? 1000 : unit === '分钟' ? 60_000 : 3_600_000)
  }
  // 4) ISO 时间
  m = msg.match(/(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})/)
  if (m) {
    const t = Date.parse(m[1].replace(' ', 'T'))
    if (Number.isFinite(t) && t > now) return t
  }
  return 0
}

/** 次日凌晨的「签到后」时间点（本地时区 00:10）。 */
export function nextDayCheckinAt(now: number): number {
  const d = new Date(now)
  d.setHours(0, 10, 0, 0)
  d.setDate(d.getDate() + 1)
  return d.getTime()
}

function fmt(ms: number): string {
  const t = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`
}

/**
 * 分类失败并给出恢复时间。
 * @param failCount 该 (provider, model) 连续失败次数（用于指数退避）
 */
export function classifyFailure(input: { message?: string; status?: number; code?: string }, failCount = 1, now = Date.now()): FailureClass {
  const msg = `${input?.code || ''} ${input?.message || ''}`.trim()
  const status = Number(input?.status || 0)
  const retryAt = parseRetryAt(msg, now)

  if (status === 402 || QUOTA_PAT.test(msg)) {
    const at = nextDayCheckinAt(now)
    return { kind: 'quota_exhausted', recoverAt: at, note: `积分/额度已用完，${fmt(at)} 签到后自动恢复` }
  }
  if (status === 429 || RATE_PAT.test(msg)) {
    const at = retryAt || Math.min(now + 60_000 * Math.pow(2, Math.max(0, failCount - 1)), now + 30 * 60_000)
    return { kind: 'rate_limited', recoverAt: at, note: `上游限流，预计 ${fmt(at)} 解封` + (retryAt ? '（上游给出 reset 时间）' : '（指数退避）') }
  }
  if (status === 401 || status === 403 || AUTH_PAT.test(msg)) {
    const at = retryAt || nextDayCheckinAt(now)
    return { kind: 'auth', recoverAt: at, note: `凭据失效/未授权，需重新授权；预计 ${fmt(at)} 前复查` }
  }
  // 未知 / 5xx / 模型暂不可用 / 网络
  const at = retryAt || Math.min(now + 60_000 * Math.pow(2, Math.max(0, failCount - 1)), now + 30 * 60_000)
  return { kind: 'transient', recoverAt: at, note: `上游暂时不可用，预计 ${fmt(at)} 复查（指数退避）` }
}
