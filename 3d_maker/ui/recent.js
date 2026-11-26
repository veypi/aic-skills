/* recent.js — 3D Maker 最近打开记录。
 * 存的是 $fs 树路径（/cloud/...、/page/...、/{host_id}/...），来自 $fs 返回的
 * file.path —— 已是真实文件名，不再自己解码或拼接 /fs 前缀。
 * 对外展示/回传时用 storage.js 的 toRef 生成 /fs 引用。
 */
export const RECENT_KEY = '3d_maker.recent'
export const RECENT_MAX = 20

const isTreePath = value => typeof value === 'string' && /^\/(cloud|page|[0-9a-z-]{8,})\//i.test(value)

export function loadRecent() {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const list = raw ? JSON.parse(raw) : []
    if (!Array.isArray(list)) return []
    return list.filter(item => item && isTreePath(item.path)).map(item => ({
      path: item.path,
      name: String(item.name || ''),
      time: Number(item.time) || 0,
    }))
  } catch (error) {
    return []
  }
}

function saveRecent(list) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)) } catch (error) { /* recent history is optional */ }
}

export function pushRecent(path, name) {
  const value = String(path || '').trim()
  if (!value) return
  const list = loadRecent().filter(item => item.path !== value)
  list.unshift({path: value, name: String(name || ''), time: Date.now()})
  saveRecent(list.slice(0, RECENT_MAX))
}

export function removeRecent(path) {
  const value = String(path || '').trim()
  saveRecent(loadRecent().filter(item => item.path !== value))
}

export function clearRecent() {
  saveRecent([])
}
