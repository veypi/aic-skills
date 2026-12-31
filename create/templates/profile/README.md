# typed Profile 模板

档案 = 一份 typed registry + layout JSON 文档，存用户云空间 `/u/{uid}/.profile/<name>.json`。

| 文件 | 用途 |
| --- | --- |
| `default.json` | 空档（什么都没改）——新桌面的起点 |
| `alias.json` | 恒等 alias 安全占位；真替换时改成现存且接口兼容的平台组件 |
| `slot.json` | 给真实 `actions` 插槽追加一个可交互组件（append + config） |
| `openers.json` | 有序打开规则表示例（数组顺序 = 优先级，第一个命中生效；合并进 `registry.openers`） |

使用 slot 模板前，先把**完整 HTML 组件**（含 `html/head/body` 与 `script setup`）写到 `/u/{uid}/slot.html`，并把 JSON 里的 `{uid}` 换成实际 uid；slot URL 保持 `/fs/cloud/u/{uid}/slot.html` 形态。用户 FS 组件属于 AIC 根模块，直接使用 `/ai/...`，不加 `@`。组件必须在 `<script setup>` 里预声明 `config = {}` 和要接收的 `vbind` 字段（如 `session_id = ''`），否则对应 props 不会进入 `$data`。

写好后让 AI 执行（页面上下文）：

`exec _host=page` 的 `script` 是 async JavaScript 函数体：

```js
const before = await profile({action: 'inspect'}) // saved / effective / rejected / slots / effectiveSlots（含逐规则 hit）
await profile({action: 'apply', name: '<name>'})   // 热切档，不默认整页 reload
return before
// 需要固化当前桌面时另调：await profile({action: 'save', name: '<name>'})
```

约束（越界必被拒，详见 [../../references/ui-profile.md](../../references/ui-profile.md)）：alias/slot 目标 URL 可为平台组件、用户 `/fs/cloud` 文件或 `/skills/cloud/{id}` 组件；
不设保留路径黑名单（用户愿意替换的路径都能换）；slot 只挂完整组件，支持 override/soft/append 与 config，旧纯结构片段不再支持；
目标 `url` 禁 `..` 段、外域和 `//` 协议相对地址。路径合法不代表组件接口兼容，真替换前必须自行确认 props/events/公开方法。
