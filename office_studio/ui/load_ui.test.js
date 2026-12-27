import test from 'node:test'
import assert from 'node:assert/strict'
import {formatBytes, nextPaint, createLatestRunner, fetchModuleBlob, importModuleShared} from './load_ui.js'

test('formatBytes 格式化边界', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(-1), '0 B')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB')
})

test('nextPaint 在无 requestAnimationFrame 的 Node 下也能及时返回', async () => {
  await nextPaint()
  assert.ok(true)
})

test('createLatestRunner：排队中的旧任务直接跳过，执行中任务能感知过期，异常不堵队列', async () => {
  const r = createLatestRunner()
  const order = []
  let releaseFirst
  let markStarted
  const gate = new Promise((res) => { releaseFirst = res })
  const started = new Promise((res) => { markStarted = res })

  const p1 = r.run(async (seq, isCurrent) => {
    order.push('first-start')
    markStarted()
    await gate
    order.push(isCurrent() ? 'first-still-current' : 'first-stale')
    return {ok: true, seq}
  })
  await started
  const p2 = r.run(async () => { order.push('second'); return {ok: true} })
  const p3 = r.run(async () => { order.push('third'); return {ok: true} })

  // 第二个任务尚未开始就被第三个取代；让第一个先跑完
  releaseFirst()
  await p1
  const res2 = await p2
  const res3 = await p3
  assert.equal(res2.stale, true)
  assert.deepEqual(order, ['first-start', 'first-stale', 'third'])
  assert.equal(res3.ok, true)

  await assert.rejects(r.run(async () => { throw new Error('boom') }), /boom/)
  assert.equal((await r.run(async () => ({ok: 'after-error'}))).ok, 'after-error')
})

const streamOf = (chunks) => new ReadableStream({
  start(ctrl) { for (const c of chunks) ctrl.enqueue(c); ctrl.close() },
})

test('fetchModuleBlob：无压缩头时给出真实 Content-Length 进度并拼接字节', async () => {
  const encoder = new TextEncoder()
  const parts = [encoder.encode('export const a = '), encoder.encode('42')]
  const progress = []
  const blob = await fetchModuleBlob('https://cdn.example/b.js', {
    fetchImpl: async () => new Response(streamOf(parts), {
      status: 200,
      headers: {'content-length': String(parts[0].byteLength + parts[1].byteLength)},
    }),
    onProgress: (p) => progress.push(p),
  })
  assert.equal(blob.type, 'text/javascript')
  assert.equal(await blob.text(), 'export const a = 42')
  assert.equal(progress.length, 2)
  assert.equal(progress.at(-1).loaded, 19)
  assert.equal(progress.at(-1).total, 19)
})

test('fetchModuleBlob：带 content-encoding 时不误用压缩长度做 total', async () => {
  const progress = []
  const blob = await fetchModuleBlob('https://cdn.example/b.js', {
    fetchImpl: async () => new Response(streamOf([new TextEncoder().encode('hello')]), {
      status: 200,
      headers: {'content-length': '5', 'content-encoding': 'gzip'},
    }),
    onProgress: (p) => progress.push(p),
  })
  assert.equal(await blob.text(), 'hello')
  assert.deepEqual(progress, [{loaded: 5, total: 0}])
  const p2 = []
  await fetchModuleBlob('https://cdn.example/b2.js', {
    expectedBytes: 100,
    fetchImpl: async () => new Response(streamOf([new TextEncoder().encode('hello')]), {
      status: 200,
      headers: {'content-length': '5', 'content-encoding': 'gzip'},
    }),
    onProgress: (p) => p2.push(p),
  })
  assert.deepEqual(p2, [{loaded: 5, total: 100}])
})

test('fetchModuleBlob：HTTP 错误显式抛出', async () => {
  await assert.rejects(fetchModuleBlob('https://cdn.example/404.js', {
    fetchImpl: async () => new Response('no', {status: 404}),
  }), /HTTP 404/)
})

test('importModuleShared：并发共享一次下载并分发进度，失败后可重试', async () => {
  let calls = 0
  const got = []
  const fetcher = async (url, onProgress) => {
    calls++
    onProgress({loaded: 10, total: 20})
    await new Promise((r) => setTimeout(r, 5))
    onProgress({loaded: 20, total: 20})
    return {url, loaded: 20}
  }
  const [a, b] = await Promise.all([
    importModuleShared('https://cdn.example/shared-ok.js', {fetcher, onProgress: (p) => got.push(p.loaded)}),
    importModuleShared('https://cdn.example/shared-ok.js', {fetcher}),
  ])
  assert.equal(calls, 1)
  assert.equal(a, b)
  assert.deepEqual(got, [10, 20])

  const badUrl = 'https://cdn.example/shared-retry.js'
  await assert.rejects(importModuleShared(badUrl, {fetcher: async () => { throw new Error('net down') }}), /net down/)
  const ok = await importModuleShared(badUrl, {fetcher})
  assert.equal(ok.url, badUrl)
})
