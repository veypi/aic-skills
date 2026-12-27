---
name: cua
version: 1.4.1
description: 通过设备上的官方 CuaDriver MCP 操作应用、原生窗口和浏览器。
---

# CUA

Pod 经统一 commands 机制拉起本包自带启动器（`src/`，Go）：`cua` 负责定位官方
`cua-driver` 并以 **embedded 模式**运行——先起 `serve --embedded` daemon，再用
`mcp --embedded` 代理把 pod 的 stdio MCP 通道接到 daemon 的私有 socket；独立的
`cua_cast` 负责桌面 H.264/HEVC 画面流（`view`）与低延迟人工输入/控制流（`control`）。工具名、描述、参数、结果全部来自上游；pod 对
cua 没有任何专属代码与配置——本包与普通第三方包同一 manifest 契约，只是作为官方包
随发行预装。

## 安装与构建

Desktop 预装本包并附带预编译的 `bin/cua`、`bin/cua_cast`，以及 macOS 上的原生采集器 **`bin/cua_sck`**
（ScreenCaptureKit 采集 + VideoToolbox 硬编，源码 `cua/native/cua_sck.m`，由 aic-pod `make skill-bin-<darwin-arch>`
用 `xcrun clang` 编译并随包释放，不入库二进制）：pod 启动时自动定版到
`~/.aic/packages/cua`，无需 `commands install` 与 Go 工具链；包随 pod 版本整体更新，
不可 `commands install/update/uninstall`。源码自建的 `cua_cast` 若找不到同目录 `bin/cua_sck`（或
`CUA_CAST_NATIVE=0`），自动回退 FFmpeg 采集，不需要 `cua_sck` 也能工作。

源码运行 pod（没有随包二进制的环境）才需要手动构建：

```sh
# 平台 exec 先允许写设备包目录（本机 owner 终端按本机权限执行）
grant fs <设备用户 home 的绝对路径>/.aic/packages/cua

cd ~/.aic/packages/cua/src
cp go.mod.example go.mod
go mod tidy
mkdir -p ../bin
go build -o ../bin/cua .
go build -o ../bin/cua_cast ./cua_cast
```

## 免沙箱

服务默认在 pod 沙箱里运行，而桌面自动化需要设备级权限（辅助功能/屏幕录制
身份、CuaDriver 自己的状态目录），需要设备 owner 授予免沙箱：

```sh
# 提权项：平台会话需人工批准（未批准会被明确拒绝），本机 owner 直接执行不需要
commands config cua --no-sandbox
commands config cua_cast --no-sandbox
```

Desktop 随包内嵌 **cua-driver 0.76.3 纯二进制**（资源目录 `aic_cua/`，不是独立 app）；预装定版后即注册 `cua`，第一次调用时启动。MyGo 桌面版以 **embedded 模式**运行驱动：`CUA_DRIVER_EMBEDDED=1` + `CUA_DRIVER_HOST_BUNDLE_ID=com.ivec.ai`，**macOS 的辅助功能与屏幕录制授权归 AIC 桌面版（com.ivec.ai）**——用户只授权 AIC 桌面版一次，**没有第二个权限弹窗、没有第二个 CuaDriver 设置项**，与系统已装的 CuaDriver（com.trycua.driver）完全隔离。缺授权时由 AIC 桌面版发起请求，`cua-driver doctor` 诊断。CLI 可安装官方 CuaDriver，或通过 `AIC_CUA_DRIVER_PATH` 指定可执行文件（此时为 standalone 模式，授权归 com.trycua.driver）。屏幕录制权限归真正采集画面的进程（见下文 `cua_cast` 段）。

调用设备在 exec 外层通过 `_host` 选择。默认 `exec_policy:"open"` 下 `cua` 与 `cua_cast`
可直接使用，无需手动 grant；仅设备改为 `exec_policy:"deny"` 或存在对应 deny 规则时，
才需要 `grant cmd <alias>`。工具内部的权限与路径限制由 CuaDriver 执行。原生 fs 的路径规则
不等同于对桌面自动化的隔离。

```sh
cua                              # 工具目录
cua check_permissions --json
cua list_apps --json
cua list_windows --input '{"pid":123}' --json
cua get_window_state --pid 123 --window_id 456 --session work --json
cua get_window_state --help      # 按 inputSchema 渲染参数表
```

标量参数自动映射为同名 flag（如 `--pid 123`）；复杂对象走 `--input JSON`。工具目录用 `cua`（无参），原始 schema 用 `commands info cua --schema`。

`pid`、`window_id` 使用上游枚举结果。动作使用最新观察返回的 `element_token`；同一工作过程沿用同一 `session`。引用失效后重新观察，不能重放可能已执行的动作。参数以当前 `cua <tool> --help` 渲染的官方 schema 为准，不传入自定义 `locator`、`ref` 或 `view_id`。

`--input -` 从 stdin 读取 JSON。命令输出标准 MCP 结果，包含上游 `content`、可选 `structuredContent` 和 `isError`。图片保留为 MCP image 内容，不转换为自定义观察对象。

## 0.76.3 工具与高效用法

驱动 0.76.3 提供 60+ 工具，除基础的 `get_window_state` / `click` / `type_text` 外，推荐：

- **`run_steps`**：多个已知动作一次调用发完并自动带回观察（填多字段+点击+看结果 = 1 次调用），失败即停；是默认的批量动作方式。
- **`run_script`**：循环/分支/重试用一段 JS 一次跑完（QuickJS 沙箱，有超时与调用上限）。
- **`verify_state`**：声明式谓词验证结果（satisfied/unsatisfied/unknown）。
- **观察优化**：`get_window_state` 用 `query` 投影（目标读约 2K 字符 vs 全量 42K）、`since:"latest"` 差分读、紧凑 markdown 树；动作返回的 `element_token` 形如 `<snapshot_id>:N`。
- **`agent_display`**：虚拟显示器，把 app 窗口移到离屏工作。
- **browser 工具**：`get_browser_state` 绑定窗口后 `browser_click/type/navigate`（页面 refs）。
- **其余**：`start_recording`/`stop_recording` 录屏、`get_guide` 按需取指南、`clipboard_read/write`、动作返回的 `hint`+`next_call` 智能纠错。

多步工作沿用同一 `session`；动作用最新观察的 `element_token`，失效后重新观察，不重放可能已执行的动作。完整工具 schema 以 `cua <tool> --help` 与 `commands info cua --schema` 为准。

## 桌面实时画面与人工控制 UI

UI `/skills/cloud/cua` 提供桌面实时 H.264/HEVC 画面与人工控制，没有截图轮询或 `get_window_state`
补图路径。它同时打开两条独立流（在 manifest 的 `cua_cast` 下声明，pod 自动注入各自的 loopback 地址）：

- **`view`**（`command:'cua_cast', name:'view'`，env `CUA_STREAM_ADDR`）：视频画面流。
- **`control`**（`command:'cua_cast', name:'control'`，env `CUA_CONTROL_STREAM_ADDR`）：独立 SCTP stream
  的人工输入与控制命令通道（`CuaControl`，`ui/control.js`），与视频字节队列解耦；control 流断线按
  1s→2s→4s（封顶 5s）退避重连，视频流本身不受影响。

画面只在页面与平台窗口可见时开启；无 WebCodecs 或会话级推流失败直接进入错误状态，不抓截图兜底。
跳帧等 IDR、解码报错时页面主动经 `view` 上行发送 kind=2 CONTROL `{"type":"request_idr"}`（原生编码器立即强制 IDR，
FFmpeg 路径按 ≥2s 限速重启采集换关键帧）。**流式解码期间绝不调用 `decoder.flush()`**——实测 WebKit（WKWebView）
的 `VideoDecoder` 在 `flush()` 后会重置内部关键帧状态，下一帧给 P 帧即同步抛 `DataError: Key frame is required`；
硬解也会把末尾参考帧驻留在内部管道里（静态画面下不一定立即吐尾帧），因此不做逐帧短超时，而是由 `CuaCast.checkStall`
按当前解码代的 `pendingOutputs.size`（reset 即清零）做进展型判断：持续 ≥8 个在途帧且 4s 零解码输出时先重置解码器
并强制请求 IDR，再持续 4s 仍无输出才报 `cast_decode_stalled`（会话级错误，手动重试）。

### 画质档位与 HEVC

顶栏画质三档（`set_profile`，经 control 流双向同步 `settings` 与 `config`）：

| 档位 | 参数（原生/FFmpeg） | 编码族 |
| --- | --- | --- |
| `saver`（省流） | 30fps、3M、最大边 1280 | 默认 H.264 |
| `balanced`（均衡，默认） | 60fps、6M、最大边 1920 | H.264 |
| `sharp`（高清） | 60fps、10M、最大边 2560 | UI 先用 `VideoDecoder.isConfigSupported` 探测 HEVC，支持则 `codec:'hevc'`，否则自动回落 `codec:'h264'` |

H.264 编码串为 `avc1.PPCCLL`，HEVC 为 `hev1.<profile>.6.<tier><level_idc 十进制>.B0`（如 `hev1.1.6.L120.B0`）；
WebCodecs 统一 `hardwareAcceleration:'prefer-hardware'` 解码 Annex B 流（关键帧自带参数集）。owner 若显式设置
`CUA_CAST_ENCODER` 则锁定编码器，档位切换不覆盖它。显式设置的 `CUA_CAST_FPS` / `CUA_CAST_BITRATE` /
`CUA_CAST_MAX_DIMENSION` 也优先于档位预设。

### 采集后端与防休眠

- **macOS 原生（默认优先）**：`bin/cua_sck`（ScreenCaptureKit + VideoToolbox，支持 `--codec h264|hevc`）直接输出
  逐帧 Annex B 记录（`[u8 type][u32 len][payload]`：type 3 显示器快照、type 1 CONFIG、type 2 FRAME），无 FFmpeg
  管道拷贝与 SPS 二次切分；画面静止时 `.idle` 每 500ms 最多补一张保活帧。启动阶段通过 type 3 上报物理显示器快照，
  **`cua_cast` 在采集运行期间绝不另起 `cua_sck --list-displays` 进程调 `getShareableContent`**（实测并发同名
  短生命周期 helper 会让 replayd 掐断正在跑的 SCStream）。
- **FFmpeg 回退**：macOS `avfoundation + h264_videotoolbox` / `hevc_videotoolbox`；Windows `ddagrab + h264_mf`（或
  `hevc_mf`，`output_idx` 支持多屏），失败自动回退一次 `gdigrab`；Linux 支持 `pipewire`（Wayland，需 ffmpeg
  编译带 libpipewire）与 `x11grab`（X11，`DISPLAY`），默认软编 `libx264`/`libx265` 超低延迟参数（也可用
  `CUA_CAST_ENCODER` 指定硬编）。FFmpeg 路径 HEVC 由 Go 侧 SPS 解析器计算编码尺寸与 codec 串，无 AUD 时按
  first-slice 切分 access unit。FFmpeg 需宿主 PATH 中有 `ffmpeg`（或用 `CUA_FFMPEG_PATH` 指定）。
- **防休眠**：有 ≥1 个视频订阅者期间 `cua_cast` 保持屏幕唤醒（macOS 先 `caffeinate -u` 唤醒暗屏再常驻
  `caffeinate -dims`；Windows 锁定线程调 `SetThreadExecutionState`），最后一个订阅者断开时释放。

### control 流协议与输入路径

包头与 `view` 相同 `[u8 kind][u32 payloadLen BE][u64 seq BE][payload]`：

- kind 2 CONTROL（双向 UTF-8 JSON）：上行 `hello{session}`、`set_profile{profile,codec}`、`set_display{display_id,display_index}`、
  `request_idr`、`get_displays{id}`；下行 `settings`、`displays`、`input_ack`、`error`。
- kind 3 INPUT（页面→设备 JSON）：`action` 为 `move`/`click`/`double_click`/`drag`/`scroll`/`type_text`/`press_key`/`hotkey`，
  以及原生直投专用 `mouse_down`/`mouse_up`/`key_down`/`key_up`（带 `code` 浏览器物理键位、`key`、`repeat`）/`release_input`。
  带 `id` 与可选 `capture_id`（采集代次，切档/切屏后递增；不匹配则拒收防误点）。设备回 `input_ack{id, ok, duration_ms}`。

**人工输入不再逐次走页面 `execCall`**：设备端 `cua_cast` 维护一个常驻输入合并队列（move 只留最新、scroll 累加并
结转像素余数，48px 一齿格；上限 64 优先丢最老连续事件），串行经一条**本地常驻 MCP stdio 连接**调用 CuaDriver。
连接目标优先读 `cua` 启动器写出的发现文件（`os.UserCacheDir()/aic-cua/daemon.json`，含 daemon socket 与 driver 路径），
启动官方 `<driver> mcp --embedded --socket <sock>` 连接**同一个 daemon**（共享 TCC 权限身份与 daemon 状态）；发现文件不存在时
回退启动同目录 `bin/cua` 启动器。进程异常退出丢弃旧连接，下次显式输入重建，**绝不自动重放已发出的动作**。

> **跨连接 session 铁律**：CuaDriver 的命名 `session` 严格绑定创建它的那条 MCP 连接租约（传给另一条连接会报
> `session '...' is live on another connection`）。UI 的 `sessionId` 只用于 pod 的 `cua` MCP 连接（`this._call`）；
> `cua_cast` 桥接连接上的前台桌面输入**一律不传 `session` 参数**。同理 `agent_display` 虚拟屏归创建它的 session
> 租约所有，虚拟屏列表由 UI 在 pod 的 `cua` 连接上调用 `agent_display list` 后与物理屏合并，不由 `cua_cast` 代查。

- 动作参数严格匹配 CuaDriver 0.76.3：`target:{kind:"desktop", display_id:"primary"}`（不与 `scope` 同传），
  坐标动作 `delivery_mode:"foreground"` + `post_action_wait:"none"`。
- **错误隔离**：输入失败只回 `input_ack{ok:false}` / `scope:"input"` 提示条并记录输入 RTT，**绝不暂停控制模式、
  不清空队列、不断开视频流**。已移除同帧一次点击后 `coordinateFrameConsumed` 的限制，同一画面帧内可连续点击/双击。
- **多显示器与虚拟屏**：顶栏显示器下拉列出物理屏（名称取 `NSScreen.localizedName`，如 `MateView`）与
  `agent_display` 虚拟屏（`listDisplays` 按 `display_id` 就地标记 `virtual:true`，已删除的虚拟屏不会因 SCK 启动快照缓存而残留）。
  下拉右侧「+」角标显示器按钮为**显式添加虚拟屏**、垃圾桶按钮为**删除当前选中的虚拟屏**（先切回 `primary` 再 `agent_display remove`，
  不自动创建虚拟屏）。
- **原生 CGEvent 直投（macOS 默认，TailRemote 同原理）**：darwin 且 `cgo` 构建下 `cua_cast` 进程内直接 `CGEventPost(kCGHIDEventTap)`
  注入系统 HID 事件（`input_native_darwin.go` + `native_input_darwin.c`，Makefile 对 darwin 原生/交叉构建显式设 `CGO_ENABLED=1`），
  零 MCP 调用、零窗口置顶恢复、**主屏与非主屏（MateView / 虚拟屏）全部支持鼠标坐标点击/按住拖动/像素滚轮与键盘**；C 侧自动维护
  0.48s 连击 `clickState`、按住按钮 Dragged 类型、左右侧修饰键 `flagsChanged`、物理 `code`→`CGKeyCode` 映射，中文/IME/剪贴板文本走
  `CGEventKeyboardSetUnicodeString`；切屏、控制连接断开、画布失焦/模式切换均发 `release_input` / `releaseAll` 防卡键。
  `settings.native_input=true` 下发给 UI：原生模式下直接发送 `mouse_down/up`、物理 `key_down/up` 与文本，底部文本输入条**默认收起**
  （顶栏键盘图标展开剪贴板/常用键工具）。仅当非 macOS、无 cgo 或设 `CUA_CAST_NATIVE_INPUT=0` 时回退 CuaDriver MCP 路径（此时保留
  `display_id='primary'` 限制与非主屏保护）。测试二进制（`.test`）默认禁用原生输入，`go test` 绝不会向桌面注入真实事件。
- **人工交互细节**：支持未按键 hover（25ms 节流）、触控板像素级滚轮（`delta_x`/`delta_y`，服务端余数结转）、
  canvas 本地即时指针环反馈；IME 中文输入与快捷键保留。
- **剪贴板与诊断**：控制栏提供「本地剪贴板→设备」（`clipboard_write`）与「取回设备剪贴板」（`clipboard_read`，填入
  输入框并尝试写本地剪贴板）。顶栏听诊器按钮复制脱敏诊断文本（平台、权限、档位/codec/显示器、收/解/跳帧与关键帧请求计数、
  输入 RTT、最近错误与排障建议；长 token/编码串自动脱敏）。

常用 `cua_cast` 配置（配在 `commands config cua_cast` 下）：

```sh
commands config cua_cast CUA_CAST_PROFILE=balanced        # saver | balanced | sharp
commands config cua_cast CUA_CAST_CODEC=h264              # 初始编码族 h264 | hevc
commands config cua_cast CUA_CAST_FPS=60
commands config cua_cast CUA_CAST_BITRATE=8M
commands config cua_cast CUA_CAST_MAX_DIMENSION=1920
commands config cua_cast CUA_CAST_ENCODER=h264_nvenc      # 锁定具体编码器（Windows NVIDIA 超低延迟）
commands config cua_cast CUA_CAST_NATIVE=0                # 关闭 macOS 原生采集、强制 FFmpeg
commands config cua_cast CUA_CAST_KEEP_AWAKE=0            # 关闭观看期间防休眠
commands config cua_cast CUA_CAST_NATIVE_INPUT=0           # 关闭 macOS 原生 CGEvent 直投，回退 CuaDriver MCP 输入
commands config cua_cast CUA_LINUX_INPUT_FORMAT=x11grab   # Linux 指定 x11grab / pipewire
```

本地 MCP 桥接相关环境（一般自动发现，无需配置）：`CUA_DAEMON_DISCOVERY`（发现文件路径覆盖）、`CUA_DAEMON_SOCKET`
（直接指定 daemon socket/named pipe，配合 `AIC_CUA_DRIVER_PATH`）、`CUA_LAUNCHER_PATH`（回退 `cua` 启动器路径）。

`cua_cast` 使用独立命令授权与免沙箱配置（`view` 与 `control` 都属于 `cua_cast` 别名，共用 `grant cmd cua_cast`
与 `commands config cua_cast --no-sandbox`）。macOS 屏幕录制归 responsible process（Desktop 宿主应用）；
`cua` 启动器参数用 `commands config cua` 调整（`AIC_CUA_DRIVER_PATH`、`AIC_CUA_BUNDLE_DIR` 等），不要与
`cua_cast` 的 `CUA_FFMPEG_PATH` / `CUA_CAST_*` 混配。技能包不维护本地安装状态。

官方说明：https://cua.ai/docs/cua-driver
