---
name: cua
version: 1.4.3
description: 通过设备上的 CUA 驱动操作桌面电脑（macOS/Windows/Linux）的应用、原生窗口与浏览器，并提供实时桌面画面查看与人工控制界面。
---

# CUA 桌面与浏览器自动化

CUA 操作用户电脑的真实桌面：读窗口无障碍元素、点击、拖拽、键盘输入、剪贴板、系统弹窗与浏览器网页控制；附带实时桌面画面页面供查看与人工接管键鼠。

## 适用边界

- **适用**：桌面电脑（macOS / Windows / Linux）上的原生应用、系统窗口/弹窗、桌面剪贴板与键鼠操作，以及桌面浏览器的网页控制。
- **不适用（请换对应工具）**：
  - **AIC 平台自身界面**：优先用 `ui`/`tabs` 页面指令直接调页面逻辑（更准、更快、不受遮挡与分辨率影响）。
  - **纯 Web 浏览器 Host（`exec[webjs]`）、手机（`exec[js]`）、ESP32（`exec[cmd]`）与云端 `cloud`**：这些目标没有桌面 `cua` 命令，不要在其上执行 `cua`；只选 `list_hosts` 里在线的桌面电脑 Host。

## 1. 开始前准备（目标 Host、权限与包内驱动）

1. **选目标**：`list_hosts` 选在线的桌面电脑 Host（`caps` 含 `exec[vsh]`），`_host` 填它的 `ref` 或完整 `id`，后续同一任务沿用同一台 Host。
2. **确认命令可用**：在目标 Host 执行 `cua`（无参列出真实工具与 flag 摘要）。
   - `cua` 启动器与 `cua_cast` 输入桥只使用**本技能包自带的驱动**（包内 `aic_cua/` 目录中的驱动程序；设备属主显式设置 `AIC_CUA_BUNDLE_DIR` 时改用该发行物目录下的驱动，仅当设备属主显式配置了 `AIC_CUA_DRIVER_PATH` 时才使用指定路径），**绝不回退查找系统 PATH 或系统应用目录里的其它 CuaDriver**。
   - 如果报错 `bundled driver missing`：说明设备上的包安装/定版不完整，包内驱动未释放——按 §5 在本设备完成包内构建或让设备属主用正确桌面发行包重新定版，**不会用系统里的其它版本顶替**。报需要 `grant cmd` 权限时按平台流程申请。
3. **桌面权限与免沙箱**：
   - 桌面自动化若被沙箱或权限拒绝：确认 `cua` / `cua_cast` 运行配置已授予免沙箱（提权项，需设备属主或人工审批通过）：
     ```sh
     commands config cua --no-sandbox
     commands config cua_cast --no-sandbox
     ```
   - macOS 先做一次只读权限检查（用 `--input` 传 `false`，避免反复弹系统授权框）：
     ```sh
     cua check_permissions --input '{"prompt":false}' --json
     ```
     看返回 `accessibility` / `screen_recording` 是否为 `true`；为 `false` 时让用户在系统设置中给驱动返回里 `source` 指定的应用授权后再继续（不要空屏幕盲点）。

## 2. 调用方式与参数规则（统一 `exec`）

AI 一律通过平台 **`exec` 工具**调用：

| `exec` 参数 | 填法 |
| --- | --- |
| `_host` | 目标桌面电脑 Host 的 `id` 或 `ref` |
| `script` | vsh 命令行，如 `cua list_windows --app Safari --json` |
| `stdin` | 脚本里用了 `--input -` 或 `--<flag> -` 时填对应文本内容 |

**先查后调（工具参数唯一权威是当前 schema）**：
- `cua`（无参）：看工具清单与 flag 摘要；
- `cua <工具名> --help`：看单个工具的完整参数表、取值枚举与调用示例——**拼参数前先查它**；
- `commands info cua --schema`：需要原始 JSON Schema 时查。

### 参数拼写速查

| 参数类型 | 写法 | 注意 |
| --- | --- | --- |
| 字符串 / 数字 / 整数 | `--pid 123`、`--window_id 456`、`--key return` | 字段名下划线照写（写 `--window_id`，不要写 `--window-id`） |
| 布尔 | `true` 可裸写 `--include_text`；传 `false` 放 `--input '{"prompt":false}'` | 想传 `false` 不要只裸写布尔 flag（裸写代表 `true`） |
| 数组 / 对象（如 `modifiers`、`target`、`coordinate_space`、`args`） | 放 `--input` 的 JSON 对象里：`--input '{"key":"c","modifiers":["cmd"]}'` | 不要写 `--modifiers '["cmd"]'`（数组/对象不走普通 flag 映射） |
| 数组/对象与标量混传 | `--input '{"pid":123}' --window_id 456` | 同名 flag 覆盖 `--input` 里的同名字段；`--input` 不能与 `--input -` 同用 |
| 长文本（代码、长文本输入） | `--<参数名> -` 配 `exec` 的 `stdin`（如 `--text -`） | stdin 只消费一次：`--input -` 与 `--flag -` 不能同时用；`--flag=-` 表示字面量 `-` |

### 结果、退出码与输出截断

- 返回为工具执行结果：`content` 含文本块/图片块，`structuredContent`（如有）为结构化对象。**截图以图片形式直接出现在返回里**，直接看图判断界面，不要把 base64 当文本抄出或解析图片数据字段。
- 退出码：**2 = 参数错**（报错会列出可用 flag，例如 `unknown flag ... (mappable: ...)`，按提示或 `--help` 改参数）；**1 = 工具执行失败**（读错误正文按原因处理）。
- 输出截断或大结果：返回提示截断时不要把半截文本当完整 JSON 解析；改用 `query` 筛选关键词、`tree_format` 控制结构格式、`region` 局部裁剪、`max_image_dimension` 缩小图片或命令级 `--image-preview 1280x720`（支持哪些参数看该工具 `--help`）。

## 3. 当前工具集与参数用法（以 `cua <tool> --help` 为准）

典型工具分类（用 `cua` 无参核对当前设备是否齐全）：

- **观察与诊断**：`list_apps`、`list_windows`、`get_window_state`、`get_desktop_state`、`check_permissions`、`health_report`
- **应用与窗口**：`launch_app`、`kill_app`、`bring_to_front`、`set_window_frame`、`invoke_menu`
- **输入与控件**：`click`、`hover`、`drag`、`type_text`、`press_key`、`scroll`、`set_value`
- **浏览器控制**：`get_browser_state`、`browser_prepare`、`browser_cdp`
- **辅助能力**：`agent_display`（虚拟屏）、`clipboard_read`、`clipboard_write`、`set_agent_cursor`、`get_agent_cursor_state`、`start_session`/`get_session`/`list_sessions`/`end_session`（会话查询）、`start_recording`/`stop_recording`/`get_recording_state`（录制）、`get_config`/`set_config`、`run_steps`（批量步骤）、`parse_visual_regions`（需对应扩展，未装时调用会明确报错）

### 核心使用技巧

- **窗口定位**：`get_window_state` 的 **`pid` 与 `window_id` 必填**（先 `list_windows` 拿准；报 `window_not_found` / `window_pid_mismatch` 时重查两个值，系统 Open/Save 对话框的属主 pid 可能与 App 主进程不同）。用 `query` 筛元素、`since` 读差分、`tree_format`（`markdown`/`elements`/`both`）、`region` 裁剪来缩小大树返回。
- **元素句柄 `element_token`**：动作优先传 `element_token`（如 `<snapshot_id>:11`）。同一窗口再次观察后旧 token 会失效——报 stale/失效时重新 `get_window_state`，不要重发旧 token。
- **坐标换算**：坐标 `x,y` 是**对应目标截图上的像素**（窗口截图对应窗口像素，桌面 `target` 截图对应桌面截图像素）；图片被缩放显示过时按 schema 传 `coordinate_space` 换算回原图；`target` 与 `scope` 参数**不要同时传**。
- **点击 / 悬停 / 拖拽**：
  - `click` 用 `button`（`left`/`right`/`middle`）、`count`（`2` 表示双击）、可选 `hold`（`down`/`up`）与 `modifier`；
  - 悬停统一用 `hover`；拖动 `drag` 传 `from_x/from_y` → `to_x/to_y` 或连续多点 `path`（配 `duration_ms`/`steps`）。
- **文本与滚动**：`type_text` 必填 `text`（长文本走 `--text -` stdin）；下拉框选项或字段值替换优先 `set_value`（必填 `value`，看返回是否已提交成功）。`scroll` 必填 `direction`（`up`/`down`/`left`/`right`），`amount` 齿格数，`by` 取 `line`/`page`；嵌套滚动区传 `element_token` 或定点 `x,y`。
- **快捷键**：`press_key` 传 `key` + `modifiers` 数组（`modifiers` 放 `--input` JSON 里），如 `cmd+c`：
  ```sh
  cua press_key --pid 123 --window_id 456 --input '{"key":"c","modifiers":["cmd"]}' --json
  ```
- **安全拒绝语义**：后台动作若遇会抢占焦点的弹窗会拒绝并返回 `background_unavailable` 与原因/`next_call` 指引——按提示决定升档（如 `delivery_mode` 切 `foreground`）或重读界面，**绝不盲目重放已经可能执行过的动作**。

## 4. 常用任务步骤（直接照做）

### A. 操作一个桌面应用（最稳流程）

1. **找窗口（带过滤条件）**：
   ```sh
   cua list_windows --app Safari --json
   # 或按 pid：cua list_windows --pid 1234 --json
   ```
2. **观察窗口**：`cua get_window_state --pid 1234 --window_id 5678 --json`（大界面在 `--input` 里加 `query`/`region`/`tree_format` 参数缩小结果）。看图确认窗口正确，从元素里挑目标 `element_token`。
3. **动作**：优先 `element_token`：
   ```sh
   cua click --input '{"element_token":"<TOKEN>"}' --json
   cua type_text --input '{"element_token":"<TEXT_FIELD_TOKEN>","text":"你好"}' --json
   # 下拉/已知值优先 set_value：
   cua set_value --input '{"element_token":"<TOKEN>","value":"选项文本"}' --json
   ```
4. **复核**：看动作返回或再 `get_window_state` 确认界面已变化，再进入下一步。token 失效或窗口变了先重读。

### B. 多步任务、`session` 标签与批量

- **不传 `session`（默认最省心）**：单次/少次独立调用直接省略，自动使用默认会话。
- **沿用命名 `session`**：仅在工具 `--help` 列出 `--session` 参数时传同一个短标签（如 `--session job1`），同一台 Host 后续多次 `exec` 调用可沿用同一标签。
  - **只传给声明了 `--session` 的工具**：像 `list_sessions` 的参数是 `--cursor`/`--limit`（分页参数），传 `--session` 会直接报 `unknown flag --session`——查会话列表时直接跑 `cua list_sessions --json` 即可。
  - 若报 `session '...' is live on another connection`：该标签已被另一活跃连接占用，换一个新短标签名或省略 `session`，不要拿同一标签连续重试。
- **批量 `run_steps`**：适合一串固定小步骤（单次最多 64 步、总预算 60s；步骤 `tool` 用输入类工具名，格式 `{tool, args}`，参数细节先 `cua run_steps --help` 核对）：
  - 加 `observe:{}` 可在结尾自动带回一次窗口观察；步骤 token 取自批量前最近一次观察；
  - **依赖前一步展开的新菜单/弹窗**时拆成两段批量、中间重新观察，不要盲写后续控件 token。

### C. 浏览器网页控制（CDP 工作流）

1. `list_windows --app <浏览器名> --json` 拿浏览器窗口 `pid` 和 `window_id`。
2. 绑定窗口（`pid`、`window_id` 必填，可选 `session`、`tab_id`、`include_screenshot`、`query`）：
   ```sh
   cua get_browser_state --pid <PID> --window_id <WID> --session br1 --json
   ```
   拿到该 session 的 `target_id` 与标签页 `tab_id` 列表。
3. 若返回 `browser_consent_required` / `browser_requires_setup`：调 `browser_prepare`（参数对象走 `--input`）：
   - 接管用户已开的浏览器：`strategy` 用 `{"kind":"existing_profile"}`（要求用户已在该浏览器 `chrome://inspect/#remote-debugging` 开启远程调试并在浏览器弹窗里允许连接；是否要求前台按返回提示处理）；
   - 用干净隔离浏览器（不碰用户 profile）：传 `{"allow_launch":true,"profile":{"mode":"isolated_new"}}`。
   - prepare 后重调 `get_browser_state` 完成绑定（若 prepare 已直接返回绑定信息则直接用）。
4. 用 `browser_cdp` 驱动页面：必填 `target_id`、`tab_id`（字符串，按 `get_browser_state` 返回原样传）、`method`，可选 `params` 对象：
   - `Page.navigate`（导航，URL 限 http/https/about:blank）：`cua browser_cdp --target_id <TARGET> --tab_id <TAB> --method Page.navigate --input '{"params":{"url":"https://example.com"}}' --json`（`params` 是经 `--input` 传的 CDP 参数对象）；
   - 输入文本：`Input.insertText`；执行 JS 读 DOM：`Runtime.evaluate`（参数按 `params` schema 传）；
   - 鼠标事件：`Input.dispatchMouseEvent`（具体参数以 `browser_cdp --help` 与 CDP 参数说明为准）。建议先 `cua browser_cdp --help` 看 `params` 的传法再拼第一次调用。
5. 页面跳转后旧元素引用/快照失效要重查；连接或绑定失效时用 `get_browser_state` 刷新绑定再继续，不跨 session 混用旧 `target_id`。

## 5. 实时桌面画面与人工控制页面（给用户用的界面）

打开 `/skills/cloud/cua` 页面（在浏览器 Host 的 `ui` 内层执行 `await open({url: '/skills/cloud/cua'})`，内建包路径即 `/skills/cloud/cua`），可实时查看电脑桌面并亲手用键鼠操作。

**页面用法**：
- 顶栏设备选择器选择在线桌面 Host（需装并启用了 `cua` 与 `cua_cast` 服务），连上自动播放实时画面；只看画面不操作时把控制开关关掉。
- **画质与屏幕**：顶栏画质三档——`省流`（带宽小，弱网优先）/ `均衡`（默认）/ `高清`（大屏细节清晰，支持时自动用 HEVC 硬解）；显示器下拉切换物理屏或虚拟屏，右侧 `+` 按钮添加虚拟屏、垃圾桶按钮删除当前选中虚拟屏（物理屏不可删）。
- **键鼠与剪贴板**：开启控制后鼠标移动/点击/滚轮/键盘直接作用于电脑桌面（非原生连接下普通按键直通远端输入法处理中文，粘贴与被系统截获的 IME 组合兜底走文本注入）；剪贴板工具可把本地文本写入设备剪贴板或把设备剪贴板读回。顶栏诊断按钮复制一份不含画面内容的诊断信息，便于发给 AI 或用户反馈问题。
- **常见连不上处理**：
  - 页面报设备连接失败：确认选的是在线桌面电脑 Host（不是手机或浏览器 Host），且设备策略允许 `cua`/`cua_cast`（必要时 `grant cmd cua` / `grant cmd cua_cast`）；
  - 提示沙箱或权限拒绝：按 §1 给 `cua`/`cua_cast` 配置免沙箱并确认系统辅助功能、屏幕录制已授权给对应宿主应用后刷新重连；
  - 提示浏览器不支持视频解码或解码卡住：在顶栏把画质切到「省流」重试；不要切后台长时间挂着（页面不可见时会自动暂停推流，切回可见会自动恢复）。

**画质预设参数（用户/属主调优用）**：默认档位已配好帧率与清晰度，通常只切档位即可；确需改参数时用 `commands config cua_cast CUA_CAST_PROFILE=saver`（或 `balanced`/`sharp`），编码与码率参数不手改。

## 6. 包内源码构建（仅源码运行且包内缺驱动/二进制时）

标准桌面发行包已预装 `bin/cua`、`bin/cua_cast`、`bin/cua_sck` 与包内驱动目录 `aic_cua/`，**不要手工去系统目录找驱动**。只有当包内缺 `bin/` 二进制或报 `bundled driver missing` 时，在目标桌面设备的 `exec[vsh]` 中补齐：

```sh
# 允许写包目录（按平台审批）
grant fs <设备用户 home 绝对路径>/.aic/packages/cua
cd ~/.aic/packages/cua/src
cp go.mod.example go.mod && go mod tidy
mkdir -p ../bin
go build -o ../bin/cua .
go build -o ../bin/cua_cast ./cua_cast
```

若缺的是 `aic_cua/cua-driver` 驱动文件本身，说明当前设备安装的包资源不完整：请用含 `aic_cua` 驱动资源的完整包重新安装/定版（macOS 的 `cua_sck` 原生采集器也需要随包构建释放）。`cua` 没有包内驱动时只明确报错，不会调用系统里装的其它 CuaDriver。

## 7. 安全守则与验收

- CUA 控制真实电脑：删除文件、发送消息、付款下单、修改系统设置等不可逆或对外可见动作，**必须先征得用户明确同意**。
- 不拿过期截图/旧 `element_token` 盲点；外部副作用动作超时或断连后先只读观察现场，绝不盲目重放。
- 验收：目标 Host 为桌面电脑；`cua` 无参能列工具且 `cua check_permissions --input '{"prompt":false}' --json` 正常返回；跑通一次「过滤找窗口 → `get_window_state` → 一次小操作并复核结果」闭环；浏览器任务按 `get_browser_state` → `browser_cdp`（`--help` 核对参数后）完成一次页面读取或导航。
