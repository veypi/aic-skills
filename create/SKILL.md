---
name: create
version: 1.0.24
nickname: create 技能包
description: 创建或修改 AIC 扩展时使用——把需求拆成云端技能包与数据、界面组件与页面指令、桌面 Profile（档案/主题/打开方式）和设备命令/批处理脚本，按统一 Host 模型选执行目标与调用方式；平台自身代码开发或纯对话即可完成的不使用。
keywords: [create, 扩展, 技能包, 界面, Profile, 档案, 规则, 设备, Host, 命令, 服务, 模板, API, 批处理]
icon: fa-solid fa-layer-group
---

# create 技能包

把一句需求（例如「做一个记读书笔记的应用」）落成 AIC 的扩展产物。产物只落在三个位置，按职责选，不为凑齐而多加：

| 落点 | 负责什么 | 产物 | 在哪运行/生效 | 细读分篇 |
| --- | --- | --- | --- | --- |
| ☁️ 云端 | 技能说明书、数据表与接口、跨设备共享的文件 | `SKILL.md`、`manifest.json`、`tables/`、`api/`、`/fs/cloud` 文件 | 平台云端；浏览器、各设备都能访问 | `references/cloud-package.md`、`references/cloud-data.md` |
| 🖥️ 界面 | 用户看得见点得到的页面、组件与桌面外观/规则 | 包内 `ui/*.html`、`pageDesc` 页面指令、Profile 档案 | 浏览器页面（含原生壳的工作区页面） | `references/ui-component.md`、`references/ui-storage.md`、`references/ui-profile.md` |
| ⌨️ Host（设备） | 本机命令、脚本、常驻服务与批处理 | 包内 `src/` 源码、`host` 服务声明、`scripts/` 附件 | 某台具体 Host（电脑、Linux 服务器、手机、浏览器、嵌入式板子） | `references/device-cli.md` |

## 0. 统一 Host 模型：先认目标，再写 `exec` / `fs`

平台里**执行目标只有 `cloud` 和 Host**（没有单独的 `page` 目标）：

- **纯 Web 浏览器也是一台 Host**：在 `host_list` 里 `type` 为 `web`、`caps` 含 `exec[webjs]` 与 `ui`，`id` 形如 `web_<32位hex>`（`ref` 为 `wxxxx` 短名）。它有自己的本地存储（页面里用 `$fs` 的树路径 `/<web_host_id>/...` 访问；需要拿本地根前缀时用 `$fs.localBase()`），也能执行 `webjs` 脚本与页面控制。
- **物理电脑/服务器**通常是 `exec[vsh]`；**iOS/鸿蒙手机**是 `exec[js]`（声明了 `ui` 桥的手机也能 `ui`/`tabs`）；**ESP32 等嵌入式**是 `exec[cmd]`，能力最少。
- `host_list` 的 `caps` 列速读：
  - `exec[vsh]`：跑 shell/vsh 脚本（管道、多行、`curl` 内建、`commands`、`bg`、`grant` 等）；
  - `exec[js]`：跑手机端异步 JS（`phone.*` 手机能力；**没有 shell、管道、`fetch`、DOM**；读写文件用 `fs` 工具）；
  - `exec[webjs]`：跑浏览器异步 JS（**只有 `ui(tab_id, script)`、`tabs()`、同源 `fetch` 与身份常量**，**没有裸 `open()`/`win()`/`commands()`**）；
  - `exec[cmd]`：只跑**单行命令**（`commands` 查清单、`<cmd> --help` 看参数；无管道、无 `fs`、无 `ui`）。
  - `ui`：支持 `tabs` / `ui` 界面控制；`fs`：支持文件工具（没有 `fs` 标记的 Host 调 `fs` 会失败）。

### 用 `ui` 和 `tabs` 操作页面（最重要）

所有打开窗口、调页面 `pageDesc` 指令、调 Profile、聚光标注，都统一经 **`ui` 指令**（目标 Host 的 `caps` 必须含 `ui`）：

| 写法 | 在哪用 | 返回 |
| --- | --- | --- |
| `await ui(tab_id, script)` | `exec[js]` / `exec[webjs]` 的脚本里 | **字符串正文**：内层 `return` 的对象会被 JSON 序列化成字符串（需要对象时外层 `JSON.parse`） |
| `ui --tab_id N --script '...'` 或 `ui --tab_id N --script -` | `exec[vsh]` 脚本里（`--script -` 从 `stdin` 读代码，最省转义） | 标准输出为内层执行结果 |
| `await tabs()`（或 `tab_id=0`） | 查询全部 tab：`[{tab_id,title,url,active,windows}]` | 数组（**注意**：`tabs(0)` 也是全部 tab，不是 tab 0 的窗口） |
| `await tabs(N)`（`N > 0`）/ `tabs --tab_id N` | 只查第 N 个 tab 的窗口数组 `[{id,title,url,mode,minimized}]` | 数组；tab 不存在报 `not_found` |

**内层 `script`（在目标 tab 本地执行）** 才能直接用：
- `await commands()` → 指令清单 `[{name, desc, help, call}]`（窗口业务指令的 `name` 是 `"<win_id>.<指令名>"`，如 `"wm5b9.todo_add"`）；
- `win(win_id).<指令名>(data)` 调窗口业务指令。**`command` 只是占位说明，绝不能照抄 `win(id).command(...)`**——把 `<指令名>` 换成 `commands()` 查到的真实指令名；
- 本页全局指令：`open({url})`（返回 `{win_id}` 等窗口信息）、`close({id})`、`reload({id?})`、`highlight({...})`、`click({...})`、`profile({...})` 等；
- 窗口列表：内层 `tabs()` 汇总 `(await tabs()).flatMap(t => t.windows || [])`，按 `title`/`url` 找窗口拿 `id` 给 `win(id)`；单 tab 窗口列表用 `tabs(N)`（`N>0`）。

**可直接复制的完整例子（`exec` 工具，`_host` 填 `host_list` 中浏览器行的 `ref` 或 `id`）**：

```js
// 外层 script（exec[webjs]，_host 如 "w52ba"）：外层只有 ui / tabs / fetch
const raw = await ui(0, `
  const opened = await open({url: '/skills/cloud/{skill_id}'})
  return {win_id: opened.win_id, names: (await commands()).map(c => c.name)}
`)
return JSON.parse(raw)   // ui 返回字符串，JSON.parse 得到对象 {win_id, names}
```

```sh
# 外层 exec[vsh]（例如 _host="0012"，Host 声明了 ui 能力）：脚本走 stdin 免转义
ui --tab_id 1 --script -   # stdin 填：const o = await open({url: '/settings'}); return o.win_id
```

- `tab_id` 在页面刷新后保持不变（`0` 表示当前活跃/默认 tab；仅 `tabs`/`ui` 使用 `tab_id`，`fs` 和脚本内裸写没有 `tab_id` 变量）。
- `vsh` 脚本内建 `curl` 只对 `/skills/cloud/{skill_id}/api/...` 自动注入身份；调平台管理接口（如 `/api/skills`）请用浏览器 `exec[webjs]` 的同源 `fetch`（自动带登录 cookie）。详见 `references/cloud-data.md`。

## 1. 六步流程

### ① 拆需求 → 三处各要什么

先写一行清单：`云端：… / 界面：… / Host：…`。写不出来的那一处就不做（最小交付）。

- 关掉浏览器还要保留、要跨设备共享 → **云端**（或用户选择的 `/fs` 云空间位置）。
- 用户看得见、点得到 → **界面**；只是让 AI 在对话里做 → **直接对话完成**，不必造界面。
- 要动用户某台电脑/手机的系统或命令 → **Host**；定时执行 → 用平台任务/会话定时能力，不自造守护进程。

### ② 选内容物与落位

| 需求 | 内容物 | 放哪 | 读分篇 |
| --- | --- | --- | --- |
| 一个界面 | 完整 HTML 页面 `ui/<id>.html` | 技能包 `ui/` 或用户 `/fs/cloud` 文件 | `references/ui-component.md` |
| 文档/项目编辑器 | HTML + `$fs` 读写 + `ui.openers` | 用户选定的 `/fs` 位置 | `references/ui-storage.md` |
| 可查询/共享的结构化数据 | `tables/*.json` + `api/*.sqlx` | 技能包 | `references/cloud-data.md` |
| 可发布/分发的能力包 | `SKILL.md`（+ 可选上列内容） | 技能包注册表行 + 包目录 | `references/cloud-package.md`、`references/publishing.md` |
| 换组件/填插槽/改默认打开/改主题/调布局 | typed Profile JSON | `/u/{uid}/.profile/<name>.json` | `references/ui-profile.md` |
| 设备多一条命令或常驻服务 | `host` 声明 + `src/` 源码 | 技能包 `host` 段 + 设备安装目录 | `references/device-cli.md` |
| 批量处理并回写云端 | 普通脚本 + `api/*.sqlx` | 包内 `scripts/` + `api/` | `references/device-cli.md` |

### ③ 动手前读对应分篇

只读你要动的那几处分篇。写或改任何 HTML 前先加载 `vhtml` 手册，本分篇不替代框架语法手册。
共用服务（`$fs`、`$host`、`$client`、`$auth`、`$ai`、`$os` 等）用法看 `references/materials.md`；三端职责划分不清楚看 `references/model.md`。

### ④ 建容器（需要技能包时才做）

私有包目录默认只读，顺序必须是：**建行 → 授权 → 写文件**。

1. **建行**：在浏览器 `exec[webjs]` Host 上用 `exec` 执行（`_host` 填该浏览器的 `ref` 或 `id`，顶层就有 `fetch`）：

```js
const res = await fetch('/api/skills', {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  body: JSON.stringify({name: 'example'}),
})
if (!res.ok) throw new Error('create skill failed: HTTP ' + res.status)
return await res.json()   // 得到 {skill_id, url_prefix}
```

2. **授权**：`grant fs /skills/{skill_id}`（在 `_host="cloud"` 的 `exec[vsh]` 或云端授权上下文执行；按平台审批提示处理）。
3. **写文件**：用 `fs` 工具（`_host` = `cloud`）写 `/skills/{skill_id}/...`——**fs 路径是 `/skills/{id}`，浏览器页面/HTTP URL 是 `/skills/cloud/{id}`**，两段绝不混写。
4. **写包根 `manifest.json`**：`schema: 1`；页面清单写 `ui.pages`（`"index"` 对应 `ui/index.html`），默认打开方式写 `ui.openers`（map 结构，见下），设备命令写 `host`。可复制 `templates/skill/manifest.json`。没有 `ui.pages` 的包不会出现在技能子页面入口。

### ⑤ 按各落点的协议实现

- **云端**：页面内调包 API 用 `$fetch('api/xxx')`（自动补包前缀）；设备/vsh 脚本用内建 `curl {url_prefix}/api/xxx`；多行 JSONL 批处理写一个脚本跑完，不让 AI 逐条发请求。
- **界面**：写**完整 HTML 文档**（片段不挂载）；同步登记包根 `manifest.json` 的 `ui.pages`；样式用平台设计 token（不写死 `#fff` 等色值）、窗口宽度用 `@container`（不是 `@media`）；要 AI 操作界面就在 `<script setup>` 声明 `pageDesc.commands`。纯外观控件（按钮/输入框/卡片）用原生 HTML + scoped CSS 或 `v-*` 组件均可；`$message`、`<widgets-host-connector>` 等公共组件直接用。
  - 带多页或复杂交互的 UI 技能包先过可视确认门：先在**目标包内**写 `references/design.md`（页面主角、主动作、跳转与数据契约）→ 写真实包内静态 mock 与全部计划路由占位（占位页带 `<a href="/">返回首页</a>` 且已登记 `ui.pages`）→ 打开实际页面给用户确认 → 再接 API 与设备执行。一次确认一个代表页。单个简单页面或小改动不走重流程。
- **Profile**：改组件替换/插槽/默认打开应用/主题时**优先内存预览再确认写入**（`source` → `preview` → `inspect` → `write`），不要先覆盖正式档试错。规则写法见 `references/ui-profile.md`。
- **Host**：一次性或批处理用普通脚本 + 内建 `curl`；只有跨调用保持状态才做常驻服务。标量参数用同名 flag，长文本与复杂对象走 stdin（`--input -` 或 `--flag -`）。**只入库源码**，二进制与构建产物不进包。

### ⑥ 验收

按 §4 清单逐条实测。没验证不算完成；改完代码在云端/设备 `vsh` 上跑内建命令 `vhtml check ui` 与 `vhtml i18n scan -ui ui`（内建命令无需本地装 Node；只读审计加 `--dry-run`）。

## 2. 红线

1. **执行目标与路径形态固定**：`exec`/`fs` 的执行目标只有 `cloud` 或真实 Host id/ref；`$fs` 树路径首段为 `cloud` 或真实 `host_id`。包内 `SKILL.md` 写法必须遵守 `references/cloud-package.md` §3.1：只写使用手册、只写最新现状、不写源码原理与新旧版本对比。
2. **区分 `ui` 内外层作用域**：外层 `exec[webjs]` 没有裸 `open`/`win`/`commands`，必须包在 `ui(tab_id, script)` 里；内层调窗口指令写 `win(id).<指令名>(data)`，不把 `command` 当固定方法名。
3. **`openers` 两种写法别混**：包 `manifest.json` 的 `ui.openers` 是**对象表**、`page` 写**本地页面 id**（如 `"index"`）；Profile `registry.openers` 是**数组**、`page` 写 **`<skill_id>:<page_id>`**（自建技能 `skill_id` 通常是 32 位 hex，不是包名）。规则见 `references/ui-profile.md`。
4. **alias/slot 目标 URL 合法且模块边界正确**：目标是平台组件或 `/fs/cloud` 或 `/skills/cloud/{id}` 组件，禁 `..`、外域与协议相对地址。用户 `/fs/cloud` 组件属 AIC 根模块（引用平台组件直接写 `/ai/...`）；`/skills/cloud/{id}` 组件是独立小模块（跨回平台根组件才写 `@/ai/...`）。**不设保留路径黑名单**，配错用一次性入口 `?profile=none` 进只读默认档恢复。
5. **slot 挂完整组件且预声明字段**：不支持静态 HTML 片段；带 `config`/`vbind` 时子组件必须在 `<script setup>` 预声明同名变量（如 `config = {}`）。
6. **UI 不自建文件体系**：用户产物必须经 `$fs` 读写真实路径；禁止直写 OPFS/IndexedDB 当文档库、用项目名代替路径，或在应用内重做目录扫描与文件管理器。一次性给外部软件用的成品（STL/MP4 等）可直接浏览器下载。
7. **只入库源码**：二进制、zip、构建产物、密钥、用户数据不进包目录；设备服务里不写 `cwd`/`env`/`no_sandbox`（写了会被拒绝）。
8. **不硬编码平台地址与技能 id**：用相对 API、`url_prefix` 或运行时 `skill_id`；普通 `fetch` 与模板资源交给运行时补前缀，不手拼 `$mod.scoped`。
9. **数据门禁在服务端**：可见性、`@role` 文件名门禁与 `{{ctx.user_id}}` 过滤各管一件事；前端 `skill_role` 只用于显示显隐，不当安全防线。
10. **不自造设备选择器与通知**：设备下拉/在线状态用 `<widgets-host-connector>` 与 `$host`，不自造设备选择；通知统一 `$message`，不自造 toast；正常打开、新建和切换不弹成功提示；对话可完成的主任务不另造工作台、项目机制或私有格式。

## 3. 平台动作速查

下表「内层 `ui` 写法」指放进 `ui(tab_id, script)` 的 `script` 字符串里执行（或直接传给 vsh `ui --script`）。

| 动作 | 怎么调 |
| --- | --- |
| 查可用 Host 与能力 | `list_hosts` 看 `status`、`ref`、`caps`（`exec[...]`、`ui`、`fs`） |
| 调技能数据 API | 页面内 `$fetch('api/todos')`；浏览器 `exec[webjs]` 顶层 `fetch('{url_prefix}/api/todos')` 并检查 `res.ok`；`exec[vsh]` 用 `curl '{url_prefix}/api/todos'` |
| 调平台管理接口（建包等） | 浏览器 `exec[webjs]` 顶层 `fetch('/api/...')`（同源 cookie 身份；不要走 `vsh` 内建 `curl` 指望注入身份） |
| 建包 / 授权 / 写包 | 见 §1 ④；写文件用 `fs` 工具 `_host="cloud"`、路径 `/skills/{id}/...` |
| 查 tab 与窗口 | `tabs()` 列全部 tab（带各 tab `windows`）；`tabs(N)`（`N>0`）列第 N 个 tab 的窗口；`vsh` 用 `tabs` / `tabs --tab_id N` |
| 开/关/刷新窗口 | 内层 `ui` 写法：`await open({url: '/settings'})`（返回 `win_id`）、`close({id})`、`reload({id: win_id})` |
| 调页面业务指令 | 内层 `ui` 写法：`const opened = await open({url: '/skills/cloud/{skill_id}'})`，再 `await win(opened.win_id).<指令名>({...})`；先 `await commands()` 发现 |
| 聚光标注 / 模拟点击 | 内层 `ui` 写法：`highlight({win_id, selector, desc})` 或 `highlight({win_id, clear: true})`；`click({win_id, selector})`（省略 `win_id` 标全文档） |
| 操作桌面 Profile | 内层 `ui` 写法：`profile({action: 'inspect'})`、`profile({action: 'preview', rules, theme})`、`profile({action: 'write'})` 等，见 `references/ui-profile.md` |
| 调设备命令 | `exec[vsh]`：`<alias>` 列工具、`<alias> <tool> --help` 看参数、`<alias> <tool> --flag 值 --json` 调用；`exec[cmd]` 同样单行调用但不支持多行/管道；`exec[js]` 手机用 `phone.*` |
| 页面内调 Host 命令/文件/UI | 用 `$host.openTools(hostId)` 的 `execCall` / `openStream`（见 `references/device-cli.md`），或 `$host.exec` / `$host.ui`（底层客户端 Host 自动选本地直执或 WebRTC，页面完全无感）；文件统一用 `$fs` |

## 4. 验收清单

- **界面**：能打开且资源无 404；`vhtml check ui` 与 `vhtml i18n scan -ui ui`（`--dry-run` 先核对）通过；亮暗主题可读；用 `ui` 实际调用过声明的页面指令并拿到正确结果；中英文可见文案完整；路由参数初始化放在 `<script active>`（每次激活重读 `$router.params`/`query`）；通知用 `$message`；设计占位页全部在 `ui.pages` 且能返回首页。
- **文件型 UI**：无文档时有打开/新建/最近记录首页；文件能存到用户选择的 `/fs` 位置；项目内部资源用相对路径；移动或跨端复制后仍能打开。
- **数据**：接口通；换账号看不到别人的私有数据；`@role` 未授权者拿到 403；有批处理时在 `exec[vsh]` 上实测批量写入、一条失败即停、一次读回校验。
- **Profile**：`profile inspect` 里规则出现在 `effectiveRegistry` 且无意外 `rejected`；预览后 `preview_clear` 无残留；`write` 后正式档与运行时一致；改完别名/插槽目标后确认页面可正常交互。
- **包与 Host**：`SKILL.md` 的引用文件都存在；包内无二进制/密钥/用户数据；设备服务能 `commands install <skill_id>` 并完成一次真实工具调用（如 `mytool ping --json`）。

## 5. 分篇索引

| 分篇 | 讲什么 | 什么时候读 |
| --- | --- | --- |
| `references/model.md` | 三处职责与统一 Host 分工、怎么判断一件事归哪 | 需求拆分拿不准时 |
| `references/materials.md` | 页面共享服务（`$fs`、`$host`、`$client`、`$os`、`$ai` 等）用法与参数 | 写页面前查共享能力 |
| `references/cloud-package.md` | 技能包文件结构、`manifest.json`、建包写包与寻址 | 建包或加页面/接口文件时 |
| `references/cloud-data.md` | `tables`、`api/*.sqlx` 模板参数、角色门禁与批量调用 | 加数据表与云端接口时 |
| `references/ui-component.md` | vhtml 技能页面写法、`pageDesc` 页面指令、`$t` 双语与组件规范 | 写或改任何页面时 |
| `references/ui-storage.md` | 文件型/项目型存档的 `$fs` 契约、opener 与打开/保存流程 | 做编辑器、工作台时 |
| `references/ui-profile.md` | 新 Profile：openers、aliases、完整组件 slots、dock、theme 与预览写入流程 | 定制桌面或组件时 |
| `references/device-cli.md` | Host 方言、`manifest` 服务声明、构建安装、命令参数与 `openStream` 服务流 | 做设备脚本、命令或服务时 |
| `references/publishing.md` | 私有包 git 工作流、选 tag 发版（`{source, tag}`）、tag 消耗与重发规则 | 提交私有包改动、打 tag 或发布前 |
