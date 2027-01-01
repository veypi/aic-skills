# 可用材料：页面共享服务与调用方式

> 面向不了解平台实现的 AI。告诉你页面里能直接用什么服务、每个服务怎么调、参数和返回长什么样。这些是平台给扩展准备好的现成能力，不要自己重写一套。

## 1. 页面共享服务清单

在页面的 `<script setup>` 里可直接写 `$fs`、`$host`、`$client`、`$auth`、`$os` 等（也可写 `$mod.$fs`；模板里同样可用）。每个服务按**作用域**划分，页面只调接口，**不用管底层走的是本地直接执行、WebRTC 还是允许的转发**：

| 服务 | 作用域与常用方法 |
| --- | --- |
| `$fs` | **文件域（唯一文件入口）**：`readFile(path)`、`writeFile(path, content)`、`list(path)`、`stat(path)`、`mkdir(path)`、`remove(path)`、`move(src, dst)`；`pickFiles({accept, multiple, start})` 弹打开对话框、`pickSavePath({name, ext, start})` 弹另存为对话框（只返回路径，仍需 `writeFile` 写入）；`resolve(path)` 返回 `{url, close()}` 预览租约（用完 `close()`）；`transfer(src, dst)` 跨端复制；`localBase()` 返回当前本地 Host 的树路径前缀 |
| `$host` | **Host 节点域（唯一 Host 入口）**：元数据 `query({})`（返回查询句柄 `q`，`await q.load()` 后读 `q.items`，用完 `q.dispose()`）/ `await $host.load(id)` / `$host.get(id)` / `$host.peek(id)`（列表与 load 已包含当前浏览器自身的 `web_` 虚拟 Host，页面无需自己塞设备列表）；执行 `await $host.exec({host, script, workdir, stdin, timeout})` → `{content, attrs}`（`host` 填目标 Host id，`timeout` 单位是**秒**、默认 60，内部池化复用连接）；`await $host.openTools(hostId)` → `{execCall(script, {stdin, workdir, timeoutMS}), openStream({command, name, onData, onClose}), close(), closed}`（适合画面流/交互会话，用完 `close()`）；`$host.ui({host, tabId, script})` 在目标 Host 上执行 UI 脚本；`$host.fs({host, method, args})` 为按 Host 的 typed fs 接口、`$host.fileClient(hostId)` 返回带字节源/上传能力的 FileClient（普通页面直接用 `$fs` 即可）；`$host.localHostId` 为当前本地客户端 Host id。exec 与 stream 只走本地直执或 Host 间 WebRTC，不经云端中转，**页面绝不自己 new `RTCPeerConnection`、不写是否本机的判断** |
| `$client` | **当前客户端壳本地能力域**（App/桌面壳暴露给本页的 `window.aicHost` 本地桥封装，不是远端 Host，文件读写请走 `$fs`）：`$client.available()`、`$client.supports('nearby'/'clipboard'/'files'/'share')`、`$client.nearby.scan/configure/detach`（近场通信配置）、`$client.call('files_pick', ...)` / `files_save` / `clipboard_write` 等白名单原生方法、`$client.on(event, handler)` / `$client.off(event, handler)` 事件订阅。纯浏览器无原生桥时 `available()` 与 `supports(...)` 均返回 `false` |
| `$auth` | **认证与当前用户域**：`$auth.user`、`$auth.users.get(id)`；账户余额与配额 `$auth.account.get()` / `await $auth.account.load()` |
| `$ai` | **AI 会话与模型域**：`$ai.agents.get(id)` / `load(id, {force:true})`、`$ai.sessions.load({agentId, sessionId})`、`$ai.open({agentId})`（资源名是 `sessions` 不是 `conversations`）；只读目录 `$ai.catalog.tools` / `modelSchemas` / `quotaProviders` |
| `$os` | 打开与窗口：`$mod.$os.open(url)` 按统一规则打开页面路由、`/fs/...` 文件或外部链接（跨应用跳转优先用它，不写包外绝对 `<a href>`） |
| `$skills` | 技能目录查询（我的技能、广场技能） |
| `$message` | 平台通知与确认：`info/success/warning/error(msg)`、`confirm({...})`（取消返回 `false`，不是报错，别写成 `.catch` 分支误判）。技能不自造 toast |
| `<widgets-*>` | 公共组件（全局前缀，直接写标签不要手拼路径）：`<widgets-host-connector>`（选设备）、`<widgets-fs-picker>`/`<widgets-fs-browser>`（选/浏览文件）、`<widgets-viewer-md>`/`<widgets-viewer-json>`/`<widgets-viewer-preview>`（预览） |

### `$fs` 路径规则（必须分清两种写法）

- **内部树路径**（`$fs` 内部状态、历史记录、文件管理器选中项使用）：
  - `/cloud/u/{uid}/...`（云空间，含 `/cloud/skills/...` 等云端目录）；
  - `/{host_id}/...`（某台 Host 的路径；浏览器自身本地存储是 `/<web_host_id>/...`）。
  - 树路径首段固定为 `cloud` 或真实存在的 `host_id`；首段写成不存在的名字会被当成去连那台主机并报连接失败。
- **对外引用 `/fs` URL**（用户消息里的链接、`manifest` opener 传参、页面 `open({url})` 传文件）：
  - `/fs/cloud/u/{uid}/...`、`/fs/{host_id}/...`（含 `/fs/web_<32hex>/...`）。
- **`$fs` 两种都能收**：`$fs.readFile('/fs/cloud/u/.../a.md')` 和 `$fs.readFile('/cloud/u/.../a.md')` 都行，`$fs` 会自动解码 `%20` 等转义并返回归一后的 `file.path`（树路径）。**不要手写正则去 `/fs` 前缀**，否则编码字符会留在文件名里。
- 包目录与包 URL 也是两个地址：fs 工具/`$fs` 的**云端包目录**写 `/skills/{id}/...`（对应树路径 `/cloud/skills/{id}/...` 等按 `$fs` 返回为准），**页面入口和 HTTP 服务 URL** 写 `/skills/cloud/{id}`。

## 2. 四类通信方式：谁对谁说话、怎么写

| 要做什么 | 用什么 | 典型写法 |
| --- | --- | --- |
| 页面调自己包的云端接口 | `$fetch` | `await $fetch('api/todos')` 或 `await $fetch('api/add', {method:'POST', body:{title:'x'}})`（相对地址自动补 `/skills/cloud/{id}/api/`） |
| 页面调其他平台的 HTTP API（仅包 API 前缀有自动身份注入） | 页面内普通 `fetch` / `$mod.$fetch` | 同源 URL 直接调；包外管理接口要求当前登录用户有权限 |
| AI 调页面里的 `pageDesc` 指令或平台窗口/Profile 命令 | **`ui` 指令** | 在目标 Host（caps 含 `ui`）上执行：`await ui(tab_id, script)`（`js`/`webjs`）或 `ui --tab_id N --script -`（`vsh`），内层脚本调 `open` / `win(id).<指令名>(data)` / `profile(...)` |
| AI 或页面调设备命令 | `exec` 工具（按 Host 方言）或 `$host` | `exec[vsh]` 直接写 `<alias> <tool> --flag 值`；页面用 `$host.exec` 或 `$host.openTools` 的 `execCall` |

**身份边界**：
- 页面内 `$fetch`、浏览器 `exec[webjs]` 的同源 `fetch` 带的是**当前浏览器登录用户**身份；`vsh` 内建 `curl` 只对 `/skills/cloud/{id}/api/...` 注入调用方身份。
- `user_id`、`skill_id` 由服务端注入，客户端传同名参数无效（也不会因此越权）。
- 身份来自连接本身，**任何工具参数都不能用来冒充别人的 `user_id`**。

## 3. 页面指令（`pageDesc.commands`）与 `ui` 的对接

页面在 `<script setup>` 里用 `pageDesc = {desc, commands: [...]}` 声明自己暴露的指令。对作者只需记住五条用法规则：

1. **handler 签名** `async (data, ctx)`：`data` 是调用方传的对象（如 `{title: '写周报'}`）；`ctx` 只在需要调用来源上下文时使用，通常不用管。参数字段名建议 camelCase 或有意义的短名（工具协议字段如 `path` 保留原名）。
2. **返回与报错**：直接 `return` 业务对象/数组/字符串（**不要**自己包 `{content: JSON.stringify(...)}`）；失败直接 `throw new Error('清晰的原因')`。AI 在外层经 `ui` 调用时，`ui` 把返回值转成 JSON 字符串正文交回（`JSON.parse` 即得原对象），抛出的错误会作为失败信息返回。
3. **怎么发现**：AI 在目标 tab 执行 `return await commands()` 拿到 `{name, desc, help, call}` 列表，其中 `help` 写清参数格式最可靠——**每个指令都要认真写 `help`**（例如 `"win(id).todo_add({title: string}) -> {ok, title}"`），`name` 在窗口指令里会是 `<win_id>.<指令名>`。
4. **怎么调用**：内层用 `win(win_id).todo_add({title: '写周报'})`（`win(id)` 后写真实指令名；**不要**写死成 `win(id).command(data)`，`command` 只是占位符，平台会把它当成叫 `command` 的指令去找而报「Unknown page function」）。无窗口归属的全局命令（如 `open`、`profile`）直接函数调用。
5. **注册时机**：同页后挂载的同名指令覆盖先挂载的；窗口关闭后对应窗口指令自然不再出现在 `commands()` 中。组件销毁不需要手动去注销指令。

## 4. 文件常用代码片段（页面内直接可用）

```js
// 读文本：兼容返回 string 或 Blob 的情况
readText = async (path) => {
  const r = await $mod.$fs.readFile(path)
  if (typeof r.content === 'string') return r.content
  if (r.content && typeof r.content.text === 'function') return await r.content.text()
  throw new Error('unsupported text content: ' + path)
}

// 弹对话框打开文件（start 可用当前目录，或浏览器本地目录前缀）
const pick = await $mod.$fs.pickFiles({ accept: ['.md', '.txt'], multiple: false, start: currentPath ? parentOf(currentPath) : $mod.$fs.localBase() + '/docs' })
if (pick) {
  currentPath = pick.path
  text = await readText(pick.path)
}

// 另存为：选择器只给路径，文件内容由你写入
const target = await $mod.$fs.pickSavePath({ name: current || 'a.md', ext: '.md', start: $mod.$fs.localBase() })
if (target) await $mod.$fs.writeFile(target.path, text) // 写文件标准签名：(path, content)

// 交付给外部软件用的成品（如打印文件、视频）直接触发浏览器下载
saveBlob = (name, blob) => {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}
```

媒体预览：`const lease = await $mod.$fs.resolve(path)`，把 `lease.url` 赋给图片/播放器，关闭或换图时 `lease.close()`。

## 5. 权限与安全边界

- 设备上的自定义命令/服务是否需要授权由设备策略决定：需要时用户或 AI 经 `grant cmd <alias>` / `grant fs <路径>` 走平台授权流程，不在技能里自行绕过。
- 技能服务默认在设备沙箱里运行；`no_sandbox` 只能由设备所有者设置，包声明和工具参数都不能开启免沙箱。
- AI 经 `exec` 调用失败时先看错误正文：权限类（`permission_denied` 或提示需要 `grant`）走授权流程；离线/超时类先确认目标 Host 是否还在线（`list_hosts`），不要盲目重复写操作。

## 6. 调试与排错

- **页面挂载失败**：页面区域会出现红色 `[vhtml] ... failed` 提示框，点开或读文本能看到具体模板错误。
- **浏览器控制台与日志**：开启 `localStorage.debug = 1` 后能看到更多运行时日志。
- **AI 发现指令为空**：先确认 `ui(tab_id, ...)` 的 `tab_id` 指向的是目标窗口所在的 tab（先用 `tabs()` 查每个 tab 的 `windows`），再确认目标窗口里的页面已完成加载（刚 `open` 后页面正在异步加载，可稍后重试一次发现）。
- **刷新某个窗口**：内层 `ui` 代码里调用 `reload({id: win_id})`（省略 `id` 时刷新当前活动窗口）。注意在 `ui` 内层直接写 `reload({id: win_id})`，页面脚本里的变量名按你的上下文替换。
