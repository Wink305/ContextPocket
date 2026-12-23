# 工作区图词汇表与映射（v6 = 规范层 + 注记层）

> 状态：**已落地**（3.8 收编 2026-12-10；4.0 M3 升到 `workspace-graph/v6`）。缓存串 `workspace-graph/v6`，
> 口径 `node-graph/v5` + `canonicalization/v3`；`workspace-graph/v5` 旧缓存识别后整份重建。
> v6 与 v5 的两层结构、注记层与映射规则不变，规范层随单口袋图追加 `Conflict` 节点与 `conflicts-with` 边
> （见 `docs/contracts/conflict-node.v5.md`）；下文映射表中的「v4」指节点图词汇表，在 v5 中同样成立。
> 本文回答一个问题：工作区图里每个节点、每条边落在哪一层，凭什么。
>
> 配套测量：`node scripts/dualrun-workspace.js`（工作区图 vs 每口袋独立投影，逐条对照）。

---

## 1. 结论：工作区图分两层

| 层 | 内容 | 进规范字节 | 参与 `graphRoot` | 归属 |
|---|---|---|---|---|
| **规范层** | `Event` / `Claim` / `Evidence` / `File` / `Conflict`，边 `affects` / `supports` / `corrects` / `conflicts-with` … | 是 | 是 | 内核（与单口袋图同一套投影） |
| **注记层** | `tag` / `pref` / `K` 节点；`tagged` / `updated-in` / `x-ref` / `derived-from` 边；6 组派生边 | 否 | 否 | Yuan 独有（检索与聚合，不是断言） |

**为什么必须分**：v4 的 `NODE_TYPES` / `EDGE_TYPES` 里没有 `tag`、`pref`、`K`，
也没有 `tagged` / `updated-in` / `x-ref` / `derived-from` / `duplicate-*` / `shared-file` /
`same-tag` / `temporal-near` —— 共 11 个类型无落点。硬塞进 v4 等于给图身份加一批
「不是断言的东西」，而 `DECISIONS-3.8` §4.2 的决策 1、2 已经说了 tag / pref 只是注记。

**代价**：工作区缓存里会有两种身份（规范层有根、注记层没有）。
`GRAPH-VERIFICATION.md` 要写明「工作区图的 `graphRoot` 只覆盖规范层，注记层不可证明」——
这比假装注记层能被证明要诚实。

**实现**：每个节点与每条边都带 `layer: "canonical" | "annotation"`。缓存读侧对 `x-ref`
做目标类型校验（只允许 Event / File），不合法就整份缓存作废并重建 —— 不做局部修补。

---

## 2. 规范层映射（逐条，均有测试）

| legacy | v4 | 对齐键 | 实测 |
|---|---|---|---|
| `T`（轮次） | `Event` | `Event.legacyId = "T<n>"` | 4/4 |
| `ADR` | `Event` + `Claim` | `Event.legacyId = "adr:ADR-<n>"`；`Claim` 无 legacyId（内容哈希） | 2/2 + 2 |
| `R`（需求） | `Event` + `Claim` | `Event.legacyId = "req:R<n>"`；`Claim` 同上 | 2/2 + 2 |
| `correction`（`T<n>-fix`） | `Event` + `corrects` 边 | `Event.legacyId = "T<n>-fix"` | 1/1 |
| `file` | `File` | **同形 id**（`file:src/a.js`），`legacyId` 为 `null` | 3/3 |
| —（无对应） | `Evidence` | 每个源文档一个节点 | 22 |

**对齐结果**：规范层 38 个节点与「每口袋独立投影」**逐条相同**（id 完全相等），
14 条边也逐条相同。没有「多一个少一个」的容忍区。

**`Claim` 的 id 是内容哈希**：断言文本一改 id 就变。所以**跨口袋引用只允许指向
Event 或 File，不允许指向 Claim**（`DECISIONS-3.8` §4.2 已批准；`readWorkspaceGraph`
有校验，`tests/lang.js` 有夹具）。

**日期**：v4 只有 `occurredAt`（epoch day），工作区节点额外保留 `date`（`YYYY-MM-DD`，
从轮次 WHEN 解析）。两者同源，`date` 只用于显示、`--as-of` 切片与时间近邻。

---

## 3. 注记层（不投影，逐条给出「不产生」的判据）

| legacy | 处理 | 依据 | 判据 |
|---|---|---|---|
| `tag` | 不建规范节点，建注记节点 | `DECISIONS-3.8` §4.2 决策 1 | 来源是 `Event.provenance.tags`（不再二次解析 log.md）；节点 `pocket:tag:<name>`，`layer: annotation` |
| `pref` | 不建规范节点，建注记节点 | 同决策 2（不映射到 `Rule`：偏好没有证据强度） | `parser.parsePreferences` 读 `preferences.md`；`updated-in` 指向 `pocket:event:T<n>` |
| `K`（知识笔记） | 不建规范节点，建注记节点 | 知识库是工作区级派生物，不是口袋内断言 | `kb:<id>`，`layer: annotation`；`knowledge/index.md` 是真相源 |

三者的共同断言（`tests/lang.js`）：**规范层里出现任何注记类型即失败**。
反向也锁：注记层里出现规范类型（例如有人把 Event 塞进注记层）同样算待查。

---

## 4. 边映射

### 4.1 缓存里的边

| legacy | v4 / 注记层 | 实测 | 说明 |
|---|---|---|---|
| `modifies` | `affects` | 5 | 改名；端点 id 翻译（`api:T1` → `api:event:T1`） |
| `decided-in` / `opened-in` / `implements` | 由 v4 投影重新表达（`supports` / `implements`） | — | 不再逐条保留 legacy 边名 |
| `tagged` | 注记层 | 4 | 依赖 tag 节点 |
| `updated-in` | 注记层 | 3 | 偏好 → Event |
| `x-ref` | 注记层 | 1 | 跨口袋显式边；目标只允许 Event / File |
| `derived-from` | 注记层 | 8 | 知识笔记 → 来源 |
| —（无对应） | `supports` | 8 | Claim ← Event / Evidence |
| —（无对应） | `corrects` | 1 | 更正块 → 被更正的轮次 |

### 4.2 派生边（展开时计算，不进缓存）

`deriveWorkspaceEdges` 的四组在 `--expand --graph-edges` 时才跑，**完全依赖注记层**：

| 组 | 边类型 | 依赖 | 实测 |
|---|---|---|---|
| duplicate | `duplicate-adr` / `duplicate-req` / `duplicate-pref` / `updated-in` | ADR / 需求按 `legacyType` 分组，偏好按 key+value | 1 / 1 / 1 |
| shared-file | `shared-file` | `File.rawId` | 1 |
| tag | `same-tag` | `tag` 节点 + `tagged` 边 | 1 |
| near | `temporal-near` | Event 的 `date` + `tagged` / `affects` 强边 | 4 |

合计 9 条，六种类型全部被测到。**这就是为什么注记层不能删**：删掉 tag 节点，
`same-tag` 与 `temporal-near` 会静默消失（后者还依赖日期）。

---

## 5. 四条消费口径（已随切换落地）

1. **id 形态**：`pocket:T1` → `pocket:event:T1`。四个消费者（`seedIdsFromSearch`、
   `seedIdsFromStatus`、`knowledgeSourceNodeId`、`resolveAsOfDate`）改为**问图**：
   按 `rawId` / `legacyId` 建别名表，图里有哪个形态就用哪个。两种形态都认，
   解析不到就退回 legacy 形态（查不到等于空，绝不会错指到别的节点）。
2. **时间**：`--as-of` 继续按轮次切（`pocket:T<n>` 与 `pocket:event:T<n>` 都接受），
   `occurredAt` 只做显示与近邻。
3. **跨口袋引用**：`x-ref` 目标只允许 `Event` / `File`。指向 `Claim` 的缓存被拒并重建。
4. **知识边**：`K` 节点 id 保持 `kb:<id>`，`derived-from` 的源端解析成
   `pocket:event:T<n>`。

---

## 6. 测试清单

- `tests/lang.js`「every mapping row in GRAPH-SCHEMAS has a witness」——
  逐条映射的证人在场（T/ADR/R→Event、file→File、Evidence、Claim、affects、supports、
  pref 的 updated-in），并断言规范层不含注记类型。
- `tests/lang.js`「the workspace graph is a v4 projection and no longer derives the
  legacy vocabulary」——源码级锁：`parsePocketAll` / `deriveLinks` / `qualifyNode` /
  `qualifyEdge` / `buildPreferenceNodes` / `NODE_TYPE` 全部不得出现；两个文件不得有本地 BFS。
- `tests/lang.js`「dual run on node-graph/v5 explains every difference」——
  规范层 1:1、注记层 9 节点、六组派生边齐全、`correction` 有夹具。
- `scripts/dualrun-workspace.js --strict`——层边界也计入待查。
- 跨口袋 `x-ref` 拒绝 `Claim` 目标；旧整数缓存重建；缓存栅栏（内容变而 size/mtime 不变）；
  15 ↔ 54 映射。

---

## 7. 实测记录（2026-12-10，收编时 schema 为 `node-graph/v4` / `canonicalization/v2`）

> v5/v3 下规范层节点与边数量不变（夹具无合并冲突，因此不出现 `Conflict` 节点）；新增 `Conflict` 只在
> 合并计划物化冲突时进入规范层。

```text
node scripts/dualrun-workspace.js
  graph schema      node-graph/v4 / canonicalization/v2
  夹具              口袋 api, web · 知识笔记 3
  工作区图          节点 47（规范 38 + 注记 9）  边 30（规范 14 + 注记 16）
  每口袋投影        节点 38  边 14
  规范层对齐        38 / 38，仅候选 0，待查 0
  边                规范层 affects 5 / supports 8 / corrects 1
                    注记层 tagged 4 / x-ref 1 / updated-in 3 / derived-from 8
  派生边            9（duplicate-adr 1 / duplicate-req 1 / duplicate-pref 1 /
                    shared-file 1 / same-tag 1 / temporal-near 4）
  规范化            节点失败 0、边失败 0
  待查              0
```

`--strict` 在「待查」或规范化失败不为 0 时退 1，可直接当收编门禁。
