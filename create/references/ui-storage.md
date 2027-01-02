# UI 文件与存档（统一 `$fs`）

> 面向要创建编辑器、工作台、笔记、设计工具等 UI 的 AI。目标：用户产物是平台文件树里的真实文件，而不是某个页面私有的项目库。

## 1. 默认契约

**UI 创建、打开和编辑的用户产物，默认通过 `$fs` 持久化。** 包括文档、项目存档、导入素材，以及那些**还要继续在平台里打开、加工**的生成文件。

但**一次性交付给外部软件的成品**不走 `$fs`，直接浏览器下载即可：3D 打印文件（STL/OBJ/GLB/3MF）、成片（MP4/WebM）、导出图片等。判据是**归宿**——归宿是外部软件/用户磁盘就下载，归宿是平台文件树（还要再编辑、迁移、分享）才写 `$fs`。

不要再建一套应用私有文件系统：

- 不直接操作 OPFS、IndexedDB 或设备原生路径；
- 不用 `localStorage` 保存文档正文或素材；
- 不扫描私有目录生成「我的项目」，不在应用里重复实现文件管理器；
- 不自行实现跨端复制、移动或迁移协议，统一用平台文件管理器与 `$fs.transfer`。

`localStorage` 只保存少量界面偏好和最近打开记录，例如面板尺寸、主题选项、最近文件路径。需要按条件查询、共享或协同的结构化业务记录才使用技能数据表，见 [cloud-data.md](cloud-data.md)；文档和文件型项目不为了查询方便另存一份到表里。

## 2. 首页：打开、新建、最近记录

没有打开文档时显示首页，不显示空编辑器。首页至少提供：

1. **打开**：`$fs.pickFiles({ accept: ['.your_ext'] })`；
2. **新建**：`$fs.pickSavePath(...)` 选择目标，再写入初始文档；
3. **最近打开**：标题、完整路径和打开时间；点击后重新打开文件。内部保存 `$fs` 树路径，需要展示或交给页面指令时再使用 `/fs` 引用。

最近记录只是历史索引，不是文件清单：

- 打开或新建保存成功后写入，按路径去重置顶；
- 「移除」「清空」只修改历史，不删除文件；
- 路径失效时显示错误并允许移除记录，不扫描目录猜测新位置；
- 不自动扫描目录，不提供「删除项目」「移动项目」等文件管理功能。

## 3. 路径：对外 `/fs`，内部完整树路径

用户、链接和页面指令统一使用：

```text
/fs/cloud/u/{uid}/docs/a.note
/fs/{host_id}/Users/name/Documents/a.note
/fs/web_<32位hex>/.notes/a/a.note
```

应用内部保存 `$fs` 树路径：`/cloud/...` 或 `/{host_id}/...`（当前浏览器的本地文件存储就是它这台 `web_<32hex>` Host 的路径，即 `/<web_host_id>/...`）。需要默认浏览器本地目录时用 `$fs.localBase()` 取得前缀（返回 `/<本地 host_id>`）再拼相对目录。`$fs.pickFiles`、
`$fs.pickSavePath` 和文件结果里的 `path` 通常已经是这种形态。

**`$fs` 也能直接接收 `/fs` URL，并负责逐段 percent-decode。** opener 给出 `/fs` URL 时可直接读取，
再用返回的 `file.path` 作为内部当前路径；不要只用正则删 `/fs`，否则 `%20` 等编码会被误当成真实文件名字符：

```js
openDocument = async (url) => {
  const file = await $fs.readFile(url) // url 可为 /fs 引用或树路径
  currentPath = file.path             // 归一后的树路径
  // 继续读取 file.content（string | Blob）
}
```

对外生成 `/fs` 链接时，路径段按协议编码一次；不要重复编码，也不要把 `/fs` 当成真实存储位置。不要假设文件一定在云端或当前浏览器，更不要拆成设备、目录、项目名等多套状态。

## 4. 文件型文档

单文件文档直接保存到用户选择的位置：

```js
// 打开
const picked = await $fs.pickFiles({
  accept: ['.note'],
  multiple: false,
  start: currentPath ? parentOf(currentPath) : $fs.localBase() + '/.notes',
})
if (picked) await openDocument(picked.path)

// 新建或另存为；选择器只返回路径，写入由应用完成
const target = await $fs.pickSavePath({
  name: '未命名.note',
  ext: '.note',
  accept: ['.note'],
  start: currentPath ? parentOf(currentPath) : $fs.localBase() + '/.notes',
})
if (target) await $fs.writeFile(target.path, serializeDocument())
```

文本读取必须同时处理 `string | Blob`；二进制直接传 `Blob`。媒体优先用 `$fs.resolve(path)` 取得 lease，使用 `lease.url`，结束后 `lease.close()`，不要把大文件转成 base64 写进 JSON。

## 5. 项目型存档：主文件 + 相对资源

项目包含场景、素材等多个文件时，用一个主存档文件作为唯一入口。建议自定义扩展名并在 JSON 中声明格式版本：

```json
{
  "format": "your_app/1",
  "title": "示例",
  "scenes": ["scenes/scene_1.json"],
  "assets": ["assets/cover.png"]
}
```

默认每个项目使用独立目录：

```text
/fs/cloud/u/{uid}/.your-app/demo/
├── demo.your_app
├── scenes/
│   └── scene_1.json
└── assets/
    └── cover.png
```

（示例默认放云空间方便跨设备继续编辑；用户明确要存在当前浏览器本地时，用树路径 `$fs.localBase() + '/.your-app/demo'` 写 `$fs`，对外引用对应 `/fs/<web_host_id>/...`。）

路径规则：

- 主文件父目录是项目根；所有依赖只记录相对于该根的路径；
- 引用使用 `/` 分隔，禁止绝对路径、`/fs` 路径、`..` 和逃逸项目根的路径；
- 文档中不保存 host id、用户 id 或端特定的物理路径；
- 另存为到新目录时复制主文件、拆分文档和素材，相对引用保持不变；
- 跨端另存为或迁移使用 `$fs.transfer`，全部成功后再切换当前路径；
- 移动整个项目目录后无需改写主文件。迁移单位是项目目录，不是孤立的主文件。

缺少资源要暴露具体相对路径，不静默忽略。导出物不是编辑依赖，不应被主文档隐式引用。

## 6. 注册格式与统一打开入口

文件型 UI 在包根 `manifest.json` 注册扩展名：

```json
{
  "schema": 1,
  "ui": {
    "pages": {
      "index": { "desc": "打开、新建与最近记录" },
      "editor": { "desc": "文档编辑器" }
    },
    "openers": {
      "document": {
        "page": "editor",
        "name": "Your Editor",
        "match": { "extensions": ["your_app"] }
      }
    }
  }
}
```

编辑页必须：

1. 声明 `pageDesc.commands` 中的 `open`，handler 接收 `{url, paths}`：`paths` 是 `/fs` URL 数组，`url` 是首个；例如 `win(id).open({url: '/fs/.../doc.ext', paths: ['/fs/.../doc.ext']})`。`url` 可直接交给 `$fs.readFile`，不要手写不完整的去前缀转换；
2. 在 `<script active>` 中读取当前 `$router.query.url`，调用与 `open` 相同的打开函数；不能只在 `setup` 或 mounted 中初始化，因为它们只运行一次；
3. 一般页面不需要 `$router.onChange`：缓存页重新进入（含不同 query）由 `active` 重读参数负责；页内参数切换用组件状态 + `setQuery` 驱动。`initPage` 以 `url|new` 防重；完整模板见 `ui-component.md` §3；
4. 首页、平台 opener 和 AI 指令共用同一个打开实现，不各写一套；不同 URL 必须重新读取 `$fs` 内容，不能只更新标题或路径。

## 7. 保存与页面指令

- 已有路径时保存写回原路径；没有路径时进入另存为选择器；
- 自动保存串行执行，异步写入不能覆盖更新后的文档状态；
- 另存为失败时保留原路径和原存档，不先切换再补复制；
- 在 `ui` 内层脚本里调用：OS opener 入口使用 `win(id).open({url, paths})`；业务另存等自定义指令使用 `win(id).save_as({path: '/fs/...'})` 等文件语义，不使用私有项目名寻址；
- AI 写完文件后在 `ui` 内层调用 `win(id).reload()` 或重新 `win(id).open({url, paths})`，页面不假设能感知外部写入。

## 8. 验收

- 未打开文档时有可用首页，而不是空白编辑器；
- 能从云端 `/cloud` 路径、当前浏览器本地（`$fs.localBase()` 下）和至少一台物理 Host 路径打开、保存、另存为；
- 最近记录只索引真实路径，移除记录不会删除文件；
- 项目目录移动或跨端复制后，从新位置打开时所有相对资源仍可用；
- 存档中没有端特定绝对路径、base64 大素材或私有项目库副本；
- 文件管理器点击已注册扩展名能进入正确页面并打开目标；
- 页面没有自研目录扫描、项目删除、跨端迁移等文件管理器功能。
