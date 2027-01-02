# Host 侧命令、脚本与服务（统一设备命令面）

> 面向不懂平台实现的 AI。Host 可以是 Mac/Windows/Linux 电脑、服务器、iOS/鸿蒙手机、纯 Web 浏览器或 ESP32。给 Host 加能力前先选形态，并看目标 Host 支持哪种脚本方言。

## 1. 四种交付形态怎么选

| 形态 | 什么时候用 | 谁安装/运行 |
| --- | --- | --- |
| **普通脚本**（包内 `scripts/*.sh` 等附件） | 一次性执行、批量处理文件并回写云端 API | 用户自己下载后用解释器运行（平台**不自动安装、不扫描、不启动** `scripts/`） |
| **普通原生命令/CLI** | 用户能自己安装好的独立可执行程序 | 用户按说明书安装；说明书写清安装方式、依赖、路径与调用示例 |
| **包内常驻服务** | 需要跨调用保持连接、窗口、浏览器等状态 | 包根 `manifest.json` 的 `host` 段声明 + `src/` 源码，执行 `commands install <skill_id>` 拉取注册 |
| **第三方现成 MCP 服务** | 用户电脑上已装好第三方 MCP | 用户安装后由 owner 用 `commands add` 或设备配置登记；说明书写清步骤 |

判断标准：**需要跨调用保持状态才做服务；否则写普通脚本或一次性命令**。一个只从 stdin 读一次 JSON 输出的程序不是 MCP 服务。

设备服务的唯一声明位置是包根 `manifest.json` 的 `host` 段（schema 1），官方与第三方包格式完全一样。

## 2. AI 先按 Host 方言写 `exec` / `fs`（别拿错工具格式）

先用 `list_hosts` 查目标在不在线、`_host` 填它的完整 `id` 或 `ref`（4 位数字 ref、`w...` 浏览器 ref、名称均可），看 `caps` 决定 `script` 怎么写。包属性里声明脚本解释器类型的字段是 `exec_lang`（取值 `vsh` / `js` / `webjs` / `cmd`），`host_list` 表格 `caps` 列把它显示为下表的 `exec[...]` 标签：

| `caps` 里的方言 | 支持系统/代表设备 | `exec` 的 `script` 怎么写 | 注意什么 |
| --- | --- | --- | --- |
| `exec[vsh]` | Mac/Linux/桌面 Windows、Cloud（`_host: "cloud"`） | vsh/shell 脚本（多行、管道、`if/for`、内建 `curl`、`commands`、`bg`、`grant`） | 内建 `curl` 支持相对路径并自动注入身份**仅限 `/skills/cloud/*` API**；系统 shell 里的 `/usr/bin/curl` 不具备这个能力。环境变量与文件执行位不跨调用保留 |
| `exec[js]` | iOS、鸿蒙等手机 | 异步 JS 函数体（用 `await`、结尾 `return` 结果；如 `return await phone.battery()`） | **没有 shell、管道、`fetch`、DOM**。查手机能力用 `return await commands()`（这里列的是设备能力，不是网页指令！）；读写手机文件用平台 `fs` 工具，不要在 JS 里编 shell 命令。手机有 `ui` 桥时也可调 `tabs()` / `ui(tab_id, script)` |
| `exec[webjs]` | 纯 Web 浏览器 | 异步 JS 函数体（只有 `ui(tab_id, script)`、`tabs()`、同源 `fetch` 和 `AIC_USERID`/`AIC_SESSIONID`） | 外层**没有裸 `open()`/`win()`/`commands()`**——页面控制一律包进 `ui(0, '...')`；不支持 `stdin`（不要传或忽略） |
| `exec[cmd]` | ESP32 等嵌入式 | **单行命令**：`commands`、`<cmd> --help`、`<name> --flag value` | 不支持管道、多行脚本、`if/for`；没有 `fs`、没有 `ui` |

**AI 读写 Host 上的文件**：优先用平台 **`fs` 工具**（不是 `exec` 里手写 shell `cat`/`find`/`grep`）：
- `action` 只取五种：`read`（`path`、可选 `offset`/`limit`）、`write`（`path` + `content` 整文件覆盖，自动建父目录）、`edit`（`path` + `edits` 精确替换数组）、`ls`（`path` + 可选 `depth`）、`rg`（`path` + `pattern` 或列举模式 + `glob`）。
- `_host` 填 `cloud`（操作云端 `/u/{uid}`、`/skills/{id}` 等）或目标 Host 的 `id`/`ref`；路径用该 Host 上的绝对路径（手机逻辑根从 `/` 开始）。前提是该 Host 的 `caps` 有 `fs`（如 ESP32 没有 `fs` 就不能调）。

## 3. 普通脚本直接批量回写技能 API

设备或云端 `exec[vsh]` 的内建 `curl` 支持 `/skills/cloud/{skill_id}/api/...` 相对地址：自动补平台地址并带上调用方身份。因此「在设备扫一批文件/数据写入云端」最省事的做法是：**写一个脚本循环读 JSONL/文件 → 内建 `curl` POST 到包 API → 最后一次性 GET 读回校验**。

```sh
base=${1:?"usage: sh batch.sh /skills/cloud/<skill_id>"}
while IFS= read -r item; do
  [ -z "$item" ] && continue
  out=$(curl "$base/api/item_add" -X POST \
    -H 'Content-Type: application/json' -d "$item") || exit 1
  case "$out" in
    *'"code":'*) printf '%s\n' "$out" >&2; exit 1 ;;
  esac
done < items.jsonl
curl "$base/api/items"
```

要点：
- 检查 HTTP 成功**不够**：响应 JSON 里带 `"code"`（业务错误码）也要当失败处理，失败即停（退出码非 0），后续行不再写。
- 每次 API 调用只执行一条 SQL，**整个批量循环不是事务**——第 N 行失败时前 N-1 行已经写入。设计稳定业务 id 去重，非幂等写入不盲目自动重试。
- 把 `url_prefix` 当参数或环境变量传入，**不要写死 skill_id**；不传 `user_id`（服务端自己按身份隔离）。
- 普通脚本可以直接用系统 sh/bash 语法写，但要区分：「内建 `curl` 的相对地址与身份注入」只在平台 `exec` 的 vsh 执行环境里有效；用户在自己电脑普通终端跑系统 curl 时要写完整 https 地址并自行处理登录凭据。包 `SKILL.md` 里写清楚运行方式。

## 4. 包内常驻服务声明（`manifest.json` 的 `host`）

与 `templates/device/`、`examples/device_tool/` 配套的最小声明：

```json
{
  "schema": 1,
  "host": {
    "mytool": {
      "run": ["bin/mytool"],
      "protocol": "mcp",
      "idle_timeout": "30m"
    }
  }
}
```

| 字段 | 用法规则 |
| --- | --- |
| `schema` | 固定数字 `1` |
| `host.<alias>` | 服务别名 = 注册后的命令名（调用与授权门都用它），必须匹配 `^[a-z][a-z0-9_-]{0,63}$` |
| `run` | 启动命令数组（如 `["bin/mytool"]`）；包内相对路径会解析到该包的安装目录。**与 `url` 必须且只能写一个** |
| `url` | 远程 MCP 地址（`http` 或 `https`，不能带账号密码 userinfo 或 `#fragment`），写了就必须 `"protocol": "mcp"`，且**不能配 `streams`** |
| `protocol` | `"mcp"`（stdio 或远程 MCP 服务）或省略（空 = 普通进程命令；`protocol` 非空只能是 `"mcp"`） |
| `idle_timeout` | 空闲多久回收（如 `"30m"`，正的时间长度字符串）：**只能用于常驻服务**（MCP 或声明了流的服务），普通一次性命令写了会被拒 |
| `streams` | 可选实时流声明，格式 `{"<流名>": {"address_env": "<环境变量名>"}}`（见 §6） |

**哪些字段写了会直接报错、哪些会被忽略（实用结论）**：
- **直接报错**：`host` 里的 `cwd`、`env`、`no_sandbox`（这些是**设备属主本机运行设置**，只能由设备属主用 `commands config <alias>` 配置，包不能声明）；顶层旧写法 `commands` 或 `streams`；流对象里的旧交叉引用字段 `command`。所以像 `cwd` 这类需求请改由 `run` 程序内部处理（或正文明写让 owner 用 `commands config` 设），不要在 manifest 里写。
- **会被忽略**：其它不认识的新字段会被解析时忽略（方便新旧平台共存），但作者自己别依赖未文档化的字段生效。

**源码入库，二进制不入库**：包内只放 `src/` 源码、`go.mod.example` 与测试文件。**不要放嵌套 `go.mod`**（否则云端嵌入打包会跳过整个目录，包发出去缺源码），也不要提交 `bin/` 编译产物。MCP stdio 程序必须真正实现 `initialize`、`tools/list`、`tools/call`（直接用官方 Go MCP SDK，照抄 `templates/device/src/main.go` 改工具即可）。

**安装与设备侧构建（把这段按真实 alias 写进技能包的 `SKILL.md`）**：

```sh
# 在目标 exec[vsh] 设备上执行：拉取并注册包声明的服务（运行期生效）
commands install <skill_id>

# 云端包只存源码，首次或源码更新后在设备本地编译出可执行文件：
# 注意先给 AI 会话放开包安装目录的写权限（或在 owner 本机终端执行）：
grant fs <设备用户 home 绝对路径>/.aic/packages/<skill_id>
cd ~/.aic/packages/<skill_id>/src
cp go.mod.example go.mod && go mod tidy
mkdir -p ../bin && go build -o ../bin/mytool .
```

若设备拉取外网 Go 模块慢，可提示设置 `GOPROXY=https://goproxy.cn,direct`（包名 `<skill_id>` 与命令别名 `<alias>` 不要混用：安装用 `skill_id`，调用用 `alias`）。

## 5. 第三方命令注册与配置

`commands add mytool -- /absolute/path/to/mytool`（具体参数以目标设备 `commands --help` 输出为准）。`commands add/remove/config` 由设备属主管理；调用门是命令别名本身（权限用 `grant cmd <alias>` 申请）。不要替第三方软件在技能包里做安装状态机。

## 6. 怎么调用服务命令（CLI 参数与 stdin 规则）

安装完成后，正式调用方式就是直接写 **`<alias>` 根命令**（在 `exec[vsh]` 或支持该命令的 `exec[cmd]` 里）：

```sh
mytool                                   # 无参：列出服务有哪些工具及各自 flag 摘要
mytool ping --help                       # 查看 ping 的参数表
mytool ping --json                       # 无参调用，加 --json 输出 JSON
mytool other_tool --name 值 --count 3    # 标量参数直接同名 flag
mytool other_tool --input - --json       # 对象/数组参数走 --input（JSON 对象文本，经 stdin 传入）
mytool other_tool --note - --json        # 长文本参数用 --note - 从 stdin 读该参数的值
```

**参数规则（照 `inputSchema` 推即可）**：
- `string`/`number`/`integer`/`boolean` 标量直接映射成同名 flag；对象与数组不能映射成 flag，必须放进 `--input` JSON 对象里（同名的 flag 优先级高于 `--input` 里的同名字段）。
- `--flag value` 和 `--flag=value` 都行；布尔可直接裸写 `--flag`；空字符串写 `--flag=`；值以 `-` 开头写 `--flag=value`。
- `--<flag> -` 从 stdin 读该参数的值：长文本、代码、prompt 用它，**不要手拼多层引号 JSON，也不要把业务字符串拼进 shell 源码**。注意 stdin 一次调用只能消费一次：`--input -` 和 `--flag -` 不能同时出现；等号写法 `--flag=-` 表示字面量 `-`。
- 保留参数名：`json`、`input`、`image-preview`、`help`、`h` 是命令行框架自己用的，若工具 schema 有同名参数，只能通过 `--input` 传。
- 退出码：**参数写错/缺必填/类型不对 → 退出码 2**（报错文本会列出可用 flag 与候选值，照提示改参数即可）；**工具业务执行失败 → 退出码 1**。检查 `exec` 返回的 `attrs.exit_code` 不要只看文字。

查看原始 `inputSchema`：`commands info <alias> --schema`。不需要额外调试透传开关，统一命令面就是上面这套。

**页面内调用 Host 命令（共享服务 `$host`）**：

```js
const conn = await $host.openTools(hostId)   // hostId 用选中的在线设备 id
try {
  const out = await conn.execCall('mytool ping --json', {})
  if (Number(out.attrs?.exit_code || 0) !== 0) throw new Error(out.content)
  const data = JSON.parse(out.content)
  // 长文本放 stdin，不拼进 script：
  const out2 = await conn.execCall('mytool other_tool --note - --json', {stdin: '用户输入的长文本'})
} finally {
  await conn.close()   // 页面销毁或切换设备时也必须 close，避免连接泄漏
}
```

`$host.openTools` 底层自动选「本地直接执行」（目标就是本客户端 Host）或 Host 间直连通道，页面不需要判断目标是不是本机；若目标不支持直连通道会明确报错——页面如实显示错误即可，exec/stream 不会回退云端 HTTP 中转。只调一次性命令也可用 `$host.exec({host: hostId, script: 'mytool ping --json', stdin: ''})`（返回 `{content, attrs}`，内部复用连接无需自己 close）。

**输出注意**：返回 `content` 里带 MCP 的 `content`/`structuredContent`/`isError` 结构（按工具实际输出解析）。输出过大时会被截断预览，**截断后的文本直接 `JSON.parse` 会报错**——大结果应写入文件再用 `fs` 工具分段读取，或分页查询。

## 7. 实时流（`streams`）：只做画面/音视频等持续流，不拿它当日志

在所属服务的 `host` 条目里内嵌声明（不是单独一个顶层段）：

```json
{
  "schema": 1,
  "host": {
    "mytool": {
      "run": ["bin/mytool"],
      "protocol": "mcp",
      "streams": {
        "view": {"address_env": "MYTOOL_STREAM_ADDR"}
      }
    }
  }
}
```

规则：
- **监听地址由设备端分配、通过环境变量交给服务**：`address_env` 是环境变量名。服务进程启动后用 `os.Getenv("MYTOOL_STREAM_ADDR")` 读到形如 `127.0.0.1:<port>` 的地址，并**在该地址上 `net.Listen("tcp", addr)` 监听**；平台会去连接这个地址做双向字节转发，服务进程只管 accept 连接、按包自己定义的协议读写字节即可。
- 流名与 `address_env` 都必须匹配 `^[A-Za-z_][A-Za-z0-9_]*$`；同一服务内多个流的 `address_env` 不能重复；平台注册时通道标签与已有通道撞名会被拒绝登记。
- **只声明路由不会自动产生画面**：包内服务必须真正监听该地址并实现包自己的应用层协议（消息帧格式、流量控制、错误处理都由包自己定，平台只透明传字节）。URL 型远程 MCP 服务不能配 `streams`。
- 普通 MCP 工具（如本例 `mytool`）**不要配 `streams`**；长任务输出继续走 exec 日志与 `bg list/wait/kill`（用 `fs` 读日志文件），不要滥用流通道。

**页面里打开与使用这条流（`$host.openTools` → `openStream`）**：

```js
const conn = await $host.openTools(hostId)
try {
  const stream = conn.openStream({
    command: 'mytool',           // host.<alias> 的服务别名（不是 skill_id）
    name: 'view',                // streams 里的流名
    onData: (bytes) => { /* bytes 是 Uint8Array；业务分帧由包自己在接收端累积切分 */ },
    onClose: (err) => { /* err 非空表示异常断开；通道关闭即结束会话 */ },
  })
  await stream.ready             // 等流通道打开再开始发数据（连接超时未开会 reject）
  stream.send(new TextEncoder().encode(JSON.stringify({type: 'hello'})))
  // stream.bufferedAmount 是待发送字节数：过大时先暂停发送（如 > 2MB），由 onData/业务节奏节流
  stream.close()                 // 关闭这条流
} finally {
  await conn.close()             // 页面销毁或切换设备时释放连接
}
```

- `onData` 收到的是**原始字节块**（`Uint8Array`），**一次回调不保证对应发送方的一次 `send`**；包的协议要用长度头/分隔符等在接收端累积 buffer 自行切帧。
- `stream.send(bytes)` 参数为 `Uint8Array`（空字节或单包超 64 KiB 返回 `false`）；通道拥塞时返回 `false` 不拆流，调用方稍后重试。
- 流的建立与传输同样由底层自动走本地直连或 Host 间直连通道，页面不感知、不需要自己建任何底层网络连接。

## 8. 验收清单与高频坑

**验收**：
- 包内只有源码、模板与测试，无 `bin/`、二进制或压缩包，无嵌套 `go.mod`。
- 在目标设备完成 `commands install <skill_id>` 与本地构建，能执行 `<alias>`（列出工具）与一次真实调用（如 `mytool ping --json` 返回 `pong`）。
- 页面调用后确实 `close()` 了连接；错误响应与非零退出码没有被当成成功；截断预览没被当成完整 JSON。
- 批处理脚本实测过一次写入多条、读回一致，并故意制造一条坏数据验证脚本在出错行停止。

**高频坑**：
1. 把一次性 stdin JSON 程序写 `"protocol": "mcp"` → 客户端 initialize 握手失败。
2. 以为平台会自动执行 `scripts/` 下的 `.sh` → 不会，必须由用户或 AI 显式解释器运行，并在说明书里写清工作目录与参数。
3. 把 `run` 写成开发者本机绝对路径 → 换台机器就失效；写包内相对路径，差异环境交给 `commands config`。
4. 在 `manifest` 里写 `env`/`cwd`/`no_sandbox` 想预置环境 → 直接报错；交给 `run` 脚本内部或 `commands config`。
5. 业务文本拼进 `exec` script 或 `execCall` 字符串 → 引号转义翻车；长文本用 `--<flag> -` + stdin，对象用 `--input -` + stdin。
6. 忘记 `conn.close()` → 连接句柄越攒越多。
7. 在纯手机 `exec[js]` 里写 shell 命令或 `curl` → 手机方言没有 shell 和 fetch，改用 `phone.*`、`fs` 工具，或交给云端/电脑 `exec[vsh]`。
8. 忘了 `exec[cmd]` 不能写多行与管道 → 嵌入式设备一次只发一条命令。
