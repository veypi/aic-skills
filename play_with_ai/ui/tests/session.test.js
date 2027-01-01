// 公共组件测试：人机统一执行入口、席位绑定、存档、通知。
import test from 'node:test'
import assert from 'node:assert/strict'

import { createSession } from '../core/session.js'
import * as gomoku from '../games/gomoku.js'

function fakeStore() {
  const docs = new Map()
  return {
    historyCap: 50,
    pathOf: (id) => `/.games/${id}.json`,
    load: async (id) => docs.get(id) || null,
    save: async (id, doc) => {
      docs.set(id, JSON.parse(JSON.stringify(doc)))
    },
  }
}

function fakeAI() {
  const pushes = []
  return {
    pushes,
    push: async (executor, msg) => {
      pushes.push({ executor, msg })
      return true
    },
  }
}

const setup = () => {
  const store = fakeStore()
  const ai = fakeAI()
  const session = createSession({ game: gomoku, store, ai, now: () => 1700000000000 })
  return { session, store, ai }
}

test('AI 认领席位后进入对局，并收到轮次通知', async () => {
  const { session, ai } = setup()
  await session.ready
  const seat = session.claimSeat('sess-1', 'agent-1', 'black')
  assert.equal(seat, 'black')
  assert.equal(session.snapshot().phase, 'playing')
  assert.equal(session.seatOfSession('sess-1'), 'black')
  assert.equal(ai.pushes.length, 1)
  assert.match(ai.pushes[0].msg.content, /轮到你了/)
  assert.match(ai.pushes[0].msg.reminders[0], /五子棋/)
})

test('人机走同一个执行入口：动作对象通用，身份校验不同', async () => {
  const { session } = setup()
  await session.ready
  session.claimSeat('sess-1', 'agent-1', 'black')
  const action = gomoku.parseAction('H8')
  // AI 执行
  session.perform('black', action, { kind: 'ai', sessionId: 'sess-1' })
  assert.equal(session.snapshot().moveCount, 1)
  // 同一入口，人类不能替 AI 的席位落子
  assert.throws(() => session.perform('black', gomoku.parseAction('H9'), { kind: 'human' }), /AI 接管/)
  // 人类在自己（空缺席位）的回合用同一入口落子
  session.perform('white', gomoku.parseAction('H9'), { kind: 'human' })
  assert.equal(session.snapshot().moveCount, 2)
  assert.equal(session.snapshot().state.turn, 'black')
})

test('未绑定会话不能落子', async () => {
  const { session } = setup()
  await session.ready
  session.claimSeat('sess-1', 'agent-1', 'black')
  assert.throws(() => session.perform('white', gomoku.parseAction('H9'), { kind: 'ai', sessionId: 'sess-2' }), /未轮到你|没有指定执行者/)
})

test('席位被别的会话占用时报错', async () => {
  const { session } = setup()
  await session.ready
  session.claimSeat('sess-1', 'agent-1', 'black')
  assert.throws(() => session.claimSeat('sess-2', 'agent-2', 'black'), /已被其他会话占用/)
})

test('认输与重开：归档历史并解绑', async () => {
  const { session } = setup()
  await session.ready
  session.claimSeat('sess-1', 'agent-1', 'black')
  session.perform('black', gomoku.parseAction('H8'), { kind: 'ai', sessionId: 'sess-1' })
  session.resign('black', { kind: 'ai', sessionId: 'sess-1' })
  assert.equal(session.snapshot().phase, 'over')
  session.reset()
  const snap = session.snapshot()
  assert.equal(snap.phase, 'idle')
  assert.equal(snap.moveCount, 0)
  assert.equal(snap.archives.length, 1)
  assert.equal(snap.archives[0].moves, 1)
})

test('存档写入与恢复', async () => {
  const store = fakeStore()
  const ai = fakeAI()
  const s1 = createSession({ game: gomoku, store, ai, now: () => 1700000000000 })
  await s1.ready
  s1.claimSeat('sess-1', 'agent-1', 'black')
  s1.perform('black', gomoku.parseAction('H8'), { kind: 'ai', sessionId: 'sess-1' })
  await new Promise((r) => setTimeout(r, 10)) // 等 persist()

  const s2 = createSession({ game: gomoku, store, ai, now: () => 1700000000000 })
  await s2.ready
  const snap = s2.snapshot()
  assert.equal(snap.moveCount, 1)
  assert.equal(snap.seats.find((x) => x.id === 'black').kind, 'ai')
})

test('存档结构对不上时不崩：丢弃旧局，按新局继续（ready 正常 resolve）', async () => {
  // 旧试验版的档：current 上没有 state 字段（局面摊在 board/turn 上）
  const store = {
    historyCap: 50,
    load: async () => ({
      game: 'gomoku',
      current: { id: 'g-old', board: new Array(225).fill(0), turn: 1, phase: 'playing' },
      history: [],
    }),
    save: async () => {},
  }
  const session = createSession({ game: gomoku, store, ai: fakeAI(), now: () => 1700000000000 })
  await session.ready // 旧代码在这里抛「Cannot use 'in' operator ... in undefined」
  const snap = session.snapshot()
  assert.equal(snap.phase, 'idle')
  assert.equal(snap.moveCount, 0)
  assert.equal(snap.state.cells.length, 225)
})

test('存档读坏了（load 抛错）也不崩页面', async () => {
  const store = {
    historyCap: 50,
    load: async () => {
      throw new Error('fs boom')
    },
    save: async () => {},
  }
  const session = createSession({ game: gomoku, store, ai: fakeAI(), now: () => 1700000000000 })
  await session.ready
  assert.equal(session.snapshot().phase, 'idle')
})

const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0))

test('推送失败只报 push_failed 提示，绝不自动重发第二遍推送', async () => {
  let calls = 0
  const errors = []
  const ai = {
    push: async () => {
      calls++
      return false
    },
  }
  const session = createSession({
    game: gomoku, store: fakeStore(), ai, now: () => 1700000000000,
    notify: (code) => errors.push(code),
  })
  await session.ready
  session.claimSeat('sess-1', 'agent-1', 'black')
  await flushMicrotasks()
  assert.equal(calls, 1)
  assert.deepEqual(errors, ['push_failed'])
})

test('推送抛异常也只报 push_failed 提示，不重发推送', async () => {
  let calls = 0
  const errors = []
  const ai = {
    push: async () => {
      calls++
      throw new Error('send timeout')
    },
  }
  const session = createSession({
    game: gomoku, store: fakeStore(), ai, now: () => 1700000000000,
    notify: (code) => errors.push(code),
  })
  await session.ready
  session.claimSeat('sess-1', 'agent-1', 'black')
  await flushMicrotasks()
  assert.equal(calls, 1)
  assert.deepEqual(errors, ['push_failed'])
})

test('存档写失败报 save_failed 提示，不向 AI 席位误发回合推送', async () => {
  const ai = fakeAI()
  const errors = []
  const store = fakeStore()
  store.save = async () => { throw new Error('disk full') }
  const session = createSession({
    game: gomoku, store, ai, now: () => 1700000000000,
    notify: (code) => errors.push(code),
  })
  await session.ready
  // 认领白方（黑先，认领白方不触发回合推送），随后手动黑方落子触发一次给白方的推送
  session.claimSeat('sess-white', 'agent-w', 'white')
  await flushMicrotasks()
  ai.pushes.length = 0
  errors.length = 0

  session.perform('black', gomoku.parseAction('H8'), { kind: 'human' })
  await flushMicrotasks()
  assert.equal(ai.pushes.length, 1) // 只有正常回合切换的那一次
  assert.deepEqual(errors, ['save_failed'])
})

test('归档记录席位身份：AI 记 agent_id + session_id，人类记 user_id', async () => {
  const store = fakeStore()
  const session = createSession({ game: gomoku, store, ai: fakeAI(), now: () => 1700000000000, me: { userId: 'u-1' } })
  await session.ready
  session.claimSeat('sess-1', 'agent-1', 'black')
  session.bindHuman('white')
  session.perform('black', gomoku.parseAction('H8'), { kind: 'ai', sessionId: 'sess-1' })
  session.perform('white', gomoku.parseAction('H9'), { kind: 'human' })
  session.resign('white', { kind: 'human' })
  session.reset()
  const a = session.snapshot().archives[0]
  assert.equal(a.identified, true)
  const black = a.players.find((p) => p.id === 'black')
  const white = a.players.find((p) => p.id === 'white')
  assert.equal(black.kind, 'ai')
  assert.equal(black.agentId, 'agent-1')
  assert.equal(black.sessionId, 'sess-1')
  assert.equal(black.winner, true)
  assert.equal(white.kind, 'human')
  assert.equal(white.userId, 'u-1')
  // 落盘的历史条目里也带着身份（换设备读档还在）
  const doc = await store.load('gomoku')
  const h = doc.history[doc.history.length - 1]
  assert.equal(h.executors.black.agentId, 'agent-1')
  assert.equal(h.executors.white.userId, 'u-1')
  assert.equal(h.userId, 'u-1')
})

test('旧档（无身份字段）不伪造身份：identified=false，players 标为未记录', async () => {
  const state = gomoku.newState()
  state.over = true
  state.winner = 'black'
  const store = {
    historyCap: 50,
    load: async () => ({
      game: 'gomoku', v: 3,
      current: { id: 'g-cur', state: gomoku.newState(), executors: {}, phase: 'idle', moves: [], resigned: [] },
      history: [{ id: 'g-old', state, moves: [{ n: 1, seatId: 'black', action: {}, text: 'H8', t: 1 }], winner: 'black', result: '黑方胜', created_at: 1, ended_at: 2 }],
    }),
    save: async () => {},
  }
  const session = createSession({ game: gomoku, store, ai: fakeAI(), now: () => 1700000000000, me: { userId: 'u-1' } })
  await session.ready
  const a = session.snapshot().archives[0]
  assert.equal(a.identified, false)
  assert.ok(a.players.every((p) => p.kind === ''))
})
