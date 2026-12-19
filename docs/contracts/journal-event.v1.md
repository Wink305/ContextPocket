# Journal Event v1（`journal-event/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `journal-event` 段；实现：M3 `shared/agent-journal.js`。

## 1. 定义

`journal-event/v1` 是子智能体分片日志（`inbox/agents/<writerId>.md`，只追加）中的一条事件。每个写者独立分片，分片级锁分配 `seq`；事件身份是内容寻址的 `eventId`，重试字节相同即同 ID，同 ID 异内容即 `EVENT_ID_CONFLICT`。

`eventId = "evt_" + sha256(canonicalJson({writerId, seq, ctx, base, op})).slice(0, 24)`。

## 2. 字段白名单

`schema`、`eventId`、`writerId`、`seq`、`ctx`、`base`、`leaseId`、`capId`、`recordedAt`、`prevEventHash`、`op`、`eventSig`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `journal-event/v1` | 固定 |
| `eventId` | `evt_<24hex>` | 按上式内容寻址 |
| `writerId` | `ag_<12hex>` / `human` / `human_<8hex>` | 写者身份 |
| `seq` | 正整数 | 写者分片内连续，从 1 开始 |
| `ctx` | `{[writerId]: int}` | 闭合版本向量；`ctx[writerId] = seq - 1`；值为非负整数 |
| `base` | `sha256:` | 读取基线快照摘要 |
| `leaseId` | `lease_<16hex>` 或 `null` | 协调租约；不入真相 |
| `capId` | `cap_<16hex>` 或 `null` | 能力令牌 id；不入真相 |
| `recordedAt` | ISO-8601 带时区 | **只做显示、租约过期与报告**；不参与因果序、胜者或 T 号排序 |
| `prevEventHash` | `sha256:` 或 `null` | 分片链前驱哈希；首事件为 `null` |
| `op` | `memory-op/v1` | 见 `docs/contracts/memory-op.v1.md` |
| `eventSig` | `{alg:"Ed25519", keyId, sig}` 或 `null` | 可选签名；缺失即 unsigned |

## 3. 因果与分片规则

- `ctx` 满足 W1：`ctx[writerId] === seq - 1`；若 `seq = 1`，`ctx[writerId]` 必须为 0 或键不存在（按 0 处理）。
- `ctx` 值非负整数；写者键必须符合写者 id 形态。
- 事件只追加；分片内 `prevEventHash` 必须指向上一条被接受事件的 `eventId` 哈希链（M3 校验）。
- `recordedAt` 不得用于推导 `ctx`、`eventId` 或拓扑序。
- 同一 `(writerId, seq)` 出现两个不同 `eventId` 是 `writer-fork` 异常（A1），不是正常去重。
- `op` 必须是合法的 `memory-op/v1`（校验器会递归校验）。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_SEQ` / `BAD_CTX` / `BAD_HASH` / `BAD_TIME` / `EVENT_ID_MISMATCH` / `INVALID_OP` / `BAD_SIGNATURE` / `SHARD_CHAIN_FORMAT`。
