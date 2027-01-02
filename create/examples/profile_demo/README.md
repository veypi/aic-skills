# 示例：一份 typed Profile 档案

`profile.json` 演示 `registry`（个人 `aliases`/`slots`/`openers`）与独立 `layout`。Profile 档案放在用户云空间 `/u/{uid}/.profile/<名字>.json`，只写定制规则，不复制技能包 `manifest.json` 的内容。完整契约见 [../../references/ui-profile.md](../../references/ui-profile.md)。

| 部分 | 作用 | 注意 |
| --- | --- | --- |
| `registry.aliases` | 组件整体替换（示例 `/ai/box.html` 写成恒等 alias 安全占位） | 真替换时把 `url` 改为**接口兼容**的平台、`/fs/cloud` 或 `/skills/cloud` 组件；新组件要维持原组件的 props/events/公开方法 |
| `registry.slots` | 给真实 `actions` 插槽追加一个完整按钮组件（`mode: "append"` + `config`） | 子组件必须是完整 HTML，并在 `<script setup>` 预声明 `config = {}` 与要接收的 `vbind` 字段 |
| `layout` | 窗口树与窗口记录 | 平时拖动窗口后 `profile save` 自动采集，手写时保持原档即可 |

`openers` 是会实际生效的有序规则表（Profile 里是数组，`page` 写 `"<skill_id>:<page_id>"`；与本包 `manifest` 里的 `ui.openers` 对象写法不同）。`aliases`/`slots` 的改动会热切换生效，通常不整页刷新。

## 怎么用

1. 先用 `fs` 工具（`_host: "cloud"`）写一个完整子组件到 `/u/{uid}/slot.html`，例如：

```html
<!DOCTYPE html>
<html><body><button type="button" @click="count = count + 1">{{ config.label || 'Count' }}: {{ count }}</button></body>
<script setup>
  count = 0
  config = {}
</script>
</html>
```

2. 把 `profile.json` 里的 `{uid}` 全部替换成真实用户 uid（slot URL 保持 `/fs/cloud/u/{uid}/slot.html` 形态），再用 `fs` 工具存到 `/u/{uid}/.profile/demo.json`。
3. 切过去：在浏览器 `exec[webjs]` Host 上用 `exec` 调 `ui` 内层执行 `profile` 指令：

```js
// exec _host = "<web_ 浏览器 id 或 ref>"
const r = await ui(0, `return await profile({action: 'apply', name: 'demo'})`)
return JSON.parse(r)
```

4. 想检查是否生效：`ui` 内层执行 `return await profile({action: 'inspect'})`（结果同为 JSON 字符串，`JSON.parse` 后看 `rejected` 与 `effective`/`effectiveSlots`）。
5. 想把当前拖动好的窗口排布也固化进去：`profile({action: 'save', name: 'demo'})`（保留当前 registry 与 theme，只更新布局并写 `.bak` 备份）。

## 不想先写正式档：先预览再决定

不改文件直接在内存试效果（把 `/u/{uid}/slot.html` 写好并替换真实 uid 后执行）：

```js
// exec[webjs] 外层 script：
const p = await ui(0, `return await profile({
  action: 'preview',
  rules: {slots: [{component: '/ai/msg/tools/exec.html', slot: 'actions', url: '/fs/cloud/u/真实uid/slot.html', mode: 'append', config: {style: 'primary'}}]}
})`)
// p 返回 {preview: true, ...} 则已热显示；满意再执行下一句写入当前正式档（保留布局）：
return {preview: JSON.parse(p), written: JSON.parse(await ui(0, `return await profile({action: 'write'})`))}
// 不想保存就改为执行：await ui(0, `return await profile({action: 'preview_clear'})`)
```

## 常见坑速查

- 子组件 URL 写错路径或指向静态片段 → 组件挂载失败，在 `profile inspect` 的 `runtimeErrors` / `rejected` 可见；用 `profile({action: 'source', url: '/ai/msg/tools/exec.html'})` 先读原组件确认 `slot` 名与 `vbind`。
- 子组件 `<script setup>` 里忘了写 `config = {}` → `config` 值传不进去，按钮拿不到自定义文字。
- 档案 JSON 里残留字面 `{uid}` → 那是模板占位符，保存正式文件前必须替换为真实 uid。
- 档案被自己改乱打不开 → 浏览器 URL 加 `?profile=none` 打开一次进入只读平台默认档，再修复或 `apply` 正常档。
