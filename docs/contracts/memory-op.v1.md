# Memory Op v1（`memory-op/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `memory-op` 段；实现：M3 `shared/merge-kernel.js`。

## 1. 定义

`memory-op/v1` 是日志事件携带的**记忆操作**。共 16 类语义、20 个 `kind`（`propose-knowledge`/`propose-decision`、`approve`/`reject`、`record-test`/`record-outcome`、`claim-lease`/`renew`/`revoke` 各算一类）。合并内核按单调/非单调切分：单调分量是集合并半格（交换、结合、幂等）；非单调分量按因果极大值（MV-Register）解析，并发不同值必显式冲突。

## 2. 字段白名单

`schema`、`kind`、`target`、`value`、`evidence[]`、`anchors[]`、`files[]`、`seenTags[]`、`reason`、`actor`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `memory-op/v1` | 固定 |
| `kind` | 20 个枚举之一 | 见 §3 |
| `target` | 非空字符串 | 目标对象稳定身份（`claim_...` / `evt_...` / 关系端点对等） |
| `value` | 对象或字符串 | 按 kind 校验；**禁浮点** |
| `evidence[]` / `anchors[]` / `files[]` / `seenTags[]` | 字符串数组 | `files` 为安全 posix 路径；`seenTags` 用于 `unlink` 观察删除 |
| `reason` / `actor` | 字符串 | 可选说明与操作者 |

## 3. 操作清单与语义

| `kind` | 单调 | 并发不同值 | `value` 必填要点 |
|---|---|---|---|
| `assert-note` | 是（集合并） | 不冲突 | 文本或 `{text}` |
| `assert-claim` | 是（新建） | `divergent-assert` | `{text, strength?}`；无锚点时 `strength` 只能 `inferred` |
| `add-evidence` | 是（边集并） | belief/v1 派生 `disputed` | `{polarity: support/refute, strength: strong/weak/inferred/verified}` |
| `annotate` | 是 | 不冲突 | `{annotationId, text}` |
| `link` | 是 | 与并发 `unlink` → `relation-race` | `{from, to, type}` |
| `unlink` | 存储单调，可见性非单调 | 不自动 add-wins，报 `relation-race` | `{from, to, type}`，且 `seenTags` 非空 |
| `correct` | 追加单调；派生态取因果极大 | `concurrent-correction` | `{text, correctsEventId}` |
| `retract` | 否 | **retract-wins**；证据留 orphan | `{reason?}` |
| `supersede` | 否 | `supersede-fork` | `{newRef}` |
| `set-status` | 否 | `status-race` | `{status: active/needs-review/superseded/retracted}` |
| `propose-knowledge` / `propose-decision` | 是（提案集并） | `knowledge-divergence` / `decision-fork` | `{baseSnapshotId, summary, diffHash?}` |
| `approve` / `reject` | 否（策略求值） | 不可判定 → `approval-race` | `{changeId, actor, kind: human/agent}` |
| `record-test` | 是（按 runId 并集） | `outcome-contradiction` | `{runId, testId, result: passed/failed/error/skipped, artifactDigest, sourceFile, sourceHash}` |
| `record-outcome` | 是（按 outcomeId 并集） | `outcome-contradiction` | `{outcomeId, taskId, result: completed/failed/blocked}` |
| `resolve-conflict` | 否 | 嵌套 Conflict | `{conflictId, resolution: choose-a/choose-b/merge/dismiss, reason}` |
| `claim-lease` / `renew` / `revoke` | 协调元数据，不入真相合并 | 由 intent 重叠 + TTL 处理 | `{leaseId, agentId, expiresAt?}` |

## 4. 规则

- 未知字段、未知 `kind` 直接拒绝；`value` 中不得出现浮点（`FLOAT_FORBIDDEN`）。
- `assert-claim` 无锚点（`anchors` 为空）时 `value.strength` 不得为 `strong/confirmed`；否则 `UNANCHORED_CLAIM`。
- `unlink` 必须携带非空 `seenTags`（观察删除的墓碑依据），否则 `UNLINK_WITHOUT_SEEN_TAG`。
- `files[]` 为口袋相对 posix 路径，禁止 `..`、绝对路径、反斜杠。
- `approve`/`reject` 的 `value.actor` 必须非空；`value.kind ∈ human/agent`。
- `claim-lease`/`renew`/`revoke` 永不进入真相合并；只作协调校验。
- 撤回是墓碑，不删除证据；证据留 orphan，复活须 `reopen` 审批（INV-2）。

## 5. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `UNKNOWN_KIND` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_TARGET` / `UNANCHORED_CLAIM` / `BAD_PATH` / `FLOAT_FORBIDDEN` / `BAD_VALUE` / `UNLINK_WITHOUT_SEEN_TAG` / `BAD_ACTOR`。
