# 讲解手法（统一 `ui` 指令）

> 讲解 = 打开平台窗口 +（必要时）点开折叠内容 + 聚光标注 + 口述。
> 全程用平台原生 UI 指令，不自建高亮层、不直接改页面 DOM。

## 1. 原生指令清单（在内层 `ui` 脚本里直接调用）

| 指令 | 签名 | 说明 |
| --- | --- | --- |
| `open` | `open({url, mode?, win?})` | 打开地址；默认平铺（占工作区一格）；`mode:'float'` 浮动窗；`win` 指定在已有窗口里换地址。返回窗口信息（含 `win_id`） |
| `close` | `close({id})` / `close({all:true})` | 关窗；`all:true` 只关可关且非主窗的窗口 |
| `reload` | `reload({id?})` | 重载窗口页面（省略 `id` 默认当前活动窗） |
| `tabs` | `await tabs()` / `await tabs(tabId)` | 内层查窗口清单：`tabs()`（或 `tabId=0`）返回全部 tab `[{tab_id,title,url,active,windows}]`；`tabs(N)`（`N>0`）只返回第 N 个 tab 的窗口数组 `[{id,title,url,mode,minimized}]`（`tabs()` 里 windows 不含 dock 装饰组件） |
| `highlight` | `highlight({win_id?, selector, title?, desc, wait?})` / `highlight({win_id?, clear:true})` | 聚光标注 / 清除。**省略 `win_id` = 整个页面**（窗口 + 侧边栏 + 顶栏）；给了 `win_id` = 只那个窗口 |
| `click` | `click({win_id?, selector, index?})` | 真点击；`index` 是匹配元素中第几个（**0 起**），返回 `{tag, text}` 供自检点到了谁 |
| `screenshot` | `screenshot({id?, output?})` | 省略 `id` 截整个视口，给 `id` 截指定窗口；`output` 为 `/fs/cloud/u/{uid}/shots/x.png` 或 `/fs/{host_id}/...` 时存到对应文件位置并返回 JPEG 预览 |
| `profile` | `profile({action, ...})` | 桌面 Profile 操作（一般导览不用，别乱改用户布局） |
| `win(id)` | `win(id).<指令名>(data)` | 调窗口自己的 `pageDesc` 业务指令（先 `await commands()` 查真实指令名） |

`highlight` 参数细节：`title` 是加粗首行（可省），`desc` **必填**，`wait` 是**等元素可见**的超时（毫秒）——不是停留时长；停留用 `await sleep(ms)`（内层自己定义 `const sleep = ms => new Promise(r => setTimeout(r, ms))`）。

## 2. 外层 `exec` 怎么跑内层脚本

所有原生指令都在**内层 `ui` 脚本**里执行，不能在外层 `exec` 顶层直接调 `open`/`click`。

1. **`list_hosts` 选浏览器 Host**：选用户正在看的浏览器 Host（`type=web`、`caps` 含 `ui` 和 `exec[webjs]`，`ref` 如 `w52ba`；或 `caps` 含 `ui` 的桌面 Host）。
2. **查目标 `tab_id`**：在内层或外层用 `tabs()` 找到平台工作区页面的 `tab_id`（`0` 表示当前活跃 tab）。整个导览固定用这一个 `tab_id`。
3. **两种外层写法**：

**A. `exec[webjs]` 浏览器 Host**（`_host` 填浏览器行的 `ref` 或 `id`，`script` 为 async JS）：

```js
const inner = [
  "const sleep = ms => new Promise(r => setTimeout(r, ms))",
  "const w = await open({url: '/skills'})",
  "await sleep(2600)",
  "await highlight({win_id: w.win_id, selector: '.skill-card:not([inert] *)', title: '技能卡片', desc: '点卡片进详情', wait: 5000})",
  "return {win_id: w.win_id}",
].join('\n')
const raw = await ui(0, inner)   // 把 0 换成实际查到的 tab_id
return JSON.parse(raw)
```

外层 `inner` 用行数组 `.join('\n')` 或不含反引号的模板字符串拼接，**避免内层再写反引号**导致字符串截断。`ui` 返回的是字符串正文：内层 `return` 对象时得到 JSON 字符串（外层 `JSON.parse`），内层没 `return` 时为空串。

**B. `exec[vsh]` Host 且 `caps` 含 `ui`**（如桌面电脑 Host）：

```sh
ui --tab_id <N> --script -   # 把内层 JS 脚本放进 exec 的 stdin 字段原样传入
```

## 3. 选择器避坑：只标当前可见页

- 内嵌页面路由有缓存：换页后旧页 DOM 保留在窗口里，但根节点带 `inert` 属性。
- 裸 `selector` 会被 `click`/`highlight` 按文档顺序匹配第一个，容易命中旧页隐藏元素，报 `is not visible` 或回显出上一页文本。
- **统一封装可见选择器**（内层纯 JS，不依赖 `document`，沙箱模式同样有效）：
  ```js
  const vis = sel => sel + ':not([inert] *)'
  ```
  用法：`click({win_id: wid, selector: vis('.v-tab-item'), index: 2})`、`highlight({win_id: wid, selector: vis('.skill-card'), title: '技能卡片', desc: '说明', wait: 5000})`。
- **组件级属性**：`[vref="X"]` 表示组件内部元素，`[vrefof="X"]` 表示属于组件 X 的后代；X 是组件标识（不带 `.html`），**两者别混用**。首个匹配可能是 `<style>` 标签，写法示例：
  `'[vrefof="/os/dock"] .launcher-row:not(style):not([inert] *)'`。
- 隐藏页签面板：写 `vis('.tab-panel:not([style*="display: none"])')`。

## 4. 常用组件标识与关键选择器

| 组件标识（`vref`/`vrefof` 值） | 关键选择器 |
| --- | --- |
| `/page/agents/chat` | 会话页根（内部含 `/ai/chat/*` 子组件） |
| `/ai/box` | `.session-shell`、`.grant-chip`（权限）、`.model-chip`（模型）、`.context-ring`（上下文） |
| `/ai/chat/header` | `.header-fill`（会话标题，点击展开会话列表）、`.header-action`（`+` 新建会话，仅已有会话时出现） |
| `/ai/chat/sessions` | `.sessions-dropdown`、`.session-item`、`.session-title` |
| `/ai/chat/agent_menu` | `.agent-trigger`、`.trigger-name` |
| `/ai/chat/input` | `.input-zone`、`.ta-box`、`.btn-icon`（麦克风） |
| `/os/dock` | `.brand`、`.grp`、`.grp-head`、`.session-item`、`.launcher-row`、`.dock-bottom` |

## 5. 节奏与标准流程

1. **先说后标**：先输出一句讲解，再发标注；每处停留 2~4 秒。
2. **换页一窗到底**：`await open({url: nextUrl, win: wid})` → `await sleep(2600)` 等数据与渲染 → 再 `vis(...)` 定位点击/标注。
3. **折叠先点再标**：点完 `sleep(700~900)` 再标；点完看 `click` 返回的 `text` 确认点到了预期文字（不对就停下重查，别继续盲标）。
4. **侧边栏先判形态**：窄条下文字类元素 0 尺寸，优先标图标或先点开侧栏；启动器只讲不点。
5. **收尾清场**：`await highlight({win_id: wid, clear: true})` → `await close({id: wid})`；点开的折叠点回复原。

## 6. 完整导览循环示例（内层脚本）

```js
const sleep = ms => new Promise(r => setTimeout(r, ms))
const vis = sel => sel + ':not([inert] *)'
const w = await open({url: '/agents'})
await sleep(2500)
const stops = [
  {url: '/agents', sel: '.agent-card', title: 'Agent 列表', desc: '你的 AI 伙伴都在这里'},
  {url: '/skills', before: async wid => { await click({win_id: wid, selector: vis('.v-tab-item'), index: 2}); await sleep(900) }, sel: '.skill-card', title: '技能广场', desc: '官方与用户分享的技能包'},
  {url: '/usage', sel: '.usage-overview, .topbar', title: '用量概览', desc: '查看余额、Token 消耗与成本'},
]
for (const s of stops) {
  if (s.url !== '/agents') {
    await open({url: s.url, win: w.win_id})
    await sleep(2600)
  }
  if (s.before) await s.before(w.win_id)
  await highlight({win_id: w.win_id, selector: vis(s.sel), title: s.title, desc: s.desc, wait: 6000})
  await sleep(2600)
  await highlight({win_id: w.win_id, clear: true})
}
await close({id: w.win_id})
return {done: true}
```

## 7. 报错与处理

| 现象/报错 | 原因 | 处理 |
| --- | --- | --- |
| `window "x" not found` | 窗口已关或 id 变了 | 内层 `await tabs()` 重新查窗口 id |
| `click: ... is not visible` / `highlight: ... is not visible` | 选择器命中了隐藏旧页、收起侧栏或隐藏 tab | 选择器确认带 `:not([inert] *)`；先 `click` 展开折叠/切页签并等 700ms 再标 |
| `no element matches ...` | 选择器写错或元素条件未满足（如空列表没有 `.skill-card`） | 用更稳定的选择器或父级容器兜底；必要时先在内层跑一段带 `return await commands()` 的检查确认页面状态 |
| `click` 返回 `text` 是别的文字 | `index` 偏了 | 改用更精确的 class（如 `.v-tab-item` 限定容器）或调 `index` |
| 标注残留 | 上次中途报错退出 | 下轮开头先执行一次 `highlight({win_id: wid, clear: true})`（及 `highlight({clear: true})` 清整页） |
