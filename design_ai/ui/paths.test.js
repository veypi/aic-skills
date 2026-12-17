// paths.test.js — /fs 引用 ⇄ 树路径边界用例（node --test，cwd=design_ai/ui）
import test from 'node:test'
import assert from 'node:assert/strict'
import { toTree, toRef, parentOf, baseName } from './paths.js'

test('toTree：/fs 引用逐段解码，树路径原样保留', () => {
  assert.equal(toTree('/fs/cloud/u/u1/a%20b.ai.json'), '/cloud/u/u1/a b.ai.json')
  assert.equal(toTree('/cloud/u/u1/a b.ai.json'), '/cloud/u/u1/a b.ai.json')
  assert.equal(toTree('/fs'), '/')
  assert.equal(toTree(''), '')
  // 整段 .. 才是路径穿越：判空交给 $fs 报错
  assert.equal(toTree('/fs/cloud/u/u1/../x'), '')
  // 非法转义保留原样
  assert.equal(toTree('/fs/cloud/u/u1/100%.ai.json'), '/cloud/u/u1/100%.ai.json')
})

test('toRef：路径段编码一次，对 /fs 引用幂等', () => {
  assert.equal(toRef('/cloud/u/u1/a b.ai.json'), '/fs/cloud/u/u1/a%20b.ai.json')
  assert.equal(toRef('/cloud/u/u1/100%.ai.json'), '/fs/cloud/u/u1/100%25.ai.json')
  assert.equal(toRef('/fs/cloud/u/u1/x.ai.json'), '/fs/cloud/u/u1/x.ai.json')
  assert.equal(toRef('/'), '/fs')
  assert.equal(toRef(''), '')
})

test('parentOf / baseName', () => {
  assert.equal(parentOf('/cloud/u/u1/ai/0002/0002.ai.json'), '/cloud/u/u1/ai/0002')
  assert.equal(parentOf('/x'), '')
  assert.equal(baseName('/cloud/u/u1/ai/0002/0002.ai.json'), '0002.ai.json')
  assert.equal(baseName(''), '')
})
