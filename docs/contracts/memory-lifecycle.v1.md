# Memory Lifecycle v1（`memory-lifecycle/v1`）

> 状态：已并入 3.9.7（原 3.10 M0）。规划依据 `docs/PLAN-3.10.md`（已并入 3.9.7）。
> 黄金样本：`tests/fixtures/contracts/memory-lifecycle.samples.json`；实现：`shared/memory-lifecycle.js`。

## 1. 定义

`memory-lifecycle/v1` 是对当前 Pocket 的**只读派生视图**：描述每条记忆（Claim / Knowledge）
的生命周期状态、可解释的漂移码，以及「如果按显式基线比较」的提议状态。它从不改写 Markdown，
也不因为文件 mtime 变化而标记漂移。

实现：`shared/memory-lifecycle.js`（同步到 `lib/` 与 `lang/lib/`）。CLI：`graph drift [--as-of <time>] [--baseline <file>] [--relations <file>]`。

## 2. 漂移码（七类，闭集）

| 码 | 含义 |
|---|---|
| `time-expired` | `validTo` 已过当前 `asOf` |
| `explicitly-superseded` | 记录里被显式取代（superseded / Corrects / Supersedes 闭包） |
| `source-changed` | 来源文件哈希与记忆记录时不一致 |
| `source-missing` | 来源文件已不存在 |
| `relation-stale` | 关联关系被标 `stale` 或模拟为 `retracted`（来自显式 `--relations` 输入或 Yuan 关系账本） |
| `conflict-unresolved` | 存在未解决的冲突 |
| `capsule-evidence-revoked` | `--baseline` 传入 `context-capsule/v1` 时，该 Capsule 曾依赖的条目现在被撤回 / 反驳 / 取代 |

**mtime 永远不触发漂移**；无法解释的漂移不产出。

## 3. 字段白名单

顶层：`schema`、`asOf`（epoch day 整数）、`snapshotId`、`graphRoot`、`baseline`、`summary`、
`items`、`missingSources`、`readOnly`（恒为 `true`）。

`items[]`：`id`、`kind`、`label`、`status`、`confidence`、`disputed`、`validTo`、
`evidenceStrength`、`proposedStatus`、`drift`（上述七码子集，元素为 `{code, detail}`）、可选 `noteId`。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `READ_ONLY_VIOLATION` / `MISSING_FIELD` /
`FIELD_TYPE` / `UNKNOWN_DRIFT_CODE`。

## 5. 边界

- 只读：任何写回都不属于本契约；维护建议只能走 `maintenance-proposal/v1` → ChangeSet 审批。
- 基线比较是显式输入（`--baseline`），没有基线时不猜「变脏」。