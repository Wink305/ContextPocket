# ContextPocket 4.0

> **属于项目的 AI 编码记忆。** 把重要决策、证据和工作上下文留在仓库中，让不同会话、模型和工具都能接着做。

[English](README.md) · [文档](docs/) · [更新日志](CHANGELOG.md) · [安全政策](SECURITY.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version: 4.0.0](https://img.shields.io/badge/version-4.0.0-blueviolet.svg)](CHANGELOG.md)
[![Pocket format: v2](https://img.shields.io/badge/pocket-v2-blue.svg)](docs/format-spec.md)

> **4.0 是「可证明的上下文供给层」（Proof-Carrying Context Fabric）正式系列（4.0.0，2026-12-25），xi / quan / yuan 同批发布为 `ContextPocket-4.0-Xi`、`ContextPocket-4.0-Quan`、`ContextPocket-4.0-Yuan`。** 项目不通过 npm 分发，请从[发布页](https://github.com/Wink305/ContextPocket/releases)下载归档，或在本 checkout 执行 `npm link`。基于 Yuan 的 WorkBuddy 插件包单独作为 `4.0-yuan-wb` 交付，不包含在 4.0 核心发布内。

## 为什么需要 ContextPocket

AI 会话会遗忘，项目记忆不该属于某个聊天供应商、账号或设备。ContextPocket 把开发中仍有价值的信息写成 `ContextPocket/` 里的普通 Markdown，并用稳定引用连接证据；索引和图缓存都可以重新生成。

- 把用户需求、实现、改动文件、决策与未确认事项记成编号轮次 `T<n>`。
- 将当前状态、需求、决策、偏好和不可违背的规则单独组织。
- 为后续会话生成简洁交接，或按当前任务编译带引用的上下文。
- 连接轮次、文件、需求、决策与知识，支持追查“为什么这样改”。
- 复核更正、不确定性和证据质量，不静默改写历史。
- 3.6 加入稳定 CP-EVENT 身份、记录时间与事实有效时间切片、Node Graph v2、有界图查询和本地 intent 账本。3.7 Quan 增加影响分析、场景分析、项目规则检查和记忆诊断。3.8 把断言图升级到 `node-graph/v4`（14 类节点 / 13 类边），新增带 Merkle 根与增量重建的分段图存储、回执 v2 证明和两层工作区图 v5；口袋格式始终为 v2，无需迁移。
- **已发布的 3.9 线把 Xi 的读写路径做便宜、也做诚实。** `log append` 先做有界尾部检查再追加，不再重读整份日志；`recall` 只解析它要的那一块；全局读（`search` / `why` / 全量 `graph`）单遍流式扫过日志，不再整份摊开。每次扫描都会说明「扫完了没有」以及「哪段字节没扫」——「凑够结果」和「扫完所有候选」是两件事，而按全局分数排序就必须扫完全部候选。`graph --from <node>` 回答单个节点的一跳邻接，这是结构查询而不是相关性遍历：出入边都算，弱证据边照列并标记。MCP 进程内按口袋复用一份解析结果，键是内容哈希与解析器版本，不是 mtime。Xi 的命令面仍是 11 / 11，5 个核心文件，零派生缓存。
- **Quan 侧同一轮补上查询底座与有界上下文。** JSON 查询 IR 按六阶段执行、算子与字段都有白名单，任何截断都如实上报；八个命名查询（`deps-of` / `evidence-for` / `claims-by-file` / `tests-for-claim` / `active-at` / `conflicts` / `orphans` / `path`）共用一个执行器。`graph-retrieval/v1` 用分页定位表加确定性过滤分组回答精确查找与候选名单，不再全图扫描，业务载荷与全量扫描逐字相同，索引过期或损坏时带明确标记回退。`pack --capsule`（显式启用）输出 `context-capsule/v1`：七个带来源的区块、每条可引用内容都带 `source-anchor/v1` 锚点、单一成本模型下的字节与 token 双预算、遗漏逐条列出、硬约束永不裁剪——没有红线的口袋会被拒绝，而不是给一份没有约束的上下文。
- **Quan 侧的沉淀候选与文件关系补齐了 3.9 的后半段。** `distill --candidates` 以只读方式预览 `distill-candidate/v1` 候选（无合法来源只能 draft），`--propose` 生成只针对 `knowledge.md` 的 ChangeSet，必须经 `review --changeset --apply --approve` 显式审批才写回——知识层默认不创建；`--rollback` 生成反向 ChangeSet。`graph relations` 派生 `relation-source/v1` 文件关系（`affects` / `tests` / `depends-on`）并标明依据等级：`lexical` / `semantic` 只能 `proposed`，声明的测试不等于通过，`documents` / `configures` / `generated-from` / `owns` 留待显式来源。
- **Yuan 侧同一轮补上工作区检索与显式关系。** Yuan 继承 Quan 全部能力，并在 `workspace-retrieval/v1` 下跨口袋运行同一套命名查询：每个口袋保留与 Quan 逐字一致的业务载荷和自己的预算，未限定口袋且命中多个口袋的节点会被拒绝并附候选，只有已确认的显式关系才跨口袋扇出（弱依据或失效关系只列出、不扩展）。显式关系存放在 `knowledge/relations.md`（`relation-source/v1` 固定块），派生账本可删可重建，端点用稳定 ID（`ws_` / `pkt_` 加信任域）表达，Pin Policy 由关系类型推导；写入默认只预览，必须 `--apply --approve` 才落盘，`stale` 关系绝不自动重绑或自动回确认，只能显式 `rebind` 生成取代块。`tests-for-claim` / `orphans` / `path` 保持单口袋。
- **3.9.7 已把原 3.10 规划折进 3.9**（记忆生命周期、`belief/v1`、`scenario-overlay/v1` 与 Capsule Diff、`task-outcome/v1`、维护提案、`what-changed/v1`、`invariant-check/v1` 与 `why-not`），相关历史记录保持不变。
- **4.0 在 Quan / Yuan 上落地五个可证明平面（Xi 保持最小面不变）**：Context Compiler 与 CIR（`pack --compile --backend frame`、覆盖证书）、Continuity Kernel（`session checkpoint/resume/...` 与 epistemic 三态）、Concurrency Fabric（`agent dispatch/context/append/result/merge/...`、cap 收窄、分片隔离、冲突显式）、Evidence Fabric（provider ABI、符号/测试证据、`graph test-select`）、Exchange Fabric（`proof-packet/v1` experimental，`tools/verify-proof.js` 单文件离线验证）。M6 默认开启合并检查点、cap 撤销与账本包的 Ed25519 签名（`--no-sign` 显式 unsigned），新增 `agent audit --export` / `--verify --offline`（`ledger-bundle/v1` 六段哈希链账本），并在 merge 边界强制已签名人类 `owner`/`reviewer` 角色作为 Hai 4.1 地基。Markdown 仍是唯一真相源，运行时零依赖。详见 [CONTEXT-FABRIC](docs/CONTEXT-FABRIC.md) 与 [BENCH-4.0](docs/BENCH-4.0.md)。

**Markdown 是唯一真相源。** 搜索索引、关系图等都是派生缓存。运行时零依赖；默认不调用模型，也不会上传项目记忆。

## 4.0 家族版本

4.0 家族版本（4.0.0；展示版本 `4.0-xi` / `4.0-quan` / `4.0-yuan`）同批发布为 `ContextPocket-4.0-Xi`、`ContextPocket-4.0-Quan`、`ContextPocket-4.0-Yuan`，xi / quan / yuan 同批可用。所有版本共用 `ContextPocket/` 目录和 v2 口袋格式，切换版本不需要迁移数据。WorkBuddy 插件包（`4.0-yuan-wb`）是基于 Yuan 的独立发布线。

| 版本 | 包名 / 命令 | 面向场景 | 能力范围 |
|---|---|---|---|
| **xi 溪** | `context-pocket-xi` | 小项目、个人轻量记忆 | 5 个核心文件；11 条 CLI 命令和 MCP 工具；不写派生缓存 |
| **quan 泉** | `context-pocket-quan` | 通用项目记忆、跨会话协作 | 10 个核心文件；41 条 CLI 命令和 MCP 工具；索引、关系图、复核、任务上下文、连续性会话、工作契约、影响分析、场景分析、项目规则检查与记忆诊断 |
| **yuan 渊** | `context-pocket-yuan` | 多口袋仓库与长期攻坚 | 15 条 CLI 命令、55 个 MCP 工具；完整 Quan 口袋级命令集，加工作区、repo map 与跨口袋能力 |
| **hai 海** | `context-pocket-hai` | 团队协作 | 规划中；尚无可安装命令或工具 |

**Yuan 包含 Quan，并在此基础上扩展多口袋工作区。** quan 提供完整的单口袋命令集：预算化上下文编译（`pack`）、开工前预检与 Context Contract、语义检索、影响和场景分析、项目规则检查与记忆诊断。Yuan 通过 `pocket <name> <Quan command>` 将全部 Quan 命令限定到指定口袋，并增加多口袋工作区、repo map 与跨口袋操作。xi 仍保持最小接口：5 个核心文件、11 条命令、零缓存、只读查询。

Yuan 的 `pocket` 命名空间与 MCP 工具只操作指定的已注册口袋；工作区命令负责跨口袋操作。详见 [Yuan README](lang/README.md)。

4.0 归档在 `ContextPocket-4.0-Xi`、`ContextPocket-4.0-Quan`、`ContextPocket-4.0-Yuan` 三个 Release 下提供。`hai` 仍是设计方向，不是可用发行包（4.0 仅落地 merge 角色门禁与 hub-ready 账本目录地基）。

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

`npm link` 注册 `context-pocket-quan` 和 `context-pocket-quan-mcp`。旧命令别名 `context-pocket` 与 `context-pocket-lite` 已在 3.2 移除。这些包**尚未发布到 npm registry**；请从 GitHub Release 归档下载，或从 clone 安装。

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

## 文档导航

详细文档都在 [`docs/`](docs/)；[`docs/README.md`](docs/README.md) 是带阅读顺序的完整索引，本 README 只保留简洁入口。

**先读这三份**

- [架构说明](docs/ARCHITECTURE.md) — 全局结构：四层结构、模块地图、`node-graph/v5` 模型、Merkle 证明、分段存储、三级验证、工作区图 v6 与三版本共用内核。
- [上下文运行时](docs/CONTEXT-RUNTIME.md) — 上下文编译、证据快照、Context Contract（GO/ASK/STOP）、回执与语义检索 provider 契约。
- [常见问题](docs/FAQ.md) — 深入边缘问题与版本号位置说明。

**图内核与存储**

- [图模式](docs/GRAPH-SCHEMAS.md) — 工作区图 v6 规范层 / 注记层口径、legacy → v5 逐条映射与派生边。
- [规范化](docs/CANONICALIZATION.md) — 规范化字节规则、节点 / 边字段、CAS 键、叶哈希、Merkle 根与黄金向量。
- [图验证](docs/GRAPH-VERIFICATION.md) — 图缓存三级验证、读 / 写路径保证与 `graph verify --deep` 接法。
- [性能基准](docs/BENCH.md) — 1k / 10k 夹具上的图存储基准（v4 重跑）。
- [块级派生](docs/DERIVE-BLOCKS.md) — 块级派生契约与 `deps/v2` 实现约定。

**口袋格式、迁移与兼容**

- [格式规范](docs/format-spec.md) — 口袋格式 v2：T-block 编号、WHEN 形状、SESSION 重建、CP-EVENT 身份、附件与知识层。
- [迁移指南](docs/MIGRATION.md) — 版本体系、数据格式兼容性与迁移步骤。
- [兼容性说明](docs/COMPATIBILITY.md) — 版本兼容矩阵与 Yuan 15 条命令 ↔ 55 个 MCP 工具映射。
- [接手剧本](docs/handoff-scenario.md) — 跨会话 / 跨 Agent 记忆的可复现接手场景（场景说明，非 benchmark）。

**路线、决策与测量**

- [路线图](docs/ROADMAP.md) — 三版本定位、3.8 七目标（§6.1）、性能与测试门禁（§13）及 3.9+ 规划；早期章节为计划语气，现状以代码与 GRAPH-SCHEMAS 为准。
- [3.8 决策记录](docs/DECISIONS-3.8.md) — 3.8 待拍板事项、实测核对、决策与代价；§16 回执 v2 接主线，§17 工作区图切 v5。
- [3.8 后续计划](docs/PLAN-3.8-FOLLOWUP.md) — A / B / C 档后续规划与落地状态。
- [3.9 施工规划](docs/PLAN-3.9.md) — Xi 快速读写、Quan / Yuan 大型图节点与关联内容精准检索、节省 Token 的 Capsule、有来源的沉淀，以及 Yuan 全功能继承 Quan 并提供不漂移的工作区关系。
- [3.10 施工规划（已并入 3.9.7）](docs/PLAN-3.10.md) — 原 3.10 规划：记忆生命周期、证据传播、反事实任务比较、结果反馈与可解释性；现已全部实现在 3.9.7。
- [3.8 性能剖析](docs/PROFILE-3.8.md) — 热查询五段剖析与增量失效面的只读诊断。
- [块局部性剖析](docs/PROFILE-3.8-BLOCK-LOCALITY.md) — 真实 derive 路径上的块局部性与字节稳定性诊断。
- [工作区图双跑报告](docs/WORKSPACE-GRAPH-DUALRUN.md) — 收编前双跑差异报告（提案时状态，部分结论已被取代）。
- [2.0 路线图](docs/ROADMAP-2.0.md) — 早期 2.0 / 2.0 Lite 路线，已被 ROADMAP.md 吸收。

历史交接提示词与收口 memo 在 [`docs/dev-notes/handoff/`](docs/dev-notes/handoff/)（给下一个 AI 的任务书，不是产品文档）；CHANGELOG 分层精简前的完整施工记录见 [`docs/dev-notes/changelog-archive.md`](docs/dev-notes/changelog-archive.md)。

## 3.8 的核心能力

### 带来源的上下文编译（quan）

`pack <task>` 将词法检索、当前改动文件的历史证据和可选关系图邻居编译成有预算上限的上下文。每项证据都带稳定引用。`--audit` 展示覆盖率和预算取舍；`--trust` 区分显式更正/取代与较弱的复核信号。默认仍是零依赖 BM25。

语义检索必须通过 `--semantic` 或 MCP `semantic: true` 显式启用，并与 BM25 混排。部署者可用 `CONTEXTPOCKET_SEMANTIC_PROVIDER` 指向经审查的本地模块绝对路径；模块会以当前进程权限执行。向量仅缓存在进程内，不内置 provider、不联网回退，启用后出错也不会静默退回词法检索。详见[上下文运行时说明](docs/CONTEXT-RUNTIME.md)。

### 证据感知的记忆复核

`review` 从 Markdown 派生 `memory-ir/2`，包含来源、显式更正谱系，以及口袋记录 `WHEN` 日期时的时间字段。`review --check --json` 提供确定性质量门禁。候选写回采用哈希校验 ChangeSet：先预览，再明确批准变更 ID，最后验证并应用、留下审计记录；不会自动改写历史或晋升未确认知识。

### 影响分析与项目规则（quan，也可通过 yuan 调用）

`graph impact <target> --explain` 双向遍历因果图并分组输出后果：会被推翻的结论、需要重审的 ADR、会失效的测试证据，外加一份显式的证据缺口清单（弱证据、单点支撑、来源缺失、遍历截断）。每一行都能追到一条带来源的图边，不给分数。

`scenario <scenario.json>` 在临时口袋副本中比较不同记忆状态下的工作契约结果，解释判定变化；不会修改真实口袋或 Git 历史。

`policy` 检查 `policy.md` 中的声明式项目规则。规则是数据，不是代码；结果为 `satisfied`、`violated` 或 `unknown`，证据不足时不会猜测为通过。

`memory-diagnostics` 检查来源失效、孤立引用、重复内容和冲突。安全修正以可复核的 ChangeSet 提供；没有明确批准不会写入。

### 多口袋工作区（yuan）

Yuan 可在一个工作区中组织多个口袋，使用 `api:T12` 这样的限定 ID 检索与回忆，生成仓库地图、预算化上下文并审计工作区健康。所有 Quan 命令也可按口袋调用，例如 `context-pocket-yuan pocket api preflight "rotate token"` 或 `context-pocket-yuan pocket api policy --strict`。知识提案保留来源、可人工复核；生命周期操作默认先给只读计划。

### 轻量记忆（xi）

Xi 保留更小的接口：直接扫描 Markdown、运行时派生关系图、不落派生缓存，也不包含工作区维护命令。它能直接读取 quan/yuan 使用的 v2 口袋。

### 图内核、证明与工作区图（3.8）

3.8 加入类型化的 `node-graph/v4` 投影（14 类节点 / 13 类边，带证据强度、时间轴与来源）、`assets/graph/` 下内容寻址的分段存储（Merkle `graphRoot`、按内容哈希增量重建、三级验证）、把快照绑定到图根与包含证明的回执 v2，以及 Yuan 的两层 `workspace-graph/v5`（可证明的规范层 + 不可证明的注记层）。口袋格式仍为 v2，无需迁移。完整模型见[架构说明](docs/ARCHITECTURE.md)。

## 工作原理

ContextPocket 是一个以 Markdown 为唯一真相源、附带小型派生图层的记忆系统。本节讲清结构：什么是真相源、什么是派生缓存、图存在哪、怎么证明、三个版本如何共用一套内核。完整说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)（已加入 `package.json.files`，随包发布）。

### 数据流

```mermaid
flowchart TD
  MD["ContextPocket/*.md · format v2（唯一真相源）"]
  LINKS["legacy links 图 · links-core（检索用）"]
  V5["node-graph/v5 投影 · 15 类节点 / 14 类边"]
  STORE["assets/graph/ 分段存储 · graphRoot（Merkle 根）"]
  WS["workspace-graph/v6（yuan）"]
  CAN["规范层：Event/Claim/Evidence/File + affects/supports/corrects"]
  ANN["注记层：tag/pref/K + 派生边（不参与证明）"]
  MD --> LINKS --> V5 --> STORE
  V5 --> WS
  WS --> CAN
  WS --> ANN
```

### 四层结构

1. **真相源：口袋 Markdown（`ContextPocket/`，format v2）。** `log.md` 只追加；状态、需求、决策、偏好、红线都是普通 Markdown。下面三层都不是手工维护的源。
2. **检索索引：BM25 搜索索引与 legacy links 图（`links-core`）。** 为 `search`、`why` 派生，可删除、可从 Markdown 重建。
3. **断言图：`node-graph/v5`。** 由 links 图投影出的类型化图（15 类节点、14 类边），带证据强度、作用域、时间轴与来源。它是派生物，不许手改；`recall` / `why` / `graph` 通过 `legacyId` 保持旧 id 行为不变。
4. **存储与证明：`assets/graph/` 与回执。** 七个文件（六个段加 `manifest.json`）保存 CAS 节点存储、邻接下标与 Merkle 根；`.ctxpack.md` 回执把快照绑定到 `graphRoot` 与验证级别。缓存都可重建；`lib/` 与 `lang/lib/` 下的同步副本是生成产物，不要手改。

**什么能删、什么不能手改。**

- **可放心删除并重建：** BM25 索引、legacy links 缓存、`ContextPocket/assets/graph/` 与生成的 `.ctxpack.md` 回执；删除只损失一次从 Markdown 重建的时间。
- **不要手改：** 投影产物本身，以及 `lib/`、`lang/lib/` 下的同步副本（由 `scripts/sync-core.js` 生成）；要改请改 `shared/` 后重新跑同步。
- **三个版本共用一套内核：** quan（根目录；41 命令 / 41 MCP 工具；图内核主线）、yuan（`lang/`；15 命令 / 55 工具；多口袋工作区与 repo map）、xi（`lite/`；11 命令 / 11 工具；零磁盘缓存的独立派生）。

### 节点图模型

| 维度 | 事实 |
|---|---|
| 节点类型 | 15 类：Event、Claim、Evidence、File、Contract、Constraint、Decision、Commit、Test、Workflow、Symbol、Hypothesis、Impact、Rule、Conflict；普通口袋只产出前 4 类 |
| 边类型 | 14 类：affects、depends-on、supports、refutes、verifies、violates、supersedes、corrects、implements、assumed-in、declared、hypothetical、predicts、conflicts-with |
| 字段 | 节点 14 字段 / 边 13 字段；未知字段直接报错，不静默丢弃 |
| 状态 / 强度 | 16 个 status；5 档证据强度：`unknown` / `inferred` / `weak` / `strong` / `verified` |
| 时间轴 | `recordedAt`（轮次顺序）与 `occurredAt`（epoch day）；`validFrom` / `validTo` 是有效期，不是记录时间 |
| 身份 | `Claim` 的 id 是内容哈希，因此跨口袋引用只允许指向 Event/File；每个 v5 节点保留 `legacyId` |
| 投影 | legacy 边经 `EDGE_MAP` 映射；无语义落点的结构边计入 `unmapped`，不硬套含义 |

### 证明、增量与验证

- `graphRoot` 是规范化节点/边字节上的 Merkle 根；单条 claim 可带 O(log n) 包含证明离线验证，不需要持有整图。
- 失效判断按 `deps.json` 里的**内容哈希**，不是 mtime 加 size；改一个块（block）在 1k 夹具上约 3 ms，增量与全量重建的 `graphRoot` 逐字节相同。也就是说：内容变了但 size、mtime 没变，缓存照样重建。
- 三级验证：`constructed`（本次派生，按构造成立）、`segment-crc+root`（读路径：段 CRC32、结构解析、根比对）、`deep`（`verifyDeep` 逐叶复算并与现场派生比对）。
- 写路径是闸门：从磁盘读出的缓存必须先过 `verifyDeep()` 才允许写回；`graph verify --deep` 还会把存储根与一次现场派生的根比对。
- `pack --contract` 产出的回执把快照绑定到 `graphRoot`、`leafCount`、包含证明与验证级别；`contract verify` 能发现正文、快照与证据漂移。回执证明的是完整性与漂移，不证明记忆客观为真；3.8 不做签名或身份系统。

### 工作区图两层（yuan）

`workspace-graph/v6` 是各口袋 v5 图的并集，节点 id 加口袋前缀（`api:event:T1`）。**规范层**（Event/Claim/Evidence/File 与 `affects`/`supports`/`corrects`）进规范字节、参与 `graphRoot`；**注记层**（`tag`/`pref`/`K` 节点，`tagged`/`updated-in`/`x-ref`/`derived-from` 边，以及 duplicate/shared-file/same-tag/temporal-near 派生边）不进。注记层**不可证明**——它是检索与聚合结构，不是断言；但它也**不可删**：删掉 tag 节点后 `same-tag` 与 `temporal-near` 会静默少边。

完整模块地图、存储布局、不变量与文档索引见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

第一次读代码库？先看 ARCHITECTURE §1–§2（四层结构与模块表），再看 §5–§7（图模型、身份与存储）。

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
| `context-pocket-quan preflight ` | 开工前门禁：工作树 + 质量 + 上下文契约 + 当前会话 |
| `context-pocket-quan contract verify ` | 校验 `.ctxpack.md` 内嵌回执是否仍然成立 |
| `context-pocket-quan frame ` | 查看上下文编译器帧：list / show / verify / audit / certify |
| `context-pocket-quan session ` | 检查点、恢复、验证任务连续性会话并查询历史暴露 |
| `context-pocket-quan agent ` | 分发隔离代理、追加分片日志、收集结果、审批合并、检查冲突与审计合并账本 |
| `context-pocket-quan proof ` | Exchange Fabric（`proof-packet/v1` experimental）：导出最小充分子图证明包（含排除证明与可选 Ed25519 签名）、离线验证（含独立 `tools/verify-proof.js`）、隔离导入（不写 Markdown/真实图）与人工审批提升 |
| `context-pocket-quan graph ` / `context-pocket-quan intent ` / `context-pocket-quan check-conflicts ` | 查询 node-graph/v5 图、登记本地写入意图或检查潜在冲突 |
| `context-pocket-quan policy ` / `context-pocket-quan scenario ` / `context-pocket-quan memory-diagnostics ` | 检查项目规则、比较隔离场景或诊断记忆问题 |
| `context-pocket-quan log append ` / `context-pocket-quan log amend ` | 记录轮次或补充缺失小节 |
| `context-pocket-quan absolute add ` / `context-pocket-quan req add ` / `context-pocket-quan decision add ` | 记录红线、需求或决策 |
| `context-pocket-quan state update ` / `context-pocket-quan preferences update ` / `context-pocket-quan code-map update ` | 更新当前状态、偏好或代码地图 |
| `context-pocket-quan handoff ` / `context-pocket-quan index ` | 生成交接（`--format v2` 可选加入会话指针）或刷新检索数据 |
| `context-pocket-quan distill ` / `context-pocket-quan import ` / `context-pocket-quan merge ` | 提出知识、导入记录或合并口袋 |
| `context-pocket-quan hub ` / `context-pocket-quan archive ` / `context-pocket-quan repair ` / `context-pocket-quan migrate ` | 管理项目登记、历史与口袋格式 |

## 数据、兼容性与安全

- 口袋格式仍为 `v2`；3.8 包版本线不改变磁盘数据结构，也不要求迁移。
- 口袋是可读、可移植的 Markdown；派生缓存可以删除并重建，quan 的 `node-graph/v5` 是纯派生投影，同一份 Markdown 可重建出字节相同的结果。投影版本变化会使 3.6 回执校验时报 `STALE_SNAPSHOT`，详见[运行时说明](docs/CONTEXT-RUNTIME.md)。
- 契约模式只读：不刷新搜索索引、不写图缓存；唯一的写入是显式给出的 `--out`。
- `.ctxpack.md` 回执证明完整性与漂移，不证明记忆内容客观为真；3.8 不做签名或身份系统。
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
