# Maintenance Proposal v1（`maintenance-proposal/v1`）

> 状态：已并入 3.9.7（原 3.10 M0）。黄金样本：`tests/fixtures/contracts/maintenance-proposal.samples.json`；实现：`shared/task-outcome.js`。

## 1. 定义

由任务结果反馈生成的**待审批**维护建议。提案本身不写盘；只有带确定性文本编辑的动作
可经 `proposalToChangeSet` 转成 `memory-changeset/1` 预览物，再走既有
`review --changeset <file> --apply --approve <ids>` 流程。

实现：`shared/task-outcome.js`（`generateProposal` / `validateProposal` / `proposalToChangeSet`）。

## 2. 字段白名单

`id`（`mp:<16hex>`）、`approvalId`（`approval:<id>`）、`schema`、`baseSnapshotId`、`capsuleId`、
`task`、`affectedFiles`、`sources`、`actions`（非空数组）。

`actions[]`：`{id, action, target, reason, sources}`。

## 3. 动作闭集（`actions[].action`）

`distill` / `add-relation` / `mark-stale` / `mark-conflict` / `supersede` / `adjust-capsule-policy` / `keep-open`。

生成规则（来自 `task-feedback/v1`，去重且顺序确定）：
- `missingEvidence[]` → `keep-open`；
- `corrections[]` → `distill` + `supersede`；
- `relationsSupported[]` → `add-relation`；`relationsDenied[]` → `mark-conflict`；
- `staleSources[]` → `mark-stale`；
- 改动但不在 Capsule 内的文件 → `add-relation`；
- 非零退出码的测试 → `mark-conflict`；
- 未使用来源 ≥ 3 条 → `adjust-capsule-policy`；
- 无任何信号 → `keep-open`。

只有三个动作能直接映射为 K 笔记字段编辑（其余如实 `NO_DIRECT_EDIT` 跳过）：

| action | 编辑 |
|---|---|
| `mark-stale` | `Status: stale` |
| `supersede` | `Status: superseded` |
| `mark-conflict` | `Confidence: disputed` |

## 4. 基线绑定

提案携带 `baseSnapshotId`。库层 `proposalToChangeSet` 会比对当前 `snapshotIdentity`，
不一致抛 `STALE_PROPOSAL`；没有可应用动作返回 `NO_APPLICABLE_ACTIONS`。
`adjust-capsule-policy` 只生成评审项，**绝不自动调整权重或预算**。

## 5. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `MISSING_FIELD` / `FIELD_TYPE` / `ACTIONS` /
`ACTION` / `TARGET` / `REASON` / `STALE_PROPOSAL` / `NO_APPLICABLE_ACTIONS`。