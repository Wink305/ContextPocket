# graph-retrieval/v1 —— 已冻结：方案 A（2026-12-12，M0 收口）

> 状态：**已冻结**。2026-12-12 由维护者授权、按代码证据定版，选 **A（复用 `adjacency.bin` + 新增 `locator.bin`）**。
> 冻结理由见 §4——不是估算，是 `shared/graph-store.js` 的编码布局直接给出的结论。
> 规划依据 `docs/PLAN-3.9.md` §5.2 / §10。**本文只写字段与布局，不写实现。**
> 黄金向量：`tests/fixtures/retrieval/golden-vectors.json`；参考实现（仅测试侧）：
> `tests/fixtures/retrieval/locator-reference.js`。B 方案保留在 §3 作为否决记录。

## 1. 两份草案共享的部分

目录：每口袋 `ContextPocket/assets/graph/retrieval/`（可删重建，不参与 `format` 判定）。

`manifest.json` 必须绑定下列身份，任一不符即 `STALE_RETRIEVAL_INDEX`：

| 字段 | 含义 |
|---|---|
| `retrievalSchema` | `graph-retrieval/v1` |
| `baseGraphRoot` | 所基于的 `graph-store/v1` 的 `manifest.graphRoot` |
| `baseStoreManifestHash` | 所基于的 store manifest 内容哈希 |
| `sourceSnapshotHash` | 源快照哈希（与 `memoryDigest` 同口径） |
| `graphSchema` / `canonicalization` | 当前为 `node-graph/v5` / `canonicalization/v3`（与所基于 store manifest 一致；`node-graph/v4` + `canonicalization/v2` 为冻结 profile） |
| `nodeCount` / `edgeCount` / `pageCount` | 计数，用于完整性校验 |
| `segmentCrc` | 每个段的 CRC32 |

A 与 B 都必须满足（这是「业务载荷与全扫描一致」的定义）：

- `nodes / edges / relatedContent / complete / omissions` 与全量参考路径逐字段相同；
- 稳定游标在两次调用之间可比；
- 错节点 0、错来源 0；
- 损坏或过期的索引**回退**到全量路径，并如实上报，不静默降级。

## 2. 方案 A（**已冻结**）：轻量 —— 复用 `adjacency.bin`，只加定位段

| 段 | 内容 |
|---|---|
| `locator.bin` | 节点 id → `(pageIndex, ordinal)` 的分页定位表（布局见 §2.1） |
| `filters.bin` | `type` / `pocket` / 时间区间的位图或有序 id 列表 |

邻接**不新增**：直接复用 `graph-store/v1` 已有的 `adjacency.bin`（CSR，出 / 入同构）。

### 2.1 `locator.bin` 布局

```text
header        8 B    uint32 pageCount, uint32 capacity
page records  24 B × pageCount      firstHash[8] lastHash[8] idBlockOffset[8]
id blocks     12 B × capacity × pageCount
             hash[8] × capacity, 然后 ordinal[4] × capacity
```

- `hash` 是节点 id 的 sha256 前 8 字节；页按 `firstHash` 升序，查找走二分。
- 页内逐个比对**完整 id**：8 字节前缀相同不算命中，必须完整相等（碰撞用例见黄金向量）。
- `ordinal` 是 `graph-store/v1` 的节点序号，直接喂给 `adjacency.bin` 的 CSR 偏移表。

### 2.2 为什么 `retrievalBytes` 与图规模解耦（代码证据，不是估算）

`shared/graph-store.js` 的 `encodeAdjacency()` 是标准 CSR：

```text
header      uint32 nodeCount, uint32 edgeCount
outOffsets  uint32 × (nodeCount + 1)   ← 前缀和
outTargets  uint32 × edgeCount
outTypes    uint32 × edgeCount
inOffsets   uint32 × (nodeCount + 1)
inSources   uint32 × edgeCount
outSummaries
```

读一个节点的出边只需 `outOffsets[ordinal]` 与 `outOffsets[ordinal + 1]` 两格，再按
`outTargets` / `outTypes` 切出区间。**字节数 = 8 B（偏移对）+ 8 × degree**，寻址公式里没有
`nodeCount` / `edgeCount` 这一项——所以「不随无关图规模线性增长」是构造成立，不是待测。

> 实现备注（2026-12-17，不改冻结布局 / 黄金向量）：上述冻结布局里入方向只有 `inOffsets` +
> `inSources`（`inSources` 按目标分组存来源 ordinal）、没有边类型列。因此 `readAdjacencyRange`
> 在入方向返回 `types: null`、读取字节为 `8 + 4 × degree`（偏移对 + 每个来源 4 B），
> 不误读 `outSummaries` 充当类型；出方向仍是 `8 + 8 × degree`。`RETRIEVAL_INDEX_CORRUPT`
> 仍按段指名 `adjacency.bin`。

定位段只剩 `log2(pageCount)`：100 节点约 792 B，100k 节点约 1032 B（+30%），
10k → 100k 只多两跳（约 +5%），远低于 §4 的 20% 判据。

## 3. 方案 B（**已否决**）：自持 —— `retrieval/` 内自建页级邻接

| 段 | 内容 |
|---|---|
| `locator.bin` | 节点 id → 页索引（同上） |
| `page-adjacency.bin` | 按页组织的邻接，一页只含该页节点的出 / 入边 |
| `source-map.bin` | 节点 → 源文件 + 块 的反查表 |

否决理由：B 的唯一优势是「`retrievalBytes` 与图规模结构上解耦」，而 §2.2 已证明 A 复用的
CSR **本来就是** O(degree) 寻址。B 换不来可测量的收益，却要付两份邻接的双写一致性成本
（`graphRoot` + `segmentCrc` 双重校验、增量更新两处都改），与 `ROADMAP` §5.1 的代码预算、
§5.2 的删除规则都相冲。页级邻接的思路作为后续版本备查（记录于 `docs/PLAN-3.10.md`），尚未实现。

## 4. 判定标准（已被 §2.2 提前回答）

| 问题 | A 的结论 |
|---|---|
| 单次定位读取字节数 | `24 × ceil(log2 pageCount) + 12 × capacity` |
| 邻接展开读取字节数 | `8 + 8 × degree`，与总规模无关 |
| `retrievalBytes` 对无关图规模的斜率 | 只有 `log2(pageCount)` 项，10k → 100k 约 +5% |
| 与全扫描的业务载荷一致性 | 同一份 `adjacency.bin`，同源同序 |
| 增量更新成本 | 只改定位段 |
| 回滚成本 | 删 `retrieval/` 即可 |

## 5. 黄金向量（已随 schema 冻结）

向量落在 `tests/fixtures/retrieval/golden-vectors.json`，参考实现只在测试侧
（`tests/fixtures/retrieval/locator-reference.js`），**不进 `lib/`**——M2 的实现要自己去对，
不允许 require 参考实现来"自证正确"。

| 向量 | 输入 | 期望 |
|---|---|---|
| `exact-hit` | 存在的节点 id | 命中唯一节点，`ordinal` 与全扫描一致 |
| `ambiguous` | 同一 id 出现在两个口袋 | `AMBIGUOUS_NODE`，不猜 |
| `collision` | 8 字节前缀相同的两个 id | 逐个完整比对后仍命中正确节点，错节点 0 |
| `missing` | 不存在的 id | `MISSING_NODE`，不回退模糊匹配 |
| `adjacent-expand` | 命中节点 + 深度 1 | 与全扫描邻接逐条相同 |
| `bytes-slope` | 100 / 1k / 10k / 100k | 定位 + 单节点邻接的字节数只随 `log2(pageCount)` 与度数变化 |

`stale-index` / `corrupt-index` / `full-scan-diff` 三条依赖真实 store 段，落在 M2 的
`graph-retrieval` 套件里，用 `tests/fixtures/retrieval/generate.js` 造的图跑。

**先有基准，再写优化**（`HANDOFF-PROMPT-3.9.md` §6 M0）：本文件的向量在 M2 开工前就冻结，
M2 的实现如果对不上，先怀疑实现。
