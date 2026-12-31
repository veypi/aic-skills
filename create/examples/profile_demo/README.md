# 示例：一份 typed Profile

`profile.json` 演示个人 aliases/slots 与独立 layout v1；Profile 不复制 Skill manifest 内容。

| 部分 | 作用 | 注意 |
| --- | --- | --- |
| `registry.aliases` | `/ai/box.html` 的恒等 alias（安全占位） | 真替换时把 `url` 改为**现存且接口兼容**的平台、用户 FS 或技能包组件；wrapper 必须维持原 props/events/公开方法 |
| `registry.slots` | 给真实 `actions` 插槽追加可交互组件 | 必须是**完整 HTML 组件**；append 保留原内容，config/vbind 作为响应式 props；apply 后用 `profile({action: 'inspect'})` 确认命中与运行时错误 |
| `layout` | 窗口树与窗口记录 | 独立于 registry，由 OS 布局管道消费 |

`openers` 是会实际生效的有序规则表；aliases/slots 的修改经 apply 热切换，局部修改可先 preview。Launcher 没有 registry 声明面。

## 用起来

1. 先把一个完整组件（例如含 `<button @click="count++">{{config.label || count}}</button>` 和 `script setup` 中的 `count = 0; config = {}`——要收 `config`/`vbind` 就必须在 setup 预声明）写到 `/u/{uid}/slot.html`，并把 `profile.json` 里的 `{uid}` 换成实际 uid；对应 URL 必须保持 `/fs/cloud/u/{uid}/slot.html` 形态。
2. 把改好的 `profile.json` 存到 `/u/{uid}/.profile/demo.json`（AI 用 fs 工具写）。
3. 切过去（页面上下文执行）：

`exec _host=page` 的 `script`：

```js
return await profile({action: 'apply', name: 'demo'})
```

4. 想固化当前桌面：`profile({action: 'save', name})`（只固化当前布局，不改 registry 规则；会剥掉 `session_id` 等易失键，并留 `.bak` 备份）。

## 会踩的坑

- alias/slot 目标写非法 URL 或外域 → **被拒**；用户 FS 文件与 `/skills/cloud/{id}` 组件是合法目标。
- 目标 `url` 含 `..` 段 → **被拒**（不静默改写）；`component` 路径不设保留黑名单，但必须是同源 `/` 开头路径。
- 同一组件被 alias 真正改指向后，旧组件的 slot 不会生效，并会进入 `rejected`；本例是恒等 alias，不会使 slot 失效。
- 改完 aliases/slots 没生效 → 看 `profile({action: 'inspect'})` 的 rejected 与运行时错误；预览后遗留组件或样式 → `profile({action: 'preview_clear'})` 应能完整恢复。
- 排查：`profile({action: 'inspect'})` 看 saved/effective、`effectiveSlots`（含预览规则）里按 URL 逐条对应的 `hit`/`lastError` 与被拒清单。
