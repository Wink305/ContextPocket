# 3.8 Yuan 工作区图收编 · 双跑差异报告

> 状态：**提案，未切换**。按 ROADMAP §18 第 4 条，收编前必须先出双跑差异报告，
> 确认后才切换、切换后删除旧路径。本文档只做测量与对照，不改任何代码。
>
> **2026-12-07 状态更新**：本文的测量是在 `node-graph/v3` + `canonicalization/v1` 上做的。
> 之后四条 schema 决策已实现为 `node-graph/v4` / `canonicalization/v2`（`occurredAt` 为
> epoch day，边新增 `span`/`basis`，`scope` 不得取 `intra`/`cross`）。节点与边的**形状**
> 没变，v4 的新字段在候选路径上全部走缺省值（`occurredAt: null`、`span: 'intra'`、
> `basis: null`），`scope` 在 `buildNodeGraph()` 里只取 `pocket` / `file:*` / `task`，
> 从不取保留字。**但本节 38/12 与"100% 过规范化"仍是 v3/v1 口径的实测，没有在 v4/v2 上
> 重跑**；收编前必须按 v2 重测一次，并要求逐条对齐而不是只比计数。
>
> 测量方式：临时两口袋工作区（`api` / `web`），各含 2 轮 log（带 tag / WHEN / 跨口袋引用）、
> 1 条 ADR、1 条需求、1 条偏好；同一份口袋分别跑
> **现有路径** `lang/lib/workspace-graph.js` 的 `ensureWorkspaceGraph()`
> 与**候选路径** 每口袋单独 `lib/node-graph.js` 的 `buildNodeGraph()`（node-graph/v3）。
> 数字是实测值，不是估算。

## 1. 结论先说

**这不是一次改名式的替换。** 两条路径产出的是**两套不同的投影**，节点类型、边类型、
id 形态、字段集几乎完全不相交。收编可行，但需要先定 4 个 schema 决策 + 迁移 4 个消费者，
不能当成「把 `deriveLinks` 换成 `buildNodeGraph`」就完事。

一个正面结论：候选路径的节点与边**剥掉 `pocket` 字段后 100% 能过 `canonicalization/v1`**
（实测 38/38 节点、12/12 边，零 `E_CANON_*`），所以规范化层已经准备好了。

## 2. 规模与形状

| | 现有路径 | 候选（node-graph/v3） |
|---|---|---|
| 节点 | 18 | 38 |
| 边 | 11 | 12 |
| 节点类型 | `T` 4 / `ADR` 2 / `R` 2 / `file` 4 / `tag` 4 / `pref` 2 | `Evidence` 22 / `Event` 8 / `Claim` 4 / `File` 4 |
| 边类型 | `modifies` 4 / `tagged` 4 / `updated-in` 2 / `x-ref` 1 | `supports` 8 / `affects` 4 |

候选多出来的 20 个节点主要是 `Evidence`（每个源文档一个节点）与 `Claim`
（每条 ADR / 需求断言一个节点）。这是 v3 的设计意图，不是缺陷，但意味着
**工作区图的节点数会翻倍**，缓存体积与 `--expand` 的遍历成本跟着涨。

## 3. 词汇表：全部不相交

**节点类型**——现有的 6 个类型**没有一个**在 `NODE_TYPES` 里：

| 现有 | v3 里有没有 | 实际落点 |
|---|---|---|
| `T` | ✗ | `Event`（`legacyId: "T1"`） |
| `ADR` | ✗ | `Event`（`legacyId: "adr:ADR-1"`）+ `Claim` |
| `R` | ✗ | `Event`（`legacyId: "req:R1"`）+ `Claim` |
| `file` | ✗ | `File`（id 形态相同） |
| `tag` | ✗ | **没有落点**（只在 `provenance.tags` 里） |
| `pref` | ✗ | **没有落点** |

**边类型**——现有的 4 个类型**没有一个**在 `EDGE_TYPES` 里：

| 现有 | v3 里有没有 | 实际落点 |
|---|---|---|
| `modifies` | ✗ | `affects`（`provenance.legacyType = "modifies"`） |
| `tagged` | ✗ | **没有落点** |
| `updated-in` | ✗ | **没有落点** |
| `x-ref` | ✗ | **没有落点**（跨口袋边） |

另有工作区派生边 `duplicate-adr` / `duplicate-req` / `duplicate-pref` / `shared-file` /
`same-tag` / `temporal-near` 与知识边 `derived-from` / `covers` / `contradicts` /
`duplicate-of` 也都不在 `EDGE_TYPES` 里（只有 `supersedes` 恰好两边都有）。

### 3.1 这会造成功能损失，不只是字段改名

`deriveWorkspaceEdges` 的 **`same-tag` 组**和 `deriveNearEdges` 的 tag key 都建立在
`tag` 节点 + `tagged` 边之上。v3 两者都没有 → **跨口袋「同 tag」与「时间近邻」两组派生边
会直接消失**，除非给 v3 补 tag 节点/边，或者把这两组改写成读 `provenance.tags`
（但 `provenance` 是 `value` 字段，不是可索引的结构）。

`shared-file` 组依赖 `file` 节点的 `rawId`；v3 的 `File` 节点 id 形态相同（见 §5），
**这一组可以保住**。

## 4. 字段：两边各有对方没有的

**节点**

| 只在现有 | 只在候选 |
|---|---|
| `archived`、`date`、`dateFrom`、`dateTo`、`prefKey`、`prefValue`、`rawId` | `contentHash`、`evidenceStrength`、`legacyId`、`provenance`、`recordedAt`、`scope`、`source` |

- `rawId` → `legacyId`：**只在 `Event` 节点上有值**；`File` / `Claim` / `Evidence` 的
  `legacyId` 实测全是 `null`。所以「用 `legacyId` 还原旧 id」不是无条件成立的。
- `archived` → 只在 `provenance.archived` 里，不是字段。现有 `qualifyNode` 用它做
  `node.archived` 布尔，v3 里要读 provenance 才知道。
- `date` / `dateFrom` / `dateTo` → **v3 完全没有日期字段**。实测现有 18 个节点里 6 个有
  日期字符串（`'2026-11-01'` 这类）；v3 的 `recordedAt` 是整数轮次号（38 个里 10 个非 null）。
  这就是 ROADMAP §6.2「统一 epoch day」与 v3 实际把 `recordedAt` 当轮次序号用的那个冲突，
  **在收编里第一次变成硬阻塞**：工作区图的 `--as-of` 与 `deriveNearEdges` 的
  `daysBetween` 都要日期。
- `prefKey` / `prefValue` → 无落点（连 `pref` 节点都没有）。

**边**

| 只在现有 | 只在候选 |
|---|---|
| `basis`、`date`、`evidence`、`tId`、`via` | `evidenceStrength`、`provenance` |

- `evidence` → `evidenceStrength`：改名，取值域 `strong`/`weak` 相同，v3 多了 `inferred`。
- `tId` → 只在 `affects` 边的 `provenance.tId` 里活下来；`updated-in` / `x-ref` 上没有。
- `via` → `provenance.via` ✓
- `basis`（3 条边：`preferences-header`、`qualified-ref`）→ **无落点**。它是「这条边凭什么存在」
  的说明，丢了就只剩边本身。
- `date` → 无落点。

## 5. `scope` 是语义冲突，不是改名

| | 取值分布 |
|---|---|
| 现有 | `intra` 10 / `cross` 1 |
| 候选 | `pocket` 12 |

v3 的 `scope` 是「节点/边在口袋内的作用域」，默认 `'pocket'`；
工作区图的 `scope` 是「这条边跨不跨口袋」。**两者同名不同义**，
不能把 `intra`/`cross` 写进 v3 的 `scope`（会污染 v3 语义），
必须另开一个字段——而 `EDGE_FIELD_SPEC` 会拒绝未知字段，所以这是 schema 变更。

## 6. 限定 id：18 个里只有 4 个不变

实测限定 id 的交集是 **4 / 18**，全数是 `file:` 节点：

```
现有：api:T1  api:adr:ADR-1  api:req:R1  api:tag:arch  api:pref:language  api:file:src/auth.js
候选：api:event:T1  api:event:adr:ADR-1  api:event:req:R1  （tag / pref 消失）  api:file:src/auth.js ✓
       api:claim:44e18521ef1e1084d793   api:evidence:file:log.md  …
```

`Claim` 的 id 是内容哈希（`claim:44e18521ef1e1084d793`），**不是稳定 id**：
断言文本一改，id 就变。这对「跨口袋引用」是致命的——`x-ref` 指向的是轮次，
但如果收编后引用改指 `Claim`，引用会随内容漂移。

### 6.1 硬编码了旧 id 形态的消费者（4 处）

| 位置 | 形态 |
|---|---|
| `seedIdsFromSearch` | `pocket + ':' + row.id` / `pocket + ':adr:' + id` / `pocket + ':req:' + id` / `'kb:' + id` |
| `seedIdsFromStatus` | `pocket + ':T' + turn.id` 等 |
| `knowledgeSourceNodeId` | 正则 `^([a-z][a-z0-9_-]*):(T\d+)$` / `:ADR-(\d+)` / `:R(\d+)` / `:(file\|tag\|pref):` |
| `resolveAsOfDate` | 正则 `^([a-z][a-z0-9_-]*):T(\d+)$` |

四处都要跟着改，否则 `--expand` / `--as-of` / 知识图会静默拿不到种子。

## 7. 排序：现有实现不满足字节稳定

`workspace-graph.js` 有 6 处用 `localeCompare`（节点排序、边排序、
`pocketRepresentatives` 的两处、`deriveNearEdges` 的日期排序）。
`localeCompare` 的结果随 ICU 版本漂，与「同一快照 + 同一投影版本 → 字节相同」冲突。
收编时这 6 处必须换成 `compareByCodePoint`（Xi 侧已经因为同一个原因做过同样的事）。

## 8. 缓存与增量

| | 现有 | 候选 |
|---|---|---|
| 文件 | 工作区级 `workspace-graph.json`（version 3） | 每口袋 `graph-store/v1` 段 + `deps/v1` |
| 栅栏 | `pocketSignature()` = 源文件内容哈希（3.8 已改） | `sourceHash()` = 内容哈希 |
| 增量粒度 | 口袋级（`cacheStatus: fresh/partial/rebuilt`） | 源文件级（`deps/v1` 脏源集合） |
| 跨口袋边 | 缓存 `crossRefs` 全量重算 | 同样需要口袋外的合并层 |

口袋级 → 源文件级是**能力提升**（改一个文件只重算一个源），但也意味着
`cacheStatus` 的三态语义要重新定义：`rebuilt`/`partial` 现在是按口袋数算的，
源文件级没有对应口径。

## 9. 需要你拍板的 4 个 schema 决策

1. **tag**：给 v3 加 `tag` 节点 + `tagged` 边（扩 `NODE_TYPES`/`EDGE_TYPES`），
   还是把 `same-tag` / `temporal-near` 两组派生边改写成读 `provenance.tags`（会丢可索引性），
   还是接受这两组跨口袋派生边消失？
2. **pref**：`preferences.md` 的偏好节点在 v3 里叫什么？加 `pref` 节点类型，
   还是映射到 `Rule`（`Rule` 已在 `NODE_TYPES` 里）？`prefKey`/`prefValue` 放哪？
3. **日期**：`date`/`dateFrom`/`dateTo` 是工作区图 `--as-of` 与时间近邻的基础。
   v3 的 `recordedAt` 是轮次序号。选项：(a) 给 v3 加日期字段（schema 变更）；
   (b) 把 `recordedAt` 改成 epoch day（就是 ROADMAP §6.2 说的那件事，会影响 Quan 全部 v3 代码）；
   (c) 在工作区合并层单独维护日期映射，不进 v3。
4. **`scope` 与 `basis`**：工作区的 `intra`/`cross` 和边的 `basis` 放哪个字段？
   v3 的 `scope` 已被占用且语义不同，未知字段会被 `projectRecord` 拒绝。

## 10. 不做什么（本次报告的边界）

- 不改任何代码，不切换，不删旧路径。
- 不改 `shared/manifest.json`（`workspace-graph.js` 不在清单内，但 `node-graph.js` 在，
  动它会牵动 `lib/` 与 `lang/lib/` 三份副本）。
- 不重跑 `npm pack`：本文件不在 `package.json` 的 `files` 白名单里，不影响打包计数与体积基线。

## 11. 建议的下一步（等确认）

1. 先定 §9 的 4 个决策——它们决定这是「换实现」还是「改 schema」。
2. 决策定了之后，再出一份**映射表**（现有类型/字段 → v3 类型/字段，逐条列出无落点项）。
3. 映射表确认后，才写收编实现；实现完再跑一次双跑，这次要求**节点/边集合逐条对齐**，
   而不是只比计数。
4. 切换后删除 `deriveLinks` + `qualifyNode` + `qualifyEdge` + `buildPreferenceNodes` 这条旧路径。
