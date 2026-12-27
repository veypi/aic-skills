/* load_ui.js — Office Studio 加载体验公共工具（页面与 node --test 共用）
 *
 * - formatBytes：人类可读文件/流量大小
 * - nextPaint：让出主线程并尽量等浏览器绘制一帧（后台标签页 rAF 不触发时有超时兜底）
 * - yieldTask：宏任务让步（大批次处理之间刷新进度条）
 * - createLatestRunner：最新请求优先队列——排队中的过期任务直接跳过；正在执行的任务
 *   可通过 isCurrent() 感知自己已过期并主动中止分批写入；失败不会阻塞后续队列。
 * - fetchModuleBlob：流式下载 JS bundle 并汇报真实字节进度（响应带 content-encoding 时
 *   Content-Length 是压缩后长度而流是解压后字节，此时返回 total=0 走不定态进度条）。
 * - importModuleShared：同一 URL 全模块只拉取/执行一次（多窗口并发共享），完成后转 Blob URL
 *   动态 import，进度订阅者共享同一批下载回调；失败清缓存允许重试。
 */

export function formatBytes(n) {
  const v = Number(n)
  if (!Number.isFinite(v) || v <= 0) return '0 B'
  if (v < 1024) return Math.round(v) + ' B'
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB'
  return (v / (1024 * 1024)).toFixed(1) + ' MB'
}

export function yieldTask() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

export function nextPaint() {
  if (typeof requestAnimationFrame !== 'function') return yieldTask()
  return Promise.race([
    new Promise((resolve) => requestAnimationFrame(() => resolve())),
    new Promise((resolve) => setTimeout(resolve, 50)),
  ]).then(() => yieldTask())
}

export function createLatestRunner() {
  let seq = 0
  let tail = Promise.resolve()
  return {
    invalidate() { seq += 1 },
    isCurrent(mySeq) { return mySeq === seq },
    run(fn) {
      const mine = ++seq
      const job = tail.then(() => {
        if (mine !== seq) return { ok: false, stale: true }
        return fn(mine, () => mine === seq)
      })
      tail = job.then(() => {}, () => {})
      return job
    },
  }
}

export async function fetchModuleBlob(url, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch
  const timeoutMs = opts.timeoutMs || 120000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { signal: controller.signal })
    if (!res || !res.ok) throw new Error('引擎下载失败：HTTP ' + (res ? res.status : 'network error'))
    const headers = res.headers
    const rawTotal = Number(headers && headers.get('content-length')) || 0
    const encoding = headers ? (headers.get('content-encoding') || '') : ''
    const total = rawTotal > 0 && !encoding ? rawTotal : (Number(opts.expectedBytes) || 0)
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null

    if (!res.body || typeof res.body.getReader !== 'function') {
      const buf = await res.arrayBuffer()
      if (onProgress) onProgress({ loaded: buf.byteLength, total: total || buf.byteLength })
      return new Blob([buf], { type: 'text/javascript' })
    }

    const reader = res.body.getReader()
    const chunks = []
    let loaded = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && value.byteLength) {
          chunks.push(value)
          loaded += value.byteLength
          if (onProgress) onProgress({ loaded, total })
        }
      }
    } finally {
      try { reader.releaseLock() } catch (_) { /* 已释放 */ }
    }
    const merged = new Uint8Array(loaded)
    let offset = 0
    for (const c of chunks) {
      merged.set(c, offset)
      offset += c.byteLength
    }
    return new Blob([merged], { type: 'text/javascript' })
  } finally {
    clearTimeout(timer)
  }
}

async function defaultModuleFetcher(url, onProgress, expectedBytes) {
  const blob = await fetchModuleBlob(url, { onProgress, expectedBytes })
  const objUrl = URL.createObjectURL(blob)
  try {
    return await import(objUrl)
  } finally {
    URL.revokeObjectURL(objUrl)
  }
}

const moduleCache = new Map()

export function importModuleShared(url, opts = {}) {
  const fetcher = opts.fetcher || defaultModuleFetcher
  let entry = moduleCache.get(url)
  if (!entry) {
    entry = { subs: new Set(), promise: null }
    entry.promise = Promise.resolve().then(() => fetcher(url, (info) => {
      for (const fn of [...entry.subs]) {
        try { fn(info) } catch (_) { /* 进度回调异常不阻断下载 */ }
      }
    }, opts.expectedBytes))
    moduleCache.set(url, entry)
    entry.promise.catch(() => {
      if (moduleCache.get(url) === entry) moduleCache.delete(url)
    })
  }
  const fn = opts.onProgress
  if (typeof fn === 'function') entry.subs.add(fn)
  const remove = () => { if (typeof fn === 'function') entry.subs.delete(fn) }
  return entry.promise.then(
    (mod) => { remove(); return mod },
    (err) => { remove(); throw err },
  )
}
