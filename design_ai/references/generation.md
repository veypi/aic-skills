# 生成

协议只记录「用哪个资源」，不记录怎么生成。生成由 AI 在对话框里驱动，产物写到 `.ai.json` 同目录。

## 1. 三视图先行（base）

先出 `base`：基础人物三视图 `front` / `side` / `back`（透明底、主体居中、同一比例）。
它们是生成所有场景资源时的参考图——换角度、换姿态时靠它们保持形象一致。三个面可以指向同一张
合成三视图图（turnaround sheet）。

## 2. 图像（平台可用）

用 `aigc` 工具：

1. `aigc models`（kind=image）看当前可用模型；
2. `aigc generate` 文生图；`aigc edit` 带 `references`（用 `base` 的面对应角度作 `reference_image`）
   保持形象一致；
3. 产物是 `/fs/cloud` 文件，复制或移动到 `.ai.json` 同目录，再把文件名写进 `resources[].src`。

规格建议：`avatar` 512×512、`half` 768×1024、`full` 768×1344，webp 带 alpha。

## 3. 视频（平台当前没有模型）

平台 `aigc` 目前没有注册视频生成模型，需要用户自己的生成机。可用链路（实测于 plusco-ip）：

1. 视频模型出 RGB：首尾帧都给同一张基准帧（通常是 `base.front`）→ 得到可循环的 idle；
2. 首尾锁帧到这张基准帧（ffmpeg 淡入淡出），任意状态之间硬切不跳变；
3. 抠像出透明：网页端用「颜色轨 + 灰度 alpha 轨」双轨（`src` + `alpha`）——单文件透明视频不可靠；
4. 两条轨同时起播、同一 `currentTime` 对齐。

这一段是约定不是能力：本技能不代跑设备侧流程，也不假装平台能一键出视频。

## 4. 命名与落盘

- 建议文件名 `<scene>_<state>_<emotion>.<ext>`（`emotion` 为 `*` 时省略该段）：
  `full_idle_calm.mp4`、`avatar_idle_happy.webp`、`full_wave_hello_alpha.mp4`；三视图用
  `base_front.webp` / `base_side.webp` / `base_back.webp`。
- 资源与 `.ai.json` 同目录；不要建子目录（协议不允许路径分隔符与 `..`）。
- 每生成一个就补一条 `resources`，不要先写不存在的 `src`。
