# Layout Plan v1（`layout-plan/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `layout-plan` 段；实现：M1 `shared/context-layout.js`。

## 1. 定义

布局计划是 `(pages, obligations, profile, budget) → layout-plan/v1` 的确定性纯函数产物。它**只改顺序与缓存属性**：不新增/删除义务、不改覆盖集合、不解除窗口约束；硬约束超限返回 `REFUSE` 而不是截断。`--layout` 为 opt-in，默认 `pack` 路径不经过布局。

## 2. 字段白名单

`schema`、`layoutVersion`、`planId`、`capsuleRef`、`obligations[]`、`modelProfile`、`budget`、`prefix`、`segments[]`、`dropped[]`、`metrics`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `layout-plan/v1` | 固定 |
| `layoutVersion` | `1` | 评分权重/槽位规则改动即 bump |
| `planId` | `sha256:` | `sha256(canonicalJson(plan 去掉 planId))` |
| `capsuleRef` | `sha256:` | 可选；输入页集合的摘要 |
| `obligations[]` | `ob_...[]` | 布局前后义务集合相等；必须等于所有 segment `obligationIds` 的并集 |
| `modelProfile` | 字符串 | 档案 id |
| `budget` | `{total, reservedOutput, used}` | 正整数/非负整数；`used = Σ segments[].tokens` |
| `prefix` | `{cacheableTokens, breakpoints[], hash}` | 见 §3 |
| `segments[]` | `{slot, cache, stability, tokens, sources[], contentRef, obligationIds[], why[], positionRisk}` | 见 §3 |
| `dropped[]` | `{ref, reason, recoverable}` | `reason ∈ budget/policy/superseded/stale` |
| `metrics` | `{pinnedPresence, stablePrefixRatio, positionRisk, estCacheHitTokens, estCostMult, layoutDeterminism}` | 全部整数千分比/整数；`pinnedPresence` 恒 `1000` |

## 3. 槽位、顺序与不变量

默认槽位顺序（缺失槽位可省略，但相对顺序不可变）：
`stable_prefix → pinned_head → evidence_body → gaps_omissions → pinned_tail → dynamic_tail → footer`。

- `slot` 必须属于上述七个；每个槽位最多一个 segment。
- `cache ∈ cacheable/dynamic`；`stability ∈ stable/session-stable/semi-stable/dynamic`。
- `pinned_head` 必须存在且包含全部硬约束对应的 `obligationIds`；`pinned_head` 永不进入 `dropped[]`。
- `gaps_omissions` 若存在，必须包含所有 gap/omission/conflict 的 `obligationIds`；`footer` 固定小段。
- 缓存断点放在 `pinned_head` 之后与 `pinned_tail` 之后：`breakpoints ⊆ {bp:after-pinned_head, bp:after-pinned_tail}`；有 `pinned_tail` 时才可出现第二个。
- `prefix.cacheableTokens` = 从 `stable_prefix` 到 `pinned_tail`（若无 `pinned_tail` 则到 `gaps_omissions`）所有 `cacheable` segment 的 token 之和。
- `prefix.hash = "sha256:" + sha256(canonicalJson(segments 的 slot/tokens/contentRef 列表))`。
- `metrics.pinnedPresence = 1000`；`layoutDeterminism = true`；`stablePrefixRatio = floor(prefix.cacheableTokens × 1000 / budget.used)`（`used=0` 时为 0）。
- `budget.used ≤ budget.total`；`budget.reservedOutput ≥ 0`。
- 无时钟、无随机、无 locale；同输入（含打乱页顺序）同 `planId`。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `BAD_HASH` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_RANGE` / `UNKNOWN_SLOT` / `SLOT_ORDER` / `DUPLICATE_SLOT` / `OBLIGATION_MISMATCH` / `PINNED_PRESENCE` / `PLAN_ID_MISMATCH` / `PREFIX_MISMATCH` / `BUDGET_MISMATCH` / `UNKNOWN_CACHE` / `UNKNOWN_STABILITY` / `DROP_REASON`。
