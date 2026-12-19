# Coverage Certificate v1（`coverage-certificate/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `coverage-certificate` 段；实现：M1 `shared/context-cover.js` + `shared/context-compiler.js`。

## 1. 定义

覆盖证书证明的是**语法覆盖**（syntactic coverage）：对确定性派生出的每条义务，是否有满足匹配规则与强度门槛的锚点进入本次帧，并以 Merkle 包含证明绑定到帧与快照。它**不证明语义充分、不证明答案正确**；`assumptions` 必须显式写明这一点。对外名称：**Context Certificate**（`*.ctxcert` 信封，`ctxcert/v1`）。

## 2. 字段白名单

`schema`、`certId`、`frameId`、`frameDigest`、`taskId`、`queryDigest`、`snapshot`、`ruleset`、`generator`、`obligations[]`、`coveredBy[]`、`missing[]`、`coverage`、`verdict`、`complete`、`cgl`、`verificationLevel`、`assumptions[]`、`certDigest`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `certId` | `cert_<24hex>` | `"cert_" + sha256(canonicalJson(cert 去掉 certId 与 certDigest)).slice(0,24)` |
| `frameId` / `frameDigest` | `frame_<24hex>` / `sha256:` | 绑定帧 |
| `taskId` | `task_<12hex>` | 任务身份 |
| `queryDigest` | `sha256:` | 查询摘要 |
| `snapshot` | `{sourceSnapshotHash, graphRoot, leafCount}` | 快照三元组 |
| `ruleset` | `{id, version, rulesHash}` | `rulesHash` 属于验证方信任的规则集 |
| `generator` | `{name, version}` | 不含时钟 |
| `obligations[]` | `obligation/v1[]` | 证书内嵌的完整义务集（防漏项） |
| `coveredBy[]` | `{obligationId, anchor, pageIndex, framePageHash, proof, reason}` | `proof` 为 `graph-proof/v1` 包含证明；`reason ∈ constraint-anchor/direct-hit/test-verifies/decision-linked` |
| `missing[]` | `{obligationId, reason, detail, resolvableBy[], minimalSet[], exclusionProof?}` | `reason ∈ no-evidence/omitted-budget/omitted-policy/unknown` |
| `coverage` | `{total, covered, missing, ratio{num,den}}` | 整数比，禁浮点；`den ≥ 1` |
| `verdict` | `complete / incomplete / unknown` | 由验证方重算，不轻信字段 |
| `complete` | 布尔 | `true` 仅当 `missing` 为空且 `verdict=complete` |
| `cgl` | 整数 `0..4` | 上下文保证等级；不跨口袋继承 |
| `verificationLevel` | `self-contained / snapshot-bound` | 只给证书时只能是 `self-contained` |
| `assumptions[]` | 字符串数组 | 必须包含 `syntactic coverage only; not semantic sufficiency` |
| `certDigest` | `sha256:` | 对去掉 `certDigest` 的规范 JSON 求哈希 |

`proof` 形状：`{kind:"inclusion", nodeId, leafHash, index, siblings[], leafCount}`；`leafCount` 必须等于 `snapshot.leafCount`，`index < leafCount`，`siblings.length = ceil(log2(leafCount))`（`leafCount ≤ 1` 时为 0）。

## 3. 判定优先级（STOP > ASK > GO）

| 情形 | 判定 | 码/结果 |
|---|---|---|
| 全部义务覆盖（或仅 P2 缺失） | GO | `complete`；仅 P2 缺失时 `verdict=incomplete`、`complete=false` |
| P0 缺失（任何原因） | STOP | `MISSING_HARD_CONSTRAINT`，不得裁剪红线 |
| P1 `omitted-budget` 且存在 `resolvableBy` | ASK | `BUDGET_INSUFFICIENT_FOR_REQUIRED_EVIDENCE` |
| P1 `no-evidence` / `unknown` | ASK（策略要求时 STOP） | `REQUIRED_EVIDENCE_MISSING` / `EVIDENCE_STRENGTH_INSUFFICIENT` |
| 证书/证明/帧校验失败 | STOP | `CERT_TAMPERED` / `CERT_INVALID_PROOF` / `CERT_FRAME_MISMATCH` |
| 快照或规则集变化 | STOP（重建，不修补） | `CERT_STALE` / `CERT_RULES_DRIFT` |

## 4. 独立验证七步（验证器是确定性代码，不是模型）

1. 重算 `certDigest` 与 `certId`；不符 → `CERT_TAMPERED`。
2. 校验 `ruleset.rulesHash` 属于信任规则集；不符 → `CERT_RULES_DRIFT`。
3. 重算帧摘要与 `frameId`，核对 `snapshot` 与帧一致；不符 → `CERT_FRAME_MISMATCH`。
4. 对每条 `coveredBy` 验包含证明 + `framePageHash` + `anchor.excerptHash` + 匹配规则；失败 → `CERT_INVALID_PROOF` / `CERT_ANCHOR_MISMATCH`。
5. 若提供快照与规则集，重算义务集并比对（防漏项）；只给证书时标 `verificationLevel: self-contained`，不升格。
6. 核对 `missing` 与帧的 `omissions/gaps` 一致；`unknown` 永不计入覆盖；`verdict/complete` 由验证方重算；`complete=true` 但有缺失或 unknown → `COVERAGE_OVERCLAIM`。
7. `no-evidence` 可附排除证明，但只证"该 id 不在根下"，不证"不存在其他证据"。

## 5. 上下文保证等级 CGL-0..4

| 等级 | 名称 | 机器可验条件 | 验证命令 | 不能宣称 |
|---|---|---|---|---|
| CGL-0 | 无来源注入 | 无 | — | 任何可追溯性 |
| CGL-1 | 有来源 Capsule | 每条内容有 `source-anchor/v1`，哈希校验通过 | `pack --capsule --verify-anchors` | 完整、无遗漏 |
| CGL-2 | 帧 + 暴露回执 | `frameId`/链可验；回执 `graphRoot`/包含证明可验 | `frame verify --level 2` | 任务所需证据已齐 |
| CGL-3 | 覆盖证书 | CGL-2 + 本证书独立验证通过；义务集重算一致；`coveredBy` 均有证明与页绑定；`missing` 显式；无 `unknown` 冒充 | `frame verify --level 3` | 语义充分、答案正确 |
| CGL-4 | 跨模型连续性证明 | CGL-3 + `continuity-certificate/v1` 通过；不同 profile 重编译 P0 覆盖差为 0 | `session continuity --verify --level 4` | 模型理解一致、质量不降 |

## 6. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `BAD_HASH` / `MISSING_FIELD` / `FIELD_TYPE` / `INVALID_OBLIGATION` / `DUPLICATE_OBLIGATION` / `UNKNOWN_OBLIGATION` / `COVERAGE_MISMATCH` / `RATIO_INVALID` / `COVERAGE_OVERCLAIM` / `INVALID_PROOF` / `ASSUMPTION_MISSING`。
