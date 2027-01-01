# typed Profile 档案模板

档案 = 一份 typed JSON（`registry` + 可选 `layout` + 可选 `theme`），存用户云空间 `/u/{uid}/.profile/<name>.json`。详细字段与预览流程见 [../../references/ui-profile.md](../../references/ui-profile.md)。

| 文件 | 用途 |
| --- | --- |
| `default.json` | 空 `registry` 档（没有组件定制规则）——新档的起点 |
| `alias.json` | 恒等 alias 安全占位；真替换时改成现存且接口兼容的平台组件路径 |
| `slot.json` | 给真实 `actions` 插槽追加一个完整按钮组件（`append` + `config`） |
| `openers.json` | Profile `registry.openers` 有序规则表条目示例（数组顺序 = 优先级，`page` 写 `"<skill_id>:<page_id>"`） |

使用 `slot.json` 前，先写一个**完整 HTML 组件**（含 `<!DOCTYPE html>`、`html/head/body` 与 `<script setup>`）到 `/u/{uid}/slot.html`（用 `fs` 工具 `_host="cloud"` 写 `/u/{uid}/slot.html`），把 JSON 里的 `{uid}` 换成实际 uid；slot `url` 保持 `/fs/cloud/u/{uid}/slot.html` 形态。子组件必须在 `<script setup>` 里**预声明** `config = {}` 和要接收的 `vbind` 字段（如 `session_id = ''`），否则对应值传不进去。

写好文件后有两种生效方式（都在目标页面 Host 的 `ui` 内层执行 `profile`）：

**直接切档**：浏览器 `exec[webjs]` 的 `exec` 外层脚本里执行：

```js
return JSON.parse(await ui(0, `return await profile({action: 'apply', name: '<name>'})`))
```

**先内存预览、满意再写入（推荐）**：

```js
const raw = await ui(0, `return await profile({
  action: 'preview',
  rules: {slots: [{component: '/ai/msg/tools/exec.html', slot: 'actions', url: '/fs/cloud/u/真实uid/slot.html', mode: 'append', config: {style: 'primary'}}]}
})`)
const preview = JSON.parse(raw)
// 检查无误后写入正式档（保留原布局）：return JSON.parse(await ui(0, "return await profile({action: 'write'})"))
// 想放弃则执行：await ui(0, "return await profile({action: 'preview_clear'})")
return preview
// 日常也可用 profile({action: 'inspect'}) 查看 saved/effective/rejected/effectiveSlots
```

规则要点（越界项会进 `inspect.rejected` 说明原因）：`alias.url`/`slot.url` 可以是平台组件、`/fs/cloud` 文件或 `/skills/cloud/{id}` 组件；不设保留路径黑名单（配错用 `?profile=none` 只读默认档恢复）；禁止 `..` 段、外域和 `//` 开头的地址；slot 只挂完整组件，`mode` 取 `override`/`soft`/`append`。
