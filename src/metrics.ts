/** 实时在途并发计数（网关转发热路径共享）。 */
let n = 0

export function inFlight(): number {
  return n
}

export function enterInFlight(): void {
  n++
}

export function leaveInFlight(): void {
  n = Math.max(0, n - 1)
}
