# `.ai.json` 协议（aic.ai/1）

一个 AI 的形象 = **一个目录**：`<agent_name>.ai.json` + 同目录的资源文件。协议分三层：

- `base`：基础人物三视图——**生成参考**，不进状态机；
- `scenes`：展示场景（`avatar` 小头像 / `half` 半身 / `full` 全身 …），每个场景一台状态机；
- `resources`：「场景 × 状态 × 情绪」→ 一个资源（图片或视频）。

**不含生成参数**——prompt、seed、画风属于素材生产侧，不入库。

本页是协议的唯一真相；`ui/protocol.js` 是它的实现，`ui/protocol.test.js` 是它的用例。

## 文件名与落位

- 文件名 `<agent_name>.ai.json`（复合后缀 `.ai.json`），`<agent_name>` 建议与 `name` 一致。
- 资源必须与协议文件**同目录**：`base` 的三个面与 `resources[].src` / `alpha` 只能是同目录文件名
  或完整 `http(s)://` 外链。同目录文件名 = 不含 `/`、`\`、`?`、`#`，不含 `..`，不以 `.` 开头，
  不是任何 URL scheme。
- 移动时整目录一起移动，协议文件不改；协议里不写 host id、用户 id、`/fs` 路径或 base64。

## 顶层字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `format` | 是 | 固定 `aic.ai/1` |
| `name` | 是 | 形象名 |
| `desc` | 是 | 形象设定（一段话）；生成时作为所有资源的共同语境 |
| `base` | 是 | 基础人物三视图：`{ "front": …, "side": …, "back": … }` |
| `scenes` | 是 | 展示场景 id 数组（非空、不重复） |
| `resources` | 是 | 资源数组，每条唯一对应一个 `(scene, state, emotion)` |

未知字段一律报错（顶层、`base` 的面、资源级）——拼错字段名静默失效比报错难查。

### base：基础人物三视图

`front` / `side` / `back` 三个面，每个都是同目录文件名或 `http(s)://` 外链（图片）。
**至少要有一个面**；三个面指向同一张合成三视图图是允许的。`base` 只作生成参考，
不参与状态机，也不参与「场景 × 状态 × 情绪」寻址。未知的面（如 `top`）报错。

### scenes：展示场景

一个场景 = 一套尺寸与取景，**以及它自己的状态机**。约定 id：`avatar`（小头像）、
`half`（半身）、`full`（全身）；也允许自定义 id（自定义 id 只被形象台展示，其它消费方不认）。
显式声明是为了暴露拼错的场景名——写错的名字不会静默变成一个没人消费的场景。

### 资源（resource）

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `scene` | 是 | 场景 id，必须在 `scenes` 里声明过 |
| `state` | 是 | 状态 id，自由命名；动作就是状态（如 `wave_hello`） |
| `emotion` | 是 | 情绪 id；`"*"` 是通配兜底：只有 `"*"` = 该状态不分情绪；也可以具体情绪 + `"*"` 兜底 |
| `src` | 是 | 同目录文件名或 `http(s)://` 外链；视频优先用**带 alpha 的单文件 WebM**（VP9） |
| `kind` | 否 | `image` / `video`；省略时按扩展名推断 |
| `loop` | 否 | 仅视频；`true` 循环，缺省 `false` |
| `alpha` | 否 | 仅视频；**降级用**的灰度遮罩轨（见「视频与透明」） |

扩展名推断：图片 `webp png jpg jpeg gif avif svg`；视频 `mp4 webm mov m4v`。外链只看路径末段
（主机名里的点不算）；认不出扩展名时必须显式写 `kind`，与扩展名冲突报错。

## 视频与透明

- **首选：单文件 WebM（VP9 + alpha）**——`src` 一个文件就是全部，Chrome / Edge / Firefox 直接透明播放。
  编码要点：ffmpeg 必须带 `libvpx-vp9`（win 那版没有，只有 AV1）；`-pix_fmt yuva420p`、
  `-auto-alt-ref 0`、`-metadata:s:v:0 alpha_mode=1`。验证用 libvpx 解码器抽一帧看遮罩。
- **Safari 不合成 WebM 的 alpha**（能播，但透明区是黑底）。要覆盖 Safari：给一份 HEVC 带 alpha 的
  `.mov`，或退回双轨（`src` 颜色轨 + `alpha` 遮罩轨）。
- **同路径 `.mov` 约定**：`src` 以 `.webm` 结尾时，展示端**只把扩展名换成 `.mov`**（同目录同名，
  HEVC + alpha，给 Safari 用）去试。**取不到或加载失败就回退 `.webm`。** 相对路径与外链同一规则；
  协议文件里不写 `.mov`——它是派生约定，不是字段。
- **双轨是显式降级**：`alpha` 字段存在时展示端两路同时起播、同一 `currentTime` 合成。两条轨必须
  同分辨率、同帧数、同帧率。

## 硬规则

1. 同一 `(scene, state, emotion)` 只能有一条资源；重复报错。
2. **每个场景必须至少有一条 `idle` 资源**（任意情绪）——`idle` 是状态机的核心。
3. 链接只接受「同目录文件名」或「`http(s)://` 完整外链」；`../x`、`/abs`、`a/b`、`data:`、
   带查询串一律报错，不静默忽略。
4. `loop` 与 `alpha` 只能用于视频。
5. 未知字段（顶层 / `base` 面 / 资源级）报错；`scenes` 不可重复；资源的 `scene` 必须声明过。

## 查找与状态机

- 查找：`(scene, state, emotion)` 精确命中 → `(scene, state, "*")` → 缺失。**缺失就报出三坐标，
  不回落到别的状态。**
- 每个场景独立运行自己的状态机：当前情绪下停在 `idle`（`loop` 则循环）；切到别的状态时，
  非循环视频播一次后回到 `idle`（同情绪；`idle` 没有该情绪时落到 `"*"`）；图片与循环视频停在所选状态。

## 校验输出

`validate(doc)` 返回 `{ ok, errors: [{ path, message }] }`，`path` 指向具体字段
（`resources[3].src`、`scenes[1]`、`base.front`…）。展示端把错误逐条列出；缺资源时报出
`scene/state/emotion` 与缺失的 `src`。

## 例子

```json
{
  "format": "aic.ai/1",
  "name": "star",
  "desc": "黄星 + 墨镜 + 卷发 + 紫色四肢的吉祥物",
  "base": { "front": "base_front.webp", "side": "base_side.webp", "back": "base_back.webp" },
  "scenes": ["avatar", "half", "full"],
  "resources": [
    { "scene": "avatar", "state": "idle", "emotion": "*", "src": "core.webp" },
    { "scene": "avatar", "state": "idle", "emotion": "happy", "src": "expr-happy.webp" },
    { "scene": "half", "state": "idle", "emotion": "*", "src": "half.webp" },
    { "scene": "full", "state": "idle", "emotion": "*", "src": "full_idle.webm", "loop": true }
    { "scene": "full", "state": "entry", "emotion": "*", "src": "full_entry.mp4" },
    { "scene": "full", "state": "wave_hello", "emotion": "*", "src": "full_wave_hello.mp4" }
  ]
}
```

三个场景各有自己的状态机：`avatar` 只有静态表情，`half` 只有待机，`full` 才有入场与动作。

## 与平台 agent 头像的关系

平台 agent 头像仍用 `agent.ico` + 同目录 `images.json`（aic 自己的头像协议）。本协议是独立的文件
格式：不写 `agent.ico`、不迁移 `images.json`，两者可以并存。
