/** 0.4.0 Sprint-1：服务端分页契约 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePageQuery, paginate } from '../pagination.js'

test('解析 page/pageSize/sort/order/q，非法值收敛', () => {
  assert.deepEqual(parsePageQuery({ page: '2', pageSize: '30', q: '  GLM  ', sort: 'name', order: 'asc' }),
    { page: 2, pageSize: 30, q: 'glm', sort: 'name', order: 'asc' })
  assert.equal(parsePageQuery({ pageSize: '999' }).pageSize, 15)
  assert.equal(parsePageQuery({ page: '-3' }).page, 1)
})

test('paginate 过滤/排序/切片与 total/pages 一致', () => {
  const rows = Array.from({ length: 53 }, (_, i) => ({ id: 'm' + i, name: i % 2 ? 'glm-' + i : 'deepseek-' + i, priority: 100 - i }))
  const r = paginate(rows, parsePageQuery({ page: '2', pageSize: '15', q: 'glm', sort: 'priority', order: 'asc' }), (x) => [x.id, x.name])
  assert.equal(r.total, 26)
  assert.equal(r.pages, 2)
  assert.equal(r.page, 2)
  assert.equal(r.data.length, 11)
  assert.equal(r.data[0].priority, Math.min(...r.data.map((x) => x.priority)))
})
