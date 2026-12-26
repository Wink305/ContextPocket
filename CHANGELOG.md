# ContextPocket — 更新日志

本文件记录 Quan 用户可见变更。当前发布线为 **4.0-v1**（Proof-Carrying Context Fabric 的文档重写版，2026-12-26）；4.0.0 是该系列的首个定版（2026-12-25）。此前 3.9 是「精准记忆供给与可信关联」系列，3.9.7 是 3.9 系列的正式发布版本（2026-12-19）。本项目不发布到 npm registry，安装与分发以 GitHub Release 归档或 clone 为准（见根目录 README）。基于 Yuan 的 WorkBuddy 插件包版本为 `4.0-yuan-wb-v1`，不包含在 4.0 核心三包内。

## [4.0-v1] - 2026-12-26

**文档重写版**：本版本只改文档与版本标识，不改运行时代码、契约、数据格式与命令/工具面。

- **文档原地重写**：根 `README.md` / `README.zh-CN.md`、`CHANGELOG.md`（含 `lang/`、`lite/`、`integrations/workbuddy/` 三份）与 `docs/` 现行文档按读者任务重排重写，保留现有文件名，补 mermaid 图、流程图与对比表，并新增英文版 `<同名>.en.md`（`docs/README`、`QUICKSTART`、`CONCEPTS`、`ARCHITECTURE`、`format-spec`、`CLI-AND-MCP`、`EDITION-BOUNDARIES`、`CONTEXT-FABRIC` 与根 `CHANGELOG.en.md`）。历史归档（`PLAN-*`、`ROADMAP-2.0`、`DECISIONS-3.8`、`PROFILE-3.8*`、`BENCH-3.9`、`BENCH.md`）与 `docs/contracts/`（35 份契约）、`docs/dev-notes/` 保持原样——它们是冻结契约与历史记录，代码注释按章节号引用。
- **版本号**：`package.json` / `lang/package.json` / `lite/package.json` 与三份 `edition.json` 的 `family` 升到 `4.0-v1`；四份 `SKILL.md` frontmatter 与 `shared/version.js`（同步 `lib/`、`lang/lib/`，`lite/lib/` 独立副本）的 `FALLBACK_VERSION` 同步。
- **展示版本规则修订**：`displayFor` 由「预发布显示完整包内版本号」改为 `major.minor-<版本名>[-<预发布后缀>]`，三包展示版本为 `4.0-quan-v1` / `4.0-xi-v1` / `4.0-yuan-v1`（原 `4.0-quan` / `4.0-xi` / `4.0-yuan`）。稳定版规则不变（`4.0.0` → `4.0-quan`）。
- **WorkBuddy 插件包**：版本升到 `4.0-yuan-wb-v1`，展示版本 `4.0-yuan-wb-v1`，默认 tag / 资产 `ContextPocket-4.0-yuan-wb-v1`。
- **修复（并入本版本，原提交 `dc1b8bd`）**：`tests/workbuddy-plugin.js` 硬编码 `npm.cmd` 在 Linux / macOS 上报 `npm.cmd: not found` → 按 `process.platform` 选 `npm.cmd` / `npm`；`shared/provider-worker.js`（同步 `lib/`、`lang/lib/`）用 `process.memoryUsage().rss` 判 `maxRssMb`，长套件跑完后宿主 RSS 增长会让新 worker 误报 `E_PROVIDER_LIMIT` → 改用当前 isolate 的 `v8.getHeapStatistics().used_heap_size`，保留 `maxRssMb` 字段与 `E_PROVIDER_LIMIT` 契约码。
- **打包基线**（`npm pack --dry-run` 实测）：主包 179 文件 / 973.0 kB；Xi 35 文件 / 166.6 kB；插件包 8 文件 / 12.7 kB（13,013 B）。`lite/tests/metrics.js` 与 `tests/workbuddy-plugin.js` 的基线按实测回填，容差不变。
- **发布形态**：单一 tag `ContextPocket-4.0-v1`，下挂 Xi / Quan / Yuan / yuan-wb 四个 zip 与四份 notes，替换原先的 `ContextPocket-4.0-Xi` / `-Quan` / `-Yuan` / `-yuan-wb` 四个 Release 与 tag。
- **不变**：数据格式 `v2`、图 schema、35 份契约、命令与工具计数（Quan 41/41、Xi 11/11、Yuan 15/55）、口袋格式与全部已发布归档均不变，无需迁移。
## [4.0.0] - 2026-12-25

**4.0 把 ContextPocket 从预算化上下文打包器升级为「可证明的上下文供给层」（Proof-Carrying Context Fabric）**。数据格式仍为 `v2`（图 schema 为 `node-graph/v5` / `workspace-graph/v6` / `canonicalization/v3`，`v4 + v2` 冻结为只读 profile，旧回执继续可验），Markdown 仍是唯一真相源，零新增运行时依赖，不引入常驻服务。

### 五个平面（Quan 主实现，Yuan 继承，Xi 保持最小核）

- **Context Compiler & CIR**：`pack --compile --backend frame`、`frame show/list/verify/audit/certify`，产物 `cir/v1`、`context-frame/v1`、`coverage-certificate/v1` 与布局计划；pinned 硬约束不裁剪，缺口显式 `STOP` / `gaps`。
- **Continuity Kernel**：`session checkpoint/resume/continuity/verify/preflight/epistemic` 与 `pack --save` 帧落盘；`session-capsule/v1`、`continuity-certificate/v1`、`frame-artifact/v1`；epistemic 区分 included / omitted / not-selected / unknown。
- **Concurrency Fabric**：`agent dispatch/context/append/result/merge/status/conflicts/audit/cap` 与 MCP `context_pocket_agent`；`agent-cap/v1`、`journal-event/v1`、`merge-plan/v1`、`Conflict`（`node-graph/v5`）；分片 + 单点合并、cap 只收窄、未合并不可见、冲突显式不自动裁决、四类读一致性。
- **Evidence Fabric**：`graph evidence ingest/list`、`graph test-select`、`graph projection`、`graph drift --shape`；`provider-abi/v1` 与 worker 隔离；`passed` 不可自述；test-select 不承诺测试通过。
- **Exchange Fabric**：`proof export/verify/import/promote` 与单文件离线验证器 `tools/verify-proof.js`（仅依赖 Node 内置 `crypto`）；`proof-packet/v1` 标 `experimental`，含最小充分子图、排除证明、污点闭包脱敏、Ed25519 签名与导入隔离。

### M6 收口：默认签名、账本包与 Hai 地基

- **签名默认开启**：`agent merge --checkpoint`、`agent audit --export`、`agent cap revoke` 默认 Ed25519 签名（域分离 `CP-CHECKPOINT-V1` / `CP-REVOCATION-V1` / 账本包域）；`--no-sign` 显式写 `signature:null`；验证端缺失或 `null` 按 unsigned（`UNSIGNED`）报告，不报 `BAD_SIGNATURE`。
- **`ledger-bundle/v1` 六段账本离线验证**：`agent audit --export <file>` 导出 `merge` / `frames` / `review` / `revocations` / `leases` / `checkpoints` 六段哈希链账本并默认签名；`agent audit --verify <bundle> --offline [--key <pin>] [--checkpoint <file>]`（MCP `context_pocket_agent` 支持 `verify/offline/key/checkpoint/noSign`）不读取本地口袋即可验证；退出码 0 = 有效且钉住（含钉住检查点），1 = 无效，2 = 有效但未签名或未钉住。未钉住检查点时无法发现尾部截断/整体回滚，如实声明。
- **Hai 4.0 地基**：`agent merge --apply` 与 `conflicts --resolve` 要求已签名人类且角色含 `owner` 或 `reviewer`，否则 `ROLE_REQUIRED`；显式 `--actor` 无本地密钥报 `SIGNING_KEY_MISSING`；`agent dispatch` 创建 `inbox/agents/`；`agent audit` 返回 `hubReady` 与各账本/签名检查点计数。4.1 Hai 评审队列与 hub merge 闭环不在 4.0 内。
- **版本与发布边界**：三包 `package.json` 与 `edition.json` family 统一为 `4.0.0`，展示版本 `4.0-quan` / `4.0-xi` / `4.0-yuan`；`hai/package.json` 保持 `3.8`；WorkBuddy 插件包另属 `4.0-yuan-wb`，不随 4.0 核心发布。实测基准与诚实边界见 `docs/BENCH-4.0.md`、`docs/CONTEXT-FABRIC.md`。

## [3.9.7] - 2026-12-19

**3.9.7 把原 3.10 规划「记忆演化与可解释任务推演」整体折进 3.9 系列，不再单独发 3.10。** 数据格式仍为 v2，不要求迁移；不新增命令名 / MCP 工具名（新增能力落在既有 `graph` / `scenario` / `audit` / `memory-diagnostics` / `workspace` 的 action 与 flag 上），零新增运行时依赖。

### 记忆生命周期与证据传播（Quan / Yuan）

- **`memory-lifecycle/v1`**：只读派生视图，给出每条记忆的生命周期状态、可解释漂移码与显式基线比较；不按 mtime / 未使用时长自动删除或降级内容，新增第七类漂移 `capsule-evidence-revoked`，`relation-stale` 接受 `stale` / `retracted` 关系。
- **`belief/v1`**：沿 `supports` / `refutes` 边按强度格计算派生状态、最强路径证据与反驳真值表，输出收敛证书与独立支持计数；永不回写真实图、不替代真实事实，不直接参与 GO / ASK / STOP；Yuan 分信任域传播，跨口袋不传播证据强度。

### 反事实推演与 Capsule Diff（Quan / Yuan）

- **`scenario-overlay/v1`**：六算子纯函数 Overlay、不可变、零写盘，支持 apply / compose / diff 代数；`scenario --mutate <file>` 可重复；Capsule Diff 把图差异升级为任务上下文差异（新增 / 移除 / 变化 / 约束变化 / 覆盖 / 成本 / 缺口 / 归因 / 未解释差异），并提供 `why-included/v1`。
- **Yuan 工作区 Overlay**：`scenario --workspace` 支持 `workspace-overlay/v1`（每口袋独立 overlay、跨口袋关系模拟、`relationEffects`），运行前后校验真实 `graphRoot` 不变，只读不改 Markdown / 账本。
- **`what-changed/v1`**：只读比较两次 Capsule / 生命周期视图 / 契约文档，自动识别 `capsule` / `lifecycle` / `document`，保留 `causedBy` / `unexplained` / `partial`；CLI `graph what-changed --before <a.json> --after <b.json>`，MCP `context_pocket_graph` 新增 `what-changed` action。

### 任务结果反馈、维护提案与漂移（Quan / Yuan）

- **`task-outcome/v1` / `task-feedback/v1`**：任务结果只能显式导入，来源区分工具实测与 `user-report`（含 `report-only`），不把模型自评当独立验证，不自动执行命令或测试；新增 `relationsSupported` / `relationsDenied` / `staleSources`。
- **`maintenance-proposal/v1`**：覆盖 `keep-open` / `distill` / `supersede` / `add-relation` / `mark-conflict` / `mark-stale` / `adjust-capsule-policy`，按 action+target 去重；提案本身不写盘，可转 `memory-changeset/1` 并经 `review --changeset --apply --approve` 审批写回，不可直接编辑的动作如实列入 `skipped`。
- **漂移检查接入关系账本**：`graph drift --relations <file>`、MCP `drift.relations`、Yuan `audit --drift` 可读取关系账本并识别 `stale` / `retracted` 关系；`graph dedupe` 提供确定性重复与冲突检测提案。

### 不变量、反例与最小核（Quan，Yuan 继承）

- **`invariant-check/v1` 与 `docs/INVARIANTS.md`**：有界模型检验一阶不变量，违例附带确定性反例；`graph check --core` 给出删除式极小核，预算耗尽标 `partial:true` 并报告 `covered`。
- **`why-not/v1`**：给定 Claim 与目标判定，给出可复现判定翻转的最小移除集；预算 / 最小集不通过校验时显式报错。

### 修复、测试与文档

- **阻塞缺陷修复**：`shared/derive-blocks.js` 的 `k:` 锚点定位把 `k:K1` 拼成 `k:k:K1`，导致带 `knowledge.md` 的口袋 `graph rebuild` 报 `E_DERIVE_BLOCKS_INCOMPLETE: 1 node(s), 0 edge(s) unclaimed`；已改为去重前缀并同步 `lib/`、`lang/lib/`，`tests/derive-blocks.js` 新增回归用例。
- **契约与测试**：新增 `docs/contracts/what-changed.v1.md`、`docs/INVARIANTS.md` 与 3.10 契约黄金样本；`tests/cli-mcp-310.js` 扩到 8 条，`tests/contracts.js`、`tests/mcp.js`、`tests/run.js` 接入新契约与 `what-changed` 枚举；新增手工验证脚本 `tests/profile-task-feedback.js`，在 `token-dashboard` 脱敏临时副本上跑通真实任务反馈 → 维护提案 → 审批写回 `K1` 为 `superseded` 的闭环（详见 `docs/PLAN-3.10.md` §12）。
- **版本同步**：三包版本与 `edition.json` family 统一为 `3.9.7`，三入口 `version --json` 一致；文档中的原 3.10 规划统一标注「已并入 3.9.7」，不再作为独立版本规划。
- **打包与同步**：`npm pack --dry-run` 实测主包 124 文件 / 739.6 kB，Xi 包 35 文件 / 166.1 kB；`sync-core` 61 files / 131 copies、`sync-yuan-quan` 25 files；`lite/tests/metrics.js` 基线按实测回填为 166.1 / 739.6（1% 容差不变）。

## [3.9.6] - 2026-12-17

M5（真实验证与收口）+ P0 硬门禁缺口收口。本轮把一跳邻接 `adjacency-range` 接入 Query IR 执行器，补齐 MemoryBench / RelationBench 确定性夹具，并同步实测基准与文档；不新增命令名 / 工具名，不修改冻结的 `graph-retrieval/v1` 段布局与黄金向量。

### 一跳邻接接入与 P0 基准（`shared/graph-retrieval.js`、`shared/graph-query.js`、`shared/graph-store-bridge.js`）

- **`adjacency-range` 进入执行器**：`runQuery` 的 Expand 优先读 `adjacency.bin` 的 CSR 区间（读取 `outOffsets/outTargets/outTypes` 与 `inOffsets/inSources`），不再全表扫边；`path` 的最短路径 BFS 同样走邻接区间（out / in / both），不再全表扫描 `graph.edges`；`plan.mode` 如实区分 `exact-locator+adjacency-range` / `exact-locator+filters` / `full-scan-reference`，`stats.loadedSegments` 只列真正读过的段，`stats.retrievalBytes` 汇总 locator + filters + adjacency 的读取字节。
- **严格校验**：`readAdjacencyRange` 校验段长度、偏移范围、ordinal 越界与目标/来源计数，出错抛 `RETRIEVAL_INDEX_CORRUPT`（`detail.segment='adjacency.bin'`）；`loadRetrieval` 在挂载前校验 `adjacency.bin` 的 store CRC32，损坏按段拒绝；store 头计数与当前图不一致（悬挂边）时不启用邻接快档，locator/filters 仍可用。
- **方向字节如实**：出方向读 `outTypes`（`8 + 8×degree` B）；冻结布局入方向只有 `inSources`、无类型列，故入方向 `types=null`、读 `8 + 4×degree` B；不改布局与黄金向量。
- **FilterTo 修正**：快档下 FilterTo 只遍历 reached 中的节点对象，不扫全表 candidates，也不再让 `from.where` 缩窄候选误伤 `to` 侧候选；非等值条件（如 `orphans` 的 `isNull`）如实走 `full-scan-reference`。
- **RetrievalBench 适配**：`tests/profile-retrieval.js` 为合成图构造规范序与 CSR 邻接段；输出新增 `fast mode`、`ranges`、`expectedMode`、`loadedSegments` 断言；小规模 100/1k/10k 与 `--large` 100k/1M 全量 `parity=OK`。
- **实测（2026-12-17 单次，详见 `docs/BENCH-3.9.md`）**：100k 节点 / 1M 边 `evidence-for` 快档 0.37 ms vs 全量 173.20 ms，扫描 1 vs 100,000 节点，`ranges=1`，`retrievalBytes=1,028 B`；10k → 100k 读取量 1,000 → 1,028 B（+2.8%），一跳邻接硬门禁达成。`filter-claim` 100k 为 10,032 vs 100,000 扫描，40,128 B，24.91 vs 43.03 ms（仅单次实测）。

### MemoryBench / RelationBench（进主套件）

- **`tests/memory-bench.js`（2 条）**：固定 linked pocket + 🔒 黄金任务；必需证据召回 1.0、被 Supersedes 旧决策混入 0、引用完整率 1.0、锚定文本唯一率 1.0；预算 256 B 保留全部硬约束并把裁剪项带 anchor 记入 `omissions`（含 `hard-constraint-over-budget`）；源变化后展开报 `STALE_CAPSULE`。
- **`tests/relation-bench.js`（2 条）**：两口袋跨域关系生命周期；弱证据确认 `BASIS_TOO_WEAK`；事件漂移 `SNAPSHOT_CHANGED`、文件改名 `ENDPOINT_MISSING` 后确认被 `STALE_REQUIRES_REBIND` 拒绝且不自动重绑；显式 `rebind` 生成 `supersedes` 新关系并置旧关系 `retracted`；撤回后 `RETRACTED_TERMINAL`；账本重算 `ledgerVersion` 相同；跨口袋两端 `trustDomain` 互不相等。
- **`tests/graph-retrieval.js`（8 条）**：新增 `adjacency-range` CSR 越界/截断/ordinal 越界与 `adjacency.bin` CRC 损坏用例，以及 `path` BFS 在 out / in / both 三个方向与全量 `path/pathEdges` 逐字一致的用例；查询断言更新为真实快档模式与 loadedSegments，并锁死 `evidence-for` 一跳硬门禁（`scannedNodes=1`、`ranges=1`、`retrievalBytes` 在预算内）。

### TaskBench harness（`tests/task-bench.js`，手工基准，不进 `npm test`）

- 按 PLAN §9.1 第三层测真实任务的「返工轮数 / 补充展开次数 / 完成结果」：`CP_TASKBENCH_CMD` 接任意 stdin/stdout 模型适配器，`--dir` / `--tasks` 支持真实口袋与自定义任务（`expect` 必含、`forbid` 不得出现）。
- 没有配置模型时只打印 `SKIPPED — no model configured`，不输出任何成功率（PLAN §9.1「无模型时不得伪造成功率」）。
- `--self-test` 用内置 stub 验证判分、泄漏拒绝、重答、无可用展开时不虚增 `expansions`、返工轮数如实计，共 5 项通过；输出明确标注 stub，不是模型结果。
- 当前未接真实模型，因此**没有真实任务成功率**；文档与 README 不宣称任务成功率提升。

### 基准与验证（`docs/BENCH-3.9.md`）

- **Xi FastLane 基准**（`tests/profile-fastlane.js`，手工脚本）：100 / 500 / 2000 KiB 日志上追加快路径稳定在约 25 ms，全量路径 91 → 189 → 784 ms；精确读取只解析 1 块、最近窗口只解析 5 块（全量 603 → 11770 块），快慢路径载荷全部 `parity=OK`。
- **Quan RetrievalBench**（`tests/profile-retrieval.js`，`--large` 跑 100 / 1k / 10k / 100k 节点、边数 10×）：定位命中读取量 10k → 100k 为 936 → 984 B（+5.1%），`wrong=0`；查询快档 vs 全量业务载荷全部逐字一致（`parity=OK`）。`CP_RETRIEVAL_LARGE=1 node tests/run.js retrieval-fixtures` 通过。
- **真实脱敏项目对照**（`tests/profile-real-project.js`）：在 `token-dashboard` 脱敏副本（10 文件 / 324,251 B，脱敏命中 secret-assign=2、win-user-path=1）上把 `2026-12-02.md` 的 7 条真实工作记录写成 T-block、README 红线写成 🔒，得 26 节点 / 9 边 / 8 File 节点；八命名查询 8/8 `OK`（6 个走 `exact-locator+adjacency-range`，`active-at` 走 filters，`orphans` 如实 full-scan）；`workspace query deps-of` 的 `perPocket` 与 Quan 逐字一致。
- **回滚验证**（`tests/rollback.js`，进主套件）：删 `assets/graph/retrieval/` 后查询回退 `full-scan-reference`（`plan.fallback=true`、`fallbackReason=STALE_RETRIEVAL_INDEX`、`stats.retrievalBytes=0`），业务载荷与删前逐字相同，`graph verify` 仍 ok，`graph rebuild` 后目录逐字节复原；全新口袋直接走 full-scan 且 `fallback=false`。

### 如实保留的未达标项 / 未测项

- Token / 上下文字节降幅 30% 未达成：小夹具与真实小口袋上 `pack --capsule` 均比默认 `pack` 大（真实口袋 1,196 vs 644 B），不宣称省 Token；按维护者 2026-12-17 决定，该实验目标不再作为 3.9 阻塞项。
- 端到端延迟只按查询类型报告单次实测：100k `filter-claim` 24.91 vs 43.03 ms、`evidence-for` 0.37 vs 173.20 ms，随机器与负载浮动，不承诺普遍毫秒级加速。
- TaskBench（真实模型任务成功率）harness 已建立并通过 self-test，但未接真实模型，因此没有成功率；README 与文档不宣称任务成功率提升。
- 合成夹具只证明读量与一致性，不当真实任务提升；`tests-for-claim` / `orphans` / `path` 仍单口袋（3.9 设计如此）。

### 文档与工程

- 新增 `docs/BENCH-3.9.md`（基准、真实项目、回滚表、MemoryBench / RelationBench、硬门禁 vs 实验目标、复现命令）；`docs/PLAN-3.9.md` 标 M5 已实现，`docs/ROADMAP.md`、`docs/ARCHITECTURE.md` §9.4、`docs/contracts/graph-retrieval.v1.md`（入方向实现备注）、`docs/README.md`、`docs/MIGRATION.md`（3.9 升级与回滚说明）、`docs/FAQ.md`、`docs/COMPATIBILITY.md` 同步。
- 版本线为 3.9.6；主包 117 文件 / 687.0 kB（较 3.9.5 后 M5 基线 680.9 kB 增加 6.1 kB，来自本段 CHANGELOG 与 BENCH / PLAN / 契约文档、一跳邻接实现含 path BFS、TaskBench 文档），Xi 包 35 文件 / 165.8 kB；`docs/BENCH-3.9.md`、`tests/*` 与 `docs/contracts/` 不进包；`lite/tests/metrics.js` 基线按 `npm pack --dry-run` 实测回填（165.8 / 686.5，1% 容差覆盖本轮文档增量，未放宽）；`sync-core` 54 files / 117 copies、`sync-yuan-quan` 25 files。
- 测试：主套件新增 `rollback.js`、`memory-bench.js`、`relation-bench.js` 共 3 个套件（新增 2+2+2 条，另 `graph-retrieval.js` 增 2 条），`tests/run.js` 共 51 个套件文件 / 60 个套件段 / 832 条用例；Xi 仍 9 套件 / 95 条；命令面 Xi 11 / 11、Quan 37 / 37、Yuan 12 / 48 不变。

## [3.9.5] - 2026-12-16

M4（Yuan 全功能接入与 Relation Ledger）收口。Yuan 先继承 Quan 全量能力与单口袋载荷，再增加工作区路由、显式关系源、稳定端点、Pin Policy 与派生账本。不新增命令名与 MCP 工具名，只扩展 `workspace` 的 `relations` / `query` action。

### 契约（PLAN-3.9 §8）

- **`relation-source/v1` 显式关系源**（`docs/contracts/relation.v1.md` §7）：`knowledge/relations.md` 固定 `## REL-<n>` 块 + 唯一 json 围栏，10 字段封闭白名单；按 REL 编号数值升序、确定性渲染；`supersedes` 指向旧块并把旧块置 `retracted`（历史保留）；只有显式批准写入才创建 `knowledge/`，只读命令不创建。
- **`relation-ledger/v1` 派生账本**（`relation.v1.md` §8）：`.contextpocket/relation-ledger.json` 可删可重建；`ledgerVersion = sha256(规范 JSON(entries))`，`sourceDigest` 为关系源字节哈希（缺失为 `missing`）；删关系源时告警 `RELATION_SOURCE_MISSING`。
- **`workspace-retrieval/v1`**（`docs/contracts/workspace-retrieval.v1.md`）：身份绑定各口袋 `graphRoot + sourceSnapshotHash + graph-retrieval/v1`、`annotationDigest` 与 `ledgerVersion`，`id = sha256(规范 JSON)`；黄金样本 `tests/fixtures/contracts/workspace-retrieval.samples.json` 由 `tests/contracts.js` 校验。

### 关系源、稳定端点与生命周期（`lang/lib/relation-source.js`、`relation-ledger.js`、`workspace-relations.js`）

- **稳定端点**：`workspace init` / `add` 分配 `ws_<16hex>` / `pkt_<16hex>` 并固化到清单；旧清单缺 ID 时按名称确定性派生；账本 `stableEndpoints` 用 `{workspace, pocket, nodeId, legacyId, contentHash, trustDomain}` 表达；`verify --deep` 报告重复 name / path / id。
- **Pin Policy 由类型推导**：`existence`（documents / depends-on / owns）、`declaration`（tests / configures / generated-from）、`snapshot`（affects）；`content` 留待 3.10；显式传入冲突值报 `PIN_POLICY_FIXED`。`evidenceStrength`：`explicit` / `structural` 强，`lexical` / `semantic` 弱且只能 `proposed`。
- **生命周期**：端点缺失 → `stale(ENDPOINT_MISSING)`；`snapshot` 内容漂移 → `SNAPSHOT_CHANGED`；`declaration` 证据锚点哈希漂移 → `DECLARATION_CHANGED`；**禁止 `stale → confirmed` 自动转换**，`confirm` 报 `STALE_REQUIRES_REBIND`，只能显式 `rebind` 生成 `supersedes` 新块并置旧块 `retracted`；`retracted` 为终态。
- **写入闸门**：`add / confirm / retract / rebind` 默认只返回预览（含 `beforeDigest / afterDigest / markdown / willCreate`）；`--apply` 缺 `--approve` 报 `APPROVAL_REQUIRED`；`ledger --apply` 只刷新派生缓存。

### 工作区检索（`lang/lib/workspace-retrieval.js`）

- **单口袋载荷一致**：每个命中口袋直接调用 Quan `runNamedQuery`（含 `graph-retrieval/v1` 快档与 `plan.fallback` 回退），`perPocket` 业务载荷与 Quan 同名查询逐字一致，顶层只增加 `pocket / trustDomain / workspaceNodeKey / perPocket / crossPocket`。
- **路由与歧义**：节点参数支持 `pocket:event:T1` / `pocket:T1` / `pocket:file:...`；未限定别名在多口袋命中报 `AMBIGUOUS_NODE` 并附候选，不自动选择；找不到报 `MISSING_NODE`。跨口袋可用 `deps-of` / `evidence-for` / `claims-by-file` / `conflicts` / `active-at`；`tests-for-claim` / `orphans` / `path` 保持单口袋（`UNSUPPORTED_QUERY`）。
- **显式扇出**：只沿 `confirmed + explicit` 的跨口袋关系扩展；弱依据 / `proposed` 进 `crossPocket.skippedWeak`，`stale` / `retracted` 进 `skippedInactive`，`structural` 不扇出；扩展目标缺失进 `gaps`（`relation-endpoint-missing`）。
- **分口袋预算**：`maxNodes / maxEdges / maxDepth / limit` 逐口袋传给 Quan；每口袋 `omissions` 带 `pocket` 汇总到总 `omissions`，工作区级合并 `limit` 截断标 `scope: "workspace"`；存在 `gaps` 或截断时 `complete` 为 `false`；合并按码点序，同快照字节稳定。

### 入口、测试与工程

- **入口不新增命令名 / 工具名**：CLI `workspace relations list|ledger|verify|add|confirm|retract|rebind` 与 `workspace query <named-query>`；MCP `context_pocket_workspace` 增 `action: "relations" | "query"` 及 `relationsAction / from / to / relationType / relationBasis / relationStatus / evidence / supersedes / approvedBy / validFrom / pinPolicy / approve / query / node / path / asOf / maxNodes / maxEdges / maxDepth`。Yuan 命令面仍 12 命令 / 48 工具。
- 新增 `tests/workspace-relations.js`（8 条）与 `tests/workspace-retrieval.js`（6 条）；`tests/contracts.js` 增 `workspace-retrieval` 黄金样本校验。
- 主包 117 文件 / 676.9 kB（较 3.9.4 基线 671.3 kB 多出的约 5.6 kB 来自本段 CHANGELOG；代码面只改 `lang/`）；`sync-core` 54 files / 117 copies、`sync-yuan-quan` 25 files；版本线由 3.9.4 推进到 3.9.5；`hai` 仍是规划版本，本轮无变更。

## [3.9.4] - 2026-12-15

M3（沉淀候选与文件关系）收口。Distill Candidate 以只读预览加显式审批的 ChangeSet 上线，知识层默认不创建；文件关系以 `relation-source/v1` 分层 basis，弱证据永远只能 `proposed`。不新增命令名与 MCP 工具名，只扩展现有 `distill` / `graph` 的 flag 与 action。

### 契约（PLAN-3.9 §6、§7）

- **`distill-candidate/v1`**（`docs/contracts/distill-candidate.v1.md`）：13 字段封闭白名单；`kind ∈ decision/how-to/pitfall/reference/concept`，`proposedStatus ∈ draft/active`；无合法来源只能 `draft`（`ACTIVE_WITHOUT_SOURCE`），`validity` 只接受 `YYYY-MM-DD` / `null`，`baseMemoryDigest` 为 `sha256:<64 hex>`；黄金样本 `tests/fixtures/contracts/distill-candidate.samples.json` 由 `tests/contracts.js` 校验。
- **`relation-source/v1` 最低依据**（`docs/contracts/relation.v1.md` §6）：10 字段白名单；7 类型 × 4 basis；只有 `explicit` / `structural` 能成为 `confirmed`，`lexical` / `semantic` 只能 `proposed`（`BASIS_TOO_WEAK`）；`owns` 只接受 `explicit`，其余最低 `structural`（`BASIS_BELOW_MINIMUM`）；`evidenceStrength` / `pinPolicy` / `confirmedBy` 属 M4 账本视图，不进源文档。

### Distill Candidate（`shared/distill-candidate.js`）

- **确定性候选**：同一决策 / 坑点在 ≥2 个独立事件重复确认、ADR `Supersedes` 谱系、ADR 与决定它的 T-block 来源链；无合法来源只能 `draft`，文本相似不单独触发晋升。
- **只读预览**：`distill --candidates`（MCP `candidates:true`）不写任何文件；`--out <file>` 才落盘候选 JSON。
- **审批复用 ChangeSet**：`distill --candidates --propose [--candidate <n>]` 生成只针对 `knowledge.md` 的 ChangeSet（`before` 为当前全文，`after` 追加 K 块并同步 `# Knowledge · K<n>` 头部），写回必须走 `review --changeset <file> --apply --approve <id>`；`knowledge.md` 不存在返回 `KNOWLEDGE_LAYER_MISSING`，**知识层绝不自动创建**。
- **回滚**：`distill --rollback <changeset.json>` 生成反向 ChangeSet（已应用的 `after` 片段须在文件中恰好出现一次，否则 `ROLLBACK_BLOCKED`），同样走 `review --changeset` 的源哈希校验与哈希链账本。

### 文件关系（`shared/file-relations.js`）

- **单口袋确定性派生**：Action 文件 → `affects`（event → file，structural/confirmed）；`### Attachments` 的 `test:<path>` + 同轮 Action 文件 → `tests`（file → file，structural/confirmed，**声明不等于通过**）；已知源文件的相对 `require`/`import` → `depends-on`（structural/confirmed）；同名测试/实现 → `tests` 但只 `lexical/proposed`，已 confirmed 的同一对不再出候选。
- **只读且字节稳定**：`graph relations`（MCP `context_pocket_graph action=relations`）不写文件、不碰缓存；支持 `--type/--status/--basis`（MCP `relationType/relationStatus/relationBasis`）过滤，非法值报 `INVALID_RELATION_FILTER`。
- **M4 保留**：`documents` / `configures` / `generated-from` / `owns` 仅由契约校验接受，M4 接显式 Markdown 关系源。

### 测试与工程

- 新增 `tests/file-relations.js`（4 条：弱 basis 拒绝与 owns 最低依据、10 字段白名单与稳定端点、派生确定性与只读、CLI/MCP 同口径）与 `tests/distill-candidate.js`（6 条：候选确定性且无来源只能 draft、契约拒绝 active-without-source、缺知识层拒绝且不创建、审批写回与回滚、漂移拒绝回滚、CLI/MCP 同口径）。
- `tests/mcp.js` 的 graph action enum 期望补 `relations`；`tests/contracts.js` 增 `distill-candidate` 黄金样本校验。
- 主包体积按实测上调：115 → 117 个文件、649.2 → 671.3 kB（新增 `lib/file-relations.js` 与 `lib/distill-candidate.js` 两份）；Xi 基线 164.7 kB 不动。
- `sync-core` 54 files / 117 copies、`sync-yuan-quan` 25 files；版本线由 3.9.3 推进到 3.9.4；`hai` 仍是规划版本，本轮无变更。

## [3.9.3] - 2026-12-14

M2（Quan 快速检索、查询底座与只读 Capsule）收口。Query IR 与八个命名查询有了可复用的执行器，`graph-retrieval/v1` 快档落地并接线，`context-capsule/v1` 作为**显式**新输出上线；默认 `pack` 一字未变，命令面仍是 11 / 11。

### Query IR 与八命名查询（PLAN-3.9 §5.2 A）

- **六阶段执行器**：`shared/graph-query.js` 的 `runQuery(graph, ir, retrieval?)` 按 Scan → Filter(from) → Expand → Filter(to) → Project → Limit 执行，只吃 `{nodes, edges}` 纯计算。算子白名单 `= != in lt lte gt gte prefix exists between isNull`，字段白名单，无 eval；预算默认 maxNodes 5000 / maxEdges 20000 / maxDepth 3 / limit 100，截断如实报 `truncated` / `reason` / `omissions` / `covered`。
- **八个命名查询**：`deps-of` / `evidence-for` / `claims-by-file` / `tests-for-claim` / `active-at` / `conflicts` / `orphans` / `path`，定义对齐既有 ROADMAP 口径，不现编新语义。`conflicts` 只返回矛盾两端（带边过滤时纯种子不算命中），交叉边 / 自环 / 环边单独记账，环不漏边。
- **接线不改命令面**：CLI 的 `graph` 七个子动作、MCP 的 `context_pocket_graph` 七个 action 共用同一个执行器；`path` 只走 IR，不新增工具名。
- **错误带 code**：`INVALID_QUERY` / `MISSING_NODE` / `AMBIGUOUS_NODE`，CLI exit 1 带 code，MCP isError。

### graph-retrieval/v1 快档（PLAN-3.9 §5.2 B–F）

- **冻结方案 A 落地**：`locator.bin`（8 B 头 + 每页 24 B 记录 + 每页容量 64 × 12 B 条目，末页按满页预留）+ `filters.bin`（`type` / `status` / `evidenceStrength` / `source` 四键的确定性分组布局，组内 ordinal 升序）。**不新增 `source-map.bin`**。
- **哈希只定位、命中必须逐字比对**：8 字节前缀相同的两条 id 靠完整 id 分辨；同一 id 出现两次报歧义，不猜第一个。
- **绑定即新鲜度**：manifest 绑定 `baseGraphRoot` / `baseStoreManifestHash` / `sourceSnapshotHash`，任一不符报 `STALE_RETRIEVAL_INDEX`；段 CRC / 长度不符报 `RETRIEVAL_INDEX_CORRUPT` 并**指名到段**。两种情况都如实回退全量真值路径，并在 `plan.fallback` / `fallbackReason` 标注，不静默降级。
- **业务载荷逐字相同**：七查询在快档与全量路径下的 `nodes` / `edges` / `complete` / `truncated` / `reason` / `covered` / `omissions` / `path` 完全一致，只有 `plan.mode`（`exact-locator+filters`）、`plan.index`、`stats.retrievalBytes`、`stats.loadedSegments` 这些审计字段不同。`active-at` 的等值条件走 filters 名单（实测 88 B），`conflicts` 没有 where 条件就老实走全量。
- **邻接不新增段**：复用 `adjacency.bin` 的 CSR，读一个节点的边是 `8 + 8 × degree`，寻址公式里没有总规模。
- **写盘顺序**：`writeStore` 落盘后同步建 `assets/graph/retrieval/`（段先写、manifest 后写）；删掉该目录即回退真值路径，store 的 `format` 与新鲜度判定不受影响。

### Context Capsule（PLAN-3.9 §5.3–§5.8，`context-capsule/v1`）

- **显式新模式**：只有 `pack --capsule`（CLI）或 `capsule:true`（MCP）才生成。默认 `pack` 的返回 schema、预算口径与人读输出一字不变。
- **没有红线就拒绝**：硬约束取自 `collectFindings` 的**原始集**（不是契约模式按硬车道裁剪后的集合），空集直接 `MISSING_HARD_CONSTRAINT`（CLI exit 1 带 code，MCP isError），不给一份"没有约束的上下文"。
- **每条内容都带来源**：顶层恰好 13 个字段、七个区块；`hardConstraints` / `directEvidence` / `decisions` / `gaps` / `conflicts` 的每一条都必须带 `source-anchor/v1` 锚点（`pocket` / `file` / `sourceHash` 必填，`block` 仅在形如 `T42` / `T42-fix` 时填，`eventId` 从解析结果反查且**只在同一文件内**认领，`span` / `excerptHash` 第一版不填）。锚不上的条目进 `omissions`，不编造哈希。
- **双预算、硬约束不裁**：`budget:{model:'codepoint-v1', bytes, tokens}`，bytes 走 UTF-8 实际字节、tokens 走 CJK=1 / 其余 4 字符的估算。超预算时按「硬约束 > 直接证据与当前有效决策 > 冲突 > 测试与文件 > 缺口」裁剪，被裁的逐条写进 `omissions` 并带 `reason`（能定位的还带 `anchor`）。硬约束自己就超预算时照样全部保留，并记一条 `hard-constraint-over-budget`。
- **`complete` 不撒谎**：只有 `omissions` 为空且没有缺口时才为 `true`；直接证据为空必须说明原因（`no-background-provider` / `no-evidence-matched`）。
- **按需展开与失效**：`expandCapsule(capsule, {kind:'gap'|'omission', index} | nodeId)` 先比快照摘要、图根与每个锚点的源哈希，任一漂移抛 `STALE_CAPSULE` —— 派生数据失效后重建，不做增量修补；展开结果受同一双预算约束，放不下的进新 `omissions`。
- **只读**：Capsule 不刷新索引、不写图缓存；唯一写入是显式 `--out`。

### 测试与工程

- 新增 `tests/query-ir.js`（6 条，与独立参考实现逐字对照、预算截断、非法输入带 code、环与自环不漏边）、`tests/graph-retrieval.js`（6 条，黄金向量 / 碰撞 / 歧义 / 斜率 / 过期与损坏 / 七查询全量差分）、`tests/context-capsule.js`（8 条，自校验与锚点齐全 / 无红线拒绝 / 硬约束不裁 / 无 provider 说明 / 展开预算与失效 / CLI 一行 JSON 与错误码 / 默认 pack 回归 / MCP 同口径）。
- 既有基线不变：`cli` 77 条、`mcp` 48 条、Xi 9 套件 95 条；`lint` / `verify-format` / `verify-eol` 全绿；`sync-core` 52 files / 113 copies、`sync-yuan-quan` 25 files。
- 主包体积按实测上调：113 → 115 个文件、629.8 → 649.2 kB（新增 `lib/graph-retrieval.js` 与 `lib/context-capsule.js` 两份，`lang/lib` 副本不进主包）；Xi 基线 164.7 kB 不动。
- 版本线由 3.9.2 推进到 3.9.3；`hai` 仍是规划版本，本轮无变更。


## [3.9.2] - 2026-12-13

M1（Xi Fast Lane）收口。三条快路径之外补齐 §4.3C / §4.3E / §4.4，Xi 的读写路径到此完整；命令面仍是 11 / 11，核心文件仍是 5 个，零派生写盘不变。

### Xi：Streaming Read 与扫描审计（PLAN-3.9 §4.3C）

- **一个解析器，两种喂法**：`parser.js` 把行状态机抽成 `createLogParser()`（`push` 喂文本、`end` 收尾），`parseLogText` 变成它的薄包装。整段解析与流式解析因此是**同一台状态机**，不可能各说一套；`lite/tests/streaming.js` 用 5 种切片粒度锁定"切法不同、结果相同"。`parser.js` 属共享核心，已同步到 `lib/` 与 `lang/lib/`，主包同源受益。
- **单遍流式读取**：`fastlane.js` 新增 `streamLog()` —— 按 64 KiB 分块读、只在 `\n` 处切字节（`\n` 是 ASCII，切在换行必然切在字符边界），BOM / CRLF / 无尾换行按 `normalizeText` 同一规则处理，一次 `open` 顺序读完。`search` / `why` / 全量 `graph` 三条全局读改走这条路径，只留结论不留块对象。
- **`--expand` 不再二次读取**：`links.js` 拆出 `createGraphBuilder()`，同一次扫描可以同时喂检索打分与图节点。此前 `search --expand` / `why --expand` 是"检索一遍 + `deriveLinks` 再来一遍"，同一份 `log.md` 解析两次；`lite/tests/streaming.js` 直接数 `log.md` 的打开次数，五条全局读都必须是 1 次。
- **扫描完成 / 截断语义分开**：`read` 审计对象给出 `totalBytes` / `scannedBytes` / `complete` / `truncated` / `stopReason` / `unscanned` / `blocksScanned` / `files`，并在结果层补 `outputTruncated`。`complete` 说"候选字节有没有扫完"，`outputTruncated` 说"这一页有没有给全"，两者可以同时为真也可以同时为假，不再用一个 `truncated` 混着表达。**排序依赖全局分数，所以扫描一定走完**：`search --limit 1` 在 30 条命中里仍扫完全部候选，`complete` 为 true、`unscanned` 为空 —— 凑够 limit 就停会给出假的 top-N。
- **未扫描范围如实上报**：`unscanned` 给出精确字节区间 `{ file, fromByte, toByte }`。真的提前停手时（读取器支持调用方喊停）`complete: false` / `truncated: true` 并列出剩余区间；精确 T 号命中后跳过 `log-archive.md` 则记 `complete: false` 但 `truncated: false`（同号块本来就会被 `log.md` 覆盖，答案不残缺），`stopReason: "id-hit"` 说明为什么还有字节没读。
- **命令面不变**：审计进 `search` / `why` / `graph` 的 `--json`；人读输出只在**真截断**时多一行黄色提示，扫描完整时逐字不变（这三条命令默认省 token，"我扫完了"是废话）。仍是 5 个核心文件、11 命令 / 11 工具、零派生写盘，CLI 与 MCP 同源。
- **性能实测**（单样本，不外推）：9,533,393 字节 / 30,000 块日志；Windows 10.0.26300、AMD Ryzen 7 8745HS、Node v22.23.4；每格独立进程 n=5 取 p50；内存口径为"答案仍在引用时 GC 后的 `heapUsed`"。全量 `parseLogAll` 1,301 ms / **+91.3 MB**；`why` 流式 1,474 ms / **+0.4 MB**；`search` 流式 2,405 ms / **+0.6 MB**；`deriveLinks` 流式 2,294 ms / **+43.6 MB**（30k 节点 / 150k 边是图本身，流不掉）。流式省的是"同时持有全部块"，不是解析本身，所以耗时与全量读同量级，不作加速宣称。

### Xi：Neighbor Read —— `graph --from <node>` 单跳邻接（PLAN-3.9 §4.3E）

- **复用 `graph`，不加命令**：`--from <node>` 把全图视图切成"一个节点的一跳邻接"，仍是 `graph` 命令、仍是 `context_pocket_graph` 工具的一个参数，命令面与工具数保持 11 / 11。
- **节点写法**：`T12` / `t12` / `T12-fix` / `ADR-7` / `adr:ADR-7` / `ADR-0007` / `R3` / `req:R3` / `tag:bug` / `file:path` / 裸路径（含 Windows 反斜杠与 `./` 前缀）。翻译只做"写法 → 图上已有 id"的定值映射，**不新建节点**：查不到就报错退出 1，而不是返回一个空邻接 —— 节点不在图上就是不在，凭空给个空结果是撒谎。
- **这是结构查询，不是相关性查询**：入边出边都算邻接，方向留在每条边的 `from` / `to` 上；弱证据边照列并标 `weak`（藏掉一条边就是藏掉一个事实）；自环保留在 `edges` 里，但不把节点自己算成邻居。与 `--expand` 的分工在这里划清：`--expand` 走相关性、按证据强度滤掉弱边，`--from` 走结构、一条不落。
- **输出契约**：节点按 id、边按 `(from, to, type)` 升序，一律 Unicode 码点序（与 `stableGraphView` 同一套），`--json` 两次调用字节相同。`--json` 的 `action` 为 `"neighbor"`，携带 `from`（用户原话）/ `node`（解析后的节点）/ `nodes` / `neighbors` / `edges` / `edgeCount` / `stats`（`outbound` / `inbound` / `weak` / `byType`）与既有的 `read` 扫描审计。
- **组合语义**：`--type` 过滤边、`--as-of` 先切片再做邻接、`--limit` 只截这一页的边（`edgeCount` 仍是全量，`read.complete` 仍为 true —— 分页不等于截断扫描）。节点存在但不在 `--as-of` 切片里时，报错说"存在，但不在 T<n> 那一刻"，而不是笼统的"找不到" —— 这两种情况对用户是两件事。零派生缓存，图仍是每次调用现场派生。
- **测试**：`lite/tests/neighbor.js` 11 条 —— 节点写法矩阵、结构语义（弱边 / 自环 / 双向 / 码点序）、只答一跳、裸路径入边、`--type` 与 `--as-of` 组合、`--limit` 分页不改计数、未知节点两条入口都报错、切片外节点单独措辞、`--json` 字节稳定、MCP 与 CLI 同一份邻接、命令与工具数不变。

### Xi：MCP 进程内解析复用（PLAN-3.9 §4.4）

- **缓存键从"元数据"换成"内容"**：`shared/parser.js` 的常驻解析缓存原先用 `mtime / ctime / size / ino` 作签名，现在改为 **文件身份（路径 + 文件名）+ 解析器版本 + 内容哈希（sha1）**。理由是元数据相同而内容不同确实可能发生（同长度重写、备份工具回填时间戳、镜像里 mtime 被规范化），而长驻进程一旦吃到这种缓存，就会用旧解析结果回答新内容。
- **代价说清楚**：算内容哈希仍然要读完那 8 个源文件，所以这里**省的是解析成本，不是 I/O**，与 §4.4 的口径一致（"内容哈希仍需读取文件时，只能宣称省去解析成本，不能宣称零 I/O"）。sha1 吞吐比解析高两个量级，这笔账仍然划算。
- **解析器版本进键**：`PARSE_CACHE_VERSION` 是显式常量，解析语义变了就 bump。升级解析器后旧缓存不会继续吐旧形状的结果 —— 这类 bug 只在"先跑过一次、再升级、再调用"的路径上出现，最难复现。
- **缺文件 ≠ 空文件**：签名对"文件不存在"与"文件为空"写不同的标记，否则删掉 `log.md` 永远不会让缓存失效。
- **只在 MCP 进程开**：缓存默认关闭（CLI 一次调用一个进程，开了也永不命中），由 `lite/mcp-server-lite.js` 启动时显式启用；只在内存、进程退出即消失、不写盘，复用结果与冷启动全量解析逐字节一致。
- **测试**：`lite/tests/parse-cache.js` 6 条 —— 复用结果与冷解析逐字节相同、同内容改 mtime 仍复用、改内容回填 mtime 必重解、删除与空文件区分、不落地任何文件、按口袋隔离与 `resetParseCache` 精确失效、MCP 入口确实开了缓存。

## [3.9.1] - 2026-12-13

### Xi：Fast Lane 与 Streaming Read 预筛

- Xi 新增追加 / Tail / Exact 三条读快路径（`lite/lib/fastlane.js`）：`log append` 走有界尾部检查后一次追加，`recall` 只解析目标块与更正块，六种拿不准的情形一律退回全文。快路径与全量参考路径逐字段一致，由 `lite/tests/fastlane.js` 的 14 条断言守护；`CP_LITE_FAST=0` 可整体回退。
- Xi 与 Quan 的 `search` 现场扫描增加 Streaming Read 廉价预筛：`tokenize(text)` 的每个词元都是原文子串，故「文档含全部查询词元」必然推出「每个词元都作为子串出现在某字段」。用 `indexOf` 先行拒掉某个词元在所有字段都不出现的文档，**只拒绝确定不命中的文档，不改匹配语义或排序**；字段在需要分词时再懒加载词元集合。新增 4 条差分回归，覆盖预筛与全量参考路径、Lite / Quan / 倒排索引、子串非词元及 300 块日志。省掉的是分词成本，不是 token 数，也不是索引构建成本。
- 性能实测：5,245,667 字节 / 2,222 块日志，查询 `payload rarequark` 命中 22 块，n=10；Windows 10.0.26300、AMD Ryzen 7 8745HS、Node v24.18.0。主包 `scanAll` 的预筛开 / 关，冷进程 p50/p95 为 462.87/578.37 ms 与 588.00/661.68 ms；同进程热调用为 411.77/448.93 ms 与 522.61/565.43 ms。CLI `search`（索引缺失、包含重建）与 `search --no-index` 的冷进程 p50/p95 分别为 988.68/1102.68 ms 与 713.22/729.41 ms；热调用为 296.21/323.64 ms 与 754.35/828.93 ms。每组 10 次，nearest-rank p95；每次 CLI 调用使用新进程，未清操作系统文件缓存。此结果只描述该样本，不外推为普遍性能保证。
- 本次只实现可证明安全的子串必要条件预筛，不代表 Streaming Read 全部完成；`PLAN-3.9.md` §4.3C 中单遍流式读取、`limit` 语义区分与截断范围上报仍未完成。
- 快路径实现遵循「一个 parser，两种数据源」：`fastlane` 只决定切哪一段，理解那一段始终交给 `parseLogText`，不引入第二个解析器，也不产生任何派生缓存文件。Xi 仍为 5 个核心文件、11 命令 / 11 工具、零派生写盘。

### 版本与工程

- 版本线由 3.8 推进到 3.9.1（`package.json` 真值 + 各处抄本同步）。
- `hai` 仍是规划版本，不属于本次三版本发放口径；其版本号保持 3.8。
- 发版流程切换到 Git Flow：`feature/* → develop → release/x.y.z → main`，`hotfix/*` 从发布点拉出并回合 `develop`；CI 对 `develop` / `release/**` / `hotfix/**` 与 `main`、tag 跑同一套门禁；`scripts/release.js` 增加分支护栏（冻结分支外告警，`--from-branch` 硬拒绝）。

## [3.8] - 2026-12-11

### 图内核、存储与证明

- Node Graph 升级为 `node-graph/v4`，规范化版本升为 `canonicalization/v2`。新增 epoch-day `occurredAt`，保留 `recordedAt` 的轮次语义；边新增 `span` 与 `basis`，`scope` 不再承载 `intra` / `cross`。
- v4 会产生新的规范字节与图根；旧图缓存因版本不匹配而重建。标签与偏好仍是注记，不投影为 Claim / Evidence。
- 新增 `assets/graph/` 分段存储（`graph-store/v1`，manifest + 六段）：CAS 节点存储、邻接下标、CRC32 与 Merkle `graphRoot`；增量按源文件内容哈希失效，单块增量与全量重建的 `graphRoot` 逐字节一致。
- 图缓存三级验证（`constructed` / `segment-crc+root` / `deep`），写回前必须过 `verifyDeep()`；`graph verify --deep` 比对存储根与现场派生。
- `pack --contract` 回执升级到 v2：绑定 `graphRoot`、`leafCount`、包含证明与验证级别，`contract verify` 可发现正文、快照与证据漂移。
- Yuan 工作区图升级为 `workspace-graph/v5`：各口袋 v4 图的并集，分规范层（进 `graphRoot`）与注记层（检索聚合，不可证明但不可删）；跨口袋 `x-ref` 只允许指向 Event / File，指向 Claim 的缓存整份作废重建。

### 发布说明与已知限制

- **发布渠道与日期**：本项目不发布到 npm；3.8 正式发布以 `ContextPocket-3.8-*` git tag 与 GitHub Release 为准。本标题日期为开发定版日，实际发布日期以 tag / Release 为准。
- **Node 运行时**：CI 的 `xi-lite` job 覆盖 Node 14 / 16 上 lite 的 core / zero-write / compat 测试；维护者本地仅在 Node 22 复跑全套，Node 14 / 16 未在本地实跑（`metrics` 因依赖 `npm pack` 输出格式标为 toolchain-sensitive）。
- **10k 节点性能**：1k 夹具的冷重建、热查询与单块增量门禁全部通过；10k 仅作扩展基准记录（冷重建 814.18ms、单块增量 3.9%，热查询 p95 28.14ms 未达 ≤10ms），在出现真实 10k 口袋前不作为发布门禁。
- **Yuan 收编范围**：早期 CLOSEOUT memo 曾把 Yuan 工作区图收编列为 3.8.1 后置项；该收编已在 2026-12-10 完成并切到 `workspace-graph/v5`（规范层进 `graphRoot`、注记层不进根），不属于未完成项。

## [3.7] - 2026-12-05

### Quan：影响分析与项目规则

3.7 为 Quan 增加一组可选的分析与检查命令。它们不会改变默认 `pack` 流程，也不会自动修改项目记忆。

- **影响分析**：`graph impact <target> --explain` 展示改动可能影响的结论、决策、测试证据与契约，并列出证据不足和遍历限制。
- **场景分析**：`scenario <file.json>` 在临时副本中模拟记忆变更，比较变更前后的工作契约；不会写入真实口袋或 Git 历史。
- **项目规则检查**：`policy [--init] [--strict]` 检查 `policy.md` 中的声明式规则。规则不是可执行代码；结果为 `satisfied`、`violated` 或 `unknown`，证据不足时不会判为通过。
- **记忆诊断**：`memory-diagnostics [--propose]` 检查来源失效、孤立引用、重复内容和冲突。修正只以可预览、需明确批准的变更提案提供，不会自动写入。
- **图数据**：Node Graph 升级到 v3，增加规则与场景分析所需的节点。口袋文件格式仍为 v2；升级后旧版工作契约可能需要重新生成。

### 版本范围与兼容性

- Xi 保持轻量接口，不加入完整分析命令集。Yuan 新增 `pocket <name> <Quan command>`，将 Quan 的全部 37 条命令限定到已注册口袋，并为它们提供独立 MCP 工具；原有多口袋工作区能力保留。
- 数据格式仍为 v2，不要求迁移；默认 `pack` 行为不变。
- 零新增运行时依赖，Node.js >= 14。

## [3.6] - 2026-12-04

### ContextPocket 3.6 — 可信上下文 + 项目节点图与时间

> 3.6 合并发布了可信上下文、项目节点图与时间能力。此前规划中的 3.7 不再单独作为版本发布。

#### 可信上下文（Node Graph v1）

- **统一证据快照**：新增 `shared/memory-snapshot.js`。一次采集 Git HEAD / 分支 / 工作区状态 / 变更文件 / diff 摘要与变更摘要哈希，计算 pocket 根目录 Markdown 的规范化 SHA-256 与 `memoryDigest`，只编译一次 Memory IR、只派生一次既有 links 图，输出稳定 `snapshotId` 并记录投影版本。`compileMemoryIR` / `reviewMemory` / `checkMemoryQuality` / `buildContextPack` 接受快照注入，避免同一请求重复解析。
- **Node Graph v1**：新增 `shared/node-graph.js`，在既有 links 图之上做纯派生投影，不替换旧图 ID。节点为 Event / Claim / Evidence / File / Contract，边为 `supports` / `refutes` / `supersedes` / `corrects` / `affects` / `verifies` / `violates`；每个节点带 `id`、`type`、`contentHash`、`source`、`recordedAt`、`validFrom`、`validTo`、`scope`、`status`、`evidenceStrength`、`provenance`、`legacyId`。`verifies` / `violates` 只从显式证据产生（3.6 仅 `[veto]` 对契约生效）。
- **Context Contract**：新增 `shared/context-contract.js`。硬约束（`absolute.md` 红线、`[veto]`、未解决 `[failure]`、未决冲突、阻塞质量项）优先占用默认 40% 的可配置预算，背景使用剩余预算；硬约束放不下时返回 STOP 并完整列出 `omittedConstraintIds`，绝不静默截断。
- **GO / ASK / STOP 与原因码**：判定优先级 STOP > ASK > GO，原因码稳定为 `STALE_SNAPSHOT`、`INVALID_RECEIPT`、`HARD_CONSTRAINT_OVER_BUDGET`、`HARD_CONSTRAINT_OMITTED`、`UNRESOLVED_CONFLICT`、`MISSING_EVIDENCE`、`STALE_EVIDENCE`、`QUALITY_BLOCKER`。空记忆与弱证据都不能单独支撑 GO。
- **`.ctxpack.md` 与回执**：`pack --contract [--out <file>]` 输出人机可读正文 + 内嵌 `contextpocket-receipt/v1`，绑定 `snapshotId`、Git HEAD、`changedFilesHash`、`memoryDigest`、`constraints`、`omittedConstraintIds`、`verdict`、`reasonCodes`、`bodySha256`。相同快照与策略产生字节稳定回执。
- **preflight**：`preflight [task]` 用同一份快照输出 `{ workingTree, quality, contract }`，CLI 与 MCP 共用同一编排。
- **contract verify**：`contract verify <file.ctxpack.md>` 校验正文完整性、记忆摘要、Git HEAD 与作用域内文件哈希。作用域规则显式：memory = pocket 全部 Markdown，files = 被硬约束直接 `affects` 的仓库文件；作用域外变更只报告、不判定失效。
- **最小失败记忆**：`[failure]` / `[veto]` / `[open-question]` 复用现有 T-block 标签与 Pitfalls，未解决项进入安全车道，通过现有 `correction` / `supersedes` 谱系关闭。不新建 FailureDB，不自动执行任何命令。
- **CLI / MCP 对称**：CLI 新增 `preflight`、`contract verify` 与 `pack --contract`；MCP 新增 `context_pocket_preflight`、`context_pocket_contract_verify` 与 `context_pocket_pack.contract`。命令 / 工具数 31 → 34，help、schema、initialize instructions 与 edition 元数据同步。

#### 项目节点图与时间（Node Graph v2）

- 新增稳定事件身份 `CP-EVENT`、确定性投影内核、recordedAt / validFrom / validTo 双时间切片。
- Node Graph v2 增加 Commit / Test / Workflow / Symbol 与显式附件绑定；test/workflow 声明不等于验证通过。
- 新增 intent 账本与图查询：`graph show/path/impact/timeline/diff/lint`，以及对应 MCP graph/intent 能力。
- 合并预览保留 eventId、显示 T 映射、重复与冲突、planId/baseSnapshotHash；apply 要显式批准并校验基线。
- v2 Markdown 格式保持只读兼容，不自动补写 CP-EVENT、不启动 v3 migrate。

#### 修复

- 修复：`merge` / `merge report --apply` 在 `--json` 下被拒绝时曾以 0 退出（`emitJson` 立即退出，绕过了退出码设置），现在被拒绝一律退出 1，机器调用不再把失败当成功。这是 3.5 遗留缺陷，被本次新增的拒绝路径暴露。
- 修复：重放一份已落地的合并计划不再报 stale 失败；目标已无新内容时按幂等 no-op 返回 `alreadyMerged: true`，仅当源确有新内容时才拒绝过期计划。

### 兼容性

- **默认 `pack` 行为、参数与返回 schema 完全不变**；新能力只在显式 `--contract` / `preflight` 下启用。
- 数据格式仍为 v2，不迁移、不改写用户 Markdown；xi 保持零缓存、只读。
- 契约模式只读：不刷新搜索索引、不写图缓存。唯一写入是用户显式给出的 `--out`。
- 零新增运行时依赖，Node >= 14；不引入图数据库、向量库、常驻服务或云端能力。
- 3.6 不包含场景分析和项目规则检查；这两类分析功能已在 3.7 Quan 中提供。Mission 与联邦证明仍不属于当前发行范围。

## [3.5] - 2026-12-02

### ContextPocket 3.5 — 从记忆文件到上下文运行时

- **任务上下文编译（quan）**：新增有字符/估算 token 上限的 `pack`，整合 BM25 命中、当前改动文件关联证据、可选关系图邻居，并为证据保留稳定来源引用。
- **可解释审计**：`pack --audit` 展示证据覆盖、预算排除和替补估算；`--trust` 区分显式更正/ADR 取代与建议复核信号。
- **可选语义检索**：`--semantic` / MCP `semantic: true` 显式启用本地 provider，与 BM25 以 RRF 合并。向量只在进程中缓存；默认检索不变，无内置 provider、网络回退或静默降级。
- **时间化主张 IR**：升级为 `memory-ir/2`，将已声明的 `WHEN` 日期投影到主张，记录更正/取代谱系，并检查缺失的结构化来源；Markdown 仍是唯一真相源。
- **记忆质量门禁**：新增只读 review、可选 diff 范围提示和确定性 `review --check`，对结构错误与不受支持的 active 主张给出明确结果。
- **有审批的记忆写回**：ChangeSet 先预览，再按变更 ID 批准；写回校验源文件哈希、执行健康验证，并追加审计记录。
- **回归评测**：加入 golden task 评测，检查必需/禁止证据、过时信号、引用、预算与审计一致性；评测加入 CI，不依赖模型或网络。
- **多口袋工作流（yuan）**：扩展 workspace 知识、审计、地图和复核能力，跨口袋引用持续保留来源坐标。
- **版本线统一**：quan / xi / yuan / hai 的包版本和 edition family 元数据统一至 `3.5`；各 edition 展示版本使用 `3.5-<edition>`。Hai 仍是规划骨架。
- **文档与边界**：重写产品 README、edition README 和 3.5 系列变更说明；明确 provider 模块是可执行本地代码，不构成沙箱。

### 兼容性

- Pocket 目录仍为 `ContextPocket/`，Markdown 仍是真相源。
- 用户 pocket 数据格式仍为 v2；3.5 不要求迁移已有 pocket。
- 缓存和检索排序可能随升级重建；旧版命令别名维持 3.2 起移除的状态。

