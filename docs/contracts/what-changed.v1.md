# What Changed v1（`what-changed/v1`）

> 状态：已并入 3.9.7（原 3.10 M4）。规划依据 `docs/PLAN-3.10.md` §6（why / why-not / what-changed）；实现：`shared/capsule-diff.js`。

## 1. 定义

回答「两次 Capsule / 生命周期视图 / 契约文档为什么不同」的只读派生输出。
输入是两份 JSON 文档，输出把差异尽量归因到 PLAN §6.2 的类别；归不上的差异原样进入
`unexplained`，不编故事。不写任何文件、不改图根。

实现：`shared/capsule-diff.js` 的 `whatChanged(before, after)`（同步到 `lib/` 与 `lang/lib/`）。
CLI：`graph what-changed --before <a.json> --after <b.json> [--json]`；
MCP：`context_pocket_graph` 的 `action=what-changed`（`whatChangedBefore/After` 或 `whatChangedBeforePath/AfterPath`）。

## 2. 输入识别（`kind`）

| 条件 | `kind` | 比较方式 |
|---|---|---|
| 两份都是 `context-capsule/v1` | `capsule` | 复用 `capsule-diff/v1`：条目 added/removed/changed + 约束/覆盖/成本/缺口差异 + causedBy；条目按 `constraint-changed` / `evidence-changed` / `gap-or-budget` 归类，无法归因的保留为 `unexplained` |
| 两份都是 `memory-lifecycle/v1` | `lifecycle` | 比较 `asOf/snapshotId/graphRoot/baseline/summary`、逐 item 状态/置信/争议/建议状态、drift 增删（类别 `drift:<code `）与 `missingSources` |
| 其他 JSON 对象 | `document` | 递归字段差异；`budget` / `truncation` / `version-or-policy` / `file-change` / `constraint-changed` / `lifecycle-status` / `evidence-changed` 按路径语义归类，其余进 `unexplained` |

## 3. 字段

顶层：`schema`（`what-changed/v1`）、`kind`、`changed`（布尔）、`summary`
（`added/removed/changed/unexplained/categories`）、`changes[]`（`category/change/path/before/after`，
Capsule 条目可带 `causedBy: {op,target,field}`）、`causedBy[]`（Capsule 模式沿用 `capsule-diff/v1`）、
`unexplained[]`（`path/before/after/change/reason`）、`partial`（Capsule 任一含 omissions 时为 `true`）、
`readOnly`（恒为 `true`）。

## 4. 边界

- 归因只按已知规则；拿不准就进 `unexplained`。
- Capsule 模式的 `partial`、`causedBy` 与 `constraintChanges.hidden` 语义与 `capsule-diff/v1` 完全一致。
- 不修改任何真实 Pocket、图根或快照；不替代 `scenario --mutate` 的 `capsule-diff/v1` 输出。