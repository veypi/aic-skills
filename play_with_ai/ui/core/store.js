// 存档组件：每个游戏一份整档（当前局 + 历史归档），落在页面本地 OPFS。
// 存档跟随浏览器（换设备不可见）；换端共享请另存到云端用户空间。
//
// 路径约定：$fs 走**完整树路径**，存档目录 dir 由调用方传入绝对树路径
// （默认云端用户空间 /cloud/u/{uid}/.games；也可传物理 host 已授权目录）。
//
// 整档结构：
// {
//   game: 'gomoku',
//   v: 3,                      // 存档格式版本（结构变了就 bump）
//   current: {
//     id, state,                 // state = 游戏核心的纯局面
//     executors: { seatId: {kind:'human'} | {kind:'ai', sessionId, agentId} },
//     phase: 'idle' | 'playing' | 'over',
//     moves: [ {n, seatId, action, text, t} ],
//     resigned: [seatId],
//     created_at, updated_at
//   },
//   history: [ {id, state, moves, winner, outcome, created_at, ended_at} ]
// }
//
// 兼容性：产品仍是测试期，不做历史数据兼容——版本号对不上就整档丢弃并提示，
// 绝不硬解旧结构（宁可让用户重开一局，也不要半坏的局面）。

export const FORMAT_VERSION = 3

export function createStore({ fs, dir = null, historyCap = 50, now = () => Date.now(), notify }) {
  if (!dir || !String(dir).startsWith('/')) throw new Error('createStore: dir required (absolute $fs tree path, e.g. /cloud/u/{uid}/.games)')
  const pathOf = (gameId) => `${dir}/${gameId}.json`

  async function load(gameId) {
    if (!fs) return null
    let d = null
    try {
      const f = await fs.readFile(pathOf(gameId))
      const raw = typeof f.content === 'string' ? f.content : await f.content.text()
      d = JSON.parse(raw)
    } catch (_) {
      return null // 无存档（或读坏了）：全新开始
    }
    if (!d || d.game !== gameId || d.v !== FORMAT_VERSION) {
      // 版本对不上 = 结构不可知：整档丢弃，让用户从新局开始
      notify?.('archive_format', { game: gameId })
      return null
    }
    return d
  }

  async function save(gameId, doc) {
    if (!fs) return
    // writeFile 自身递归建父目录；不先调 fs.mkdir（host mkdir 走 shell exec，纯 web host 会白等 25s 超时并打乱保存顺序）。
    await fs.writeFile(pathOf(gameId), JSON.stringify({ ...doc, v: FORMAT_VERSION, updated_at: now() }))
  }

  return { pathOf, load, save, dir, historyCap }
}
