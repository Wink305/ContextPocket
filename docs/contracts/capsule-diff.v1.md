# Capsule Diff v1（`capsule-diff/v1`）与 why-included（`why-included/v1`）

> 状态：已并入 3.9.7（原 3.10 M0）。黄金样本：`tests/fixtures/contracts/capsule-diff.samples.json`；实现：`shared/capsule-diff.js`。

## 1. 定义

把「Overlay 改了图」升级成「对这次任务上下文有什么影响」。对比同一任务在基线快照与
「基线快照 + Overlay」上的两个 `context-capsule/v1`，全程只读、零写盘。

实现：`shared/capsule-diff.js`。CLI/MCP：`scenario --task "..." --mutate <overlay.json>`。

## 2. 字段

顶层（白名单）：`schema`、`task`、`base`、`candidate`、`added`、`removed`、`changed`、
`constraintChanges`、`coverageDelta`、`costDelta`、`gapDelta`、`causedBy`、`unexplained`、`partial`。

- `added` / `removed` / `changed`：覆盖六个区块（`hardConstraints`、`directEvidence`、`decisions`、
  `testsAndFiles`、`conflicts`、`gaps`）。
- `constraintChanges`：`added` / `removed` / `changed` 数组 + `hidden`（被候选丢掉的基线硬约束**数量**）。
  `hidden` 必须等于 `removed.length`；硬约束变化**禁止静默隐藏**，校验不通过报 `HIDDEN_CONSTRAINT_UNLISTED`。
- `coverageDelta`：`complete.before/after`、各区块数量、`planCounters`、`omissions`。
- `costDelta`：**同一成本模型才相减**；模型不同返回 `comparable:false` 并如实拒绝比较。
- `gapDelta`：缺口新增/移除数量与总数变化。
- `causedBy`：能对上的变化归因到 `{op, target, field, effect, items}`；对不上的进 `unexplained`，不编故事。
- `partial`：任一 Capsule 存在 `omissions` 时为 `true`。

## 3. why-included（`why-included/v1`）

`explainIncluded(capsule, query)` 回答「这条来源为何进入 Capsule」：
`{schema, query, total, matches:[{block, text, reason, anchor, cost}], rule}`。
只做子串/锚点文件匹配，不产生新结论。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_FIELD_VALUE` /
`HIDDEN_CONSTRAINT_UNLISTED` / `PARTIAL_MISMATCH`。