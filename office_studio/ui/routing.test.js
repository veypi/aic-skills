import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isFsTargetPath, routeTask, routeKey, kindOf, toRef} from './fs_paths.js'
import {kindOf as recentKindOf} from './recent.js'
import {planSave, saveDocument} from './save_tx.js'

const dir = dirname(fileURLToPath(import.meta.url))
const read = path => readFileSync(join(dir, path), 'utf8')

test('路径判定接受 cloud 树路径与 host 形态路径，拒绝已移除的 page 树路径', () => {
  assert.ok(isFsTargetPath('/fs/cloud/u/admin/a.xlsx'))
  assert.ok(isFsTargetPath('/cloud/u/admin/a.xlsx'))
  assert.ok(!isFsTargetPath('/page/a.docx'))
  assert.ok(isFsTargetPath('/web_52ba3359d6b7401795da8a0cb0d68eb2/a.docx'))
  // 现行 36 字符 host id（不能按 32 位写死）
  assert.ok(isFsTargetPath('/fs/2e0720b76a9d2696577e5f55d74ae2f40001/Users/veypi/a.xlsx'))
  assert.ok(!isFsTargetPath('a.xlsx'))
  assert.ok(!isFsTargetPath('/a.xlsx'))
})

test('路由任务解析 ?url= 与 ?new=1', () => {
  const task = routeTask({url: '/fs/cloud/u/admin/a.xlsx', new: '1'})
  assert.deepEqual(task, {path: '/fs/cloud/u/admin/a.xlsx', newFile: true})
  assert.equal(routeKey(task), '/fs/cloud/u/admin/a.xlsx|1')
  assert.equal(routeTask({url: ''}), null)
  assert.equal(routeTask({}), null)
})

test('路径穿越按整段判；文件名里的 .. 不误伤', () => {
  assert.ok(!isFsTargetPath('/fs/cloud/u/admin/../a.xlsx'))
  assert.ok(!isFsTargetPath('/cloud/u/admin/../a.xlsx'))
  assert.ok(isFsTargetPath('/fs/cloud/u/admin/a..b.xlsx'))
})

test('对外引用逐段编码一次（与 3d_maker / drawio 同源）', () => {
  assert.equal(toRef('/cloud/u/admin/a b.xlsx'), '/fs/cloud/u/admin/a%20b.xlsx')
  assert.equal(toRef('/fs/cloud/u/admin/a%20b.xlsx'), '/fs/cloud/u/admin/a%20b.xlsx')
  assert.equal(toRef('/2e0720b76a9d2696577e5f55d74ae2f40001/C:/Users/veypi/a.xlsx'), '/fs/2e0720b76a9d2696577e5f55d74ae2f40001/C:/Users/veypi/a.xlsx')
})

test('类型判定：xlsx / csv → excel，docx → word，其余不认', () => {
  assert.equal(kindOf('/cloud/u/admin/a.xlsx'), 'excel')
  assert.equal(kindOf('/cloud/u/admin/a.csv'), 'excel')
  assert.equal(kindOf('/cloud/u/admin/a.CSV'), 'excel')
  assert.equal(kindOf('/cloud/u/admin/a.docx'), 'word')
  assert.equal(kindOf('/cloud/u/admin/a.xls'), '')
  assert.equal(kindOf('/cloud/u/admin/a.doc'), '')
  assert.equal(kindOf('/cloud/u/admin/a.pptx'), '')
})

test('最近历史与路径判定同源：csv 记为 excel', () => {
  assert.equal(recentKindOf('/cloud/u/admin/a.csv'), 'excel')
  assert.equal(recentKindOf('/cloud/u/admin/a.xlsx'), 'excel')
  assert.equal(recentKindOf('/cloud/u/admin/a.docx'), 'word')
  assert.equal(recentKindOf('/cloud/u/admin/a.tsv'), '')
})

test('保存决策：原地写、冲突拒绝、目标存在需确认', () => {
  assert.deepEqual(planSave({currentPath: '/a.xlsx', targetPath: '/a.xlsx'}), {action: 'write', target: '/a.xlsx'})
  assert.equal(planSave({currentPath: '/a.xlsx', targetPath: '/a.xlsx', sourceChanged: true}).action, 'conflict')
  assert.equal(planSave({currentPath: '/a.xlsx', targetPath: '/b.xlsx', targetExists: true}).action, 'confirm_overwrite')
  assert.deepEqual(planSave({currentPath: '/a.xlsx', targetPath: '/b.xlsx'}), {action: 'write', target: '/b.xlsx'})
  assert.equal(planSave({currentPath: '', targetPath: ''}).action, 'error')
})

test('另存失败保留原路径，成功才切换', async () => {
  const writes = []
  const failing = {
    writeFile: async (path) => { writes.push(path); return {ok: false, message: 'disk full'} },
  }
  await assert.rejects(
    () => saveDocument({fs: failing, currentPath: '/a.xlsx', targetPath: '/b.xlsx', content: 'x'}),
    /disk full/,
  )
  assert.deepEqual(writes, ['/b.xlsx'])

  const ok = {
    writeFile: async (path) => { writes.push(path); return {ok: true, path: '/b.xlsx', bytes: 3} },
  }
  const result = await saveDocument({fs: ok, currentPath: '/a.xlsx', targetPath: '/b.xlsx', content: 'x'})
  assert.equal(result.ok, true)
  assert.equal(result.path, '/b.xlsx')
  assert.equal(result.previous, '/a.xlsx')
})

test('覆盖已有目标需确认；取消时未写入且返回原路径', async () => {
  let wrote = false
  const fs = {writeFile: async () => { wrote = true; return {ok: true} }}
  const cancelled = await saveDocument({
    fs, currentPath: '/a.xlsx', targetPath: '/b.xlsx', content: 'x',
    exists: async () => true,
    confirm: async () => false,
  })
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.path, '/a.xlsx')
  assert.equal(wrote, false)
})

for (const name of ['excel.html', 'word.html']) {
  test(name + ' 路由、另存与新建都走统一契约', () => {
    const source = read(name)
    const setupStart = source.indexOf('<script setup>')
    const setupEnd = source.indexOf('</script>', setupStart)
    const setup = source.slice(setupStart, setupEnd)
    // 路径判定不再自写首段排除，改用 fs_paths.js
    assert.match(setup, /from '\.\/fs_paths\.js'/)
    assert.match(setup, /from '\.\/save_tx\.js'/)
    assert.doesNotMatch(setup, /looksLikeFsPath/)
    assert.match(setup, /makeRouteKey\(task\)/)
    // 保存不得先改当前路径
    assert.doesNotMatch(setup, /file_path = data\.path/)
    assert.match(setup, /saveNow\(\{ path: data\?\.path/)
    // 新建即落盘
    assert.match(setup, /writeFile\(p, (blank|blob)\)/)
    // 生命周期：active + onChange
    assert.match(source, /<script>\s*\$scope\.addCleanup\(\$router\.onChange\(\(\) => applyRoute\(\)\)\)\s*<\/script>/)
    assert.match(source, /<script active>\s*applyRoute\(\)\s*<\/script>/)
    // 大文件加载：遮罩进度反馈 + 最新请求优先队列（旧请求不得覆盖新文件）
    assert.match(setup, /from '\.\/load_ui\.js'/)
    assert.match(source, /class="load-mask" v-if="loading"/)
    assert.match(setup, /createLatestRunner\(\)/)
    assert.match(setup, /_open_runner\.run\(/)
    assert.match(setup, /if \(res && res\.stale\) _last_route = ''/)
    assert.match(setup, /catch \(error\) \{\s*_last_route = ''\s*\}/)
  })
}
