// protocol.js — <agent_name>.ai.json 协议（aic.ai/1）的解析、校验与查找。
// 纯函数：不碰网络、不碰 DOM、不缓存。协议全文见 references/protocol.md。
//
// 结构：base = 基础人物三视图（生成参考，不进状态机）；
//       scenes = 展示场景（avatar / half / full …），每个场景一台状态机，核心状态固定 idle；
//       resources = 「场景 × 状态 × 情绪」→ 一个资源。

export const FORMAT = 'aic.ai/1'
export const ANY = '*'
export const IDLE = 'idle'
export const KINDS = ['image', 'video']
export const TOP_FIELDS = ['format', 'name', 'desc', 'base', 'scenes', 'resources']
export const BASE_FACES = ['front', 'side', 'back']
export const RESOURCE_FIELDS = ['scene', 'state', 'emotion', 'src', 'kind', 'loop', 'alpha']
export const IMAGE_EXT = ['webp', 'png', 'jpg', 'jpeg', 'gif', 'avif', 'svg']
export const VIDEO_EXT = ['mp4', 'webm', 'mov', 'm4v']

const text = (v) => (typeof v === 'string' ? v.trim() : '')
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

// 完整 http(s) 外链。
export const isExternal = (src) => /^https?:\/\/\S+$/i.test(text(src))

// 同目录文件名：不含路径分隔符、不含 ..、不以 . 开头、不带查询串或片段、不是任何 URL scheme。
export const isFileName = (src) => {
  const s = text(src)
  if (!s || isExternal(s)) return false
  if (/[/\\?#]/.test(s) || s.includes('..') || s.startsWith('.')) return false
  return !/^[a-z][a-z0-9+.-]*:/i.test(s)
}

export const isLink = (src) => isExternal(src) || isFileName(src)

// 扩展名（小写、无点）；外链只看路径末段（主机名里的点不算），带查询串时先剥掉。
export const extOf = (src) => {
  let s = text(src).split(/[?#]/)[0]
  if (isExternal(s)) {
    try {
      s = new URL(s).pathname
    } catch {
      return ''
    }
  }
  const i = s.lastIndexOf('.')
  const ext = i > 0 ? s.slice(i + 1).toLowerCase() : ''
  return /[/\\]/.test(ext) ? '' : ext
}

// 按扩展名推断 kind；认不出返回 ''（调用方必须显式要求 kind）。
export const kindOf = (src) => {
  const e = extOf(src)
  if (IMAGE_EXT.includes(e)) return 'image'
  if (VIDEO_EXT.includes(e)) return 'video'
  return ''
}

// 资源的 kind：显式值优先，否则按扩展名推断。
export const resourceKind = (r) => text(r?.kind) || kindOf(r?.src)

const keyOf = (scene, state, emotion) => `${scene}\u0000${state}\u0000${emotion}`

// validate：协议硬规则逐条检查，返回 { ok, errors:[{path, message}] }。
// 错误不静默吞：未知字段、非法链接、重复三坐标、场景缺 idle 都逐条报出。
export function validate(doc) {
  const errors = []
  const err = (path, message) => errors.push({ path, message })
  if (!isObj(doc)) {
    err('', '文档必须是 JSON 对象')
    return { ok: false, errors }
  }
  for (const k of Object.keys(doc)) {
    if (!TOP_FIELDS.includes(k)) err(k, '未知顶层字段')
  }
  if (doc.format !== FORMAT) err('format', `format 必须是 ${FORMAT}`)
  if (!text(doc.name)) err('name', 'name 必填')
  if (!text(doc.desc)) err('desc', 'desc 必填')

  // base：基础人物三视图，至少一个面
  const base = doc.base
  if (!isObj(base)) {
    err('base', 'base 必须是对象（三视图）')
  } else {
    for (const k of Object.keys(base)) {
      if (!BASE_FACES.includes(k)) err(`base.${k}`, '未知字段')
    }
    const faces = BASE_FACES.filter((f) => base[f] !== undefined)
    if (!faces.length) err('base', `base 至少要有一个面（${BASE_FACES.join(' / ')}）`)
    for (const f of faces) {
      if (!isLink(base[f])) err(`base.${f}`, '必须是同目录文件名或 http(s) 链接')
    }
  }

  // scenes：展示场景声明（暴露拼错的场景名）
  const scenes = doc.scenes
  const scenesOK = Array.isArray(scenes) && scenes.length > 0 && scenes.every((s) => !!text(s))
  if (!scenesOK) {
    err('scenes', 'scenes 必须是非空数组')
  } else {
    const seen = new Set()
    scenes.forEach((s, i) => {
      const id = text(s)
      if (seen.has(id)) err(`scenes[${i}]`, `场景重复：${id}`)
      seen.add(id)
    })
  }

  const resources = doc.resources
  if (!Array.isArray(resources) || !resources.length) {
    err('resources', 'resources 必须是非空数组')
  } else {
    const seen = new Map()
    resources.forEach((r, i) => {
      const at = `resources[${i}]`
      if (!isObj(r)) {
        err(at, '资源必须是对象')
        return
      }
      for (const k of Object.keys(r)) {
        if (!RESOURCE_FIELDS.includes(k)) err(`${at}.${k}`, '未知字段')
      }
      for (const k of ['scene', 'state', 'emotion', 'src']) {
        if (!text(r[k])) err(`${at}.${k}`, '必填')
      }
      if (text(r.scene) && scenesOK && !scenes.some((s) => text(s) === text(r.scene))) {
        err(`${at}.scene`, `场景未在 scenes 中声明：${r.scene}`)
      }
      if (!isLink(r.src)) {
        err(`${at}.src`, 'src 必须是同目录文件名或 http(s) 链接')
      }
      const inferred = kindOf(r.src)
      const kind = text(r.kind)
      if (r.kind !== undefined) {
        if (!KINDS.includes(kind)) err(`${at}.kind`, 'kind 只能是 image 或 video')
        else if (inferred && inferred !== kind) {
          err(`${at}.kind`, `kind 与扩展名冲突（扩展名指向 ${inferred}）`)
        }
      } else if (!inferred) {
        err(`${at}.kind`, '无法从扩展名推断 kind，请显式填写')
      }
      if (r.loop !== undefined) {
        if (typeof r.loop !== 'boolean') err(`${at}.loop`, 'loop 必须是布尔值')
        else if (kind === 'image' || (!kind && inferred === 'image')) {
          err(`${at}.loop`, 'loop 只能用于视频')
        }
      }
      if (r.alpha !== undefined) {
        if (!isLink(r.alpha)) err(`${at}.alpha`, 'alpha 必须是同目录文件名或 http(s) 链接')
        else if (kind === 'image' || (!kind && inferred === 'image')) {
          err(`${at}.alpha`, 'alpha 只能用于视频')
        }
      }
      if (text(r.scene) && text(r.state) && text(r.emotion)) {
        const key = keyOf(r.scene, r.state, r.emotion)
        if (seen.has(key)) {
          err(at, `三坐标重复：${r.scene}/${r.state}/${r.emotion}（已出现在 ${seen.get(key)}）`)
        } else {
          seen.set(key, at)
        }
      }
    })
  }

  // 每个场景的状态机核心：必须有 idle 资源
  if (scenesOK && Array.isArray(resources)) {
    scenes.forEach((s, i) => {
      const id = text(s)
      const has = resources.some((r) => isObj(r) && text(r.scene) === id && text(r.state) === IDLE)
      if (!has) err(`scenes[${i}]`, `场景没有 ${IDLE} 资源：${id}`)
    })
  }

  return { ok: errors.length === 0, errors }
}

// lookup：三坐标精确命中 → (scene, state, '*') → null（不回落到别的状态）。
export function lookup(doc, scene, state, emotion) {
  const list = Array.isArray(doc?.resources) ? doc.resources : []
  const hit = (e) => list.find((r) => isObj(r) && r.scene === scene && r.state === state && r.emotion === e)
  return hit(emotion) || hit(ANY) || null
}

// buildModel：展示端要用的归一视图。校验错误照原样带着，不因为有错就不给结构。
export function buildModel(doc) {
  const { ok, errors } = validate(doc)
  const resources = Array.isArray(doc?.resources) ? doc.resources.filter(isObj) : []
  const ids = (Array.isArray(doc?.scenes) ? doc.scenes : []).map(text).filter(Boolean)
  // 未声明却出现过的场景也列出来（校验会报错，结构照给）
  for (const r of resources) {
    const id = text(r.scene)
    if (id && !ids.includes(id)) ids.push(id)
  }
  const scenes = ids.map((id) => {
    const states = []
    for (const r of resources) {
      if (text(r.scene) !== id) continue
      let s = states.find((x) => x.id === r.state)
      if (!s) {
        s = { id: r.state, emotions: [] }
        states.push(s)
      }
      if (!s.emotions.includes(r.emotion)) s.emotions.push(r.emotion)
    }
    return { id, states }
  })
  const base = {}
  for (const f of BASE_FACES) {
    if (isObj(doc?.base) && doc.base[f] !== undefined) base[f] = text(doc.base[f])
  }
  return {
    ok,
    errors,
    name: text(doc?.name),
    desc: text(doc?.desc),
    base,
    scenes,
    resources,
  }
}

// 该场景下出现过的情绪（含 '*'），顺序按首次出现。
export const emotionsOf = (model, scene) => {
  const sc = model.scenes.find((x) => x.id === scene)
  if (!sc) return []
  const out = []
  for (const s of sc.states) {
    for (const e of s.emotions) if (!out.includes(e)) out.push(e)
  }
  return out
}

// 该场景下某个状态的情绪；没有该状态时给空数组。
export const emotionsFor = (model, scene, state) => {
  const sc = model.scenes.find((x) => x.id === scene)
  const s = sc && sc.states.find((x) => x.id === state)
  return s ? s.emotions : []
}

// 状态机落点：非 idle 的非循环视频播完回到 idle（同情绪；idle 没有该情绪时落到 '*'）。
export const settleAt = (model, scene, emotion) => {
  const sc = model.scenes.find((x) => x.id === scene)
  const idle = sc && sc.states.find((s) => s.id === IDLE)
  if (!idle) return { state: IDLE, emotion }
  if (idle.emotions.includes(emotion)) return { state: IDLE, emotion }
  if (idle.emotions.includes(ANY)) return { state: IDLE, emotion: ANY }
  return { state: IDLE, emotion: idle.emotions[0] || '' }
}
