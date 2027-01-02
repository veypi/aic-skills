# 接口与数据（云端数据面）

> 面向"不了解平台实现"的 AI。目标：给包加一张表和几个接口，并分清数据面三件**互相正交**的事。

## 0. 三件正交的事

| 维度 | 谁决定 | 规则 |
| --- | --- | --- |
| 谁能打开这个包 | 平台 | 私有包 = owner + owner 建立的关系行；公开包 = 任何登录用户 |
| 谁能调某个接口 | 包作者（文件名） | `api/{get|post}.{name}.@role1.@role2.sqlx`；**不写 `@role` 段 = 能打开包的人都能调**；owner 恒可调 |
| 数据是否按用户过滤 | 包作者（SQL） | 每用户私有数据 → 按 `{{ctx.user_id}}` 过滤；共享数据集 → 不过滤，`user_id` 列当操作员 |

**公开数据集是合法场景**（公开包 + 不过滤 + 读接口不声明角色 + 写接口声明角色）。代价自己权衡：公开包 + 不过滤 = 所有登录用户都能读到全部行；写接口不声明角色 = 任何能打开包的人都能写。

## 1. 表声明

`tables/<表名>.json`：

```json
{
  "title": "示例条目",
  "description": "每行一条属于当前用户的记录",
  "fields": [
    { "name": "user_id", "type": "string", "required": true },
    { "name": "title", "type": "string", "required": true, "description": "显示标题" },
    { "name": "qty", "type": "int", "default": 0 },
    { "name": "status", "type": "string", "default": "todo", "enum": ["todo", "done"] }
  ],
  "indexes": [
    { "fields": ["user_id"] }
  ]
}
```

- 字段名小写 snake_case；类型只可用 `string` / `text` / `number` / `int` / `bool` / `json` / `time`。
- 表支持 `title/description`；字段支持 `title/description/required/default/enum`；`indexes[]` 的每项为 `{name?, fields, unique?}`。需要业务 id 且按用户隔离时，唯一索引应包含 `user_id`，例如 `{"fields":["user_id","id"],"unique":true}`，不要把 `id` 单独做成跨用户全局唯一。
- 表结构演进是惰性 **additive** 迁移：只加字段/索引，不删字段、不改名、不改类型；破坏性重建不是声明式迁移能力。
- **每张表都要有 `user_id` 字段**——写入时由服务端注入；查询是否按它过滤由数据性质决定（§5）。
- 平台**不生成隐式业务主键**。需要 `id` 时可显式使用 SQLite `rowid AS id`，或自行声明 `id`、加上述复合唯一索引并在应用层生成值；不要使用自增列。

## 2. 接口声明

`api/<方法>.<名字>.sqlx`，例如 `api/get.list.sqlx`、`api/post.add.sqlx`。内容是一条 SQL，**取值只认 `{{...}}` 模板**（旧 `:name` / `@name` 已移除，遇到直接报错并给替换写法）。

```sql
-- api/get.list.sqlx
select rowid as id, title, qty from items where user_id = {{ctx.user_id}} order by rowid limit 200
```

```sql
-- api/post.add.sqlx
insert into items (user_id, title, qty) values ({{ctx.user_id}}, {{json.title}}, {{json.qty}})
```

### 2.1 模板命名空间

| 写法 | 来源 | 说明 |
| --- | --- | --- |
| `{{ctx.user_id}}` | 服务端注入 | 调用者；客户端同名参数不可信 |
| `{{ctx.skill_id}}` | 服务端注入 | 注册表 id |
| `{{ctx.user_role}}` | 服务端注入 | 关系行角色（空串 = 普通用户） |
| `{{query.<name>}}` | URL query | |
| `{{form.<name>}}` | urlencoded form | multipart 一律拒绝 |
| `{{json.<name>}}` | JSON body 一级字段 | 嵌套不支持 |
| `{{header.<name>}}` | 请求头 | 大小写不敏感 |

- **来源不合并**：`{{query.x}}` 读不到 body 里的 `x`。命名与 vigo `src` tag 一致（`json` / `form` / `query` / `header`；`path` 不提供——技能 API 路径上没有业务参数）。
- **默认值**：`{{query.kw | ''}}`（`'字符串'` / 数字 / `true` / `false` / `null`）；无默认值且该来源里没这个键 → 400 `missing param query.kw`。
- 值**恒走绑定参数**（绝不拼串）；标识符位置（表名 / 列名 / 排序方向）不能模板化——放那儿会直接语法错误。
- 未解析占位符 = 定义缺陷：未知命名空间、未知 `ctx.*` 变量直接报错。
- 同一个参数可在一条 SQL 里重复引用。
- `json` 字段的绑定值必须是 **JSON 文本**：页面或 AI 传对象/数组前先 `JSON.stringify`，查询返回后再 `JSON.parse`；不要直接绑定对象。

### 2.2 方法与角色门禁

- 方法段只接受 `get` 或 `post`，名字段是接口名；其它文件名不会注册成 API。
- 角色门禁写在**文件名**里：`api/{get|post}.{name}.@role1.@role2.sqlx`——每个 `@role` 段声明一个允许的角色，**多段 = 任一即可**；不写 = 不限。
  - 例：`api/post.move_delete.@parta_admin.sqlx`、`api/get.moves.@parta_admin.@sales.sqlx`
  - 角色名格式 `^[A-Za-z_]{1,32}$`；接口名不含 `.`，所以分段无歧义。
  - **注册名与路由不变**：`get.moves.@parta_admin.sqlx` 的接口名仍是 `moves`、路由仍是 `/api/moves`。
  - 同一 `(method, name)` 只允许一条 entry（重复 = 包契约非法）；需要「仅某角色可见的字段」用 `{{ctx.user_role}}` 在 SQL 里条件返回。
  - 判定：owner 可访问任意 api；否则 `user_role` 须命中其一；不满足 → **403**（包不可见仍是 404）。

### 2.3 返回形态

查询返回 `{ rows: [...] }`（空结果也是 `rows: []`）；写入返回 `{ rows: [], affected?, last_insert_id? }`（`affected` / `last_insert_id` 为零值时省略）。`get` 单次最多 1000 行，超出带 `truncated: true`。

## 3. 怎么调

### 3.1 页面与 AI

**页面里**（相对地址，前缀自动补）：

```js
const r = await $fetch('api/list')                                   // GET → {{query.*}} / {{ctx.*}}
await $fetch('api/add', { method: 'POST', body: { title, qty } })    // POST body → {{json.*}}
await $fetch('api/list', { params: { type: 'CPU', limit: 20 } })     // params → {{query.*}}

// 原始请求体与二进制下载（$fetch 由包固定 env.js 提供）：
await $fetch('api/import', { method: 'POST', rawBody: bytes })       // rawBody 原样作 body，不 JSON 序列化；Content-Type 需自己放 headers
const buf = await $fetch('api/export', { responseAuto: true })       // 响应 Content-Type 为 application/octet-stream 时返回 Uint8Array
```

- `params` 拼到 query（跳过 `null`/`undefined`，已有 query 或 `#hash` 也能正确拼接）；`body` 在非 GET 请求里自动 `JSON.stringify` 并补 `Content-Type: application/json`。传 `Uint8Array` / `Blob` / 原始字符串等用 `rawBody`（`rawBody` 优先于 `body`，平台不代设 Content-Type）。
- `responseAuto: true` **只在**响应 `Content-Type` 为 `application/octet-stream` 时返回 `Uint8Array`；其它类型（如 JSON 或 `application/pdf`）仍走 `r.json()`，二进制接口若要前端拿 `Uint8Array` 需让响应带这个类型。
- 非 2xx 抛 `Error`：带 `e.status`（HTTP 状态码）与 `e.code`（响应 JSON 的 `code`，无则 `undefined`），`message` 依次取 `d.message`、`d.error`（字符串或 `d.error.message`），都没有则 `HTTP <status>`。包内 `$fetch` 不做认证刷新重试（重试刷新是平台根壳专属）。

**AI 在浏览器里调技能 API**（同源请求自动带登录 cookie）：用 `list_hosts` 找到在线浏览器（`caps` 含 `exec[webjs]`），对该 Host 调 `exec`，`_host` 填它的 `id` 或 `ref`，顶层 `script` 就有 `fetch`。此处的 `{url_prefix}` = `/skills/cloud/{skill_id}`：

```js
const listRes = await fetch('{url_prefix}/api/list')
if (!listRes.ok) throw new Error('list failed: HTTP ' + listRes.status)
const addRes = await fetch('{url_prefix}/api/add', {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  body: JSON.stringify({title: 'x', qty: 1}),
})
if (!addRes.ok) throw new Error('add failed: HTTP ' + addRes.status)
return {list: await listRes.json(), added: await addRes.json()}
```

### 3.2 Host / Pod 脚本直接调用

Host 与 Cloud/Pod 的 exec/vsh **内建 curl** 也支持 `{url_prefix}/api/...`：相对地址自动指向平台，身份来自当前设备或 exec 会话，`{{ctx.*}}` 仍由服务端注入。不要手工塞 cookie/token 或 `user_id`。

```sh
exec _host=<设备ID>       # 或 cloud（Pod）
curl '{url_prefix}/api/list?type=CPU&limit=20'        # → {{query.*}}
curl '{url_prefix}/api/add' -X POST -H 'Content-Type: application/json' \
  -d '{"title":"来自设备脚本","qty":1}'                # → {{json.*}}
```

这里说的是 **exec/vsh 内建 curl**，不是任意系统终端里的 `/usr/bin/curl`；后者不会凭相对路径自动获得平台地址和身份。这个能力只覆盖 `/skills/cloud/{skill_id}/api/...`，不代表 `/api/skills` 等平台管理接口也能从 Host/Pod 调用。

### 3.3 一个脚本批量处理与写入

批量场景让脚本读取 JSONL、扫描目录或循环计算数据，再逐条 POST；**不要由 AI 为每行分别发一次工具调用**。每行必须是独立、完整的 JSON 对象，脚本用变量传 `-d`，不要把业务文本拼进 shell 源码。

```sh
# items.jsonl：每行一个完整 JSON；base 由调用者传入，避免写死 skill_id
base=${1:?"usage: sh batch.sh /skills/cloud/<skill_id>"}
while IFS= read -r item; do
  [ -z "$item" ] && continue
  out=$(curl "$base/api/todo_add" -X POST \
    -H 'Content-Type: application/json' -d "$item") || exit 1
  case "$out" in
    *'"code":'*) printf '%s\n' "$out" >&2; exit 1 ;;
  esac
done < items.jsonl

curl "$base/api/todos"       # 完成后一次读回校验
```

- curl 进程退出码为 0 不等于业务成功；响应里的 `code` 也要检查。写入接口可再按契约检查 `affected`。
- 默认顺序执行，失败即停并打印原始响应；不要在原因不明时并行写或静默跳过。
- 当前 SQLx 是**一次请求执行一条 SQL**，批量循环不是自动事务：第 N 条失败时，前 N-1 条已写入。
  需要幂等重跑时由应用生成稳定业务 id 并设计去重；**非幂等 POST 不自动重试**。
- “批量上传”指批量提交结构化记录。SQLx 不是通用 multipart/二进制文件上传面；
  大量文件使用平台文件通道或 `pull`/`push`，不要编造文件上传参数。

## 4. 角色

- 角色是**包作者自定义的字符串**（`^[A-Za-z_]{1,32}$`），平台不解释含义；空串 = 普通用户。
- 一个用户一个角色；接口可声明多个角色（多个 `@role` 段）。
- owner 在成员管理页授予角色，**选项来自包内 `api/*.sqlx` 的 `@role` 段**；赋值时后端校验角色必须在包内声明过（外加空串），拼错直接被拒。
- owner 的 `{{ctx.user_role}}` 来自它的关系行（新 owner 行落 `owner`）；owner 可访问任意 api，与角色无关。
- 私有包的可见性 = owner + 持关系行的用户（关系行只能 owner 建立）；公开包 = 任何登录用户。

## 5. 数据性质：每用户私有 vs 共享

| | 查询 | `user_id` 列 |
| --- | --- | --- |
| 每用户私有数据 | **必须**按 `{{ctx.user_id}}` 过滤 | 归属键 |
| 共享数据集（团队台账 / 公开数据集） | **不**按 user_id 过滤 | 操作员（返回里可 `select user_id as operator`） |

组合示例：

- 团队台账 = 私有包 + 共享查询 + 写接口声明角色
- 公开只读数据集 = 公开包 + 共享查询 + 读接口不声明角色 + 写接口声明角色
- 每用户私有数据 = 任意可见性 + 查询按 `{{ctx.user_id}}` 过滤

共享数据集里，改 / 删按业务键（`pid` / `rowid`）定位，不限定操作员——成员可以改别人的记录。页面上用 `$auth.users.get(operator)` 把操作员 id 显示成昵称/头像。

## 6. owner 直连（调试与数据修复）

`.sqlx` 是**给用户端**的接口（作者审过、静态文件）。作者/AI 自己排障时另有一层**管理面直连**：登录 + 只对 owner 开放（非 owner 403、技能不存在 404）。

> **红线**：管理面只能用于你自己的调试与数据修复，**永远不要从 `ui/` 或包代码里调它**——用户端数据只能走 `api/*.sqlx` 的身份与角色语义。

### 6.1 原始 SQL（逃生舱）

用 `exec` 在浏览器 `exec[webjs]` Host 上执行的顶层 `script`（同源 `fetch` 带当前登录用户 cookie，只有该包 owner 调用才会通过门禁）：

```js
const res = await fetch('/api/skills/{skill_id}/tables_sqlx', {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  body: JSON.stringify({sql: 'select title, qty from items order by title desc limit 20'}),
})
if (!res.ok) throw new Error('query failed: HTTP ' + res.status)
return await res.json()
```

- body：`sql`（必填）+ `args`（`?` 位置绑定数组）**或** SQL 内的 `{{...}}` 模板（`{{json.x}}` = 请求体其余字段、`{{query.x}}`、`{{header.x}}`、`{{ctx.*}}`），两者互斥。旧 `params`（`:name` 命名绑定）已移除。PostgreSQL 由平台把 `?` 重绑定为 `$1..$n`。
- **单语句 + 首词白名单**：
  - `SELECT` / `WITH` / `EXPLAIN` → 只读路径，最多 1000 行（超出 `truncated: true`）；外部数据库在只读事务中执行。
  - `INSERT` / `UPDATE` / `DELETE` / `REPLACE` → 读写路径，返回 `affected` / `last_insert_id`；`REPLACE` 不是 PostgreSQL 语法，PG 的 `last_insert_id` 返回 0。
  - 其它（DDL、`PRAGMA`、`ATTACH`、事务）→ 400；表结构变更仍归表声明 + additive 迁移。
- 返回 `{rows: [...], truncated?, affected?, last_insert_id?}`；平台不生成隐式业务主键，SQLite 行句柄 `rowid` 不适用于外部库。

### 6.2 结构化行后台（不想手写 SQL 时）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/skills/{skill_id}/tables/{table}` | 列行：`page` / `size` / `sort`，其余 query 键当等值过滤 |
| POST | `/api/skills/{skill_id}/tables/{table}` | 插行（JSON 对象） |
| GET / PUT（PATCH 同义） / DELETE | `/api/skills/{skill_id}/tables/{table}/{rowid}` | 单行读/改/删，行句柄即 `rowid`；行不存在 404 |

- 平台通用行后台依赖 SQLite `rowid`，因此结构化行 CRUD 只对 SQLite 实例开放；PostgreSQL/MySQL 实例用 `.sqlx` 或 owner 原始 SQL 管理数据。

### 6.3 坑

- 写 CTE（`WITH … DELETE/UPDATE`）在 SQLite 会被只读连接拒绝并原样报错——改写普通 `DELETE`；外部数据库由只读事务拒绝写入。
- SQLite 管理面看不到 `PRAGMA` / `sqlite_master`（被白名单挡）；只能在平台内部直连物理库 `/skills/{skill_id}.sqlite`（包目录外，版本交换不动它）排障，那不是给包代码用的路径。
- 调试接口的行为要跟 `.sqlx` 对齐验收：接口里能查到的行，行后台/原始 SQL 也应一致——不一致就是身份或角色用错了。

## 7. SQL 书写规范

- 数据库是**技能实例配置**，不在包文件或 `manifest.json` 中声明：owner 在平台「管理数据」页选择 SQLite / PostgreSQL / MySQL 并填写外部 DSN；新实例默认 SQLite。DSN 保存后不回显，也不会随 fork 或发布复制；Driver 为 SQLite 时任何 DSN 都不生效，库文件只能位于平台约定路径。
- **运行时默认是每个技能实例自己的 SQLite 库**；包内 SQL 仍按实例所选驱动的方言书写，不要假设一套 SQL 在三库完全等价。
- **禁字符串拼接 SQL**（`{{...}}` 模板绑定是唯一传参方式）；字段与表名用小写下划线，查询字段明确列出（不要 `select *`）。模板和 `args` 统一用 `?` 绑定，PostgreSQL 由平台重绑定为 `$1..$n`。
- 禁多语句；表结构走声明式 additive 迁移，**不要在 sqlx 里写 DDL**——这是作者与审核红线，不要依赖运行时是否恰好拦截。
- 不使用自增列；需要业务主键时按 §1 自行声明并生成。`rowid` 与平台通用行后台只在 SQLite 可用；PostgreSQL 不保证 `last_insert_id`，需要新行标识时用 `returning`。
- 分页用 `limit {{query.limit | 20}} offset {{query.offset | 0}}`（值恒为绑定参数）；总数可用窗口函数 `count(*) over () as total` 随行返回。

## 8. 常见坑

1. 私有数据忘了 `{{ctx.user_id}}` 过滤 → 跨用户可见，审核与安全双重问题。
2. 试图用客户端传的 `user_id` / `user_role` → `ctx` 命名空间恒由服务端覆盖。
3. POST 接口写 `{{query.x}}` 但调用方用 body 传参 → 400 `missing param query.x`（来源不合并）。
4. `select *` → additive 加列后返回形状悄悄变化，还可能多取不需要的数据；始终明确列名。
5. 一次拉全表 → 慢且危险，加 `limit`。
6. 接口名只可用小写字母/数字开头，后续可含小写字母、数字、`_`、`-`；与页面指令统一使用一种风格（本手册示例用 snake_case）。
7. 依赖数据库时钟或方言函数会让接口行为难测；时间值优先由调用方用参数显式传入。
8. 声明了 `@role` 但没人被授予 → 除 owner 外没人能调；改了文件名里的角色段会让已授予的角色失效。

## 9. 验收

- 建包后接口能通：GET 返回 `{ rows: [...] }`，POST 写入成功。
- 有设备批处理时，在一个 Host/Pod 脚本里完成多条写入并一次读回；制造一条可预期失败，确认脚本停止、错误可见且后续行未写入。
- 私有数据包：换一个账号调用，**看不到**上一个账号的数据。
- 角色门禁：声明了 `@role` 的接口，无该角色的调用者拿到 403，owner 与持角色者正常。
- 参数非法时返回可读错误，不 500 白屏。
- 包内没有真实用户数据（公开库从空开始）。
