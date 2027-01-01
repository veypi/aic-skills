// 存档组件测试：存档目录由调用方传入绝对 $fs 树路径（默认云端 /cloud/u/{uid}/.games），且能回读。
import test from 'node:test'
import assert from 'node:assert/strict'

import { createStore, FORMAT_VERSION } from '../core/store.js'

const DIR = '/cloud/u/u1/.games'

function memFS() {
  const files = new Map()
  const dirs = []
  return {
    files,
    dirs,
    readFile: async (p) => {
      if (!files.has(p)) throw new Error('not found: ' + p)
      return { content: files.get(p) }
    },
    writeFile: async (p, c) => {
      files.set(p, String(c))
    },
    mkdir: async (p) => {
      dirs.push(p)
    },
  }
}

const mk = (fs, extra = {}) => createStore({ fs, dir: DIR, ...extra })

test('未传 dir 明确报错（不回落到已废弃的虚拟根）', () => {
  assert.throws(() => createStore({ fs: memFS() }), /dir required/)
  assert.throws(() => createStore({ fs: memFS(), dir: 'relative/.games' }), /dir required/)
})

test('存档路径是 <dir>/<game>.json，且不单独调用 mkdir（writeFile 自动建父目录）', async () => {
  const fs = memFS()
  const store = mk(fs)
  await store.save('gomoku', { game: 'gomoku', current: { id: 'g1' }, history: [] })
  assert.deepEqual([...fs.files.keys()], ['/cloud/u/u1/.games/gomoku.json'])
  assert.deepEqual(fs.dirs, [])
  assert.equal(store.pathOf('chess'), '/cloud/u/u1/.games/chess.json')
})

test('存档写入后能回读（刷新恢复的底座）', async () => {
  const fs = memFS()
  const store = mk(fs)
  const doc = { game: 'gomoku', current: { id: 'g1', state: { turn: 'black' } }, history: [{ id: 'g0' }] }
  await store.save('gomoku', doc)
  const back = await store.load('gomoku')
  assert.equal(back.game, 'gomoku')
  assert.equal(back.current.id, 'g1')
  assert.equal(back.history.length, 1)
})

test('无存档时 load 返回 null（不抛）', async () => {
  const store = mk(memFS())
  assert.equal(await store.load('gomoku'), null)
})

test('落盘带格式版本号', async () => {
  const fs = memFS()
  const store = mk(fs)
  await store.save('gomoku', { game: 'gomoku', current: { id: 'g1' }, history: [] })
  const raw = JSON.parse(fs.files.get('/cloud/u/u1/.games/gomoku.json'))
  assert.equal(raw.v, FORMAT_VERSION)
})

test('读档：版本号对得上直接放行', async () => {
  const fs = memFS()
  const store = mk(fs)
  await store.save('gomoku', { game: 'gomoku', current: { id: 'g1' }, history: [] })
  const back = await store.load('gomoku')
  assert.equal(back.v, FORMAT_VERSION)
  assert.equal(back.current.id, 'g1')
})

test('读档：版本对不上的档直接丢弃（测试期不硬解不兼容结构）', async () => {
  const fs = memFS()
  const board = new Array(225).fill(0)
  board[0] = 1
  fs.files.set('/cloud/u/u1/.games/gomoku.json', JSON.stringify({ game: 'gomoku', current: { id: 'g-old', board, turn: 1, phase: 'playing' } }))
  const store = mk(fs)
  assert.equal(await store.load('gomoku'), null)
})

test('读档：缺版本号的格式也丢弃，并回调通知', async () => {
  const fs = memFS()
  fs.files.set('/cloud/u/u1/.games/gomoku.json', JSON.stringify({ game: 'gomoku', current: { id: 'g1', state: { turn: 'black' } } }))
  const notices = []
  const store = mk(fs, { notify: (code, params) => notices.push([code, params]) })
  assert.equal(await store.load('gomoku'), null)
  assert.deepEqual(notices, [['archive_format', {game: 'gomoku'}]])
})

test('读档：认不出的档直接丢弃（返回 null，不把脏档喂给会话）', async () => {
  const fs = memFS()
  fs.files.set('/cloud/u/u1/.games/gomoku.json', JSON.stringify({ game: 'gomoku', current: { id: 'g1', foo: 1 } }))
  const store = mk(fs)
  assert.equal(await store.load('gomoku'), null)
})

test('读档：别的游戏的档不认', async () => {
  const fs = memFS()
  fs.files.set('/cloud/u/u1/.games/gomoku.json', JSON.stringify({ game: 'chess', current: null }))
  const store = mk(fs)
  assert.equal(await store.load('gomoku'), null)
})
