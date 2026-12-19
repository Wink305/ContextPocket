# Proof Selection v1（`proof-selection/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `proof-selection` 段；实现：M5 `shared/proof-select.js`。

## 1. 定义

`proof-selection/v1` 记录证明包的最小充分子图选择过程：从 `roots` 出发取 belief 最强支持路径 + 反驳 + 约束/决策，做闭包（节点 + 全部出边 + 两端闭合），再按 id 确定性删除式最小化（删除后 verdict 不变才删），超预算只裁非 pinned 叶并记 `trimmed`。同一输入必须得到同一 `result`。

## 2. 字段白名单

`schema`、`policy`、`roots[]`、`queryDigest`、`maxHops`、`closure`、`minimized`、`trimmed[]`、`result`、`budget`、`deterministic`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `proof-selection/v1` | 固定 |
| `policy` | `minimal-sufficient-subgraph/v1` | 固定 |
| `roots[]` | 非空字符串数组 | 稳定身份（`claim:...` / `file:...` / `event:...`） |
| `queryDigest` | `sha256:` | 查询摘要 |
| `maxHops` | 非负整数 | 闭包跳数上限 |
| `closure` | `{nodes[], edges[]}` | 最小化前的闭包；`edges` 为 `{from, to, type}` |
| `minimized` | `{removed[], verdictUnchanged:true}` | 删除式最小化；`removed` 节点不在 `result.nodes` |
| `trimmed[]` | `{nodeId, reason}` | `reason ∈ budget`；超预算只裁非 pinned 叶 |
| `result` | `{nodes[], edges[]}` | 排序、唯一、两端闭合的最终子图 |
| `budget` | `{maxNodes, maxEdges, usedNodes, usedEdges}` | `used ≤ max`；`used` 等于 `result` 计数 |
| `deterministic` | `true` | 必须为真 |

## 3. 规则

- `result.nodes` 按码点升序且唯一；`result.edges` 按 `(from,to,type)` 升序且唯一。
- `result.edges` 两端必须在 `result.nodes` 中；`closure.edges` 两端在 `closure.nodes` 中。
- `minimized.removed` 中的节点不得出现在 `result.nodes`；`trimmed[].nodeId` 不得出现在 `result.nodes`。
- `result.nodes.length ≤ budget.maxNodes`；`result.edges.length ≤ budget.maxEdges`；`usedNodes = result.nodes.length`；`usedEdges = result.edges.length`。
- 确定性删除式最小化：按 id 排序依次尝试删除，只有 verdict 不变才删；同输入同 `result`（由 M5 测试锁）。
- 未知字段直接拒绝。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_POLICY` / `BAD_HASH` / `DUPLICATE_NODE` / `NODE_ORDER` / `EDGE_ORDER` / `EDGE_DANGLING` / `BUDGET_EXCEEDED` / `REMOVED_PRESENT` / `NOT_DETERMINISTIC` / `BAD_BUDGET` / `TRIMMED_PRESENT`。
