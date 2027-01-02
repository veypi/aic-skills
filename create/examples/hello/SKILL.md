---
name: hello
version: 0.1.0
nickname: Hello 示例
description: 最小技能界面示例：计数器页面 + 三条页面指令，演示完整 vhtml 文档、@container 窗口响应式、双语与 AI 指令闭环
keywords: [示例, ui, pageDesc, vhtml, 计数器]
---

# hello（最小界面示例）

最小可用形态：`SKILL.md` + `manifest.json`（`ui.pages`）+ `ui/index.html`，无数据面。
演示两件事：vhtml 页面骨架（含 `@container` 窗口响应式）+ `pageDesc` 页面指令（AI 通过 `ui` 在目标 tab 内层用 `win(win_id).<指令名>(data)` 调用）。

> **复制改造**：按 `create/references/cloud-package.md` §4 在浏览器 `exec[webjs]` 的 `exec` 脚本里用同源 `fetch` 建包行，再 `grant fs /skills/{id}` 后用 `fs` 工具把本目录内容写到 `/skills/{id}/`；同步修改 frontmatter 的 `name`、`nickname`/`description`。

## 使用（AI 操作步骤）

`skill_id` 取自 `skills` 工具的 `search`/`load` 结果（不是包名）。先用 `list_hosts` 找一台在线、带 `exec[webjs]` 的浏览器，对其调用 `exec`（`_host` 填它的 `id` 或 `ref`）：

```js
// 外层 script（exec[webjs]）：页面指令放进 ui 的内层脚本执行
const raw = await ui(0, `
  const opened = await open({url: '/skills/cloud/{skill_id}'})
  const available = (await commands()).map(c => c.name)
  const before = await win(opened.win_id).hello_status()
  const increased = await win(opened.win_id).hello_inc({by: 3})
  const reset = await win(opened.win_id).hello_reset()
  return {win_id: opened.win_id, available, before, increased, reset}
`)
return JSON.parse(raw)
```

如果目标页面已打开，也可以先用 `await tabs()` 查全部 tab 的 `windows`，按 `url`/`title` 找到 `win_id` 所在的 `tab_id`，再 `ui(tab_id, ...)` 直接调 `win(win_id).hello_inc({by: 1})`，不用重复开新窗。

## 文件说明

- `ui/index.html`：完整 vhtml 组件（完整 HTML 文档 + `<script setup>`）；状态与 `pageDesc` 指令都在 setup 里声明。
- `ui/langs.json`：中英文界面与指令文案，由 `vhtml i18n scan/add` 维护。
- 无 `tables`/`api`：需要数据面时参考 `examples/todo_min`。
