export const MODEL_EXT = '.3dm'

export const INITIAL_MODEL_CODE = `// @param width Width (mm) {min: 10, max: 100, step: 1}
const width = 40;
// @param depth Depth (mm) {min: 10, max: 100, step: 1}
const depth = 20;
// @param height Height (mm) {min: 2, max: 50, step: 1}
const height = 10;
return box(width, depth, height);
`

// 路径段编码：% 决定转义语义，# ? 会截断 URL，空白不能裸奔；其余字符原样。
//
// 这套规则与平台契约同源（create/references/ui-storage.md §3/§6），另有两份
// 同源实现：office_studio/ui/fs_paths.js、drawio/ui/paths.js。改一处要同步另两处。
const SEG_ESCAPE = /[%#?\s]/g
const encodeSegment = segment => segment.replace(SEG_ESCAPE, char =>
  '%' + char.codePointAt(0).toString(16).toUpperCase().padStart(2, '0'))
// 与平台一致的逐段解码：非法转义保留原样，解出 '/' 的段也保留原样。
const decodeSegment = segment => {
  if (!segment.includes('%')) return segment
  let decoded
  try { decoded = decodeURIComponent(segment) } catch { return segment }
  return decoded.includes('/') ? segment : decoded
}

// toTree：/fs 引用 → 内部树路径（逐段解码）；树路径原样返回。
export const toTree = path => {
  const raw = String(path == null ? '' : path).trim()
  if (!raw) return ''
  if (raw === '/fs') return '/'
  if (!raw.startsWith('/fs/')) return raw
  return raw.slice(3).split('/').map(decodeSegment).join('/')
}

// toRef：树路径 → 对外 /fs 引用（路径段编码一次）；已是引用则原样返回。
export const toRef = path => {
  const value = String(path || '').trim()
  if (!value) return value
  if (value.startsWith('/fs/')) return value
  const tree = value.startsWith('/') ? value : '/' + value
  return '/fs' + tree.split('/').map(encodeSegment).join('/')
}

export const baseName = path => toTree(path).split('/').filter(Boolean).pop() || ''

export const parentOf = path => {
  const tree = toTree(path).replace(/\/+$/, '')
  const index = tree.lastIndexOf('/')
  return index > 0 ? tree.slice(0, index) : ''
}

export const modelName = path => baseName(path).replace(/\.3dm$/i, '')

function invalidPath(message) {
  const error = new Error(message)
  error.code = 'INVALID_PATH'
  throw error
}

export function assertFsPath(path) {
  const value = String(path || '').trim()
  if (!value.startsWith('/')) invalidPath('A full /fs file path is required')
  // '..' 只按**整段**判：文件名里含 '..'（a..b.3dm）是合法的文件名，
  // 整段 '..' 才是路径穿越。按子串判会误伤合法文件名。
  if (value.split('/').some(segment => segment === '..')) invalidPath('A full /fs file path is required')
  // /fs/... 是对外引用形态，/cloud 或 /{host_id}/... 是树路径形态，两者都接受；
  // 路径判定交给 $fs（它负责解码与端校验），这里只拦明显非法值。
  if (!/^\/fs\/[^/]+\/.+/.test(value) && !/^\/(cloud|[0-9a-z][0-9a-z_-]{7,})\//i.test(value)) {
    invalidPath('A full /fs file path is required')
  }
  return value
}

export function assertModelPath(path) {
  const value = assertFsPath(path)
  if (!/\.3dm$/i.test(value)) invalidPath('Model files must use the .3dm extension')
  return value
}

export async function readModelFile(fs, path) {
  const file = assertModelPath(path)
  const response = await fs.readFile(file)
  if (response?.ok === false) throw new Error(response.message || 'Read failed')
  const content = typeof response.content === 'string' ? response.content : await response.content.text()
  return {code: content, path: response.path || file, response}
}

export async function writeModelFile(fs, path, content, onSuccess) {
  const file = assertModelPath(path)
  const response = await fs.writeFile(file, content)
  if (response?.ok === false) throw new Error(response.message || 'Save failed')
  const written = {
    path: response?.path || file,
    bytes: response?.bytes || content?.size || content?.length || 0,
    response,
  }
  onSuccess?.(written)
  return written
}
