# ContextPocket 3.8 — 更新日志

本文件记录 Quan 用户可见变更。**3.8 已通过统一 Release `ContextPocket-3.8` 发布，xi / quan / yuan 三个版本同批发放**；本项目不发布到 npm registry，安装与分发以 GitHub Release 归档或 clone 为准（见根目录 README）。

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

