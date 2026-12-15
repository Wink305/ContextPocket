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

## 6. 最低依据（3.9 M3 口径）

| 关系 | 含义 | 最低依据 |
|---|---|---|
| `documents` | 文档描述文件或模块 | 显式文档声明或明确路径绑定 |
| `tests` | 测试针对实现或结论 | 显式 Attachment / 测试声明；**不等于通过** |
| `configures` | 配置影响模块 | 显式声明或确定性配置引用 |
| `generated-from` | 产物来自源文件 | 构建声明或显式映射 |
| `depends-on` | 文件级依赖 | 可确定的静态引用或显式声明 |
| `affects` | 事件 / 结论影响文件 | 沿用图内显式依据 |
| `owns` | 模块负责某类规则或记忆 | 人工 / ADR 显式声明（只接受 `explicit`） |

- 只有 `explicit` / `structural` 可以成为 `confirmed`；`lexical` / `semantic`
  永远只能是 `proposed`（`BASIS_TOO_WEAK`）。
- `owns` 的 `basis` 低于 `explicit` 时拒绝（`BASIS_BELOW_MINIMUM`）。
- 路径共现、同名、同标签、BM25 或向量相似只能形成候选，不能直接成为上表的确认关系。
- `tests` 关系不表示测试通过；`generated-from` 不表示产物当前最新；`depends-on`
  不自动推出业务因果。
- `evidenceStrength`、`pinPolicy`、`confirmedBy` 属于投影 / 账本视图（M4），
  不写进 `relation-source/v1` 的 10 字段白名单；它们由关系类型与 `basis` 推导，
  不由关系类型自动升级。

### 6.1 Quan 单口袋派生（3.9 M3）

实现：`shared/file-relations.js`（`validateRelation` / `deriveFileRelations`），
CLI 与 MCP 共用同一份派生（`graph relations` / `context_pocket_graph` 的
`action: "relations"`）。当前自动派生的关系：

| 来源 | 关系 | basis | status |
|---|---|---|---|
| T-block Action 里列出的文件 | `affects`（event → file） | `structural` | `confirmed` |
| T-block `### Attachments` 的 `test:<path>` 声明 + 同轮 Action 文件 | `tests`（file → file） | `structural` | `confirmed` |
| 已知文件里的相对 `require` / `import` 静态引用 | `depends-on`（file → file） | `structural` | `confirmed` |
| 测试文件与实现文件同名（路径形状） | `tests`（file → file） | `lexical` | `proposed` |

`documents` / `configures` / `generated-from` / `owns` 先由契约校验接受；
显式关系源与跨口袋账本在 M4 接入，不在 M3 伪造派生规则。
