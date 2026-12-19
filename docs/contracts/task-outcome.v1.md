# Task Outcome v1（`task-outcome/v1`）与 Task Feedback v1（`task-feedback/v1`）

> 状态：已并入 3.9.7（原 3.10 M0）。黄金样本：`tests/fixtures/contracts/task-outcome.samples.json`；实现：`shared/task-outcome.js`。

## 1. 定义

一次任务结束后**显式导入**的结果记录，用于生成只读反馈（`task-feedback/v1`）与维护提案。
输入只能来自用户动作或外部工具结果，**不是模型自评**；3.9.7（原 3.10）不执行命令、不跑测试。

实现：`shared/task-outcome.js`。CLI/MCP：`memory-diagnostics --outcome <outcome.json> --capsule-file <capsule.json>`。

## 2. 字段白名单（`task-outcome/v1`）

`schema`、`capsuleId`、`snapshotId`、`task`（三者必填非空）、`changedFiles`、`tests`、
`usedSources`、`missingEvidence`、`corrections`、`relationsSupported`、`relationsDenied`、
`staleSources`、`userConfirmed`（布尔）、`observedBy`。

## 3. 来源级别（真实性边界）

| `tests[].sourceKind` | 约束 | 处理 |
|---|---|---|
| `user-report` | 保留为报告 | `report-only`，不冒充工具实测 |
| `ci-artifact` | 必须带 `evidence` 文件引用 | 外部产物，真实性边界写清 |
| `tool-observed` | 必须 `observedBy: "context-packet"`（或测试项 `approvedBy`）且带 `evidence` | 否则 `OBSERVATION_UNVERIFIED` |

**「未使用」不等于「无用」**：`task-feedback/v1` 输出 `unusedSources` 同时给出 `unusedIsNotUseless: true`，
一次任务结果不能单独触发归档或降级。

## 4. 反馈与提案

`task-feedback/v1` 包含：`usedSources{declared,matched,unmatched}`、`unusedSources`、`missingEvidence`、
`corrections`、`fileDelta{changed,inCapsule,notInCapsule,predictedNotChanged}`、`tests[]`、
`relationsSupported`、`relationsDenied`。

`maintenance-proposal/v1` 见 `maintenance-proposal.v1.md`。

## 5. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `MISSING_FIELD` / `BAD_FIELD_VALUE` / `SOURCE_KIND` /
`OBSERVATION_UNVERIFIED` / `CAPSULE_REQUIRED`。