# Context Capsule v1（`context-capsule/v1`）

> 状态：3.9 M0 草案。规划依据 `docs/PLAN-3.9.md` §5.3–§5.8。
> 黄金样本：`tests/fixtures/contracts/capsule.samples.json`。**本文不含实现。**

## 1. 定义

Capsule 是**一次任务**的有预算、可解释上下文。它不是新的事实来源：删掉可以重建，
重建结果由「同一快照 + 同一查询 + 同一预算」唯一确定。

与既有 `pack` 的关系：`pack` 是既有能力，**默认行为不变**（M2 退出条件之一）；
Capsule 是显式启用的新输出。

## 2. 六个必备区块

| 区块 | 内容 | 缺失时 |
|---|---|---|
| `hardConstraints` | 不可省略的约束（需求、禁止项、安全门禁） | 拒绝生成，报 `MISSING_HARD_CONSTRAINT` |
| `directEvidence` | 直接证据，每条带 Source Anchor 与入选原因 | 允许为空，但必须在 `omissions` 说明 |
| `decisions` | 已批准决策及其取代关系 | 允许为空 |
| `testsAndFiles` | 相关测试与文件，标 `basis` | 允许为空 |
| `conflicts` | 相互矛盾的证据，成对给出 | 允许为空 |
| `gaps` | 已知缺口（要展开什么才能继续） | 允许为空，但计入 `omissions` |

## 3. 每条内容必须回答三个问题

1. **为什么选它**（`reason`：硬约束 / 直接命中 / 邻接展开 / 决策关联）；
2. **它值多少**（`cost`：字节数与估算 token）；
3. **它来自哪里**（`anchor`：`source-anchor/v1`）。

任何一条缺 `anchor` 的内容**不得进入** Capsule。这是「模型只能提议、不能自行改记忆」的
下限：没有来源的文本连被引用的资格都没有。

## 4. 预算与遗漏

- 预算按 `budget.bytes` / `budget.tokens` 双计；超预算时按 `cost` 与 `reason` 排序裁剪，
  **不得**裁剪 `hardConstraints`。
- 被裁掉的内容必须写进 `omissions[]`，带 `reason` 与 `anchor`（若可定位）。
  「省了 Token」不能靠隐藏证据换取（`HANDOFF-PROMPT-3.9.md` §7）。
- `complete` 只有在 `omissions` 为空且所有区块都覆盖时才为 `true`。

## 5. 失效

`STALE_CAPSULE`：快照、`graphRoot` 或源哈希与生成时不一致。
Capsule 是派生数据，失效后**重建**，不做增量修补。

## 6. 字段骨架

```json
{
  "schema": "context-capsule/v1",
  "snapshot": { "sourceSnapshotHash": "sha256:...", "graphRoot": "sha256:..." },
  "query": { "kind": "named", "name": "why-changed", "args": {} },
  "budget": { "bytes": 65536, "tokens": 16000 },
  "hardConstraints": [ { "text": "...", "anchor": {} } ],
  "directEvidence": [ { "text": "...", "reason": "direct-hit", "cost": { "bytes": 120 }, "anchor": {} } ],
  "decisions": [],
  "testsAndFiles": [ { "path": "src/a.js", "basis": "structural" } ],
  "conflicts": [],
  "gaps": [],
  "omissions": [ { "what": "...", "reason": "budget" } ],
  "complete": false,
  "planCounters": { "scanned": 0, "visited": 0, "materialized": 0 }
}
```
