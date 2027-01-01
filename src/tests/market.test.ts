import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isModelProviderPlugin, filterMarketPlugins } from '../dsh-market.js'

test('模型接入类插件放行：dsh-connect-* 与 category=model', () => {
  assert.equal(isModelProviderPlugin({ name: 'dsh-connect-workbuddy' }), true)
  assert.equal(isModelProviderPlugin({ name: 'foo', metadata: { category: 'model' } }), true)
})
test('非模型类插件拒绝', () => {
  assert.equal(isModelProviderPlugin({ name: 'dsh-cheso-ppt', description: { zh: '做 PPT 的插件' } }), false)
  assert.equal(isModelProviderPlugin({ name: 'dsh-image-gen', description: { zh: '生图' } }), false)
})
test('filterMarketPlugins 只保留模型接入类', () => {
  const list = [{ name: 'dsh-connect-workbuddy' }, { name: 'dsh-cheso-ppt' }, { name: 'dsh-opencode-go', description: { zh: 'OpenCode 模型提供方' } }]
  assert.deepEqual(filterMarketPlugins(list).map((x) => x.name), ['dsh-connect-workbuddy', 'dsh-opencode-go'])
})
