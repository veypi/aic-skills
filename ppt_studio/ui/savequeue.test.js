import test from 'node:test'
import assert from 'node:assert/strict'
import {createSaveQueue} from './savequeue.js'

test('A→B 切换不会串写：任务冻结自己的目标路径与内容', async () => {
  const writes = []
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  const queue = createSaveQueue({
    delay: 0,
    write: async (snap) => {
      if (snap.doc === 'A') await gate
      writes.push({path: snap.path, doc: snap.doc})
    },
  })

  // A 的编辑先入队（内容此刻冻结）
  queue.enqueue({doc: 'A', path: '/a/index.json'})
  // 立刻切到 B：B 的任务排在 A 之后
  queue.enqueue({doc: 'B', path: '/b/index.json'})
  release()
  await queue.flush()

  assert.deepEqual(writes, [
    {path: '/a/index.json', doc: 'A'},
    {path: '/b/index.json', doc: 'B'},
  ])
})

test('schedule 在入队瞬间冻结内容，后续修改不影响已入队任务', async () => {
  const writes = []
  const queue = createSaveQueue({delay: 0, write: async (snap) => { writes.push(snap) }})
  const doc = {slides: [1]}
  queue.schedule({doc, path: '/a/index.json'})
  doc.slides = [2]                       // 入队后继续修改
  await queue.flush()
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].doc.slides, [1])
})

test('flush 会把挂起的编辑落盘；失败时抛出错误且不吞', async () => {
  const writes = []
  const queue = createSaveQueue({delay: 1000, write: async (snap) => {
    writes.push(snap.path)
    throw new Error('disk full')
  }})
  queue.schedule({doc: 'x', path: '/a/index.json'})
  await assert.rejects(() => queue.flush(), /disk full/)
  assert.deepEqual(writes, ['/a/index.json'])
})
