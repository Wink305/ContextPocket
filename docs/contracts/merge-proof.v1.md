# Merge Proof v1（`merge-proof/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `merge-proof` 段；实现：M3 `shared/merge-kernel.js`。

## 1. 定义

合并证明证明的是**"结果按公开规则由这些输入得出"**，不证明"输入完整"。验证方式是**重放**：相同输入 + 相同内核版本重算 `outputDigest` 与 `ruleTrace`。扣留靠 `frontier` / 分片收据对账暴露：每个写者可核对自己的 `(writerId, seq)` 是否被账本覆盖。

## 2. 字段白名单

`schema`、`proofDigest`、`kernelVersion`、`baseDigest`、`opsDigest`、`eventIds[]`、`ruleTrace[]`、`outputDigest`、`prevLedgerHash`、`verification`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `merge-proof/v1` | 固定 |
| `proofDigest` | `sha256:` | `sha256(canonicalJson(proof 去掉 proofDigest))` |
| `kernelVersion` | `merge-kernel/1` | 必须等于计划内核版本 |
| `baseDigest` | `sha256:` | `canonical(base)` 摘要 |
| `opsDigest` | `sha256:` | 输入事件集合 Merkle 摘要（按 `eventId` 排序） |
| `eventIds[]` | `evt_...[]` | 唯一、按码点升序；与输入事件集合一致 |
| `ruleTrace[]` | `{rule, target, witnessIds[]}` | `rule` 为公开规则名；`target` 非空；非单调规则必须带非空 `witnessIds` |
| `outputDigest` | `sha256:` | 输出状态（单调增量 + resolved + 待追加）的规范摘要 |
| `prevLedgerHash` | `sha256:` 或 `null` | `merge-ledger.jsonl` 前一条哈希；首条为 `null` |
| `verification` | `{method:"replay", ok:boolean}` | 可选；M3 写入 |

## 3. 规则

- `eventIds` 严格升序且唯一；每个必须是 `evt_<24hex>`。
- `proofDigest` 自洽（按 §2 公式）。
- `ruleTrace[].witnessIds` 必须属于 `eventIds`；`rule` 属于公开规则集合：`monotone-join`、`causal-max`、`conflict-detect`、`retract-wins`、`stale-base-ok`、`stale-overlap`、`writer-fork`、`causal-anomaly`、`pending-late-predecessor`、`projection-union`。
- 重放验证：`kernelVersion` 已知时，相同 `(base, ops)` 重算 `outputDigest` 与 `ruleTrace` 必须逐字节一致；不一致 → `REPLAY_MISMATCH`（M3 实现）。
- `prevLedgerHash` 非空时必须为 `sha256:`；链式哈希：`hash = sha256(prevHash + "\n" + canonicalJson(entry))`，genesis 为 `"0".repeat(64)`（账本条目另定）。
- 不证明输入完整性；不得把 `merge-proof/v1` 当作"没有遗漏"的证明。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_HASH` / `MISSING_FIELD` / `FIELD_TYPE` / `EVENT_ORDER` / `DUPLICATE_EVENT` / `BAD_EVENT_ID` / `BAD_RULE` / `WITNESS_MISSING` / `PROOF_ID_MISMATCH` / `REPLAY_MISMATCH`。
