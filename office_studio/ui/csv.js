/* csv.js — Office Studio 的 CSV 读写（纯函数，页面与 node --test 共用）
 *
 * CSV 文件本体只承载「值」：没有公式、样式、多工作表。
 * 打开时界面层会套一层默认商务排版（表头/冻结首行/列宽/斑马纹），保存 CSV 时仍只导出值。
 *
 *   parseCsv(text)     → string[][]   RFC4180：引号内可含逗号/换行，"" 表示一个引号；
 *                         行结束符 CRLF / LF / CR 都认；去 UTF-8 BOM；只认逗号分隔
 *                         （不猜分隔符）；中间的空行原样保留，末尾的空行丢弃；
 *                         引号未闭合直接报错，不猜。线性扫描按段 slice，不逐字符拼字符串。
 *   inferCell(text)    → number | string   纯数字写成数值，其余保持文本；
 *                         前导 0 的编号与超过 15 位的数字不转（避免丢精度）。
 *   csvShape(rows) / assertCsvSupported(rows)  规模检查，超出网页表格安全上限显式报错。
 *   csvBatchRows(cols) 单批写入行数；csvBatchMatrix 构建含斑马纹的一批准入值。
 *   csvColumnWidths(rows, opts) 按前若干行采样估算列宽 px（区分中英文宽度，设上下限）。
 *   stringifyCsv(rows) → string   含 , " CR LF 的字段加引号（" 翻倍）；行尾 CRLF；
 *                         空表返回空串；非空时带 UTF-8 BOM（Windows Excel 双击不乱码）。
 */

const BOM = '\uFEFF'
const NUMERIC = /^-?(0|[1-9]\d*)(\.\d+)?$/
const NEEDS_QUOTE = /[",\r\n]/

export const CSV_LIMITS = Object.freeze({
  maxRows: 500000,
  maxCols: 1024,
  maxCells: 3000000,
})

export function parseCsv(text) {
  let s = String(text ?? '')
  if (s.startsWith(BOM)) s = s.slice(1)
  const n = s.length
  const rows = []
  let row = []
  let i = 0
  let atFieldStart = true

  while (i < n) {
    if (atFieldStart && s[i] === '"') {
      i++
      const parts = []
      let segStart = i
      let closed = false
      while (i < n) {
        if (s[i] !== '"') { i++; continue }
        parts.push(s.slice(segStart, i))
        if (s[i + 1] === '"') {
          parts.push('"')
          i += 2
          segStart = i
          continue
        }
        i++
        segStart = i
        closed = true
        break
      }
      if (!closed) throw new Error('CSV 格式错误：引号未闭合')
      // 闭合引号后到分隔符前的尾字符按原宽松语义拼入字段（极少见）
      const tailStart = i
      while (i < n && s[i] !== ',' && s[i] !== '\r' && s[i] !== '\n') i++
      if (i > tailStart) parts.push(s.slice(tailStart, i))
      row.push(parts.join(''))
      atFieldStart = false
    } else {
      const start = i
      while (i < n && s[i] !== ',' && s[i] !== '\r' && s[i] !== '\n') i++
      row.push(s.slice(start, i))
      atFieldStart = false
    }

    if (i >= n) break
    if (s[i] === ',') {
      i++
      atFieldStart = true
      continue
    }
    // CR / LF / CRLF
    if (s[i] === '\r' && s[i + 1] === '\n') i++
    i++
    rows.push(row)
    row = []
    atFieldStart = true
  }

  if (atFieldStart) {
    if (row.length) { row.push(''); rows.push(row) }
  } else {
    rows.push(row)
  }
  while (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop()
  return rows
}

export function inferCell(text) {
  const s = String(text)
  if (!NUMERIC.test(s)) return s
  if (s.replace(/[-.]/g, '').length > 15) return s
  const n = Number(s)
  return Number.isFinite(n) ? n : s
}

export function csvShape(rows) {
  const list = Array.isArray(rows) ? rows : []
  let cols = 0
  for (let r = 0; r < list.length; r++) {
    const row = list[r]
    const len = Array.isArray(row) ? row.length : 1
    if (len > cols) cols = len
  }
  return { rows: list.length, cols, cells: list.length * cols }
}

export function assertCsvSupported(rows, limits = CSV_LIMITS) {
  const shape = csvShape(rows)
  if (
    shape.rows > limits.maxRows
    || shape.cols > limits.maxCols
    || shape.cells > limits.maxCells
  ) {
    throw new Error(
      'CSV 规模超出网页表格承载上限：当前 ' + shape.rows + ' 行 × ' + shape.cols + ' 列'
      + '（约 ' + Math.round(shape.cells / 10000) + ' 万单元格）；上限为 '
      + limits.maxRows + ' 行 / ' + limits.maxCols + ' 列 / ' + limits.maxCells + ' 单元格。'
      + '建议先拆分为多个文件，或在 Excel 中另存为精简工作簿。',
    )
  }
  return shape
}

export function csvBatchRows(cols, maxCellsPerBatch = 150000) {
  const c = Math.max(1, Number(cols) || 1)
  return Math.max(50, Math.min(5000, Math.floor(maxCellsPerBatch / c)))
}

// 构建一批写入值：补齐缺列、数值推断；偶数 sheet 行（表头为第 0 行）套斑马纹样式
export function csvBatchMatrix(rows, startSheetRow, count, cols, zebraStyle) {
  const matrix = new Array(count)
  for (let r = 0; r < count; r++) {
    const sheetRow = startSheetRow + r
    const src = (Array.isArray(rows[sheetRow]) ? rows[sheetRow] : null) || []
    const line = new Array(cols)
    for (let c = 0; c < cols; c++) {
      const val = inferCell(src[c] ?? '')
      line[c] = (zebraStyle && sheetRow % 2 === 0) ? { v: val, s: zebraStyle } : val
    }
    matrix[r] = line
  }
  return matrix
}

// 字符视觉宽度单位：ASCII 约 1，宽字符（中文/全角等）约 2
function lineUnits(line) {
  let units = 0
  for (let i = 0; i < line.length; i++) {
    units += line.charCodeAt(i) > 0x2e7f ? 2 : 1
  }
  return units
}

export function csvColumnWidths(rows, opts = {}) {
  const sampleRows = Math.max(1, Number(opts.sampleRows) || 200)
  const minWidth = Number(opts.minWidth) || 88
  const maxWidth = Number(opts.maxWidth) || 320
  const shape = csvShape(rows)
  const widths = new Array(shape.cols).fill(minWidth)
  const limit = Math.min(shape.rows, sampleRows)
  for (let r = 0; r < limit; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [rows[r]]
    for (let c = 0; c < Math.min(row.length, shape.cols); c++) {
      const raw = row[c]
      if (raw === null || raw === undefined || raw === '') continue
      const str = String(raw)
      const lines = str.split(/\r\n|\r|\n/)
      let units = 0
      for (let k = 0; k < lines.length; k++) {
        const u = lineUnits(lines[k])
        if (u > units) units = u
      }
      const px = Math.ceil(units * 7.2) + 24
      const clamped = Math.min(maxWidth, Math.max(minWidth, px))
      if (clamped > widths[c]) widths[c] = clamped
    }
  }
  return widths
}

const cellText = (v) => {
  if (v === null || v === undefined) return ''
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'object') {
    const runs = v?.p?.body?.textRuns
    return Array.isArray(runs) ? runs.map((r) => String(r?.t ?? '')).join('') : String(v)
  }
  return String(v)
}

export function stringifyCsv(rows) {
  const list = Array.isArray(rows) ? rows : []
  if (!list.length) return ''
  const lines = list.map((row) => (Array.isArray(row) ? row : [row]).map((cell) => {
    const text = cellText(cell)
    return NEEDS_QUOTE.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
  }).join(','))
  return BOM + lines.join('\r\n') + '\r\n'
}
