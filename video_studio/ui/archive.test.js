import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ARCHIVE_EXT, ARCHIVE_FORMAT, defaultDir,
  toTree, toRef, parentOf, archiveName, assertArchivePath,
  safeRef, resolveRef, defaultArchivePath, assertDocumentRefs, pickerStart,
} from './archive.js'

const fakeFs = {localBase: () => '/web_test'}

test('archive paths accept cloud and host $fs sources and preserve portable references', () => {
  const cases = [
    '/fs/web_test/.video/demo/demo.video_studio',
    '/fs/cloud/u/admin/videos/demo.video_studio',
    '/fs/2e0720b76a9d2696577e5f55d74ae2f40001/Users/test/demo.video_studio',
  ]
  for (const ref of cases) {
    const path = assertArchivePath(ref)
    assert.equal(toRef(path), ref)
    assert.equal(parentOf(path), ref.slice(3, ref.lastIndexOf('/')))
    assert.equal(archiveName(path), 'demo')
    assert.equal(resolveRef(parentOf(path), 'assets/cover.png'), parentOf(path) + '/assets/cover.png')
  }
  assert.equal(ARCHIVE_EXT, '.video_studio')
  assert.equal(ARCHIVE_FORMAT, 'video_studio/1')
  assert.equal(defaultDir(fakeFs), '/web_test/.video')
  assert.throws(() => assertArchivePath('/fs/page/a.video_studio'), /\/fs/)
  assert.throws(() => assertArchivePath('/page/a.video_studio'), /\/fs/)
})

test('default archive uses an isolated directory per project under local host prefix', () => {
  const path = defaultArchivePath('我的 视频', fakeFs)
  assert.equal(path, '/web_test/.video/我的-视频/我的-视频.video_studio')
})

test('file pickers create the default directory only when no current directory exists', async () => {
  const calls = []
  const fs = {...fakeFs, mkdir: async (...args) => { calls.push(args); return {ok: true} }}
  assert.equal(await pickerStart(fs), defaultDir(fakeFs))
  assert.deepEqual(calls, [[defaultDir(fakeFs), {parents: true, existOk: true}]])
  assert.equal(await pickerStart(fs, '/cloud/u/admin/videos'), '/cloud/u/admin/videos')
  assert.equal(calls.length, 1)
})

test('relative resources cannot escape the archive root', () => {
  assert.equal(safeRef('assets/cover.png'), 'assets/cover.png')
  assert.equal(safeRef('./assets/cover.png'), 'assets/cover.png')
  for (const ref of ['../a.png', '/tmp/a.png', '/fs/cloud/a.png', 'https://x/a.png', 'data:image/png;base64,x', 'assets//a.png']) {
    assert.throws(() => safeRef(ref), /相对路径|逃逸/)
  }
})

test('all media fields must be portable relative references', () => {
  assertDocumentRefs({scenes: [{elements: [{src: 'assets/a.png'}]}], music: {src: 'assets/b.mp3'}})
  assert.throws(() => assertDocumentRefs({scenes: [{elements: [{src: '/fs/cloud/a.png'}]}]}))
  assert.throws(() => assertDocumentRefs({sfx: [{src: 'https://example.com/a.wav'}]}))
})
