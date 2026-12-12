# graph-retrieval/v1 —— 两份字段级备选（待 M0 收口二选一）

> 状态：3.9 M0 **草案**，未冻结。规划依据 `docs/PLAN-3.9.md` §5.2 / §10。
> 本文只写字段表与判定标准，**不写实现**。M0 收口前由维护者在 A / B 之间选一版冻结。
> 为什么不在 M0 直接冻结：见 §4——两条硬约束在 100k / 1M 上能否同时成立，只有黄金向量能回答。

## 1. 两份草案共享的部分

目录：每口袋 `ContextPocket/assets/graph/retrieval/`（可删重建，不参与 `format` 判定）。

`manifest.json` 必须绑定下列身份，任一不符即 `STALE_RETRIEVAL_INDEX`：

| 字段 | 含义 |
|---|---|
| `retrievalSchema` | `graph-retrieval/v1` |
| `baseGraphRoot` | 所基于的 `graph-store/v1` 的 `manifest.graphRoot` |
| `baseStoreManifestHash` | 所基于的 store manifest 内容哈希 |
| `sourceSnapshotHash` | 源快照哈希（与 `memoryDigest` 同口径） |
| `graphSchema` / `canonicalization` | `node-graph/v4` / `canonicalization/v2` |
| `nodeCount` / `edgeCount` / `pageCount` | 计数，用于完整性校验 |
| `segmentCrc` | 每个段的 CRC32 |

A 与 B 都必须满足（这是「业务载荷与全扫描一致」的定义）：

- `nodes / edges / relatedContent / complete / omissions` 与全量参考路径逐字段相同；
- 稳定游标在两次调用之间可比；
- 错节点 0、错来源 0；
- 损坏或过期的索引**回退**到全量路径，并如实上报，不静默降级。

## 2. 方案 A：轻量 —— 复用 `adjacency.bin`，只加定位段

| 段 | 内容 |
|---|---|
| `locator.bin` | 节点 id → `(pageIndex, recordOffset)` 的定长页表 |
| `filters.bin` | `type` / `pocket` / 时间区间的位图或有序 id 列表 |

邻接**不新增**：直接复用 `graph-store/v1` 已有的 `adjacency.bin`（出 / 入邻接同构，只存下标）。

- 优点：新增段最少，与既有存储同源，`graphRoot` 与检索索引的一致性由同一份 `adjacency.bin` 保证；
  实现面小，回滚只需删 `retrieval/`。
- 风险：`adjacency.bin` 是**整图**邻接。一次精确命中后的邻接展开，仍要把该节点的邻接读进来；
  若邻接段本身随总边数线性增长，`retrievalBytes` 就压不住——而这正是 M2 的硬退出条件。
- 待测：单节点邻接读取的字节数是否随无关图规模变化（预期：读出的是该节点自己的邻接，
  与总边数无关，但**段定位**可能要求读更大的块）。

## 3. 方案 B：自持 —— `retrieval/` 内自建页级邻接

| 段 | 内容 |
|---|---|
| `locator.bin` | 节点 id → 页索引（同上） |
| `page-adjacency.bin` | 按页组织的邻接，一页只含该页节点的出 / 入边 |
| `source-map.bin` | 节点 → 源文件 + 块 的反查表（服务来源验证，不读 `deps.json` 全量） |

- 优点：邻接按页切分，读一个节点的邻居只需该页；`retrievalBytes` 与无关图规模**结构上**解耦，
  M2 的硬退出条件从「希望成立」变成「构造成立」。
- 风险：与 `adjacency.bin` 是两份邻接，存在**双写不一致**的可能，必须由 `graphRoot` +
  `segmentCrc` 双重校验，且增量更新时两处都要改；代码预算与维护面更大。

## 4. 判定标准（M0 黄金向量要回答的问题）

| 问题 | A 的预期 | B 的预期 |
|---|---|---|
| 单次定位读取字节数 | 小 | 小 |
| 邻接展开读取字节数 | 随该节点度数增长 | 随页大小增长（上界固定） |
| `retrievalBytes` 对无关图规模的斜率（1k → 10k → 100k） | **待测，可能 > 0** | 构造上 ≈ 0 |
| 与全扫描的业务载荷一致性 | 由同一 `adjacency.bin` 保证 | 需双写校验证明 |
| 增量更新成本 | 只改定位段 | 定位段 + 页邻接 + source-map |
| 回滚成本 | 删目录即可 | 删目录即可 |

**建议的决策规则**（M0 收口时按实测填数，不按直觉）：

1. 若 A 在 100k 上的 `retrievalBytes` 斜率显著大于 0（比如 10k → 100k 增长超过 20%），选 B；
2. 若 A 的斜率接近 0，选 A——用更小的实现面换同样的结果，符合 `ROADMAP` §5.1 的代码预算；
3. 若两者都满足，选 A，并把 B 的页邻接思路记进 `docs/PLAN-3.10.md` 备查，不提前实现。

## 5. M0 阶段的黄金向量清单（尚未冻结）

schema 未定，向量就先按「输入 / 期望的业务载荷」写，不绑定段格式：

| 向量 | 输入 | 期望 |
|---|---|---|
| `exact-hit` | 存在的节点 id | 命中唯一节点，来源可验证 |
| `ambiguous` | 跨口袋同名 id | `AMBIGUOUS_NODE`，不猜 |
| `collision` | 定位页内哈希碰撞 | 逐个比对后仍命中正确节点，错节点 0 |
| `adjacent-expand` | 命中节点 + 展开深度 1 / 2 | 与全扫描邻接逐条相同 |
| `stale-index` | 改源文件后不重建索引 | `STALE_RETRIEVAL_INDEX` + 回退全量 |
| `corrupt-index` | 翻一个字节 | `RETRIEVAL_INDEX_CORRUPT` + 回退全量 |
| `full-scan-diff` | 同一查询 | `nodes / edges / relatedContent / complete / omissions` 全等 |

这批向量在 schema 冻结后才落成 `tests/fixtures/retrieval/golden-vectors.json`，
并在 M2 里逐条对照——**先有基准，再写优化**（`HANDOFF-PROMPT-3.9.md` §6 M0）。
