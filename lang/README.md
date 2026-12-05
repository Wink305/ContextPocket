# ContextPocket Yuan（渊）3.7

> 面向复杂仓库与长周期攻坚的工作区版本：把多个项目口袋、仓库结构、时间关系和预算化上下文组织在一个本地工作区中。

[主产品说明](../README.zh-CN.md) · [更新日志](../CHANGELOG.md) · [Yuan Skill](SKILL.md)

> `ContextPocket-3.7-Yuan` GitHub Release 已发布，包仍未发布到 npm。请从[发布页](https://github.com/Wink305/ContextPocket/releases)下载，或在仓库 `lang/` 目录执行 `npm link`。

## 适合什么工作

- 一个单体仓库包含多个服务、前端或基础设施项目，需要各自保留口袋。
- 项目持续数月，需要按日期回顾、审计和归档。
- 需要把代码结构与记忆证据并列查看，而非依赖某个聊天历史。
- 希望对知识更新先生成提案，再明确审批写回。
- 需要在长期项目里主动管理记忆的生命周期，而不只是往日志里追加。

Yuan 使用 `contextpocket.workspace.json` 注册多个口袋。跨口袋引用采用 `api:T12` 这样的限定坐标；各口袋仍是普通 Markdown，数据格式与 quan、xi 一致（v2）。

## 安装与开始

```bash
cd path/to/ContextPocket/lang
npm link
context-pocket-yuan workspace init --name payments
context-pocket-yuan workspace add api ./services/api
context-pocket-yuan workspace status
context-pocket-yuan context build --query "token refresh" --max-tokens 6000
```

`npm link` 暴露 `context-pocket-yuan` 和 `context-pocket-yuan-mcp`。该包**尚未发布到 npm registry**；当前使用 Release 归档或仓库源码。

## 11 个命令组展开

Yuan 的 11 是**命令组**，不是 11 条扁平命令；每组下面有子命令。quan 的 37 是扁平命令——**两者计数口径不同，不能用 37 比 11 得出"quan 更强"**。

| 命令组 | 子命令 | 用途 |
|---|---|---|
| `workspace` | `init` / `add` / `remove` / `list` / `status` / `recall` / `knowledge` | 注册、检查、检索多个口袋；跨口袋 ID 必须限定 |
| `map` | `update` / `view` / `verify` | 扫描 JS/TS/Python 文件与顶层符号，复用未变文件的地图结果 |
| `context` | `build` / `explain` | 按预算汇总红线、事实、检索结果、repo map 与图邻居 |
| `review` | — | 复核来源、主张谱系和变更集；`--check` 可作为质量门禁 |
| `merge` | — | 预览并应用跨口袋合并，保留事件身份与冲突报告 |
| `capture` | `--pr` / `--run` | 从本机 `gh` 摘取 PR 与 CI 摘要，写入有来源的轮次 |
| `recap` | — | 按时间窗口回顾工作区发生了什么 |
| `audit` | — | 工作区健康审计：来源、孤儿、漂移与结构问题 |
| `decay` | — | 冷记忆建议（只出计划，不自动删除） |
| `forget` | — | 有界遗忘：显式批准后才处理 |
| `consolidate` | — | 把多条零散记忆合并为一条有来源的结论提案 |

时间图、跨口袋派生边、知识提案和写回都保留可追溯来源；派生边默认关闭，写操作默认先出计划。

## Yuan 独有、quan 没有的能力

Yuan 的 `lang/lib` 有 58 个模块、约 23,800 行，比 quan 的 53 个模块、约 22,000 行更大。这些能力 quan 完全没有：

| 能力 | 模块 | 说明 |
|---|---|---|
| **多口袋工作区** | `workspace.js`、`memory-workspace.js`、`merge-workspace.js`、`workspace-graph.js`、`workspace-index.js`、`workspace-knowledge.js` | 一个工作区组织多个口袋，跨口袋限定 ID、派生边与合并 |
| **仓库地图** | `repomap.js` | 扫描源码结构与顶层符号，结果可缓存复用 |
| **记忆生命周期** | `decay.js`、`forget.js`、`consolidate.js`、`audit.js` | 冷记忆建议、有界遗忘、合并提案、健康审计——quan 完全没有这一层 |
| **PR / CI 摘取** | `capture.js` | 通过本机 `gh` 把 PR 与 CI 结果写成有来源的轮次 |
| **工作区回顾** | `recap.js`、`diagnostics.js` | 按时间窗口回顾与诊断 |
| **预算化上下文（三段）** | `context.js` | Start here 永不裁 / Facts / Related 三段预算 |

## Yuan 做不到什么

诚实边界，避免把它当成 quan 的超集：

- **没有 `pack`**：上下文汇总是 `context build` 的三段预算，不是 quan 的 `pack`（BM25 + 改动文件 + 图邻居 + `--audit`）。
- **没有 `preflight`**：没有开工前门禁，也不产出工作树 + 质量 + 契约的合并判定。
- **没有 Context Contract**：没有 `contract verify`、没有回执、没有 GO / ASK / STOP 判定与稳定原因码。
- **没有 `--semantic`**：没有可选的本地语义检索融合。
- **没有 3.7 治理层**：影响半径（`graph impact --explain`）、反事实实验室（`counterfactual`）、项目宪法（`constitution`）、记忆园丁（`gardener`）都只在 quan 实现。`lang/lib` 里有 `constitution.js` / `counterfactual.js` / `gardener.js` 的同源副本，但**没有命令与 MCP 入口**，等于不可用。
- **没有索引/蒸馏/导入**：`index`、`distill`、`import`、`hooks`、`bootstrap`、`formatter`、`sync` 属于 quan。

因此准确的定位是：**yuan 在"广度"上最强，quan 在"深度"上最强**。两者不是上下级关系，而是两个不同的轴。

## 典型工作流

```bash
# 1. 建工作区，把三个口袋挂进来
context-pocket-yuan workspace init --name payments
context-pocket-yuan workspace add api ./services/api
context-pocket-yuan workspace add web ./apps/web
context-pocket-yuan workspace add infra ./infra

# 2. 扫一次仓库结构，之后只重扫变化的文件
context-pocket-yuan map update
context-pocket-yuan map verify

# 3. 跨口袋取上下文（限定 ID 才能跨口袋引用）
context-pocket-yuan context build --query "token refresh" --max-tokens 6000
context-pocket-yuan context explain --query "token refresh"

# 4. 知识先提案、再审批写回
context-pocket-yuan workspace knowledge propose --from api:T12
context-pocket-yuan review --check --json
context-pocket-yuan review --changeset <file> --apply --approve change-1

# 5. 生命周期：先看计划，再决定动不动
context-pocket-yuan audit
context-pocket-yuan decay --dry-run
context-pocket-yuan consolidate --dry-run

# 6. 合并另一个口袋（先预览）
context-pocket-yuan merge --from ../legacy --dry-run
```

所有写操作默认先出计划；`--dry-run` 与预览不是可选项，而是默认行为的一部分。

## 3.7 记忆复核与安全边界

Yuan 从 Markdown 编译 `memory-ir/2`，在存在明确 `WHEN` 日期时增加日期化的主张有效期。更正和 ADR 取代关系作为显式谱系；后续文件变化只提示复核，不自动判定记忆过期。

ChangeSet 会绑定源文件哈希；应用前重新检查文件状态，经过健康验证后才写入，并追加哈希链审计记录。工作区索引、repo map 和关系图是派生缓存，不是真相源。

`capture --pr` / `capture --run` 通过用户本机 `gh` CLI 读取信息，不保存 token。口袋不加密；不要记录凭据或个人隐私。更多说明见[安全政策](../SECURITY.md)和[兼容性说明](../docs/COMPATIBILITY.md)。

## 版本状态

| 项目 | 状态 |
|---|---|
| 家族版本 | 3.7 |
| 展示版本 | `3.7-yuan` |
| 口袋格式 | v2，与 quan / xi 共用 |
| 命令组 / MCP 工具 | 11 / 11 |
| 发布 | 3.7 GitHub Release 已发布；npm registry 尚未发布 |

## 该选哪个版本

| 你的情况 | 选它 |
|---|---|
| 单项目、要开工前判定能不能动手 | quan（深度：契约 / 预检 / 推演） |
| 多服务多口袋、要 repo map 与记忆生命周期 | yuan（广度：工作区 / 地图 / 审计） |
| 只要 5 个文件、零缓存、只读 | xi（最小） |
