import test from 'node:test'
import assert from 'node:assert/strict'
import {toTree, toRef, parentOf, baseName} from './paths.js'

test('对外 /fs 引用逐段解码成真实树路径', () => {
  assert.equal(toTree('/fs/cloud/u/admin/a%20b.drawio'), '/cloud/u/admin/a b.drawio')
  assert.equal(toTree('/fs/cloud/u/admin/图.drawio'), '/cloud/u/admin/图.drawio')
  // 树路径原样保留（不重复解码）
  assert.equal(toTree('/cloud/u/admin/a b.drawio'), '/cloud/u/admin/a b.drawio')
  // 非法转义与解出 '/' 的段保留原样
  assert.equal(toTree('/fs/cloud/u/admin/100%纯棉.txt'), '/cloud/u/admin/100%纯棉.txt')
  assert.equal(toTree('/fs/cloud/u/admin/a%2Fb.drawio'), '/cloud/u/admin/a%2Fb.drawio')
})

test('树路径编码一次成为对外引用，盘符冒号保留', () => {
  assert.equal(toRef('/cloud/u/admin/a b.drawio'), '/fs/cloud/u/admin/a%20b.drawio')
  assert.equal(toRef('/fs/cloud/u/admin/a%20b.drawio'), '/fs/cloud/u/admin/a%20b.drawio')
  assert.equal(toRef('/2e0720b76a9d2696577e5f55d74ae2f40001/C:/Users/veypi/a.drawio'), '/fs/2e0720b76a9d2696577e5f55d74ae2f40001/C:/Users/veypi/a.drawio')
})

test('父目录与文件名', () => {
  assert.equal(parentOf('/cloud/u/admin/drawio/a.drawio'), '/cloud/u/admin/drawio')
  assert.equal(baseName('/cloud/u/admin/drawio/a.drawio'), 'a.drawio')
  assert.equal(baseName('/fs/cloud/u/admin/drawio/a.drawio'), 'a.drawio')
})

test('路径穿越按整段判；文件名里的 .. 不误伤', () => {
  assert.equal(toTree('/fs/cloud/u/admin/../a.drawio'), '')
  assert.equal(toTree('/cloud/u/admin/../a.drawio'), '')
  assert.equal(toTree('/cloud/u/admin/a..b.drawio'), '/cloud/u/admin/a..b.drawio')
  assert.equal(baseName('/cloud/u/admin/a..b.drawio'), 'a..b.drawio')
})
