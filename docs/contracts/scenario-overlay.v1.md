# Scenario Overlay v1（`scenario-overlay/v1`）

> 状态：已并入 3.9.7（原 3.10 M0）。黄金样本：`tests/fixtures/contracts/scenario-overlay.samples.json`；实现：`shared/scenario-overlay.js`。

## 1. 定义

`Overlay = 基线图 + 有序变异集`。纯函数、不可变、hypothetical：不复制 Pocket、不写盘、不创建临时目录，
不把 Hypothesis / Impact 节点并入真实图。

实现：`shared/scenario-overlay.js`。CLI/MCP：`scenario --task "..." --mutate <overlay.json>`。

## 2. 六个算子（闭集）

| 算子 | 必填字段 | 说明 |
|---|---|---|
| `addNode` | `node.id`、`node.type` | Hypothesis / Impact 强制 `status=hypothetical` |
| `removeNode` | `id` | 不存在时 no-op；删除节点同时删除其关联边 |
| `addEdge` | `edge.from`、`edge.to`、`edge.type` | 端点必须在 overlay 图中存在，否则 `DANGLING_EDGE` |
| `removeEdge` | `from`、`to`（可选 `type`） | 省略 `type` 删除该两端点间所有边 |
| `setField` | `id`、`field`、`value` | `field` 只允许 `status` / `evidenceStrength` / `validTo` / `scope` |
| `retractClaim` | `id` | 目标必须是 Claim，否则 `NOT_CLAIM`；状态置 `retracted` |

## 3. 代数性质（锁死）

- `apply(base, overlay)` 不修改 `base`、幂等；
- `compose(a, b)` 顺序合并，同目标冲突**后者胜**并写入 `conflicts`，满足结合律；
- `diff(a, b)` 生成使 `apply(a, diff) == b` 的变异集；白名单外的差异拒绝表达（`DIFF_UNREPRESENTABLE`）。

## 4. 字段白名单

顶层：`schema`（`scenario-overlay/v1`）、可选 `id`、`hypothetical`（恒 `true`）、`mutations`、可选 `conflicts`。
`mutations[]` 只含上表算子与其必填字段；额外字段在 `validateOverlay` 中稳定报码。

## 5. 错误码

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `MISSING_FIELD` / `UNKNOWN_OPERATOR` /
`FIELD_NOT_ALLOWED` / `BAD_FIELD_VALUE` / `DANGLING_EDGE` / `TARGET_MISSING` / `NOT_CLAIM` /
`DIFF_UNREPRESENTABLE`。