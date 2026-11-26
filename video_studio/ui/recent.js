/* Video Studio 最近打开历史：只保存 $fs 路径，不扫描目录、不删除文件。
 *
 * 路径边界（create/references/ui-storage.md §3）：
 *   - 内部形态 = $fs 树路径（/cloud/...、/page/...、/{host_id}/...），文件名是真实字符。
 *   - 对外形态 = /fs 引用，路径段按协议编码一次。
 *   - 读取/写入时把外部引用原样交给 $fs（平台逐段 percent-decode），再用 $fs 返回的
 *     path 作为内部路径；本页不手写解码。
 */

// 需要转义的段内字符：% 决定转义语义，# ? 会截断 URL，空白不能裸奔
const SEG_ESCAPE = /[%#?\s]/g
const encodeSegment = segment => segment.replace(SEG_ESCAPE, char =>
  '%' + char.codePointAt(0).toString(16).toUpperCase().padStart(2, '0'))

// 与平台一致的逐段解码：非法转义保留原样，解出 '/' 的段也保留原样
const decodeSegment = segment => {
  if (!segment.includes('%')) return segment
  let decoded
  try { decoded = decodeURIComponent(segment) } catch { return segment }
  return decoded.includes('/') ? segment : decoded
}

/** 任意输入（/fs 引用或树路径）→ 内部树路径；只解码 /fs 引用，树路径原样保留 */
export const toTree = path => {
  const raw = String(path == null ? '' : path).trim()
  if (!raw) return ''
  if (raw === '/fs') return '/'
  if (!raw.startsWith('/fs/')) return raw
  return raw.slice(3).split('/').map(decodeSegment).join('/')
}

/** 任意输入（/fs 引用或树路径）→ 对外 /fs 引用（路径段编码一次） */
export const toRef = path => {
  const tree = toTree(path)
  if (!tree) return ''
  if (tree === '/') return '/fs'
  return '/fs' + tree.split('/').map(encodeSegment).join('/')
}

export const RECENT_KEY = 'video_studio.recent'
export const RECENT_MAX = 20

export function loadRecent() {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const list = raw ? JSON.parse(raw) : []
    if (!Array.isArray(list)) return []
    return list.filter(item => item && typeof item.path === 'string' && item.path).map(item => ({
      path: toTree(item.path),
      name: String(item.name || ''),
      time: Number(item.time) || 0,
    })).filter(item => item.path)
  } catch (error) {
    return []
  }
}

function saveRecent(list) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)) } catch (error) { /* 历史不可用不影响文件打开 */ }
}

export function pushRecent(path, name) {
  const value = toTree(path)
  if (!value) return
  const list = loadRecent().filter(item => item.path !== value)
  list.unshift({path: value, name: String(name || ''), time: Date.now()})
  saveRecent(list.slice(0, RECENT_MAX))
}

export function removeRecent(path) {
  const value = toTree(path)
  saveRecent(loadRecent().filter(item => item.path !== value))
}

export function clearRecent() {
  saveRecent([])
}
