# Invariant Check v1（`invariant-check/v1`）与 Why Not v1（`why-not/v1`）

> 状态：已并入 3.9.7（原 3.10 M0）。黄金样本：`tests/fixtures/contracts/invariant-check.samples.json`、`why-not.samples.json`；
> 实现：`shared/invariant-check.js`。

## 1. 定义

`invariant-check/v1`：对图上有界求值一阶不变量公式（`forall` / `exists` / `not` / `and` / `or` /
`implies` + 原子谓词 `property` / `truthy` / `derivedStatus` / `hasEdge`），超出预算时输出
`partial:true` 与 `covered`；预算默认 `maxDepth=3`、`maxNodes=5000`。只读。

`why-not/v1`：给定 Claim 与目标派生判定，回答「最小移除哪组证据能翻转成目标判定」。
最小移除集不含目标 Claim 节点；当前判定已不等于目标时 `flipped:false` 并给出 `blockedBy`。

实现：`shared/invariant-check.js`。CLI：`graph check [--file <invariants.json>] [--core] [--max-nodes N]`、`graph why-not <claim> <targetVerdict>`。
内置不变量见 `docs/INVARIANTS.md`。

## 2. `invariant-check/v1` 字段白名单

可选外层 `ok`、`schema`、`maxDepth`、`maxNodes`、`domainSize`、`totalNodes`、`partial`、
`covered{invariantsChecked,invariantsTotal}`、`satisfied`、`violated`、`results[]`、`readOnly`（恒 `true`）。

`results[]`：`{id, holds}`；违例项附 `counterexample` 与可选 `core{nodes,edges}`。
`violated` 必须等于 `results` 中 `holds === false` 的 id 集合（校验不通过报 `VIOLATION_MISMATCH`）。

## 3. `why-not/v1` 字段白名单

可选 `ok`、`schema`、`claim{id,label}`、`targetVerdict`、`currentVerdict`、`readOnly`（恒 `true`）、
`flipped`、`minimalRemoval{nodes,edges}`、`afterVerdict`、可选 `attempts`、`reason`、`blockedBy`、`note`。

`flipped:true` 必须带非空 `minimalRemoval`（否则 `FLIPPED_WITHOUT_REMOVAL`）。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `READ_ONLY_VIOLATION` / `FIELD_TYPE` / `MISSING_FIELD` /
`VIOLATION_MISMATCH` / `FLIPPED_WITHOUT_REMOVAL`；公式错误另见 `validateInvariant`（递归/聚合/跨不变量引用被拒绝）。