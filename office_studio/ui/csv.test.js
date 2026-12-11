import test from 'node:test'
import assert from 'node:assert/strict'
import {parseCsv, inferCell, stringifyCsv} from './csv.js'

test('解析基本行列；末尾换行不产生空行', () => {
  assert.deepEqual(parseCsv('a,b\n1,2\n'), [['a', 'b'], ['1', '2']])
  assert.deepEqual(parseCsv('a,b'), [['a', 'b']])
  assert.deepEqual(parseCsv(''), [])
})

test('CRLF / LF / CR 行结束符都认', () => {
  assert.deepEqual(parseCsv('a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']])
  assert.deepEqual(parseCsv('a,b\r1,2'), [['a', 'b'], ['1', '2']])
  assert.deepEqual(parseCsv('a,b\r\n1,2\n3,4'), [['a', 'b'], ['1', '2'], ['3', '4']])
})

test('引号字段：内含逗号 / 换行 / 翻倍引号', () => {
  assert.deepEqual(parseCsv('"a,b","say ""hi""","l1\nl2"\n'), [['a,b', 'say "hi"', 'l1\nl2']])
  assert.deepEqual(parseCsv('"",x'), [['', 'x']])
  // 非字段开头的引号按字面量
  assert.deepEqual(parseCsv('a"b,c'), [['a"b', 'c']])
})

test('去 UTF-8 BOM', () => {
  assert.deepEqual(parseCsv('\uFEFF名称,值\n甲,1\n'), [['名称', '值'], ['甲', '1']])
})

test('中间空行保留，末尾空行丢弃', () => {
  assert.deepEqual(parseCsv('a\n\nb\n\n\n'), [['a'], [''], ['b']])
  // 全空的尾行（多个空字段）不是空行，保留
  assert.deepEqual(parseCsv('a,b\n,\n'), [['a', 'b'], ['', '']])
})

test('引号未闭合直接报错，不猜', () => {
  assert.throws(() => parseCsv('a,"b\n'), /引号未闭合/)
})

test('推断数值：纯数字转数值，编号与超长数字保持文本', () => {
  assert.equal(inferCell('12'), 12)
  assert.equal(inferCell('-3.5'), -3.5)
  assert.equal(inferCell('0'), 0)
  assert.equal(inferCell('00123'), '00123')
  assert.equal(inferCell('1234567890123456'), '1234567890123456')
  assert.equal(inferCell('1e5'), '1e5')
  assert.equal(inferCell('2026-01-01'), '2026-01-01')
  assert.equal(inferCell(''), '')
  assert.equal(inferCell('甲'), '甲')
})

test('序列化：带 BOM、CRLF 行尾、必要的引号', () => {
  assert.equal(stringifyCsv([['a', 'b'], ['1', '2']]), '\uFEFFa,b\r\n1,2\r\n')
  assert.equal(stringifyCsv([['a,b', 'say "hi"', 'l1\nl2']]), '\uFEFF"a,b","say ""hi""","l1\nl2"\r\n')
  assert.equal(stringifyCsv([[null, undefined, true, false, 0]]), '\uFEFF,,TRUE,FALSE,0\r\n')
  assert.equal(stringifyCsv([]), '')
  assert.equal(stringifyCsv(null), '')
})

test('往返：解析(序列化(行)) === 行', () => {
  const rows = [['名称', '值', '备注'], ['甲', 1, '含,逗号'], ['乙', 2, '含"引号"'], ['丙', 3, '含\n换行']]
  assert.deepEqual(parseCsv(stringifyCsv(rows)), [
    ['名称', '值', '备注'],
    ['甲', '1', '含,逗号'],
    ['乙', '2', '含"引号"'],
    ['丙', '3', '含\n换行'],
  ])
})
