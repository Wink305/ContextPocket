# ContextPocket 路线图（3.8 起）

> 状态：2026-12-12 规划更新（2026-12-11 完成 3.8 收口，初版 2026-12-05 修订），按 Xi / Quan / Yuan 三个版本分别排期。
>
> 本文是 3.8 起的排期依据。3.6 / 3.7 的历史与设计见 `ROADMAP-2.0.md` 与本文 §17。
> 归档：`.workbuddy/backup/2026-12-05/roadmap-redesign/`（v2 含可视化、v3 节点内核、v4 直白写法、v5 分版本初稿）。
>
> 规则：一个版本解决一个问题；前一版的技术门禁通过才启动下一版；每版都有明确的停止条件（§16）；三个版本的内容分别写，不默认每个版本都要给三个版本加功能。
>
> **2026-12-07 状态更新**：单口袋图已按批准的四条 schema 决策实现为 `node-graph/v4`，
> 规范化同步升到 `canonicalization/v2`（`occurredAt` 为 epoch day、边新增 `span`/`basis`、
> `scope` 不再取 `intra`/`cross`）。树上已实现、**未发版**；Yuan 收编仍未切换。
> 因此 §1–§2 里以 `node-graph/v3` 描述的"现状"是 3.8 动工前的基线，
> 现行契约见 §5.3 兼容矩阵、§6.2 与 `docs/DECISIONS-3.8.md`。
>
> **2026-12-11 收口状态**：3.8 的 Quan 图内核 / 分段存储 / Merkle / 三级验证 / receipt v2、
> Yuan 工作区图收编（`workspace-graph/v5`，2026-12-10 切换）与 Xi 零写盘 / 字节稳定 / 差分真值
> 均已落地，`npm run lint`、主套件、`lang` 与 `lite` 全套通过；§6.6 仅剩两项明确非阻塞记录
> （Node 14/16 本地未实跑、10k 热查询仅记录）。**3.8 尚未 commit / tag / 发布 GitHub Release**，
> 发布动作等维护者明确指令；本项目不发 npm。下文 §1–§2 的 v3 基线、§6.6 的逐条实测批注与
> §17 历史表均保留当时口径，现状以代码、`docs/GRAPH-SCHEMAS.md` 与 §6.6 最新批注为准。
>
> **2026-12-12 规划更新**：3.9 重排为“精准记忆供给与可信关联”，施工版见
> [`PLAN-3.9.md`](PLAN-3.9.md)；3.10 重排为“记忆演化与可解释任务推演”，施工版见
> [`PLAN-3.10.md`](PLAN-3.10.md)。Xi 突出快速写入、超快且准确的读取；Quan 突出
> Token / 任务效率、快速精准图检索、记忆沉淀与文件关系；Yuan 必须是 Quan 全功能超集，
> 再增加跨项目、跨口袋检索路由、稳定身份与不漂移关系。
> **2026-12-19 版本收口与正式发布**：原 3.10 规划已整体折进 3.9 系列，随 **3.9.7** 正式发布（`ContextPocket-3.9-Xi`、`ContextPocket-3.9-Quan`、`ContextPocket-3.9-Yuan`），不再单独发 3.10 / 3.10.x；下表中 3.10 / 3.10.x 条目保留作历史追溯。
> 下文 §7–§8 保留原始查询与推演设计，新文档承接而非删除这些能力；§8 推演部分现已实现。

> **2026-12-26 版本收口与正式发布**：4.0 系列首个定版 4.0.0（2026-12-25）之后，**4.0-v1** 是文档重写版（2026-12-26），以单一 tag `ContextPocket-4.0-v1` 发布 xi / quan / yuan 与 WorkBuddy 插件包 `4.0-yuan-wb-v1`；本文其余内容保持原样，现状以代码与现行规范为准。
---

## 1. 三个版本现在的图能力

以下都可以在代码里复核。

| | **Xi**（`lite/`） | **Quan**（仓库根） | **Yuan**（`lang/`） |
|---|---|---|---|
| 包名 | `context-pocket-xi` | `context-pocket-quan` | `context-pocket-yuan` |
| CLI 命令 / MCP 工具 | 11 / 11 | 37 / 37 | 12 / 48 |
| 核心 Markdown 文件 | 5 | 10 | 继承 Quan |
| 派生缓存 | 无 | `search-index`、`graph` | `repo-map`、`search-index`、`workspace-graph`、`knowledge-index` |
| 图命令 | `graph`（旧 links 图，运行时派生，零写盘） | `graph`（`graph-query.js` 的 6 个固定动作） | `context`（workspace 图）+ `pocket graph`（代理 Quan） |
| 节点词汇 | T / file / ADR / R / tag（v2） | 14 类节点、13 类边（`node-graph/v3`） | 两套并存，见 §1.1 |
| 证据强度 | 只有 `strong` / `weak` 两档 | `evidenceStrength` 四档 + `claimStatus` | 继承 Quan |
| claim / evidence 概念 | 无 | 有 | 有，但只在单口袋内 |
| 跨口袋 | 不支持 | 不支持 | 支持，但只在旧词汇上 |
| `engines.node` | `>=14` | `>=14` | `>=14` |

### 1.1 决定路线图形状的七个结构事实

1. **Quan 的图内核在 `shared/`，Yuan 是逐字节副本，不能分叉。**
   `shared/manifest.json` 列了 44 个文件，目标为 `lib` 与 `lang/lib`（Xi 只同步 `event-id.js` 和 `files.js`）。清单包含 `node-graph.js`、`graph-query.js`、`projection-kernel.js`、`graph-core.js`、`memory-snapshot.js`、`memory-ir.js`、`policy.js`、`context-contract.js`、`scenario-analysis.js`。
   同步由 `scripts/sync-core.js` + `tests/shared.js` 锁死；另有 10 个 Quan 运行时模块、`help.js`→`quan-help.js`、`modes.js`→`quan-modes.js`、`bin/context-pocket.js`→`bin/quan-pocket.js` 与 `templates/` 由 `scripts/sync-yuan-quan.js` 锁死。两个脚本都在 CI 与 `scripts/release.js` 的门禁链里。
   结论：改 Quan 内核等于同时改 Yuan。Yuan 独有的 22 个文件（`audit`、`capture`、`consolidate`、`context`、`decay`、`diagnostics`、`forget`、`memory-workspace`、`merge-workspace`、`quan-bridge`、`quan-help`、`quan-modes`、`recap`、`relation-ledger`、`relation-source`、`repomap`、`workspace-graph`、`workspace-index`、`workspace-knowledge`、`workspace-relations`、`workspace-retrieval`、`workspace`）是 Yuan 唯一能自己决定的地方。

2. **Xi 可以独立版本，但图的形状被锁死。**
   `lite/tests/compat.js` 用同一份口袋跑 Xi 与 Quan 两边的 `parser` / `query` / `links` / `writer`，对派生结果做 `deepStrictEqual`。所以 Xi 不能单方面改变图的形状，但可以独立发版。

3. **Yuan 现在有两套图，词汇不同、缓存不同、新鲜度模型不同。**

   | | 单口袋图 | 工作区图 |
   |---|---|---|
   | 文件 | `lang/lib/node-graph.js`（856 行） | `lang/lib/workspace-graph.js`（962 行） |
   | 版本标识 | `NODE_GRAPH_SCHEMA = 'node-graph/v3'`（字符串） | `WORKSPACE_GRAPH_VERSION = 3`（整数） |
   | 节点类型 | Event、Claim、Evidence、File、Contract、Constraint、Decision、Commit、Test、Workflow、Symbol、Hypothesis、Impact、Rule | T、ADR、R、correction、file、tag |
   | 边类型 | affects、depends-on、supports、refutes、verifies、violates、supersedes、corrects、implements、assumed-in、declared、hypothetical、predicts | 派生分组 duplicate、shared-file、tag、near |
   | 节点字段 | id、type、contentHash、source、recordedAt、validFrom、validTo、scope、status、evidenceStrength、provenance、legacyId、label | 无 contentHash、无 evidenceStrength、无 validFrom/validTo |
   | 缓存 | 无持久化，每次调用全量重建 | `.contextpocket/workspace-graph.json`，按口袋签名增量重建 |
   | 上限 | 无 | `MAX_GROUP = 5`、`MAX_NEAR_PER_KEY = 20`、`MAX_NEAR_PAIRS = 400`、`MAX_DERIVED_EDGES = 2000` |
   | 入口 | 只能通过 `pocket` 代理，单口袋 | `context`、`audit` |

   两套图之间没有共享节点身份。工作区图里没有 Claim、Evidence、Contract、Constraint，所以跨口袋问不了"别的口袋里哪条结论支持或反驳这条"。

4. **工作区图的缓存栅栏会漏掉改动。**
   `lang/lib/workspace-graph.js` 的 `pocketSignature()` 用 `mtimeMs + ':' + size` 判断源文件是否变化。内容改动但 size 与 mtime 都不变时（同一次写入内改写、工具保留 mtime、还原到相同大小）缓存不会失效，返回旧图。这违反不变量 2。

5. **node-graph/v3 没有共享原语层。**
   `shared/graph-core.js`（252 行，三份副本）提供的是 WHEN 日期时间轴、`pocket:Tn` 跨口袋引用解析、按日期判断活跃、有界邻接与 BFS，服务对象是工作区旧图。node-graph/v3 的遍历、排序、哈希都写在 `node-graph.js` 与 `graph-query.js` 内部。任何新算法要么写两遍，要么两边漂移。

6. **Yuan 的命令面与工具面不对称。**
   12 个 CLI 命令，48 个 MCP 工具（11 个 workspace 工具 + 通过 `quan-bridge.js` 代理的 Quan 工具）。不变量 4 要求对称，目前没有测试锁住这个映射。

7. **Xi 的数据模型里没有 claim 与证据强度。**
   `lite/lib/` 里没有 `evidenceStrength`、`claimStatus`、`Claim`。Xi 的 `graph` 只有 `--type`、`--limit`、`--json`，没有时间过滤，没有遍历预算上报（`search` / `why` 的 `--expand` 有 `expansionTruncated`，`graph` 没有）。

### 1.2 三个版本各自的定位

- **Xi**：无状态参考实现。不加缓存、不加证明、不加推演。它的价值是零写盘、零清理、可以嵌进任何地方，并且能作为 Quan / Yuan 缓存的对照真值。
- **Quan**：节点图内核。所有存储、增量、证明、查询、推演的工作都在这里，改动自动进 Yuan。
- **Yuan**：把两套图收成一套，并让跨口袋能力落在 v3 词汇上。Yuan 的工作只能在它的 18 个独有文件里做。

---

## 2. 现在的问题

按影响排序。每条都能在代码里复核。

| # | 问题 | 位置 | 影响 |
|---|---|---|---|
| 1 | 节点图每次调用全量重建，没有持久化 | `shared/node-graph.js:190 buildNodeGraph()`；`graph-query.js:9`、`context-contract.js:352`、`scenario-analysis.js:215` 各自重建 | 图越大越慢，同一份数据被重复计算多次 |
| 2 | 场景分析复制整个口袋 | `shared/scenario-analysis.js:124 copyPocketMarkdown()` + `removeDir()` | 每个分支一次全量磁盘 IO，不能组合，不能一次比较多个方案 |
| 3 | 节点只能被固定动作读取 | `graph-query.js` 只导出 `show / path / impact / timeline / diffContract / lint` | "谁依赖这个文件""这条结论有哪些证据"只能由调用方自己拼 JSON |
| 4 | 没有图级摘要和证明 | receipt 绑定 `snapshotId` 与哈希，但没有节点图的根，也没有包含证明 | 无法只验证一条结论；无法把子图交给别人验证；无法证明某个节点不存在 |
| 5 | 节点身份与生命周期缺机制 | 3.6 有 `CP-EVENT`，但合并、去重、冲突仍靠报错和人工 | 多写者场景下冲突不可计算；重复节点没有清理路径 |
| 6 | Yuan 有两套词汇不通的图 | `lang/lib/node-graph.js` 与 `lang/lib/workspace-graph.js`，见 §1.1 第 3 条 | 跨口袋拿不到结论与证据；两套缓存、两种新鲜度模型、两个版本标识 |
| 7 | 工作区图缓存栅栏用 mtime + size | `lang/lib/workspace-graph.js:66 pocketSignature()` | 内容变了但 size 与 mtime 不变时返回旧图，违反不变量 2 |
| 8 | node-graph/v3 没有共享原语层 | 遍历/排序/哈希散在 `node-graph.js`、`graph-query.js`；`graph-core.js` 服务的是工作区旧图 | 新算法必须写两遍，否则两边漂移 |
| 9 | Yuan 命令面与工具面不对称 | 12 个 CLI 命令对 48 个 MCP 工具，无映射测试 | 不变量 4 无法验证；工具面容易长出没有命令对应的东西 |
| 10 | Xi 的图输出没有稳定契约 | `lite/lib/links.js` 派生结果无 `schema` 字段、无稳定排序、无预算上报 | Xi 不能作为其他版本缓存的对照真值 |

第 6、7 条是 Yuan 独有的结构问题，第 10 条是 Xi 独有的。它们与前五条不同：前五条是"能力不够"，这三条是"已有能力之间对不上"。

---

## 3. 不变量

每个版本、每个版本分支都必须满足。任何版本都不能为了性能或功能破坏它们。

1. Markdown 是唯一内容真值。节点图、索引、缓存、receipt、证明包都可以删除并重建。
2. 同一快照 + 同一投影版本产生字节相同的结果。增量结果必须与全量结果逐字节一致。
3. 不新增运行时依赖，离线可用。不引入图数据库、向量库、常驻服务或云端能力。
4. CLI 与 MCP 共用同一查询层，命令面与工具面对称。新能力优先作为已有命令的 action 或 flag，不新增工具名。
5. 不使用文件 mtime 推断事实时间。时间只来自 `recordedAt`、`validFrom`、`validTo`。mtime 只能用于缓存栅栏，且必须可被内容哈希替代。
6. 不静默写盘。写入必须显式批准；诊断和推演只产出可预览、可审批、可回滚的提案。
7. 弱证据不能单独支撑 GO。反事实产物标记 `hypothetical`，不进入真实图。
8. 推导值必须标注 `derived: true` 和来源轨迹，不参与 GO / ASK / STOP 判定。
9. LLM 可以解释图，不能修改图事实。
10. **三个版本对同一份口袋派生的图必须一致。** Xi 与 Quan 由 `lite/tests/compat.js` 锁，Quan 与 Yuan 由 `shared/manifest.json` + `tests/shared.js` 锁。任何版本不得单方面改变图的形状。
11. **证据传播不跨口袋。** 不同口袋是不同的信任域。跨口袋只通过显式边连接，显式边不提升证据强度。
12. **Xi 不写任何派生文件。** 除 `log append` / `log amend` 这类显式写入外，Xi 的命令执行后口袋目录必须逐字节不变。
13. **内核不得依赖版本独有文件。** `shared/manifest.json` 清单内的文件不得 require Yuan 独有的 18 个文件，也不得 require Xi 独有的文件。

---

## 4. 版本规则与依赖

### 4.1 版本号规则

| 概念 | 含义 |
|---|---|
| `family` | 数据格式 + `shared/` 核心契约。三个版本共享，当前 `3.8` |
| Quan 版本号 | 与 Yuan 同步。理由：`shared/manifest.json` 50 个共享文件 + 两个同步门禁 |
| Xi 版本号 | 独立。理由：只共享 2 个文件，且 `lite/tests/compat.js` 已经锁住图一致性 |

### 4.2 版本列车与依赖

| 版本 | 主题 | 解决的问题 | 依赖 | 状态 |
|---|---|---|---|---|
| 3.8 | 存储与增量 | §2 第 1、4、7、8、10 条 | 3.7 收口 | 已发布（`ContextPocket-3.8`，2026-12-11） |
| 3.9 | 精准记忆供给与可信关联（[施工版](PLAN-3.9.md)） | Xi 读写路径、Quan / Yuan 大型图快速精准检索、Token / 任务效率、沉淀与文件关系、Yuan 全功能继承与跨口袋关系漂移 | 3.8 全部验收 | 已正式发布（3.9.7，2026-12-19，`ContextPocket-3.9-Xi` / `-Quan` / `-Yuan`）；M0–M5 与原 3.10 规划全部实现；未达标项见 `docs/BENCH-3.9.md` |
| 原 3.10（已并入 3.9.7） | 记忆演化与可解释任务推演（[施工版](PLAN-3.10.md)） | 记忆生命周期、反馈闭环、方案影响不可见、证据强度不可计算 | 3.9 全部验收 | 已并入 3.9.7；代码、真实任务反馈闭环与门禁完成（2026-12-19，`develop`），不再单独发版 |
| 原 3.10.x（已并入 3.9.7） | 最小核与反事实解释 | 违反原因不可定位、判定变化不可解释 | 原 3.10 + `docs/INVARIANTS.md` | 已随 3.9.7 交付 |
| 3.11 | 扩展与代码级节点 | 节点类型写死，代码因果只到文件级 | 3.9.7（含原 3.10）已全部验收 | 已并入 4.0 M4 Evidence Fabric（`docs/PLAN-4.0.md` §4；provider ABI/宿主/worker、符号提取、测试证据、test-select、并行投影与工作区 provider/test-select 在 `feat/4.0-m4` 实现） |
| 3.12 | 跨工作区证明包 | 结论无法交给别人验证 | 3.11 + 两个工作区 + 外部团队 | 已并入 4.0 M5 Exchange Fabric（`proof-packet/v1` experimental） |
| 4.0 | Proof-Carrying Context Fabric（[施工版](PLAN-4.0.md)，[发布说明](CONTEXT-FABRIC.md)） | 上下文供给缺覆盖/连续性/并发/证据/交换证明；多智能体写冲突；跨机结论无法断网核验 | 3.9.7 + 原 3.11 / 3.12 并入 | **4.0.0 正式发布（2026-12-25）**：M0–M6 核心完成，签名默认开启、`ledger-bundle/v1` 六段账本离线验证、Hai merge 角色地基落地；`proof-packet/v1` 保持 experimental；WorkBuddy 插件包另属 `4.0-yuan-wb`（WB1–WB4）。现以 4.0-v1 文档重写版在单一 tag `ContextPocket-4.0-v1` 下发布（见上方 2026-12-26 说明） |
| 4.0-yuan-wb | WorkBuddy 插件包（基于 Yuan） | WorkBuddy 主/子智能体接入与口袋交流 | 4.0.0 发布点 + Yuan | 独立分支 `feat/4.0-yuan-wb`，资产 `ContextPocket-4.0-yuan-wb-v1.zip`（挂单一 tag `ContextPocket-4.0-v1`），只基于 Yuan、子智能体必须是 Yuan；原则「消息不是事实，会议不是记忆」 |
| 4.1（Hai） | Hai 最小闭环与任务运行时治理 | 评审队列、受控 hub merge、pull 只读 overlay、契约阻断合并 | 4.0 地基 + Hai 启动评审条件 | 后续独立规划，不随 4.0 发布；启动条件评估见 `docs/BENCH-4.0.md` |
| 4.x | 任务运行时与 CI 门禁 | 契约和不变量不能阻断合并 | 4.0 或按需 | 无时间承诺 |
| 5.0 | 交换协议 | 第三方无法交换和验证上下文 | 4.x | 无时间承诺 |

**3.8 内可并行的部分**：

| 工作项 | 依赖 |
|---|---|
| 3.8 Quan 规范化、黄金向量、`graph-primitives`、`graph-store`、`merkle` | 无 |
| 3.8 Yuan 修 `pocketSignature()` 缓存栅栏 | 无 |
| 3.8 Xi 零写盘测试、`graph --json` 字节稳定 | 无 |
| 3.8 Yuan 工作区图收编（双跑 + 切换） | 3.8 Quan 增量投影完成 |
| 3.8 Xi 差分对照真值 | 3.8 Quan 增量投影完成 |

**排期规则**：

- 前一个版本的技术门禁全部通过，才启动下一个版本。三个版本分别判断。
- 原 3.10.x 已并入 3.9.7，作为其内部里程碑，不单独发版。
- 3.12 未排期。满足前置条件后才进入版本列车。
- 4.x 和 5.0 没有时间承诺。
- npm 发布继续搁置，除非维护者重新明确授权。

### 4.3 每版内容矩阵

不给某个版本加功能，也是这个版本的决定，需要写明理由。

| 版本 | Xi | Quan | Yuan |
|---|---|---|---|
| 3.8 | 零写盘测试、字节稳定 JSON、无状态对照真值、`--as-of`、预算上报 | 规范化、增量投影、Merkle、receipt v2、缓存栅栏、共享图原语 | 继承内核；收编工作区图；修缓存栅栏；统一版本标识与词汇映射 |
| 3.9 | Fast Lane：追加、最近 / 精确 / 流式读取与单跳邻接 JSON；11 命令 / 11 工具、零派生写盘不变 | Query IR、8 查询、Precision Graph Retrieval、Context Capsule、Distill Candidate、文件关系契约、MemoryBench / RetrievalBench / TaskBench；3.9.7 并入原 3.10 的生命周期、belief/v1、Overlay、Capsule Diff、Task Outcome、维护提案、重复与漂移检查、不变量/最小核 | **包含 Quan 全量能力**；复用同一检索内核，增加 workspace-retrieval、Relation Ledger、稳定端点、Pin Policy、跨口袋查询与分域预算；禁止自动重绑；3.9.7 并入分域传播、工作区 Overlay 与分口袋结果反馈 |
| 原 3.10（并入 3.9.7） | 不做推演，继续作为无状态对照真值 | 生命周期、belief/v1、Overlay、Capsule Diff、Task Outcome、维护提案、重复与漂移检查（已并入 3.9.7） | 包含 Quan 全量能力；分域传播、工作区 Overlay、分口袋结果反馈；跨口袋不传播证据强度（已并入 3.9.7） |
| 原 3.10.x（并入 3.9.7） | 不做 | 最小核、why-not（已并入 3.9.7） | 继承 |
| 3.11 | 不做 provider；基线不漂移 | provider、符号节点、测试证据摄入、test-select、并行投影、副本治理 | 工作区级 provider、workspace test-select、内核依赖边界 |
| 3.12 | 不做 | 证明包导出与验证 | 跨工作区证明包交换 |

---

## 5. 工程约束

### 5.1 代码预算（净增行数，超过就砍功能，不放宽版本）

| 版本 | Xi | Quan（含 `shared/`） | Yuan 独有文件 |
|---|---|---|---|
| 3.8 | +300 | +3,000 | +800 |
| 3.9 | +200 | +2,000 | +900 |
| 原 3.10（并入 3.9.7） | 0 | +2,500 | +600 |
| 原 3.10.x（并入 3.9.7） | 0 | +1,500 | 0 |
| 3.11 | +100 | +3,000 | +800 |

测试与夹具占新增代码 ≥30%。Xi 的预算只用于测试与输出字段，不用于新能力。

### 5.2 删除规则

每个版本必须移除至少一条旧路径，不能只加不减。

- 3.8 Quan：删除 `context-contract`、`graph-query`、`scenario-analysis` 里各自重复的全量重建调用，统一走一次投影。
- 3.8 Quan：删除 `node-graph.js` 与 `graph-query.js` 里各自的遍历/排序/哈希实现，统一走 `shared/graph-primitives.js`。
- 3.8 Yuan：删除 `workspace-graph.js` 里自己从 Markdown 派生的路径（`parsePocketAll` + `deriveLinks`），改为消费单口袋 node-graph/v4 投影。
- 3.9 Quan：删除固定动作里重复的遍历、过滤、节点 ID 映射与整图解构，统一走查询执行器和 Precision Graph Retrieval。
- 3.9 Yuan：删除工作区检索里独立维护的节点解析 / BFS 路径，单口袋取证统一复用 Quan，全量能力由 capability 清单和契约重跑锁定。
- 原 3.10（并入 3.9.7）Quan：删除 `copyPocketMarkdown` / `removeDir` 路径。
- 3.11 Quan：删除手工维护 `shared/` 与 `lib/` 双份副本的流程，改为生成加校验。

### 5.3 兼容矩阵

| 对象 | 3.8 | 3.9（含 3.9.7） | 原 3.10（并入 3.9.7） | 3.11 |
|---|---|---|---|---|
| 数据格式 | v2 Markdown | v2 | v2 | v2 |
| 单口袋节点 schema | v4（3.8 已实现：occurredAt / span / basis） | v4 | v4 | v4（3.11 新类型另行评估 v5） |
| 工作区图 schema | `workspace-graph/v4`（新，字符串标识） | 同 | 同 | 同 |
| 投影内核 | v1 / v2 | v2 | v2 | v2 |
| receipt | v1 / v2 | v1 / v2 | v1 / v2 | v1 / v2 |
| 查询 IR | — | v1 | v1 | v1 |
| Xi 图输出 | `xi-graph/v2` | 同 | 同 | 同 |

旧 receipt 必须继续可验证。不强制迁移。新增字段只能追加，消费者必须容忍未知字段。

`workspace-graph` 从整数版本 3 迁到字符串 schema `workspace-graph/v4` 是破坏性变更：旧缓存文件必须被识别并重建，不做静默兼容。

### 5.4 并发模型

- 3.8 到 3.11 明确只支持单写者。一个口袋同一时间只允许一个进程写入。
- 读路径用源文件内容哈希集合做缓存栅栏：每次调用先取快照身份，与缓存 manifest 比对，不一致就重建对应部分。mtime 栅栏在 3.8 全部替换掉。
- 多写者、跨进程锁、冲突合并放到 4.x。在此之前文档写明限制，不假装支持。

### 5.5 Node 版本

| 版本 | 3.8 起的 `engines.node` | 理由 |
|---|---|---|
| Xi | 保持 `>=14` | 轻量是产品身份；Xi 不用 worker、不用 `structuredClone`、不用新哈希 |
| Quan | 抬到 `>=18` | 并行投影、`structuredClone`、更快哈希、Ed25519 内置 |
| Yuan | 抬到 `>=18` | 与 Quan 同步 |

CI 矩阵当前是 `18 / 20 / 22`。Xi 需要额外一个 `14` 与 `16` 的 job 跑 `lite/tests/run.js`，否则"保持 14"只是声明。同步写入 `docs/COMPATIBILITY.md` 与弃用说明。

> **2026-12-07 已落地**：Quan / Yuan 的 `engines.node` 抬到 `>=18`；Xi 保持 `>=14`。
> CI 新增 `xi-lite` job 在 Node 14 / 16 上跑 `lite/tests/run.js` 的 `core` / `zero-write` / `compat`
> 三条套件（必须全绿）。`metrics` 在那两个 job 里只作参考 —— 它依赖 `npm pack` 的输出格式
> 与主包体积，旧版 npm 的结果不可比；Xi 的打包基线仍由 `gate` job 在 18 / 20 / 22 上硬锁。
> 弃用说明已写入 `docs/COMPATIBILITY.md`。
> **尚未验证**：Node 14 / 16 上的实际运行结果要等 CI 首次跑出来，本地只有 Node 22。

### 5.6 打包基线

任何 `docs/` 增删都要同步 `package.json` 的 `files` 白名单和 `lite/tests/metrics.js` 的文件数与体积基线。Xi 的文件数、打包体积、缓存模块数三项基线在 3.8 到 3.11 期间不允许上漂。

---

## 6. 3.8 存储与增量

### 6.1 目标

1. 同一份数据只计算一次，后续读取复用结果。
2. 单个 Markdown 文件改动只重建受影响的节点和边。
3. 每条 claim 可以单独验证，不需要持有整图。
4. 缓存损坏时能发现并重建，不返回错误结果。
5. 两套图共用一套遍历、排序、身份与哈希原语，不再各写一份。
6. Yuan 的工作区图与单口袋图用同一套词汇，跨口袋能拿到结论与证据。
7. Xi 的图输出字节稳定、零写盘，可以作为其他版本的对照真值。

### 6.2 Quan（主线）

#### P0：规范化与节点记录

`docs/CANONICALIZATION.md` 固定以下规则：

| 项 | 规则 |
|---|---|
| 字符串 | Unicode NFC；不做大小写折叠（`label` 保留原样，`id` / `type` 等 key 字段单独规范化） |
| 对象键 | 按 UTF-16 码元升序 |
| 数字 | 整数用十进制、无前导零；不使用科学计数法；**浮点禁止出现在规范化输入里**，schema 层面拒绝 |
| 布尔 | `true` / `false` 小写 |
| 缺省值 | 显式写出（`null` 也写），与 `NODE_FIELDS` / `EDGE_FIELDS` 一致，不省略键 |
| 时间 | `recordedAt` / `validFrom` / `validTo` 统一 epoch day（整数天）；需要更细粒度时用 epoch ms，并在 schema 里声明 |
| 字节序 | 固定小端 |
| 哈希输入 | UTF-8 字节，无 BOM，无尾随换行 |
| 字段分隔 | 结构化字段用 `0x1f` 连接，避免字段内容含分隔符造成歧义 |

**黄金向量**（≥12 组，输入对象 → 期望字节），覆盖：空字符串、含换行与制表符的字符串、含 emoji 与组合字符的字符串、键顺序不同的对象、缺省字段、超长字符串（>64KB）、含 `\u0000` 的字符串、负数与零、同一时刻的不同时区表示、Unicode NFC 与 NFD 的同一文本、含 `0x1f` 的字段值、空数组与单元素数组。

**节点记录（CAS）**：

- 键 = `sha256(0x00 || 规范化节点字节)`；同内容只存一份。
- 记录内容 = 规范化节点字节 + 有序出边摘要列表（每条出边取 `to|type|evidenceStrength|scope` 的规范化串的哈希）。
- 字符串驻留表：`stringId (uint32) → 字节`；节点字段里存 stringId。
- 邻接只存下标：`outOffsets (uint32[n+1])`、`outTargets (uint32[m])`、`outType (uint8[m])`；反向邻接同构。

#### P0：增量投影

`assets/graph/deps.json` 结构：

```json
{
  "schema": "deps/v1",
  "sources": {
    "log.md": { "hash": "sha256:...", "nodeIds": ["..."], "edgeIds": ["..."] }
  },
  "nodeToSources": { "<nodeId>": ["log.md", "decisions.md"] }
}
```

流程：

1. 取快照身份（源文件内容哈希集合）。
2. 与 `deps.json` 比对，得到脏源集合。
3. 脏源的全部 `nodeIds` / `edgeIds` 进入脏集。
4. 脏节点的入边邻居加入受影响集（出边摘要变化会改变叶哈希）。
5. 只重派生脏源对应的子集。
6. 合并：新结果按 nodeId 覆盖；脏集中不再出现的 nodeId 标记删除。
7. 重算受影响叶到 Merkle 根的路径。

失效只依据内容哈希，不使用 mtime。保留 `buildNodeGraph()` 作为全量实现，用于增量正确性对照。

#### P0：Merkle 与 receipt v2

- 叶：`sha256(0x00 || 规范化节点字节 || 有序出边摘要列表)`。
- 内部节点：`sha256(0x01 || left || right)`。
- 叶序：按 nodeId 的 UTF-8 字节序升序。
- 奇数叶：最后一叶与自身配对（写明，不做隐式复制）。
- 根标识：`graphRoot = "sha256:<hex>"`，同时记录 `graphSchema`、`kernel`、`leafCount`。

**包含证明**：`(leafIndex, totalLeaves, [{ side, hash }...], leafBytes)`。验证方重算根并比对。

**非包含证明**：给出目标位置相邻两叶 `(left, right)` 及各自到根的路径。验证方断言 `left.id < target < right.id`（字节序），且两叶都在根下。边界：目标小于最小叶或大于最大叶时，给出单侧证明。

**receipt v2 字段**：

```json
{
  "v": 2,
  "snapshotId": "...",
  "projectionVersion": "node-graph/v4",
  "graphSchema": "node-graph/v4",
  "kernel": "v2",
  "graphRoot": "sha256:...",
  "leafCount": 1234,
  "proofs": [ { "kind": "inclusion", "nodeId": "...", "proof": { } } ],
  "prevReceiptHash": "sha256:..."
}
```

v1 继续可验证：验证方按 `v` 字段分派。v2 消费者必须忽略未知字段。

#### P0：缓存栅栏与损坏处理

`assets/graph/manifest.json` 结构：

```json
{
  "schema": "graph-cache/v1",
  "graphSchema": "node-graph/v4",
  "kernel": "v2",
  "snapshotId": "...",
  "sourceHashes": { "log.md": "sha256:..." },
  "segments": [ { "name": "nodes", "offset": 0, "length": 4096, "crc32": "..." } ],
  "graphRoot": "sha256:..."
}
```

读取前比对 `sourceHashes` 与当前快照。损坏处理矩阵：

| 损坏 | 检测方式 | 行为 |
|---|---|---|
| 段 CRC 不匹配 | 读时校验 | 丢弃缓存，全量重建，记 warning |
| 文件截断 | 长度与 manifest 不符 | 全量重建 |
| schema 不匹配 | `manifest.graphSchema` | 全量重建（不同 schema 不混用） |
| kernel 不匹配 | `manifest.kernel` | 全量重建 |
| `deps.json` 缺失或损坏 | 存在性 + JSON 解析 | 全量重建并重写 deps |
| Merkle 根与叶重算不符 | `graph verify --deep` | 报错 + 全量重建 + 记为异常事件 |
| 源哈希集合不一致 | 读前比对 | 只重建脏源对应部分 |

任何情况下都不返回部分结果。

**读路径的验证级别（3.8 a 档，见 `docs/GRAPH-VERIFICATION.md`）**：加载只做段 CRC32、
结构可解析、依赖表自洽、以及「叶表算出的根 == manifest 里的根」。**逐节点的叶复算不在
读路径上** —— 它在写缓存前（`serializeState` 的写时验证）与 `graph verify --deep` 里。
代价是显式的：一份被成对改过（节点内容 + 该段 CRC）的缓存能被读进来，
「加载即自洽」不再是保证。随机损坏仍然必被 CRC32 拒绝。

#### P0：共享图原语

新建 `shared/graph-primitives.js`，零 require（与 `graph-core.js` 一致）、不读文件、不用时钟。导出：

| 导出 | 作用 |
|---|---|
| `canonicalBytes(value)` | 规范化字节 |
| `nodeLeafHash(node, outEdges)` | 叶哈希 |
| `merkleRoot(leaves)` | 根 |
| `inclusionProof(leaves, id)` / `exclusionProof(leaves, id)` | 证明 |
| `verifyProof(proof, root)` | 离线验证 |
| `bfs(adjacency, start, { maxDepth, maxNodes, maxEdges })` | 有界遍历，返回 `{ order, truncated, visitedNodes, visitedEdges }` |
| `resolveNodeId(graph, ref)` | 引用解析（`T12` / `file:path` / `pocket:Tn`） |
| `compareNodeId(a, b)` | 字节序比较 |
| `stableSortById(items)` | 稳定排序 |

加一条测试：`node-graph.js` 与 `workspace-graph.js` 不得各自再实现遍历（用导出断言或重复代码检测）。

#### P1：内存索引

- 列存：`type: Uint8Array`、`status: Uint8Array`、`evidenceStrength: Uint8Array`、`recordedAt: Int32Array`（epoch day）、`validFrom` / `validTo: Int32Array`。
- `label` / `source` / `provenance` 走字符串驻留表 + `Uint32Array` 下标。
- 正反向邻接用偏移数组。
- 先满足 1k 节点的热查询，不急着做二进制文件。

#### P1：基准与属性测试

`scripts/bench-graph.js`：

- 合成口袋：1k 节点（约 200 轮 log + 30 ADR + 40 R）与 10k 节点。
- 四个场景：冷重建（删缓存后首次）、热查询（同进程第二次）、单文件增量（追加一轮 log）、全量对照。
- 输出：p50 / p95 / max、内存峰值、访问的源文件数、派生的节点数。写入 `docs/BENCH.md`。

**属性测试变异算子**（≥500 组随机序列，每组比较增量与全量的 `graphRoot` 与完整节点/边集合）：

追加一轮 log、修改某轮 Action 的文件列表、删除某轮、新增一条 ADR、修改 ADR 结论、给某轮加/删 tag、把某轮归档、修改 preferences、插入一条 correction、修改 WHEN 日期、重排两个小节顺序、写入后还原内容（哈希不变，作为"不应重建"的对照）。

**缓存损坏 fuzz**：随机截断、位翻转、版本替换、段表错位，断言不返回错误结果。

#### P2（3.8.x，按需）：二进制 CSR

触发条件：真实口袋达到 1k 节点后，热查询仍超过 20ms。未触发就不做。

触发后的段布局：`magic "CPGR"`、格式版本、段表（名称 / 偏移 / 长度 / CRC32）、字符串驻留段、varint 编码的偏移、固定小端、节点字段列存段、正反向邻接段、Merkle 叶数组段。

### 6.3 Yuan（继承内核 + 收编工作区图）

继承部分零工作量，由 `scripts/sync-core.js` 保证。以下是 Yuan 独有工作。

#### P0：工作区图改为单口袋 v3 图的投影

定义：`W = ⋃ 各注册口袋的 node-graph/v4 投影`，节点 ID 加口袋前缀 `pocket:nodeId`；跨口袋边 = 显式边（用户或已批准合并产生）+ 派生边（算法产生，恒 `weak`）。

派生边分组在 v3 词汇上的重新定义：

| 分组 | 旧定义 | 新定义 |
|---|---|---|
| `duplicate` | 两口袋的 T 节点文本相似 | 两口袋的 Claim 节点文本 MinHash 相似度 ≥ 阈值（默认 0.85），需精确复核 |
| `shared-file` | 两口袋的 file 节点路径相同 | 两口袋的 File 节点规范化路径相同 |
| `tag` | 两口袋的 tag 节点相同 | v3 里 tag 是节点字段不是节点；改为"共享 tag 的节点相连"，明确是检索辅助，不是语义边 |
| `near` | 两节点 WHEN 日期相差 ≤ N 天 | 两节点 `recordedAt` 相差 ≤ `graphNearDays`（默认 7） |

上限沿用并写清：`MAX_GROUP = 5`、`MAX_NEAR_PER_KEY = 20`、`MAX_NEAR_PAIRS = 400`、`MAX_DERIVED_EDGES = 2000`。超限按确定性顺序截断并报告。

缓存：`workspace-graph.json` + `workspace-graph.manifest.json`（每口袋内容哈希、schema、snapshotId、段校验）。

**迁移必须双跑**。差异报告结构：

```json
{
  "old": { "nodes": 0, "edges": 0, "byType": {}, "byGroup": {} },
  "new": { "nodes": 0, "edges": 0, "byType": {}, "byGroup": {} },
  "delta": { "addedNodes": [], "removedNodes": [], "addedEdges": [], "removedEdges": [], "typeShifts": [] },
  "perGroup": { "duplicate": { "old": 0, "new": 0 } }
}
```

报告写到 `docs/migration/workspace-graph-v4-diff.md`，每组差异必须有结论（预期 / 意外 / 待查）。切换条件：所有"意外"与"待查"清零。切换后删除旧路径，并保留一份旧图快照用于对照一个版本。

#### P0：修缓存栅栏

`pocketSignature()` 从 `mtimeMs + size` 换成源文件内容哈希。

测试：写入改动后把 mtime 改回原值、且改动前后 size 相同，断言缓存失效并重建出正确结果。

#### P0：统一版本标识与词汇映射

- `WORKSPACE_GRAPH_VERSION = 3` 改为字符串 schema `workspace-graph/v4`，与 `node-graph/v4` 同一命名规则；旧整数版本缓存被识别并重建。
- 写 `docs/GRAPH-SCHEMAS.md`，映射表：

| 旧 | 新 | 依据 |
|---|---|---|
| T | Event | 一轮对话即一个事件 |
| ADR | Decision | 决策 |
| R | Constraint | 需求在 v3 里按约束处理 |
| file | File | 同一概念 |
| correction | **暂不映射** | v3 的 14 类节点里没有对应类型；保留为 Event 的 `corrects` 边目标 |
| tag | **暂不映射为节点** | v3 把 tag 作为节点字段；硬套会把"这一轮打了这个标签"说成"这条结论被这个标签支持" |

每条映射一条测试；每个"暂不映射"一条"不产生该类节点"的测试。

#### P1：命令面与工具面对称化

- 把 12 个 CLI 命令与 48 个 MCP 工具的映射写成测试（`pocket <quan-command>` 与对应 MCP 工具一一对应）。
- 不对称的地方逐条列出并决定：补命令，还是收工具。决定写进 `docs/COMPATIBILITY.md`。

### 6.4 Xi（不参与存储，只做无状态参考实现）

Xi 不引入任何缓存、Merkle、增量、`deps.json`、manifest。二进制 CSR 与证明一律不进 Xi。

#### P0：零写盘测试

在口袋上跑完 Xi 的全部只读命令（`status`、`recall`、`search`、`why`、`graph`、`diff`、`handoff`、`verify`），前后对口袋目录做递归哈希，断言逐字节不变。

覆盖矩阵：命令 × 口袋状态（新建 / 有归档 / 有 preferences / 空），至少抽 12 组。这条测试是 Xi 的身份锁，之后任何版本都不允许破坏。

#### P0：字节稳定的图输出

`graph --json` 输出结构：

```json
{
  "schema": "xi-graph/v2",
  "nodes": [ ],
  "edges": [ ],
  "truncated": false,
  "visitedNodes": 0,
  "visitedEdges": 0
}
```

节点排序键 `id` 升序；边排序键 `(from, to, type)` 升序。同一口袋两次调用字节相同。

#### P0：Xi 作为差分对照真值

同一份口袋，Xi 现场派生的节点集合与边集合，必须等于 Quan 增量重建后的节点集合与边集合（投影到两边共有字段：id、type、label、from、to、type、evidence）。差异必须为 0。

这条把 Xi 变成 Quan / Yuan 缓存的回归网：缓存算错了，Xi 会指出来。依赖 3.8 Quan 的增量投影先完成。

#### P1：时间过滤

`graph --as-of <T-id>`：非负整数轮次号，节点 `recordedAt` ≤ T-id 且未归档。边界（等于 T-id）算包含。语义与主包 `search --as-of` 一致，写进文档。

**口径为什么不是日期（2026-12-08 更正）**：本节原先写的是 `<YYYY-MM-DD>`、与 Yuan `context --as-of` 一致。那是文档错误，三条硬理由：

- Xi 派生节点**没有日期字段** —— 只有 `recordedAt`（T-id 数字），没有 `when`。日期数据在 `log.md` 的 WHEN 行里，`deriveLinks` 没有投影进节点。
- **日期口径在 Xi 上语义不可用**：Yuan 的 `activeOnDate` 规定「没有日期的节点在 as-of 下不可见」（`if (!from) return false`）。Xi 的 file 节点没有日期，套日期口径会把 file 节点全部砍掉，图直接空掉。
- 补 `date` 字段要同时改主包派生层 —— `lite/tests/compat.js` 用 `deepStrictEqual(liteGraph, mainGraph)` 锁死整图。

无轮次身份的节点（file / tag 等，时间字段全为 null）在任何 `asOf` 下都保留：拿 asOf 去砍它们会凭空丢节点。边的两端必须同时在场——一条边指向当时还不存在的节点，这条边在那个时刻也不该存在。

#### P1：遍历预算上报

`graph` 输出加 `truncated`、`visitedNodes`、`visitedEdges`，与 `search --expand` 的 `expansionTruncated` 统一。

### 6.5 不做什么

**Quan**

- 不做二进制 CSR 的默认路径（先看真实需求，见 P2 触发条件）。
- 不做查询语言（3.9 也不做，见 §7.5）。
- 不做跨口袋合并。
- 不改变默认 `pack` 行为。

**Yuan**

- 不在工作区图里保留第二套 Markdown 解析路径。
- 不把派生相似边当证据（不变量 7）。
- 不在双跑差异报告清零前切换。

**Xi**

- 不给 Xi 加 Claim / Evidence / `evidenceStrength` / `claimStatus`。Xi 的数据里没有这些概念。
- 不给 Xi 加任何写盘路径、任何缓存文件。

### 6.6 验收

**Quan，1k 节点必须通过**

> 2026-12-07 核对：数字来自 `docs/BENCH.md` 的 v4 重跑（`--samples=200`）与全量门禁；
> 单块口径已按 §13.1 的场景变更生效。schema 升 v4 后字节与图根都变了，
> 旧数字（冷重建 76.55ms / 热查询 p95 2.87ms / 单块 4.1%）是 v3 口径，只作对照。

- [x] 冷重建 p95 97.65ms（≤300ms），热查询 p95 2.47ms（≤5ms），单块增量 2.98ms = 4.0%（≤10%）。单文件增量 19.3% 只作记录基准，不再作门禁。
- [x] 增量与全量的 Merkle 根相同（500 组随机变异 + 146 次 fresh 对照）。
- [x] 删除全部缓存后重建，输出字节一致。
- [x] §6.2 损坏处理矩阵的七种情况都有明确行为，且不返回部分结果。
- [x] receipt v1 可验证；v2 的包含证明和非包含证明可离线验证（含小于最小叶、大于最大叶两个边界）。
  > 2026-12-09：v2 已接进主线。`compileContract` 在 v1 回执构造完成后调用 `upgradeReceipt`，
  > `.ctxpack.md` 的内嵌回执带 `v: 2` / `graphRoot` / `leafCount` / `proofs`（上限 8 条，
  > 只针对硬约束对应的图节点），`prevReceiptHash` 恒为 `null`（回执账本尚未存在）。
  > v1 回执继续可验证，`tests/context-contract.js` 有两条锁：v2 可离线验证 + v1 兼容。
- [x] 黄金向量 19 组（≥12），字节锁 2448 条 digest。
- [x] `shared/graph-primitives.js` 存在；`graph stats` / `graph merkle` / `graph verify --deep` 已从 CLI 与 MCP 接入；`graph show/path/impact/lint` 读 `assets/graph/` 缓存（stale 自愈，missing 不写盘）。
- [x] `node-graph.js` 与 `workspace-graph.js` 不再各自实现遍历（测试锁）。
  > 2026-12-10：`workspace-graph.js` 的遍历只剩 `graph-core.expandByDate` 一处，
  > `node-graph.js` 没有遍历。`tests/lang.js` 的「the workspace graph is a v4 projection」
  > 对两个文件做源码级锁：出现 `queue.push(` / `visited.has(` 就红。
  > 仍存在的两处独立 BFS 在 `graph-query.js`（`findPath` / `impact`，需要 direction 与
  > route）与 `links-core.expandGraph`（quan 的 as-of 按 T-id 判活），不属于本条。
  > 2026-12-07 核对：这条锁**不是独立项**，它与 Yuan 收编是同一件事 —— §6.6 字面要求的是
  > `workspace-graph.js`，而该文件第 243–244 行仍在 `deriveLinks` + `parsePocketAll`。
  > 收编完成前这条锁无法添加。另有两处实测结论供后续排期：
  > ① `node-graph.js` 的 `compareStrings` 是裸 `<`（UTF-16 码元序），与 `graph-primitives`
  > 的码点序在代理对下顺序相反 —— 但 `buildLeaves` 内部用 `stableSortById` 重排，
  > **两种排序实测得到同一个 `graphRoot`**，所以统一排序不会动 2448 字节锁。
  > ② `graph-primitives.bfs` 只返回 `order / depthByNode / truncated`，缺 `direction`
  > 与 `route`，替代不了 `graph-query` 的 `impact` / `findPath`。
- [x] 零新增运行时依赖。
- [x] CLI 与 MCP 输出一致（2026-12-07：新增 `tests/mcp.js` 的行为级测试锁，逐条对比
  `stats` / `merkle` / `merkle --proof` / `merkle --absent` 四条输出与 proof+absent 互斥报错；
  显式排除 `elapsedMs`。判据已验证：向 MCP 的 stats 分支注入偏差后测试立刻变红）。
- [x] 全量门禁通过（2026-12-10：`sync-core` 50 files / 109 copies、278 个 js 语法检查、全部套件通过）。
  > 2026-12-10：工作区图切到 v5 后 `sync-core` 为 **50 files / 109 copies**、278 个 js；
  > `tests/run.js` 全套通过、`tests/run.js lang` **46**、`lite/tests/run.js` 25/8/12/1。
  > 主包 111 文件 / 583.3 kB（基线随定版上调，容差未动）。

**Quan，10k 节点作为扩展目标**

- [x] 冷重建 814.18ms（≤1.5s），单块增量 3.9%（≤5%）；热查询 p95 28.14ms 未达 ≤10ms，仅记录。
- [ ] 以上目标只有在存在真实 10k 口袋后才作为发布门禁；否则只记录基准，不对外承诺。

**Yuan**（2026-12-10 已完成收编并切到 `workspace-graph/v5`；"§9.2 第 7 条暂停、未开工"为动工前状态，见下方 2026-12-10 批注）

- [x] 工作区图不再调用 `parsePocketAll` / `deriveLinks`（测试锁：这两条 require 从 `workspace-graph.js` 消失）。
  > 2026-12-10：工作区图切到 `workspace-graph/v5` = `node-graph/v4` 投影 + 注记层。
  > `buildPocket` 走 `createSnapshot().nodeGraph`；`qualifyNode` / `qualifyEdge` /
  > `buildPreferenceNodes` / legacy `NODE_TYPE` 全部删除；pref 与 x-ref 改读
  > `parser.parsePreferences` / `parseLogAll`（解析不是投影）。源码级锁见
  > `tests/lang.js`「the workspace graph is a v4 projection and no longer derives the
  > legacy vocabulary」。
- [x] 双跑差异报告存在，每组差异都有结论，"意外"与"待查"为 0。
  > 2026-12-10：切换后双跑改成**工作区图 vs 每口袋独立投影**（`dualrun-workspace/v2`）。
  > 同一份夹具（2 口袋 / 4 轮 log / 1 个 `T1-fix` 更正块 / 2 ADR / 2 需求 / 3 偏好 /
  > 3 知识笔记）：规范层 38 节点与 14 条边**逐条相同**，注记层 9 节点 + 16 条边全部落在
  > 注记类型内，待查 0，规范化失败 0，派生边 9 条（六组齐全）。
  > `--strict` 同时检查层边界：注记类型出现在规范层、规范类型掉进注记层都算待查。
  > 映射表见 `docs/GRAPH-SCHEMAS.md`；`correction` 已覆盖（Event + `corrects`）。
- [x] 内容变化但 size 与 mtime 不变时，缓存失效并重建正确（测试锁）。
  > 2026-12-09 核对：`tests/lang.js` 的「workspace graph cache invalidates when content
  > changes but size and mtime do not」把全部源文件 mtime 钉死后改内容，断言
  > `inspectWorkspaceGraph` 报 stale、只重建变更口袋、增量与全量逐字节一致。
- [x] 工作区图 schema 为字符串标识；旧整数版本缓存被识别并重建。
  > 2026-12-09 核对：`WORKSPACE_GRAPH_VERSION = 'workspace-graph/v4'`，`readWorkspaceGraph`
  > 只认字符串；`tests/lang.js` 把缓存 version 改回整数 3 后断言重建成 v4 且节点集合不变。
  > 2026-12-10 起常量已切 `workspace-graph/v5`（v4 投影 + 注记层），本条保留当日口径。
- [x] `docs/GRAPH-SCHEMAS.md` 的每条映射有测试；两个"暂不映射"项各有"不产生该类节点"的测试。
  > 2026-12-10：`tests/lang.js` 的「every mapping row in GRAPH-SCHEMAS has a witness」
  > 逐条断言 T/ADR/R→Event（含 `legacyId`）、file→File、Evidence、Claim 的 `provenance.node`、
  > `modifies→affects`、Event→Claim 的 `supports`、pref 的 `updated-in` 指向 v4 Event，
  > 并断言规范层里不出现任何注记类型（tag/pref/K）。`correction` 夹具已补进双跑
  > （`## T1-fix` 块 → Event + `corrects` 边）。
  > 2026-12-09：文件已写（`docs/GRAPH-SCHEMAS.md`），给出规范层 / 注记层两层口径与逐条映射，
  > 三个注记类型（tag / pref / K）各有「不产生该类节点」的依据。
  > 仍缺：每条映射一条单测、`correction` 类型的一组夹具。
- [x] 派生边四组在注记层定义上各有测试；超限按确定性顺序截断并报告。
  > 2026-12-10：注记层拍板后（`DECISIONS-3.8` §16.2）四组的落点明确：duplicate 按
  > `legacyType`（decision / requirement）与 `pref` 分组，shared-file 按 `File.rawId`，
  > tag 按 `tag` 节点，near 按 Event 的日期与 `tagged` / `affects` 强边。
  > `tests/lang.js` 的「--graph-edges traverses ...」锁六种类型；双跑锁每组的计数 > 0；
  > 截断由「derived edges cap hub keys」锁住。
  > **与 §6.3 表格的偏差（如实记录）**：§6.3 把 `duplicate` 定义成「Claim 文本 MinHash
  > ≥ 0.85」，实现里展开期这一组仍是**归一化文本精确匹配**（ADR 标题 / 需求文本 /
  > 偏好 key+value），MinHash 那套在 `workspace overlap` 报告里（§14：128 置换 +
  > Jaccard 复核，只读、不产边）。两者不是同一件事：展开期要的是确定性弱边，
  > 报告要的是候选复核。若要把 MinHash 也接进 `--graph-edges duplicate`，属于 3.9
  > 的查询接口工作，不在 3.8 门禁内。
  > 2026-12-09：截断那半已有测试（`yuan: derived edges cap hub keys to five pockets and
  > flag truncation`）；「新定义」这半**缺的是决策不是测试** —— v4 的 `NODE_TYPES` /
  > `EDGE_TYPES` 里没有 `K`、`derived-from` / `covers` / `contradicts` / `duplicate-of`、
  > 以及 6 组工作区派生边，共 11 个类型没有落点。见 `DECISION-MEMO-3.8-CLOSEOUT.md` §0.3 / §3。
- [x] 12 命令 / 48 工具的映射有测试，不对称项已逐条决定。
  > 2026-12-09 核对：`tests/lang.js` 拉起真实 MCP 取 `tools/list`，与「11 个工作区工具
  > + 37 个 pocket 工具」逐条 `deepStrictEqual`，没有留待决定的不对称项。

**Xi**（2026-12-06 核对）

- [x] 零写盘测试在全部只读命令上通过（≥12 组组合）。
- [x] `graph --json` 两次调用字节相同，含 `schema` 字段。
- [x] Xi 与 Quan 在同一口袋上的节点集合、边集合一致（差分测试，差异为 0）。
- [x] `--as-of` 的边界行为有测试（2026-12-08：Xi `graph --as-of` 已实现，边界「等于 T-id 算已生效」有测试，
  另有 CLI ↔ MCP 同源锁与非法值拒绝）。口径分歧**已决**：§6.4 P1 的 `<YYYY-MM-DD>` 声明已更正为
  非负整数 T-id，理由见该节——Xi 派生层没有日期字段，且日期口径会把无日期的 file 节点全部砍掉。
- [x] `lite/tests/metrics.js` 的 Lite 文件数、体积、模块数基线未上漂（本轮只上调主包基线）。
- [x] `lite/tests/compat.js` 仍然通过。
- [ ] Node 14 与 16 上 `lite/tests/run.js` 通过（2026-12-08：CI 已加 `xi-lite` job 跑 core / zero-write / compat，
  metrics 因依赖 `npm pack` 输出格式标为 toolchain-sensitive。**本地只有 Node 22，14/16 尚未实跑验证**）。

---

## 7. 3.9 查询接口

> **2026-12-12 当前口径**：本节是原始查询层设计，已由 [`PLAN-3.9.md`](PLAN-3.9.md) 承接并扩展为
> “精准记忆供给与可信关联”。本节的 Query IR、八查询、跨口袋显式边、预算和 Xi 单跳邻接不删除；
> Quan / Yuan 新增共用 Precision Graph Retrieval，Yuan 必须完整继承 Quan 并增加工作区路由；
> 实施范围、对象契约与验收以施工版为准。

### 7.1 目标

1. 常见问题可以用一条命令回答，不再由调用方拼 JSON。
2. 查询有明确预算，超出时报告截断，不静默少给。
3. 同一快照、同一查询产生相同结果。
4. 跨口袋能问出结论与证据，结果标注来源口袋。
5. 跨口袋连接只来自显式动作或已批准合并，派生相似边不进入证据推理。

### 7.2 Quan

#### P0：JSON 查询 IR，不做表面语法

```json
{
  "irVersion": 1,
  "from": { "node": "file:shared/node-graph.js" },
  "edge": { "types": ["affects"], "direction": "out", "minStrength": "weak" },
  "to": { "type": ["Claim"], "where": [ { "field": "status", "op": "=", "value": "active" } ] },
  "where": [ { "field": "evidenceStrength", "op": "in", "value": ["strong", "verified"] } ],
  "asOf": "2026-12-01",
  "expand": { "maxHops": 2 },
  "return": [ { "field": "id" }, { "field": "label", "as": "name" } ],
  "orderBy": [ { "field": "recordedAt", "dir": "desc" } ],
  "limit": 50,
  "budget": { "maxNodes": 5000, "maxEdges": 20000, "maxMs": 2000 }
}
```

**字段白名单**：节点 13 个字段（`NODE_FIELDS`），边 10 个字段（`EDGE_FIELDS`）。

**算子白名单**：`=`、`!=`、`in`、`lt`、`lte`、`gt`、`gte`、`prefix`、`exists`、`between`、`isNull`。

**类型与比较语义**：

| 类型 | 字段 | 比较 |
|---|---|---|
| enum | `type`、`status`、`scope` | 等值；`evidenceStrength` 按格序 `inferred < weak < strong < verified` 比较 |
| date | `recordedAt`、`validFrom`、`validTo` | epoch day 整数比较 |
| string | `id`、`label`、`source`、`contentHash`、`provenance`、`legacyId` | UTF-8 字节序，不按 locale |

**禁止**：eval、用户函数、子查询、聚合、写操作、正则（只给 `prefix`）。

**确定性平局规则**：`orderBy` 末位隐含追加 `id asc`。结果顺序因此唯一。

#### P0：计划的六个阶段

| 阶段 | 输入 | 输出 | 计数 |
|---|---|---|---|
| 1. Scan | 位图索引 | 候选节点位图 | `scanned` |
| 2. Filter（from 侧） | 候选 + `from` / `where` | 种子集 | `seeds` |
| 3. Expand | 种子 + `edge` + `expand.maxHops` | 到达集 | `visitedNodes`、`visitedEdges`、`hopsCompleted` |
| 4. Filter（to 侧） | 到达集 + `to.type` / `to.where` | 结果集 | `matched` |
| 5. Project | 结果集 + `return` | 投影行 | — |
| 6. Limit | 投影行 + `orderBy` + `limit` | 最终结果 | `returned` |

每阶段计数写进结果的 `plan` 字段。不做代价优化，先保证正确和可预算。

#### P0：八个命名查询

每个命名查询编译为同一个 IR，走同一个执行器。下表给出各自的 IR 要点。

| 命令 | 回答的问题 | IR 要点 |
|---|---|---|
| `graph deps-of <node>` | 这个节点影响谁 | `from.node = <node>`，`edge.types = [affects, depends-on, implements]`，`direction = out`，`expand.maxHops = 3` |
| `graph evidence-for <claim>` | 这条结论有哪些支持与反驳 | `from.node = <claim>`，`edge.types = [supports, refutes]`，`direction = in`，`return` 含 `evidenceStrength` 与来源 |
| `graph claims-by-file <path>` | 这个文件涉及哪些结论 | `from.node = file:<path>`，`edge.types = [affects]`，`to.type = [Claim]` |
| `graph tests-for-claim <claim>` | 哪些测试验证这条结论 | `from.node = <claim>`，`edge.types = [verifies]`，`direction = in`，`to.type = [Test]` |
| `graph active-at <time>` | 某时刻哪些结论有效 | `from` 为全 Claim，`asOf = <time>`，`where: status = active` |
| `graph conflicts` | 哪些节点互相矛盾 | 全图扫描 `edge.types = [refutes]`，`direction = both`，返回两端节点 |
| `graph orphans` | 哪些节点没有证据或没有引用 | 全图扫描，`where: evidenceStrength isNull` 或入度为 0 |
| `graph path <from> <to>` | 两个节点之间怎么连起来 | `from.node` + `to.node` 双向 BFS，`expand.maxHops = 4`，返回最短路径 |

**截断报告结构**：

```json
{
  "truncated": true,
  "reason": "maxNodes",
  "visitedNodes": 5000,
  "visitedEdges": 18234,
  "budget": { "maxNodes": 5000, "maxEdges": 20000, "maxMs": 2000 },
  "covered": { "seeds": 12, "hopsCompleted": 2 },
  "partial": true
}
```

截断必须报告。不提供关闭预算的开关。截断时结果按 `orderBy` 的确定性顺序给出前 N 条。

#### P1：索引

- 位图索引：`typeBitmaps[type]`、`statusBitmaps[status]`、`strengthBitmaps[strength]`，各为 `ceil(n/8)` 字节的位图。
- 组合查询 = 按位与；`in` 列表 = 按位或后再与。
- 时间列：`validFrom` / `validTo` 排序数组 + 二分；`asOf` 查询 = 两次二分求区间。
- 遍历用 visited 位图，不每次分配 Set。

#### P1：查询结果缓存

键 = `snapshotId + sha256(规范化 IR)`。随快照失效。命中时输出标注 `cached: true` 与缓存时间。

### 7.3 Yuan

#### P0：跨口袋命名查询

- `deps-of`、`evidence-for`、`claims-by-file`、`conflicts`、`active-at` 五个在工作区范围可用。
- 每条结果标注来源口袋与节点 ID，沿用已有的 `pocket:Tn` 形式。
- `tests-for-claim`、`orphans`、`path` 在 3.9 只支持单口袋。理由：`path` 跨口袋需要先定义跨口袋边的语义；`orphans` 与 `tests-for-claim` 跨口袋没有明确含义（"没有证据"是口袋内的事）。

#### P0：跨口袋显式边

- 新增三种跨口袋边：`same-claim`、`supersedes-across`、`refutes-across`。
- 只能由用户显式动作（`graph link --type ...`）或已批准的合并产生。
- 派生相似边（duplicate、shared-file、tag、near）保持 `weak`，且不进入证据推理的输入。
- 显式边不提升证据强度（不变量 11）。
- 这三种边是新边类型，需要评估单口袋 schema 是否升 v5（v4 已被 3.8 的 occurredAt / span / basis 占用）；在评估完成前，它们只存在于工作区图，不进单口袋图。

#### P0：预算分口袋上报

```json
{
  "perPocket": [
    { "pocket": "api", "visitedNodes": 800, "visitedEdges": 2100, "truncated": false },
    { "pocket": "web", "visitedNodes": 5000, "visitedEdges": 20000, "truncated": true }
  ],
  "truncated": true,
  "gaps": [ { "pocket": "web", "reason": "maxEdges" } ]
}
```

任何一个口袋超预算都必须报告，不能静默跳过该口袋。

#### P0：命令面与工具面映射测试

把 12 个 CLI 命令与 48 个 MCP 工具的映射写成测试（从 3.8 的 P1 移到这里，因为 3.9 会新增 action，映射需要跟着更新）。

### 7.4 Xi

- 不做查询 IR，不做命名查询。Xi 只有 11 个命令，加命令就破坏了它的定位。
- **P1**：`graph --from <node>` 输出单跳邻接（JSON），用于与 Quan / Yuan 做差分对照。
- 保持 `--json` 字节稳定。

### 7.5 不做什么

**Quan**

- 不做 Cypher 或任何表面语法。等到有 ≥3 个外部请求，或出现 JSON IR 表达不了的常见问题，再评估。
- 不做聚合、子查询、写操作。
- 不做基于代价的优化器。基数估计留到有真实性能问题再做。

**Yuan**

- 不在 3.9 做跨口袋合并。那是 3.12。
- 不把派生相似边当证据。

**Xi**

- 不加命令，不加工具，不做查询 IR。

### 7.6 验收

**Quan**

- [ ] 八个命名查询各有 IR 定义与黄金结果测试（固定输入 → 固定输出）。
- [ ] 八个查询覆盖的问题清单写进 `docs/QUERIES.md`，每条注明它回答什么、不回答什么。
- [ ] 同一快照、同一查询，结果与 `plan` 逐字节稳定（含 `orderBy` 平局规则）。
- [ ] 预算耗尽必然报告截断，无静默少给；不提供关闭预算的开关。
- [ ] 1k 节点上三跳查询 ≤ 50ms。
- [ ] 3.6 / 3.7 既有命令输出逐字节兼容。
- [ ] 查询 IR schema v1 固定，新增字段只能追加；字段与算子白名单有测试（白名单外的字段或算子被拒绝并给稳定错误码）。

**Yuan**

- [ ] 五个跨口袋命名查询可用，每条结果带来源口袋与节点 ID。
- [ ] 三种跨口袋显式边只能由显式动作或已批准合并产生（测试锁）。
- [ ] 派生相似边强度恒为 `weak`，且不出现在证据推理的输入里（测试锁）。
- [ ] 任一口袋超预算时，`perPocket` 里有 `truncated: true`，且 `gaps` 列出该口袋。
- [ ] 12 命令 / 48 工具的映射测试通过。

**Xi**

- [ ] `graph --from` 输出与 Quan 同口袋同节点的邻接一致。
- [ ] 命令数仍为 11，工具数仍为 11。

---

## 8. 3.10 推演（原规划，已并入 3.9.7）

> **2026-12-19 收口口径**：本节是原始推演设计，已由 [`PLAN-3.10.md`](PLAN-3.10.md) 承接并扩展为
> “记忆演化与可解释任务推演”，且已整体并入 **3.9.7**；证据传播、Overlay、漂移、最小核与 `why-not` 均已完成实现与验证（见该文档 §12），不再单独发 3.10。

### 8.1 目标

1. 证据强度可以被计算，但结果不冒充事实。
2. 反事实不复制文件系统，可以组合，可以一次比较多个方案。
3. 任何判定变化都能说明原因。
4. 传播不跨口袋；跨口袋连接只作为"存在连接"的注记。

### 8.2 Quan

#### P0：证据传播

**强度格**：`inferred < weak < strong < verified`，join = max。

**两个输出值**：

- `bestPathStrength(claim)` = 所有支持路径强度的最大值。路径强度 = 路径上最弱边的强度（瓶颈语义）。
- `independentSupportCount(claim)` = 互不共享中间节点、强度 ≥ `weak` 的支持路径数量上限（默认 3）。
  - 独立性判定：两条路径除起点 claim 与终点 evidence 之外不共享节点。
  - 计算：按强度降序贪心取路径；已选路径占用的中间节点不再使用。

这样"多一条独立证据"会体现在数量上，不会被 max 运算吞掉。

**反驳规则真值表**：

| 最强支持 | 最强反驳 | 状态 |
|---|---|---|
| verified | 无 | verified |
| verified | < verified | verified（附 `disputedNote`） |
| 任意 | ≥ 最强支持 | disputed |
| 无支持 | 有反驳 | refuted |
| 无支持 | 无反驳 | unsupported |

**传播算子**：对每条 Claim 迭代到不动点。join 满足结合、交换、幂等，所以迭代顺序无关。轮数上界 = 图的 BFS 层数。

**收敛证书**：

```json
{ "rounds": 4, "converged": true, "capped": false, "perRound": [ { "changed": 12 }, { "changed": 3 }, { "changed": 0 } ] }
```

**输出**：`derived: true`、`derivedBy: "belief/v1"`、`trace: [ { from, to, edge, strength } ]`。不写回图，不参与 GO / ASK / STOP。

#### P0：反事实叠加

`Overlay = 基线图 + 变异集`，不可变，标记 `hypothetical`。

**变异算子**：`addNode`、`removeNode`、`addEdge`、`removeEdge`、`setField`（只允许 `status`、`evidenceStrength`、`validTo`、`scope`）、`retractClaim`（= `setField status=retracted`）。

**运算**：

| 运算 | 语义 | 性质 |
|---|---|---|
| `apply(overlay, base) → graph'` | 纯函数，不改 base | 幂等 |
| `compose(a, b) → overlay` | 按算子顺序合并；同目标冲突时后者胜并记入 `conflicts` | 结合 |
| `diff(a, b) → overlay` | 使 `apply(diff, a) == b` | — |
| `project(overlay, contract)` | 在 overlay 图上跑契约逻辑 | — |

`scenario` 命令改为 `scenario --mutate <file.json> [--mutate ...]`，多方案一次运行，输出对比表。零写盘、零临时目录。删除 `copyPocketMarkdown` / `removeDir`。

断言：apply 前后 base 的 `graphRoot` 不变。

#### P1：重复与冲突检测

- 分词：确定性（Unicode 字母数字 + CJK 单字 + 下划线），去停用词（固定表），转小写。
- MinHash：`k = 128`，种子固定，哈希函数用 FNV-1a 变体（写明，不依赖 crypto 随机）。
- LSH：`b = 16` 带 × `r = 8` 行。
- 候选复核：Jaccard 精确计算 + 归一化文本完全相等。
- 输出提案：`merge` / `downgrade` / `mark-conflict`。批准前不写盘。
- 相同输入产生相同提案集合，顺序也相同。

#### P1：漂移检查

三类检测条件：

1. `validTo < asOf` 且 `status == active`。
2. 存在 `supersedes` 入边指向该节点，且该节点 `status != superseded`。
3. 该节点的证据来源（File 节点）`contentHash` 与当前源文件哈希不同，且该 Claim 自那以后没有新的 `supports`。

### 8.3 Yuan

#### P0：传播不跨口袋

- 工作区范围的传播只汇总各口袋的结果，不计算跨口袋路径（不变量 11）。
- 输出按口袋分列。跨口袋显式边只作为"存在连接"的注记，不进入强度计算。

#### P0：工作区级 overlay

- 可以一次对多个口袋施加变异（例如撤回口袋 A 的一条 claim），仍然零写盘。
- 组合与比较语义与 Quan 相同。
- 运行前后断言每个口袋的真实图 `graphRoot` 不变。

#### P1：audit 增两类输出

- 漂移：按口袋列出 §8.2 的三类漂移。
- 冲突：跨口袋 `refutes-across` 与 `same-claim` 未处理的条目。

### 8.4 Xi

不做。理由：推演需要 `evidenceStrength` 与 claim 状态，Xi 的数据模型里不存在这两样，加进去等于把 Xi 变成第二个 Quan。这一条在 3.11 之前不重新评估。

### 8.5 原 3.10.x（已并入 3.9.7）：最小核与反事实解释（内部里程碑，仅 Quan，Yuan 继承）

已先写 `docs/INVARIANTS.md` 定义语义再实现，保留原规划口径：

**不变量模式**：

```text
invariant <name> {
  forall <var> in <nodeType> where <pred>:
    exists <var2> in <nodeType> where <pred2>: <edgePred>
}
```

只支持 `forall` / `exists` / `not`。不支持递归、不支持聚合、不支持跨不变量引用。

**编译为有界模型检验**：深度上限 `maxDepth`（默认 3）、节点上限 `maxNodes`（默认 5000）。

**违反时**：对参与节点逐个尝试删除，若仍违反则删掉（删除式最小化），得到一个核。

**输出**：

```json
{
  "violated": true,
  "core": { "nodes": [ ], "edges": [ ] },
  "witness": [ { "from": "...", "to": "...", "edge": "..." } ],
  "deterministic": true,
  "note": "一个确定性的核，不保证唯一"
}
```

预算耗尽时输出 `"partial": true` 与 `covered`。

**`graph why-not <claim> <targetVerdict>`**：找最小证据集 E，使得删除 E 后判定从当前值翻到 target。同样用删除式最小化，同样声明是确定性单解。

### 8.6 不做什么

- 不做单一分数。不把传播结果写回图。
- 不在语义文档完成前实现最小核。
- 不自动合并冲突。
- 不做跨口袋传播。
- 不让推演结果参与 GO / ASK / STOP。

### 8.7 验收

**Quan**

- [ ] 打乱边顺序，传播结果不变（shuffle 测试）；收敛轮数有上界且证书字段完整。
- [ ] `independentSupportCount` 在增加一条独立证据时确实增加，在增加重复路径时不增加（测试锁）。
- [ ] 反驳规则真值表的五行各有测试。
- [ ] `scenario` 零写盘、零临时目录，多方案一次完成。
- [ ] 真实图 `graphRoot` 在场景运行前后相同。
- [ ] overlay 的 `apply` 幂等、`compose` 结合、`diff` 可逆（属性测试）。
- [ ] 六个变异算子各有测试；`setField` 对白名单外字段被拒绝。
- [ ] 重复检测在相同输入下提案集合与顺序相同。
- [x] 3.9.7（原 3.10.x）：每个违反给出一个确定性核与见证；预算耗尽有部分核声明。
- [ ] `why-not` 的最小集删除后判定确实翻转（测试锁）。

**Yuan**

- [ ] 传播结果不包含任何跨口袋路径（测试锁：把跨口袋显式边加入输入，强度结果不变）。
- [ ] 工作区级 overlay 零写盘；每个口袋的真实图 `graphRoot` 前后相同。
- [ ] `audit` 的漂移与冲突输出可复核，逐条能回指节点。

---

## 9. 3.11 扩展与代码级节点

### 9.1 目标

1. 第三方可以增加节点和边，不需要修改核心。
2. 代码因果从文件级下沉到符号级，但只作为弱证据。
3. 测试证据来自实际结果，不再靠声明。
4. 大口袋可以并行投影，结果与串行一致。
5. 工作区可以承载跨口袋的 provider 与测试选择。

### 9.2 Quan

#### P0：节点提供者

`providers/<id>/provider.json`：

```json
{
  "id": "example.symbols",
  "version": "1.2.0",
  "inputs": ["log.md", "code-map.md", "<repo files>"],
  "outputs": { "nodeTypes": ["Symbol"], "edgeTypes": ["affects", "depends-on"] },
  "deterministic": true,
  "maxStrength": "weak",
  "digest": "sha256:..."
}
```

契约是纯函数：`(snapshot, sources) → { nodes, edges, warnings }`。不允许读写文件、不允许联网、不允许使用时钟或随机（随机种子必须来自快照）。

**一致性套件**（至少 8 条）：

1. 同输入两次调用输出字节相同。
2. 输入顺序打乱后输出集合相同（顺序按 id 归一）。
3. 不产生 schema 外的节点或边类型。
4. 产出的 `evidenceStrength` 不超过 `maxStrength`。
5. 产出的每个节点都有 `provenance`（含 provider id、version、digest）。
6. 空输入产出空结果，不报错。
7. 声明的 `inputs` 之外的文件不被读取（用 IO 探针：包装 fs，断言只打开声明过的路径）。
8. 不使用时钟与随机：连续调用时间戳字段一致。

**稳定错误码**：`E_PROVIDER_NONDETERMINISTIC`、`E_PROVIDER_SCHEMA`、`E_PROVIDER_STRENGTH`、`E_PROVIDER_MISSING_PROVENANCE`、`E_PROVIDER_IO`、`E_PROVIDER_CRASH`。

**定位写清楚**：provider 是受信任的本地代码。一致性套件检查确定性、幂等、schema 合规、强度上限，不承诺安全隔离。崩溃隔离：provider 在 worker 中执行，崩溃只让该次投影失败并报告，进程不退出。digest 锁定：provider 版本与内容摘要写入 provenance，变化时可见。

#### P0：符号级节点

| 语言 | 抽取内容 |
|---|---|
| JS / TS | 导出函数、类、常量；`import` / `export` 语句；行号区间 |
| Python | `def`、`class`、`import`、`from ... import` |
| Go | `func`、`type`、`import` |

- 基于行与正则，不做 AST。
- 产出：`Symbol` 节点（`label` = 符号名，`provenance` 记录文件、行区间、抽取器版本、规则哈希）+ `affects`（File → Symbol）+ `depends-on`（Symbol → Symbol，仅 import 关系）。
- 强度恒 `evidenceStrength: weak`。只有用户显式绑定才允许升为 `strong`。
- 抽取器升级时，只有节点或边集合发生变化才触发漂移提示；仅版本号变化不触发。

#### P0：测试与 CI 证据

| 格式 | 读取内容 |
|---|---|
| JUnit XML | `<testcase classname name time>`，`<failure>` / `<error>` / `<skipped>` |
| TAP | `ok N - name` / `not ok N - name` |
| coverage JSON | Istanbul 与 coverage.py 格式的 `path → { lines, branches }` |

- 产出：`Test` 节点（`label` = `classname.name`，字段含执行时间、结果、来源文件）+ `verifies` 边（Test → Claim / File）。
- 只有摄入的结果才产生 `verifies`。workflow 文件声明不产生 `verifies`。
- 测试文件内容哈希变化 → 旧结果标记 `stale: true`，不自动失效但可见。

#### P0：测试选择

`graph test-select --diff <base>` 的算法：

1. `git diff --name-only <base>` → 改动文件集 F。
2. F → File 节点 → `affects` / `depends-on` 闭包（`maxHops` 默认 3）→ 受影响 Claim 集 C。
3. C → `verifies` 入边 → Test 集 T。
4. F 中没有任何 Test 覆盖的文件 → 记入 `unknownCoverage`。
5. 输出：

```json
{
  "mustRun": [ ],
  "unknownCoverage": [ ],
  "skipped": [ ],
  "confidence": "...",
  "reason": "..."
}
```

6. 保守规则：步骤 2 闭包不完整、或步骤 3 无覆盖、或符号节点参与推理 → 归入 `mustRun`。
7. 永不输出"会通过"，只输出"应该跑"。

#### P1：并行投影

- 分片：按源文件哈希分到 k 个 worker。
- 每个 worker 派生自己那部分节点与边，不共享可变状态。
- 主线程按 nodeId 归并，重建邻接与 Merkle。
- 字节一致：分片数 1 / 2 / 4 / 8 都测；1k 与 10k 都测。
- worker 失败 → 该分片回退到主线程串行执行，并记 warning。

#### P1：源码副本治理

- `shared/` 为唯一源码，`lib/` 由 `scripts/sync-core.js` 生成并校验。
- CI 增加漂移门禁：副本与源不一致就失败。

### 9.3 Yuan

#### P0：工作区级 provider

- 产出跨口袋节点：跨仓库依赖、跨仓库 CI 结果、共享文件归属。
- 契约、digest 锁定、强度上限与 Quan 相同，走同一套一致性套件。
- 跨口袋产出的边默认 `weak`；要成为显式跨口袋边（`same-claim` 等），必须走批准流程。

#### P0：workspace test-select

`graph test-select --diff <base> --workspace`：按口袋输出必跑集合，标注未知覆盖。保守规则与 Quan 相同。

#### P0：内核依赖边界

- 加一条测试：`shared/manifest.json` 清单内的文件不得 require Yuan 独有的 18 个文件，也不得 require Xi 独有文件（不变量 13）。
- 写 `docs/EDITION-BOUNDARIES.md`：列出每个版本独有文件、它们能依赖什么、不能被什么依赖。

### 9.4 Xi

- 不做 provider。Xi 不加载外部代码，保持零依赖、零配置。
- 3.11 的 Quan 改动不得让 Xi 的文件数、打包体积、模块数基线上漂（Xi 只同步 2 个文件，应当自动满足，加测试锁）。

### 9.5 不做什么

**Quan**

- 不做 AST、LSP、跨语言解析。
- 不把 provider 当作安全沙箱。
- 不做自动修复或自动提升证据强度。

**Yuan**

- 不让工作区级 provider 直接产生显式跨口袋边。

**Xi**

- 不加载任何外部代码。

### 9.6 验收

**Quan**

- [ ] 参考 provider ≤ 100 行通过全部 8 条一致性用例；写盘、联网、非确定性、超强度上限都被拒绝并给出稳定错误码。
- [ ] provider 崩溃不导致进程退出，只让该次投影失败并报告。
- [ ] 符号节点强度恒为 `weak`（测试锁）；三种语言的抽取器各有黄金结果。
- [ ] 测试证据只来自实际摄入结果；声明不产生 `verifies`（测试锁）；测试文件变化后旧结果标 `stale`。
- [ ] `test-select` 在不确定时归入必跑；输出不含"会通过"。
- [ ] 并行与串行结果字节一致（1k / 10k，1 / 2 / 4 / 8 分片）；worker 失败时回退串行并记 warning。
- [ ] `shared/` 与 `lib/` 漂移门禁生效。

**Yuan**

- [ ] 工作区级 provider 通过同一套 8 条一致性用例。
- [ ] 跨口袋 provider 产出的边默认 `weak`；未经批准不产生显式跨口袋边（测试锁）。
- [ ] workspace `test-select` 按口袋输出，不确定项归入必跑。
- [ ] 内核依赖边界测试通过。

**Xi**

- [ ] 文件数、体积、模块数基线未上漂。
- [ ] `lite/tests/compat.js` 仍然通过。

---

## 10. 3.12 跨工作区证明包（候选，未排期）

Yuan 内部的多口袋能力已经在 3.8 到 3.11 完成。3.12 指的是**跨工作区、跨团队**的证明包交换。

### 10.1 目标

1. 一条结论可以交给别人验证，对方不需要整图、不需要装 ContextPocket、不需要联网。
2. 导入不改变本地真值，不继承信任。
3. 脱敏可证明：被移除的节点可以给出"它不在这个包里"的证明。

### 10.2 前置条件

- 至少两个工作区，各有真实使用记录。
- 至少一个外部团队参与试用。
- 节点 schema 已稳定一个完整版本，期间没有破坏性变更。

不满足就保持候选，不进入开发。

### 10.3 满足后做什么

**证明包结构**：

```json
{
  "packetVersion": 1,
  "graphSchema": "node-graph/v5",
  "workspaceSchema": "workspace-graph/v6",
  "graphRoot": "sha256:...",
  "leafCount": 1234,
  "nodes": [ ],
  "edges": [ ],
  "proofs": [ { "kind": "inclusion", "nodeId": "...", "proof": { } } ],
  "scope": { "pockets": [ ], "asOf": "2026-12-01", "includeDerived": false },
  "redactions": [ { "nodeId": "...", "reason": "...", "exclusionProof": { } } ],
  "signature": { "alg": "Ed25519", "keyId": "...", "sig": "..." }
}
```

- **身份对齐**：按 `CP-EVENT` + `scope` + `contentHash`，不按显示编号或文件名。
- **冲突建模**：冲突作为节点和显式边，不静默覆盖。这需要新的节点类型（`Conflict`）与边类型（`conflicts-with`），属于单口袋 schema 的破坏性变更，需评估升 v5（v4 已是 3.8 的字段扩展）。预览 → 批准 → 应用，复用 intent 账本。
- **验证**：只需要证明包，不需要安装 ContextPocket，不需要网络。
- **导入**：只产生 `imported` 谱系和 `unknown` 强度，不继承信任，不修改本地 Markdown 与真实图。
- **脱敏**：移除节点 → 重算根 → 为每个被移除 ID 输出非包含证明。canary 测试断言内容与派生信息 0 命中。
- **签名**：Ed25519，Node 18+ 的 `crypto` 内置，零依赖。签名可选。
- **跨工作区只读查询**：在已注册工作区上执行同一查询，结果标注来源与证明，永不写。

### 10.4 不做什么

- 不做传递信任。A 信任 B、B 信任 C，不等于 A 信任 C。
- 不做静默合并。
- 不让导入修改本地真值。

### 10.5 验收

- [ ] 仅凭证明包可离线验证；篡改任一字段失败（每个字段单独篡改都测）。
- [ ] 导入不修改本地 Markdown 与真实图（文件系统快照断言）。
- [ ] 脱敏 canary 0 命中；每个被移除 ID 都有非包含证明。
- [ ] 合并幂等；冲突显式列出并需批准。
- [ ] 签名可验证；签名缺失时验证方明确报告"未签名"，不当作可信。

---

## 11. 4.x 与 5.0

**4.x：任务运行时与 CI 门禁**

- Mission 节点：目标、验收条件、子契约、证据、状态机。
- 多 Agent：intent 账本、冲突检测、证明包交换。
- CI 门禁：`graph check` + `test-select` + `contract diff` 作为合并前置条件，不通过则阻断并给出原因。
- 多写者支持：跨进程锁或冲突合并，具体方案在启动前单独设计。
- 记忆回收：可审批的归档、降级、关闭谱系计划。

**5.0：交换协议**

- 事件身份、节点图、契约、证明包稳定后发布规范。
- 黄金样本和一致性测试。
- 第三方可读 `.ctxpack.md`、验证 receipt、导入证明包。
- 薄 SDK 与 MCP 适配层，不绑定 Agent 框架。

---

## 12. 架构与落盘

```text
交付：CLI / MCP / .ctxpack.md / proof packet / JSON
契约：Context Contract / GO-ASK-STOP / receipt v1/v2
推演：belief / overlay / dedupe / impact /（3.9.7 并入）MUC / why-not
查询：JSON IR / 命名查询 / 执行器 / 预算
存储：CAS 节点记录 / 邻接与列存 / deps / Merkle 树
派生：links 图 / Memory IR / node-graph v4 / workspace-graph v4 / providers
原语：graph-primitives（遍历 / 排序 / 身份 / 哈希，两套图共用）
采集：snapshot（哈希 / Git / digest / 投影版本）
真值：Markdown
```

**Quan 口袋内布局**（全部可删可重建）：

```text
ContextPocket/
  *.md                          # 真值
  assets/graph/graph.jsonl      # 审计投影，可 diff
  assets/graph/deps.json        # 源文件 → 派生 ID
  assets/graph/manifest.json    # schema / kernel / snapshotId / 段校验
  assets/graph/merkle.json      # Merkle 根与必要节点（3.8）
  .contextpocket/intents.jsonl  # 协作意图账本
  review-ledger.jsonl           # 审批哈希链
```

**Yuan 工作区布局**（全部可删可重建）：

```text
<workspace>/.contextpocket/
  workspace.json                      # 注册口袋清单
  workspace-graph.json                # workspace-graph/v6
  workspace-graph.manifest.json       # schema / snapshotId / 段校验 / 每口袋内容哈希
  repo-map.json
  search-index.json
  knowledge-index.json
```

**Xi 口袋内布局**：只有 5 个 Markdown 文件。没有 `assets/`，没有 `.contextpocket/` 派生缓存。

数据流单向：快照 → 派生 → 存储 → 查询 → 推演 → 契约 → 交付。任何一层删除后必须能重建出字节相同的结果。

---

## 13. 性能与测试门禁

### 13.1 Quan

| 场景 | 规模 | 现在 | 3.8（必须） | 3.8（扩展） | 3.9.7（含原 3.10） |
|---|---|---|---|---|---|
| 冷重建 | 1k 节点 | 全量 | ≤ 300ms | — | ≤ 300ms |
| 冷重建 | 10k 节点 | 全量 | 记录基准 | ≤ 1.5s | ≤ 1.5s |
| 热查询 | 1k 节点 | 全量 | p95 ≤ 5ms | — | ≤ 5ms |
| 热查询 | 10k 节点 | 全量 | 记录基准 | p95 ≤ 10ms | ≤ 5ms |
| 单文件增量 | 1k | 全量 | ≤ 10% | — | ≤ 10% |
| 单文件增量 | 10k | 全量 | 记录基准 | ≤ 5% | ≤ 3% |
| 三跳查询 | 1k | 不可用 | — | — | ≤ 50ms |
| 传播（全图） | 1k | 不可用 | — | — | ≤ 200ms |
| 最小核抽取 | 1k | 不可用 | — | — | ≤ 1s（3.9.7） |
| 内存峰值 | 10k | 无上界 | 记录 | ≤ 200MB | ≤ 200MB |

**2026-12-06 场景变更：「单文件增量」→「单块增量」（已拍板，`docs/DECISIONS-3.8.md` §9.2 第 1 条）**

上表里的「单文件增量」两行（1k 的 ≤10%、10k 的 ≤5%）**不再是门禁场景**，改成：

- **单块增量**：改一个 block（`log.md` 的一轮，或任一源里一个可独立寻址的块），
  影响 ≤ N 个派生节点。**门禁数字不变**：≤ 全量的 10%（10k 档 ≤5%）。
- **单文件增量降为记录基准**：仍然测量、仍然写进 `docs/BENCH.md`，但**不作为门禁**。

原因：`log.md` 一个文件装了合成夹具 84.6% 的节点、真实 derive 44.5% 的节点
（`docs/PROFILE-3.8-BLOCK-LOCALITY.md` §2），所以「单文件增量」测的是**文件布局**，
不是算法。门禁的原意是「小改动 → 小工作量」，块粒度才对得上。
块局部性已实测成立：改一个 block 的失效面是 1–5 个派生节点（中位 2）。

**两个口径都必须报**：单块增量（门禁）与单文件增量（记录基准）同时写进 `docs/BENCH.md`，
不许只报好看的那一个。

**状态（诚实记录，2026-12-06 夜更新）**：块粒度 `deps/v2` 已落地
（`shared/derive-blocks.js` + `shared/graph-store.js`），基准已新增「单块增量」
「单块增量+闭包」两个场景，`docs/BENCH.md` 两个口径都写。块级派生提示
（`derive(sources, names, {blocks})`）与 deps 按 `(source, blockKey)` 增量补丁
也已落地，实测：

- 1k：单块增量 p50 3.15ms / 冷重建 76.55ms = **4.1%**（门禁 ≤10%，达标）；
  闭包 3.57ms = 4.7%；单文件增量 16.59ms = 21.7%（记录基准，不作门禁）。
- 10k：单块增量 31.53ms / 冷重建 814.18ms = **3.9%**（门禁 ≤5%，达标）；
  闭包 32.97ms = 4.0%；单文件 158.03ms = 19.4%（记录基准）。

同口径改动前是 13.0% / 16.3%。**注意余量**：这台机器冷重建 p50 波动很大
（10k 在 520–815ms 之间），以冷重建 522ms 的那次算，10k 单块 30.0ms = 5.7%，
贴着线。单块自身 p50 稳定在 30–32ms，要稳过还得再砍固定成本（见
`docs/DERIVE-BLOCKS.md` §8）。
**不许用单文件数字冒充单块数字**，也不许为了让数字达标而改门禁。

**2026-12-07 v4 重跑**：schema 升到 `node-graph/v4` / `canonicalization/v2` 后，字节数与图根都变了，`docs/BENCH.md` 已按 v4 重跑，门禁数字一个字没动。1k：单块增量 2.98ms / 冷重建 74.79ms = **4.0%**、闭包 3.60ms = 4.5%、单文件 14.47ms = 19.3%、热查询 p95 2.47ms。10k：单块 35.45ms / 冷重建 862.36ms = **4.1%**、闭包 32.06ms = 3.7%、单文件 165.11ms = 19.1%、内存峰值 159.2MB。上表的「单文件增量」两行仍按 2026-12-06 的场景变更执行（记录基准，不作门禁）。

**主线接入（2026-12-06，第二层）**：`graph-primitives.js` / `merkle.js` /
`graph-store.js` / `derive-blocks.js` / `graph-store-bridge.js` 已进
`shared/manifest.json`，`targetsByFile` 只给 `["lib"]`（不进 `lite/lib`、
不进 `lang/lib`）。`graph rebuild` 现在双写：旧 `assets/graph.jsonl` 审计视图 +
新 `assets/graph/`（manifest + 6 段）。v3 查询面已切到新 store：`graph show` /
`path` / `impact` / `lint` 读 fresh 缓存，stale / corrupt 原地自愈，missing 现场
派生但**不写盘**（建不建缓存由 `graph rebuild` 显式决定）。缓存图不是
`buildNodeGraph(pocketDir)` 的裸图：bridge 先 `createSnapshot`，把 Git 快照作为
`__snapshot__` 伪源并入 `sources`，图取 `snapshot.nodeGraph`——否则整批
Evidence 节点（`evidence:file:*` / `evidence:git:*`）会消失，和旧 `graph show`
读到的不是同一张图。新鲜度同时栅栏 Markdown 源哈希与 Git `changedFilesHash`；
读路径只跑一次 `git status`（`inspectWorkingTreeLight`），不跑完整快照。
`graph verify` 同时校验两个缓存，`--deep` 再逐叶复算并把缓存根与一次现场派生
比对。仍未切的是 legacy `graph`（view）审计视图与 `search --expand`——它们吃
的是 links 图的节点 id，迁到 v3 需要一层 id 适配，留到 3.9。

本机探针（`tests` 夹具，非门禁）：212 节点，`writeStore` 181.6ms、fresh 16.7ms、
missing 现场派生 186.5ms；812 节点，455.4ms、38.1ms、402.8ms。fresh 在 Git
仓库内为 139.1ms（一次 `git status` 的代价）。打包基线：109 文件 / 566.1kB。

### 13.2 Yuan

| 场景 | 规模 | 现在 | 3.8 | 3.9.7（含原 3.10） |
|---|---|---|---|---|
| 工作区图冷重建 | 3 口袋 / 1k 节点 | 按签名增量 | ≤ 400ms | ≤ 400ms |
| 工作区图冷重建 | 10 口袋 / 5k 节点 | 按签名增量 | 记录基准 | ≤ 2s |
| 单口袋改动后重建 | 10 口袋 / 5k 节点 | 按签名增量 | ≤ 全量 20% | ≤ 全量 15% |
| 跨口袋三跳查询 | 3 口袋 / 1k 节点 | 不可用 | — | ≤ 80ms |
| 工作区级 overlay | 3 口袋 / 1k 节点 | 不可用 | — | ≤ 500ms |
| 内存峰值 | 10 口袋 / 5k 节点 | 无上界 | 记录 | ≤ 300MB |

### 13.3 Xi

| 场景 | 规模 | 现在 | 3.8 起 |
|---|---|---|---|
| 现场派生全图 | 500 轮口袋 | 每次全量 | ≤ 150ms，且不随版本上漂 |
| `graph --json` 两次调用 | 500 轮口袋 | 未锁 | 字节相同 |
| 只读命令后的口袋哈希 | 任意 | 未锁 | 逐字节不变 |
| 打包文件数 / 体积 / 缓存模块数 | — | 有基线 | 不上漂 |

### 13.4 测试基础设施（占新增代码 ≥30%）

| 测试 | 锁住什么 |
|---|---|
| 规范化黄金向量（≥12 组） | 跨机器字节一致 |
| 变异属性测试（≥500 组） | 增量与全量一致 |
| 缓存损坏 fuzz | 截断、位翻转、版本替换、段表错位后不返回错误结果 |
| 差分测试 | 冷路径与热路径、串行与并行结果一致 |
| 跨版本差分 | 同一口袋，Xi 现场派生 vs Quan 增量重建 vs Yuan 工作区投影，节点与边集合一致 |
| 查询 IR 黄金结果 | 固定输入固定输出，含 `plan` 字段 |
| provider 一致性套件（≥8 条） | 确定性、幂等、schema、强度上限、provenance、IO 边界 |
| 证明包篡改测试 | 每个字段单独篡改都必须失败 |
| 零写盘测试 | Xi 只读命令后口袋逐字节不变 |
| 缓存栅栏漏检测试 | 内容变但 size 与 mtime 不变时必须失效 |
| 传播 shuffle 测试 | 打乱边顺序结果不变 |
| overlay 代数属性测试 | `apply` 幂等、`compose` 结合、`diff` 可逆 |

---

## 14. 风险

| 风险 | 触发信号 | 处理 |
|---|---|---|
| 增量结果错误 | 增量与全量根不一致 | 属性测试 + `graph verify --deep`；不一致强制全量重建 |
| 缓存损坏后返回错误结果 | 校验失败仍继续 | 任何校验失败都降级重建或报错，不返回部分结果 |
| 规范化不统一，跨机器根不同 | 两台机器根不一致 | 黄金向量 + Unicode / 数字格式固定 |
| 查询预算失效，长时间占用 | 超时、访问量超限 | 硬预算 + 截断上报；不提供关闭预算的开关 |
| 证据传播被当成结论 | 用户引用分数做判断 | 强制 `derived`、双值输出、不参与判定、文档写明用途 |
| 最小核被当成唯一原因 | 多核情况下误读 | 输出声明"一个确定性核"；语义文档先定义 |
| provider 越权 | 写盘、联网 | 一致性套件与 worker 隔离只能降低风险；文档写明是受信任代码，不承诺安全 |
| 符号抽取噪声影响测试选择 | 漏选测试 | 默认不确定就归入必跑；强度恒为 weak |
| 代码量失控 | 净增超预算 | 砍功能，不加版本 |
| **Yuan 收编工作区图后跨口袋边数量变化** | 双跑差异报告里某组边数量大幅变化 | 双跑 + 逐组差异结论 + 人工确认后才切；切换后保留一份旧图快照用于对照一个版本 |
| **两套词汇合并时把类型硬套** | 映射表里出现没有语义依据的对应 | `docs/GRAPH-SCHEMAS.md` 显式列"暂不映射"；每个映射必须有测试和一句语义依据 |
| **Xi 被迫跟着 Quan 抬 Node 版本** | Xi 的 CI 在 14 / 16 上红 | Xi 保持 `>=14`；CI 增加 14 / 16 job 跑 `lite/tests/run.js`；Quan / Yuan 的新 API 不得进 Xi 同步的 2 个文件 |
| **Yuan 分叉内核** | `lang/lib/` 里 shared 清单内的文件与 `shared/` 不一致 | `scripts/sync-core.js` 门禁；Yuan 的改动只能落在 18 个独有文件里 |
| **跨口袋显式边被当成证据** | 传播结果里出现跨口袋路径 | 不变量 11 + 测试锁：加入跨口袋边后强度结果不变 |
| **3.12 的 Conflict 节点类型触发 schema v5** | 需要在单口袋图里新增节点类型（v4 已被 3.8 的 occurredAt / span / basis 占用） | 3.12 前置条件已含"schema 稳定一个完整版本"；若必须升 v5，单独评估破坏面 |
| Node 版本抬升影响用户 | 14 / 16 报错 | Quan / Yuan 3.8 起要求 ≥18；Xi 保持 ≥14；兼容矩阵与弃用说明写入 `docs/COMPATIBILITY.md` |

---

## 15. 不做的事

- 不做可视化、HTML 视图、终端图渲染、叙述式解释。这些在内核稳定前不投入。
- 不引入图数据库、向量库、常驻服务、云端能力、任何新增运行时依赖。
- 不让 LLM 修改图事实、裁决冲突、生成无引用解释。
- 不做语义级代码理解、LSP、跨语言 AST 解析。
- 不自动合并冲突决策。
- 不静默写盘。
- 不做表面查询语法（3.9 只做 JSON IR）。
- 不为每个功能抬版本；3.8 到 3.11 不再拆更多版本。
- 不把维护者豁免的 gate 写成已满足。
- 不发布到 npm，除非维护者重新授权。
- **不给 Xi 加缓存、Merkle、增量、provider、查询 IR、推演、claim / evidence 概念。**
- **不让 Yuan 分叉内核**：不直接修改 `lang/lib/` 里 `shared/manifest.json` 清单内的文件。
- **不把派生相似边（duplicate / shared-file / tag / near）当证据。**
- **不做跨口袋证据传播。**
- **不做传递信任。**

---

## 16. 三个版本各自的停止条件

| 版本 | 停止条件 |
|---|---|
| Xi | 零写盘测试失败；或 `lite/tests/metrics.js` 基线上漂；或 `lite/tests/compat.js` 与 Quan 的图不一致。任一发生就回退，不改基线 |
| Quan | 增量与全量 Merkle 根不一致；或 receipt v1 不可验证；或新增了运行时依赖。任一发生就停在当前版本 |
| Yuan | 工作区图与单口袋图出现无法解释的差异；或跨口袋显式边进入证据推理；或内核依赖边界测试失败。任一发生就停在当前版本 |

---

## 17. 历史版本

| 版本 | 主题 | 状态 |
|---|---|---|
| 3.6 | 可信上下文 + 节点图与时间（Node Graph v1/v2） | 2026-12-04 发布 GitHub Releases；npm 未发布 |
| 3.7 | 影响分析与项目规则（Node Graph v3） | 实现与检查完成；567 项测试通过；GitHub Release 修订中；三个真实方案 gate 由维护者豁免，仍记为未满足 |
| 原 4.0 | 因果推演与治理 | 已并入 3.7；推演部分已并入 3.9.7 |

3.7 遗留问题：当前仓库 Pocket 没有 claim-bearing memory，`preflight` 返回 `ASK / MISSING_EVIDENCE`。3.8 不改变这个判定。

---

## 18. 当前动作

> **2026-12-11 收口更新**：下方第 3–5 条的 3.8 Quan / Yuan / Xi 探针均已落地（详见 §6.6 勾选与
> `docs/DECISIONS-3.8.md` §16–§17），第 2 条 `engines.node` 分版本与 CI `xi-lite` job 也已落地。
> 当前唯一未完成的是**发布动作**：3.8 尚未 commit / tag / 建 GitHub Release，按 CLOSEOUT memo
> 约定等维护者明确指令；不自动发布、不发 npm。下方原始清单保留为施工记录。

1. **3.7**：修订发布说明，由维护者决定是否重新发布。不自动发布，不发 npm。
2. **决策**：`engines.node` 分版本处理——Quan 与 Yuan 抬到 `>=18`，Xi 保持 `>=14`；CI 增加 Node 14 / 16 的 Xi job。同步 `docs/COMPATIBILITY.md` 与弃用说明。
3. **3.8 Quan P0 探针**，顺序如下：
   - 写 `docs/CANONICALIZATION.md` 与 ≥12 组黄金向量；
   - 实现 `shared/graph-primitives.js`（规范化、叶哈希、Merkle、证明、有界 BFS、引用解析、稳定排序）；
   - 实现 `shared/graph-store.js`（节点记录、deps、增量合并）；
   - 实现 `shared/merkle.js`（包含证明、非包含证明、离线验证）；
   - receipt v2 与 `contract verify` 兼容；
   - `scripts/bench-graph.js` 与 ≥500 组属性测试、损坏 fuzz。
   以上全部通过后，再接入主线。
4. **3.8 Yuan**：`pocketSignature()` 换内容哈希（不依赖 Quan，可先做）；等 Quan 增量投影完成后做工作区图收编的双跑差异报告。
5. **3.8 Xi**：零写盘测试与 `graph --json` 字节稳定锁（不依赖 Quan，可先做）。
6. **3.9 前置**：`docs/QUERIES.md` 列出八个命名查询各自回答什么、不回答什么。

---

## 附录 A：命令面

| 版本 | 版本分支 | 新增 | 形式 |
|---|---|---|---|
| 3.8 | Quan | `graph merkle [--proof <id>｜--absent <id>]`、`graph stats`、`graph verify --deep` | `graph` 的新 action |
| 3.8 | Yuan | `context --schema`（输出工作区图 schema 与映射版本） | `context` 的 flag |
| 3.8 | Xi | `graph --as-of <T-id>`；`graph --json` 增 `schema` / `truncated` / `visitedNodes` / `visitedEdges` | `graph` 的 flag |
| 3.9 | Quan | `graph deps-of / evidence-for / claims-by-file / tests-for-claim / active-at / conflicts / orphans / path`；`graph query --ir <file>` | action，不新增工具名 |
| 3.9 | Yuan | 上述五个的 `--workspace` 形式；`graph link --type same-claim｜supersedes-across｜refutes-across` | action + flag |
| 3.9 | Xi | `graph --from <node>` | flag |
| 3.9.7（原 3.10） | Quan | `graph belief`、`graph dedupe`、`graph drift`、`graph what-changed`；`scenario --mutate <file>`（可重复） | action + flag |
| 3.9.7（原 3.10） | Yuan | `scenario --workspace`；`audit --drift`、`audit --conflicts` | flag |
| 3.9.7（原 3.10.x） | Quan | `graph check --core`、`graph why-not` | action |
| 3.11 | Quan | `graph symbol`、`graph test-select`；`providers/` 目录 | action + 目录约定 |
| 3.11 | Yuan | `graph test-select --workspace`；`providers/` 下的工作区级 provider | flag + 目录约定 |
| 3.12（候选） | Quan / Yuan | `graph merge`、`proof export/verify`、`graph federate` | 新命令组，对称新增 MCP 工具 |

除 3.12 外不新增 MCP 工具名。Xi 的命令数与工具数在 3.8 到 3.11 期间保持 11 / 11。`help`、schema、initialize instructions 与 edition 元数据同步。

## 附录 B：术语

| 术语 | 含义 |
|---|---|
| CAS | 以内容哈希为键存储，同内容只存一份 |
| 增量投影 | 只重算改动的源文件对应的节点和边 |
| Merkle 根 | 节点图的哈希摘要，用于验证子图 |
| 包含证明 | 证明某个节点属于某个根，不需要整图 |
| 非包含证明 | 证明某个节点不属于某个根 |
| overlay | 在基线图上叠加一组修改，不改真实图 |
| 最小核 | 使不变量失败的一组最小节点和边，结果是确定性的一个核 |
| 证明包 | 子图、根、证明、作用域、脱敏清单，可离线验证 |
| 单口袋图 | `node-graph/v5`，15 类节点、14 类边，带证据强度、有效区间与 epoch-day `occurredAt`；边带 `span`/`basis`；`node-graph/v4` + `canonicalization/v2` 冻结为只读 profile |
| 工作区图 | `workspace-graph/v6`（4.0 M3 起；规范层 + 注记层，消费单口袋 v5），各口袋单口袋图的并集 + 跨口袋边 |
| 跨口袋显式边 | `same-claim` / `supersedes-across` / `refutes-across`，只能由显式动作或已批准合并产生，不提升证据强度 |
| 派生相似边 | duplicate / shared-file / tag / near，由算法派生，强度恒为 weak，不参与证据推理 |
| 无状态参考实现 | Xi 的定位：零写盘、零缓存、零配置，可作为其他版本缓存结果的对照真值 |
| 查询 IR | 3.9 的 JSON 查询中间表示，字段与算子都有白名单，无 eval |
| 收敛证书 | 传播过程的轮数、是否收敛、每轮变化量 |
