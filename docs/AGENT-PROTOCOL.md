# Agent Protocol（子智能体协作协议）

> 状态：4.0.0（M6）发布口径（2026-12-25；协议六阶段自 M0 冻结）。对齐 `docs/PLAN-4.0.md` §3.5 / §7 与 `docs/contracts/` 的 4.0 契约；不绑定任何协议版本。4.0-v1（2026-12-26）只改文档与版本标识，本页协议口径不变。
> 一句话：**分片 + 单点合并**是默认协作层；消息不是事实，会议不是记忆。

## 1. 六阶段

```text
dispatch → isolate → append → result → merge → audit
```

| 阶段 | 入口 | 输入 | 输出 | 写入面 |
|---|---|---|---|---|
| 1 `dispatch` | `agent dispatch` | 任务、角色、scope、预算、父 cap | 子 `agent-cap/v1` + 意图记录 + 初始帧（可选） | 协调元数据 / 意图账本；不写真相 |
| 2 `isolate` | 运行时 | 子 cap、编译后的帧/上下文切片 | 隔离的执行环境（只读 scope 内页） | 无 |
| 3 `append` | `agent append` | 子 agent 的观察/问题/失败/claim/证据 | `journal-event/v1` 追加到 `inbox/agents/<writerId>.md` | 仅自己的分片 |
| 4 `result` | `agent result` | 结果信封 `agent-result/v1` | 结果事件 + claims/artifacts/testsRun | 仅自己的分片 |
| 5 `merge` | `agent merge` | 当前快照 + 分片事件 | `merge-plan/v1` 预览 → 审批 → 应用 | 单 committer 在锁内 CAS 写真相/ChangeSet/Conflict |
| 6 `audit` | `agent status` / `agent audit` | 分片、账本、检查点 | 审计视图、撤销/过期/越界报告 | 只读（`audit` 不写真相） |

**未合并不可见**：`append` 与 `result` 写入的事件在 `merge --apply` 之前对普通读（`pack` / `recall` / `graph`）不可见；普通读不读 `inbox/`。`--assume-concurrent` 只输出 `tentative:true` 的计划，**不写真相**。

## 2. 身份与能力

- 每个子 agent 有 `subject.agentId = ag_<12hex>`；`scope.write.shard` 必须是 `inbox/agents/<agentId>.md`，cap 不可指定他人分片。
- 子 cap 由父 cap 委托：`scope ⊆`、`expiresAt ≤`、`maxDepth − 1`、`budget ≤ 剩余`、`trust.ceiling ≤`、`trust.domain ==`、`caveats ⊇`；验证回溯整条链到人类根 cap。
- 角色：`researcher`（只读/提案）、`implementer`（可写 scope 内文件与分片）、`reviewer`（审批/冲突裁决，不可改实现）、`tester`（测试摄入与结果，不可改实现）。Hai 角色 `owner/reviewer/contributor/reader` 在 merge 边界强制（4.0 只做地基）。
- 执行点默认拒绝、每点重验：`EP-READ`、`EP-WRITE`、`EP-MERGE`、`EP-APPROVE`、`EP-IMPORT`、`EP-DELEGATE`、`EP-REVOKE`。

## 3. 事件与分片

分片 `inbox/agents/<writerId>.md` 只追加，每条事件为一行规范 JSON（`journal-event/v1`）；`seq` 在分片锁内分配、从 1 连续；`ctx` 是闭合版本向量；`eventId` 内容寻址：

```text
eventId = "evt_" + sha256(canonicalJson({writerId, seq, ctx, base, op})).slice(0, 24)
```

- 重试字节相同 → 同 ID（幂等）；同 ID 异内容 → `EVENT_ID_CONFLICT`。
- `recordedAt` 只做显示、租约过期与报告；**不参与因果序、胜者判定或 T 号排序**。
- 事件只通过 `memory-op/v1` 表达意图；`retract` 是墓碑，不删证据；`unlink` 必须携带 `seenTags`。
- 晚到前驱：单调分量照常 join；非单调分量进入 `pending`（保留在分片与报告，不写真相、不参与胜者判定），前驱到齐后重算。
- 分片链：`prevEventHash` 指向前一条被接受事件的哈希；损坏即 `SHARD_CHAIN_BROKEN`。

## 4. 合并与审批

```text
agent merge [--apply] [--approve] [--assume-concurrent]
  plan = merge(base, ops, kernelVersion)   # 纯函数：同集合 → 同 planId
  展示 actions / conflicts / rejects / pending / conservation
  --apply 前：校验 cap（签名/链/过期/撤销/scope）、base CAS、分片链、事件签名
  冲突：C1/C2/C4/C8/C9/C11 + A1/A2 最小集；不自动裁决；写 Conflict 节点（v5）
  审批：note/failure/question/result 批内批量；决策/知识/红线逐条 + 人类签名
  apply：单 committer 在口袋锁内按 order（Kahn 拓扑序，eventId 决胜）追加 T-block / ChangeSet / Conflict
```

- **守恒**：每个输入事件恰落入 `applied | changeset | conflict | reject | pending` 之一（D3）。
- **冲突显式**：非单调目标并发不同值必 `conflicts` 非空（D4）；两个候选都保留，由 `Conflict` 节点以 `conflicts-with` 边指向两侧。
- **不重写历史**：内核不改写既有 T-block；前驱补到后若翻转已提交结果，只发 `causal-revision` 冲突，由补偿操作处理。
- 审批签名载荷（域分离 `CP-APPROVAL-V1\n`）：`{schema:"approval/v1", changeId, baseSnapshotId, diffHash, targetFiles, actorId, kind, capId, decidedAt, nonce}`；一次性消费并记审批账本。
- 敏感目标（`knowledge.md` / `decisions.md` / `absolute.md` / 契约）只认 `kind=human` 签名；agent 批准只能覆盖 `merge.requiresApproval=false` 的低风险目标。
- **M6 起 Hai 地基在 merge 边界强制**：`agent merge --apply` 与 `agent conflicts --resolve` 的审批人必须是已签名人类（`actor/v1` `kind=human`）且 `roles` 含 `owner` 或 `reviewer`；`contributor` / `reader` 或未签名审批返回 `ROLE_REQUIRED`，只能提议并走评审队列。显式 `--actor <id>` 但本地密钥目录找不到对应私钥时报 `SIGNING_KEY_MISSING`。Agent 永远不是 Hai 角色，不能批准敏感目标。
- **M6 起签名默认开启**：`agent merge --checkpoint`（域 `CP-CHECKPOINT-V1\n`）与 `agent cap revoke`（域 `CP-REVOCATION-V1\n`）默认签名；显式 `--no-sign` 写 `signature:null`（字段缺失同样按 unsigned 处理），验证报告 `trust:"unsigned"` / `UNSIGNED`，绝不报 `BAD_SIGNATURE` 冒充篡改、也不当作已验证通过。

## 5. 结果信封与测试

- `agent-result/v1` 是提案，不是真相；无锚点 claim 只能 `inferred`。
- `testsRun[]` 只用 `claimedResult`，**`passed` 不可自述**；宿主重新解析 `reportFile` 并核对 `artifactDigest` / `sourceHash` 后才生成 `Test` 节点（`test-evidence/v1`）。`verifies` 只来自实际摄入结果。
- 结果信封与事件可签名（Ed25519，`--no-sign` 显式降级为 unsigned）；签名只证明来源与完整性，不证明内容真实。

## 6. 审计与账本

- `merge-ledger.jsonl` 每行哈希链：`hash = sha256(prevHash + "\n" + canonicalJson(entry))`，genesis 为 `"0" × 64`；链头提交进 git（或 Hai 签名标签）做锚定。
- 本地链只防误改，不防蓄意重算；扣留靠 `frontier` 收据对账：每个写者可核对自己的 `(writerId, seq)` 是否被覆盖。
- 检查点 `journal-checkpoint/v1`：`coveredFrontier`、`shardDigest`、`resolved` 见证、`openConflicts`、`tombstones`、`prevCheckpointHash`；只裁剪已覆盖事件，未决冲突见证、墓碑、极大值见证永久保留。
- **M6 账本包（`ledger-bundle/v1`）**：`agent audit --export <file>` 导出 `merge` / `frames` / `review` / `revocations` / `leases` / `checkpoints` 六段哈希链账本并默认签名；`agent audit --verify <bundle> --offline [--key <pin>] [--checkpoint <file>]`（MCP `context_pocket_agent` 对应 `export/verify/offline/key/checkpoint/noSign`）在干净目录离线验证，不调用 `ensurePocket`。退出码：1 = 无效（链断、篡改、`BAD_SIGNATURE`、`CHECKPOINT_MISMATCH` 等）；0 = 有效且签名已钉住（`pinned`）；2 = 有效但未签名（`unsigned`）或未钉住（`self-signed`）。
- 无钉住检查点时只能发现内部不一致，**无法发现尾部截断或整体回滚**（截断后重算 count/head/digest 仍自洽），必须由 owner 定期签发检查点并随 git/共享目录分发。本地链是 tamper-evident，不是 tamper-proof。
- **hub-ready 目录**：`agent dispatch` 创建 `inbox/agents/`；固定账本路径 `.contextpocket/{frames,leases,merge-ledger,revocations,checkpoints}.jsonl` 与 `review-ledger.jsonl` 可被 git/共享目录搬运；`agent audit` 输出 `hubReady` 与 `checks.hubReady` 以及 `framesLedgerEntries/leasesLedgerEntries/reviewLedgerEntries/signedCheckpoints/unsignedCheckpoints`。

## 7. 与 A2A / MCP 的字段对齐（不绑定版本）

| 本协议 | A2A 对应 | MCP 对应 |
|---|---|---|
| `agent dispatch`（任务、角色、cap） | Task（`id`、`state`、`artifact`） | 工具调用参数 + `context_pocket_agent` |
| `agent append`（事件/进度） | TaskStatusUpdateEvent | 工具调用返回 |
| `agent result`（`agent-result/v1`） | Artifact（`parts`、`artifactId`） | 工具调用结果 |
| `agent merge` / `audit` | 宿主编排侧动作 | `context_pocket_agent` 的 action |
| `agent-cap/v1` | 授权/身份扩展（本地扩展，不冒充标准字段） | 调用上下文元数据 |

对齐只到**语义与字段命名**；不实现 A2A 传输、不依赖其版本号；MCP 工具面新增 `context_pocket_agent` 与 `context_pocket_proof` 两个工具（见 D5）。

## 8. 诚实边界

- 协作式威胁模型：cap、签名、账本都是 **tamper-evident，不是 tamper-proof**；拥有仓库写权限的恶意方可以整体重算本地链。
- WorkBuddy 侧不承诺内核级强制；强制力来自执行点与审批，具体见 `docs/PLAN-4.0.md` §6.5 的诚实清单。
- **口袋交流边界（属 `4.0-yuan-wb` WB2/WB3，不在 4.0 核心）**：子智能体留言（轻量档 `agent inbox` 接 CLI/MCP）与会商层（会商档 `council-minutes/v1` 提案事件）都不写真相、不进快照/图，未合并不可见，不引入常驻服务；merge 后也只作为 ChangeSet 或审计资产落地。原则：**消息不是事实，会议不是记忆**。
