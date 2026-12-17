---
name: design_ai
version: 0.1.0
nickname: Design AI 形象台
description: 设计、生成并展示一个 AI 的形象：用 <agent_name>.ai.json 描述基础人物三视图（生成参考）、展示场景与「场景 × 状态 × 情绪」资源表（图片或视频，同目录相对链接或 http 外链），在形象台按状态机播放。当用户要给 AI 或角色做成套形象（小头像、半身、全身，各有状态与情绪）、接入已有动效资产，或打开 .ai.json 文件时用；不用于只传一张头像、PPT、海报、视频剪辑、3D 模型等已有专门技能的产物。
keywords: [design_ai, ai.json, 形象, 头像, 立绘, 表情, 动作, 动效, 状态机, 三视图, persona, avatar]
icon: fa-solid fa-robot
---

# Design AI 形象台

一个 AI 的形象 = **一个目录**：`<agent_name>.ai.json`（协议文件）+ 同目录的资源文件。
协议分三层：`base`（基础人物三视图，生成参考，不进状态机）、`scenes`（展示场景：
`avatar` 小头像 / `half` 半身 / `full` 全身，每个场景一台状态机）、`resources`
（「场景 × 状态 × 情绪」→ 一个资源）。字段与硬规则见 `references/protocol.md`，那是唯一真相；
本包不写平台 agent 头像。

## 适用场景

- 给一个 AI 或角色做成套形象：三视图做参考，小头像、半身、全身各自一套状态机。
- 已有动效资产（idle / entry / 动作视频）要接进平台文件树，并能直接打开预览。
- 打开、校验、预览任意 `.ai.json` 文件。

## 不适用场景

- 只要一张头像图：直接写文件即可，不需要协议。
- PPT、海报、视频剪辑、3D 模型：用 ppt_studio / design / video_studio / 3d_maker。
- 平台 agent 头像（`agent.ico` + 同目录 `images.json`）：那是 aic 自己的头像协议，
  本技能不写它、不迁移它。

## 三件事

| 事 | 谁做 | 怎么做 |
| --- | --- | --- |
| 设计 | AI 在对话框里 | 定 `desc`、出 `base` 三视图、列每个场景的状态机（scene × state × emotion），写 `.ai.json` |
| 生成 | AI 用 `aigc` / 用户自己的生成机 | 图像走 `aigc`（用三视图作参考）；视频平台当前无模型，见 `references/generation.md` |
| 展示 | 形象台页面 | opener 打开 `.ai.json` → 选场景与情绪 → 点状态播放；错误与缺失逐条列出 |

## 步骤

1. 读 `references/protocol.md`，确认字段与硬规则（链接不带 `../`、同目录；三坐标唯一；每个场景必须有 `idle`；未知字段报错）。
2. 设计：先写 `desc`，再出 `base` 三视图（至少一个面），然后定场景与每个场景的状态、情绪。
3. 写 `<agent_name>.ai.json` 到用户选择的位置（fs 工具；资源与它同目录）。
4. 按 `references/generation.md` 生成资源，每出一个就补一条 `resources`——不要先写不存在的 `src`。
5. 打开形象台校验：文件管理器点 `.ai.json`，或 `page open /skills/cloud/design_ai` 后用「打开」选文件。
6. 按下面清单验收。

## 依赖与权限

- 文件读写：fs 工具（`/u/{uid}/...` 直接写；`/public/{uid}/...` 需 `grant fs /public/{uid}`）。
- 图像生成：`aigc` 工具（先 `aigc models` 看当前可用模型）。
- 视频生成：平台当前没有注册视频模型，需要用户自己的生成机；本技能只描述约定，不代跑。
- 展示：平台文件 opener（复合后缀 `.ai.json` 由 aic 的 opener 匹配提供）+ 本包 `ui/`。
- 界面结构与确认记录见 `references/design.md`。

## 验收

- `.ai.json` 通过校验：无未知字段、三坐标不重复、每个场景都有 `idle` 资源、`base` 至少一个面、链接合法。
- 文件管理器点击 `.ai.json` 进入形象台；缺资源时报出具体 `scene/state/emotion` 与缺失的 `src`，不静默空白。
- 相对资源与 http 外链都能显示；带 `alpha` 的视频双轨合成后边缘对齐。
- 资源与 `.ai.json` 同目录；整目录移动后仍能打开。
- 平台 agent 头像没有被改动。
