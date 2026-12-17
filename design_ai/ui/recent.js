/* recent.js — 形象台「最近打开」历史（首页与展示台共用，localStorage 单源）
 * 条目：{ path, name, time }
 *   path — 树路径（/cloud/... 形态，不含 /fs 前缀）；对外引用时补回 /fs
 *   time — 最近打开时间戳
 * 只索引历史，不做目录扫描；移除记录不会删除文件。
 */
export const RECENT_KEY = 'design_ai.recent'
export const RECENT_MAX = 12

const norm = (p) => String(p || '').replace(/^\/fs(?=\/)/, '')

/** 读列表（最近在前；过滤非法项；补全缺失的 name） */
export function loadRecent() {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const arr = raw ? JSON.parse(raw) : []
    if (!Array.isArray(arr)) return []
    return arr
      .filter((x) => x && x.path)
      .map((x) => {
        const path = norm(x.path)
        return {
          path,
          name: String(x.name || '') || path.split('/').filter(Boolean).pop() || '',
          time: Number(x.time) || 0,
        }
      })
  } catch {
    return []
  }
}

const save = (list) => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list))
  } catch {
    // 存不下就只保留内存态：历史只是索引，不影响文件
  }
}

/** 记一条（去重置顶，最多 RECENT_MAX 条） */
export function pushRecent(path, name) {
  const p = norm(path)
  if (!p) return
  const rest = loadRecent().filter((x) => x.path !== p)
  rest.unshift({ path: p, name: name || '', time: Date.now() })
  save(rest.slice(0, RECENT_MAX))
}

/** 删除一条（只删历史，不动文件） */
export function removeRecent(path) {
  save(loadRecent().filter((x) => x.path !== norm(path)))
}

/** 清空历史 */
export function clearRecent() {
  save([])
}
