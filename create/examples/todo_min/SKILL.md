---
name: todo_min
version: 0.1.1
nickname: 待办清单示例
description: 界面与 API 组合示例：待办清单——ui 页面 + tables 声明 + sqlx 接口 + 页面指令 + Host 批量脚本，含行级隔离与自测
keywords: [示例, 待办, tables, sqlx, 数据面, pageDesc, Host, 批处理]
---

# todo_min（最小活 skill 示例）

四件套完整链路：`ui/`（界面）+ `tables/todos.json`（存储声明）+ `api/*.sqlx`（5 条接口）+ `pageDesc` 页面指令。

> **复制改造**：按 `create/references/cloud-package.md` §4 在浏览器 `exec[webjs]` 的 `exec` 脚本里用同源 `fetch` 建包行，再 `grant fs /skills/{id}` 后用 `fs` 工具把本目录内容写到 `/skills/{id}/`；同步修改 frontmatter 的 `name`、`nickname`/`description`。

## 数据面（页面与 AI 共用，行级隔离）

| 接口 | 方法 | 参数 | 说明 |
| --- | --- | --- | --- |
| `{url_prefix}/api/todos` | GET | 无 | 当前用户的待办（≤200 条） |
| `{url_prefix}/api/todo_add` | POST | `id,title,priority,note,created_at` | 新增 |
| `{url_prefix}/api/todo_toggle` | POST | `id,done` | 设完成状态（0/1） |
| `{url_prefix}/api/todo_remove` | POST | `id` | 删除 |
| `{url_prefix}/api/todo_clear_done` | POST | 无 | 删除当前用户全部已完成 |

所有接口按 `{{ctx.user_id}}` 过滤（服务端注入，不可伪造）——每个用户只看/只改自己的数据。表上的 `(user_id, id)` 联合唯一索引允许不同用户使用相同业务 id，同时阻止同一用户重复写入。

AI 调 HTTP 接口示例（在浏览器 `exec[webjs]` Host 上执行顶层 `exec` `script`，同源 `fetch` 自动带当前登录用户 cookie；`vsh` 设备仍可用内建 `curl`）：

```js
const res = await fetch('{url_prefix}/api/todo_add', {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  body: JSON.stringify({id: 'm1', title: '买牛奶', priority: '2', note: '', created_at: '2026-01-01T00:00:00Z'}),
})
if (!res.ok) throw new Error('todo_add failed: HTTP ' + res.status)
const listRes = await fetch('{url_prefix}/api/todos')
if (!listRes.ok) throw new Error('todos failed: HTTP ' + listRes.status)
return {added: await res.json(), list: await listRes.json()}
```

Host 批量写入（在目标 `exec[vsh]` 设备上执行）：脚本读取 JSONL，一次运行提交整批，不要由 AI 逐条发工具调用。`todos.jsonl` 每行是完整的 `todo_add` 参数对象。

```sh
base=${1:?"pass url_prefix"}
while IFS= read -r row; do
  [ -z "$row" ] && continue
  out=$(curl "$base/api/todo_add" -X POST \
    -H 'Content-Type: application/json' -d "$row") || exit 1
  case "$out" in
    *'"code":'*) printf '%s\n' "$out" >&2; exit 1 ;;
  esac
done < todos.jsonl
curl "$base/api/todos"
```

批量循环不是事务；失败前的写入保留。使用稳定业务 id 设计去重，非幂等 POST 不自动重试。

## 页面与指令

打开页面用 `ui(0, "return await open({url: '/skills/cloud/{skill_id}'})")`（`skill_id` 取自 `skills` 工具的 `search/load`）；HTTP 数据面用包返回的 `url_prefix`。

| 指令 | 说明 |
| --- | --- |
| `todo_status()` | 返回 `{ok, total, done}` |
| `todo_add({title, priority?})` | 新增并返回 `{ok, id}` |
| `todo_toggle({id, done?})` | 设完成状态（缺省翻转） |
| `todo_remove({id})` | 删除 |
| `todo_clear_done()` | 清除全部已完成 |

## 自测闭环（AI）

在浏览器 `exec[webjs]` Host 上执行顶层 `exec` `script`（同一脚本里 `fetch` 调数据接口、`ui` 调页面指令）：

```js
const addRes = await fetch('{url_prefix}/api/todo_add', {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  body: JSON.stringify({id: 't-self-1', title: '接口先写一条', priority: '1', note: '', created_at: '2026-01-01T00:00:00Z'}),
})
if (!addRes.ok) throw new Error('api add failed: HTTP ' + addRes.status)

const raw = await ui(0, `
  const opened = await open({url: '/skills/cloud/{skill_id}'})
  const s1 = await win(opened.win_id).todo_status()
  const added = await win(opened.win_id).todo_add({title: '页面再加一条'})
  const s2 = await win(opened.win_id).todo_status()
  return {win_id: opened.win_id, s1, added, s2}
`)
const uiResult = JSON.parse(raw)
const listRes = await fetch('{url_prefix}/api/todos')
if (!listRes.ok) throw new Error('todos failed: HTTP ' + listRes.status)
return {uiResult, stored: await listRes.json()}
// 预期：API 写入后 todos 数量 +1；页面指令执行后 s2.total 比 s1.total +1；读回列表包含两条测试数据
```

批处理另测：在一个 `exec[vsh]` Host 脚本里用 JSONL 写入多条 → 一次 GET 读回；故意在同一用户下提交重复 id → 脚本在错误行停止，后续行不写入。
