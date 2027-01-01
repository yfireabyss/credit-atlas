/** 0.4.0 统一服务端分页：page/pageSize/sort/order/q + 统一响应形状 */
export interface PageQuery {
  page: number
  pageSize: number
  q: string
  sort?: string
  order?: 'asc' | 'desc'
}
export function parsePageQuery(q: Record<string, any> = {}, defaultSize = 15): PageQuery {
  const page = Math.max(1, Math.floor(Number(q.page || 1)) || 1)
  const pageSize = [15, 30, 50].includes(Number(q.pageSize)) ? Number(q.pageSize) : defaultSize
  const qText = String(q.q ?? '').trim().toLowerCase()
  const order = String(q.order || '').toLowerCase() === 'asc' ? 'asc' : 'desc'
  return { page, pageSize, q: qText, sort: q.sort ? String(q.sort) : undefined, order }
}
export function paginate<T>(rows: T[], pq: PageQuery, fields: (r: T) => string[] = (r) => Object.values(r as any).map(String)) {
  const filtered = pq.q ? rows.filter((r) => fields(r).join(' ').toLowerCase().includes(pq.q)) : rows
  let sorted = filtered
  if (pq.sort) {
    const key = pq.sort
    const mult = pq.order === 'asc' ? 1 : -1
    sorted = filtered.slice().sort((a: any, b: any) => {
      const av = a?.[key], bv = b?.[key]
      const an = Number(av), bn = Number(bv)
      const cmp = Number.isFinite(an) && Number.isFinite(bn) ? an - bn : String(av ?? '').localeCompare(String(bv ?? ''))
      return cmp * mult
    })
  }
  const total = sorted.length
  const pages = Math.max(1, Math.ceil(total / pq.pageSize))
  const page = Math.min(pq.page, pages)
  return { data: sorted.slice((page - 1) * pq.pageSize, page * pq.pageSize), total, page, pageSize: pq.pageSize, pages }
}
export function sqlPageArgs(q: Record<string, any> = {}, defaultSize = 15) {
  const pq = parsePageQuery(q, defaultSize)
  return { ...pq, offset: (pq.page - 1) * pq.pageSize, limit: pq.pageSize }
}
