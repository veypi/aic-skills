# 桌面档案（Profile）

> 面向 AI 的现行契约。Profile 是 typed registry + layout；不要写旧 `rules[]`、`kind:"dock"` 或 layout v5。

## 1. 存储与生效模型

Profile 分为：

- **saved registry**：档案里保存的期望状态，AI 可以直接编辑；
- **effectiveRegistry**：本次装载后实际生效的个人定制，带 `generation` 与 `rejected`；
- **layout**：窗口树与窗口记录，独立于贡献装配。

存储位置：

| 类型 | 位置 | 生命周期 |
| --- | --- | --- |
| 正式档 | `/u/{uid}/.profile/<name>.json` | 长期保存；同名覆盖前由服务写 `.bak` |
| 会话（档名选择 / 未保存的布局工作副本 `{base, layout}`） | sessionStorage `aic.profile.session` | 本标签页：刷新保留、关闭即弃；不写正式档、不进 URL |
| 平台默认档 | `ui/default.json` | 用户 `default.json` 存在时整档替换，不做字段合并 |

选择值是档名字符串：`default`（缺省；读用户 `default.json`，没有则平台默认）、`none`（只读平台默认，禁止持久化）、其余具名档。URL 入口 `?profile=<name>` / `?profile=none` 是**一次性入口**，root env 读完即记住到 sessionStorage 并从地址栏摘掉，之后窗口 URL 与路由不再携带 profile 参数；地址栏没有参数时用本标签页记住的选择，缺省 `default`。档名只允许字母数字 `_` `-`（≤64），`tmp_` 前缀与 `none` 保留为非法档名（`none` 是只读入口保留名）。具名档文件不存在或读不出时回落默认档（`profile inspect` 的 `fallback=true`），任何来源都不会交出空档。

## 2. 文档结构

```json
{
  "v": 1,
  "registry": {
    "openers": [
      { "match": { "extensions": ["docx"] }, "page": "office_studio:word" },
      { "match": { "schemes": ["http", "https"] }, "page": "browser:index" }
    ], 
    "aliases": [
      { "match": "/ai/box.html", "url": "/ai/box.html" }
    ],
    "slots": [
      {
        "component": "/ai/msg/tools/exec.html",
        "slot": "actions",
        "url": "/fs/cloud/u/{uid}/slot.html",
        "mode": "override"
      }
    ]
  },
  "layout": {
    "v": 1,
    "tree": { "k": "leaf", "id": "w-1" },
    "activeId": "w-1",
    "maximizedId": null,
    "windows": []
  }
}
```

| 字段 | 含义 | 当前生效方式 |
| --- | --- | --- |
| `registry.openers[]` | 有序打开规则：`{match:{schemes/extensions/prefixes}, page:"<skill_id>:<page_id>"}` | 生效：顺序即优先级，第一个命中生效；用户表先于默认表（内置注册 + 包 manifest 聚合）。自建技能这里必须写真实 32 位 id，不是 name；内建包 id 才通常等于包名 |
| `registry.aliases[]` | 个人组件落点定制 | `apply` 后注册生效 |
| `registry.slots[]` | 个人插槽投影定制 | `apply` 后注册生效 |
| `layout` | v1 窗口树和窗口记录 | 由 OS 布局管道消费 |

**Profile 不复制 manifest 内容。** Skill 页面声明以包根 `manifest.json` 为准。openers 是有序规则表（规则 + 打开点）——默认表由内置注册应用与各包 manifest openers 聚合而成，用户表优先并可调序。

## 3. aliases 与 slots

### alias

| 字段 | 含义 |
| --- | --- |
| `match` | 被替换的平台组件路径；`.html` 结尾是精确键，否则是段边界前缀键 |
| `url` | 替换目标；精确键目标以 `.html` 结尾，前缀键目标不以 `.html` 结尾 |

### slot

| 字段 | 含义 |
| --- | --- |
| `component` | 宿主组件路径 |
| `slot` | 槽名，空串是默认槽 |
| `url` | 本人空间的片段 URL |
| `mode` | `override`（默认）或 `soft` |

现有装载约束继续有效：alias 目标是平台组件，slot 片段位于本人空间；禁止 `..` 穿越；平台保留组件不可被 alias 替换；真正改指向的 alias 与同一组件的 slot 互斥。无效项进入 `rejected`，不会伪装成已生效。写盘（保存布局 / 写规则）不做语义过滤，校验只在装载期。

## 4. AI 编辑并生效

1. 先在 page exec JS 中执行 `await profile({action: 'inspect'})`，确认当前 saved、effective 和 rejected。
2. 用 fs 写面编辑 `/u/{uid}/.profile/<name>.json`。
3. 执行 `await profile({action: 'apply', name})`。该命令显式切档（弃工作副本）并 reload，aliases/slots 随后生效。
4. 再执行 `await profile({action: 'inspect'})` 验收。

`generation` 每次成功装载递增；并发读取时只有最新一次 load 可以提交，旧异步结果不得覆盖新状态。保存到档案不等于 Skill 贡献已生效，必须区分 `registry` 与 `effectiveRegistry`。

## 5. 命令面

| 命令 | 作用 |
| --- | --- |
| `profile({action: 'list'})` | 列出正式档 |
| `profile({action: 'save', name})` | 固化当前布局为正式档（目标不存在时复制当前 registry，已存在时保留其 registry；剥易失键、写 `.bak`、清工作副本并切到该档，保存到别的档名会 reload 切档；`none` 下拒绝） |
| `profile({action: 'apply', name})` | 切换到具名档（弃工作副本）并 reload；`none` 不是合法档名 |
| `profile({action: 'revert'})` | 弃工作副本回底档（`default` 或当前具名档）并 reload |
| `profile({action: 'inspect'})` | 输出来源、working、fallback、saved registry、effectiveRegistry、generation、rejected 与 slot 命中 |

## 6. 验收

- 文档只有 `registry`（openers / aliases / slots）与 `layout`，没有旧 `rules`、没有 `base`、没有 `components`；layout 使用 `v:1`。
- AI 编辑正式档并 apply 后，alias/slot 出现在 effectiveRegistry。
- openers 有序规则表装载即生效，坏规则进 rejected。
- 无效个人定制能在 rejected 中看到原因。
- 布局改动只出现在 sessionStorage 工作副本，`profile save` 后才进正式档；窗口 URL 不带 profile 参数。
