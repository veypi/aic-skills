// 绘图几何不变量测试：木底必须与棋盘范围一致（位图/几何错位会露馅），
// 网格线必须正好铺满「画布 − 边距」，带交互/动效参数（fx）也不能抛错。
import test from 'node:test'
import assert from 'node:assert/strict'

import * as gomoku from '../games/gomoku.js'
import * as chess from '../games/chess.js'

// 记录全部调用的假 2D 上下文：任何方法都能调、任何属性都能写
function fakeCtx() {
  const ops = []
  const gradient = { addColorStop: () => {} }
  const target = {
    ops,
    createLinearGradient: (...a) => {
      ops.push(['createLinearGradient', ...a])
      return gradient
    },
    createRadialGradient: (...a) => {
      ops.push(['createRadialGradient', ...a])
      return gradient
    },
  }
  return new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key]
      return (...a) => {
        ops.push([String(key), ...a])
      }
    },
    set(t, key, value) {
      t[key] = value
      return true
    },
  })
}

// 与页面 layout() 同一套几何公式
function geomOf(game, aw, ah) {
  const r = game.paddingRatio ?? 0.8
  const cols = game.board.cols
  const rows = game.board.rows
  const cell = Math.max(6, Math.min(aw / (2 * r + cols - 1), ah / (2 * r + rows - 1)))
  const pad = cell * r
  return { cell, pad, w: Math.round(2 * pad + (cols - 1) * cell), h: Math.round(2 * pad + (rows - 1) * cell) }
}

const FX = {
  pop: 0.3,
  hover: { x: 3, y: 3 },
  selected: { x: 1, y: 1 },
  candidates: [{ type: 'move', to: { x: 2, y: 2 } }],
}

for (const [name, game] of [
  ['五子棋', gomoku],
  ['象棋', chess],
]) {
  test(`${name}：木底与棋盘范围一致`, () => {
    const geom = geomOf(game, 900, 900)
    const ctx = fakeCtx()
    game.draw(ctx, game.newState(), geom)

    const fill = ctx.ops.find((o) => o[0] === 'fillRect')
    assert.ok(fill, `${name} 应先铺木底`)
    assert.deepEqual(fill.slice(1), [0, 0, geom.w, geom.h], '木底尺寸必须等于画布尺寸')

    const pts = ctx.ops.filter((o) => o[0] === 'moveTo' || o[0] === 'lineTo')
    const xs = pts.map((o) => o[1])
    const ys = pts.map((o) => o[2])
    const near = (a, b) => Math.abs(a - b) <= 1.5 // geom.w/h 取整，容差 1px
    assert.ok(near(Math.max(...xs), geom.w - geom.pad), '最右线应贴右边距')
    assert.ok(near(Math.max(...ys), geom.h - geom.pad), '最下线应贴下边距')
    assert.ok(near(Math.min(...xs), geom.pad), '最左线应贴左边距')
    assert.ok(near(Math.min(...ys), geom.pad), '最上线应贴上边距')
  })

  test(`${name}：画布尺寸随容器变化且不超出容器`, () => {
    const small = geomOf(game, 400, 400)
    const big = geomOf(game, 900, 900)
    assert.ok(big.cell > small.cell)
    assert.ok(big.w <= 900 && big.h <= 900, '画布不能超出容器')
    assert.ok(small.w <= 400 && small.h <= 400)
  })

  test(`${name}：带交互/动效参数（fx）绘制不抛错`, () => {
    const geom = geomOf(game, 700, 700)
    const ctx = fakeCtx()
    assert.doesNotThrow(() => game.draw(ctx, game.newState(), geom, FX))
  })
}

test('五子棋坐标：左上角是 A15（行号自下往上）', () => {
  const geom = geomOf(gomoku, 600, 600)
  assert.deepEqual(gomoku.cellAt(geom, geom.pad, geom.pad), { x: 0, y: 0 })
  assert.equal(gomoku.formatAction({ type: 'move', to: { x: 0, y: 0 } }), 'A15')
  assert.equal(gomoku.formatAction({ type: 'move', to: { x: 0, y: 14 } }), 'A1')
})

test('象棋棋盘按红方在下画：左上角是 a10、左下角是 a1', () => {
  const geom = geomOf(chess, 600, 600)
  assert.deepEqual(chess.cellAt(geom, geom.pad, geom.pad), { x: 0, y: 9 })
  assert.deepEqual(chess.cellAt(geom, geom.pad, geom.h - geom.pad), { x: 0, y: 0 })
  // 与走法文本一致：b1c3 = 红马从 b1（底行）跳到 c3
  const a = chess.parseAction('b1c3')
  assert.deepEqual(chess.cellAt(geom, geom.pad + a.from.x * geom.cell, geom.h - geom.pad - a.from.y * geom.cell), a.from)
  assert.deepEqual(chess.cellAt(geom, geom.pad + a.to.x * geom.cell, geom.h - geom.pad - a.to.y * geom.cell), a.to)
})
