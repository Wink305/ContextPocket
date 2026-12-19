# Model Profile v1（`model-profile/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `model-profile` 段；实现：M1 `shared/model-profile.js`。

## 1. 定义

模型档案是**用户配置数据**，不是代码分支：窗口、token 估算、缓存语义、布局参数全部在这里，仓库不硬编码任何厂商标识。档案**只进入 P7–P9**（budget / layout / prove），不进入 lower/resolve/link/cover，因此不改变 `covered must` 集合（F1）。未知 profile 报 `PROFILE_INVALID`，不静默回退。

## 2. 字段白名单

`schema`、`id`、`contextTokens`、`effectiveTokens`、`safetyRatio`、`costModel`、`supportsTools`、`supportsAnchors`、`jsonOnly`、`prefersCompact`、`cache`、`layout`、`tokenizer`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `model-profile/v1` | 固定 |
| `id` | 非空字符串 | 档案标识，不含厂商标识要求 |
| `contextTokens` | 正整数 | 窗口上限 |
| `effectiveTokens` | 正整数 | 实际可用输入预算，`≤ contextTokens` 且 `≤ floor(contextTokens × safetyRatio / 1000)` |
| `safetyRatio` | 整数 `0..1000` | 千分比（`900` = 0.9），禁浮点 |
| `costModel` | `codepoint-v1` | 与 `shared/budget.js` 同一成本口径 |
| `supportsTools` / `supportsAnchors` / `jsonOnly` / `prefersCompact` | 布尔 | 能力/偏好声明 |
| `tokenizer` | `{kind, bytesPerTokenPermille}` | `kind` 恒 `estimate`；千分比正整数 |
| `cache` | `{mode, minPrefixTokens, blockTokens, ttlSeconds, writeMultPermille, hitMultPermille, breakpoints}` | `mode ∈ none/prefix/block`；`blockTokens ≥ 1`；`writeMultPermille ≥ 1000`；`hitMultPermille ≥ 0`；`breakpoints ≥ 0` |
| `layout` | `{stablePrefix, bookend, maxRepeat, tailRepeatMaxRatioPermille, riskWeights{hard,evidence,gaps}}` | `maxRepeat ≤ 2`；`tailRepeatMaxRatioPermille ≤ 150`（≤15%）；`riskWeights` 为正整数 |

## 3. 规则

- 千分比/整数是唯一数值形式：`canonicalization` 禁止浮点，跨平台字节一致。
- `cache.mode = none` 时布局自动降级为纯位置策略，缓存估算置零；不得把某家缓存当成收益前提。
- 书挡（`layout.bookend`）默认 `false`；只有真实 A/B 通过后才允许在档案中开启。
- 未知字段直接拒绝。
- 档案变化只使 P7–P9 缓存失效；不得影响 `lower/resolve/link/cover` 的结果。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `MISSING_FIELD` / `BAD_TYPE` / `BAD_RANGE` / `EFFECTIVE_TOKENS_EXCEEDED` / `UNKNOWN_CACHE_MODE` / `TAIL_RATIO_EXCEEDED` / `UNKNOWN_COST_MODEL` / `UNKNOWN_TOKENIZER`。
