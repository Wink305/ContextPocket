# Continuity Certificate v1（`continuity-certificate/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `continuity-certificate` 段；实现：M2 `shared/continuity.js`。

## 1. 定义

续接证书只证明**引用有效续接**（citation-valid continuity check）：控制问题的答案覆盖、引用锚点存在且在本任务范围内、引用出现在本次帧的暴露账本、并绑定到具体 `frameId/checkpointId/snapshotHash/profile/model`。它**不是理解证明**；`semanticReview` 由人或模型评审单独填写，工具不并入自动 `pass`。

## 2. 字段白名单

`schema`、`certificateId`、`taskId`、`checkpointId`、`frameId`、`snapshot`、`profile`、`model`、`questions[]`、`answers[]`、`verification`、`semanticReview`、`issuedAt`、`issuer`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `continuity-certificate/v1` | 固定 |
| `certificateId` | `cert_<24hex>` | `sha256(canonicalJson(cert 去掉 certificateId))` 前 24 位 |
| `taskId` / `checkpointId` / `frameId` | 对应格式 | 绑定任务、检查点、帧 |
| `snapshot` | `{sourceSnapshotHash}` | `sha256:` |
| `profile` | `{id, contextWindow, tokenizer}` | 目标模型档案 |
| `model` | `{name, adapter, callId}` | `adapter ∈ stub/mcp/cli` |
| `questions[]` | `{id, kind, text, sourceAnchors[], expectedAnchors[], minCitations}` | `kind ∈ hard-constraint/decision/open-question/failed-attempt/next-step`；`minCitations ≥ 1` |
| `answers[]` | `{questionId, text, citedAnchors[], answerHash}` | 文本非空；`answerHash` 为 `sha256:` |
| `verification` | `{result, checks[], failures[]}` | `result ∈ pass/fail/pending`；`checks` 必含六条规则且每条 `{rule, ok}` |
| `semanticReview` | `null` 或 `{by, verdict, notes, anchor}` | 单独记录；不影响 `verification.result` |
| `issuedAt` | ISO-8601 带时区 | 仅作记录，不参与确定性派生 |
| `issuer` | 非空字符串 | 如 `tool:contextpocket` |

六条规则：`COVERAGE`、`ANCHOR_EXISTS`、`ANCHOR_IN_SCOPE`、`GROUP_COVER`、`CITATION_EXPOSED`、`HASH_BIND`。失败码：`ANCHOR_NOT_FOUND`、`ANCHOR_OUT_OF_SCOPE`、`CITATION_NOT_EXPOSED`、`CONTINUITY_FAILED`。

## 3. 规则

- 每个问题必须有且仅有一条答案（`COVERAGE`）；`answers[].questionId` 必须存在。
- 答案文本非空；`citedAnchors` 非空。
- `result = pass` 要求六条检查全部 `ok=true` 且 `failures` 为空；任一检查失败而 `result=pass` → `RESULT_MISMATCH`。
- `GROUP_COVER`：`result=pass` 时，每题的 `citedAnchors` 与 `expectedAnchors` 的交集数量必须 `≥ minCitations`。
- `ANCHOR_IN_SCOPE`：`citedAnchors` 必须出现在该题 `sourceAnchors ∪ expectedAnchors` 中（更宽的帧暴露账本校验由 `CITATION_EXPOSED` 在 M2 用帧账本完成）。
- `semanticReview` 若存在，必须是完整对象；其 `verdict` 不得写入 `verification.result`。
- `certificateId` 自洽：`"cert_" + sha256(canonicalJson(cert 去掉 certificateId)).slice(0,24)`。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `BAD_HASH` / `MISSING_FIELD` / `FIELD_TYPE` / `DUPLICATE_QUESTION` / `UNKNOWN_QUESTION` / `MISSING_ANSWER` / `CHECK_SET` / `RESULT_MISMATCH` / `GROUP_COVER_FAILED` / `CITATION_OUT_OF_SCOPE` / `SEMANTIC_REVIEW_SHAPE` / `CERT_ID_MISMATCH`。
