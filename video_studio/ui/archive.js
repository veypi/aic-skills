/* .video_studio 存档路径与相对资源契约。 */
import {toTree, toRef} from './recent.js'

export const ARCHIVE_EXT = '.video_studio'
export const ARCHIVE_FORMAT = 'video_studio/1'
// 默认本地目录：当前浏览器本地 Host 在 $fs 树中的前缀（$fs.localBase()）下的 /.video。
export function defaultDir(fs) {
  const base = String(fs?.localBase ? fs.localBase() : '').replace(/\/+$/, '')
  if (!base || !base.startsWith('/')) throw new Error('默认目录需要 $fs.localBase()（当前本地 Host 树前缀）')
  return base + '/.video'
}

export {toTree, toRef}

export function parentOf(path) {
  const value = toTree(path).replace(/\/+$/, '')
  const index = value.lastIndexOf('/')
  return index > 0 ? value.slice(0, index) : ''
}

export function baseName(path) {
  const value = toTree(path).replace(/\/+$/, '')
  return value.slice(value.lastIndexOf('/') + 1)
}

export function archiveName(path) {
  return baseName(path).replace(/\.video_studio$/i, '')
}

export function assertArchivePath(path) {
  const value = toTree(path)
  // cloud / 任意形态的 host_id 段都接受（不按 host id 长度写死）；
  // 路径是否真实存在由 $fs 判定。
  if (!/^\/(cloud|[0-9a-z][0-9a-z_-]{7,})\//i.test(value)) throw new Error('需要完整的 /fs 文件路径')
  if (!value.toLowerCase().endsWith(ARCHIVE_EXT)) throw new Error('存档文件必须使用 .video_studio 扩展名')
  return value
}

export function safeRef(ref) {
  const value = String(ref || '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (!value || value.startsWith('/') || value.startsWith('/fs/') || /^[a-z][a-z0-9+.-]*:/i.test(value)) {
    throw new Error('资源必须使用存档内相对路径：' + ref)
  }
  const parts = value.split('/')
  if (parts.some(part => !part || part === '.' || part === '..')) throw new Error('资源路径不能逃逸存档目录：' + ref)
  return parts.join('/')
}

export function resolveRef(dir, ref) {
  const root = String(dir || '').replace(/\/+$/, '')
  if (!root) throw new Error('未设置存档目录')
  return root + '/' + safeRef(ref)
}

export function assertDocumentRefs(value) {
  const walk = node => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    for (const [key, child] of Object.entries(node)) {
      if ((key === 'src' || key === 'poster' || key === 'asset') && typeof child === 'string' && child) safeRef(child)
      else walk(child)
    }
  }
  walk(value)
  return value
}

export function defaultArchivePath(name, fs) {
  const base = String(name || '').trim().replace(/[\\/:*?"<>|#%\s]+/g, '-').replace(/^-+|-+$/g, '') || 'video-' + Date.now().toString(36)
  return defaultDir(fs) + '/' + base + '/' + base + ARCHIVE_EXT
}

export async function pickerStart(fs, current = '') {
  if (current) return current
  const dir = defaultDir(fs)
  await fs.mkdir(dir, {parents: true, existOk: true})
  return dir
}

export async function readText(fs, path) {
  // 路径原样交给 $fs：它负责 /fs 引用的解码。
  const result = await fs.readFile(String(path || ''))
  if (result && result.ok === false) throw new Error(result.message || '无法读取文本存档')
  if (typeof result.content === 'string') return result.content
  if (result.content && typeof result.content.text === 'function') return await result.content.text()
  throw new Error('无法读取文本存档：' + toRef(path))
}

/** 同 readText，但同时返回 $fs 归一后的树路径（打开主存档时用它确定当前路径）。 */
export async function readTextAt(fs, path) {
  const result = await fs.readFile(String(path || ''))
  if (result && result.ok === false) throw new Error(result.message || '无法读取文本存档')
  const text = typeof result.content === 'string'
    ? result.content
    : (result.content && typeof result.content.text === 'function' ? await result.content.text() : null)
  if (text == null) throw new Error('无法读取文本存档：' + toRef(path))
  return {text, path: result.path || toTree(path)}
}
