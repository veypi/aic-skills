---
name: browser
version: 1.2.19
description: 用设备上的独立 Chrome 实时查看与操作网页：AI 用 browser 命令经 CDP/快照/引用点击与填表驱动浏览器，实时画面页供人观看与键鼠接管。
---

# Browser

设备侧运行一个独立的 Chrome 实例（`browser` 程序），提供 `browser` 命令（MCP 工具）和实时画面交互页面。AI 和用户看的是同一个浏览器实例、同一批标签页，可同时协作。

## 适用边界

- **适用**：在目标桌面电脑上开网页、读 DOM/无障碍树、点击填表、执行 JS、调 CDP、截图；让用户在实时画面页里看着或接手键鼠。
- **不适用**：平台自身界面（优先用 `ui`/`tabs` 指令直接调页面逻辑）；纯 Web 浏览器 Host（`exec[webjs]`）、手机、ESP32 与 `cloud` 上没有本机 Chrome 桌面运行环境时不要用（先 `list_hosts` 选在线桌面 Host）。

## 1. 安装、权限与配置

**预装**：Desktop 与 CLI 发行包预装本包并附带预编译 `bin/browser`，pod 启动时定版到 `~/.aic/packages/browser`；随 pod 版本整体更新，不可 `commands install/update/uninstall`。

**权限**：目标 Host 为在线桌面电脑（`exec[vsh]`）。调用前确认授权：`grant cmd browser`；Chrome 自身沙箱在 Pod 沙箱内常起不来（`ERR_ABORTED`），通常还需设备属主批准免沙箱：

```sh
commands config browser --no-sandbox
```

**常用运行配置**（统一用 `commands config browser KEY=VALUE` 写，`--unset KEY` 撤销，`--sandbox` 恢复沙箱）：

| 配置键 | 作用 |
| --- | --- |
| `AIC_BROWSER_PATH` | Chrome 可执行文件路径（Desktop 自带 Chrome 时自动注入，无需手配） |
| `BROWSER_SECURE_ORIGINS` | 逗号分隔的 http origin，防止 Chrome 把内网 http 站点自动升级到 https（如 `http://localhost:4000`） |
| `BROWSER_WINDOW_SIZE` | 视口尺寸，默认 `1280x720` |
| `BROWSER_PROFILE` | Chrome 资料目录，默认 `~/.aic/chrome-profile`（登录态跨重启保留；同一目录同一时刻只能有一个 Chrome 实例） |
| `BROWSER_HEADLESS` | 默认 `1` 不显示窗口；`0`/`false` 显示可见浏览器窗口 |
| `BROWSER_CDP_URL` | 接入已运行的浏览器（`host:port` 或 URL）。设置后不启动本地 Chrome，关闭只断连绝不杀对方进程。对方必须带 `--remote-debugging-port` 和非默认 `--user-data-dir` 启动（Chrome 136+ 限制） |
| `BROWSER_PROXY` / `BROWSER_CHROME_ARGS` | 浏览器代理地址 / 额外 Chrome 启动参数 |
| `BROWSER_CAST_PROFILE` | 初始画质档位：`saver`（省流）/ `balanced`（均衡，默认）/ `sharp`（高清） |

独立源码环境缺 `bin/browser` 时构建（先 `grant fs <home>/.aic/packages/browser`）：

```sh
cd ~/.aic/packages/browser/src
cp go.mod.example go.mod && go mod tidy
mkdir -p ../bin && go build -o ../bin/browser .
```

## 2. 调用方式与参数规则

AI 一律经平台 **`exec` 工具**在目标桌面 Host 上执行（`caps` 为 `exec[vsh]`）：

| `exec` 参数 | 填法 |
| --- | --- |
| `_host` | 目标桌面电脑 Host 的 `id` 或 `ref` |
| `script` | `browser <tool>` 命令行（例：`browser navigate --url https://example.com`） |
| `stdin` | 用 `--input -` 或 `--flag -` 时传入 JSON 文本（**长 JSON 推荐走 `stdin`**，不用手拼多层引号） |

参数规则与所有平台服务命令一致：标量用同名 `--flag`；对象/数组参数（如 CDP `params`）放进 `--input` JSON 对象；布尔传 `false` 写 `--input '{"wait":false}'`（裸写 `--wait` 表示 true）；**字段名和必填项以 `browser` 无参清单与 `browser <tool> --help` 实时 schema 为准**。失败返回非零退出码，参数错退出码 2。

## 3. 工具面与已核实的参数（以 `--help` 为准）

| 工具 | 主要参数 | 用途 |
| --- | --- | --- |
| `targets` | — | 列出浏览器目标（页面、worker）及其 id、类型、标题、URL |
| `attach` | `--target_id`（必填） | 绑定某页面为后续命令的默认目标（重复 attach 复用） |
| `navigate` | `--url`（必填）、`--target_id`、`--wait`（默认 true，传 false 放 `--input`） | 导航到 URL（默认等文档加载完成） |
| `snapshot` | `--target_id` | 取页面无障碍树与元素引用 `e1`、`e2`…（供 `click`/`fill`） |
| `click` | `--ref`（必填，快照里的引用如 `e3`）、`--target_id` | 点击元素 |
| `fill` | `--ref`（必填）、`--text`（必填）、`--target_id` | 向元素输入文本 |
| `eval` | `--expression`（必填）、`--await_promise`、`--target_id` | 在目标页执行 JS 表达式（Promise 需加 `--await_promise`） |
| `screenshot` | `--target_id` | 截取当前页 PNG 并作为图片返回 |
| `cdp` | `--method`（必填）、`params` 对象放 `--input`、`--target_id` | 发送任意原始 CDP 命令（`--input '{"params":{...}}'`） |
| `dialog_status` / `dialog_answer` | 参数先查 `browser <tool> --help` | 查询与应答页面 alert/confirm/prompt 对话框 |
| `cast_stats` | — | **只读**查看实时画面链路自检数据（订阅者、帧收发与确认计数、当前画质参数、`hints` 排障建议；健康时 `hints` 为 `[]`），不改状态 |

**页面级作用域约定**：页面级工具都接受可选 `target_id`，留空用当前 `attach` 的页面。页面级调用**不会激活标签页或抢占系统窗口焦点**（唯一窄例外见 §4：headless 实时画面切到另一个 target），新建标签也在后台创建；不要试图用它们把窗口拉到前台。元素引用 `ref` 只在最近一次 `snapshot` 内有效，DOM 变化后重新 `snapshot` 再取 `ref`。

**标准操作闭环**（推荐顺序）：

```sh
browser navigate --url https://example.com --json          # 或并行多页面时 --target_id <TID>
browser snapshot --json                                    # 拿无障碍树和 ref
browser click --ref e3 --json                              # 按 ref 点击
browser fill --ref e5 --text "要输入的文字" --json         # 或长文本走 stdin：--text - + stdin
browser screenshot --json                                  # 截图复核结果
```

CDP 例子（对象 `params` 放 `--input`）：

```sh
browser cdp --method Page.navigate --input '{"params":{"url":"https://example.com"}}' --json
# 或在 exec 里写 browser cdp --input - --json，stdin 放完整参数对象 {"method":"Runtime.evaluate","params":{"expression":"document.title"}}
```
（`params` 是对象，只能经 `--input` 传；`--input` 里也可以直接同时给 `method` 和 `params`。）

## 4. 实时画面页面（给用户看的界面）

给用户打开本包界面（内层 `ui` 里 `await open({url: '/skills/cloud/browser'})`）：

- **设备选择**：顶部选在线桌面 Host（需已启用并授权 `browser` 服务）。连上后实时显示浏览器画面，支持鼠标移动、点击、滚轮、键盘与中文输入。
- **画质三档**：`saver`（省流：弱网优先，quality 40、上限 960×540）/ `balanced`（均衡，默认：quality 60、上限 1280×720）/ `sharp`（高清：quality 85、上限 1920×1080）。页面顶栏下拉可切档，多开页面同步档位。
- **诊断按钮**：顶栏诊断按钮复制一份脱敏报告（不含 token/query、不含画面内容，含 `cast_stats` 与排障提示），便于反馈问题。
- **自动节能**：页面不可见或无人观看时自动暂停推流，重新可见时自动恢复；画面随动更新，页面静止不产帧是正常的。
- **选择跟随与刷新入口**：后台轮询只刷新标签列表，不自动切走你当前观看的页面（AI 后台新开标签不会抢画面）；地址栏「重新加载」按钮只重载当前 Chrome 页面；左侧列表顶部的「刷新设备列表」按钮才负责断线重连/重开画面流与刷新设备标签列表（断流排障也看「点击顶部刷新重试」提示）。

**AI 与实时画面配合**：AI 照常使用 `browser` 命令操作；不要为拿画面自己去调 `Page.startScreencast` 抢占 CDP 推流（画面流由 `browser` 服务统一管理）。唯一例外：headless 模式下实时画面**切换到另一个 target** 起流时，为避免隐藏后台标签不推帧，会在该 headless Chrome 内用 `Target.activateTarget` 激活新 target（只切浏览器内活动标签，不弹 OS 窗口也不抢桌面焦点）；同 target 重起流或导航重启不激活，可见窗口模式始终不激活。

## 5. 故障排查与验收

- **命令找不到 / 需要授权**：`list_hosts` 确认桌面 Host 在线；权限报错按提示 `grant cmd browser`；`ERR_ABORTED` 或 Chrome 沙箱失败按 §1 配置 `--no-sandbox`（需属主审批）。
- **DevTools 一直等不到 / profile 锁冲突**：检查是否另开了一个 Chrome 占用同一 `BROWSER_PROFILE`；改用服务自己启动（或设 `BROWSER_CDP_URL` 连现有实例）。
- **内网 http 跳成 https**：把该 origin 配进 `BROWSER_SECURE_ORIGINS` 后重试。
- **画面不动或卡顿**：先确认页面里目标网页本身是否在动（静止不产帧正常）；用 `cast_stats --json` 看 `hints` 和确认往返 `avg_ack_rtt_ms`；弱网让画质切到 `saver`；目标页挂起/白屏时用 `targets` 和 `navigate` 检查目标页状态。
- **验收**：无参 `browser` 能列出工具；`browser navigate --url https://example.com --json` 成功；`snapshot` 拿到非空树与 `ref`，或 `eval --expression document.title --json` 返回标题。
