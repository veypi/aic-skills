---
name: notes
version: 0.1.0
nickname: 笔记示例
description: 文件驱动型示例：通过统一 $fs 打开、新建、编辑和另存 Markdown，提供最近记录首页与页面指令，演示 AI 写文件、页面读取展示的协作模式
keywords: [示例, 文件, $fs, markdown, 指令, 最近记录]
---

# notes（文件驱动示例）

内容以用户选择的文件为准，不建数据库，也不维护应用私有目录或项目库。首页提供「打开 / 新建 / 最近记录」；编辑器可保存、另存为或关闭回首页。最近记录只在 localStorage 保存少量 `$fs` 树路径与时间，移除记录不会删除文件。

这是文件型 UI 的最小版：**AI 用 `fs` 工具写文件 → 通过 `ui` 调页面指令打开；用户页面编辑 → 保存落盘**。`$fs` 可直接接收 `/fs` URL，内部当前路径使用文件结果返回的树路径。

> **复制改造**：按 `create/references/cloud-package.md` §4 在浏览器 `exec[webjs]` 的 `exec` 脚本里用同源 `fetch` 建包行，再 `grant fs /skills/{id}` 后用 `fs` 工具把本目录内容写到 `/skills/{id}/`；同步修改 frontmatter 的 `name`、`nickname`/`description`。

## 页面与指令

先用 `exec` 在浏览器 `web_` Host 上执行外层 `await ui(0, "return await open({url: '/skills/cloud/{skill_id}'})")` 打开页面（`skill_id` 取自 `skills` 工具的 `search`/`load`）；页面指令都在 `ui` 的内层脚本里通过 `win(win_id).<指令名>(data)` 调用：

| 指令 | 参数与返回说明 |
| --- | --- |
| `notes_status()` | 返回 `{ok, ready, current, dirty, recent}`，其中 `recent` 是记录数 |
| `notes_recent()` | 返回最近记录 `{ok, items}`；它只是历史索引，不是目录文件清单 |
| `notes_open({path})` | 打开 `/fs/...` 引用或 `$fs` 树路径；也可传 `{url}` |
| `notes_new({path})` | 在指定完整路径新建空笔记并打开；页面上的“新建”则通过 `$fs.pickSavePath` 选位置 |
| `notes_save({path?})` | 保存编辑区；传 `path` 时直接写到新位置，缺省写回当前文件 |
| `notes_close()` | 关闭当前文档并返回首页；AI 显式调用即表示接受丢弃未保存草稿 |

## AI 协作范式

第 1 步：用 `fs` 工具（`_host: "cloud"`）把 Markdown 写到云空间 `/u/{uid}/notes/会议记录.md`。
第 2 步：对浏览器 `web_` Host 调 `exec`（`exec[webjs]`），在 `ui` 内层打开页面并读入该文件：

```js
// exec _host = "<web_ 浏览器 id 或 ref>"（exec[webjs]）
const raw = await ui(0, `
  const opened = await open({url: '/skills/cloud/{skill_id}'})
  const res = await win(opened.win_id).notes_open({path: '/fs/cloud/u/{uid}/notes/会议记录.md'})
  return {win_id: opened.win_id, res}
`)
return JSON.parse(raw)
```

用户编辑后点保存，或者 AI 再发一条 `exec`：`ui` 内层执行 `return await win('<上一步返回的 win_id>').notes_save()`。要操作已打开的窗口时先用 `tabs()` 找到该窗口的 `win_id` 与所属 `tab_id`，把 `ui` 的第一个参数换成对应的 `tab_id`。

## 文件说明

- `ui/index.html`：打开/新建/最近记录首页 + 编辑器；演示 `$fs.readFile/writeFile/pickFiles/pickSavePath`、未保存状态和 `pageDesc` 指令。
- `ui/langs.json`：中英文界面文案，由 `vhtml i18n scan/add` 维护。
- 无 `tables`/`api`：数据在文件里，不需要 `sqlx`。
