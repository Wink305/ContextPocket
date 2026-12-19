# Task State v1（`task-state/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `task-state` 段；实现：M2 `shared/task-state.js`。

## 1. 定义

`task-state/v1` 是**任务事件的确定性投影**，可删可重建，不是真相。真相仍是 `ContextPocket/` 的 Markdown：任务事件是 `log.md` 中带 `--- CP-TASK: task_xxx ---` 的 T-block（`[task-open] [checkpoint] [resume] [block] [gap-accept] [abandon]`）；`taskId = "task_" + sha256(pocketId + ":" + openEventId).slice(0,12)`。

**锚点规范**：`evt:<eventId>`、`evt:<eventId>#decisions`、`req:R3`、`adr:D7`、`abs:A2`、`state:next#1`、`t:<eventId>/T12`、`file:<path>@sha256:<hex>`。任何条目锚点无法在快照解析 → 不进入投影并记 `GAP(UNANCHORED)`，绝不静默编造。

## 2. 字段白名单

`schema`、`taskId`、`projection`、`snapshot`、`lifecycle`、`goal`、`acceptance[]`、`obligations[]`、`plan`、`decisions[]`、`openQuestions[]`、`attempts[]`、`artifacts[]`、`filesInPlay[]`、`nextActions[]`、`causal`、`gaps[]`、`budget`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `task-state/v1` | 固定 |
| `taskId` | `task_<12hex>` | 由 open 事件派生 |
| `projection` | `task-state/1` | 投影版本 |
| `snapshot` | `{sourceSnapshotHash, graphRoot, cursor}` | `cursor` 为最近事件 id |
| `lifecycle` | `{state, lastEvent, checkpointId, actor}` | `state ∈ created/running/checkpointed/blocked/completed/abandoned`；`checkpointId` 为 `ckpt_<16hex>` 或 `null` |
| `goal` | `{text, anchor}` | 非空 |
| `acceptance[]` | `{id, text, status, anchor, evidence[]}` | `status ∈ open/done/blocked` |
| `obligations[]` | `{id, kind, pinned, status, text, anchor}` | `kind ∈ hard/decision/soft`；`status ∈ active/satisfied/gap`；`pinned` 布尔 |
| `plan.nodes[]` | `{id, text, deps[], status, anchor}` | `status ∈ todo/doing/done/blocked`；`deps` 引用同计划节点 |
| `decisions[]` | `{id, status, text, anchor, affects[]}` | `status ∈ proposed/accepted/superseded` |
| `openQuestions[]` | `{id, blocking, text, anchor}` | `blocking` 布尔 |
| `attempts[]` | `{id, outcome, text, reason, anchor}` | `outcome ∈ failed/rejected/passed` |
| `artifacts[]` | `{path, sha256, anchor}` | `sha256` 为 `sha256:` |
| `filesInPlay[]` | `{path, change, anchor}` | `change ∈ added/modified/deleted` |
| `nextActions[]` | `{id, text, anchor}` | 非空 |
| `causal` | `{openEvent, lastCheckpoint, resumeOf, frames[], leases[]}` | `openEvent` 为 `evt_`；后两者为 `null` 或对应格式 |
| `gaps[]` | `{id, kind, text, accepted, acceptReason?, anchor}` | `kind ∈ missing-evidence/unanchored/accepted-omission`；`accepted=true` 须有 `acceptReason` |
| `budget` | `{pinnedTokens, frameTokens, cost}` | 前两者非负整数；`cost` 整数或 `null` |

## 3. 规则

- 所有条目（除 `plan.nodes[].deps`、`decisions[].affects` 等引用数组）必须带非空 `anchor`，且锚点前缀属于允许集合；缺失/非法 → `UNANCHORED` / `BAD_ANCHOR`。
- `plan.nodes[].deps` 只能引用 `plan.nodes[].id`；悬空 → `DANGLING_DEP`。
- `lifecycle.state` 与 `causal.lastCheckpoint` 自洽：`checkpointed` 必有 `checkpointId`；`created` 不得有 `checkpointId`。
- 状态机：`created → running ⇄ checkpointed`；`running → blocked ⇄ running`；`checkpointed → completed | abandoned`。仅显式事件触发迁移；checkpoint 不改写事实。
- `taskId` 与 `causal.openEvent` 必须一致（由派生器检查）；本契约校验形状与引用。
- 无墙钟、无随机；同一快照 + 同一任务过滤 → 字节确定。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `MISSING_FIELD` / `FIELD_TYPE` / `UNKNOWN_STATE` / `UNANCHORED` / `BAD_ANCHOR` / `DANGLING_DEP` / `ACCEPT_REASON_MISSING` / `CHECKPOINT_FORMAT` / `LIFECYCLE_MISMATCH`。
