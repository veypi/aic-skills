import test from 'node:test'
import assert from 'node:assert/strict'
import {parseCsv, inferCell, stringifyCsv, csvShape, assertCsvSupported, csvBatchRows, csvBatchMatrix, csvColumnWidths} from './csv.js'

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

test('末尾逗号补空字段；连续分隔符与闭合引号后尾字符', () => {
  assert.deepEqual(parseCsv('a,b,'), [['a', 'b', '']])
  assert.deepEqual(parseCsv(',,'), [['', '', '']])
  assert.deepEqual(parseCsv(','), [['', '']])
  assert.deepEqual(parseCsv('"a"tail,b'), [['atail', 'b']])
  assert.deepEqual(parseCsv('""\nx'), [[''], ['x']])
})

test('CSV 规模检查与分批行数', () => {
  assert.deepEqual(csvShape([['a', 'b'], ['1']]), {rows: 2, cols: 2, cells: 4})
  assert.throws(() => assertCsvSupported([['a']], {maxRows: 0, maxCols: 10, maxCells: 100}), /超出网页表格承载上限/)
  assert.equal(csvBatchRows(100), 1500)
  assert.equal(csvBatchRows(50000), 50)
})

test('csvBatchMatrix：补空列、数值推断与偶数 sheet 行斑马纹', () => {
  const rows = [['h1', 'h2', 'h3'], ['1', '0012'], ['3', '4', '5'], ['x']]
  const z = {bg: {rgb: '#f5f7fb'}}
  const m = csvBatchMatrix(rows, 1, 3, 3, z)
  assert.deepEqual(m[0], [1, '0012', ''])
  assert.equal(m[1][0].v, 3)
  assert.equal(m[1][0].s, z)
  assert.equal(m[1][2].v, 5)
  assert.deepEqual(m[2], ['x', '', ''])
})

test('列宽按中英文与换行采样，受上下限约束', () => {
  const rows = [['名称', '编码'], ['超长中文列名测试一二三四五六七八九十', 'abc'], ['a\nb', 'x']]
  const w = csvColumnWidths(rows, {minWidth: 88, maxWidth: 320})
  assert.equal(w.length, 2)
  assert.ok(w[0] > w[1])
  assert.ok(w[0] <= 320 && w[1] >= 88)
  // 大字段 5 万字不卡、结果一致
  const big = '中,"引"\n'.repeat(10000)
  const t0 = Date.now()
  const parsed = parseCsv('a,b\n"' + big.replace(/"/g, '""') + '",2\n')
  assert.equal(parsed[1][0], big)
  assert.ok(Date.now() - t0 < 2000, '大字段解析应在线性时间内完成')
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
