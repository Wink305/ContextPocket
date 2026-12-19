# Agent Result v1（`agent-result/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `agent-result` 段；实现：M3 `shared/agent-merge.js`。

## 1. 定义

`agent-result/v1` 是子智能体返回给父智能体 / 合并器的**结果信封**：claims、artifacts、proposedChanges、testsRun。它是**提案**，不是真相：无锚点 claim 只能 `inferred`；测试 `passed` 不可自述，必须由宿主重新解析报告后确认。

## 2. 字段白名单

`schema`、`resultId`、`taskId`、`agentId`、`capId`、`baseSnapshotId`、`status`、`summary`、`claims[]`、`artifacts[]`、`proposedChanges[]`、`testsRun[]`、`blockedBy[]`、`notes`、`createdAt`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `agent-result/v1` | 固定 |
| `resultId` | `res_<16hex>` | 唯一结果 id |
| `taskId` / `agentId` / `capId` | 对应格式 | 与派发时一致 |
| `baseSnapshotId` | `sha256:` | 结果所基于的快照 |
| `status` | `completed / failed / blocked / partial` | 结果状态 |
| `summary` | 非空字符串 | 人类可读摘要 |
| `claims[]` | `{id?, text, anchors[], strength}` | `strength ∈ inferred/weak/strong/confirmed`；无锚点只能 `inferred` |
| `artifacts[]` | `{path, sha256?, change}` | `change ∈ added/modified/deleted`；安全路径 |
| `proposedChanges[]` | `{changeId?, target, diffHash?, summary}` | 仅提案，不改真相 |
| `testsRun[]` | `{testId, runId, reportFile, artifactDigest, sourceFile, sourceHash, claimedResult, verification, verifiedBy?, hostRunId?}` | 见 §3 |
| `blockedBy[]` | 字符串数组 | 阻塞原因/依赖 |
| `notes` | 字符串 | 可选 |
| `createdAt` | ISO-8601 带时区 | 仅记录 |

## 3. 规则

- **无锚点 claim 只能 inferred**：`anchors` 为空且 `strength !== 'inferred'` → `UNANCHORED_CLAIM`。
- **passed 不可自述**：`testsRun[]` 不允许出现 `result` 字段（只能 `claimedResult`）；出现 `result` → `SELF_REPORTED_PASS`。`claimedResult ∈ passed/failed/error/skipped`。
- `verification ∈ pending/host-verified`；`host-verified` 必须同时带 `verifiedBy`（`host:` 前缀）与 `hostRunId`（`run_<24hex>`），否则 `VERIFICATION_MISSING`。
- `reportFile` / `sourceFile` 为安全 posix 路径；`artifactDigest` / `sourceHash` 为 `sha256:`；`runId` 为 `run_<24hex>`；`testId` 为 `test:<runId>/<16hex>`。
- `proposedChanges` 只生成 ChangeSet，不直接写 `knowledge.md` / `decisions.md` / `absolute.md`；敏感目标须人类审批。
- 结果信封永不直接改写图或 Markdown；必须经 `agent merge` 与审批。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `BAD_HASH` / `MISSING_FIELD` / `FIELD_TYPE` / `UNKNOWN_STATUS` / `UNANCHORED_CLAIM` / `BAD_PATH` / `SELF_REPORTED_PASS` / `VERIFICATION_MISSING` / `BAD_TESTS_RUN`。
