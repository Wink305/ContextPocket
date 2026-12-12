# Relation Source / Ledger v1（`relation-source/v1` · `relation-ledger/v1`）

> 状态：3.9 M0 草案。规划依据 `docs/PLAN-3.9.md` §7、§8.2–§8.5。
> 黄金样本：`tests/fixtures/contracts/relation.samples.json`。**本文不含实现。**

## 1. 真相源与派生账本必须分开

| 对象 | 位置 | 是否真相源 | 可删 |
|---|---|---|---|
| `relation-source/v1` | Markdown（`knowledge/relations.md` 与口袋内显式关系） | **是** | 否 |
| `relation-ledger/v1` | `.contextpocket/relation-ledger.json` | 否 | **可删，重建** |

账本只做投影与生命周期视图。删掉账本不得丢失任何关系——关系只存在于 Markdown。
反过来，账本里出现 Markdown 里没有的关系，就是缺陷，不是特性。

## 2. 关系类型与 `basis` 必须分离

类型回答「是什么关系」，`basis` 回答「凭什么这么说」。两者不可互相替代：

| 关系类型 | 含义 |
|---|---|
| `documents` | A 记录/说明 B |
| `tests` | A 是 B 的测试。**声明不等于通过**，通过与否是另一个字段 |
| `configures` | A 配置 B |
| `generated-from` | A 由 B 生成 |
| `depends-on` | A 依赖 B |
| `affects` | A 影响 B |
| `owns` | A 拥有 B |

| `basis` | 最低依据 | 强度 |
|---|---|---|
| `explicit` | 用户确认 / 已批准 ChangeSet | 可用于证据推理 |
| `structural` | 路径、导入、配置等确定性事实 | 可用于证据推理，需标注来源 |
| `lexical` | 同标签、同文件名等候选信号 | **不得**用于证据推理 |
| `semantic` | 相似度、文本重合 | **不得**用于证据推理，**不得**自动成为事实 |

硬规则：`lexical` / `semantic` 只能产生候选（`proposed`），永远不能直接变成 `confirmed`。
「相似度、文本重合、目录相邻都不能自动成为事实或自动重绑」（`HANDOFF-PROMPT-3.9.md` §7）。

## 3. 生命周期

| 状态 | 含义 | 允许的迁移 |
|---|---|---|
| `proposed` | 候选，等审批 | → `confirmed` / 撤销 |
| `confirmed` | 已确认 | → `stale` / `retracted` |
| `stale` | 端点失效 | → `confirmed`（**显式重绑后**）/ `retracted` |
| `retracted` | 已撤回 | 终态 |

`stale` **禁止**自动重绑：端点消失后不得「寻找最相似的新节点并自动接上」。
重绑必须是显式动作，带审批与记录（`docs/PLAN-3.9.md` §8.4 Pin Policy）。

## 4. 稳定端点

关系两端用**稳定端点**标识，不是 T 编号、不是路径字符串：

- 单口袋内：稳定事件身份（`eventId`）或内容哈希；
- 跨口袋：`pocket` + 稳定身份，`pocket` 用注册名；
- 路径变化不改变端点身份；内容变化才改变。

## 5. 字段骨架

```json
{
  "schema": "relation-source/v1",
  "from": { "pocket": "api", "kind": "event", "id": "evt_..." },
  "to":   { "pocket": "web", "kind": "file",  "id": "file:src/a.js" },
  "type": "depends-on",
  "basis": "structural",
  "status": "confirmed",
  "evidence": [ { "anchor": {} } ],
  "approvedBy": "changeset:...",
  "validFrom": "2026-12-01",
  "supersedes": null
}
```

账本条目额外带 `ledgerVersion`、`sourceDigest`（它所投影的那份 Markdown 的哈希）
与 `derivedAt`。三者任一变化，账本整体重建，不做局部修补。
