# Belief v1（`belief/v1`）

> 状态：已并入 3.9.7（原 3.10 M0）。黄金样本：`tests/fixtures/contracts/belief.samples.json`；实现：`shared/belief.js`。

## 1. 定义

`belief/v1` 是证据传播的**只读派生结果**：在图上沿 `supports` / `refutes` 边迭代，按强度格
`inferred < weak < strong < verified` 计算每条 Claim 的派生状态与最强路径证据。

实现：`shared/belief.js`。CLI：`graph belief [--max-independent N]`；Yuan：`audit --conflicts`。

## 2. 规则

- **只沿 `supports` / `refutes` 边传播**，其它边类型不参与。
- 路径强度取**瓶颈**（路径上最弱一环）；多条路径取最强，但独立支持只统计**中间节点互不重叠**的路径（默认上限 3）。
- 反驳强度 ≥ 支持强度时派生为 `disputed`；较弱反驳只记录 `disputedNote`，不推翻原判定。
- **只读**：派生结果永不回写原图的 `status` / `evidenceStrength`（见 `docs/INVARIANTS.md` INV-4）。
- 输出带证书：`rounds`、`converged`、`capped`、`perRound`，任何截断都显式可见。

## 3. 字段白名单

顶层：`schema`、`derived`（恒 `true`）、`derivedBy`（恒 `belief/v1`）、`readOnly`（恒 `true`）、
`rounds`、`converged`、`capped`、`perRound`、`maxIndependent`、`counts`、`claims`。

`claims[]`：`id`、`label`、`declaredStatus`、`declaredStrength`、`derived`、`derivedBy`、
`derivedStatus`、`bestPathStrength`、`independentSupportCount`、`bestRefuteStrength`、
`disputedNote`、`trace`。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `DERIVED` / `READ_ONLY_VIOLATION` / `CERTIFICATE` /
`PER_ROUND` / `CLAIMS` / `CLAIM_DERIVED` / `TRACE` / `INDEPENDENT`。

## 5. 分域传播（Yuan）

每个口袋独立计算 belief。跨口袋显式边只注记「存在连接」，**不得**改变任一口袋内的支持/反驳强度。