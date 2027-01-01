---
name: aic_guide
version: 1.1.2
nickname: AIC 平台导览
description: 给用户讲解 AIC 平台的手册——通过统一 `ui` 页面指令用 open/click/highlight 打开平台页面、点开折叠内容、聚光标注边讲边指；覆盖普通用户可见的路由（Agent/会话/任务/实时语音/技能/文件/设备/生成/模型/音色/网关/用量/额度/设置/公开页）、OS 窗口与侧边栏怎么用、对话界面要素，以及用法速查。当用户问「介绍一下这个平台」「带我逛逛」「AIC 怎么用」「平台有哪些功能」「窗口怎么用」时用。
keywords: [aic, 平台, 导览, 讲解, 演示, 介绍, 导航, 高亮, 聚光, 点击, 窗口, 侧边栏, 启动器, 用法, 速查, 页面地图]
icon: fa-solid fa-compass
---

# AIC 平台导览

给**普通用户**讲 AIC 平台：把平台页面一个个打开，必要时点开折叠内容，用聚光标注指到正在讲的位置，边讲边指。

纯手册包——**没有 UI 页、没有接口、没有设备命令**。讲解动作全部通过平台已有的原生 UI 指令（`open` / `click` / `highlight` / `screenshot` / `close`）完成。

## 0. 何时用 / 何时不用

**该用**

- 「介绍一下 AIC 平台」「带我逛逛」「这平台能干什么」「平台有哪些功能」
- 「窗口怎么用」「侧边栏是什么」「快捷键有哪些」「启动器怎么搜」
- 「当前这个界面是干什么的」→ 只讲当前这一页，别做全平台导览
- 「照着界面讲讲怎么配 X（技能 / 设备 / 设置 / 记忆）」

**不该用**

- 用户要**动手做**（帮我装个技能、连台设备、跑个任务）→ 直接执行，别开窗口讲解
- 用户问**具体技术问题**（接口字段、参数含义）→ 查文档回答，别开窗口
- **管理后台**（用户 / 角色 / 额度 / 发布审核）→ 本手册不含，普通用户也看不到，不要带用户进去
- **启动器面板**（`⌥ Space` 的搜索框）→ 那是用户自己的面板，**只讲不点**（见 §5）

## 1. 讲解五步

1. **选目标与页**：先 `list_hosts` 找用户当前正在用的浏览器 Host（优先选当前对话来源的那个 Host，`host_list` 里 `type=web`、`caps` 含 `ui` 与 `exec[webjs]`；原生桌面壳里的讲解则选 `caps` 含 `ui` 的桌面 Host）。按用户关心的事挑 3~6 个页面；完整路由地图见 `references/platform-map.md`。
2. **开窗**：**整场只开一个窗**；`open({url})` 一次开一个，`win_id` **从返回值取**。
3. **点开**：目标在折叠里（会话列表、页签、抽屉、汉堡菜单）→ **先 `click` 再标**。
4. **聚光**：`highlight({selector, title, desc})` 指到正在讲的位置，讲完 `clear: true`。
5. **复原**：关掉讲解窗、清掉标注、点开的折叠复原。

> **介绍对话界面时不开新窗**：先用 `tabs()` 找到用户正在看的对话窗口（`url` 含 `/agents/` 的窗口 `id`），直接在它上面聚光（省略 `win_id` 只标侧边栏/顶栏，或给了该 `win_id` 标窗口内），别另开一个把用户界面搞乱。

## 2. 怎么执行与脚本模板

所有打开、点击、聚光都包在 **`ui(tab_id, 内层脚本)`** 里执行，不能靠 `exec` 顶层裸写 `open`/`document`：

- 在 **`exec[webjs]` 浏览器 Host** 上执行 `exec`（`_host` 填该浏览器行的 `ref` 或 `id`）时，外层 `script` 只有 `ui`/`tabs`/`fetch`，写法：
  ```js
  const inner = `
    const sleep = ms => new Promise(r => setTimeout(r, ms))
    // 你的内层脚本（可以直接用 open / click / highlight / tabs / commands / win）…
  `
  const raw = await ui(tab_id, inner)   // ui 返回字符串正文
  return raw ? JSON.parse(raw) : null   // 内层有 return 对象时解析；没有 return 则 raw 为空串
  ```
  外层 `tab_id` 先用 `tabs()` 查目标浏览器上平台页面（工作区）所在的 `tab_id`（`0` 为默认活跃 tab），整场固定用同一个 `tab_id`。内层字符串里避免嵌反引号，统一用单引号。
- 在 **`exec[vsh]` 且 `caps` 含 `ui`** 的 Host 上：写 `ui --tab_id <N> --script -`，把内层脚本直接放进 `exec` 的 `stdin`（最省转义）。

### 2.1 避开「缓存旧页」的定位写法（重要）

内层 `ui` 脚本默认在隔离环境里运行，**不要写 `document.querySelector`**（那查不到平台页面 DOM）。原生指令 `open` / `click` / `highlight` / `close` 在主页面执行，而内嵌页面缓存会把换下来的旧页设为 `inert`——裸选择器 `click`/`highlight` 取首个匹配会先碰到隐藏旧页，报 `is not visible` 或点错元素。

**用 CSS 选择器后缀 `:not([inert] *)` 排除所有旧缓存页后代**，配合 `click` 自带的 `index` 参数即可：

```js
const sleep = ms => new Promise(r => setTimeout(r, ms))
const vis = sel => sel + ':not([inert] *)'   // 只命中当前可见页（排除 inert 缓存页），沙箱内无需 document

const w = await open({url: '/skills'})        // win_id 从返回值取
await sleep(2600)                             // 等页面渲染 / 拉数据
// 先点开「广场」（index 2）：新用户「我的」是空的
const c1 = await click({win_id: w.win_id, selector: vis('.v-tab-item'), index: 2})
// c1.text 回显被点元素的文本（应为「广场」附近文本），可用来确认没点错
await sleep(900)
for (const s of [
  {sel: '.v-tab-item.is-active', title: '广场', desc: '官方技能都在这里'},
  {sel: '.skill-card',           title: '技能卡片', desc: '点卡片进详情，点星星收藏'},
]) {
  await highlight({win_id: w.win_id, selector: vis(s.sel), title: s.title, desc: s.desc, wait: 5000})
  await sleep(2000)
  await highlight({win_id: w.win_id, clear: true})
}
await close({id: w.win_id})
return {clicked: c1.text, win_id: w.win_id}
```

**省略 `win_id` = 在整个页面里找**（所有窗口 + 左侧栏 + 顶栏）：

```js
await highlight({selector: '.launcher-row:not([inert] *)', title: '启动器', desc: '⌥ Space：搜页面、Agent、技能、文件、命令', wait: 4000})
await highlight({clear: true})
```

- **一窗讲到底**：下一页用 `open({url: next, win: w.win_id})` 在原窗里换地址，别开一堆窗。
- **先说后标**：先讲一句再打标注；标注停留 2~4 秒，`wait` 是**等元素可见**的超时（不是停留时长），停留用 `sleep`。
- **URL 用相对路径**（`/skills`、`/usage`），不要写 `http://localhost:4000/...`。
- 查窗口列表：内层 `await tabs()`（`[{tab_id,title,url,active,windows}]`）或 `await tabs(tab_id)`（`tab_id > 0` 时返回该 tab 的窗口数组 `[{id,title,url,mode,minimized}]`）。手法细则与完整示例见 `references/demo-playbook.md`。

## 3. 平台速览（普通用户可见的全部页面）

| 页面 | 入口 | 一句话 |
| --- | --- | --- |
| 关于 | `/about` | 产品落地页，访客可见 |
| Agent 列表 | `/agents` | 你的 AI 伙伴 + 官方 Agent；可创建 |
| 创建 Agent | `/agents/new` | 名称 / 模型 / 头像 / 系统提示词 / 工具 |
| 会话页 | `/agents/{id}` | 对话主界面：会话切换、输入区、模型与权限、上下文占用 |
| 会话（单个） | `/agents/{id}/sessions/{cid}` | 指定会话的对话界面 |
| 会话记录 | `/agents/{id}/sessions` | 该 Agent 的全部会话 |
| 实时语音 | `/agents/{id}/realtime` | Realtime 语音对话，边说边听 |
| 任务 | `/tasks` | **平台级任务面板（跨 Agent）**：状态条、任务树、详情弹窗；`?agent_id={id}` 只看某个 Agent |
| Agent 设置 | `/agents/{id}/settings` | 基本信息 / 系统提示词 / 工具 / 关联技能 / **记忆** |
| 技能中心 | `/skills` | 我的 / 我的发布 / 广场 / 收藏（**讲技能先点「广场」**，新用户「我的」是空的） |
| 技能详情 | `/skills/detail/cloud/{id}` | 版本、说明、包内文件、Fork / 下载 |
| 技能成员 | `.../members` | 谁能用这个私有包 |
| 技能数据 | `.../data` | 包的数据表 |
| 全部文件 | `/fs` | 云盘 + 浏览器本地 + 已连设备，三处一个管理器；可预览可编辑 |
| 设备管理 | `/hosts` | 连过的桌面 / 设备，装客户端后可让 AI 操作本机 |
| 生成中心 | `/aigc` | 图片 / 视频 / 语音生成任务与产物 |
| 模型目录 | `/models` | 可用模型、定价、默认参数；也能加自己的模型端点 |
| 音色广场 | `/voices` | 音色分组、试听、自建（额度 0/10） |
| 网关管理 | `/gateways` | 把 QQ / 微信等外部渠道接进来 |
| 网关详情 | `/gateways/{id}` | 平台、语言、接入方式、开关 |
| 会话频道控制台 | `/gateways/{id}/routes/{rid}` | 该外部会话的记录与代发（页面里叫「会话频道」，URL 段是 routes） |
| 用量概览 | `/usage` | 余额、调用数、Token 消耗与缓存命中 |
| 调用记录 | `/usage/calls` | 逐条调用：时间、模型、Tokens、成本 |
| 额度与收支 | `/usage/credits` | 余额、充值 / 兑换、存储空间配额、额度来源 |
| 偏好设置 | `/settings` | 主题、语言等偏好项 |
| 个人资料 | `/settings/profile` | 头像、昵称、简介 |
| 凭据管理 | `/settings/security` | 登录凭据 / 设备凭据、退出其他设备 |
| 快捷键 | `/settings/shortcuts` | Leader 键（⌥）+ 命令键映射 |
| 桌面布局 | `/settings/desktop` | 保存窗口布局、切换方案、恢复已保存版本 |
| 公开主页 | `/users/{id}` | 公开资料与公开技能 |

## 4. 用法速查（普通用户能做的事）

回答「这个平台怎么用」时，按这张卡讲，不要临场编：

| 想做的事 | 怎么做 |
| --- | --- |
| 换个 AI 伙伴 | `/agents` → 「创建 Agent」：名称、模型、头像；再到 `/agents/{id}/settings` 写系统提示词与可用工具 |
| 让 AI 记住长期偏好 | 在对话里直接说「记住 …」；长期记忆在 `/agents/{id}/settings` → 「记忆」页签里可看可改 |
| 给 AI 装能力 | `/agents/{id}/settings` → 「关联技能」绑定；或 `/skills` 广场里收藏 |
| 让 AI 按时干活 | `/tasks` 新建任务：定时跑、后台跑，状态可暂停 / 恢复 / 关闭；`?agent_id={id}` 只是过滤参数 |
| 语音对话 | `/agents/{id}/realtime`，或在会话菜单里选「实时对话」 |
| 让 AI 动手做本机的事 | `/hosts` → 装客户端并连上 → 之后 AI 能读写这台机器（受逐次授权约束） |
| 找文件 / 存文件 | `/fs` 左侧「位置」：云盘是你的空间，浏览器文件是这台浏览器本地，设备目录是连上的机器 |
| 看花了多少钱 | `/usage` 看余额与成本、`/usage/calls` 逐条；`/usage/credits` 看充值与存储配额 |
| 生成图片 / 视频 / 语音 | `/aigc` 看任务与产物；对话里说「画一张…」也能直接生成 |
| 加自己的模型 | `/models` → 「模型端点」，接 OpenAI 兼容的自家后端 |
| 接外部渠道（QQ / 微信） | `/gateways` → 新建网关 → 拿 ID → 在机器人后台填上 |
| 找东西别翻菜单 | `⌥ Space` 启动器：搜页面、Agent、技能、文件、命令，回车直接开 |
| 把界面调成自己顺手的 | `/settings` 换主题与语言；`/settings/shortcuts` 改键位；`/settings/desktop` 保存窗口布局 |
| 公开自己的技能 | `/skills` → 我的发布；技能详情页可 Fork / 下载 |

## 5. OS 外壳与对话界面怎么讲

**窗口**

- 三种位置：**平铺**（占工作区一格，多窗自动分屏）、**浮动**（浮在工作区上，可拖可缩）、**dock**（左侧/顶部固定车道，`tabs()` 的 windows 只列内容窗口）。
- 同一地址的窗口会**复用**，不会越开越多。
- 快捷键（默认 leader = `⌥`）：`⌥ Space` 启动器、`⌥ F` 最大化、`⌥ R` 重载、`⌥ W` 关窗；按住 `⌥` 不放 = 编排模式。

**侧边栏（dock）**——**先判状态再标**：窄条下文字类元素（`.grp-name`、`.session-title`）是 0 尺寸，标不到 → 标图标那一组或先展开侧栏。

| 位置 | 讲什么 |
| --- | --- |
| 顶部品牌区 | ivec.ai 标志；旁边 `«` 收起/展开侧栏 |
| Agent 组（头像 + 名字 + 角标） | 当前 Agent；角标 = 会话数；组右侧 `+` = 新建会话 / 新建 Agent；点组名展开会话列表 |
| 组内会话列表 | 历史会话；★ = 收藏；小圆点 = 状态 |
| 其他 Agent | 其他 AI 伙伴，点开换人 |
| 功能入口 | 技能、用量与费用、设置（管理员账号还会看到「管理后台」，普通用户讲平台不带入） |
| 底部 | 放大镜 + `⌥ Space` = 启动器；主题；语言；账户 |

**启动器**：只讲不点——它是用户自己的面板，AI 点开只会盖住自己的讲解；用「左下角那个放大镜，`⌥ Space`」这种位置词引导。

**对话界面**（最核心的一页，务必讲）

- 顶部：当前 Agent 名（点它是 Agent 菜单）；会话标题那一行 `.header-fill`（点它展开历史会话列表）；右侧 `+` 新建会话。
- 底部输入区：正文框、附件、麦克风、权限模式 `.grant-chip`、模型与思考档 `.model-chip`、上下文占用 `.context-ring`。讲解时优先聚光 `.grant-chip`、`.model-chip`、`.context-ring`。

## 6. 坑与避错

- **`win_id` 从 `open()` 返回值取**；`close({id})` 关窗、`highlight({win_id, clear: true})` 只清该窗口、`highlight({clear: true})` 清整页。
- **整场只开一个窗**：换页用 `open({url, win: w.win_id})`；报 `window "x" not found` 时在内层用 `await tabs()` 重新查窗口 id。
- **换页后先等再标**：换址后 `sleep(2500)` 或用 `highlight` 的 `wait` 等目标可见；未可见元素会报 `is not visible`。
- **选择器一律加 `:not([inert] *)`**（封装 `const vis = sel => sel + ':not([inert] *)'`）排除缓存旧页；不要在内层写 `document.querySelector` 去改 DOM 属性。
- **`click` 后先 `sleep` ≥600ms 再标**：面板切换是异步的；`click` 返回的 `text` 可用来确认点到的文本对不对。
- **先点开再标**：会话列表（点 `.header-fill`）、技能中心（点「广场」页签 `index: 2`）、文件页「位置」侧栏（窄屏先点 `.icon-btn.mobile-menu` 展开）。
- **侧边栏要先判状态**：窄条下文字为 0 尺寸，先展开侧栏或标图标；隐藏的 `v-show` 面板用 `.tab-panel:not([style*="display: none"])` 限定。
- **组件级属性 `[vref]` / `[vrefof]`**：值为组件标识（如 `"/os/dock"`、`"/ai/chat/header"`，不带 `.html`）；首个匹配可能是 `<style>` 标签，搭配具体 class 或写 `:not(style)`（如 `'[vrefof="/os/dock"] .launcher-row:not(style):not([inert] *)'`）。
- **讲完必须清场**：`highlight({win_id: w.win_id, clear: true})` + `close({id: w.win_id})`，点开的折叠也点回复原。

## 7. references

| 文件 | 内容 |
| --- | --- |
| `references/platform-map.md` | 普通用户可见的全部路由：URL、讲什么、聚光选择器、注意点；OS 外壳与侧边栏区域表 |
| `references/demo-playbook.md` | 讲解执行模板（`exec[webjs]`/`exec[vsh]` 两种外层）、原生指令清单、`:not([inert] *)` 定位法、组件选择器与节奏话术、错误兜底与完整导览循环 |
