# Obligation v1（`obligation/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `obligation` 段；实现：M1 `shared/context-cover.js`。

## 1. 定义

`obligation/v1` 是**需求面上的可覆盖单元**：由受信任 Markdown / 图节点确定性派生，不调用 LLM。模型提出的义务只能进入提案区并标 `unverified`，**不得进入 `obligations[]`**。

## 2. 字段白名单

`schema`（恒 `obligation/v1`）、`id`、`kind`、`priority`、`statement`、`source`、`match`、`threshold`、`status`、`dependsOn`、`proposedBy`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `id` | `ob_<16hex>` | 由 `sha256(kind + "\u0000" + source.eventId + "\u0000" + match.value)` 前 16 位派生 |
| `kind` | `redline / requirement / decision / open-question / test / change / conflict` | 与 §3 的派生来源一一对应 |
| `priority` | `P0 / P1 / P2` | P0 阻塞、P1 必需、P2 仅上下文；P0 不可被 `--accept-gap` 降级 |
| `statement` | 非空字符串 | 人类可读的义务陈述 |
| `source` | `{pocket, file, eventId?, anchor?, derivation?}` | `file` 为口袋相对 posix 路径；`derivation` 说明派生规则 |
| `match` | `{by, value}` | `by ∈ eventId/anchor/path/test-verifies/edge`；禁止关键词/向量/LLM 匹配 |
| `threshold` | `{minStrength?, minSources?, tests?}` | `minStrength ∈ confirmed/inferred/weak`；`minSources ≥ 1` |
| `status` | `pending / covered / partial / gap / debt` | 由 `cover` pass 写入；`debt` 仅 P1/P2 且须 `--accept-gap` 记录 actor+理由 |
| `dependsOn` | `ob_...[]` | 依赖未覆盖时父义务不得 `covered` |
| `proposedBy` | 字符串 | 若为 `model` / `model:*` 直接拒绝（`MODEL_OBLIGATION`） |

## 3. 确定性派生规则

| 来源 | 派生 `kind` | 默认优先级 | 规则 |
|---|---|---|---|
| `absolute.md` 红线 / `[veto]` | `redline` | P0 | 全部生效红线，全局，与任务是否相交无关 |
| `requirements.md` | `requirement` | P1（阻塞项 P0） | 仅 `open`/进行中且与任务范围相交的 `R*`；`done`/`cancelled` 不派生 |
| `decisions.md` ADR | `decision` | P1 | `accepted` 且影响变更路径或任务域；被 `supersedes` 的旧决策不派生 |
| `state.md` / `[?]` / `[failure]` | `open-question` | P0（阻塞）/ P1 | 未决问题与阻塞项 |
| Test `verifies` 边 | `test` | P1（失败测试 P0） | 仅摄入产生的 `verifies`；`unknownCoverage` 记 gap |
| 变更文件 | `change` | P1/P2 | 相对基线的每个路径 → File 节点 + 直接约束 |
| 未解决冲突 | `conflict` | P0 | `Conflict` 节点 / 成对 `refutes` |

按 `(kind, source.eventId)` 去重；确定性排序 `(priority, id)`。

## 4. 规则

- 义务只来自受信任 Markdown/图节点；`proposedBy: "model"` 或 `"model:*"` 一律拒绝。
- `match.by` 必须落在封闭枚举内；禁止语义相似度。
- `threshold.minStrength` 不得高于 `confirmed`；`minSources` 为正整数。
- `dependsOn` 中的 id 必须存在（由聚合校验器检查）。
- 无墙钟、无随机、无 locale。

## 5. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_ID` / `UNKNOWN_KIND` / `UNKNOWN_PRIORITY` / `UNKNOWN_SOURCE` / `BAD_MATCH` / `BAD_THRESHOLD` / `UNKNOWN_STATUS` / `MODEL_OBLIGATION` / `DANGLING_DEP`。
