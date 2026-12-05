# ContextPocket 3.7 — Changelog

本文件记录 3.7 家族的发布变更。**3.7 Quan / Xi / Yuan GitHub Release 已于 2026-12-05 发布**；包仍未发布到 npm registry。过去版本的详细记录保存在 [`docs/dev-notes/changelog-archive.md`](docs/dev-notes/changelog-archive.md)。

## [3.7] - 2026-12-05

### ContextPocket 3.7 — 因果推演与治理 + Node Graph v3

> 对应 `docs/ROADMAP.md` §5「因果推演与治理」。3.6 已吸收原规划里的 3.7 范围（项目节点图与时间），
> 所以路线图上标为 4.0 的这一层，实际版本号用 **3.7**。
> 本次只做 quan：**yuan 与 xi 不含反事实实验室、影响半径、项目宪法与 Memory Gardener**
> （yuan 的 `lang/lib` 里有同源副本，但没有命令与 MCP 入口；是否接入仍待维护者决策）。

#### 影响半径（impact radius）

- `graph impact <target> --explain` 从"一个有界闭包"升级为**可解释报告**：分组输出会被推翻的结论、需要重审的 ADR、失效的测试证据、受影响的需求与契约，每条都带 `via`（凭哪条边到达）与 `source`（凭哪份证据）。
- `impact()` 新增 `direction`（out / in / both）与 `explain`。文件目标的后果写在**入边**上（`event --affects--> file`），只走出边会得到空集，所以报告默认双向；默认输出形状不变。
- 新增**证据缺口**清单：弱/推断证据、单点支撑（改动即失去全部证据）、无来源节点、以及遍历截断。截断必须显式报告，不允许假装算完。
- `decided-in` 在 v3 改判为 `depends-on`：ADR 是在某一轮被决定的，那一轮改了就该重审。没有这条边，"哪些 ADR 需要重审"永远算不出来。

#### Counterfactual Lab（反事实实验室）

- 新增 `shared/counterfactual.js` 与 `counterfactual <scenario.json>`。场景是数据：分支 + 声明式 mutation（`append-text` / `replace-text` / `remove-text`，只作用于口袋根目录 Markdown）。
- 每个分支在系统临时目录的**隔离副本**上执行，用同一个 `compileContract`、同一份 Git 身份重新编译，再与基线契约 diff。
- 输出：判定、原因码、判定迁移（如 `GO→ASK`）、每个新增/消失原因码的成因条目、完整契约差异，以及每个声明代码改动的影响半径。
- 硬边界：主记忆一个字节都不写（`isolation.mainPocketUnchanged` 是跑完重算的摘要，不是承诺）；不碰 Git 历史；所有分支结果 `hypothetical: true`。

#### Project Constitution（项目宪法）

- 新增 `shared/constitution.js` 与 `constitution [--init] [--strict]`。规则写在 `constitution.md` 的 `contextpocket-constitution/v1` 块里，是**声明式数据**：不 eval、不 `new Function`、不执行 Markdown 里的命令。
- 八个纯算子：`file-exists` / `file-absent` / `json-path-absent` / `json-path-equals` / `claim-present` / `claim-absent` / `edge-absent` / `changed-files-none`。
- 求值只有三态：`satisfied` / `violated` / `unknown`。证据不足就是 unknown —— 猜出来的"通过"比失败更危险。规则块解析失败会原样上报，不会静默变成"没有规则"。

#### Memory Gardener（记忆园丁）

- 新增 `shared/gardener.js` 与 `gardener [--propose] [--out <file>]`，覆盖漂移、孤儿、重复与矛盾四类发现。
- **只建议，不裁决**：每条建议都是精确的 before/after 文本替换（锚点从块标题起算，保证唯一），带 rationale 与可引用的证据；一律走既有 ChangeSet 的 prepare → preview → apply，复用锁、base hash 校验、回滚与 hash-chain 账本。
- 没有安全改法的发现只做 advisory 并给出 `nextStep`，不伪造一个改动。同一锚点只允许一条建议，避免应用第一条后第二条失效。

#### Node Graph v3

- 新增 Rule / Hypothesis / Impact 节点类型，以及 `hypothetical` / `predicts` 边。
- `constitution.md` 里的规则投影为 Rule 节点，被违反时产出 `violates` 边指向具体文件或 claim；满足的规则**不出** `verifies` 边（规则通过不等于某条 claim 为真）。
- Hypothesis / Impact 节点只存在于 `buildHypothesisOverlay` 与 `impactReport` 的 overlay 里，永远 `status: hypothetical`，绝不混进真实图。
- `NODE_GRAPH_SCHEMA` 与投影版本升到 `node-graph/v3`。**这会让 3.6 时期的 `.ctxpack.md` 回执在校验时报 `STALE_SNAPSHOT`** —— 那是投影版本前进，不是记忆漂移。

#### CLI / MCP

- CLI 新增 `constitution` / `counterfactual` / `gardener`，`graph impact` 增加 `--explain`；命令数 34 → 37。
- MCP 新增 `context_pocket_constitution` / `context_pocket_counterfactual` / `context_pocket_gardener`，`context_pocket_graph` 增加 `explain`；工具数 34 → 37。CLI 与 MCP 共用同一查询层。

### 兼容性

- **默认 `pack` 行为、参数与返回 schema 完全不变**；新能力只在显式命令下启用。
- 数据格式仍为 v2，不迁移、不改写用户 Markdown；不启动 v3 migrate。
- 反事实分支只读主记忆、不写 Git；宪法求值只读；Gardener 扫描只读，唯一写入是用户显式批准的 ChangeSet。
- 零新增运行时依赖，Node >= 14；离线优先；同一快照与同一投影版本产生字节稳定结果。
- **yuan / xi 不含本次四项治理能力**：`lang/lib` 下有 `constitution.js` / `counterfactual.js` / `gardener.js` 的同源副本，但 yuan 的 CLI 与 MCP 没有入口；xi 保持 5 核心文件、11 命令、零缓存、只读。

## [3.6] - 2026-12-04

### ContextPocket 3.6 — 可信上下文 + 项目节点图与时间

> 本次发布把原规划中「3.6 可信上下文」与「3.7 项目节点图与时间」两个能力层合并为一个 3.6 世代发布，
> 不再单独占用 3.7 版本号。能力范围与验收标准见 `docs/ROADMAP.md` 的 §3 与 §4。
>
> 已知缺口：原 3.6 退出 gate 要求「本仓库连续真实任务中 preflight 至少提供一次有效阻断或澄清」，
> 本次以临时目录的双口袋真实合并验收（24 项断言）替代，**本仓库真实任务的 preflight dogfood 证据待补**。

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
- 3.6 不做反事实、项目宪法、Mission 与联邦证明；这些仍属后续版本列车。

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

