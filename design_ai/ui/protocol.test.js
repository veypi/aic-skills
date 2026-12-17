// protocol.test.js — .ai.json 协议纯函数用例（node --test，cwd=design_ai/ui）
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FORMAT, ANY, IDLE, isExternal, isFileName, isLink, extOf, kindOf, resourceKind,
  validate, lookup, buildModel, emotionsOf, emotionsFor, settleAt,
} from './protocol.js'

const doc = (over = {}) => ({
  format: FORMAT,
  name: 'star',
  desc: '黄星吉祥物',
  base: { front: 'base_front.webp' },
  scenes: ['avatar'],
  resources: [{ scene: 'avatar', state: 'idle', emotion: 'calm', src: 'avatar_idle_calm.webp' }],
  ...over,
})

test('链接规则：同目录文件名或完整 http(s) 外链，其它一律非法', () => {
  assert.equal(isFileName('a.webp'), true)
  assert.equal(isFileName('full_idle_calm.mp4'), true)
  assert.equal(isFileName('../shared/a.webp'), false)
  assert.equal(isFileName('sub/a.webp'), false)
  assert.equal(isFileName('/abs/a.webp'), false)
  assert.equal(isFileName('.hidden.webp'), false)
  assert.equal(isFileName('a.webp?v=1'), false)
  assert.equal(isFileName('data:image/png;base64,AAA'), false)
  assert.equal(isFileName(''), false)
  assert.equal(isExternal('https://cdn.example.com/a.webp'), true)
  assert.equal(isExternal('http://cdn.example.com/a.webp'), true)
  assert.equal(isExternal('ftp://cdn.example.com/a.webp'), false)
  assert.equal(isExternal('//cdn.example.com/a.webp'), false)
  assert.equal(isLink('https://cdn.example.com/a.webp'), true)
  assert.equal(isLink('a.webp'), true)
  assert.equal(isLink('../a.webp'), false)
})

test('kind：按扩展名推断，认不出必须显式填写', () => {
  assert.equal(extOf('a.WEBP'), 'webp')
  assert.equal(extOf('https://cdn.example.com/a.mp4?token=1'), 'mp4')
  assert.equal(extOf('https://cdn.example.com/hero'), '')
  assert.equal(kindOf('a.webp'), 'image')
  assert.equal(kindOf('a.mp4'), 'video')
  assert.equal(kindOf('https://cdn.example.com/hero'), '')
  assert.equal(resourceKind({ src: 'a.mp4' }), 'video')
  assert.equal(resourceKind({ src: 'https://cdn.example.com/hero', kind: 'video' }), 'video')
})

test('合法文档通过校验', () => {
  const d = doc({
    base: { front: 'base_front.webp', side: 'base_side.webp', back: 'https://cdn.example.com/base_back.webp' },
    scenes: ['avatar', 'full'],
    resources: [
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: 'avatar_idle_calm.webp' },
      { scene: 'full', state: 'idle', emotion: 'calm', src: 'full_idle_calm.mp4', loop: true, alpha: 'full_idle_calm_alpha.mp4' },
      { scene: 'full', state: 'wave_hello', emotion: ANY, src: 'https://cdn.example.com/wave.mp4' },
    ],
  })
  const { ok, errors } = validate(d)
  assert.deepEqual(errors, [])
  assert.equal(ok, true)
})

test('必填与格式：format / name / desc / base / scenes / resources', () => {
  assert.equal(validate(null).ok, false)
  assert.equal(validate([]).ok, false)
  const bad = validate({ format: 'aic.ai/2', name: '', desc: '', base: [], scenes: [], resources: [] })
  const paths = bad.errors.map((e) => e.path)
  assert.ok(paths.includes('format'))
  assert.ok(paths.includes('name'))
  assert.ok(paths.includes('desc'))
  assert.ok(paths.includes('base'))
  assert.ok(paths.includes('scenes'))
  assert.ok(paths.includes('resources'))
})

test('未知字段逐条报错（顶层 / base 面 / 资源级）', () => {
  const { ok, errors } = validate(doc({
    prompts: {},
    base: { front: 'base_front.webp', top: 'base_top.webp' },
    resources: [{ scene: 'avatar', state: 'idle', emotion: 'calm', src: 'a.webp', prompt: 'x' }],
  }))
  assert.equal(ok, false)
  const paths = errors.map((e) => e.path)
  assert.ok(paths.includes('prompts'))
  assert.ok(paths.includes('base.top'))
  assert.ok(paths.includes('resources[0].prompt'))
})

test('base：三视图至少一个面，链接必须合法', () => {
  assert.equal(validate(doc({ base: {} })).errors.some((e) => e.path === 'base'), true)
  assert.equal(validate(doc({ base: 'base_front.webp' })).errors.some((e) => e.path === 'base'), true)
  const bad = validate(doc({ base: { front: '../shared/base_front.webp', side: 'base_side.webp' } }))
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((e) => e.path === 'base.front'))
  // 三个面指向同一张合成三视图图是允许的
  assert.equal(validate(doc({ base: { front: 'sheet.webp', side: 'sheet.webp', back: 'sheet.webp' } })).ok, true)
})

test('scenes：非空数组、不可重复；资源场景必须声明过', () => {
  assert.equal(validate(doc({ scenes: [] })).errors.some((e) => e.path === 'scenes'), true)
  assert.equal(validate(doc({ scenes: 'avatar' })).errors.some((e) => e.path === 'scenes'), true)
  const dup = validate(doc({
    scenes: ['avatar', 'avatar'],
    resources: [{ scene: 'avatar', state: 'idle', emotion: 'calm', src: 'a.webp' }],
  }))
  assert.equal(dup.ok, false)
  assert.ok(dup.errors.some((e) => e.path === 'scenes[1]'))
  const undeclared = validate(doc({
    scenes: ['avatar'],
    resources: [
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: 'a.webp' },
      { scene: 'half', state: 'idle', emotion: 'calm', src: 'b.webp' },
    ],
  }))
  assert.equal(undeclared.ok, false)
  assert.ok(undeclared.errors.some((e) => e.path === 'resources[1].scene'))
})

test('每个场景必须有 idle 资源（状态机核心）', () => {
  const { ok, errors } = validate(doc({
    scenes: ['avatar', 'poster'],
    resources: [
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: 'a.webp' },
      { scene: 'poster', state: 'show', emotion: ANY, src: 'poster.webp' },
    ],
  }))
  assert.equal(ok, false)
  assert.ok(errors.some((e) => e.path === 'scenes[1]' && e.message.includes('poster')))
  assert.ok(errors.some((e) => e.path === 'scenes[1]' && e.message.includes(IDLE)))
})

test('非法链接、kind 冲突与缺 kind、loop/alpha 用在图片上', () => {
  const { ok, errors } = validate(doc({
    resources: [
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: '../shared/a.webp' },
      { scene: 'avatar', state: 'happy', emotion: 'calm', src: 'a.mp4', kind: 'image' },
      { scene: 'avatar', state: 'sad', emotion: 'calm', src: 'https://cdn.example.com/hero' },
      { scene: 'avatar', state: 'angry', emotion: 'calm', src: 'a.webp', loop: true },
      { scene: 'avatar', state: 'sleepy', emotion: 'calm', src: 'a.webp', alpha: 'a_alpha.mp4' },
    ],
  }))
  assert.equal(ok, false)
  const at = (p) => errors.some((e) => e.path === p)
  assert.ok(at('resources[0].src'))
  assert.ok(at('resources[1].kind'))
  assert.ok(at('resources[2].kind'))
  assert.ok(at('resources[3].loop'))
  assert.ok(at('resources[4].alpha'))
})

test('三坐标重复', () => {
  const { ok, errors } = validate(doc({
    resources: [
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: 'a.webp' },
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: 'b.webp' },
    ],
  }))
  assert.equal(ok, false)
  assert.ok(errors.some((e) => e.path === 'resources[1]'))
})

test('lookup：精确 → * → null，不回落到别的状态', () => {
  const d = doc({
    resources: [
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: 'idle_calm.webp' },
      { scene: 'avatar', state: 'thinking', emotion: ANY, src: 'thinking.webp' },
    ],
  })
  assert.equal(lookup(d, 'avatar', 'idle', 'calm').src, 'idle_calm.webp')
  assert.equal(lookup(d, 'avatar', 'idle', 'happy'), null)
  assert.equal(lookup(d, 'avatar', 'thinking', 'happy').src, 'thinking.webp')
  assert.equal(lookup(d, 'avatar', 'missing', 'calm'), null)
  assert.equal(lookup(d, 'half', 'idle', 'calm'), null)
})

test('同一状态可以具体情绪 + * 兜底（模板池 0002 的头像就是这样）', () => {
  const d = doc({
    resources: [
      { scene: 'avatar', state: 'idle', emotion: '*', src: 'core.webp' },
      { scene: 'avatar', state: 'idle', emotion: 'happy', src: 'expr-happy.webp' },
    ],
  })
  assert.equal(validate(d).ok, true)
  assert.equal(lookup(d, 'avatar', 'idle', 'happy').src, 'expr-happy.webp')
  assert.equal(lookup(d, 'avatar', 'idle', 'sleepy').src, 'core.webp')
  const m = buildModel(d)
  assert.deepEqual(emotionsOf(m, 'avatar'), ['*', 'happy'])
  assert.deepEqual(settleAt(m, 'avatar', 'happy'), { state: IDLE, emotion: 'happy' })
  assert.deepEqual(settleAt(m, 'avatar', 'calm'), { state: IDLE, emotion: ANY })
})

test('buildModel / emotionsOf / emotionsFor / settleAt', () => {
  const d = doc({
    base: { front: 'base_front.webp', back: 'base_back.webp' },
    scenes: ['avatar', 'full'],
    resources: [
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: 'a.webp' },
      { scene: 'avatar', state: 'thinking', emotion: ANY, src: 'b.webp' },
      { scene: 'full', state: 'idle', emotion: ANY, src: 'c.mp4', loop: true },
      { scene: 'full', state: 'wave_hello', emotion: ANY, src: 'd.mp4' },
      { scene: 'full', state: 'entry', emotion: 'calm', src: 'e.mp4' },
    ],
  })
  const m = buildModel(d)
  assert.equal(m.ok, true)
  assert.deepEqual(m.base, { front: 'base_front.webp', back: 'base_back.webp' })
  assert.deepEqual(m.scenes.map((s) => s.id), ['avatar', 'full'])
  assert.deepEqual(m.scenes[0].states.map((s) => s.id), ['idle', 'thinking'])
  assert.deepEqual(emotionsOf(m, 'avatar'), ['calm', ANY])
  assert.deepEqual(emotionsFor(m, 'avatar', 'thinking'), [ANY])
  assert.deepEqual(emotionsFor(m, 'avatar', 'nope'), [])
  // 落点永远是 idle：有该情绪用该情绪；idle 只有 * 时落到 *
  assert.deepEqual(settleAt(m, 'avatar', 'calm'), { state: IDLE, emotion: 'calm' })
  assert.deepEqual(settleAt(m, 'full', 'excited'), { state: IDLE, emotion: ANY })
  // 有错时结构照样给出（未声明的场景也列出来）
  const broken = buildModel(doc({
    scenes: ['avatar'],
    resources: [
      { scene: 'avatar', state: 'idle', emotion: 'calm', src: 'a.webp' },
      { scene: 'half', state: 'idle', emotion: 'calm', src: 'b.webp' },
    ],
  }))
  assert.equal(broken.ok, false)
  assert.ok(broken.errors.length > 0)
  assert.deepEqual(broken.scenes.map((s) => s.id), ['avatar', 'half'])
})
