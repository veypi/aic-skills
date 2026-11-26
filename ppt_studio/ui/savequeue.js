/* 串行保存队列。
 *
 * 关键不变量（PPT Studio 的 A→B 串写防线）：
 * 1. 任务在 schedule() 调用瞬间冻结内容（clone），此后外部再怎么改当前文档都不影响它；
 * 2. 目标路径、引用表等上下文随任务一起冻结，写入函数只读任务字段，绝不回读全局状态；
 * 3. 写入严格串行：后一个任务一定在前一个完成后才开始。
 *
 * 队列自身不吞错误：失败会被记录并由 flush() 抛出，调用方决定是否放弃切换。
 */

const defaultClone = value => {
  if (value == null) return value
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    } catch (_) {
      /* 含不可克隆值时退回 JSON 克隆 */
    }
  }
  return JSON.parse(JSON.stringify(value))
}

export function createSaveQueue({write, delay = 1200, clone = defaultClone, onError} = {}) {
  if (typeof write !== 'function') throw new Error('createSaveQueue: write is required')
  let chain = Promise.resolve()
  let timer = null
  let pending = null
  let lastError = null

  const runPending = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    const snapshot = pending
    pending = null
    if (!snapshot) return chain
    chain = chain.then(() => write(snapshot)).catch(error => {
      lastError = error
      if (onError) onError(error)
    })
    return chain
  }

  return {
    /** 延迟入队：同一时刻只保留最后一次编辑（内容此刻已冻结）。 */
    schedule(snapshot) {
      pending = clone(snapshot)
      if (timer) clearTimeout(timer)
      timer = setTimeout(runPending, delay)
      return pending
    },
    /** 立即入队（内容此刻冻结）。 */
    enqueue(snapshot) {
      const frozen = clone(snapshot)
      chain = chain.then(() => write(frozen)).catch(error => {
        lastError = error
        if (onError) onError(error)
      })
      return chain
    },
    /** 落盘挂起编辑并等待队列排空；失败时抛出最后一次错误。 */
    async flush() {
      runPending()
      await chain
      const error = lastError
      lastError = null
      if (error) throw error
    },
    /** 只等待已在队列中的写入（不触发挂起写入）。 */
    idle() {
      return chain
    },
    cancel() {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      pending = null
    },
    get hasPending() {
      return !!pending
    },
    get error() {
      return lastError
    },
  }
}
