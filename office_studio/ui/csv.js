/* csv.js — Office Studio 的 CSV 读写（纯函数，页面与 node --test 共用）
 *
 * CSV 只承载「值」：没有公式、样式、工作表。语义见 SKILL.md「CSV（.csv）」。
 *
 *   parseCsv(text)     → string[][]   RFC4180：引号内可含逗号/换行，"" 表示一个引号；
 *                         行结束符 CRLF / LF / CR 都认；去 UTF-8 BOM；只认逗号分隔
 *                         （不猜分隔符）；中间的空行原样保留，末尾的空行丢弃；
 *                         引号未闭合直接报错，不猜。
 *   inferCell(text)    → number | string   纯数字写成数值，其余保持文本；
 *                         前导 0 的编号与超过 15 位的数字不转（避免丢精度）。
 *   stringifyCsv(rows) → string   含 , " CR LF 的字段加引号（" 翻倍）；行尾 CRLF；
 *                         空表返回空串；非空时带 UTF-8 BOM
 *                         （Windows Excel 直接双击打开中文不乱码）。
 */

const BOM = '\uFEFF'
const NUMERIC = /^-?(0|[1-9]\d*)(\.\d+)?$/
const NEEDS_QUOTE = /[",\r\n]/

export function parseCsv(text) {
  let s = String(text ?? '')
  if (s.startsWith(BOM)) s = s.slice(1)
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  let atFieldStart = true
  const endField = () => { row.push(field); field = '' }
  const endRow = () => { rows.push(row); row = [] }
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c !== '"') { field += c; continue }
      if (s[i + 1] === '"') { field += '"'; i++; continue }
      quoted = false
      continue
    }
    if (c === '"' && atFieldStart) { quoted = true; atFieldStart = false; continue }
    if (c === ',') { endField(); atFieldStart = true; continue }
    if (c === '\r' || c === '\n') {
      if (c === '\r' && s[i + 1] === '\n') i++
      endField(); endRow(); atFieldStart = true
      continue
    }
    field += c
    atFieldStart = false
  }
  if (quoted) throw new Error('CSV 格式错误：引号未闭合')
  if (!atFieldStart || row.length) { endField(); endRow() }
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
