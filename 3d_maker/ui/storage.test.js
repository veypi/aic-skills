import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {MODEL_EXT, toRef, parentOf, modelName, assertFsPath, assertModelPath} from './storage.js'

const dir = dirname(fileURLToPath(import.meta.url))
const read = path => readFileSync(join(dir, path), 'utf8')

test('模型是 .3dm 单文件，路径判定交给 $fs', () => {
  assert.equal(MODEL_EXT, '.3dm')
  // 对外引用形态（/fs/...）与内部树路径形态都接受，不再自己转换前缀。
  assert.equal(assertModelPath('/fs/cloud/u/admin/models/bracket.3dm'), '/fs/cloud/u/admin/models/bracket.3dm')
  assert.equal(assertModelPath('/cloud/u/admin/models/bracket.3dm'), '/cloud/u/admin/models/bracket.3dm')
  // 36 字符 Host ID（现行形态）必须被接受。
  assert.equal(
    assertModelPath('/fs/2e0720b76a9d2696577e5f55d74ae2f40001/Users/veypi/bracket.3dm'),
    '/fs/2e0720b76a9d2696577e5f55d74ae2f40001/Users/veypi/bracket.3dm',
  )
  // 浏览器本地 Host 的 web_<32hex> 树路径（含下划线）与 /fs 引用都必须接受。
  const webTree = '/web_52ba3359d6b7401795da8a0cb0d68eb2/models/bracket.3dm'
  assert.equal(assertModelPath(webTree), webTree)
  assert.equal(assertFsPath('/fs/web_52ba3359d6b7401795da8a0cb0d68eb2/models/shot.png'), '/fs/web_52ba3359d6b7401795da8a0cb0d68eb2/models/shot.png')
  // 带空格的路径交给 $fs 解码，这里不再当字面文件名处理。
  assert.equal(assertModelPath('/fs/cloud/u/admin/my%20model.3dm'), '/fs/cloud/u/admin/my%20model.3dm')
  assert.throws(() => assertModelPath('part.3dm'))
  assert.throws(() => assertModelPath('/page/models/bracket.3dm'))
  assert.throws(() => assertModelPath('/short/a.3dm'))
  assert.throws(() => assertModelPath('/web_/a.3dm'))
  assert.throws(() => assertModelPath('/fs/cloud/u/admin/part.js'))
  assert.throws(() => assertModelPath('/fs/cloud/u/admin/../part.3dm'))
})

test('toRef 按段编码一次，保留盘符冒号', () => {
  assert.equal(toRef('/cloud/u/admin/bracket.3dm'), '/fs/cloud/u/admin/bracket.3dm')
  assert.equal(toRef('/cloud/u/admin/my model.3dm'), '/fs/cloud/u/admin/my%20model.3dm')
  assert.equal(toRef('/fs/cloud/u/admin/my%20model.3dm'), '/fs/cloud/u/admin/my%20model.3dm')
  assert.equal(toRef('/2e0720b76a9d2696577e5f55d74ae2f40001/C:/Users/veypi/a.3dm'), '/fs/2e0720b76a9d2696577e5f55d74ae2f40001/C:/Users/veypi/a.3dm')
  assert.equal(parentOf('/cloud/u/admin/models/bracket.3dm'), '/cloud/u/admin/models')
  assert.equal(modelName('/cloud/u/admin/models/bracket.3dm'), 'bracket')
})

test('图片/截图等任意文件路径用 assertFsPath，不做端与长度假设', () => {
  assert.equal(assertFsPath('/fs/2e0720b76a9d2696577e5f55d74ae2f40001/Users/veypi/shot.png'), '/fs/2e0720b76a9d2696577e5f55d74ae2f40001/Users/veypi/shot.png')
  assert.throws(() => assertFsPath('/page/tmp/shot.png'))
  assert.throws(() => assertFsPath('shot.png'))
  assert.throws(() => assertFsPath('/fs/cloud/u/admin/../shot.png'))
  // '..' 只按整段判：文件名里含 '..' 是合法的文件名，不能误伤。
  assert.equal(assertFsPath('/fs/cloud/u/admin/a..b.png'), '/fs/cloud/u/admin/a..b.png')
})

test('3d maker separates home, studio, core and vendor without private model storage', () => {
  const home = read('index.html')
  const studio = read('studio.html')
  const manifest = JSON.parse(read('../manifest.json'))
  assert.ok(manifest.ui.pages.index)
  assert.ok(manifest.ui.pages.studio)
  assert.ok(manifest.ui.openers.model)
  assert.equal(manifest.ui.openers.model.page, 'studio')
  assert.deepEqual(manifest.ui.openers.model.match.extensions, ['3dm'])
  assert.match(home, /pickFiles\(\{accept: \[MODEL_EXT\]/)
  assert.match(home, /pickSavePath\(/)
  assert.match(studio, /\$router\.query/)
  assert.match(studio, /<script active>\s*initPage\(\)/)
  assert.match(studio, /name: 'open'/)
  assert.match(studio, /name: 'run_file'/)
  assert.doesNotMatch(studio, /3dmaker_last_code|3dmaker_cur_file|CODE_CACHE_KEY|CURFILE_KEY/)
  assert.doesNotMatch(home + studio, /\/3d\//)
  assert.match(studio, /from '.\/core\/viewer\.js'/)
  assert.match(studio, /from '.\/core\/occt-client\.js'/)
})

test('新建即落盘；导出成品直接浏览器下载（归宿是切片软件，不是文件树）', () => {
  const home = read('index.html')
  const studio = read('studio.html')
  assert.match(home, /\$fs\.writeFile\(picked\.path, INITIAL_MODEL_CODE\)/)

  const start = studio.indexOf('  doExport = async')
  const end = studio.indexOf('\n  }\n', start)
  const body = studio.slice(start, end)
  assert.ok(start >= 0 && end > start)
  assert.match(body, /bv\?\.download\(format, filename\)/)
  assert.doesNotMatch(body, /pickSavePath|writeFile/)
})
