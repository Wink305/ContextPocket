# Merge Plan v1（`merge-plan/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `merge-plan` 段；实现：M3 `shared/merge-kernel.js`。

## 1. 定义

合并计划是 `merge(base, ops[], kernelVersion)` 的**纯函数输出**（预览，不落盘）：`{state, conflicts, proofs, rejects, pending}` 的计划视图。契约 D1–D5：

- **D1** 纯函数、零依赖、内核版本固定；
- **D2** 只依赖 `canonical(base)` 与事件集合，与输入顺序、重复次数无关；
- **D3** 每个输入事件恰落入 `applied | changeset | conflict | reject | pending` 之一（守恒）；
- **D4** 非单调目标出现并发不同值，`conflicts` 必非空；
- **D5** 不改写任何既有 T-block；应用由单 committer 在锁内按 CAS 完成。

## 2. 字段白名单

`schema`、`planId`、`kernelVersion`、`base`、`input`、`order[]`、`actions[]`、`conflicts[]`、`rejects[]`、`pending[]`、`conservation`、`tentative`、`assumptions[]`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `merge-plan/v1` | 固定 |
| `planId` | `plan_<16hex>` | `"plan_" + sha256(canonicalJson(plan 去掉 planId)).slice(0,16)` |
| `kernelVersion` | `merge-kernel/1` | 版本固定；升级即新内核 |
| `base` | `{snapshotDigest, frontier, seen[], resolved?}` | `snapshotDigest` 为 `sha256:`；`frontier` 为写者→seq；`seen` 为 `evt_` 数组 |
| `input` | `{eventIds[], opsDigest, eventCount}` | `eventIds` 与 `opsDigest` 绑定输入集合 |
| `order[]` | `evt_...[]` | 批内追加的 Kahn 拓扑序；零入度按 `eventId` 十六进制最小优先 |
| `actions[]` | `{eventId, action, target?, details?}` | `action ∈ append-block / changeset / conflict / coordinate` |
| `conflicts[]` | `{conflictId, kind, target, witnessEventIds[], sides[], rule, resolution}` | `kind` 见 §3；`witnessEventIds` 非空 |
| `rejects[]` | `{eventId, code, message}` | 越界/过期/非法事件 |
| `pending[]` | `{eventId, missingDeps[]}` | 晚到前驱；不写真相 |
| `conservation` | `{input, applied, changesets, conflicts, rejects, pending}` | 六项整数；`input = applied + changesets + conflicts + rejects + pending` |
| `tentative` | 布尔 | `--assume-concurrent` 时为 `true`，**不得写入真相** |
| `assumptions[]` | 字符串数组 | 显式假设，如 `assume-concurrent` |

## 3. 冲突分类

`kind` 封闭枚举：`divergent-assert`（C1）、`retract-vs-assert`（C2）、`concurrent-correction`（C3）、`knowledge-divergence`（C4）、`decision-fork`（C5）、`approval-race`（C6）、`cross-trust-domain`（C7）、`authority-breach`（C8）、`stale-overlap`（C9）、`orphan-ref`（C10）、`outcome-contradiction`（C11）、`relation-race`（C12）、`writer-fork`（A1）、`causal-anomaly`（A2）、`projection-divergence`（3.11 并行投影）。

4.0 最小实现集：C1、C2、C4、C8、C9、C11 + A1、A2；其余先按 `pending-conflict` 原样保留。

## 4. 规则

- `planId` 自洽（按 §2 公式）。
- `input.eventCount = input.eventIds.length`；`eventIds` 唯一且为 `evt_` 形态。
- 守恒：`conservation.input = input.eventCount`，且等于五项之和；`applied = actions 中 action ∈ {append-block, coordinate}` 的数量；`changesets/conflicts` 分别等于对应 action 数量；`rejects/pending` 分别等于数组长度。
- `order` 是 `actions` 中 `eventId` 的排列（每个恰好一次），且不含 `rejects`/`pending` 的事件；`order` 为空时 `actions` 不得含追加/变更/冲突/协调动作。
- 每个 `conflicts[].witnessEventIds` 必须出现在 `input.eventIds`；`sides` 至少两个；`resolution ∈ pending/auto-retract-wins/rejected/needs-human`。
- `rejects[].eventId` / `pending[].eventId` 必须出现在 `input.eventIds`，且与 `actions` 不重叠。
- 同集合输入 → 同 `planId`；不自动裁决冲突；不改写既有 T-block。

## 5. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `BAD_HASH` / `MISSING_FIELD` / `FIELD_TYPE` / `UNKNOWN_ACTION` / `UNKNOWN_CONFLICT` / `CONSERVATION_MISMATCH` / `ORDER_MISMATCH` / `PLAN_ID_MISMATCH` / `DANGLING_EVENT` / `WITNESS_MISSING` / `BAD_CONFLICT_SIDES`。
