# 技能包（云端容器）

> 面向"不了解平台实现"的 AI。目标：建一个能自用、能发布的技能包。

## 1. 判形态

需要**下面任一项**才值得建技能包：

- 要**发布给别人**（广场上架 / 被分叉）；
- 需要**后端接口或持久数据**（页面关掉后数据还在）；
- 需要**被平台索引**（出现在技能列表、可被搜索与调用）；
- 需要把**界面 + 数据 + 设备命令**装在一起分发。

只需要一个界面 → 见 [ui-component.md](ui-component.md)。只想改桌面 → 见 [ui-profile.md](ui-profile.md)。

## 2. 包结构

```text
example/
  SKILL.md              必需：给 AI 的说明书（frontmatter + 正文）
  ui/index.html         可选：包内页面（裸入口加载它）
  ui/langs.json         有用户可见文案时必需：中英文 i18n（经 vhtml i18n 管道维护）
  api/get.list.sqlx     可选：云端接口（方法.名字.sqlx）
  tables/items.json     可选：数据表声明
  manifest.json         可选：schema 1 包声明（ui.pages / host，包根）
  src/main.go           可选：设备程序源码（产物永不入库）
  references/usage.md   可选：更细的补充文档
  scripts/example.sh    可选：普通脚本附件
```

各部分**正交可选**，只有 `SKILL.md` 必需。

## 3. SKILL.md 与根 manifest.json

| 字段 | 说明 |
| --- | --- |
| `name` | 必填，**必须与注册表行的 name 完全一致**（内建包还须等于目录名） |
| `version` | 包元数据展示用的内容版本（数字点分如 `1.0.0`）；日常修改不主动 bump。普通公开包的发布版本标识是发版时选定的 **git tag 名**（建议 tag 与 frontmatter `version` 保持一致如 `v0.1.0` 对应 `0.1.0`，平台不强制相等）；官方内嵌包用 `version` 组成 `skills.builtin` 指纹 |
| `nickname` | 列表里显示的名字 |
| `description` | 一句话说明"什么时候用"——这是 AI 检索技能的主要依据 |
| `keywords` | 关键词列表 |
| `icon` | 图标类名（平台自带图标集，如 `fa-solid fa-layer-group`） |

UI 页面清单放在包根 `manifest.json`，不再写 frontmatter `ui`：

```json
{
  "schema": 1,
  "ui": {
    "pages": {
      "index": { "desc": "主界面" },
      "editor": { "desc": "编辑器，对应 ui/editor.html" }
    }
  }
}
```

`ui.pages` 的 key 是不带 `.html` 的包内页面路径，值当前只有 `desc`。需要默认打开方式时可在 `ui` 里写 `openers`：**对象是 map，key 是包内本地规则 id，`page` 写本地页面 id**（与 Profile `openers` 的数组 + `<skill_id>:<page_id>` 写法不同，对比表见 [ui-profile.md](ui-profile.md) §4）。设备服务在同一文件的
`host` 中声明，详见 [device-cli.md](device-cli.md)。`launcher` 段已删除——pages 自动成为 launcher 中该技能的子页面，无需单独声明；
多页 UI 在设计阶段就把全部计划路由登记进来，并给未设计页放完整 HTML 占位（页面名 + 返回首页），不要等正式实现才登记，否则导航可能落到技能详情页。
openers 经统一有序表生效（Profile 用户规则优先，包声明为默认表）。
注册文件 opener 时，目标页必须实现 `pageDesc` 的 `open`：handler 接收 `{url, paths}`（`url` 为首个 `/fs` URL），并消费初始 `$router.query.url`；文档与项目存取统一走 `$fs`，完整契约见 [ui-storage.md](ui-storage.md)。
迁移旧包已有的 handles 等能力时必须写成对应 opener，不能在格式迁移中丢能力。

内建定版与普通发布不是一套流程：`skills.builtin` 的指纹变化触发自动定版，强制重跑也可手动触发；
事件一旦执行就对全部内嵌包无条件整包覆盖并全量刷新元数据，不比较版本大小。普通私有包是直接改文件，
普通公开包则走 release 审核流，不要混写它们的覆盖语义。

正文写：**适用场景 / 不适用场景 / 步骤 / 依赖与权限 / 验收**。
"不适用场景"别省——它决定 AI 会不会在你不需要的时候硬上这个包。

### 3.1 SKILL.md 写作规范（使用手册，不是技术手册）

`SKILL.md` 的读者是**完全不了解你这个包内部源码、也不了解平台源码的 AI**。它的唯一目标是让这个 AI 读完就会正确使用你的技能。按下面六条写：

1. **只写使用，不写实现原理**
   - 写：这个技能能做什么、什么时候该用/不该用、先决条件（权限/安装/目标怎么选）、怎么调用（用哪个工具、参数名与类型怎么传）、返回怎么看、典型任务的完整步骤、出错怎么排查与验收。
   - 不写：平台或本包内部的源码文件路径、内部函数/类名、协议字节帧格式、编解码/进程通信管线、后台 daemon/套接字细节、存储桶或内部队列状态机。
   - 配置项只写「用途和怎么改」（例如「画质档位用哪条 config 命令切到省流」），不写内部触发机制和协议细节。
2. **只写最新现状，不写旧版、不做新旧版本对比**
   - AI 不关心过去的工具叫什么、以前怎么调。**不要**写「某工具已删除改用 X」「旧版参数是 A 现在用 B」「支持新旧两种模式」之类的版本对照表或历史说明。
   - 直接用肯定句写现在该用的工具名、参数名与用法；避免在正文里反复举旧命令/旧路径的名字当反面示例（AI 看到名字就可能去试）。文件/协议里确实不再存在的字段结构，用「当前只接受哪些字段」的正面方式表述即可。
3. **参数以当前 schema 为准，手册写稳定用法**
   - 工具类技能的标准第一步固定写成先查：无参命令（或命令目录）看真实工具列表，`\<alias\> \<tool\> --help` 查单工具参数表与枚举——放在手册靠前位置教 AI 用。
   - 手册写清稳定的参数拼写规则（哪些参数直接同名 flag、哪些对象/数组必须走 `--input` JSON、长文本走 stdin、布尔 false 怎么传）与主工作流；易随版本变化的细节不要堆成静态大表，指向 `--help` 查。
4. **推荐的正文结构（按需取舍，简洁优先）**
   1. 一句话能力定位 + **适用 / 不适用场景**（不适用里写清应该改用什么平台工具）；
   2. 开始前准备（怎么选目标、怎么确认已安装/已授权/权限就绪）；
   3. 怎么调用（入口工具/命令格式 + 参数拼写规则 + 返回结果与错误怎么读）；
   4. 常用任务配方（2–4 个最高频场景的完整可复制步骤/代码块）；
   5. 常见故障与处理办法（按「现象 → 原因 → 用户或 AI 具体怎么改」列）；
   6. 安全注意与验收标准（哪些动作必须用户先同意、怎样算做完）。
   细节很多的长参数表、字段说明或专项场景拆到 `references/` 下的分篇，主 `SKILL.md` 给出链接并在对应步骤指过去。
5. **示例必须拿来就能跑**
   - JSON/JS/shell 代码块语法合法，参数名与类型跟 `--help`/schema 一致（尤其数组参数放 `--input`、布尔 false 放 `--input`、不往函数调用里写 `key: value` 伪语法）。
   - 占位符统一用显眼的 `{skill_id}`、`{uid}` 或 `<PID>` 形式，并在紧邻文字里说明「从哪里拿到真实值替换」；JS 模板插值只能用脚本作用域里真实存在的变量名。
   - 涉及浏览器/多步工具链时把「外层怎么调、内层执行什么」写清楚，代码块里标明每段代码运行在哪里。
6. **frontmatter 与篇幅**
   - frontmatter 只写规定字段（`name` == 目录名、`version`、`nickname`、`description`、`keywords`、`icon`），`description` 一句话讲清能力与触发时机，不塞实现细节。
   - 主 `SKILL.md` 建议控制在 100–250 行左右的高密度操作说明，避免上千字原理散文稀释关键调用规则。

## 4. 建行、授权、写文件

**建行**（`/api/skills` 是平台管理接口，必须在带登录 cookie 的浏览器同源请求里调；不要与包 API 混淆，也不要指望 `vsh` 内建 `curl` 给管理接口注入身份）：

用 `list_hosts` 找到一台在线浏览器（`caps` 为 `exec[webjs]`，`id` 形如 `web_...`、`ref` 为 `w...`），对该 Host 调用 `exec`：`_host` 填它的 `ref` 或 `id`，`script` 是 async JavaScript 函数体（顶层就有 `fetch`）：

```js
const res = await fetch('/api/skills', {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  body: JSON.stringify({name: 'example'}),
})
if (!res.ok) throw new Error('create skill failed: HTTP ' + res.status)
return await res.json()
```

返回含 `skill_id`、`url_prefix`，并落一份 SKILL.md 骨架。名字规则：
`^[a-z0-9][a-z0-9-_]{0,31}$`。

**授权**（私有包目录默认只读）：

```sh
grant fs /skills/{skill_id}
```

**写包**：用 fs 工具写 `/skills/{skill_id}/...`（**fs 工具路径**）。注意区分两个空间：

- fs 工具路径：`/skills/{skill_id}/SKILL.md`（文件系统侧）
- 浏览器 URL：`/skills/cloud/{skill_id}`（页面侧）——不要混写

## 5. 寻址

| 目标 | 地址 |
| --- | --- |
| 包首页（裸入口） | `/skills/cloud/{id}` → 加载 `ui/index.html` |
| 包内子页 | `/skills/cloud/{id}/{page}`（写 `page` 不写 `page.html`） |
| 包详情 / 管理 | `/skills/detail/cloud/{id}`（按 role 分派；成员 `/members`，数据 `/data`） |
| HTTP 包服务（API/静态资源） | 与页面**同段**：`/skills/cloud/{id}/...`，用 `url_prefix` 拼 |
| 包内 API（页面里调用） | **相对地址**：`$fetch('api/todos')`——前缀自动补，与部署 id 无关 |
| 包目录（fs 工具） | `/skills/{id}/...` |
| 设备/Pod 调包内 API | exec/vsh 内建 `curl {url_prefix}/api/...`，身份自动注入；页面文件内容仍用 `pull` 或下载接口 |

**不要写死技能 id 或手拼前缀**——fork 或换部署后会 404。页内导航用相对页面名
（`$router.push('sub')`）。组件内普通 `fetch`、ESM import 与模板资源直接写相对路径或 `/xxx`，运行时自动补包前缀，**不要再手拼 `$mod.scoped`**；只有 `document.createElement`、第三方库/引擎 DOM 不经过自动前缀时，才用 `$mod.scoped + '/x.png'` 组成完整包内资源路径。包外 AI/Host/Pod 调用使用运行时取得的 `url_prefix`。Profile opener 是例外：它的 `page` 必须显式写 `<skill_id>:<page_id>`，见 [ui-profile.md](ui-profile.md)。

## 6. 各部分的分工

- `ui/`：界面。完整 HTML 文档 + vhtml 写法，见 [ui-component.md](ui-component.md)。
- `api/` + `tables/`：云端数据面，见 [cloud-data.md](cloud-data.md)。
- `manifest.json` 的 `host` + `src/`：设备侧命令，见 [device-cli.md](device-cli.md)。
- `scripts/`：普通脚本附件，用户自己跑；可循环调用 `{url_prefix}/api/...` 批量回写；平台**不安装、不扫描、不启动**它们。
- `references/`：补充文档（细节多时把长内容拆出去，SKILL.md 保持可读）。

## 7. 私有行与公开行

| | 私有行（工作区） | 公开行（广场） |
| --- | --- | --- |
| 存储 | `/skills/{id}/`（属主可读写） | `/skills/{id}/`（内容不可变） |
| 元数据 | frontmatter 实时生效 | 发布时冻结 |
| 数据 | 自己的运行库随改随生效 | 发布**不带数据**，公开库从空开始 |
| 更新 | 直接改文件 | 发新版本 |

同一 (owner, name) 的私有行与公开行是**两行**——同名是常态。私有行在创建（`POST /api/skills`）和 fork 时**已自动 `git init` 并带基线 commit**；`.git` 位置随实例文件后端而异（S3/`postgres` 后端托管在包目录外，`local` 后端就在包目录内；统一用 `git rev-parse --is-inside-work-tree` 判断仓库）。发布时从私有仓库选一个已打好的 git tag 发版（`POST /api/skills/releases` 只传 `{source, tag}`），详见 [publishing.md](publishing.md)。

## 8. 高频坑

1. 把技能 API 的自动身份注入误套到平台管理接口 → `/skills/cloud/{id}/api/...` 在页面与 `vsh` 内建 `curl` 都能调；`/api/skills` 等管理接口走浏览器 `exec[webjs]` 的同源 `fetch`（带登录 cookie）。
2. 忘了先 `grant fs` → 私有包目录写不进去。
3. frontmatter 写 `desc` 而不是 `description` → 解析失败。
4. `name` 与注册表行不一致 → 加载失败。
5. 页面里手拼 id → fork 后 404；页面用相对 API，Host/Pod 脚本把 `url_prefix` 作为参数或配置传入。
6. 把设备二进制塞进 `bin` → 包体超限且违反契约（只入库源码）。
7. 页面自带 `env.js` → 平台有固定出口，不生效。
8. 把临时产物/密钥提交进 git 后又按该 commit 打 tag 发版 → 发版只按 tag tree 打包，tag 里的文件会全部进包；未 commit 的工作区脏改动则不会进包。
9. 只做 index、其它导航目标没进 `ui.pages` → 点击可能跳到技能详情；所有计划路由先登记并放可返回的占位页。
10. 发版 `POST /api/skills/releases` 漏传 `tag`、tag 不存在/不合法或 tag 名已消耗 → 400；请求体只传 `{source, tag}`，多传旧 `version` 字段会被服务端**静默忽略（不报错）**并按 `tag` 正常发版。正确姿势是先 `git add -A && git commit` 再 `git tag v0.1.0`，然后提交 `{"source":"<私有行id>","tag":"v0.1.0"}`。
11. 用 `ls` / `test -d .git` 判断私有包是否 git 仓库 → S3 托管模式下 `.git` 不在工作区里，改用 `git rev-parse --is-inside-work-tree`；审批被拒后拿同一个 tag 重提 → tag 标识已消耗被拒（平台不会删 tag），须打新 tag 名重发。

## 9. 验收

- SKILL.md 可执行、引用完整（引用的文件都存在）。
- 页面能打开，资源无 404；`vhtml check ui` 与 `vhtml i18n scan -ui ui` 通过（`vhtml` 是 cloud / host exec 的内建虚拟命令，无需本地编译或 Node）；接口按用户隔离（换个账号看不到别人的数据）；设备批处理脚本实测过 Host/Pod 读写与失败停止。
- 包内没有二进制、构建产物、用户数据、密钥。
- `description` 说清了"什么时候用"与"什么时候别用"。
