---
name: drawio
version: 1.1.2
nickname: DrawIO 绘图台
description: 浏览器内 drawio 图表绘制与编辑工作台：形状/连线/样式编辑、.drawio 文件读写（统一文件视图）、PNG/SVG 导出；AI 可直接编写 .drawio XML 并用页面指令打开编辑
keywords: [drawio, 绘图, 画图, 图表, 流程图, 架构图, 思维导图, uml, erd, diagram]
icon: fa-solid fa-diagram-project
---

# DrawIO 绘图台

## 是什么

零后端的浏览器绘图工作台：drawio 文件格式（`.drawio` XML）双向兼容，离线可用（内核为
maxgraph——drawio 上游 mxGraph 的官方现代版）。文件经**统一 `$fs` 文件视图**读写
（云端 UFS / 浏览器本地 / 主机三端），支持绘制、编辑、样式、撤销重做、缩放平移、
网格吸附、导出（.drawio / PNG / SVG）。

两个页面：

| 页面 | 地址 | 作用 |
| --- | --- | --- |
| 首页 | `/skills/cloud/drawio` | 打开 / 新建 .drawio、最近打开记录、内置示例、进入工作台 |
| 工作台 | `/skills/cloud/drawio/studio` | 形状面板 + 画布 + 属性面板，编辑与导出 |

**`.drawio` 已绑定 opener**：文件管理器里点 `.drawio` 会直接打开工作台并载入该图
（平台按 `manifest.json` 的 `ui.openers` 匹配扩展名，页面侧由 `open` 指令接收路径）。

能力边界（v1）：

- 官方 stencil 图标集（AWS/K8s/UML 成套图标）**不渲染**——退化为矩形（文件不损坏）
- 多页 `.drawio` 只编辑第一页，其余页面保存时原样保留
- 渲染形状集、样式键、边标记的准确清单见 `references/shapes.md`

## 什么时候用

- 用户要「画个图」（流程图 / 架构图 / 思维导图 / 网络图 / ER / 时序图…）→ **你直接写
  `.drawio` XML 文件**，再 `drawio_open` 打开展示给用户
- 用户给了现成 `.drawio` 文件要看/改 → `drawio_open`；或用户改完后你 fs 读同一文件
- 用户想自己画 → 把工作台打开给他

**不适用**：需要 drawio 桌面版的全套 stencil 图标、多页同时编辑、实时协同、或图表转代码时不要用本包。

## 操作方式（AI 标准流程）

**怎么把指令发给页面**：用平台 `exec` 在一台在线、带 `ui` 能力的浏览器 Host 上执行（`list_hosts` 里 `exec[webjs]` 浏览器行，`ref` 如 `wxxxx`；或 `caps` 含 `ui` 的桌面 Host），通过外层 `ui(tab_id, 内层脚本)` 调用。`tab_id` 先在内层/外层 `tabs()` 查平台工作区 tab（或 `0` 默认活跃 tab），同一窗口后续沿用同一 `tab_id`。

- `exec[webjs]` 浏览器外层写法示例（内层脚本里避免嵌反引号）：
  ```js
  const inner = "const opened = await open({url: '/skills/cloud/drawio/studio'}); return await win(opened.win_id).drawio_status({})"
  return JSON.parse(await ui(0, inner))
  ```
- `exec[vsh]` 且带 `ui` 的 Host：写 `ui --tab_id <N> --script -`，内层脚本放 `exec` 的 `stdin`。

下文各示例中的 `await open(...)`、`win(...)`、`commands()` 均为**内层脚本内容**（放进 `inner` 或 vsh stdin 里执行）。

1. 打开工作台（内层）：`const opened = await open({url: '/skills/cloud/drawio/studio'})`（`skill_id` 用 `skills` 查询结果；这里内建包 URL 即 `/skills/cloud/drawio`）
2. 探测指令：内层 `return await commands()` 查当前页面已注册指令（指令名如 `drawio_open`、`drawio_save`）
3. 出图：fs 工具直接写 `.drawio` 文件（默认目录 `/u/{uid}/drawio/`；**先读
   `references/xml-authoring.md`**，本文末尾有快速骨架）
4. 展示/刷新：`await win(opened.win_id).drawio_open({path: '/fs/cloud/u/{uid}/drawio/xx.drawio'})`
   ——写完文件页面**不会自动感知**，必须调它（用户手动改过文件的场景同理）
5. 导出成图：`await win(opened.win_id).drawio_export({format: 'png', path: '/fs/cloud/u/{uid}/drawio/xx.png'})`
   （format 也可为 svg）
6. 页面是用户的编辑舞台：用户可随时改图并保存；你 fs 读文件即拿到最新内容

### 路径形态

- **对外引用一律 `/fs/...`**：`/fs/cloud/u/{uid}/...`、`/fs/{host_id}/...`
- 页面内部用树路径（去掉 `/fs` 的形态）；**两种写法都能传给** `drawio_open` / `drawio_save` /
  `drawio_export`
- 指令返回值里的 `path` 一律是 `/fs/...` 形态，可直接贴给用户，或原样再喂回指令
- fs 工具里的云端路径是 `/u/{uid}/...`，对应引用形态是 `/fs/cloud/u/{uid}/...`

典型流程（用户说「画一个 XX 架构图」）：

1. 读 `references/diagram-types.md` 选图形套路 + 本文速记规则
2. fs 写 `/u/{uid}/drawio/xx-架构图.drawio`（JSON 无关；就是 XML 文本，2 空格缩进）
3. `await win(opened.win_id).drawio_open({path: '/fs/cloud/u/{uid}/drawio/xx-架构图.drawio'})` 打开给用户看
4. 一两句话总结；后续用户说「改成 YY」→ fs 读 → 改 → 写回 → `drawio_open` 刷新

## 指令表

handler 接收 `(data, ctx)`，直接返回对象或字符串；失败抛出带原因的 `Error`。AI 在内层脚本经
`win(id).<真实指令名>(data)` 调用（如 `win(id).drawio_open({path})`），参数是有名字段对象。

| 指令 | 说明 | 参数 | 返回 |
| --- | --- | --- | --- |
| `open` | 打开 `/fs` 路径的图（平台 opener 与首页跳转共用） | `{url, paths?}` | `{ok, path, name}` |
| `drawio_status` | 页面与文档状态（**唯一未就绪也可调用**） | 无 | `{ok, ready, viewport:{w,h}, path, name, dirty, vertices, edges, scale, selection}` |
| `drawio_open` | 打开文件到画布（有未保存改动且已有路径时先自动保存） | `{path}` | `{ok, path, name}` |
| `drawio_new` | 新建空白图（丢弃当前内容） | 无 | `{ok}` |
| `drawio_save` | 保存当前图 | `{path?}`（新文档未保存过必填） | `{ok, path, bytes}` |
| `drawio_export` | 导出 PNG/SVG **文件**（AI/自动化专用） | `{format: 'png' \| 'svg', path}` | `{ok, format, path}` |
| `drawio_get_xml` | 当前图 XML 全文 | 无 | 直接返回 mxfile XML 字符串 |
| `drawio_fit` | 视图适应窗口 | 无 | `{ok}` |
| `drawio_home_status` | 首页最近打开记录（在首页页调用） | 无 | `{ok, recent:[{path, name, time}]}` |

### 页面交互（人类操作，了解即可）

首页：**打开**（`$fs.pickFiles`）、**新建**（`$fs.pickSavePath` 选定目标后进工作台）、
最近打开（点条目直接进工作台）、内置示例、进入工作台。

工作台：形状面板点击/拖拽放置 → 拖动连接点拉线 → 双击形状改文本 → 右侧属性面板调样式；
右键拖动平移、滚轮缩放；Ctrl/Cmd+S 保存、Z 撤销、Shift+Z 重做、A 全选、C/X/V
复制剪切粘贴、Delete 删除。顶部按钮：**打开 / 另存为走平台文件选择器**
（`$fs.pickFiles` / `$fs.pickSavePath`，与 /fs 管理器同一棵三端树），**导出 PNG/SVG 也写入
`$fs`**（先选目标位置，再落盘），**首页**回到首页页。

**响应式**：窗口宽度变化自适应（`@container` 查询）。工具栏按钮按需自动换行；窗口较窄
（≤860px）时形状/属性面板收为左右抽屉，由工具栏右侧的两个图标按钮开合（画布占满全宽）；
画布尺寸随窗口实时重算。

## 文件与格式约定

- **位置**：默认目录 `/u/{uid}/drawio/`（约定，非强制——页面文件对话框支持统一的
  `/cloud`、`/{host_id}` 两类树路径）；文件名用中文/英文均可，建议语义化
- **最近打开**：页面把最近打开的路径记在浏览器本地（仅历史索引，不是文件清单；
  移除记录不会删除文件）
- **格式**：`<mxfile>` 包 `<mxGraphModel>`（未压缩）；读取压缩文件
  （`compressed="true"`，raw-deflate/zlib + base64）没有问题；导出默认不压缩
- **写出规范**（必读）：`references/xml-authoring.md`。速记：
  - `id="0"`、`id="1"` 根单元格必写；形状 id 从 `"2"` 起递增；`parent="1"`
  - 边必须带 `<mxGeometry relative="1" as="geometry" />` 子元素
  - 坐标取 10 的整数倍；`html=1`；`&#xa;` 换行；XML 注释禁 `--`
- **快速骨架**：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="NDrawio" version="24">
  <diagram name="Page-1">
    <mxGraphModel grid="1" gridSize="10" page="1" pageWidth="850" pageHeight="1100">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="2" value="服务" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;" vertex="1" parent="1">
          <mxGeometry x="100" y="100" width="160" height="60" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
```

## references 索引（按需读取）

| 文件 | 内容 |
| --- | --- |
| `references/xml-authoring.md` | XML 编写规范：骨架、形状/容器/边、颜色表、布局规范（**出图前必读**） |
| `references/diagram-types.md` | 图形类型套路：流程图/架构/C4/思维导图/泳道/时序/ER/网络 |
| `references/shapes.md` | 形状词汇表 + 渲染边界（哪些形状稳定渲染、哪些退化） |
| `references/style-presets.md` | 5 套配色预设（default/dark/corporate/colorblind-safe/handdrawn） |
| `references/presets/*.json` | 预设的完整定义（palette/roles/shapes/edges），可 fs 直读 |

## 注意

- 页面指令仅在页面打开时就绪；`drawio_status` 的 `ready:false` 表示尚未就绪（先 `open`）
- 写完/改完文件后必须 `drawio_open` 让画布刷新
- 用户正在画布上编辑时（未保存），`drawio_new` 会丢弃其改动（UI 侧会先确认，指令侧直接执行）——
  尊重用户的未保存改动，避免在用户编辑时强行重载
- 页面通知与确认统一走平台 `$message`，页面不自造 toast

## 给用户演示（引导脚本）

用户问「这个怎么用」时，把下面这段作为**内层脚本**经 `ui(tab_id, script)`（或 vsh `ui --script -`）执行：**同一个窗口**逐步聚光讲解，讲完自动清场。
窗口 id 必须从 `open()` 返回值取（`win_id`），不要假设窗口已存在。

```js
const sleep = ms => new Promise(r => setTimeout(r, ms))
const demo = (await open({url: '/skills/cloud/drawio/studio'})).win_id   // 已开则复用，必须取 win_id
// 窄窗口下形状库 / 属性面板是抽屉，默认关闭；宽窗口下抽屉按钮不可见（click 报错，忽略）
const toggle = async (index) => {
  try { await click({win_id: demo, selector: '.panel-toggles button:not([inert] *)', index}); await sleep(250) } catch (_) {}
}
const steps = [
  {sel: '.bar',         title: '工具栏',    desc: '新建 / 打开 / 保存，撤销重做，导出 PNG·SVG'},
  {sel: '.palette',     title: '形状库',    desc: '拖形状或连线进画布', before: () => toggle(0), after: () => toggle(0)},
  {sel: '.canvas-host', title: '画布',      desc: '拖拽绘制、框选多选，右键出上下文菜单'},
  {sel: '.inspector',   title: '属性面板',  desc: '选中的形状/连线在这里改颜色、边框、字体', before: () => toggle(1), after: () => toggle(1)},
  {sel: '.doc-label',   title: 'AI 协作点', desc: '说一句「画一个登录流程图」，AI 直接写 .drawio XML 并在这里打开'},
]
for (const s of steps) {
  if (s.before) await s.before()
  await highlight({win_id: demo, selector: s.sel + ':not([inert] *)', title: s.title, desc: s.desc, wait: 2500})
  await sleep(1800)
  await highlight({win_id: demo, clear: true})
  if (s.after) await s.after()   // 标注完立即收起，别挡住画布
}
return {win_id: demo, steps: steps.length}
```

- **讲完必须复原**：每个抽屉标注完就点回去（见上面 `after`）；如需兜底，可再点一次 `.drawer-mask` 一次收掉所有抽屉（没有打开抽屉时 `click` 会报错，忽略即可）：

```js
try { await click({win_id: demo, selector: '.drawer-mask:not([inert] *)'}) } catch (_) {}
```

- **`.palette` / `.inspector` 默认是关着的抽屉**（`palOpen` / `inspOpen` 均 `false`）：直接 `highlight` 会报 `is not visible`，先用 `click` 点 `.panel-toggles button`（index 0 = 形状，1 = 属性）展开
- `.panel-toggles` 只在窗口宽度 ≤860px（抽屉态）显示；更宽窗口里面板常驻，`click` 报 not visible 属正常，忽略即可
- `highlight` 对零尺寸元素会报 `is not visible`（不再静默不画）——没命中一定有错误
