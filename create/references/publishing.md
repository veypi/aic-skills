# 发布（私有 → 广场）

> 面向"不了解平台实现"的 AI。目标：把私有包安全地发布出去，或分叉别人的包。

## 1. 两种形态

| | 私有行（工作区） | 公开行（广场） |
| --- | --- | --- |
| 存储 | `/skills/{id}/`（属主读、写需 `grant fs`） | `/skills/{id}/`（内容不可变） |
| git 仓库 | **创建/fork 时自动 `git init` 并生成基线 commit**；历史与 tag 归用户管理 | 无工作仓库，只是发布时从 tag 拷出的冻结快照 |
| 元数据 | frontmatter 实时生效 | 发布时冻结 |
| 数据 | 自己的运行库随改随生效（在包目录外） | 发布**不带运行库数据**，公开库从空开始 |
| 更新 | 直接改文件、自己 commit/tag | 选一个新 tag 再发一次 |

同一 (owner, name) 的私有行与公开行是**两行**——工作区与发布物同名是常态。

**git 定位**：cloud 的 `git` 主要就是给私有 skill 包做版本管理的（`/skills/{id}`）。普通用户目录 `/u/...` 不需要 git，用户没明确要求不要主动 `git init`。`.git` 的位置取决于平台文件存储后端（`fs.backend`）：`postgres`（S3）后端走托管模式，`.git` 在工作区之外的节点缓存目录并同步 S3/数据库（`ls -la` 看不到）；`local` 本地文件后端走非托管模式，`.git` 就在包目录内（所有文件都在本地）。因此**跨环境不要靠 `ls -la` / `test -d .git` 判断仓库**：统一用 `git rev-parse --is-inside-work-tree`（输出 `true`、exit 0）或 `git status`。

## 2. 发布流程（选 git tag 发版）

frontmatter `version` 在开发过程中不随每次修改 bump 版本号。只有用户明确确定发版时，才统一修改版本号并提交；而**一次普通发布选的是 git 仓库里已经打好的 tag**，平台不会替你打 tag，也不提供 `version` 入参自动转换。

完整四步（全部在 cloud exec / 页面完成）：

1. **准备提交（用户自己管 commit 与 tag）**
   - 私有包新建/fork 出来就已经是 git 仓库（有基线 commit）。若是很早以前建的旧私有包、还没有 git 仓库，先在 `/skills/{id}` 里 `git init -b main`。
   - 改文件前先拿写权限：`grant fs /skills/{id}`。只读 git（`status`/`log`/`diff`）不需要 `grant fs`；写 git（`add`/`commit`/`tag`）在 S3 托管模式下因 `.git` 在工作区外不需要 `grant fs`，但在 local 非托管模式下 `.git` 在包目录内、写 git 会写 `.git` 文件，同样先拿 `grant fs /skills/{id}` 最稳妥（反正改包文件也要它）。
   - 提交改动（commit 和 tag 完全由你按用户意图管理，平台不自动 commit/tag）：

     ```sh
     git -C /skills/<id> status --short
     git -C /skills/<id> add -A
     git -C /skills/<id> commit -m "feat: ..."
     git -C /skills/<id> tag v0.1.0      # 打轻量 tag；git tag 可列出已有 tag
     ```

   - **tag 命名硬约束**（它同时作为发布版本标识和文件名段）：字母或数字开头与结尾，中段只允许字母数字、`.`、`_`、`-`，**长度 ≤64、禁连续点 `..`、不能含 `/` 或空格**。建议用 `v0.1.0`、`v1.0.0` 这类 SemVer 风格的短 tag 名。
2. **查看/选择已有 tag**（发版弹窗或直接看列表）：
   - API：`GET /api/skills/{id}/git-tags` → `{"tags":[{"name":"v0.1.0","hash":"..."}]}`（仅私有行 owner 可查）。
   - 页面：`/skills/detail/cloud/{id}` 点「发布新版本」，弹窗里直接选一个 tag。
3. **提交发布只传 `tag`**：`POST /api/skills/releases`（管理接口在浏览器同源 `fetch` 调用）：

   ```js
   const r = await fetch('/api/skills/releases', {
     method: 'POST',
     headers: { 'Content-Type': 'application/json' },
     body: JSON.stringify({ source: '<私有行 id 或 name>', tag: 'v0.1.0' }),
   })
   ```

   - 请求体就是 `{source, tag}`（可选 `name` 一般省略，恒等于 `SKILL.md` name）。**不要传 `version` 字段：服务端不会用它做版本，而是静默忽略它（不报错）并按 `tag` 正常发版**；漏传 `tag` 或 tag 不存在/不合法都会直接回 400，且**不会消耗版本、不落发布单**（tag 名已提交过含被拒则按已消耗判重回 400）。
4. **服务端按 tag 快照打包与审核**：
   - **只读 tag 指向的 commit tree 快照**打包，**完全不读当前私有工作区目录**——所以工作区里有没有未提交改动都不影响发版，tag 之后改脏的内容也不会混进包里。
   - 校验针对 tag 快照里的内容：`SKILL.md` frontmatter `name` 必须等于私有行 name、`manifest.json` 与 SQLX 定义不能有诊断错误；未压缩总量与压缩后 zip 体积各有 **16MiB 闸门**（单文件另有 64MiB 上限，超 limit 立即中止并清理暂存）。
   - 审核：全量审核（含 SKILL.md），管理员自发布自动通过，普通用户进 `pending` 审核台。
   - 通过后公开行 `version` 记录所选 **tag 名**，历史 zip 以 `<公开行id>.<tag>.zip` 留存；发布 = 拷贝，私有源行保留可继续改。

### tag 消耗与重发规则（重要）

- `Release.Version` 存的就是 tag 名，`(owner_id, name, version)` **一经提交即消耗，rejected（被拒）也算**。
- 审批被拒（rejected）**不会删除你的 git tag**，tag 还在仓库里——但因为同名标识已消耗，**改文件后原 tag 重提也会被拒**；甚至 `git tag -f v0.1.0` 把同名 tag 移到新 commit 也没用，仍按名字判重。
- **被拒后要重发**：换一个新的 tag 名打在新 commit 上（如 `git tag v0.1.1` 再提交 `tag: "v0.1.1"`）。

## 3. 发布前自查

- **tag 与 commit**：确认 `git tag` 列表里真有要发的 tag，且该 tag 所在 commit 已经包含你想要发布的文件（发版不看 tag 之后的脏改动）。
- **界面**：有没有越权调平台接口、偷传数据、来路不明的脚本；组件内资源与 API 用运行时自动补前缀的相对路径，包外 AI/Host/Pod 调用用 `url_prefix`；页内导航用相对页面名——**不写死技能 id、不手拼前缀**。运行时 DOM/第三方引擎需要完整包内资源路径时才使用 `$mod.scoped`。
- **接口**：SQL 没有字符串拼接（取值只用 `{{...}}` 模板）；每用户私有数据按 `{{ctx.user_id}}` 过滤、共享数据集不过滤但 `user_id` 列当操作员；角色门禁只写在文件名 `@role` 段；全表拉取加了 LIMIT。
- **设备**：`src/` 只有源码（无 `bin/`、二进制、压缩包、构建产物）；根 `manifest.json` 的 `host` 声明合法（`run`/`url` 二选一、程序路径跨平台可解析）。
- **文本**：内容合规。
- **通用**：frontmatter 是严格 YAML 且 `name` 与注册表行一致；包体积达标；不要往 git commit 里提交密钥、真实用户数据或大素材（tag tree 里的文件会全部进发布包，`.gitignore` 里排除掉临时产物）。

## 4. 常见拒绝原因

1. `name` 与注册表行不一致，或名字不合规（`^[a-z0-9][a-z0-9-_]{0,31}$`）。
2. frontmatter 字段拼错（`desc` ≠ `description`）导致解析失败。
3. SQL 多语句 / DDL / 拼接 SQL / 缺 `user_id` 过滤。
4. 界面写死技能 id 或手拼前缀（fork / 换部署后 404）。
5. 包内塞大文件或无关二进制，或 tag tree 里提交了运行库/临时产物/密钥。
6. 内容违规或明显调试残留。
7. 发版 400：只传了旧的 `version` 而漏传 `tag`、tag 不存在（没先 `git tag`）或 tag 名不合法/已消耗过。

## 5. 发布后

- **验证**：换另一个账号 → 能在技能列表里搜到 → 打开 `/skills/cloud/{id}` →
  在浏览器页面与 Host 的受支持通道里读一遍数据面；`vsh` Host/Cloud 使用 exec 内建 `curl {url_prefix}/api/...`，不要拿系统 `/usr/bin/curl` 期待相对地址与身份注入。
- **内容不可变**：没有编辑面，改动 = 在私有工作区修改 commit 后打新 tag 再发新版本。`description/nickname/keywords/icon`
  随新版本从 tag 快照的 frontmatter 刷新（给了就覆盖，没给保持原值）。
- **数据不迁移**：公开库从空开始；需要带数据就用属主管理面导出/重建。
- **下架**：删行 + 包目录 + 全部历史版本 + 运行库，绑定关系级联清理，释放名称与名额；
  已安装设备不受影响。
- **分叉（fork）**：`POST /api/skills/{id}/copy`（或 `skills` 工具 `fork`）→ 得到自己的私有副本（自动带全新 git 初始 commit，可改、可再发）。

## 6. 给 AI 的提醒

发布是**独立动作**：建行 ≠ 写文件 ≠ commit/tag ≠ 发布 ≠ 安装软件 ≠ 授权。
用户说"发出去"就先确认 commit 已提交并打好了要发的 tag，再用 `{source, tag}` 提交发布；说"装到设备"是另一件事（且通常需要用户自己操作）。
发布前先把自查清单过一遍——被拒后重提必须换新 tag 名，别反复拿同一个 tag 试。
