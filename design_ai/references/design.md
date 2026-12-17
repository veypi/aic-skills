# 界面设计

本包 UI 走「先可视确认、再接业务」；静态 mock 阶段已过，现已接真实读取。示例数据在
`ui/samples.js`，明确标为示例。

## 需求边界

- 主角是一个 AI 的形象；主动作是「选场景 → 选情绪 → 点状态」。
- `base` 三视图是生成参考：只展示，不进状态机、不可切换。
- 不做形象编辑器：协议文件由 AI 在对话框里写，页面负责打开、播放、校验与展示。
- 不做素材生成面板：生成由 AI 用 `aigc` 或用户自己的生成机完成，产物落到同目录。
- 不改平台 agent 头像。

## 页面清单

| page | 主角 | 主动作 | 跳转 |
| --- | --- | --- | --- |
| `index` | 最近记录与内置示例 | 打开、新建 | → `stage?url=…` / `stage?sample=…` |
| `stage` | 舞台上的当前资源 | 选场景、选情绪、点状态 | — |

`stage` 同时是 `.ai.json` 的 opener 目标页（`manifest.json` → `ui.openers.ai`）。

## 舞台的三块

- 左：场景（scene）、情绪（emotion）、状态（state）；`idle` 带「核心」标记。
- 中：当前资源（图片 / 视频 / 双轨 alpha）+ 三坐标 + 徽标（kind / loop / alpha / 外链）。
- 右：参考三视图（`base`）、当前场景的资源清单表、协议错误逐条列出（`path` + 说明）。

## 状态机（页面侧）

- 停在 `idle`（`loop` 则循环）。
- 点非 `idle` 状态：非循环视频播一次后回 `idle`；图片与循环视频停在所选状态。
- 切换情绪后当前状态没有该情绪 → 落到 `idle` 的该情绪（`idle` 只有 `*` 时落到 `*`）。
- 三坐标缺资源 → 舞台显示缺失坐标，不回落别的状态。

## 数据契约

`.ai.json` → `ui/protocol.js`：`validate` / `buildModel` / `lookup` / `emotionsOf` /
`emotionsFor` / `settleAt`。页面不自己解析协议。媒体播放走 `ui/player.js`（命令式 DOM）：
图片、单路视频、RGB + 灰度 alpha 双轨（WebGL 合成，输出预乘 alpha）；合成不可用时退回只播 RGB
并在舞台上标「透明未合成」。参考三视图由展示台用 `$fs` 租约单独渲染，租约不随状态切换关闭。

## 路由与指令

- `stage` 在 `<script active>` 里读 `$router.query.sample` / `$router.query.url`，路由 key 去重，
  失败清 key 允许重试。
- `pageDesc`：`open({url, paths})`、`status()`、`set({scene, state, emotion})`、`validate()`；
  返回值统一转成纯数据（跨通道克隆不能带响应式代理）。

## 确认记录

- 静态 mock 阶段完成，用户确认方向后已接真实读取：
  - `stage`：`$fs.readFile` 读协议 → `protocol.js` 校验建模；资源走 `$fs.resolve` 租约（外链直用），
    切状态时关闭旧租约；`open({url, paths})` 与 `?url=` 共用同一条真实路径。
  - `index`：打开走 `$fs.pickFiles({accept: ['.ai.json']})`，新建走 `$fs.pickSavePath` 后写入
    只有设定、没有三视图与资源的协议文件；最近记录在 localStorage。
- 结构按用户确认改为：`base` 三视图（生成参考）+ `scenes`（展示场景）+ 核心状态固定 `idle`；
  单张 `anchor` 已删除。
- 内置示例（`?sample=`）保留：只有协议、没有真实文件，舞台用占位图并标「示例」。
- 协议错误、缺失三坐标与资源加载失败都逐条显示，不静默空白。
