---
name: create
version: 1.0.23
nickname: create 技能包
description: 创建或修改 AIC 扩展时使用——把需求拆成云端/界面/设备改动，覆盖技能包与数据、vhtml UI 与页面指令、Host/Pod 批量脚本、typed Profile、设备命令/服务及验收；平台自身代码开发或纯对话即可完成的任务不使用。
keywords: [create, 扩展, 技能包, 界面, 档案, 规则, 设备, 命令, 服务, 模板, API, 批处理, 批量上传]
icon: fa-solid fa-layer-group
---

# create 技能包

把一句人话需求（「我想做一个能记录读书笔记的应用」）变成**具体要写的文件**。
AIC 的扩展落在三个端上，每端有自己的持久化机制和交互协议——**按端选内容物，别自造形态**。

## 0. 三端速查

| 端 | 负责 | 持久化 | 交互协议 | 能加的东西 | 分篇 |
|---|---|---|---|---|---|
| ☁️ 云端 | 存储与服务 | UFS 文件 + 每个包自己的数据表 | HTTP API（Page/Host/Pod 可调，身份自动注入） | 技能包（说明书/接口/表）、用户空间文件 | `references/cloud-package.md` `references/cloud-data.md` |
| 🖥️ 界面 | 交互与呈现 | 用户产物统一经 `$fs` 读写；本地存储只保留界面偏好与最近记录 | 页面指令（AI 可直接操作页面）+ 页面内事件 | 界面（.html 页面或组件）、typed Profile | `references/ui-component.md` `references/ui-storage.md` `references/ui-profile.md` |
| ⌨️ 设备 | 执行 | 设备本机配置与状态（`~/.aic`、服务配置），内容从云端取 | 命令行与服务命令；内建 curl 可循环调用技能 API | 脚本、原生命令、常驻服务 | `references/device-cli.md` |

**应用型需求常横跨多端**（"带数据的应用" = 云端包 ＋ 界面页 ＋ 可选设备命令），但每端都必须有独立职责。不要为凑齐三端而增加界面、数据表或设备服务。

## 1. 六步流程

### ① 拆需求 → 三端各要什么

先写一行清单并在回复里写出来：`云端：… / 界面：… / 设备：…`。
写不出来的那端 = 不做（最小交付）。判断归属：

- 关掉浏览器还在的 → **云端**
- 用户看得见、点得到的 → **界面**
- 要动用户自己电脑/手机的 → **设备**
- 定时/周期执行 → **云端**（平台的任务调度）
- 对话框已经能完成主任务 → UI 只做展示、输入或快捷交接；不另造工作台、项目档案、备注或选择回写流程

### ② 选内容物与落位

| 需求长什么样 | 内容物 | 放哪 | 生效 | 读 |
|---|---|---|---|---|
| 一个界面 | `.html` | 技能包 `ui/` / 用户云空间 / 页面本地 | 装载 | `references/ui-component.md` |
| 文档/项目编辑器 | `.html` + `$fs` + 自定义存档格式与 opener | 用户选择的 `/fs` 位置 | 打开即读写 | `references/ui-storage.md` `references/cloud-package.md` |
| 能查数据 | 表 + `api/*.sqlx` | 技能包 | 装载 | `references/cloud-data.md` |
| 一个能发布的能力包 | `SKILL.md`（+ 上面两种） | 技能包 | 装载 → 审核发布 | `references/cloud-package.md` `references/publishing.md` |
| 换桌面（换组件/填插槽/排窗口） | typed Profile 文档 | 用户云空间 `.profile/<name>.json` | aliases/slots/layout→热切换；局部修改先 preview | `references/ui-profile.md` |
| 设备上多一条命令 | 程序源码 / 脚本 / 服务声明 | 设备本地 | 用户安装 | `references/device-cli.md` |
| 设备批处理 / 批量写入云端 | 普通脚本 + `api/*.sqlx` | 包内 `scripts/` + `api/` | 用户运行脚本 | `references/device-cli.md` `references/cloud-data.md` |

### ③ 动手前读对应分篇

**只读你要动的那几端**。字段名、约束、寻址方式都在分篇里，照抄比猜准。
写或改任何 HTML 前，必须先用 skills 工具加载 `vhtml` 手册；本分篇只补充技能包契约，不能替代框架手册。
需要向用户解释方案、或判断归属拿不准时，读 `references/model.md`。

### ④ 建容器（需要包时才做）

私有包目录默认只读。建行、授权、写文件是三件事，顺序不能反：

1. 建行：`exec _host=page` 的 `script` 是 async JavaScript 函数体，执行
   `const res = await fetch('/api/skills', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({name: 'example'})}); if (!res.ok) throw new Error('HTTP ' + res.status); return await res.json()`
   → 返回 `skill_id` 与 `url_prefix`，并落一份 SKILL.md 骨架
2. 授权：`grant fs /skills/{skill_id}`
3. 写文件：fs 工具写 `/skills/{skill_id}/...`（fs 路径，与页面 URL 不同段）
4. 写包根 `manifest.json`（schema 1）：页面清单进 `ui.pages`（页面 id → 包内
   `ui/<id>.html`）；打开规则进 `ui.openers`；设备命令进
   `host`。可复制 `templates/skill/manifest.json`。**没有 `ui.pages` 的包不出 UI 徽标、
   不进 launcher 子页面树**；frontmatter 不承担这些声明。

### ⑤ 按该端的协议实现

**带多页或复杂交互的 UI 技能包先过可视确认门**：先在**目标包内**写 `references/design.md`（页面主角、主动作、跳转与数据契约）→ 真实包内静态 mock 与全部路由占位 → 打开实际页面给用户确认 → 再接 API、AI 与设备执行。一次确认一个代表页，不在用户看到页面前铺完整后端。单个简单页面或明确小改动不走这套重流程，直接按现有契约实现。详见 `references/ui-component.md` §1.1。

- **云端**：页面内 API 用**相对地址**（`api/xxx`，前缀自动补）；Host/Pod 脚本用内建
  `curl {url_prefix}/api/xxx`，不要写死 id。
- **界面**：**完整 HTML 文档**（片段会静默不挂载）；页面清单同步写进包根
  `manifest.json` 的 `ui.pages`；颜色字号一律用平台 token；
  窗口宽度用 `@container`（不是 `@media`）；要让 AI 操作页面就声明 `pageDesc.commands`。
  按钮/输入框/卡片等纯外观控件可自由用原生 HTML + scoped CSS（推荐 `v-*` 但不强制，别靠 `body .x` 穿透改官方控件内部样式）；`$message`、设备连接器、文件选择等基础设施组件照常复用。
  验收用的 `vhtml check ui` / `vhtml i18n scan -ui ui` 是 cloud / host exec 的**内建虚拟命令**（内嵌 goja 运行编译核，无需本地编译或 Node）；只读审计加 `--dry-run`。
  涉及文档、项目或素材存储时统一走 `$fs`，提供打开/新建/最近记录首页，不另建私有项目库；
  可见文案用 `$t` 并维护 `ui/langs.json`。
  要连设备就用平台公共组件 `<widgets-host-connector>` 与共享服务 `$hosts`，不自己写设备下拉框
  与在线判断。
- **设备**：一次性处理或批量回写优先普通脚本 + 技能 API，不为 for 循环另造 MCP；
  标量参数用同名 flag，对象/数组与长文本走 stdin；**只入库源码**，构建产物与二进制不进包。

### ⑥ 验收

按 §4 的清单逐条验。**没验证不算做完**——尤其档案规则要看 `profile({action: 'inspect'})` 的生效表与被拒清单。

## 2. 红线（违反会被平台拒绝或静默失效）

1. **alias/slot 目标 URL 必须合法**：平台组件、用户 `/fs/cloud` 文件或 `/skills/cloud/{id}` 包组件；目标 URL 禁 `..` 段、外域和协议相对 URL，`slot.component` / `alias.match` 为同源 `/` 开头路径。wrapper 要显式维持原组件 props/events/公开方法，不是透明代理。
2. **不设保留路径黑名单**：用户愿意替换哪个组件就替换哪个（含 `/layout/` `/os/` `/page/settings/`），改错可用 `?profile=none` 只读平台默认档进入恢复。
3. **插槽只挂完整组件**：支持 override/soft/append 与 config，旧纯结构片段不再支持；`config` 与 `vbind` 只绑子组件 `<script setup>` 预声明的同名 `$data` 字段（如 `config = {}`）。用户 FS 组件属 AIC 根模块，只有 `/skills/cloud/{id}` 是独立 scoped 模块。
4. **只入库源码**：二进制、构建产物、zip、密钥、用户数据一律不进容器。
5. **不硬编码平台地址**：组件内普通 fetch 与模板资源交给运行时自动补前缀；只有运行时 DOM/第三方引擎才用 `$mod.scoped` 拼完整资源路径；包外 AI/Host/Pod 调用用 `url_prefix`。
6. **数据面三件事正交**：包可见性（私有 = owner + owner 建立的关系行；公开 = 任何登录用户）／接口角色门禁（文件名 `api/{get|post}.{name}.@role.sqlx`，不写 = 能打开包的人都能调，owner 恒可调）／查询是否按 `{{ctx.user_id}}` 过滤（每用户私有数据必须过滤；共享数据集不过滤、`user_id` 列当操作员）。**取值只认 `{{...}}` 模板**（`ctx` / `query` / `form` / `json` / `header`，来源不合并），旧 `:name` / `@name` 已移除。
7. **最小交付**：不需要的界面/接口/数据/服务一律不加；只是一个临时界面且不发布、不索引、不带数据时不建包；对话可完成的主任务不另造工作台、项目机制或私有格式。
8. **五个动作分开**：建行、写文件、发布、装软件、授权，不能用一个代替另一个。
9. **UI 不自建文件体系**：用户文档、项目存档与素材必须走 `$fs`；禁止直写 OPFS/IndexedDB、用项目名代替文件路径，或在应用内重复实现目录扫描、项目删除与跨端迁移。
10. **业务界面不变成说明书**：应用与编辑器的主体呈现真实对象与动作，不用功能介绍、方法教学或格式路径填空；平台明确的导览页可以介绍能力，但也必须提供真实入口并保持双语。正常打开、新建和切换不弹成功提示，通知统一用平台 `$message`，不自造 toast。
11. **界面不自造设备选择**：设备下拉、在线判断与工具连接用平台公共组件 `<widgets-host-connector>` 与共享服务 `$hosts`；不自己写设备列表，也不自己实现 RTC 建连。

## 3. 平台动作速查

| 动作 | 怎么调 |
|---|---|
| 调技能数据 API | 页面内 `$fetch('api/...')`；AI 的 page exec 用同源 `fetch('{url_prefix}/api/...')` 并检查 `res.ok`；Host/Pod 用 `curl {url_prefix}/api/...` |
| 调平台管理接口 | `exec _host=page` 的 async JS 函数体里用同源 `fetch('/api/...')`；不要把技能 API 的三端支持扩展到管理接口 |
| 建包 / 授权 / 写包 | 见 §1 ④；写文件用 fs 工具，路径 `/skills/{id}/...` |
| 读写用户文件 | fs 工具，路径 `/u/{uid}/...` |
| UI 打开/另存为 | 页面内 `$fs.pickFiles` / `$fs.pickSavePath`，再用 `$fs.readFile/writeFile`；跨端复制用 `$fs.transfer` |
| 操作桌面档案 | `exec _host=page` → `profile({action: 'list' | 'save' | 'apply' | 'revert' | 'inspect' | 'source' | 'preview' | 'preview_clear' | 'write', name?, rules?, theme?})` |
| 开窗口 | `exec _host=page` → `open({url})` / `list()` / `close({id})` / `reload({id?})` |
| 调用页面指令 | `return await commands()` 发现；多步调用 `await win('w1').todo_add({title: 'x'})`，handler 为 `(data, ctx)` 并直接返回业务数据 |
| 调设备命令 | `exec _host=<设备ID>` → `<alias>` 列工具（附 flag 摘要）/ `<alias> <tool> --help` 看参数 / `<alias> <tool> --flag 值` 调用（标量自动映射成同名 flag；对象/数组走 `--input`；长文本用 `--<flag> -` 读 stdin） |
| 页面调设备 | `$hosts.openTools(hostId)` → `execCall(script, {stdin})` → 用完 `close()` |

## 4. 验收清单

- **界面**：能打开；资源无 404；`vhtml check ui` 无 findings，`vhtml i18n scan -ui ui` 无缺失且未使用 `--autoremove`；亮/暗主题都正常；声明的页面命令能被 AI 调通；可见文案双语完整；路由资源在 `active` 中等幂装载（每次激活重读 path/query，一般页面不使用 `onChange`）；通知走平台 `$message`。正常打开、新建与切换不弹成功提示。多页静态设计阶段的所有导航都有已注册目标或占位页，占位页可返回首页；展示出来的主动作有本地可见结果，不是死按钮；复杂 UI 在接业务前取得用户对实际页面的确认。涉及设备时用平台公共组件 `<widgets-host-connector>` 或 `$hosts.openTools`，没有自造设备下拉框与在线判断。`vhtml` 是 cloud / host exec 的内建虚拟命令，直接调用即可（无需 `go run` / 装 Node）；对云端包路径 `vhtml check /skills/{id}/ui` 与 `vhtml i18n scan -ui /skills/{id}/ui --dry-run`（只报告不写回）。
- **文件型 UI**：无文档时显示打开/新建/最近记录首页；文件可保存到用户选择的 `/fs` 位置；项目资源使用相对路径；移动或跨端复制后可重新打开。
- **数据**：接口通；换账号看不到别人的数据；包内无真实用户数据；有批处理脚本时，Host/Pod 至少实测一次读写、一条失败即停和结果读回。
- **档案**：`profile({action: 'inspect'})` 里 aliases/slots 在生效表；被拒项与运行时错误可查；preview_clear 后无残留，write 后正式档与运行时一致。
- **包**：SKILL.md 可执行、引用完整；包内无二进制/密钥/用户数据；发布前自查过。
- **设备**：源码在包内、产物不在；正文写全安装/依赖/路径/调用；设备上跑得通。

## 5. 分篇索引

| 分篇 | 讲什么 | 什么时候读 |
|---|---|---|
| `references/model.md` | 三端模型、需求→组合对照表、跨层说明 | 判断不清归属时；需要向用户解释方案时 |
| `references/cloud-package.md` | 技能包结构、frontmatter、建行写包、寻址 | 要建包或往包里加文件 |
| `references/cloud-data.md` | 表声明、sqlx 接口、Page/Host/Pod 调用与批处理、用户隔离、SQL 规范、owner 调试直连 | 要存数据、批量写入或查/修数据 |
| `references/ui-component.md` | UI 设计确认门、静态 mock 与路由占位、完整 HTML 文档、vhtml 语法、容器响应式、生命周期、双语、反馈与页面指令、平台公共组件 `<widgets-*>` 与 `$hosts` 设备连接 | 要写界面 |
| `references/ui-storage.md` | UI 文件/存档默认契约、`$fs` 选择器、首页、相对资源、格式注册与迁移 | UI 涉及文档、项目、素材或导出时 |
| `references/ui-profile.md` | typed registry + layout、硬约束、生效语义、档案命令面 | 要改桌面 |
| `references/device-cli.md` | 脚本批量调用技能 API、命令与服务形态、manifest 字段、真实 MCP/Streamer 契约、源码与产物边界 | 要动设备或做设备批处理 |
| `references/materials.md` | 共享服务、页面/设备通道、身份边界 | 要调平台能力或设备 |
| `references/publishing.md` | 发布流程、审核要点、fork、下架 | 用户说"发布出去" |

模板在 `templates/`（技能包骨架、组件页、档案、服务声明），可复制参考的成品在 `examples/`。
