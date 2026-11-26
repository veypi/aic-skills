/* fs_paths.js — Office Studio 路径形态判定与路由任务解析
 *
 * 契约（create/references/ui-storage.md §3/§6）：
 *   - 对外引用是 /fs URL；内部状态是完整树路径（/cloud/... 、/page/... 、/{host_id}/...）。
 *   - $fs 两种形态都接受，/fs 形态由 $fs 自行 percent-decode；应用只转换一次。
 *   - 文件管理器 opener 的首资源经 ?url= 传入，页面必须在 <script active> 里读当前
 *     query.url 并真正读取内容。
 *
 * 本模块只回答「这串东西像不像一个可交给 $fs 的文件路径」——协议解析、端路由、
 * percent-decode 全部由 $fs 负责。判定刻意宽松：cloud / page / 任意长度的
 * host 段都接受，不按 host id 长度写死（平台改 id 形态时不必改这里）。
 */

/* 内部树路径的固定根：cloud（云端）、page（页面本地） */
const TREE_ROOTS = new Set(['cloud', 'page'])

/* host 段：平台设备 id（当前 36 位十六进制 + 4 位数字），只做形态判定不校验长度 */
const HOST_SEGMENT = /^[0-9a-z][0-9a-z_-]{15,63}$/i

/** 像不像一个可交给 $fs 的文件路径（/fs URL 或内部树路径） */
export function isFsTargetPath(p) {
  const s = String(p || '').trim()
  if (!s.startsWith('/')) return false
  /* 对外引用：/fs/... —— 交给 $fs 解码后判定真伪 */
  if (s.startsWith('/fs/')) return s.length > 4
  /* 内部树路径：根段 + 至少一段文件名 */
  const segs = s.split('/').filter(Boolean)
  if (segs.length < 2) return false
  const head = segs[0]
  return TREE_ROOTS.has(head) || HOST_SEGMENT.test(head)
}

/** 对外引用 → 内部树路径（只去 /fs 前缀，不解码——解码由 $fs 负责） */
export function toTreePath(p) {
  const s = String(p || '').trim()
  if (!s.startsWith('/fs/')) return s
  return s.slice(3) || '/'
}

/** 内部树路径 → 对外引用（用于展示与指令回显） */
export function toRef(p) {
  const s = String(p || '').trim()
  if (!s) return ''
  if (s.startsWith('/fs/')) return s
  return '/fs' + (s.startsWith('/') ? s : '/' + s)
}

/** 末段扩展名（小写，含点） */
export function extOf(p) {
  const name = String(p || '').split('/').filter(Boolean).pop() || ''
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i).toLowerCase() : ''
}

/** 文档类型：只认本包真正支持的两种格式（xlsx / docx） */
export function kindOf(p) {
  const ext = extOf(p)
  if (ext === '.xlsx') return 'excel'
  if (ext === '.docx') return 'word'
  return ''
}

/** 路由任务：?url= + ?new=1 → {path, newFile}；不像路径则 null */
export function routeTask(query) {
  const url = String((query && query.url) || '').trim()
  if (!url || !isFsTargetPath(url)) return null
  return {path: url, newFile: String((query && query.new) || '') === '1'}
}

/** 路由去重键：同一 url + 同一 new 标记不重复装载 */
export function routeKey(task) {
  if (!task) return ''
  return task.path + '|' + (task.newFile ? '1' : '0')
}
