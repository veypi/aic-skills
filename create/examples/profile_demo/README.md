# 示例：一份 typed Profile

`profile.json` 演示个人 aliases/slots 与独立 layout v1；Profile 不复制 Skill manifest 内容。

| 部分 | 作用 | 注意 |
| --- | --- | --- |
| `registry.aliases` | `/ai/box.html` 的恒等 alias（安全占位） | 真替换时把 `url` 改为**现存且接口兼容**的平台组件；白名单不代表组件可任意互换 |
| `registry.slots` | 给 `/ai/msg/tools/exec.html` 的真实 `actions` 插槽填自己的片段 | 片段必须**纯结构**（无脚本/无数据绑定）且放本人空间；apply 后用 `profile({action: 'inspect'})` 确认 `hit:true` |
| `layout` | 窗口树与窗口记录 | 独立于 registry，由 OS 布局管道消费 |

`components` 当前只保存贡献声明，不自动装配；`openers` 是会实际生效的有序规则表，不是“只保存”的贡献引用；aliases/slots 的修改需要 apply/reload。Launcher 没有 registry 声明面。

## 用起来

1. 先把一个纯结构片段（例如只有 `<div>自定义 actions</div>`）写到 `/u/{uid}/slot.html`，并把 `profile.json` 里的 `{uid}` 换成实际 uid；对应 URL 必须保持 `/fs/cloud/u/{uid}/slot.html` 形态。
2. 把改好的 `profile.json` 存到 `/u/{uid}/.profile/demo.json`（AI 用 fs 工具写）。
3. 切过去（页面上下文执行）：

`exec _host=page` 的 `script`：

```js
return await profile({action: 'apply', name: 'demo'})
```

4. 想固化当前桌面：`profile({action: 'save', name})`（会剥掉 `session_id` 等易失键，并留 `.bak` 备份）。

## 会踩的坑

- alias 目标写用户自己的文件 → **被拒**（白名单只放平台自带目录）。
- 档里出现 `..` 段 → **被拒**（不静默改写）。
- 同一组件被 alias 真正改指向后，旧组件的 slot 不会生效，并会进入 `rejected`；本例是恒等 alias，不会使 slot 失效。
- 改完 aliases/slots 没生效 → 需要 reload（`profile({action: 'apply', name})` 会自动重载）。
- 排查：`profile({action: 'inspect'})` 看 saved/effective、slot `hit` 与被拒清单。
