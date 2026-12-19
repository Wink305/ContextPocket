# Test Select v1（`test-select/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `test-select` 段；实现：M4 `shared/test-select.js`。

## 1. 定义

`graph test-select --diff <base>` 的输出：根据改动路径与已摄入的 `verifies` 覆盖，保守地给出应该运行的测试集合。它**永不承诺"会通过"**：`reason` 与所有字符串字段只描述"应该跑"；任何文本字段不得出现 `will pass` / `会通过` / `一定通过` 等承诺。

## 2. 字段白名单

`schema`、`base`、`head`、`snapshot`、`mustRun[]`、`unknownCoverage[]`、`skipped[]`、`truncated`、`fallback`、`confidence`、`reason`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `test-select/v1` | 固定 |
| `base` / `head` | 非空字符串 | Git 基线 / 工作树 |
| `snapshot` | `{sourceSnapshotHash, graphRoot}` | `sha256:` |
| `mustRun[]` | `{testId, label, reason, via[]}` | 按 `label` 归并；`testId` 唯一 |
| `unknownCoverage[]` | `{file, reason}` | 安全 posix 路径 |
| `skipped[]` | `{testId, label, reason}` | 与 `mustRun` 不重叠 |
| `truncated` | 布尔 | 闭包被 `maxHops` 截断时为 `true`，边界节点全部入 `mustRun` |
| `fallback` | `null` / `run-all` | 无 git / 浅克隆缺 base 时 `run-all` |
| `confidence` | `high / medium / low` | 仅由覆盖完整度/截断/stale 计算；`high` 仍需跑 |
| `reason` | 非空字符串 | 解释性摘要，不含通过承诺 |

## 3. 保守规则

- `mustRun` / `skipped` 的 `testId` 均须为 `test:...` 形态且互不重复。
- `fallback = run-all` 时 `confidence` 必须为 `low`；`truncated = true` 时 `confidence` 不得为 `high`。
- `unknownCoverage[].file` 为安全 posix 路径；无已摄入 `verifies` 或覆盖来自 `stale` 结果的文件必须进入 `unknownCoverage`。
- 重命名按 `--no-renames` 表现为 D+A（保守）；删除路径进入 `unknownCoverage`。
- 符号参与推理、闭包截断、stale 覆盖、删除/重命名 → 相关测试保守归入 `mustRun`。
- 任何字符串字段不得包含通过承诺（校验器递归扫描全部字符串）。
- 未知字段直接拒绝。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_PATH` / `BAD_TEST_ID` / `DUPLICATE_TEST` / `UNKNOWN_CONFIDENCE` / `BAD_FALLBACK` / `PASS_PROMISE` / `BAD_CONFIDENCE`。
