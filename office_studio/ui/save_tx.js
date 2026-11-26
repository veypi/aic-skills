/* save_tx.js — Office Studio 保存事务
 *
 * 规则（create/references/ui-storage.md §7）：
 *   - 写入前不动当前路径；写入失败 → 原路径与原状态原样保留（不先切换再补复制）。
 *   - 原地保存：源文件被外部改动 → 拒绝（除非 force）。
 *   - 另存到别的路径：目标已存在 → 需确认（AI 调用需 force:true 才覆盖）。
 *
 * 页面只负责「拿到结果后提交状态」；本页返回 ok=false 表示用户取消（未写入），
 * 抛错表示失败（未写入）。两种情况当前路径都不变。
 */

/** 保存决策：纯函数，页面与 node --test 共用 */
export function planSave({
  currentPath = '',
  targetPath = '',
  force = false,
  sourceChanged = false,
  targetExists = false,
} = {}) {
  const source = String(currentPath || '')
  const target = String(targetPath || source || '')
  if (!target) return {action: 'error', reason: 'no_path', target: ''}
  if (target === source) {
    if (!force && sourceChanged) return {action: 'conflict', reason: 'source_changed', target}
    return {action: 'write', target}
  }
  if (targetExists && !force) return {action: 'confirm_overwrite', reason: 'target_exists', target}
  return {action: 'write', target}
}

const fail = (code, message) => {
  const error = new Error(message || code)
  error.code = code
  return error
}

/**
 * 事务式写入。
 * @param {object} opts
 * @param {object} opts.fs         $fs 形态：{writeFile, stat}
 * @param {string} opts.currentPath 当前文档路径（树路径或 /fs 引用）
 * @param {string} opts.targetPath  候选目标路径（空 = 写回当前路径）
 * @param {*}      opts.content     写入内容（Blob / Uint8Array / string）
 * @param {boolean} opts.force      跳过冲突检测与目标覆盖确认
 * @param {boolean} opts.sourceChanged 源文件是否已被外部改动
 * @param {(p: string) => Promise<boolean>} [opts.exists] 目标是否已存在
 * @param {(p: string) => Promise<boolean>} [opts.confirm] 覆盖确认（返回 false = 取消）
 */
export async function saveDocument({
  fs,
  currentPath = '',
  targetPath = '',
  content,
  force = false,
  sourceChanged = false,
  exists,
  confirm,
} = {}) {
  if (!fs || typeof fs.writeFile !== 'function') throw fail('no_fs', 'save: $fs unavailable')
  const source = String(currentPath || '')
  const requested = String(targetPath || source || '')
  let targetExists = false
  if (requested && requested !== source && typeof exists === 'function') {
    targetExists = !!(await exists(requested))
  }
  const plan = planSave({currentPath: source, targetPath: requested, force, sourceChanged, targetExists})
  if (plan.action === 'error') throw fail('no_path', 'save: no target path')
  if (plan.action === 'conflict') {
    throw fail('conflict', 'save: source file changed on disk')
  }
  if (plan.action === 'confirm_overwrite') {
    const ok = typeof confirm === 'function' ? !!(await confirm(plan.target)) : false
    if (!ok) return {ok: false, cancelled: true, path: source}
  }
  const written = await fs.writeFile(plan.target, content)
  if (!written || written.ok === false) {
    throw fail('write_failed', (written && written.message) || 'save: write failed')
  }
  return {
    ok: true,
    path: written.path || plan.target,
    bytes: written.bytes ?? null,
    previous: source,
  }
}
