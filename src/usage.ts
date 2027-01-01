/** 日用量统计（usage_daily）+ 请求追踪辅助。 */
import { db } from './db.js'

export function bumpDaily(username: string, model: string, inputTokens: number, outputTokens: number, credits: number): void {
  try {
    const day = new Date().toISOString().slice(0, 10)
    db().prepare(`INSERT INTO usage_daily (day, username, model, requests, input_tokens, output_tokens, credits) VALUES (?,?,?,1,?,?,?)
      ON CONFLICT(day, username, model) DO UPDATE SET requests=requests+1, input_tokens=input_tokens+excluded.input_tokens,
        output_tokens=output_tokens+excluded.output_tokens, credits=credits+excluded.credits`)
      .run(day, String(username || ''), String(model || ''), Number(inputTokens) || 0, Number(outputTokens) || 0, Number(credits) || 0)
  } catch { /* ignore */ }
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

export function latencyPercentiles(values: number[]): { p50: number; p95: number; p99: number; count: number } {
  const s = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b)
  return { p50: percentile(s, 50), p95: percentile(s, 95), p99: percentile(s, 99), count: s.length }
}

export function requestId(): string {
  return 'req_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
}
