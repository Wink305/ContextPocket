# Test Evidence v1（`test-evidence/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `test-evidence` 段；实现：M4 `shared/test-evidence.js`。

## 1. 定义

`test-evidence/v1` 是一次测试摄入的规范化结果：解析 JUnit XML / TAP 14 / coverage JSON 后生成 `Test` 节点与边。结果字段全部放在 `provenance.result`，**不改 `NODE_FIELDS`**；`verifies` 边只来自实际摄入结果，声明（`Workflow` / `code-map.md`）不产生 `verifies`。

## 2. 字段白名单

`schema`、`runId`、`actor`、`artifactDigest`、`sourceFile`、`sourceHash`、`format`、`recordedAt`、`tests[]`、`coverage`、`verifies[]`、`warnings[]`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `test-evidence/v1` | 固定 |
| `runId` | `run_<24hex>` | 宿主生成，唯一 |
| `actor` | 非空字符串 | `human_...` / `ag_...` / `host:...` |
| `artifactDigest` | `sha256:` | 原始报告文件哈希 |
| `sourceFile` | 安全 posix 路径 | 测试源文件 |
| `sourceHash` | `sha256:` | 摄入时测试文件哈希；与当前快照不等时派生 `stale:true` |
| `format` | `junit / tap / coverage` | 报告格式 |
| `recordedAt` | ISO-8601 带时区 | 记录时间 |
| `tests[]` | `{classname, name, result, durationMs, testId}` | 见 §3 |
| `coverage` | `{files: {path: boolean}}` | 可选；只取路径→是否执行/缺失布尔集合，不当证据强度 |
| `verifies[]` | `{testId, claimId, basis}` | `basis ∈ ingested-result / explicit-ingested-binding` |
| `warnings[]` | 字符串数组 | 容错警告 |

## 3. Test 节点身份与规则

- `testId = "test:" + runId + "/" + sha256(classname + "\u0000" + name).slice(0, 16)`；`classname` 可为空串。
- `result ∈ passed / failed / error / skipped`；`durationMs` 为非负整数或 `null`。
- 同一测试多次运行是多个节点（各自 `runId`），不互相覆盖。
- `verifies` 的 `testId` 必须存在于 `tests[]`；`claimId` 非空；`basis` 只允许摄入结果或显式摄入绑定；**声明类边一律不得出现在这里**。
- `coverage.files` 的键为安全 posix 路径，值为布尔。
- 防伪造：`runId`、`artifactDigest`、`sourceHash` 必填；可选签名只证明"报告自某次摄入后未被改"，不证明"测试真的跑过"。
- 未知字段直接拒绝。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `BAD_HASH` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_PATH` / `UNKNOWN_RESULT` / `UNKNOWN_FORMAT` / `TEST_ID_MISMATCH` / `UNKNOWN_TEST` / `BAD_VERIFIES` / `BAD_COVERAGE` / `BAD_TIME`。
