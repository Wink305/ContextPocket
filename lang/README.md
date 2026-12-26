# ContextPocket Yuan（渊）4.0

> 面向复杂仓库与长周期攻坚的工作区版本：把多个项目口袋、仓库结构、时间关系和预算化上下文组织在一个本地工作区中。

[主产品说明](../README.zh-CN.md) · [Quan 更新日志](../CHANGELOG.md) · [Yuan 更新日志](CHANGELOG.md) · [Yuan Skill](SKILL.md)

> Yuan 4.0-v1 随 4.0 家族发布在**单一 tag `ContextPocket-4.0-v1`** 下，资产 `ContextPocket-4.0-v1-Yuan.zip`。项目不通过 npm 分发。请从[发布页](https://github.com/Wink305/ContextPocket/releases)下载归档，或在仓库 `lang/` 目录执行 `npm link`。

## 适合什么工作

- 一个单体仓库包含多个服务、前端或基础设施项目，需要各自保留口袋。
- 项目持续数月，需要按日期回顾、审计和归档。
- 需要把代码结构与记忆证据并列查看，而非依赖某个聊天历史。
- 希望对知识更新先生成提案，再明确审批写回。
- 需要在长期项目里主动管理记忆的生命周期，而不只是往日志里追加。

Yuan 使用 `contextpocket.workspace.json` 注册多个口袋。跨口袋引用采用 `api:T12` 这样的限定坐标；每个口袋仍是普通 Markdown，数据格式与 quan、xi 一致（v2）。Yuan 同时包含完整 Quan 能力：用 `pocket <name> <Quan command>` 将任意 Quan 命令限定到一个已注册口袋。

## 安装与开始

```bash
cd path/to/ContextPocket/lang
npm link
context-pocket-yuan workspace init --name payments
context-pocket-yuan workspace add api ./services/api --bootstrap
context-pocket-yuan pocket api pack "token refresh" --audit
context-pocket-yuan workspace status
context-pocket-yuan context build --query "token refresh" --max-tokens 6000
```

`npm link` 暴露 `context-pocket-yuan` 和 `context-pocket-yuan-mcp`。MCP 客户端也可调用 `context_pocket_workspace` 的 `action=add, bootstrap=true` 初始化并登记新口袋。该包**尚未发布到 npm registry**；当前使用 Release 归档或仓库源码。

## 15 个命令与 55 个 MCP 工具

Yuan 有 15 个顶层命令：14 个工作区命令（包括 `session` 连续性与 `agent` 并发协作），加上 `pocket` 命令。其 MCP 提供 14 个工作区工具和 41 个独立命名的口袋级 Quan 工具。每个口袋级工具都要求 `pocket` 参数；CLI 与 MCP 都将操作限定到选定口袋。

| 命令组 | 子命令 | 用途 |
|---|---|---|
| `workspace` | `init` / `add` / `remove` / `list` / `status` / `recall` / `knowledge` / `relations` / `query` | 注册、检查、检索多个口袋；跨口袋 ID 必须限定；显式关系与工作区检索 |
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
| `session` | `checkpoint` / `resume` / `verify` / `list` | 任务绑定的连续性会话：检查点、恢复、校验与列举 |
| `agent` | `dispatch` / `context` / `append` / `result` / `merge` / `status` / `conflicts` / `audit` / `cap` | 隔离代理分发、分片日志、结果提案、合并计划与审批、冲突与合并账本审计、能力令牌管理 |
| `pocket` | `<name> <Quan command>` | 对一个已注册口袋运行完整 Quan 命令集；例如 `pocket api preflight`、`pocket api policy` |

时间图与跨口袋派生边都保留来源，派生边默认关闭。分析和批量整理命令提供预览或计划；`log append` 等明确的记录命令会直接写入指定口袋。

## Yuan 的工作区能力

Yuan 面向多个项目口袋和长期工作，提供：

- **多口袋工作区**：集中查看多个项目记忆，并保留跨口袋引用来源。
- **仓库地图**：扫描项目结构，辅助理解代码组织。
- **记忆生命周期管理**：审计、整理和遗忘建议；写入前生成提案并要求明确批准。
- **工作区回顾**：按时间范围汇总项目进展。
- **PR / CI 摘取**：通过本机 GitHub CLI 将 PR 与 CI 摘要记录为有来源的项目事件。
- **预算化上下文**：按优先级组合项目规则、事实和相关材料。
- **显式关系与工作区检索**：`workspace relations` 管理 `knowledge/relations.md` 里的显式关系与可重建账本（写入默认预览，`--apply --approve` 才落盘，`stale` 只能显式 `rebind`）；`workspace query` 在各口袋复用 Quan 同名查询，只沿已确认的显式关系跨口袋扇出。

Yuan 将 Quan 的单口袋功能与多口袋工作区能力组合在一起；Quan 仍适合单项目使用，Xi 则继续提供轻量只读接口。

## 口袋级 Quan 命令

`pocket` 路由覆盖 Quan 的全部 41 个 CLI 命令（含 `proof` 交换证明）；MCP 为每个命令提供独立的 `context_pocket_pocket_*` 工具。常见调用：

```bash
context-pocket-yuan pocket api pack "token refresh" --audit
context-pocket-yuan pocket api preflight "rotate refresh token"
context-pocket-yuan pocket api contract verify task.ctxpack.md
context-pocket-yuan pocket api graph impact src/auth.js --explain
context-pocket-yuan pocket api policy --strict
context-pocket-yuan pocket api memory-diagnostics --propose
context-pocket-yuan pocket api log append --gist "..." --user "..." --action "..."
```

选择 `pocket` 名称后不需要也不允许再传 `--dir`；目标目录来自工作区清单。新项目可用 `workspace add <name> <path> --bootstrap` 初始化并登记。跨口袋操作仍使用 Yuan 原有的工作区命令，例如 `context build`、`review`、`merge` 与 `workspace search`。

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

## 记忆复核与安全边界（3.7 引入）

Yuan 从 Markdown 编译 `memory-ir/2`，在存在明确 `WHEN` 日期时增加日期化的主张有效期。更正和 ADR 取代关系作为显式谱系；后续文件变化只提示复核，不自动判定记忆过期。

ChangeSet 会绑定源文件哈希；应用前重新检查文件状态，经过健康验证后才写入，并追加哈希链审计记录。工作区索引、repo map 和关系图是派生缓存，不是真相源。

`capture --pr` / `capture --run` 通过用户本机 `gh` CLI 读取信息，不保存 token。口袋不加密；不要记录凭据或个人隐私。更多说明见[安全政策](../SECURITY.md)和[兼容性说明](../docs/COMPATIBILITY.md)。

## 版本状态

| 项目 | 状态 |
|---|---|
| 家族版本 | `4.0-v1` |
| 展示版本 | `4.0-yuan-v1` |
| 口袋格式 | v2，与 quan / xi 共用 |
| 命令 / MCP 工具 | 15 / 55 |
| 发布 | 随家族同批发布在单一 tag `ContextPocket-4.0-v1`（资产 `ContextPocket-4.0-v1-Yuan.zip`）；npm registry 未发布 |

## 该选哪个版本

| 你的情况 | 选它 |
|---|---|
| 单项目、要完整 Quan 分析能力 | quan |
| 多口袋，同时要 Quan 与工作区能力 | yuan |
| 只要 5 个文件、零缓存、只读 | xi（最小） |
