# 桌面档案（Profile）

> 面向 AI 的现行契约。Profile = typed registry + layout + 可选 theme；不要写旧 `rules[]`、`kind:"dock"`、layout v5 或静态 slot 片段。

## 1. 存储与生效模型

- **saved registry**：档案里保存的期望状态，AI 可以编辑；
- **effectiveRegistry**：本次实际生效的定制，带 `generation` 与 `rejected`；
- **layout**：窗口树与窗口记录；
- **theme**：可选 tokens 与 CSS 文件，不影响 registry/layout。

| 类型 | 位置 | 生命周期 |
| --- | --- | --- |
| 正式档 | `/u/{uid}/.profile/<name>.json` | 长期保存；同名覆盖前由服务写 `.bak` |
| 会话（档名选择 / 未保存布局 `{base, layout}`） | sessionStorage `aic.profile.session` | 本标签页：刷新保留、关闭即弃；不写正式档、不进 URL |
| 平台默认档 | `ui/default.json` | 用户 `default.json` 存在时整档替换，不做字段合并 |

选择值是档名字符串：`default`（缺省；读用户 default，没有则平台默认）、`none`（只读平台默认）、其余具名档。`?profile=` 是一次性入口，root env 记住后从地址栏摘掉。档名只允许字母数字 `_` `-`（≤64），`tmp_` 与 `none` 保留为非法档名。具名档不存在或损坏会回落默认档（`inspect.fallback=true`）。

## 2. 文档结构

```json
{
  "v": 1,
  "registry": {
    "openers": [
      {"match": {"extensions": ["docx"]}, "page": "office_studio:word"}
    ],
    "aliases": [
      {"match": "/ai/box.html", "url": "/fs/cloud/u/{uid}/box.html"}
    ],
    "slots": [
      {
        "component": "/ai/msg/tools/exec.html",
        "slot": "actions",
        "url": "/fs/cloud/u/{uid}/send_button.html",
        "mode": "append",
        "config": {"style": "primary"}
      }
    ]
  },
  "layout": {
    "v": 1,
    "tree": {"k": "leaf", "id": "w-1"},
    "activeId": "w-1",
    "maximizedId": null,
    "windows": []
  },
  "theme": {
    "tokens": {"--color-primary": "#4f46e5"},
    "css": "/fs/cloud/u/{uid}/theme.css"
  }
}
```

`theme` 可整段省略。Profile 不复制 Skill manifest；openers 目标写真实 skill id，内建包 id 才通常等于包名。

## 3. aliases、slots 与模块边界

### alias

| 字段 | 含义 |
| --- | --- |
| `match` | 被替换的平台组件路径；`.html` 结尾是精确键，否则是段边界前缀键 |
| `url` | 替换目标：平台组件、`/fs/cloud/...` 或 `/skills/cloud/...`；精确键目标以 `.html` 结尾 |

### slot

| 字段 | 含义 |
| --- | --- |
| `component` | 宿主组件路径 |
| `slot` | 槽名，空串是默认槽 |
| `url` | 完整 vhtml 组件 URL，不是静态片段 |
| `mode` | `override`（默认）/ `soft` / `append` |
| `config` | 可选 JSON 对象，作为子组件 `config` prop |

优先级：`override > 父投影 > soft > 默认 fallback`；`append` 在原内容后按数组顺序追加。同槽多条 override/soft 最后一条生效，append 全部挂载。宿主 `<vslot vbind="a, b">` 的字段与 `config` 都作为响应式 props 传给子组件。

**子组件必须在 `<script setup>` 预声明 `config` 和各 `vbind` 同名字段**（vhtml props 只绑子组件已有 `$data` key，没声明就不会收到）：

```html
<!DOCTYPE html><html><body>
  <button class="extra-btn" @click="click()">{{ label }}</button>
</body><script setup>
  config = {}
  session_id = ''   // 对应宿主 vbind="session_id, ..." 中的键
  label = 'Extra'
  click = () => { /* 用 config 与 session_id 实现交互 */ }
</script></html>
```

主题 token 优先写 `--color-*`（官方组件的 `--v-*` 变量由 AIC `--color-*` 映射派生）；被 `normalizeTheme` 丢弃的非法 token/css 在 `preview` 返回的 `errors` 与 `inspect.rejected` 中可见。

模块边界必须记准：

- **用户 `/fs/cloud` HTML 属于 AIC 根模块**，wrapper 里直接写 `/ai/...`，不加 `@`；
- **只有 `/skills/cloud/{id}` 是独立 scoped 小模块**，包内 `/...` 指向包自身，跨回平台根组件才写 `@/ai/...`。

目标 `url` 禁止 `..` 段、外域和协议相对 URL；`slot.component` 为同源 `/...` 路径。**不设保留路径黑名单**：用户愿意替换 `/layout/` `/os/` `/page/settings/` 等任意组件都可以；误配想恢复时用 `?profile=none` 只读平台默认档进入。真正改指向的 alias 与同组件 slot 互斥。无效项进入 `rejected`，组件加载/执行失败进入运行时错误，不伪装成已生效。

## 4. AI 生成、预览与保存

优先走“读契约 → 内存预览 → 正式写入”：

1. `profile({action:'inspect'})` 看 saved/effective/rejected 和 `availableSlots`。
2. `profile({action:'source', url})` 读宿主源码，确认 props/events/公开方法；wrapper 必须显式维持这些契约。
3. `profile({action:'preview', rules, theme})` 在正式档上叠加局部规则；设置页预览整份草稿时使用 `replace:true`。首个预览会话需要用户确认，但不写 UFS/sessionStorage。
4. 用 `profile({action:'inspect'})` 看 `effectiveSlots`（含预览规则）里每条规则的 `hit`/`lastError` 和 `rejected`/`runtimeErrors`（同槽多规则按 URL 逐条匹配，未挂载的 override 不会误报命中）；不满意调 `preview_clear`。
5. 满意后调 `profile({action:'write'})`，确认后把当前预览的 registry 与预览 theme 一起写入当前档（保留 layout）。若确认期间用户已清预览或切档，返回 `{written:false, stale:true}` 不写盘，需重新预览再写；确认弹窗超时前切档的预览也会返回 `{preview:false, stale:true}` 而不生效。

也可以直接 fs 编辑正式档，再 `profile({action:'apply', name})`。apply/revert 通过同一水合器热切换，不再默认整页 reload；迟到登录的整人身份变化仍单次 reload。

## 5. 命令面

| 命令 | 作用 |
| --- | --- |
| `list` | 列出正式档 |
| `save` | 固化当前布局；保留/复制 registry 与 theme，写 `.bak`，换档时热应用 |
| `apply` / `revert` | 热切档 / 回底档并弃工作副本 |
| `inspect` | saved/effective/rejected、`slots`（saved）与 `effectiveSlots`（含预览规则）的逐规则 `hit`/`lastError`、运行时错误、availableSlots、theme、previewing |
| `source` | 读合法组件源码（最大 256 KiB） |
| `preview` | 内存叠加局部 rules/theme；`replace:true` 预览整份 registry |
| `preview_clear` | 恢复正式 registry/theme |
| `write` | 确认后把当前预览 registry 与预览 theme 一次写入正式档（保留 layout）；期间预览已变/切档返回 `{written:false, stale:true}` |

## 6. 验收

- 文档只有 registry/layout/theme 当前字段，没有旧 `rules`、没有 `base`、没有 `components` 或静态 fragment。
- 写盘（保存布局 / 写规则 / 写主题）不做语义过滤，校验只在装载期。
- alias/slot 在 effectiveRegistry，append 保留原内容，vbind/config 可用且交互真实执行。
- openers 顺序改变打开去向；无效定制和组件挂载失败均可诊断。
- 布局改动只进 sessionStorage 工作副本，`save` 后才进正式档；registry/layout/theme 写口互不覆盖。
- preview 不写正式档，clear 后无组件或 CSS 残留，write 后正式档与运行时一致。
