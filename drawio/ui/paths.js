/* paths.js — DrawIO 的路径边界：对外 /fs 引用 ⇄ 内部树路径
 *
 * 内部规范形态：树路径（/cloud/...、/page/...、/{host_id}/...），文件名是真实字符，
 *   与 $fs 返回的 file.path / written.path 一致，页面只保存它。
 * 对外引用形态：/fs + 树路径，路径段按协议编码一次（% # ? 与空白转义，其余原样）。
 *
 * 边界规则：读取/写入时把外部引用原样交给 $fs（平台逐段 percent-decode），
 *   再用返回的 path 作为内部路径；本页不手写解码，只在比较/展示时用本模块。
 *
 * 路径规则与平台契约同源（create/references/ui-storage.md §3/§6），另有两份
 * 同源实现：3d_maker/ui/storage.js、office_studio/ui/fs_paths.js。改一处要同步另两处。
 */

// 需要转义的段内字符：% 决定转义语义，# ? 会截断 URL，空白不能裸奔
const SEG_ESCAPE = /[%#?\s]/g

const encodeSegment = (segment) =>
  segment.replace(SEG_ESCAPE, char => '%' + char.codePointAt(0).toString(16).toUpperCase().padStart(2, '0'))

// 与平台一致的逐段解码：非法转义保留原样，解出 '/' 的段也保留原样（文件名不能含 '/'）
const decodeSegment = (segment) => {
  if (!segment.includes('%')) return segment
  let decoded
  try {
    decoded = decodeURIComponent(segment)
  } catch {
    return segment
  }
  return decoded.includes('/') ? segment : decoded
}

/** 任意输入（/fs 引用或树路径）→ 内部树路径；只解码 /fs 引用，树路径原样保留 */
export function toTree(path) {
  const raw = String(path == null ? '' : path)
  if (!raw) return ''
  if (raw === '/fs') return '/'
  // '..' 只按整段判：文件名里含 '..'（a..b.drawio）是合法的文件名，
  // 整段 '..' 才是路径穿越 —— 判空，让调用方拿到空路径（$fs 会报参数错）。
  if (raw.split('/').some(segment => segment === '..')) return ''
  if (!raw.startsWith('/fs/')) return raw
  return raw
    .slice(3)
    .split('/')
    .map(decodeSegment)
    .join('/')
}

/** 任意输入（/fs 引用或树路径）→ 对外 /fs 引用（路径段编码一次） */
export function toRef(path) {
  const tree = toTree(path)
  if (!tree) return ''
  if (tree === '/') return '/fs'
  return '/fs' + tree.split('/').map(encodeSegment).join('/')
}

/** 父目录（树路径形态，不含尾斜杠） */
export function parentOf(path) {
  const tree = toTree(path).replace(/\/+$/, '')
  const index = tree.lastIndexOf('/')
  return index > 0 ? tree.slice(0, index) : ''
}

/** 文件名（树路径形态） */
export function baseName(path) {
  return toTree(path).split('/').filter(Boolean).pop() || ''
}
