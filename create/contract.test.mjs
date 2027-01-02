import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const read = path => readFileSync(join(root, path), 'utf8')

test('create keeps conversation-first work free of private project machinery', () => {
  const skill = read('SKILL.md')
  const model = read('references/model.md')
  assert.match(skill, /对话可完成的主任务不另造工作台、项目机制或私有格式/)
  assert.match(skill, /正常打开、新建和切换不弹成功提示/)
  assert.match(model, /主交互就是对话框/)
  assert.match(model, /不为了显得完整而加 UI、项目机制或服务/)
})

test('UI guidance covers activation, shared messages, container sizing and complete i18n', () => {
  const ui = read('references/ui-component.md')
  const materials = read('references/materials.md')
  assert.match(ui, /路由参数驱动的装载放进 `<script active>`/)
  assert.match(ui, /每次激活重新读取当前 `\$router\.params`\/`\$router\.query`/)
  assert.match(ui, /一般页面不需要 `\$router\.onChange`/)
  assert.match(ui, /`onChange` 接口保留给路由级基础设施/)
  assert.match(ui, /不作页面数据装载手段/)
  assert.match(ui, /<script active>\s*initPage\(\)/)
  const storage = read('references/ui-storage.md')
  assert.match(storage, /不能只在 `setup` 或 mounted 中初始化/)
  assert.match(storage, /一般页面不需要 `\$router\.onChange`/)
  assert.match(storage, /不同 URL 必须重新读取 `\$fs` 内容/)
  assert.match(ui, /\$message\.info\/success\/warning\/error/)
  assert.match(ui, /禁止在技能里另造 toast/)
  assert.match(ui, /`cqw`\/`clamp`/)
  assert.match(ui, /所有用户可见文案使用 `\$t`/)
  assert.match(ui, /禁止 `--autoremove`/)
  assert.match(ui, /纯外观控件（按钮、输入框、卡片、标签等）是推荐使用官方组件，不是强制/)
  assert.match(ui, /为什么不推荐用穿透改官方控件外观/)
  assert.match(ui, /exec _host=cloud/)
  assert.match(ui, /curl \/v\/README\.md/)
  assert.match(ui, /grep\/head\/tail/)
  assert.match(ui, /Props、Events、Slots/)
  assert.match(materials, /`\$message`/)
})

test('UI packages confirm a navigable static mock before business wiring', () => {
  const skill = read('SKILL.md')
  const ui = read('references/ui-component.md')
  const pkg = read('references/cloud-package.md')
  assert.match(skill, /带多页或复杂交互的 UI 技能包先过可视确认门/)
  assert.match(ui, /先写包内 `references\/design\.md`/)
  assert.match(ui, /一次完成一个代表页/)
  assert.match(ui, /所有计划页面立即写入包根 `manifest\.json`/)
  assert.match(ui, /<a href="\/">返回首页<\/a>/)
  assert.match(ui, /展示的主动作必须有本地结果/)
  assert.match(ui, /用户确认结构、样式与交互后/)
  assert.match(ui, /所有自定义组件都必须写完整开闭标签/)
  assert.match(ui, /禁止 `<user-card \/>`、`<v-input \/>`/)
  assert.match(ui, /动态引用不会被静态 scan 发现/)
  assert.match(pkg, /多页 UI 在设计阶段就把全部计划路由登记进来/)
})

test('publishing uses user-managed git tags and tag-only release snapshots', () => {
  const publishing = read('references/publishing.md')
  assert.match(publishing, /不随每次修改 bump 版本号/)
  assert.match(publishing, /只有用户明确确定发版时，才统一修改版本号并提交/)
  assert.match(publishing, /POST \/api\/skills\/releases/)
  assert.match(publishing, /不要传 `version` 字段/)
  assert.match(publishing, /静默忽略/)
  assert.match(publishing, /漏传 `tag` 或 tag 不存在\/不合法都会直接回 400/)
  assert.doesNotMatch(publishing, /传 `version` 字段，后端不再接受它/)
  assert.match(publishing, /git tag/)
  assert.match(publishing, /git rev-parse --is-inside-work-tree/)
  assert.match(publishing, /只读 tag 指向的 commit tree 快照/)
  assert.match(publishing, /不会删除你的 git tag/)
  assert.doesNotMatch(publishing, /\{source, name\?, version\}/)
  assert.doesNotMatch(publishing, /流式打包私有行目录/)
  const pkg = read('references/cloud-package.md')
  assert.match(pkg, /自动 `git init`/)
  assert.match(pkg, /`\{source, tag\}`/)
  assert.match(pkg, /静默忽略/)
  assert.doesNotMatch(pkg, /传 `version` 或漏传 `tag` → 400/)
})

test('UI guidance points to platform public components and the shared device service', () => {
  const ui = read('references/ui-component.md')
  const materials = read('references/materials.md')
  const skill = read('SKILL.md')
  assert.match(ui, /<widgets-host-connector>/)
  assert.match(ui, /v:value/)
  assert.match(ui, /v-connect/)
  assert.match(ui, /v-disconnect/)
  assert.match(ui, /v-error/)
  assert.match(ui, /\$host\.openTools/)
  assert.match(ui, /execCall/)
  assert.match(ui, /permission_denied/)
  assert.match(materials, /<widgets-\*>/)
  assert.match(materials, /openTools/)
  assert.match(skill, /<widgets-host-connector>/)
  assert.match(skill, /不自造设备选择/)
})

test('manual links and indexed references resolve to real files', () => {
  const walk = (dir) => readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
  for (const file of walk(root).filter((path) => path.endsWith('.md'))) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(/\[[^\]]+\]\(([^)]+\.md)\)/g)) {
      const target = match[1]
      if (/^[a-z]+:/.test(target)) continue
      assert.ok(existsSync(join(dirname(file), target)), `${file}: missing ${target}`)
    }
  }
  const skill = read('SKILL.md')
  for (const match of skill.matchAll(/^\| `(references\/[^`]+\.md)`/gm)) {
    assert.ok(existsSync(join(root, match[1])), 'missing indexed reference ' + match[1])
  }
  assert.match(skill, /目标包内.*`references\/design\.md`/)
})

test('version, URL prefix and device installation rules stay unambiguous', () => {
  const pkg = read('references/cloud-package.md')
  const ui = read('references/ui-component.md')
  const device = read('references/device-cli.md')
  const example = read('examples/device_tool/SKILL.md')
  assert.doesNotMatch(pkg, /改了内容就 bump/)
  assert.match(pkg, /日常修改不主动 bump/)
  assert.match(pkg, /不要再手拼 `\$mod\.scoped`/)
  assert.match(ui, /普通 `fetch`/)
  assert.match(ui, /document\.createElement/)
  assert.doesNotMatch(device, /commands install mytool|packages\/mytool/)
  assert.doesNotMatch(example, /commands install mytool|packages\/mytool|other_tool/)
  assert.match(example, /commands install <skill_id>/)
  assert.match(read('examples/device_tool/src/main.go'), /Name:\s+"ping"/)
})

test('file, Profile and data examples match their current contracts', () => {
  const storage = read('references/ui-storage.md')
  const materials = read('references/materials.md')
  const profile = read('references/ui-profile.md')
  const profileExample = read('examples/profile_demo/README.md')
  const todos = JSON.parse(read('examples/todo_min/tables/todos.json'))
  assert.doesNotMatch(storage, /replace\(\/\^\\\/fs/)
  assert.match(storage, /直接接收 `\/fs` URL/)
  assert.match(materials, /ext: '\.md'/)
  assert.match(materials, /reload\(\{id: win_id\}\)/)
  assert.match(profile, /选择值是档名字符串/)
  assert.doesNotMatch(profile, /\?safe=/)
  assert.match(profile, /没有旧 `rules`、没有 `base`、没有 `components`/)
  assert.match(profile, /写盘.*不做语义过滤/)
  assert.match(profileExample, /`openers` 是会实际生效的有序规则表/)
  assert.deepEqual(todos.indexes.find((index) => index.unique)?.fields, ['user_id', 'id'])
})

test('all shipped UI examples and templates have complete bilingual static keys', () => {
  const pages = [
    'ui/index.html',
    'examples/hello/ui/index.html',
    'examples/notes/ui/index.html',
    'examples/todo_min/ui/index.html',
    'templates/skill/ui/index.html',
  ]
  for (const page of pages) {
    const html = read(page)
    const langs = JSON.parse(read(join(dirname(page), 'langs.json')))
    const keys = new Set([...html.matchAll(/\$t\(['"]([^'"]+)['"]/g)].map((match) => match[1]))
    assert.ok(keys.size > 0, page + ' has no static translations')
    for (const locale of ['zh-CN', 'en-US']) {
      for (const key of keys) assert.ok(langs[locale]?.[key], `${page}: ${locale} missing ${key}`)
    }
    assert.doesNotMatch(html, /placeholder="要做什么|>归零<|>添加<|>删除</)
  }
  for (const page of pages.slice(1)) assert.match(read(page), /<v-btn/)
  const todoLangs = JSON.parse(read('examples/todo_min/ui/langs.json'))
  for (const locale of ['zh-CN', 'en-US']) {
    for (const key of ['_todo.priority.normal', '_todo.priority.important', '_todo.priority.urgent']) {
      assert.ok(todoLangs[locale]?.[key], `${locale} missing ${key}`)
    }
  }
})

test('file UI and page command examples implement what their descriptions promise', () => {
  const notes = read('examples/notes/ui/index.html')
  const notesDoc = read('examples/notes/SKILL.md')
  const template = read('templates/skill/ui/index.html')
  const createUI = read('ui/index.html')
  assert.match(notes, /pickFiles/)
  assert.match(notes, /pickSavePath/)
  assert.match(notes, /notes_recent/)
  assert.match(notes, /localStorage/)
  assert.doesNotMatch(notes, /\$fs\.list|notes_list/)
  assert.doesNotMatch(notesDoc, /notes_list|默认目录/)
  assert.match(template, /rows: await load\(\)/)
  assert.match(createUI, /v:value="prompt"/)
  assert.match(createUI, /<button class="cta/)
  assert.doesNotMatch(createUI, /<v-btn class="cta/)
  assert.match(createUI, /user_prompt/)
  assert.doesNotMatch(createUI, /建一张笔记表和增删查接口/)
})

test('create teaches unified Host execution and ui/tabs without legacy page channel markers', () => {
  const walk = (dir) => readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
  for (const file of walk(root).filter((path) => path.endsWith('.md'))) {
    const text = readFileSync(file, 'utf8')
    assert.ok(!text.includes('_host=page'), file + ': retains _host=page')
    assert.ok(!text.includes('$pageExec'), file + ': retains $pageExec')
    assert.ok(!text.includes('/fs/page'), file + ': retains /fs/page')
    assert.ok(!text.includes('page_fs'), file + ': retains page_fs')
    assert.ok(!/await list\(\)/.test(text), file + ': retains legacy list() window command')
  }
  const skill = read('SKILL.md')
  const device = read('references/device-cli.md')
  const materials = read('references/materials.md')
  assert.match(skill, /exec\[webjs\]/)
  assert.match(skill, /await ui\(0,/)
  assert.match(skill, /JSON\.parse\(raw\)|JSON\.parse\(await ui\(/)
  assert.match(skill, /tabs\(\)/)
  assert.match(skill, /\$fs\.localBase\(\)/)
  assert.match(device, /exec_lang/)
  assert.match(device, /exec\[cmd\]/)
  assert.match(device, /exec\[js\]/)
  assert.match(device, /exec\[vsh\]/)
  assert.match(materials, /\$host\.exec/)
  assert.match(materials, /\$host\.openTools/)
  assert.doesNotMatch(materials, /\$aicHost|\$hostExec|[^a-zA-Z]\$hosts[^a-zA-Z]|\$host\.list\(|\$clientHost/)
  assert.doesNotMatch(skill, /exec\[cloud\]/)
  assert.match(device, /openStream\(\{/)
  assert.match(device, /net\.Listen/)
  assert.match(materials, /win\([^)]+\)<指令名\u003e\(data\)|win\([^)]+\)\.\u003c指令名\u003e\(data\)/)
  assert.match(materials, /`command` 只是占位符|不是固定方法名/)
})

test('create Profile guide documents component slots, three dock lanes, theme and preview rules as usage', () => {
  const profile = read('references/ui-profile.md')
  assert.match(profile, /没有旧 `rules`、没有 `base`、没有 `components`/)
  for (const needle of ['append', 'config', 'vbind', 'availableSlots', 'preview_clear', 'replace: true', '?profile=none', '"right"', '"bottom"', '--color-*', 'skills/cloud', '/fs/cloud']) {
    assert.ok(profile.includes(needle), 'ui-profile.md missing ' + needle)
  }
  // 对比表明确区分 manifest ui.openers（map、本地 page id）与 Profile openers（数组、skill_id:page_id）
  assert.match(profile, /ui\.openers.*对象.*map/s)
  assert.match(profile, /registry\.openers.*数组/s)
  // 用法手册面向不懂源码的 AI：不引用平台源码内部文件路径或内部函数名
  assert.doesNotMatch(profile, /ui\/os\/profile|normalizeRegistry|runtimeChain|mergeHydratedWindows/)
})

test('create runtime docs explain mechanisms without quoting platform source internals', () => {
  const files = [
    'SKILL.md', 'references/model.md', 'references/materials.md',
    'references/ui-profile.md', 'references/device-cli.md',
  ]
  for (const name of files) {
    const text = read(name)
    assert.doesNotMatch(text, /ui\/assets\/libs|ui\/os\/profile|core\/protocol\/|EPHEMERAL_HOSTS|Method="text"/, name + ': leaks source internals')
  }
})

test('cloud-package teaches SKILL.md user-manual rules (usage only, current state only, runnable examples)', () => {
  const pkg = read('references/cloud-package.md')
  assert.match(pkg, /SKILL\.md 写作规范（使用手册，不是技术手册）/)
  assert.match(pkg, /只写最新现状，不写旧版、不做新旧版本对比/)
  assert.match(pkg, /--help/)
  assert.match(pkg, /示例必须拿来就能跑/)
  assert.match(pkg, /不写：平台或本包内部的源码文件路径/)
  const skill = read('SKILL.md')
  assert.ok(skill.includes('references/cloud-package.md'), 'SKILL.md must link cloud-package rules')
})
