// 绘制公用件见 ./kit.js（木纹底、坐标、立体棋子、落子动效）
import { TAU, clamp01, easeOutBack, wood, coords, stone, ripple, ring, dot } from './kit.js'

// 五子棋：15×15，黑先，五连珠胜。
//
// 这是**游戏核心**：只管规则与局面，不关心对局由人还是由 AI 执行，也不关心人数。
// 核心契约（席位、动作、执行入口）见 references/game-authoring.md。

export const id = 'gomoku'
export const name = '五子棋'
export const nameKey = '_game.gomoku.name'

// 席位：数量与含义由游戏自己定，公共组件不设上限（这里 2 人）
// color/ink/badge 是给界面用的展示色（棋子色 / 徽标字色 / 徽标字）
export const seats = [
  { id: 'black', name: '黑方', nameKey: '_game.gomoku.seat.black', symbol: '●', color: '#1d1d1f', ink: '#f5f5f7', badge: '' },
  { id: 'white', name: '白方', nameKey: '_game.gomoku.seat.white', symbol: '○', color: '#f4f4f2', ink: '#1d1d1f', badge: '' },
]
export const first = 'black'

// 棋盘：cols×rows 个**交叉点**，落子与线条都落在交叉点上
export const board = { cols: 15, rows: 15 }
export const paddingRatio = 1.2 // 边距 = cell × ratio（给四边坐标标注留位）

// 动作需要「起点+目标」两步（象棋类）还是单击即成（落子型）
export const selectSource = false

export const moveSyntax = 'H8（列字母 A-O + 行号 1-15；H8 为天元，行号自下往上数）'
export const moveExample = 'H8'
export const rules = [
  '棋盘 15×15，黑方（●）先手，双方轮流落子。',
  '先连成五枚同色棋子（横/竖/斜任意方向）者胜；棋盘落满为和棋。',
  '坐标：列 = A-O（自左向右），行 = 1-15（自下向上），如 H8 为天元。',
  '用 win(id).play({text: "<坐标>"}) 落子，且只能在自己的回合下自己的阵营。',
].join('\n')

const N = 15
const idx = (x, y) => y * N + x
const other = (side) => (side === 'black' ? 'white' : 'black')
const seatName = (id) => (id === 'black' ? '黑方' : '白方')

export function newState() {
  return {
    cells: new Array(N * N).fill(null), // 每格 = 席位 id | null
    turn: first, // 当前待行动席位
    lastMove: null, // {x,y}
    over: false,
    winner: null,
    winLine: null, // 终局连珠坐标 [{x,y}...]（和棋/未终局为 null）
  }
}

// 指令文本 → 动作（只做语法解析；合法性由 applyAction 判定）
export function parseAction(text) {
  const s = String(text == null ? '' : text).trim().toUpperCase()
  const m = /^([A-O])(\d{1,2})$/.exec(s)
  if (!m) return null
  const x = m[1].charCodeAt(0) - 65
  const row = Number(m[2])
  if (row < 1 || row > N) return null
  return { type: 'move', to: { x, y: N - row } }
}

export function formatAction(action) {
  if (!action || action.type !== 'move' || !action.to) return '—'
  return String.fromCharCode(65 + action.to.x) + (N - action.to.y)
}

// 当前行动席位的合法动作
export function legalActions(state, seatId) {
  if (state.turn !== seatId) return []
  const out = []
  for (let i = 0; i < state.cells.length; i++) {
    if (!state.cells[i]) out.push({ type: 'move', to: { x: i % N, y: Math.floor(i / N) } })
  }
  return out
}

// 本轮待行动的席位（默认单方行动；多人同时行动的游戏可覆盖本函数）
export function actors(state) {
  return [state.turn]
}

// 以 (x,y) 为中心的连珠坐标（≥5 子）——没有则返回 null
function lineAt(cells, x, y, side) {
  const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]]
  for (const [dx, dy] of dirs) {
    const pts = [{ x, y }]
    for (const s of [1, -1]) {
      let cx = x + dx * s
      let cy = y + dy * s
      while (cx >= 0 && cx < N && cy >= 0 && cy < N && cells[idx(cx, cy)] === side) {
        pts.push({ x: cx, y: cy })
        cx += dx * s
        cy += dy * s
      }
    }
    if (pts.length >= 5) return pts
  }
  return null
}

// 执行动作 → 新局面（非法动作在此抛错）
export function applyAction(state, action, actorSeatId) {
  if (state.over) throw new Error('对局已结束')
  if (state.turn !== actorSeatId) throw new Error(`未轮到你（当前回合：${seatName(state.turn)}）`)
  const to = action && action.to
  if (!to || !Number.isInteger(to.x) || !Number.isInteger(to.y)) throw new Error('动作格式非法')
  if (to.x < 0 || to.x >= N || to.y < 0 || to.y >= N) throw new Error('落子越界')
  if (state.cells[idx(to.x, to.y)]) throw new Error(`非法落子 ${formatAction(action)}（已有子）`)

  const side = state.turn
  const cells = state.cells.slice()
  cells[idx(to.x, to.y)] = side
  let over = false
  let winner = null
  let note = ''
  const line = lineAt(cells, to.x, to.y, side)
  if (line) {
    over = true
    winner = side
    note = `五连珠！${seatName(side)}获胜。`
  } else if (cells.every((c) => c)) {
    over = true
    note = '棋盘已满，和棋。'
  }
  const next = {
    cells,
    turn: over ? side : other(side),
    lastMove: { x: to.x, y: to.y },
    over,
    winner,
    winLine: line,
  }
  return { state: next, over, winner, note }
}

// 局面文本（给 AI 消费）
export function textView(state) {
  const lines = ['   ' + Array.from({ length: N }, (_, i) => String.fromCharCode(65 + i)).join(' ')]
  for (let r = 0; r < N; r++) {
    let line = String(N - r).padStart(2, ' ') + ' '
    for (let c = 0; c < N; c++) {
      const v = state.cells[idx(c, r)]
      line += (v === 'black' ? '●' : v === 'white' ? '○' : '·') + ' '
    }
    lines.push(line)
  }
  let out = lines.join('\n')
  out += `\n上一手：${state.lastMove ? formatAction({ type: 'move', to: state.lastMove }) : '无'}`
  if (state.over) {
    out += state.winner ? `\n对局结束：${seatName(state.winner)}胜。` : '\n对局结束：和棋。'
  }
  return out
}

// 棋盘绘制：geom = {cell, pad, w, h}；交叉点在 pad + i*cell
//
// fx（可选，页面传入的交互/动效状态）：
//   pop        0..1 —— 上一手落子的入场进度（省略 = 已落定）
//   hover      {x,y} | null —— 鼠标悬停的交叉点（画半透明预览子）
//   selected   {x,y} | null
//   candidates 动作数组 —— 画候选点
export function draw(g, state, geom, fx = {}) {
  const { cell, pad, w, h } = geom
  const right = pad + (N - 1) * cell
  const bottom = pad + (N - 1) * cell

  wood(g, w, h)
  coords(g, geom, {
    cols: N,
    rows: N,
    colLabel: (i) => String.fromCharCode(65 + i),
    rowLabel: (j) => String(N - j),
  })

  // 外框加粗（用 strokeRect，不与网格线混在一起）
  g.strokeStyle = 'rgba(70, 44, 16, 0.92)'
  g.lineWidth = Math.max(1.6, cell * 0.075)
  g.strokeRect(pad, pad, right - pad, bottom - pad)
  g.strokeStyle = 'rgba(70, 44, 16, 0.6)'
  g.lineWidth = Math.max(1, cell * 0.035)
  for (let i = 1; i < N - 1; i++) {
    const p = pad + i * cell
    g.beginPath()
    g.moveTo(p, pad)
    g.lineTo(p, bottom)
    g.stroke()
    g.beginPath()
    g.moveTo(pad, p)
    g.lineTo(right, p)
    g.stroke()
  }

  // 星位：四星 + 天元
  g.fillStyle = 'rgba(70, 44, 16, 0.92)'
  for (const [sx, sy] of [[3, 3], [11, 3], [3, 11], [11, 11], [7, 7]]) {
    g.beginPath()
    g.arc(pad + sx * cell, pad + sy * cell, Math.max(2.2, cell * 0.11), 0, TAU)
    g.fill()
  }

  // 终局连珠：先在棋子下面铺一条柔光带
  const line = state.winLine
  if (line && line.length) {
    const a = line[0]
    const b = line[line.length - 1]
    g.save()
    g.lineCap = 'round'
    g.strokeStyle = 'rgba(255, 214, 102, 0.6)'
    g.lineWidth = cell * 0.5
    g.beginPath()
    g.moveTo(pad + a.x * cell, pad + a.y * cell)
    g.lineTo(pad + b.x * cell, pad + b.y * cell)
    g.stroke()
    g.restore()
  }

  // 棋子（上一手带弹入）
  const pop = fx.pop == null ? 1 : clamp01(fx.pop)
  const last = state.lastMove
  for (let i = 0; i < state.cells.length; i++) {
    const v = state.cells[i]
    if (!v) continue
    const cx = i % N
    const cy = Math.floor(i / N)
    const isLast = last && last.x === cx && last.y === cy
    const k = isLast && pop < 1 ? easeOutBack(pop) : 1
    stone(g, pad + cx * cell, pad + cy * cell, cell * 0.44 * k, v)
  }
  if (last && pop < 1) ripple(g, pad + last.x * cell, pad + last.y * cell, cell * 0.44, pop)

  // 终局连珠：细线穿珠 + 每颗加金环
  if (line && line.length) {
    const a = line[0]
    const b = line[line.length - 1]
    g.save()
    g.lineCap = 'round'
    g.strokeStyle = 'rgba(229, 72, 77, 0.95)'
    g.lineWidth = Math.max(2, cell * 0.1)
    g.beginPath()
    g.moveTo(pad + a.x * cell, pad + a.y * cell)
    g.lineTo(pad + b.x * cell, pad + b.y * cell)
    g.stroke()
    g.restore()
    for (const p of line) ring(g, pad + p.x * cell, pad + p.y * cell, cell * 0.47, 'rgba(255, 214, 102, 0.95)', Math.max(2, cell * 0.08))
  }

  // 悬停预览：当前行动方的半透明棋子
  const hv = fx.hover
  if (hv && !state.over && !state.cells[idx(hv.x, hv.y)]) {
    stone(g, pad + hv.x * cell, pad + hv.y * cell, cell * 0.44, state.turn, 0.42)
  }

  // 选中与候选点（落子型游戏一般用不到，保留给通用交互）
  if (fx.selected) ring(g, pad + fx.selected.x * cell, pad + fx.selected.y * cell, cell * 0.48, 'rgba(59, 130, 246, 0.95)', 2)
  for (const a of fx.candidates || []) dot(g, pad + a.to.x * cell, pad + a.to.y * cell, Math.max(3, cell * 0.13), 'rgba(34, 139, 94, 0.9)')
}

// 像素 → 交叉点
export function cellAt(geom, px, py) {
  const { cell, pad } = geom
  const x = Math.round((px - pad) / cell)
  const y = Math.round((py - pad) / cell)
  if (x < 0 || x >= N || y < 0 || y >= N) return null
  return { x, y }
}

// 人类点击 → 动作（或「需要再点一次目标」）
// 返回 {action} | {select:true, candidates} | null
export function pickAt(state, seatId, cell, pending) {
  if (state.over || !cell) return null
  if (state.turn !== seatId) return null
  if (state.cells[idx(cell.x, cell.y)]) return null
  return { action: { type: 'move', to: { x: cell.x, y: cell.y } } }
}
