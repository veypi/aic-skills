# 桌面档案（Profile）：组件定制、默认打开方式、主题与布局

> 面向不懂平台源码的 AI。Profile（档案）就是一份 JSON，用来定制桌面：**换哪些组件、往哪个组件的插槽里加什么、文件默认用什么打开、窗口怎么排布、主题色是什么**。
> 它只改「用户桌面上的定制」，不改平台代码，也不改技能包本身的 `manifest.json`。

## 1. 存在哪、怎么生效、配坏了怎么自救

- **正式档文件**：存在你的云空间 `/u/{uid}/.profile/<name>.json`，跟随账号跨设备同步。覆盖保存前平台会自动留一份 `.bak` 备份。
- **当前标签页的临时状态**：「本标签页当前选了哪一档」和「拖动窗口后还没保存的排布」只存在当前标签页会话里——刷新还在，关闭标签页即丢弃，**不会自动写进正式档**。
- **档名与选择规则**：选择值是档名字符串：
  - `"default"`：默认档（优先读用户自己的 `default`，没有就用平台默认）；
  - `"none"`：**只读平台默认档**（自救专用入口；不能 `save`/`apply`/`preview` 到它身上）；
  - 其它具名档：只允许字母、数字、`_`、`-`（≤64 字符）；`tmp_` 前缀和 `none` 是保留名，不能当自定义档名。
  - URL 一次性进入：在浏览器地址栏 URL 后加 `?profile=none` 打开一次即可进入只读默认档（进入后参数自动从地址栏摘掉，之后正常切换不会被它拽回去）。配坏了桌面先用它进来，再 `inspect` 看是哪条规则出错、或 `apply` 回正常档。
- 具名档文件不存在或内容损坏时，会自动回落到默认档（可用 `profile inspect` 里的 `fallback: true` 发现回落了）。
- **写盘与生效分开**：保存文件时保留你写的原样，**写盘不做语义过滤**；只有在加载到桌面时才逐条检查规则合不合法，不合法项放进 `inspect` 的 `rejected` 列表里（带具体原因），不会把整张桌面搞崩。
- 文档结构固定：`v: 1` + `registry` + 可选 `layout` + 可选 `theme`；**没有旧 `rules`、没有 `base`、没有 `components`**，也不支持直接塞一段静态 HTML 片段当 slot。

## 2. 档案 JSON 结构速览

```json
{
  "v": 1,
  "registry": {
    "openers": [
      {"match": {"extensions": ["docx"]}, "page": "office_studio:word"}
    ],
    "aliases": [
      {"match": "/ai/box.html", "url": "/fs/cloud/u/{uid}/box.html"}
    ],
    "slots": [
      {
        "component": "/ai/msg/tools/exec.html",
        "slot": "actions",
        "url": "/fs/cloud/u/{uid}/send_button.html",
        "mode": "append",
        "config": {"style": "primary"}
      }
    ]
  },
  "layout": {
    "v": 1,
    "tree": {"k": "leaf", "id": "w-1"},
    "activeId": "w-1",
    "maximizedId": null,
    "windows": []
  },
  "theme": {
    "tokens": {"--color-primary": "#4f46e5"},
    "css": "/fs/cloud/u/{uid}/theme.css"
  }
}
```

- `layout` 一般不用手写整棵树：在界面上摆好窗口后调用 `profile({action:'save', name})` 会自动把当前窗口排布存进档案。只写规则不改布局时，`layout` 留 `null`（或保持原档内容）。
- `layout.windows` 里的窗口记录常用字段：`{id, kind, position, url, name, minimized}`（路由窗口 `kind: "route"`，组件/dock 窗口见下文 §5）。`tree` 描述分屏树（叶子 `{"k":"leaf","id":"..."}`，分割 `{"k":"split","dir":"row"|"col","ratio":0.5,"a":...,"b":...}`）。
- Profile 不会复制或合并技能包 `manifest.json` 的内容。

## 3. 三选一组件定制规则

### 3.1 `aliases`：把某个平台组件整个换掉

| 字段 | 怎么填 |
| --- | --- |
| `match` | 要替换的原组件路径：以 `.html` 结尾 = 精确匹配这一个组件；不以 `.html` 结尾 = 按路径段前缀匹配一组组件 |
| `url` | 替换成的新组件 URL（必须是同源合法组件地址，见 §7）。精确 `match` 的 `url` 也要以 `.html` 结尾 |

- 新组件必须兼容原组件的对外接口（接收同样的 props、触发同样的事件、对外暴露的方法名字与行为一致）。**先用 `profile source` 读原组件源码确认接口**，写 wrapper 包装组件时也要把这些接口原样转发，不要只画个壳吞掉原功能。
- **互斥规则**：如果某条 alias **真正改变了某个组件的渲染指向**，挂在被替换组件内部的 slot 就不会再生效（会出现在 `rejected` 说明里）。想改落点用 alias，想在落点内部加减内容用 slot，不要对同一个组件同时混用。

### 3.2 `slots`：往已有组件的插槽里挂完整组件

| 字段 | 怎么填 |
| --- | --- |
| `component` | 宿主组件路径（同源 `/` 开头，如 `"/ai/chat/input.html"`） |
| `slot` | 插槽名（空串 `""` 表示默认插槽；名字从宿主源码的 `<vslot name="...">` 或 `profile inspect` 的 `availableSlots` 查） |
| `url` | **完整 HTML 组件 URL**（含 `<html>` 与 `<script setup>`；不要只给一段 HTML 片段） |
| `mode` | `override`（覆盖默认内容，省略时的默认值）/ `soft`（只有没有更高优先级内容时才显示）/ `append`（保留原内容，在后面追加） |
| `config` | 可选 JSON 对象（必须是对象，不能是数组/字符串），作为子组件收到的 `config` 属性传入 |

显示优先级：**`override` > 宿主原有显式内容 > `soft` > 默认内容**；`append` 不受抢占影响，多条 `append` 全部显示（按数组先后顺序排）。

**`config` 与 `vbind` 透传规则（最常踩坑）**：宿主插槽声明的 `vbind` 字段和你写的 `config` 会作为响应式 props 传给子组件，但 **vhtml 只给子组件已存在的顶层变量赋值**——所以子组件必须在 `<script setup>` 里**预先裸赋值声明** `config = {}` 和每一个要接收的 `vbind` 字段名，否则传进来的值会被丢掉。完整示例子组件：

```html
<!DOCTYPE html>
<html><body>
  <button type="button" @click="tap()">{{ label }}</button>
</body>
<script setup>
  config = {}              // 接收 slot 规则的 config
  session_id = ''          // 对应宿主 <vslot vbind="session_id, ..."> 里的 session_id
  label = 'Extra'
  tap = () => { label = config.prefix || 'Clicked' }
</script>
</html>
```

### 3.3 模块与组件 URL 边界（别写错 `@`）

- **`url` 指向用户云空间 `/fs/cloud/...` 的 HTML**：它相当于平台根模块的普通页面，直接像平台页面一样引用 `/ai/...`（**不要加 `@`**）。
- **`url` 指向技能包里的 `/skills/cloud/{skill_id}/...` HTML**：它是带包前缀的独立小模块——引用包内自己的资源用相对路径或包内路径；只有要跨回平台根目录组件时才写 `@/ai/...`（在普通 `/fs/cloud` 页面里写 `@` 是错的）。

## 4. `openers`：默认用什么打开资源（两种 `page` 写法严格区分！）

`openers` 决定「双击一个文件、点开一种链接时默认用哪个界面打开」。**包 `manifest` 和 Profile 里都有 `openers`，但格式不一样，最容易写混**：

| 对比项 | 包 `manifest.json` 的 `ui.openers` | Profile 的 `registry.openers` |
| --- | --- | --- |
| 作用 | 这个技能包附带的**默认**打开方式（所有装它的人默认享有） | **当前用户个人**的优先打开规则 |
| JSON 结构 | **对象（map）**：key 是包内本地规则 id（`^[a-z0-9][a-z0-9_-]{0,63}$`） | **数组**：数组顺序就是优先级，第一个命中的规则生效 |
| `page` 字段写什么 | **本包已登记的本地页面 id**（如 `"index"`、`"word"`，必须与 `ui.pages` 的 key 一致） | **完整目标 `"<skill_id>:<page_id>"`**（如 `"office_studio:word"`） |
| 优先级 | 默认表（排在个人规则之后） | **用户个人规则优先于所有包默认规则** |

包 `manifest.json` 写法示例：

```json
{
  "schema": 1,
  "ui": {
    "pages": {"index": {"desc": "阅读器主页"}},
    "openers": {
      "reader": {
        "page": "index",
        "name": "我的阅读器",
        "match": {"extensions": ["epub"]}
      }
    }
  }
}
```

Profile `registry.openers` 数组条目格式：`{"match": {...}, "page": "<skill_id>:<page_id>", "name"?: "显示名", "icon"?: "fa图标类名"}`。

- **`skill_id` 不要写包名猜**：自建/广场技能的 `skill_id` 是平台分配的 id（常见 32 位 hex，与包名无关），要用 `skills` 工具查到的真实 `skill_id`；内建官方包的 `skill_id` 才通常等于包名（如 `office_studio`、`browser`）。`page_id` 就是目标包 `manifest` `ui.pages` 里的页面 key（不带 `.html`）。
- **`match` 三个维度**（至少写一维；值不能为空字符串或 `"*"`）：
  - `schemes`：协议名小写，如 `["http", "https"]`；
  - `extensions`：扩展名（写 `"docx"` 或 `".docx"` 都可以，保存生效时会自动去掉点并转小写；里面不能含 `/`、`?`、`#`）；
  - `prefixes`：路径前缀（必须以单个 `/` 开头，不能含 `?`、`#`、`..` 段）。
- 匹配与保底结果：外链 `http(s)://` 按 `schemes` 找 → 无命中用外部链接窗口打开；`/fs/...` 文件按 `extensions`/`prefixes` 找 → 无命中用内置文件预览（带 `editor=1` 时用内置编辑器）。文件夹直接进文件浏览，不查 openers。内置预览/编辑器不是 opener，不会出现在 `profile inspect` 的候选表里。
- 改完规则后用 `profile inspect` 的 `openers` 相关返回核对目标是否命中（无效目标会在 `inspect` 里标明原因）。

## 5. 桌面边缘工具栏（自定义 dock）

想让一个组件出现在桌面边缘栏上，有两种方式：

1. **优先方式**：查目标容器有没有现成插槽（`profile inspect` 的 `availableSlots`，或 `source` 读源码看 `<vslot>`），用 `slots` 规则挂进去——最稳，跟随桌面布局走。
2. **直接声明 dock 窗口**：在 `layout.windows` 里加一条组件窗口记录，例如：

```json
{"id": "my-side-dock", "kind": "component", "position": "dock", "url": "/fs/cloud/u/{uid}/my_dock.html", "name": "我的工具栏", "minimized": false, "edge": "right"}
```

- **三类边缘车道，每类只取第一个有效声明**：
  - 主 dock（`edge` 写 `auto`、`left` 或 `top`）；
  - 右侧 dock（`edge` 写 `"right"`）；
  - 底部 dock（`edge` 写 `"bottom"`）。
  - 如果你在 `right` 位置写了两条不同组件，只会生效第一条。**想在右侧放好几个小工具，请在 `my_dock.html` 一个组件内部自己组合排列**，而不是堆多条 dock 窗口记录。
- `right` 宽度和 `bottom` 高度可由用户在边框拖拽调整；未声明平台默认 dock 的用户自定义档不会自动补回平台默认 dock。

## 6. `theme`：改主题色与附加样式表

`theme` 是可选字段，不写表示不覆盖主题：

| 字段 | 规则 |
| --- | --- |
| `tokens` | CSS 变量键值对，例如 `{"--color-primary": "#4f46e5"}`。**优先改 `--color-*` 这组平台变量**（官方控件的内部颜色变量本来就由它派生，改一个两端同时生效）。变量值不能包含 `url(`、`;`、`<`、`>` |
| `css` | 一个额外的 `.css` 文件路径：必须是同源的 `/fs/cloud/...` 或 `/skills/cloud/...` 下的 `.css` 文件，单文件不超过 1 MiB |

- 写法不合规的 token 或被丢弃的 `css` 会在 `profile preview` 返回的 `errors` 与 `profile inspect` 的 `rejected` 中列出原因。
- 如果 `css` 文件暂时下载失败，会记一条 `rejected` 错误，但已生效的 `tokens` 颜色不会因此被清空。

## 7. 目标 URL 允许范围与红线

- `alias.url` / `slot.url` 必须是同源 `/` 开头路径，且落在这些合法位置之一：平台组件（以 `/ai/`、`/os/`、`/page/`、`/layout/`、`/shared/`、`/widgets/`、`/assets/` 开头）、`/fs/cloud/...` 文件、`/skills/cloud/...` 组件。
- `slot.component` 也必须是同源 `/` 开头的路径（不能以 `//` 开头）。
- 一律禁止：带 `..` 的路径段、外部域名、`//` 协议相对地址。
- **不设保留路径黑名单**：你想换哪个平台组件都可以换（换坏了用 `?profile=none` 只读默认档进去恢复即可）。

## 8. AI 怎么改 Profile：预览优先，确认落盘（推荐流程）

所有 `profile(...)` 调用都属于**页面全局指令**：AI 要在目标页面所在的 Host 上通过 **`ui`** 执行（内层脚本直接写 `profile({...})`，不要在 `exec[webjs]` 顶层裸写 `profile`）。

### 流程 A：内存预览 → 满意后写入（推荐，不污染正式档）

1. **`inspect`**：先看当前生效状态、`availableSlots`（有哪些槽可用）、当前规则与 `rejected`。
2. **`source`**：传 `url`（如 `"/ai/msg/tools/exec.html"`）读宿主组件原始源码（最大 256 KiB），确认插槽名字、`vbind` 字段名或原组件的 props/events/方法。**先读源码再写组件，别凭猜**。
3. **`preview`**：在内存里试效果并立刻热显示，**不写正式档文件**。
   - 参数：`rules`（对象，含 `openers`/`aliases`/`slots` 数组）、可选 `theme`、可选 `replace`（布尔，默认 `false`）。
   - **重要行为规则**：
     - 默认 `replace: false` 时：只会把 `rules.aliases` 追加到现有 aliases 后面、把 `rules.slots` 追加到现有 slots 后面；**`rules.openers` 默认合并模式不会生效**（保留原 openers）；传了 `theme`（非 `undefined`）就用新 theme，没传保持原 theme。
     - 所以要预览或替换 `openers` 时，**必须传 `replace: true`**，并且把 `rules` 写成**完整的一份 registry**（例如 `{openers: [你想要的完整有序列表], aliases: [...现有或新增...], slots: [...现有或新增...]}`）。可以先 `inspect` 拿到现有 `saved.registry`，在代码里改好数组再整份传进去预览。
   - 第一次进入预览会话时会弹出确认询问给用户，用户同意后才生效（取消返回 `{preview: false, cancelled: true}`）。
4. **检查效果**：再调 `profile({action:'inspect'})`，重点看：
   - `rejected`（规则被剔除的原因列表）、`runtimeErrors`（组件挂载/运行报错）；
   - `effectiveSlots`（含预览中的 slot 规则）里每条规则对应的 `hit`（是否命中挂载）与 `lastError`；`aliases`/`effective` 状态。
5. **二选一收尾**：
   - 不满意 → `preview_clear`（销毁预览组件，恢复正式档的组件与主题，不留残余样式或 DOM）。
   - 满意 → **`write`**：请求用户确认后，把当前预览合并出来的 `registry` 与预览 `theme` **一次性写入当前正式档**（保留现有 `layout` 布局不动），并同步到当前运行时。
   - **中途变化保护**：如果确认弹窗还没点时用户切了档、又发了一次新预览或清了预览，这次调用会放弃并返回 `{written: false, stale: true}`（预览未生效时返回 `{preview: false, stale: true}`）——**不会抛错也不会写错档**，重新 `preview` → `write` 一次即可。

### 流程 B：直接改 JSON 正式档再切换（适合批量生成或离线写好档案）

1. 用 `fs` 工具把完整 JSON 写入 `/u/{uid}/.profile/<name>.json`（`_host` 为 `cloud`，路径用 `/u/{uid}/.profile/<name>.json`）。
2. 通过 `ui` 在内层调用 `profile({action: 'apply', name: '<name>'})` 热切过去（`apply`/`revert` 是热生效，复用未变化的窗口，不默认整页刷新）。
3. 再调 `profile({action: 'inspect'})` 核对 `rejected` 为空、想要的规则已在 `effective` 中。

### `profile` 的 9 个 `action` 参数速查

| `action` | 需要的额外字段 | 作用与返回要点 |
| --- | --- | --- |
| `list` | 无 | 返回 `{profiles: [...]}` 正式档列表 |
| `save` | `name`（必填，不能是 `none`） | 把当前窗口布局保存为正式档：新档复制当前 registry/theme，已有档保留原 registry/theme 只换布局；返回 `{saved: true, ...}` |
| `apply` | `name`（必填，不能是 `none`） | 热切换到指定具名档（丢弃未保存的临时布局副本） |
| `revert` | 无 | 放弃临时布局副本，热恢复底档 |
| `inspect` | 无 | 返回 `saved`/`effective`/`rejected`/`slots`/`effectiveSlots`/`availableSlots`/`theme`/`previewing`/`fallback` 等完整状态 |
| `source` | `url`（必填） | 读合法组件源码（最大 256 KiB） |
| `preview` | 可选 `rules`、`theme`、`replace` | 内存预览；返回 `{preview: true, effectiveCount, errors}`（被取消/过期返回 `preview: false` 附原因） |
| `preview_clear` | 无 | 清除预览，恢复正式档组件与主题 |
| `write` | 无 | 确认后把当前预览的 registry+theme 一次写进当前正式档 |

**可直接复制的 AI 调用示例（`exec` 工具，`_host` 填浏览器行 id 或 `ref`）**：

```js
// exec[webjs]：外层 script
const inspect = JSON.parse(await ui(0, `return await profile({action: 'inspect'})`))
if (!inspect || inspect.rejected?.length) return {inspect}

// 先预览一条 append slot（子组件文件已由 fs 工具写好）
const p = await ui(0, `return await profile({
  action: 'preview',
  rules: {slots: [{component: '/ai/msg/tools/exec.html', slot: 'actions', url: '/fs/cloud/u/${AIC_USERID}/send_button.html', mode: 'append', config: {style: 'primary'}}]}
})`)
return {inspectBefore: inspect, preview: JSON.parse(p)}
// 满意后另一步再执行：return JSON.parse(await ui(0, "return await profile({action: 'write'})"))
// 不满意回滚：return JSON.parse(await ui(0, "return await profile({action: 'preview_clear'})"))
```

## 9. 验收与常见坑

**验收标准**：
- JSON 结构只含 `v`/`registry`（`openers`/`aliases`/`slots`）/可选 `layout`/可选 `theme`；没有旧 `rules`、`base`、`components`。
- 用 `profile inspect` 验收：`rejected` 无意外条目，`effectiveSlots` 里想用的规则有命中且无 `lastError`，`runtimeErrors` 无报错。
- `openers` 生效顺序 = Profile 用户有序数组优先，再包默认表；拖动窗口后 `save` 固化、刷新重开仍在。
- `preview` 期间正式档文件未变；`preview_clear` 后界面无残留组件或样式；`write` 后重读文件与运行时一致。

**常见坑速查**：
1. `registry.openers` 的 `page` 写成 `"my_skill:index"` 猜包名 → 自建技能要用真实 `skill_id`（查 `skills` 工具或 `host_list` 无关，从 `skills` 结果里取）。
2. 用 `preview` 改 openers 没传 `replace: true` → 看起来「预览没反应」，改成 `replace: true` 并传完整 registry。
3. slot 子组件没写 `<!DOCTYPE html>` 完整 HTML、或者没预声明 `config = {}` → 要么不挂载，要么拿不到配置值。
4. `openers` 里写 `match: {extensions: ["*"]}` 想通配所有文件 → 非法（不能写 `"*"`），要写具体扩展名列表。
5. 直接照抄示例把 `${uid}` 留在正式 JSON 里 → 生成档案时要把 `{uid}` / `${uid}` 替换成真实用户 id（可用 `$auth.user.id` 或 `fs` 云端根路径确认 uid）。
