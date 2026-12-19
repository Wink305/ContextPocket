# Conflict Node v5（`conflict-node/v5`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `conflict-node` 段；实现：M3 `shared/conflict-node.js`。

## 1. 定义

`node-graph/v5` 新增 `Conflict` 节点与 `conflicts-with` 边，作为**冲突的唯一真相表示**。`merge-conflict/v1` 只存在于 `merge-plan/v1` 预览里；`agent merge --apply --approve` 时由确定性函数 `conflictNodeFromMergeConflict(mc)` 物化为 `Conflict` 节点（`id = "conflict:" + sha256(canonicalJson(mc.key)).slice(0,16)`），并把 `mergeConflictId` 写入 `provenance`。图查询只认 `Conflict` 节点。

## 2. v5 相对 v4 的枚举变更

| 枚举 | v4 | v5 追加 |
|---|---|---|
| `NODE_TYPES` | 14 类 | `Conflict` |
| `EDGE_TYPES` | 13 类 | `conflicts-with` |
| `NODE_STATUSES` | 12 个 | `open`、`resolved`、`dismissed`、`superseded` |
| `EVIDENCE_STRENGTHS` | `strong/weak/inferred/verified` | `unknown`（格序 `unknown < inferred < weak < strong < verified`；永不支撑 GO） |

**这些枚举进入 `canonicalization` 的枚举校验路径**（`shared/graph-primitives.js` 的 `NODE_FIELD_SPEC` / `EDGE_FIELD_SPEC`），因此 v5 必须使用 `canonicalization/v3`；`canonicalization/v2` 冻结为 v4 专用，旧回执按 `(graphSchema, canonicalization)` 查冻结 profile 验证。值编码规则不变（NFC、键按 UTF-16 码元序、禁浮点、显式 null）。

## 3. 样本包装（`conflict-node/v5`）

```json
{ "schema": "conflict-node/v5",
  "node": { "id": "conflict:...", "type": "Conflict", "label": "...", "contentHash": "sha256:...",
    "source": "merge-plan:plan_...", "recordedAt": 19700, "occurredAt": null, "validFrom": null, "validTo": null,
    "scope": "pocket", "status": "open", "evidenceStrength": "weak",
    "provenance": { "kind": "divergent-edit", "sides": [
        { "ref": "claim:a", "digest": "sha256:...", "actor": "ag_...", "trustDomain": "td:..." },
        { "ref": "claim:b", "digest": "sha256:...", "actor": "ag_...", "trustDomain": "td:..." } ],
      "mergeConflictId": "mc_...", "planId": "plan_...", "rule": "divergent-edit/v1" },
    "legacyId": null },
  "edges": [ { "from": "conflict:...", "to": "claim:a", "type": "conflicts-with", "source": "merge-plan:plan_...",
    "evidenceStrength": "weak", "scope": "pocket", "recordedAt": 19700, "occurredAt": null, "span": "intra",
    "basis": "detected", "validFrom": null, "validTo": null, "provenance": { "mergeConflictId": "mc_..." } } ] }
```

节点字段与 v4 的 14 字段完全一致；边字段与 v4 的 13 字段完全一致，不新增顶层字段（否则会升 `canonicalization/v3` 的值编码，本方案只改枚举表）。

## 4. 规则

- `node.type === "Conflict"`；`node.id` 以 `conflict:` 开头；`node.status ∈ open/resolved/dismissed/superseded`。
- 派生检测的 `evidenceStrength` 只能 `weak` 或 `unknown`；不得为 `strong/verified`。
- `provenance.kind` 封闭枚举：`divergent-assert`、`divergent-edit`、`overlapping-claim`、`import-conflict`、`refutes-cross`、`knowledge-divergence`、`decision-fork`、`outcome-contradiction`、`relation-race`。
- `provenance.sides` 至少两项，每项含 `ref`、`digest`（`sha256:`）、`actor`、`trustDomain`。
- `provenance.mergeConflictId`、`planId`、`rule` 必填。
- 每条边 `type === "conflicts-with"`，`from === node.id`，`to` 必须等于某个 side 的 `ref`；`basis ∈ detected/approved`；`evidenceStrength ∈ weak/unknown`。**禁止**在两个普通节点间直接连 `conflicts-with`。
- 状态机：`open → resolved | dismissed | superseded`；`resolved` 必须带 `provenance.resolution = {by, changeId, chosenSide?, mergedText?, approvedAt}`。生命周期走 `memory-changeset/1`：预览 → 批准 → 应用，写 `review-ledger.jsonl`；LLM 只能提议不能裁决。
- 未知字段直接拒绝。

## 5. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `NOT_CONFLICT` / `UNKNOWN_STATUS` / `WEAK_REQUIRED` / `BAD_PROVENANCE` / `SIDES_REQUIRED` / `BAD_EDGE` / `EDGE_DIRECTION` / `EDGE_TARGET` / `RESOLUTION_REQUIRED` / `BAD_RESOLUTION`。
