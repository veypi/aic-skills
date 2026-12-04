// 棋盘绘制公用件：木纹底、坐标标注、立体棋子/木牌、落子动效与标记。
// 纯 canvas 2D，不碰 DOM——游戏核心（games/<id>.js）直接 import 使用。
//
// 约定：所有坐标都是**画布 CSS 像素**（页面按 devicePixelRatio 设好 transform），
// 交叉点位置由 geom = {cell, pad, w, h} 决定。

export const TAU = Math.PI * 2
export const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
export const KAITI = '"Kaiti SC", "STKaiti", "KaiTi", "Songti SC", "Noto Serif CJK SC", serif'

export const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t)

export const easeOutBack = (t) => {
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
}

// 确定性伪随机：同一尺寸每次重绘木纹一致（否则动画帧会闪）
function rng(seed) {
  let s = Math.abs(Math.round(seed)) % 2147483647
  if (s <= 0) s += 2147483646
  return () => (s = (s * 16807) % 2147483647) / 2147483647
}

// 木纹底：整块画布铺满（必须是 draw 里第一个 fillRect，尺寸 = 画布尺寸）
export function wood(g, w, h) {
  const base = g.createLinearGradient(0, 0, w, h)
  base.addColorStop(0, '#efd29c')
  base.addColorStop(0.5, '#e4bb78')
  base.addColorStop(1, '#d4a55e')
  g.fillStyle = base
  g.fillRect(0, 0, w, h)

  // 木纹：细横条 + 少量竖向亮纹（都用 fillRect，不与棋盘线混淆）
  const rnd = rng(w * 31 + h * 17 + 11)
  for (let i = 0; i < 70; i++) {
    const y = rnd() * h
    const th = 1 + rnd() * 2.6
    g.fillStyle = `rgba(118, 74, 26, ${(0.02 + rnd() * 0.05).toFixed(3)})`
    g.fillRect(0, y, w, th)
  }
  for (let i = 0; i < 16; i++) {
    const x = rnd() * w
    g.fillStyle = `rgba(255, 238, 196, ${(0.03 + rnd() * 0.05).toFixed(3)})`
    g.fillRect(x, 0, 1 + rnd() * 2.2, h)
  }

  // 上下压一点明暗，像一块有厚度的板
  const edge = g.createLinearGradient(0, 0, 0, h)
  edge.addColorStop(0, 'rgba(255, 242, 208, 0.2)')
  edge.addColorStop(0.1, 'rgba(255, 242, 208, 0)')
  edge.addColorStop(0.9, 'rgba(66, 38, 8, 0)')
  edge.addColorStop(1, 'rgba(66, 38, 8, 0.18)')
  g.fillStyle = edge
  g.fillRect(0, 0, w, h)
}

// 四边坐标标注。colLabel(i) / rowLabel(j) 返回文字；flip=true 时第 j 行画在
// 「自下往上」的位置（象棋：行号 1 在下）。
export function coords(g, geom, { cols, rows, colLabel, rowLabel, flip = false }) {
  const { cell, pad, w, h } = geom
  const size = Math.max(9, Math.round(cell * 0.34))
  g.font = `600 ${size}px ${FONT}`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillStyle = 'rgba(88, 56, 20, 0.85)'
  // 标注放在「边距 − 棋子半径」的空档里：pad*0.42 居中，两位数也不会被画布边裁掉
  const off = pad * 0.42
  for (let i = 0; i < cols; i++) {
    const ch = colLabel(i)
    g.fillText(ch, pad + i * cell, off)
    g.fillText(ch, pad + i * cell, h - off)
  }
  for (let j = 0; j < rows; j++) {
    const ch = rowLabel(j)
    const y = pad + (flip ? rows - 1 - j : j) * cell
    g.fillText(ch, off, y)
    g.fillText(ch, w - off, y)
  }
}

// 五子棋棋子：side = 'black' | 'white'，带投影与高光
export function stone(g, x, y, r, side, alpha = 1) {
  if (r <= 0.5) return
  g.save()
  g.globalAlpha = alpha
  g.fillStyle = 'rgba(30, 16, 4, 0.32)'
  g.beginPath()
  g.arc(x + r * 0.1, y + r * 0.16, r, 0, TAU)
  g.fill()

  const body = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.08, x, y, r)
  if (side === 'black') {
    body.addColorStop(0, '#707076')
    body.addColorStop(0.45, '#27272b')
    body.addColorStop(1, '#08080a')
  } else {
    body.addColorStop(0, '#ffffff')
    body.addColorStop(0.55, '#ececee')
    body.addColorStop(1, '#b8b8bd')
  }
  g.fillStyle = body
  g.beginPath()
  g.arc(x, y, r, 0, TAU)
  g.fill()
  g.lineWidth = Math.max(0.6, r * 0.05)
  g.strokeStyle = side === 'black' ? 'rgba(0, 0, 0, 0.55)' : 'rgba(90, 90, 96, 0.55)'
  g.stroke()

  g.fillStyle = side === 'black' ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.78)'
  g.beginPath()
  g.ellipse(x - r * 0.32, y - r * 0.36, r * 0.26, r * 0.16, -0.6, 0, TAU)
  g.fill()
  g.restore()
}

// 象棋棋子：木牌 + 侧色内圈 + 汉字
export function plaque(g, x, y, r, ch, side, alpha = 1) {
  if (r <= 0.5) return
  g.save()
  g.globalAlpha = alpha
  g.fillStyle = 'rgba(30, 16, 4, 0.34)'
  g.beginPath()
  g.arc(x + r * 0.09, y + r * 0.15, r, 0, TAU)
  g.fill()

  const body = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r)
  body.addColorStop(0, '#fff6dc')
  body.addColorStop(0.6, '#f1d79f')
  body.addColorStop(1, '#c69550')
  g.fillStyle = body
  g.beginPath()
  g.arc(x, y, r, 0, TAU)
  g.fill()
  g.lineWidth = Math.max(0.8, r * 0.08)
  g.strokeStyle = 'rgba(104, 64, 20, 0.8)'
  g.stroke()

  g.lineWidth = Math.max(0.8, r * 0.07)
  g.strokeStyle = side === 'red' ? 'rgba(176, 40, 26, 0.9)' : 'rgba(30, 30, 30, 0.85)'
  g.beginPath()
  g.arc(x, y, r * 0.76, 0, TAU)
  g.stroke()

  g.fillStyle = side === 'red' ? '#b3261a' : '#1b1b1b'
  g.font = `700 ${Math.round(r * 1.02)}px ${KAITI}`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(ch, x, y + r * 0.05)
  g.restore()
}

// 落子涟漪：p 从 0 → 1 扩散并淡出
export function ripple(g, x, y, r, p) {
  if (p <= 0 || p >= 1) return
  g.save()
  g.globalAlpha = 1 - p
  g.lineWidth = Math.max(1, r * 0.12 * (1 - p) + 0.6)
  g.strokeStyle = 'rgba(58, 32, 6, 0.6)'
  g.beginPath()
  g.arc(x, y, r * (1 + p * 1.5), 0, TAU)
  g.stroke()
  g.restore()
}

export function ring(g, x, y, r, color, lw) {
  g.save()
  g.strokeStyle = color
  g.lineWidth = lw
  g.beginPath()
  g.arc(x, y, r, 0, TAU)
  g.stroke()
  g.restore()
}

export function dot(g, x, y, r, color) {
  g.save()
  g.fillStyle = color
  g.beginPath()
  g.arc(x, y, r, 0, TAU)
  g.fill()
  g.restore()
}

// 四角括号（上一手标记）
export function corner(g, x, y, half, color, lw) {
  const k = half * 0.42
  g.save()
  g.strokeStyle = color
  g.lineWidth = lw
  g.lineCap = 'round'
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const cx = x + sx * half
      const cy = y + sy * half
      g.beginPath()
      g.moveTo(cx - sx * k, cy)
      g.lineTo(cx, cy)
      g.lineTo(cx, cy - sy * k)
      g.stroke()
    }
  }
  g.restore()
}

// 炮/兵位标记：交叉点四角的短折线，靠棋盘边的一侧不画
export function posMark(g, x, y, cell, left, top, right, bottom) {
  const d = cell * 0.1
  const len = cell * 0.24
  g.save()
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const px = x + sx * d
      const py = y + sy * d
      const ex = px + sx * len
      const ey = py + sy * len
      if (ex < left - 0.5 || ex > right + 0.5 || ey < top - 0.5 || ey > bottom + 0.5) continue
      g.beginPath()
      g.moveTo(ex, py)
      g.lineTo(px, py)
      g.lineTo(px, ey)
      g.stroke()
    }
  }
  g.restore()
}
