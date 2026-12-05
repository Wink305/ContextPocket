# ContextPocket 3.7

> **属于项目的 AI 编码记忆。** 把重要决策、证据和工作上下文留在仓库中，让不同会话、模型和工具都能接着做。

[English](README.md) · [文档](docs/) · [更新日志](CHANGELOG.md) · [安全政策](SECURITY.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version: 3.7](https://img.shields.io/badge/version-3.7-blueviolet.svg)](CHANGELOG.md)
[![Pocket format: v2](https://img.shields.io/badge/pocket-v2-blue.svg)](docs/format-spec.md)

> **3.7 quan / xi / yuan GitHub Release 归档已发布**。这些包仍未发布到 npm；请从[发布页](https://github.com/Wink305/ContextPocket/releases)下载，或在本 checkout 执行 `npm link`。

## 为什么需要 ContextPocket

AI 会话会遗忘，项目记忆不该属于某个聊天供应商、账号或设备。ContextPocket 把开发中仍有价值的信息写成 `ContextPocket/` 里的普通 Markdown，并用稳定引用连接证据；索引和图缓存都可以重新生成。

- 把用户需求、实现、改动文件、决策与未确认事项记成编号轮次 `T<n>`。
- 将当前状态、需求、决策、偏好和不可违背的规则单独组织。
- 为后续会话生成简洁交接，或按当前任务编译带引用的上下文。
- 连接轮次、文件、需求、决策与知识，支持追查“为什么这样改”。
- 复核更正、不确定性和证据质量，不静默改写历史。
- 3.6 已发布版本加入稳定 CP-EVENT 身份、记录时间与事实有效时间切片、Node Graph v2、有界图查询和本地 intent 账本。3.7 工作树新增因果分析与治理；口袋格式仍为 v2，无需迁移。

**Markdown 是唯一真相源。** 搜索索引、关系图等都是派生缓存。运行时零依赖；默认不调用模型，也不会上传项目记忆。

## 3.7 家族版本

当前稳定版本为 3.7。所有版本共用 `ContextPocket/` 目录和 v2 口袋格式，切换版本不需要迁移数据。

| 版本 | 包名 / 命令 | 面向场景 | 能力范围 |
|---|---|---|---|
| **xi 溪** | `context-pocket-xi` | 小项目、个人轻量记忆 | 5 个核心文件；11 条 CLI 命令和 MCP 工具；不写派生缓存 |
| **quan 泉** | `context-pocket-quan` | 通用项目记忆、跨会话协作 | 10 个核心文件；37 条 CLI 命令和 MCP 工具；索引、关系图、复核、任务上下文、工作契约、影响半径、反事实、宪法与记忆园丁 |
| **yuan 渊** | `context-pocket-yuan` | 多口袋仓库与长期攻坚 | 11 条命令和 MCP 工具；工作区、repo map、跨口袋上下文与审计 |
| **hai 海** | `context-pocket-hai` | 团队协作 | 规划中；尚无可安装命令或工具 |

**quan 与 yuan 不是上下级关系，而是两个不同的轴。** quan 是**深度**：单项目、预算化上下文编译（`pack`）、开工前预检、Context Contract 与 GO / ASK / STOP、语义检索，以及 3.7 的治理层（影响半径、反事实、宪法、记忆园丁）。yuan 是**广度**：多口袋工作区、repo map、记忆生命周期（decay / forget / consolidate / audit）与跨口袋合并。xi 是**最小**：5 个核心文件、11 条命令、零缓存、只读。

yuan **不含** 3.7 的治理层（影响半径、反事实实验室、项目宪法、记忆园丁）：`lang/lib` 下有同源副本，但 yuan 没有对应命令与 MCP 入口。详见 [Yuan README](lang/README.md)。

已发布的 3.7 归档名称为 **ContextPocket-3.7-Xi**、**ContextPocket-3.7-Quan**、**ContextPocket-3.7-Yuan**。`hai` 仍是设计方向，不是可用发行包。

## 快速开始

```bash
git clone https://github.com/Wink305/ContextPocket.git
cd ContextPocket
npm link
context-pocket-quan bootstrap --dir /path/to/your/project
context-pocket-quan status --dir /path/to/your/project
context-pocket-quan pack "token refresh behavior" --audit --trust --dir /path/to/your/project
context-pocket-quan preflight "token refresh behavior" --dir /path/to/your/project
```

`preflight` 在开工前回答一个问题——**GO**、**ASK** 还是 **STOP**——并且只采集一次快照：Git 工作树、记忆质量门禁与上下文契约都基于同一时刻。硬约束（红线、`[veto]`、未解决的 `[failure]`、阻塞冲突）有独立预算车道，绝不会被静默截断；放不下就是 STOP，并完整列出每一条被省略的约束。`pack --contract --out task.ctxpack.md` 产出可携带的契约文件，`contract verify task.ctxpack.md` 判断它是否仍然描述当前快照。两者都是显式入口：默认 `pack` 的行为与 JSON schema 不变。

`npm link` 注册 `context-pocket-quan` 和 `context-pocket-quan-mcp`。旧命令别名 `context-pocket` 与 `context-pocket-lite` 已在 3.2 移除。这些包**尚未发布到 npm registry，此前也一次都没有发布到 npm registry**；请从 GitHub Release 归档下载，或从 clone 安装。

无需安装也可直接运行：

```bash
node bin/context-pocket.js status --dir /path/to/your/project
```

MCP 客户端使用 stdio server：

```json
{
  "mcpServers": {
    "context-pocket-quan": {
      "command": "node",
      "args": ["/absolute/path/to/ContextPocket/mcp-server.js"]
    }
  }
}
```

首次 `bootstrap` 会创建口袋与初始文件；CLI/MCP 遇到已有 Pocket 时会成功的幂等跳过（退 0），Pocket 文件与历史不会被覆盖。`--no-hub` 只跳过本次 bootstrap 登记；后续写入仍可能登记或更新项目的 hub 条目。运行 `context-pocket-quan help` 或 `context-pocket-quan help <command>` 查看命令说明。

## 3.7 的核心能力

### 带来源的上下文编译（quan）

`pack <task>` 将词法检索、当前改动文件的历史证据和可选关系图邻居编译成有预算上限的上下文。每项证据都带稳定引用。`--audit` 展示覆盖率和预算取舍；`--trust` 区分显式更正/取代与较弱的复核信号。默认仍是零依赖 BM25。

语义检索必须通过 `--semantic` 或 MCP `semantic: true` 显式启用，并与 BM25 混排。部署者可用 `CONTEXTPOCKET_SEMANTIC_PROVIDER` 指向经审查的本地模块绝对路径；模块会以当前进程权限执行。向量仅缓存在进程内，不内置 provider、不联网回退，启用后出错也不会静默退回词法检索。详见[上下文运行时说明](docs/CONTEXT-RUNTIME.md)。

### 证据感知的记忆复核

`review` 从 Markdown 派生 `memory-ir/2`，包含来源、显式更正谱系，以及口袋记录 `WHEN` 日期时的时间字段。`review --check --json` 提供确定性质量门禁。候选写回采用哈希校验 ChangeSet：先预览，再明确批准变更 ID，最后验证并应用、留下审计记录；不会自动改写历史或晋升未确认知识。

### 因果推演与治理（仅 quan）

`graph impact <target> --explain` 双向遍历因果图并分组输出后果：会被推翻的结论、需要重审的 ADR、会失效的测试证据，外加一份显式的证据缺口清单（弱证据、单点支撑、来源缺失、遍历截断）。每一行都能追到一条带来源的图边，不给分数。

`counterfactual <scenario.json>` 在口袋的临时副本上跑隔离假设分支，并对比契约判定差异——在动代码之前就能看到判定为什么会从 GO 变成 ASK。分支不写主记忆、不写 Git 历史，所有结果都标记 `hypothetical`。

`constitution` 求值写在 `constitution.md` 里的声明式绝对约束。规则是数据不是代码：八个固定算子、三种结果（satisfied / violated / unknown），`unknown` 表示证据不足，而不是猜出来的"通过"。

`gardener` 找出漂移、孤儿、重复与矛盾，并且**只建议**：每条建议都是精确的 before/after 文本替换，以 ChangeSet 形式给出，先预览、按 ID 批准、可回滚，并复用既有的哈希链审计账本。

### 多口袋工作区（yuan）

Yuan 可在一个工作区中组织多个口袋，使用 `api:T12` 这样的限定 ID 检索与回忆，生成仓库地图、预算化上下文并审计工作区健康。知识提案保留来源、可人工复核；生命周期操作默认先给只读计划。

### 轻量记忆（xi）

Xi 保留更小的接口：直接扫描 Markdown、运行时派生关系图、不落派生缓存，也不包含工作区维护命令。它能直接读取 quan/yuan 使用的 v2 口袋。

## 按任务选择入口

| 目标 | 建议入口 |
|---|---|
| 记录改动并供下次接手 | `log append` → `handoff` |
| 搜索旧证据 | `search <关键词>` 或 `recall <T-id>` |
| 查看文件历史 | `why <路径>` |
| 生成有界任务上下文 | `pack <任务> --audit` |
| 检查引用与 active 主张 | `review --check --json` |
| 跨服务或跨仓库工作 | `context-pocket-yuan workspace init` |
| 保持口袋轻量且无缓存 | `context-pocket-xi bootstrap` |

## Quan 命令速查

| 命令 | 用途 |
|---|---|
| `context-pocket-quan bootstrap ` | 创建口袋，不覆盖已有记忆 |
| `context-pocket-quan install-hook ` / `context-pocket-quan uninstall-hook ` | 管理本地 Git 安全钩子 |
| `context-pocket-quan verify ` | 检查口袋结构与安全项 |
| `context-pocket-quan review ` | 复核记忆证据并审批变更 |
| `context-pocket-quan sync ` | 同步口袋状态 |
| `context-pocket-quan status ` | 查看口袋状态摘要 |
| `context-pocket-quan recall ` / `context-pocket-quan diff ` | 回看轮次或比较两轮变化 |
| `context-pocket-quan search ` / `context-pocket-quan pack ` / `context-pocket-quan why ` | 搜证据、编译任务上下文或追溯文件 |
| `context-pocket-quan preflight ` | 开工前门禁：工作树 + 质量 + 上下文契约 |
| `context-pocket-quan contract verify ` | 校验 `.ctxpack.md` 内嵌回执是否仍然成立 |
| `context-pocket-quan graph ` / `context-pocket-quan intent ` / `context-pocket-quan check-conflicts ` | 查询 v3 图、登记本地写入意图或检查潜在冲突 |
| `context-pocket-quan constitution ` / `context-pocket-quan counterfactual ` / `context-pocket-quan gardener ` | 求值声明式项目宪法、跑隔离假设分支或找出腐化的记忆 |
| `context-pocket-quan log append ` / `context-pocket-quan log amend ` | 记录轮次或补充缺失小节 |
| `context-pocket-quan absolute add ` / `context-pocket-quan req add ` / `context-pocket-quan decision add ` | 记录红线、需求或决策 |
| `context-pocket-quan state update ` / `context-pocket-quan preferences update ` / `context-pocket-quan code-map update ` | 更新当前状态、偏好或代码地图 |
| `context-pocket-quan handoff ` / `context-pocket-quan index ` | 生成交接或刷新检索数据 |
| `context-pocket-quan distill ` / `context-pocket-quan import ` / `context-pocket-quan merge ` | 提出知识、导入记录或合并口袋 |
| `context-pocket-quan hub ` / `context-pocket-quan archive ` / `context-pocket-quan repair ` / `context-pocket-quan migrate ` | 管理项目登记、历史与口袋格式 |

## 数据、兼容性与安全

- 口袋格式仍为 `v2`；3.7 包版本线不改变磁盘数据结构，也不要求迁移。
- 口袋是可读、可移植的 Markdown；派生缓存可以删除并重建，quan 的 Node Graph v3 是纯派生投影，同一份 Markdown 可重建出字节相同的结果。投影版本变化会使 3.6 回执校验时报 `STALE_SNAPSHOT`，详见[运行时说明](docs/CONTEXT-RUNTIME.md)。
- 契约模式只读：不刷新搜索索引、不写图缓存；唯一的写入是显式给出的 `--out`。
- `.ctxpack.md` 回执证明完整性与漂移，不证明记忆内容客观为真；3.7 不做签名或身份系统。
- `verify` 会扫描凭据形状，但只是纵深防御，不保证检出所有秘密。不要把密钥或个人隐私写进口袋。
- `CONTEXTPOCKET_SEMANTIC_PROVIDER` 指向的是可执行代码，不是沙箱；配置前必须审查。
- ContextPocket 不加密口袋；能读取仓库的人也能读取其中的记忆。

详见[格式规范](docs/format-spec.md)、[迁移指南](docs/MIGRATION.md)、[兼容性说明](docs/COMPATIBILITY.md)和[安全政策](SECURITY.md)。

## 开发与验证

```bash
npm test
npm run lint
node scripts/sync-core.js
npm run evaluate-memory
npm run smoke
npm run smoke-live
```

ContextPack 回归评测不依赖 LLM 或网络。共享版本代码以 `shared/` 为源，通过 `node scripts/sync-core.js` 同步。

## 许可

MIT
