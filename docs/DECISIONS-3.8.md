# 3.8 待拍板事项与实测核对

> 状态：**只读提案**。本文件不改任何代码，不切换任何路径，不改 `shared/manifest.json`，
> 不在 `package.json` 的 `files` 白名单里（因此不影响打包文件数与体积基线）。
>
> 目的：把 3.8 已经实测出来的数字、和我对门禁的核对结果、以及需要维护者拍板的六件事
> 放在一处。**结论先说：3.8 Quan 的三条必须门禁里有两条没达到。**

## 1. 我核验了什么，没核验什么

**我独立核验的（在本机跑过或直接读文件）**

| 项 | 结果 |
|---|---|
| `npm run lint` | ok，259 个 js |
| `lang/lib/workspace-graph.js` 的 `pocketSignature()` | 已改成源文件内容 `sha256`（第 87–99 行），不再用 mtime+size |
| 同文件 `localeCompare` | **8 个调用点**（7 行、5 个 sort 表达式），不是 6 处 |
| `shared/manifest.json` | **不含** `graph-primitives.js` / `graph-store.js` / `merkle.js` / `graph-receipt.js`（4 个，不是 3 个） |
| 探针是否已进 `lib/` | 否。`lib/` 下这四个文件都不存在，仍只在 `shared/` |
| 三个包的 `engines.node` | 全部 `>=14`（根 / `lite/` / `lang/`） |
| CI 矩阵 | 只有 `18 / 20 / 22`，没有 14 / 16 的 Xi job |
| Xi 是否用了 Node 15+ 语法或 API | 未发现（`??=`、`\|\|=`、`&&=`、`replaceAll`、`structuredClone`、`Object.hasOwn`、`.at()`、`findLast`、`toSorted` 全部为 0 命中） |
| Xi 是否已经依赖 `crypto` | 是（`lite/lib/event-id.js`、`lite/lib/io.js`） |
| `docs/BENCH.md` 的基准数字 | 已读，并重跑 `scripts/bench-graph.js`（默认不写盘）独立核验，见 §2.1 |
| ROADMAP §6.6 / §13.1 的门禁原文 | 已读，下表逐条对照 |
| 完整测试套件 | 已复跑：669 项 ok、0 FAILED、EXIT=0、ALL TESTS PASS（6 分 33 秒） |

**我没有核验的**

- 没有重跑 `scripts/bench-workspace.js`（双跑差异报告的测量过程）。报告里的 18/38 节点、
  6/6 与 4/4 不相交、4/18 限定 id 不变等数字是转述，我按报告采信。
- 没有在 Node 14 / 16 上跑过 `lite/tests/run.js`（本机没有这两个版本）。
- 没有跑发布相关门禁（`test-memory-quality` / `evaluate-memory` / `verify-format` / `smoke` / `smoke-live`）。

## 2. 实测数据对照门禁

数据来源 `docs/BENCH.md`（合成口袋，非真实口袋）。

**1k 节点（3.8 必须通过）**

| 门禁 | 要求 | 实测 | 结论 |
|---|---|---|---|
| 冷重建 | ≤ 300ms | p50 130.59 / p95 281.89 | 通过，余量 6% |
| 热查询 | p95 ≤ 5ms | p50 15.93 / **p95 28.09** | **不通过，超 5.6 倍** |
| 单文件增量 | ≤ 全量的 10% | 增量 p50 113.42 vs 全量 126.48 = **89.7%** | **不通过，差 9 倍** |

**10k 节点（扩展目标，只记录基准）**

| 门禁 | 要求 | 实测 | 结论 |
|---|---|---|---|
| 冷重建 | ≤ 1.5s | p95 1405.03 | 通过，余量 6% |
| 热查询 | p95 ≤ 10ms | p95 191.50 | 不通过，超 19 倍 |
| 单文件增量 | ≤ 5% | 1291.23 / 1430.45 = 90.3% | 不通过 |
| 内存峰值 | ≤ 200MB | 145.2MB | 通过 |

**已经成立的部分**

- 增量与全量逐字节一致：1k 与 10k 都是「是」。
- 增量只访问 1 个源文件（1k：1 / 71；10k：1 / 701），缓存正确性没问题。
- 候选路径剥掉 `pocket` 后 38/38 节点、12/12 边过 `canonicalization/v1`，零 `E_CANON_*`
  （当时版本；规范化现已升到 `v2`，这组数字没有在 v2 上重跑，见 `docs/WORKSPACE-GRAPH-DUALRUN.md` 顶部注记）。

**为什么增量几乎不省时间**

派生节点数：1k 全量 1618，增量 1268——改一个源文件会牵动 **78%** 的派生节点。
10k 更明显：全量 16169，增量 12672（78%）。源文件解析确实省掉了（71 → 1），
但派生与合并那一段没省，所以总时间只从 126ms 降到 113ms。
**增量投影目前省的是 IO，不是 CPU。** 这不是「阈值定高了」，是失效面太大。

**热查询 15.9ms 花在哪，还没测**

热查询访问 0 个源文件、派生 0 个节点，1k 图序列化后 1,056,037 字节（约 1 MB）。
这个量级下 15.9ms 的 p50 不可能是遍历，更像是加载 + 解析 + 校验。
**在没做剖析之前，不能假定二进制 CSR 能解决它**——CSR 改善的是遍历与内存占用，不改善解析。

### 2.1 本机复跑核对（机器空闲时重跑 `scripts/bench-graph.js`）

绝对值随机器负载浮动，但结构完全一致，结论不变。

| 场景 | 1k：BENCH.md | 1k：复跑 | 10k：BENCH.md | 10k：复跑 |
|---|---|---|---|---|
| 冷重建 p95 | 281.89 | 143.60 | 1405.03 | 1242.25 |
| 热查询 p50 | 15.93 | 7.78 | 172.77 | 113.60 |
| 热查询 p95 | 28.09 | **22.90** | 191.50 | 160.73 |
| 单文件增量 p50 | 113.42 | 86.35 | 1291.23 | 969.12 |
| 全量对照 p50 | 126.48 | 106.14 | 1430.45 | 1030.00 |
| 增量 / 全量（p50） | 89.7% | **81.4%** | 90.3% | 94.1% |
| 派生节点（增量 / 全量） | 1268 / 1618 | 1268 / 1618 | 12672 / 16169 | 12672 / 16169 |

**两次跑出来完全一样的部分（确定性成立）**

- 图根一致：1k `sha256:aae6fb67e5a732d6…`、10k `sha256:af07b82c0fcb7640…`，与 `docs/BENCH.md` 逐字符相同。
- 节点数 / 边数 / 叶子数 / 序列化字节数一致（1101 / 1347 / 1103 / 1,056,037）。
- 派生节点数一致（1615、1618、1268；16169、16172、12672）。
- 增量与全量逐字节一致：两次都是「是」。

**复跑后仍然不达标的两条**

- 热查询 p95：22.90ms（门禁 ≤ 5ms），超 4.6 倍。p50 7.78ms 也已经超了。
- 单文件增量：81.4%–94.1%（门禁 ≤ 10%）。

**复跑后达标的**

- 冷重建 p95：1k 143.60ms（≤ 300ms）、10k 1242.25ms（≤ 1.5s）。
- 内存峰值：10k 146.6MB（≤ 200MB）。

## 3. 对转述数字的三处修正

| # | 转述 | 实际 | 影响 |
|---|---|---|---|
| 1 | `workspace-graph.js` 有 6 处 `localeCompare` | **8 个调用点**（第 612、617、618、619、672、676、752 行，其中 752 行两个） | 收编时要改的排序点比预期多三分之一 |
| 2 | P2（二进制 CSR）触发条件「1k 热查询 > 20ms」**未触发**，实测 15.5ms | 15.93ms 是 **p50**。按门禁口径 p95 = **28.09ms，已超过 20ms** | 触发条件写的是「热查询」没写分位数，**口径本身有歧义**；按 p95 已经触发 |
| 3 | receipt v2 接入需要把 **3 个**探针模块加进 `shared/manifest.json` | 需要加 **4 个**：`graph-primitives.js`、`graph-store.js`、`merkle.js`、`graph-receipt.js` | 少加一个会让 `graph-receipt.js` 的 `require('./merkle')` 在 `lib/` 副本里断掉 |

第 3 条还有一个转述里没提的后果：`lib/` 与 `lang/lib/` 都在各自包的 `files` 白名单里。
四个探针进 manifest 后会被 `sync-core` 复制到 `lib/` 与 `lang/lib/`，
**主包与 Yuan 包的打包文件数和体积基线都会变**（当前 104 文件 / 509.6 kB）。
按源码大小估算约 +96 kB 原始字节（`graph-store.js` 43.7 kB、`graph-primitives.js` 29.8 kB、
`graph-receipt.js` 13.7 kB、`merkle.js` 8.8 kB），压缩后大概 +25 kB 量级。
`targetsByFile` 必须只写 `["lib", "lang/lib"]`，**不能带 `lite/lib`**——Xi 不能有 Merkle 与回执。

## 4. 六件待拍板的事（我一条都没动）

### 4.1 `engines.node` 分版本

现状：三个包全是 `>=14`，CI 只有 18 / 20 / 22。

建议：**批准，但分两步。**

1. 先改 Quan 与 Yuan 的 `package.json` 为 `>=18`，同步 `docs/COMPATIBILITY.md` 与弃用说明。
2. Xi 的「保持 `>=14`」要先在 CI 加 14 与 16 两个 job 跑 `lite/tests/run.js`，**跑通之后再写进文档**。

理由：我 grep 了 `lite/`，没发现 Node 15+ 的语法或 API，所以「保持 14」有依据；
但依据不等于验证。没在 14 / 16 上真跑过就对外声明，出问题就是发布事故。

### 4.2 收编的 4 个 schema 决策（双跑报告 §9）

双跑报告的结论是「这不是换实现，是两套不同的投影」。已批准并实现下列 schema 决策；
字段变更归入 `node-graph/v4`，不原地改写 v3 的哈希身份。

| # | 事项 | 建议 | 代价 |
|---|---|---|---|
| 1 | tag | **不给 v4 加 `tag` 节点 / `tagged` 边。** tag 是 Yuan 跨口袋的检索维度，不是知识断言；保留为 Event provenance / 注记层数据 | 不生成 Claim 或 Evidence 断言；单口袋图测试锁住该语义 |
| 2 | pref | **不映射到 `Rule`。** `Rule` 是可被证据支撑的断言，把用户偏好塞进去会让偏好获得证据强度，是语义污染；偏好仍是注记层数据 | 不生成 Claim 或 Evidence 断言；单口袋图测试锁住该语义 |
| 3 | 日期 | **v4 新增可选字段 `occurredAt`（epoch day），保留 `recordedAt` 为轮次序号。** `WHEN` 明确日期取本地日历日；带时区的 `CP-EVENT at` 取 UTC 日 | 保持轮次字段原义；需规范化 v2 与 v4 黄金向量 |
| 4 | `scope` 与 `basis` | **v4 边新增 `span: 'intra' \| 'cross'` 与可空 `basis`。** 不复用 `scope`，并锁定 `scope` 不得取 `intra` / `cross` | `scope` 的既有语义不变；规范化拒绝保留字值 |

另一个已批准的不变量：`Claim` 的 id 是内容哈希，断言一改 id 就变；跨口袋引用目标只允许
Event 或 File，不允许 Claim。Yuan legacy workspace 缓存读取也拒绝指向 Claim 的 `x-ref`，
并在发现时重建。

### 4.3 收编切换本身

决定：**现在不切。** schema 决策已定并完成 v4 实现，但收编仍需满足映射与消费者迁移条件，
并在单独批准后执行。

1. 四处硬编码旧 id 形态的消费者要一起改：`seedIdsFromSearch`、`seedIdsFromStatus`、
   `knowledgeSourceNodeId`、`resolveAsOfDate`。不改的话 `--expand` / `--as-of` / 知识图会**静默**拿不到种子。
2. 3.8 Quan 两条必须门禁未过（§2）。

顺序应该是：出映射表（逐条列出无落点项）→ 迁移四个消费者 → 再跑一次双跑，
这次要求节点与边**逐条对齐**而不是只比计数 → 人工确认后才切换，切换后删
`deriveLinks` / `qualifyNode` / `qualifyEdge` / `buildPreferenceNodes`。

### 4.4 P2（二进制 CSR）定档

建议：**先修触发条件的口径，再做一次剖析，然后才定档。**

- 触发条件必须写明分位数。现在「1k 节点热查询 > 20ms」按 p50 是 15.93（未触发），
  按 p95 是 28.09（已触发）；复跑是 p50 7.78 / p95 22.90（p95 仍触发）。同一个条件两种结论，不能这么写。
- 但**不要因为「已触发」就开工**。热查询 0 源文件、0 派生节点、1 MB 序列化，
  15.9ms 的开销大概率在加载 / 解析 / 校验。二进制 CSR 解决的是遍历与内存，不解决解析。
  先花一次剖析确认瓶颈在哪儿，再决定 P2 是 CSR 还是别的（例如缓存已解析结构、偏移索引）。

### 4.5 `shared/graph-primitives.js` 是否做到真零 require

现状：只 `require('crypto')`（Node 内置）。

建议：**不做。**

- 「零新增运行时依赖」已经满足——`crypto` 是内置模块，不是 npm 依赖。
- 手写 SHA-256 大约 100–150 行，属于安全关键代码，必须和 node crypto 做交叉验证测试。
  用一个自研哈希去给 receipt 和证明包背书，风险大于收益。
- 没有消费者需要它：Xi 不使用这些模块，Node 环境下 `crypto` 一定可用。
- 如果动机是「以后要在浏览器里离线验证证明包」，那应该单独立项，不要混进 3.8。

### 4.6 receipt v2 接进 `compileContract`

建议：**批准接入，但把它当成一次有打包后果的改动来排。**

- `shared/manifest.json` 加 4 个文件（见 §3 第 3 条），`targetsByFile` 只给 `["lib", "lang/lib"]`。
- 接之前先确认 `compileContract` 的调用方能接受 receipt v2 的字段（v1 仍可验证，v2 是加法）。
- 同步更新 `lite/tests/metrics.js` 的 `package files` 与 `package size kB` 基线，
  **Xi 的三项基线（文件数 / 体积 / 模块数）不允许上漂**，因为探针不进 `lite/lib`。
- `sync-core` 的计数会从 44 files / 97 copies 变成 46 files / 101 copies（按 4 个文件 × 2 个目标算，
  实际以跑完为准）。

## 5. 建议的拍板顺序

1. 先定 §4.2 的四个 schema 决策 + Claim 引用不变量。它决定收编是「换实现」还是「改 schema」，
   也决定要不要动 v3 词汇。
2. 再定 §4.1（engines）与 §4.5（零 require）。这两个互相独立，可以一起拍。
3. §4.4 的口径修正和剖析可以立刻开工，不依赖上面任何一条。
4. §4.3 收编切换、§4.6 receipt 接入，都等 §2 的两条未达门禁有了解法再动。

## 6. 门禁状态

| 门禁 | 状态 |
|---|---|
| `node scripts/sync-core.js` | ok（44 files / 97 copies） |
| `node scripts/sync-yuan-quan.js` | ok（25 files） |
| `npm run lint` | ok（259 js，本机已复验） |
| `node tests/run.js` | **本机复跑通过**：669 项 ok、0 FAILED、EXIT=0、ALL TESTS PASS（6 分 33 秒） |
| 打包 | 104 文件 / 509.6 kB（`docs/WORKSPACE-GRAPH-DUALRUN.md` 与本文件都不在白名单） |
| 工作树 | 未 commit / push / tag |

## 7. 明确没做的

- 没改任何代码，没切换任何路径，没改 `shared/manifest.json`，没改任何 `package.json`。
- 没加「`node-graph.js` / `graph-query.js` / `workspace-graph.js` 不得各自再实现遍历」的测试锁
  （现在加必然红）。
- 没做 Xi P1（`graph --as-of`、遍历预算上报 `visitedNodes` / `visitedEdges`）。
- 没跑发布相关门禁。
- 没重跑 `scripts/bench-workspace.js`（双跑差异报告的测量过程）。

## 8. 剖析之后的新增结论与待拍板（第二版，21:00 后）

本节基于 `tests/profile-graph.js` 与 `docs/PROFILE-3.8.md`。
**我独立复跑了剖析脚本**（只读，唯一写入是 `os.tmpdir()` 下的临时缓存目录），
数字与报告一致，量级与机制都对得上。**§4.4 的 P2 定档结论被推翻，见 §8.2。**

### 8.1 我复跑到的数字（1k：1101 节点 / 1347 边 / 缓存 1,054,356 字节）

| 项 | 我的 p50 | 报告 |
|---|---|---|
| `deserializeState` 整体 | 96.33ms | — |
| 其中 叶子/根复算 | **75.02ms** | 53–72ms |
| 其中 crc32 × 6 | 3.21ms | — |
| 其中 deps 自洽 | 1.23ms | — |
| `indexOf`（含每条边一次 sha256） | 6.28ms | — |
| 其中 `outEdgeSummary` | 6.83ms | — |
| BFS（3 跳） | **0.04ms** | 0.03–0.05ms |
| CSR 段取视图（零拷贝） | **0.00ms** | 0.00–0.02ms |
| 内存内热查询（BENCH 口径） | 11.85ms（p95 15.78） | 8.1–12.6ms |

增量侧我复跑到的：`log.md` 产出 931 / 1101 = **84.6%** 节点；`log.md` 单轮派生节点**中位 6**；
场景 A（改 log.md）87.2%、C（改 log.md 一轮）87.8%、B（改小源）11.1%、
**D（零节点新源）8.79ms = 9.7%**。

机制我在代码里核过，三条都成立：

- `shared/graph-store.js` 的 `deserializeState` 在 `decodeSegment('leaves.bin', …)` 里
  **对每个节点重算 `nodeLeafHash` 并重算整树 `merkleRoot`**（约第 776–796 行）。
  文件里的注释写明了意图：「crc32 只证明字节没被翻过，不证明图自洽」。
- `adjacency.bin` 已经是 CSR（`encodeAdjacency`：outOffsets / outTargets / outTypes /
  inOffsets / inSources + 每边摘要），不是待实现项。
- `outEdgeSummary`（第 133 行）只在写缓存时需要（`encodeAdjacency` 第 520 行调用），
  但 `indexOf` 在查询路径里也算了 1347 次 sha256。

### 8.2 P2 定档：报告的 a/b/c 我同意，但顺序要改

**结论：把 P2 从「写 CSR 文件」改成三档是对的。** CSR 早就在了，遍历占端到端 0.05%，
格式不是瓶颈。但 a/b 的风险不对等，我建议顺序是 **b → a → 增量三件**。

| 档 | 内容 | 收益（1k） | 风险 |
|---|---|---|---|
| **b** | 索引缓存 + `outEdgeSummary` 移出查询路径（写缓存时惰性算） | 内存内热查询 11.85 → 约 5ms | **低。** 纯性能，不改语义。必须加测试锁：写出的缓存仍含正确摘要 |
| **a** | 加载时不全量复算叶子与根 | 冷加载 96 → 约 21ms | **高。这不是性能改动，是验证语义改动。** 见下 |
| **c** | 零拷贝查询 | — | 归 3.9，对 |

**a 必须先做语义决定，不能当性能项批。** 现在的全量复算是「缓存自洽」的保证。
改成不全量复算，就要显式决定：加载时验证什么、不验证什么、谁来兜底。
我的建议是：段级 CRC32 保留（3.21ms，证字节完整），叶子/根复算改成
`graph verify --deep` 显式触发，加载路径只做「结构可解析 + 段校验 + manifest 根比对」。
这样加载快，但**「加载即自洽」这条隐含保证消失**，必须写进 `docs/` 并在 receipt / 证明包里
说清验证级别。这是要拍板的，不是实现细节。

### 8.3 增量门禁：当前场景定义下数学上不可达

这是本轮最要紧的一条，比 78% 失效面更要紧。

| 场景 | 派生节点 | 总 p50 | 占全量 |
|---|---|---|---|
| D 零节点新源（**失效面为 0**） | 0 | 8.79ms | **9.7%** |
| B 改小源（5 节点） | 5 | 10.09ms | **11.1%** |

**失效面已经是 0 了，仍然 9.7%；改一个 5 节点的小源就已经 11.1%，超线。**
固定成本（`graphOf` 全排序 1.44ms + 全树 `merkleRoot` 5.60ms + 其余）本身就顶在 10% 线上。
所以「只把失效面做小」过不了门禁——这一点报告说对了。

**但还有一个报告没提的规格问题**：门禁写的是「单文件增量 ≤ 全量的 10%」。
`log.md` 一个文件装了 84.6% 的节点，于是「单文件增量」这个场景**测的是文件布局，不是算法**。
真实口袋里 log.md 是轮次日志，大概率也是最大源，所以这个场景会长期失真。

需要拍板的是（**不要自己改**）：

- **选项 1**：门禁场景从「单文件」改成「单块（block）」或「改动影响 ≤ N 个节点」。
  数字 10% 不变，但场景更贴近「小改动 → 小工作量」的原意。
- **选项 2**：场景不改，承认「单文件增量」在 log.md 主导的口袋里达不到 10%，
  把 10% 只作为「小源 / 单块」的口径，大源单独记录基准。

我倾向选项 1。理由：门禁的目的是约束算法，不是约束用户的文件怎么切。
但这等于改门禁口径，必须你点头。

**要过 10% 需要三件同时做**（报告的估算，我核了机制、没核估算）：
块粒度 `deps/v2`（失效面 1268 → 5–6）、增量 Merkle 根（4.1–6.4ms → 约 0.25ms）、
deps 增量维护（1.91ms → 约 0.2ms），合计 8.5–12.7ms → 估算 2.5–3.5ms ≈ 2.5%–4%。
其中后两件是**固定成本**，不依赖块粒度，可以先做；第一件依赖块局部性，见 §8.4。

### 8.4 整个 2.5%–4% 估算有一个单点依赖，而它还没验证

块粒度 `deps/v2` 的收益完全建立在「真实 derive 是块局部的」之上：
改一个 block，只失效该 block 派生的节点。

**这个性质到现在没有验证。** `tests/graph-incremental.js` 用的是合成 derive，
文件头自己声明「不证明真实 derive 路径」；真实 `buildNodeGraph()` 走新存储的字节稳定性也没验过。
如果真实 derive 不是块局部的（比如一个 block 改动会牵动别的 block 的派生），
`deps/v2` 的收益归零，2.5%–4% 的估算整个塌掉。

**所以下一步第一件事应该是这个测量，不是实现**：
在真实 derive 路径上，改一个 block，量出失效的派生节点集合。
它便宜、只读、且是 go / no-go 判据。

### 8.5 另外两条要记账的

- **编码器优化**（`canonicalNodeBytes` 23.6 → 6.4µs、边 18.3 → 4.5µs、2448/2448 字节相同）
  目前未入库。它同时加快冷重建、加载校验、增量三处，但**全量也变快，所以比值可能短期变差**。
  应该和增量三件一起排，不要单独上。字节相同那条必须做成测试锁。
- **门禁是按 p95 写的，而这台机器 p95 抖动 1.4–2.3 倍。** 报告的结论只依赖 p50，
  这对归因是对的，但**优化目标必须按 p95 定**，否则 p50 达标而 p95 仍红。
  建议基准加预热与更多采样（热查询 ≥200 次），并同时报 p50 与 p95。

### 8.6 六件待拍板的状态更新

| # | 事项 | 状态 |
|---|---|---|
| 1 | `engines.node` 分版本 | 未定，§4.1 建议不变 |
| 2 | 收编 4 个 schema 决策 + Claim 引用不变量 | 未定，§4.2 建议不变 |
| 3 | 收编切换 | 未定，建议仍是不切 |
| 4 | P2 定档 | **原结论被推翻**，改为 §8.2 的 a/b/c，顺序 b → a → 增量三件；a 需先定验证语义 |
| 5 | `graph-primitives` 真零 require | 未定，建议仍是不做 |
| 6 | receipt v2 接 `compileContract` | 未定，§4.6 建议不变（4 个文件、targets 不带 `lite/lib`、基线会变） |

**本轮新增三条待拍板**：

- §8.2 的 a 档：加载时验证到什么级别（这决定「加载即自洽」这条保证是否保留）。
- §8.3 的门禁场景：改成「单块 / 影响 ≤ N 节点」，还是保留「单文件」并接受大源不达标。
- §8.4 的块局部性测量：先做（我建议），还是直接按 `deps/v2` 开工。

### 8.7 门禁（我复验的最终树）

| 门禁 | 状态 |
|---|---|
| `node scripts/sync-core.js` | ok（44 files / 97 copies） |
| `node scripts/sync-yuan-quan.js` | ok（25 files） |
| `npm run lint` | ok（260 js） |
| `node tests/run.js` | **本机复跑通过**：669 项 ok、0 FAILED、EXIT=0、ALL TESTS PASS（6 分 38 秒） |
| 打包 | 104 文件 / 509.8 kB（基线 509.6，+0.2 在 1% 容差内） |
| 工作树 | 未 commit / push / tag |

**两条必须门禁仍然不达标，没有改数字**：热查询 p95 13.3–16.8ms（内存内）/ 104–174ms（冷进程），
要求 ≤5ms；单文件增量 84.7–92.1%，要求 ≤10%。

## 9. 已拍板：按最大收益排序（2026-12-06）

维护者授权按「最大收益」自行选择。本节是决定，§4 与 §8 的待拍板项以此为准。
原则：**不改门禁数字**；场景口径变更必须显式记录；风险低的先做；估算值不许当实测报。

### 9.1 关键事实（决定顺序的依据）

- `nodeLeafHash` 28.9µs 里，`canonicalNodeBytes` 占 24.9µs（86%），sha256 只占 4.5µs。
  **编码器是叶子哈希成本的主要来源**，所以编码器优化对「加载校验 / 增量 / 冷重建」三条路径同时有效。
- 编码器已验证：节点 23.6→6.4µs、边 18.3→4.5µs，**2448/2448 字节完全相同**。
  按此推算叶子哈希 28.9µs → 约 11.7µs，加载校验 75ms → 约 30–40ms，增量叶子段 66ms → 约 27ms。
  （这是推算，不是实测，必须实测确认。）
- 增量 A 场景 84.91ms 的构成：derive 0.55 + **叶子 66.10** + 根 4.33 + 其余 14.24。
  叶子段随失效面线性增长，所以只降固定成本救不了 log.md；只做块粒度也救不了 10% 线（固定成本已 9.7%）。
- 热查询门禁口径是内存内（`docs/BENCH.md`：0 源文件、0 派生），不是冷进程。
  内存内 11.85ms 里 `indexOf` 6.28ms，其中 `outEdgeSummary` 6.83ms（1347 次 sha256，只写缓存时需要）。

### 9.2 决定

| # | 事项 | 决定 | 理由 |
|---|---|---|---|
| 1 | 增量门禁场景 | **改成「单块 / 影响 ≤ N 节点」，数字 10% 不变**；「单文件（log.md）」降为记录基准，不再作为门禁 | `log.md` 单文件装了 84.6% 节点，「单文件增量」测的是文件布局不是算法。门禁原意是「小改动 → 小工作量」。必须在 ROADMAP §13.1 写明这是场景变更、日期与原因；两个口径都要报，不许只报好看的那一个 |
| 2 | a 档（加载验证） | **批准，形态是「写时验证 + 读时段 CRC + manifest 根比对」**；保留 `graph verify --deep` 做全量复算；receipt 与证明包标注验证级别 | 每次 CLI 调用都要付 75ms 复算，而写缓存是稀有事件——验证放写时更划算。放弃的是「加载即自洽」这条隐含保证，必须显式写进 `docs/`，不能默默改 |
| 3 | b 档（索引与摘要） | **批准**：`outEdgeSummary` 移出查询路径（写缓存时惰性算）+ 索引缓存 | 内存内热查询 11.85ms 里 6.83ms 是只写缓存才需要的数据。纯性能、不改语义。必须加测试锁：写出的缓存仍含正确摘要 |
| 4 | c 档（零拷贝查询） | **归 3.9** | 遍历占端到端 0.05%，1k 下没有收益 |
| 5 | 编码器单缓冲重写 | **批准**，字节相同作为硬锁 | 风险最低、收益面最广（见 §9.1）。锁：2448/2448 + 19 组黄金向量 + 图根与 `docs/BENCH.md` 逐字符相同 |
| 6 | 块粒度 `deps/v2` | **先验证再开工**（见 §9.3 第 0 步） | 全部收益押在「真实 derive 是块局部的」上，此性质未验证 |
| 7 | Yuan 收编 / receipt 接入 manifest / `engines.node` / 真零 require | **全部暂停**，不阻塞本线 | 这四条不挡 Quan 的门禁。收编另开一条线，等 Quan 3.8 门禁过；receipt 接入会改打包基线，等门禁过再排；`engines` 现在没有 3.8 需要的特性；真零 require 无收益 |

### 9.3 执行顺序（按收益/风险比排）

| 步 | 内容 | 收益 | 风险 | 完成判据 |
|---|---|---|---|---|
| **0** | **真实 derive 路径上的两项只读测量**：① 改一个 block，量失效的派生节点集合（块局部性）；② 真实 `buildNodeGraph()` 走新存储的字节稳定性 | 决定 6 是否成立 | 无（只读） | 给出块局部性成立/不成立的实测结论；②给出逐字节一致的证据。**不成立就停下报告，不要自己改门禁** |
| 1 | 编码器单缓冲重写 | 叶子哈希约 2.5×，三条路径同时受益 | 低（有字节锁） | 2448/2448 字节相同、19 组黄金向量过、图根不变、基准实测叶子哈希下降 |
| 2 | b：`outEdgeSummary` 移出查询路径 + 索引缓存 | 内存内热查询 11.85 → 约 5ms，冲热查询门禁 | 低 | 热查询 p95 ≤5ms（内存内口径，≥200 次采样 + 预热）；写出的缓存摘要仍正确（有测试锁） |
| 3 | 增量固定成本两项：增量 Merkle 根 + deps 增量维护 | 固定成本 8.79ms → 约 2.5ms | 中 | 零失效面场景 ≤3%；增量与全量逐字节一致仍成立 |
| 4 | a：写时验证 + 读时段 CRC + manifest 根比对 + `graph verify --deep` + 验证级别标注 | 冷加载 96ms → 约 21ms（编码器之后仍约省 30–40ms） | 中（语义变更，已批准） | 冷加载实测下降；`--deep` 仍能发现不自洽缓存（有测试）；文档写明验证级别 |
| 5 | 块粒度 `deps/v2`（仅在第 0 步成立时） | 失效面 1268 → 5–6 | 中 | 单块增量 ≤ 全量 10%；单文件（log.md）口径同时记录 |

**顺序理由**：第 0 步是 go/no-go；第 1 步风险最低且收益面最广，先做能同时降低后面每一步的成本；
第 2 步直接冲热查询门禁；第 3 步是固定成本，不依赖块局部性；第 4 步收益最大但改语义，
放在编码器之后做，因为编码器已经把它的边际收益压小；第 5 步依赖第 0 步。

**如果第 0 步测出块局部性不成立**：停下，报告，不要放宽门禁数字，交给维护者重定。
此时可选方向只有两个（都要拍板）：把门禁口径进一步明确为「失效节点数 ≤ N」并接受 log.md 单文件不达标；
或改成子树 Merkle 对齐块。**不要自己选。**

### 9.4 每步都要跑的

`node scripts/sync-core.js && node scripts/sync-yuan-quan.js && npm run lint && node tests/run.js`
（完整套件约 6.5 分钟）；基准 `node scripts/bench-graph.js`（默认不写盘），
剖析 `node tests/profile-graph.js`（只读，只写 `os.tmpdir()`）。

**汇报要求**：每步说清改了哪些文件、跑了哪些命令、实测数字、估算与实测的区别、有什么没解决。
门禁不达标就说不达标。

## 10. 追加：3.8 图存储已接主线（2026-12-06）

> 这一节只记录事实，不推翻 §9.2 的任何决定。§9.2 第 7 条暂停的四项仍未做。

**已落地**

- `shared/manifest.json` 新增 5 个文件：`graph-primitives.js`、`merkle.js`、
  `graph-store.js`、`derive-blocks.js`、`graph-store-bridge.js`；`targetsByFile`
  只给 `["lib"]`，**不进 `lite/lib`、不进 `lang/lib`**。`sync-core` 现为
  49 files / 102 copies。
- CLI / MCP 新增三个 action：`graph stats`、`graph merkle [--proof|--absent]`、
  `graph verify --deep`。三者共用 `lib/graph-store-bridge.js`；stats / merkle
  每次从当前 Markdown 现场派生、不写盘。
- 缓存落盘：`graph rebuild` 双写 `assets/graph.jsonl`（legacy 审计视图）与
  `assets/graph/`（`graph-store/v1` 的 manifest + strings / nodes / edges /
  adjacency / leaves / deps）。同一快照删掉重建逐字节一致。
- v3 查询面切换：`graph show` / `path` / `impact` / `lint` 读 fresh store；
  stale / corrupt 原地自愈；missing 现场派生但**不写盘**（创建缓存是
  `graph rebuild` 的显式动作）。`graph verify` 同时校验两个缓存，`--deep`
  逐叶复算并把缓存根与一次现场派生比对。
- 缓存图取 `createSnapshot(pocketDir).nodeGraph`，并把 Git 快照以
  `__snapshot__` 伪源并入 `sources`。这不是可选项：bridge 早先用裸
  `buildNodeGraph`，同一口袋只出 2 个节点（Event/File），而旧 `graph show`
  走快照出 13 个（含 11 个 Evidence）；缺 Evidence 的缓存图不能上线。
  新鲜度栅栏同时比 Markdown 源哈希与 Git `changedFilesHash`；读路径用
  `inspectWorkingTreeLight` 只跑一次 `git status`，不跑完整快照。
- 未切换：legacy `graph`（view）审计视图、`search --expand` / `why --expand`
  仍走 links 图与 `assets/graph.jsonl`。它们的节点 id 是 legacy 形态，迁到
  v3 需要 id 适配层，留到 3.9。
- 打包基线：主包 104 → **109 文件**、514.8 → **566.1 kB**（压缩后 +51.3 kB）；
  Lite 三项基线未动。
- 本机探针（非门禁）：212 节点 `writeStore` 181.6ms / fresh 16.7ms /
  missing 186.5ms；812 节点 455.4ms / 38.1ms / 402.8ms。Git 仓库内 fresh
  139.1ms（一次 `git status` 的代价）。

**测试**

- `tests/graph-store-commands.js` 7 项：stats 只读且不写旧缓存；merkle 包含 /
  不存在证明可离线校验；CLI 三个 action 的 root 一致；`--proof` 缺 id 退 1；
  rebuild 双写且删掉重建逐字节一致、段翻转被 verify 抓住；show 吃 store、
  缓存节点数与 `createSnapshot().nodeGraph` 相等、stale 自愈、missing 不写盘；
  Git 脏工作树（只改非口袋源文件）也会让缓存失效并改变根。
- `tests/mcp.js` 的 action 枚举同步为 11 个；`tests/help.js` 帮助文本仍逐字锁。
- 全量门禁（`sync-core` + `sync-yuan-quan` + `lint` + `tests/run.js`）通过：
  lint 检查 270 个 js，全部套件绿，含 7 项 store 命令测试。

**仍未做（与 §9.2 一致）**

- legacy `graph` 审计视图与 `search --expand` 的 v3 迁移（含 id 适配）。
- receipt v2 接 `compileContract`；Yuan 收编；`engines.node`；真零 require。
- Xi P1（`graph --as-of`、`visitedNodes/visitedEdges`）。
- `docs/QUERIES.md`（3.9 前置）。

## 11. 落地：Yuan 的 graph 回归已修（2026-12-06 晚）

> §10 里"5 个新模块不进 `lang/lib`"这一条**被本节的实测推翻**：
> `bin/context-pocket.js` 经 `sync-yuan-quan` 同步成 `lang/bin/quan-pocket.js` 后，
> 它的 graph 分支要 `require('../lib/graph-store-bridge')`，而 `lang/lib/` 没有
> 这 5 个模块，于是 Yuan 的 6 个 graph action 与 MCP 的
> `context_pocket_pocket_graph` 全部 `MODULE_NOT_FOUND`。

**改动**

- `shared/manifest.json` 的 `targetsByFile`：`graph-primitives.js`、`merkle.js`、
  `graph-store.js`、`graph-store-bridge.js`、`derive-blocks.js` 从 `["lib"]`
  改为 `["lib", "lang/lib"]`。**仍不进 `lite/lib`**，所以 Lite 与主包文件数不变。
  `sync-core` 由 49 files / 102 copies 变为 **49 files / 107 copies**。
- `lib/help.js` 的 HELP_GROUPS `graph` 摘要补 `stats` / `merkle` 与双缓存口径；
  `sync-yuan-quan` 把它同步成 `lang/lib/quan-help.js`，Yuan MCP 的
  `context_pocket_pocket_graph` 描述随之同步。`lang/lib/help.js` 本身只存
  Yuan 工作区工具描述，不需要改。
- `tests/lang.js` 新增一项：在同一 workspace 口袋上逐条跑
  `pocket api graph rebuild|stats|show|path|impact|lint|verify --deep|merkle --proof`，
  断言 store 根与 stats 一致、verify 两缓存 fresh、store 图含 Evidence 节点；
  再走 MCP `positionals:["stats"]` / `["verify","--deep"]` 对比同一 `graphRoot`，
  并锁住工具描述里出现 `stats` 与 `store`。把 `lang/lib/graph-store-bridge.js`
  临时改名后该项必红（已实测 34 passed · 1 FAILED）。

**实测**

- Yuan CLI：`graph rebuild/stats/show/path/impact/lint/verify/merkle` 全部退 0；
  与 Quan 在同一口袋上对照，`verify --deep` 的 stale→rebuild→fresh 行为一致。
- Yuan MCP：6 个 action `isError` 均不为 true；`stats` 与 CLI 同根。
- 打包：主包 **109 文件 / 566163 字节**（help 摘要变长 +15 字节）；
  Yuan 包 94 → **99 文件 / 470751 字节**。`lite/tests/metrics.js` 的主包体积
  基线 566.1 → 566.2，文件数基线不动。
- 全量门禁通过：`sync-core`（107 copies）+ `sync-yuan-quan`（25 files）+
  lint（275 个 js）+ `tests/run.js` 全套绿（lang 35 passed）。

**仍未做**

- 收编（双跑报告 §9 的 4 个 schema 决策）仍暂停，`lang/lib/workspace-graph.js`
  仍依赖 `parsePocketAll` / `deriveLinks`。
- 工作区级 store 面（`workspace graph status`）与跨口袋重叠报告（`workspace overlap`），
  见 `docs/PLAN-3.8-FOLLOWUP.md` 的 B1 / B2。

## 12. 追加：C 档与 B3 已落地（2026-12-06 晚）

**C1 `context --schema`**

- `lang/lib/workspace-graph.js` 新增只读 `describeSchema(root)`，不构建、不写盘。
- 词汇表逐条核自代码：节点 8 类（`T`/`ADR`/`R`/`correction`/`file`/`tag`/`pref`/`K`），
  边 22 类（`links-core` 的 14 种 + `x-ref`/`updated-in` + 四组派生边），scope 为
  `intra`/`cross`。缓存存在时附版本、生成时间、节点边计数与实测类型分布。
- 入口：CLI `context --schema [--json]`；MCP `context_pocket_context`
  `action="schema"`（只扩 action 枚举，**不新增工具名**，48 个工具数不变）。

**C2 命令面映射锁**

- `tests/lang.js` 两条：12 CLI 命令 ↔ 48 MCP 工具的集合一致性（含
  `lang/lib/quan-help.js` 与 `lib/help.js` 逐条 deepEqual、37 个 pocket 工具命名规则、
  `edition.json` 的 12/48）；以及静态解析 `quan-pocket.js` 的 40 条
  `require('../lib/…')`，断言全部能在 `lang/lib` 解析且副本与 `lib/` 逐字一致。
- 判据已验证：临时改名 `lang/lib/graph-store-bridge.js`，两条同时变红后复绿。

**B3 版本标识与确定性**

- `WORKSPACE_GRAPH_VERSION` 由整数 `3` 改为字符串 `'workspace-graph/v4'`。
  旧整数缓存被 `readWorkspaceGraph` 识别为不匹配并原地重建，不做静默兼容——
  这是破坏性变更，但缓存是派生数据，重建成本可接受。
- `workspace-graph.js` 的 `localeCompare` 调用清零（7 行 8 处），改用
  `graph-primitives.compareByCodePoint`，与 Xi 同一语义；排序不再随 ICU 版本漂。
- 测试锁：字符串版本落盘、节点/边码点序、同源二次构建字节不变、
  版本改回 `3` 必须重建、比较器对代理对按码点排序。

**门禁与体积**

- 全量绿：`sync-core` 107 copies、`sync-yuan-quan` 25 files、lint 275 个 js、
  `tests/run.js` 全套（lang 39 passed）、`lite/tests/run.js metrics` 通过。
- 主包 109 文件 / 566585 字节（C2 的 COMPATIBILITY 说明 +422 字节，B3 不影响主包）；
  Yuan 包 99 文件 / 472327 字节。

## 13. 追加：B1 工作区级 store 面 + 一个 Quan 侧回归修复（2026-12-06 深夜）

**B1 `workspace graph [--deep]`**

- `lang/lib/workspace-graph.js` 新增 `storeStatus(root, {deep})`：遍历工作区清单，
  逐口袋 `readStore()`；fresh 附 nodes/edges/graphRoot/leafCount/gitHead，stale 附
  reason，corrupt 附 issues。`--deep` 再跑 `verifyStore({deep:true})`，
  inconsistent / tampered 会覆盖浅查结论。
- `ok` = 没有 corrupt / inconsistent / tampered；missing 与 stale 不算失败，退 0。
- 入口：CLI `workspace graph [--deep] [--json]`；MCP `context_pocket_workspace`
  `action="graph"` + `deep`。**不新增工具名**，仍是 48 个工具 / 12 个命令。
- 只读：不建缓存、不修缓存。建缓存仍只由 `pocket <name> graph rebuild` 触发。

**顺带修掉的 Quan 侧回归（阻塞级）**

- 现象：任何带 ADR 的口袋，`graph rebuild` / `stats` / `verify` 全部退 1，
  `E_DERIVE_BLOCKS_INCOMPLETE: 1 node(s), 0 edge(s) unclaimed`。
- 根因：bootstrap 模板的 `decisions.md` 自带示例标题
  `## ADR-1 · <title, e.g. "Use Express over NestJS"> · T<n>`。`decisionsSpec`
  见到"像 ADR 但不规范"的标题就整文件退化（块表为空），`adr:ADR-1` 事件节点
  因此在 `attribute()` 里找不到归属单元。
- 修复：`shared/derive-blocks.js` 新增 `degradedHome()`。仅当该源**确实退化**
  （文件存在、块数为 0）时，才把 `T*` / `adr:ADR-*` / `req:R*` / `k:K*` 锚点
  归到整文件单元；文件有块但 id 对不上仍按未归属报错——不掩盖真问题。
- 为什么门禁没抓到：既有夹具都在 derive-blocks 层直接造块，没有"带 ADR 的真实
  口袋走 rebuild"这条路径。
- 判据：最小 ADR 口袋 rebuild 退 1 → `ok:true`（12 节点 / 0 边，`verify --deep`
  fresh）；`tests/derive-blocks.js` 新增"非规范 ADR 标题 → 整文件退化但 ADR 节点
  必须被认领"；`tests/lang.js` 新增 `workspace graph` 四态 + MCP 同源。

**门禁与体积**

- `node scripts/sync-core.js --write` 更新 2 个文件（`lib/derive-blocks.js`、
  `lang/lib/derive-blocks.js`）；此后 `sync-core` 无漂移。
- 全量绿：`sync-core` 49 files / 107 copies、`sync-yuan-quan` 25 files、
  lint 275 个 js、`tests/run.js` 42 个套件块 698 条全过（lang 40 passed）、
  `lite/tests/run.js metrics` 通过。
- 主包 109 文件 / **566995 字节**（基线 566.6 → 567.0，derive-blocks 修复 +410 字节）；
  Yuan 包 99 文件 / **474023 字节**。

## 14. 追加：B2 跨口袋重叠报告（2026-12-07 凌晨）

**口径**

- 只读：现场 `buildStore` 派生每个口袋的图，**不读也不写** `assets/graph/`；
  不建工作区图缓存，不产生边，不进 `--expand` 证据链。
- 断言节点：`Claim` + 没有对应 Claim 的 decision 类 `Event`。requirement 的
  Event 与 Claim 同文，不重复；decision 同时有 Claim 时只取 Claim（正文更全）。
- 文本 = `label` + 对应源块正文（`requirements.md#R1` / `decisions.md#ADR-1`）。
  只拿标题时 3-gram 太少、MinHash 没信息，正文才让 0.85 这个阈值有意义。
- 相似度：NFKC + 小写后按码点取 3-gram；128 置换 MinHash 提供候选，精确
  Jaccard 复核。报告同时给 `minhash` / `jaccard` / `confirmed`，不把估算当结论。
- 排序：输出按 `(a, b, idA, idB)` 码点序；截断按 jaccard 降序取前 `limit`
  （默认 20，0 = 全量），`total` 与 `truncated` 如实报。
- 缺口径：缺口袋或派生失败进 `skipped`，报告仍输出其余结果，但 `ok:false`、exit 1。

**入口**

- CLI `workspace overlap [--min-similarity <n>] [--limit <n>] [--json]`。
- MCP `context_pocket_workspace` `action="overlap"` + `minSimilarity` / `limit`；
  不新增工具名，12 命令 / 48 工具不变。

**实测**

- 两口袋各 3 条同文断言（2 需求 + 1 ADR）：3 对全部 `minhash 1 / jaccard 1 /
  confirmed`；`--limit 1` 为 `shown 1 / total 3 / truncated true`，`--limit 0` 全量。
- 单口袋：`pairs: []`、total 0、exit 0；注册但缺目录：`skipped` + exit 1。
- 同一快照两次 `--json` 输出逐字节一致；跑完两口袋均无 `assets/graph/`、
  无 `.contextpocket/workspace-graph.json`。
- `Claim` 的 id 是内容哈希：同文断言在两个口袋里 id 相同；报告只代表当前快照，
  不提供稳定引用。

**测试**

`tests/lang.js` 新增 `yuan: workspace overlap reports cross-pocket assertions read-only`：
同文需求成对、单边 ADR 不成对、四种只读断言、逐字节确定性、limit 截断、
人类可读标题、MCP 与 CLI 同 summary。lang 套件由 40 → **41 passed**。

**门禁与体积**

- 全量绿：`sync-core` 49 files / 107 copies、`sync-yuan-quan` 25 files、
  lint 275 个 js、`tests/run.js` 42 个套件块 **699 条全过**、Lite metrics 通过。
- 主包 109 文件 / **566995 字节**（B2 只动 `lang/`、`tests/`、文档，基线 567.0 不变）；
  Yuan 包 99 文件 / **477455 字节**。

## 15. 追加：schema v4 / canonicalization v2 实施收尾（2026-12-07）

> 本节只记录 §4.2 已批准的四条 schema 决策落到代码之后的状态、实测与一处修复。
> **收编切换、`engines.node`、receipt v2 接 `compileContract`、发版都没有动**（§9.2 第 7 条仍然有效）。

**落地的字段变更**

- `NODE_GRAPH_SCHEMA` / `GRAPH_SCHEMA` → `node-graph/v4`，`CANONICALIZATION_VERSION` →
  `canonicalization/v2`，`PROJECTION.graph` → `node-graph/v4`。旧缓存因版本不匹配重建。
- 节点新增 `occurredAt`（epoch day，可空）；边新增 `occurredAt` / `span`(`intra|cross`) /
  `basis`（可空）。`scope` 在规范化层显式拒绝 `intra` / `cross`（`E_CANON_ENUM`）。
- tag / pref 仍是注记：不产出 `tag` 节点 / `tagged` 边，不映射到 `Rule`，
  单口袋图测试锁住"不生成 Claim / Evidence"。
- 跨口袋 `x-ref` 不得指向 `Claim`：Yuan 的 workspace 缓存读侧校验目标类型，
  不合法就返回 null 触发重建（`tests/lang.js` 有对应夹具）。

**`occurredAt` 的映射规则（逐条实测，6 个夹具）**

| 输入 | 结果 | 说明 |
|---|---|---|
| `WHEN: 2026-11-01 → 2026-11-03` | 20758（2026-11-01） | 区间取起点日 |
| `WHEN: 2026-11-02 (day)` | 20759 | 只有天就取那一天 |
| `WHEN: stated: 上周三下午` | `null` | 原话不换算 |
| 没有 `WHEN` / `CP-EVENT` | `null` | 不拿轮次号或 mtime 顶上 |
| `CP-EVENT at: 2026-12-03T20:30:00+08:00` | 20790（UTC 12-03） | 带时区取 UTC 日 |
| `CP-EVENT at: 2026-12-03T00:30:00+08:00` | 20789（UTC 12-02） | 跨 UTC 日会退一天 |

`recordedAt` 的轮次语义未动：上面 6 个 Event 的 `recordedAt` 仍是 1–6。
`tests/node-graph.js` 的 `occurredAt follows WHEN day/range/text and CP-EVENT zones`
把这张表整条锁住。

**修掉的一处构造路径不一致**

- `orderEdge()`（`buildHypothesisOverlay` 用的第二条边构造路径）把缺省字段补成 `null`，
  而 `span` 在 schema 里是**非空枚举**。同一条边因此在 overlay 路径是 `span: null`、
  在 store 路径（`projectEdge`）直接 `E_CANON_KEY_FIELD` —— 形状对不上。
  已改成从 schema 取缺省（`intra`），`tests/scenario-analysis.js` 现在会对每条假设边
  真跑一次 `projectEdge()`，不再只断言字段存在。
- **未修的同类问题（记录在案）**：overlay 节点的 `contentHash` 仍是 `null`，而 spec 缺省是
  `''`，所以 overlay 节点不能直接 `projectNode()`。这是 v3 就有的形状，改它会动
  `scenario` 的用户可见 JSON，且不属于 v4 的四条决策，本轮没动。

**`graph-store` 冻结字节数按 schema 分档**

- 1,110,277（v3）→ **1,202,975**（v4）。断言改成按 `manifest.graphSchema` 查表：
  schema 再升一版查不到就红，不会拿旧常数蒙混过关。
- 另加一条归因锁：把每条 v4 记录投影回 v3 字段表，逐条量差值，必须正好是
  **18 B/节点**（`occurredAt` 键 17 + null 1）与 **54 B/边**（`occurredAt` 18 +
  `span` 键 11 + `'intra'` 12 + `basis` 键 12 + null 1），并断言夹具里 0 个节点带真实
  日期、0 条边偏离缺省。差值与冻结总数因此互相印证，不是换一个常数了事。
- 交叉核对：1,202,975 与 `docs/BENCH.md` 的「序列化总字节」**逐字节相同**
  （同一个 `appendOneTurn` 夹具）；图根由 `tests/canonicalization.js` 对 `docs/BENCH.md`
  逐字符锁死。

**文档一致性**

- 更新：`CONTEXT-RUNTIME.md`（Node Graph v4、`occurredAt` / `span` / `basis`、tag/pref 注记）、
  `CANONICALIZATION.md`（19 组黄金向量、`span` 纳入 enum 校验）、`GRAPH-VERIFICATION.md`
  （legacy 视图迁 `node-graph/v4`）、`ROADMAP.md`（§5.3 兼容矩阵、术语表、架构分层、
  proof packet / manifest 示例改为 v4；3.11 / 3.12 的"升 v4"重编为 **v5**；
  §6.6 与 §13.1 按 v4 重填实测）、`WORKSPACE-GRAPH-DUALRUN.md`（顶部注记：测量是
  v3/v1 口径，**没有**在 v4/v2 重跑）、`CHANGELOG.md`（3.8 未发布条目）。
- 代码注释 / 用户可见文本：`graph-primitives` 的 `recordedAt` 说明、`workspace-graph`
  的命名规则与 `describeSchema` note、Yuan `context_pocket_context` 的工具描述。
- 保留的历史内容：`ROADMAP` §1–§2 的 v3"现状"（顶部已加日期注记）、
  `PLAN-3.8-FOLLOWUP` 的 B3 记录（头部已声明"下文的 v3 记录是当时的基线"）、
  `DECISIONS` §2 的 `canonicalization/v1` 数字（已加"当时版本"注）。

**门禁（本机实测）**

- `sync-core` 49 files / 107 copies、`sync-yuan-quan` 25 files、lint 275 个 js。
- `tests/run.js` 42 个套件块 **702 条全过**（EXIT=0，无 FAILED）；`node tests/run.js lang` 41 passed；
  `lite/tests/run.js metrics` 通过。
- 主包 109 文件 / **569064 字节**（基线 567.0 → 569.1，只涨文档）；
  Yuan 包 99 文件 / **478517 字节**（工具描述与 `describeSchema` note 变长）。
- 单套件：canonicalization 25、node-graph 9、graph-store 27 + commands 7、
  memory-snapshot 8、graph-primitives 19、graph-receipt 11、scenario-analysis 5。

**仍未做（等单独拍板）**

- 收编切换与四个旧 id 消费者迁移；双跑在 v4/v2 上重测并要求逐条对齐。
- receipt v2 接 `compileContract`（4 个文件进 manifest、`targetsByFile` 不含 `lite/lib`）。
- `engines.node` 分版本与 CI 的 14 / 16 job。
- 3.8 发版（版本号仍是 3.7，未 commit / push / tag）。

## 16. 追加：receipt v2 接主线 + 3.8 一段发（2026-12-09）

> 本节记录两件事：`receipt v2` 接进 `compileContract`（代码已改，门禁已过）；
> 维护者决定 **3.8 一段发**，不设 3.8.1，收编线留在 3.8 内完成。
> 详细论证见 `docs/dev-notes/handoff/DECISION-MEMO-3.8-CLOSEOUT.md`。

### 16.1 receipt v2 接进 `compileContract`（已落地）

- `shared/manifest.json` 只加了 **1 个**文件：`graph-receipt.js`，`targetsByFile` 为
  `["lib", "lang/lib"]`，不进 `lite/lib`。§4.6 写的「4 个文件」是过时的：
  `graph-primitives` / `merkle` / `graph-store` 早在清单内。
- `compileContract` 在 v1 回执构造完成后调用 `upgradeReceipt`，产物带
  `v: 2` / `kernel` / `canonicalization` / `graphRoot` / `leafCount` / `proofs` / `verification`。
- 三条口径：
  1. 被证明的图 = 本次算作用域用的那张图（`options.graph` 注入什么就证明什么，禁止传假设图）；
  2. `verification.level = 'constructed'`（图是本次进程派生的）；
  3. `prevReceiptHash` 恒为 `null` —— 回执账本不存在，不造链。
- `proofNodeIds`：取硬约束的 `eventId`，**先按 `id` 或 `legacyId` 映射成图节点 id**
  （`T4` → `event:T4`），去重、按码点序、截断到 8 条。不映射会退化成 exclusion 证明，
  技术上验得过但语义是假的（证明「一个不存在的 id 不在图里」）。解析不到就不建证明。
- 门禁：`sync-core` 50 files / 109 copies、`sync-yuan-quan` 25、lint 277、
  `tests/run.js` 全套通过、`tests/run.js lang` 41、`lite/tests/run.js` 25/8/12/1。
- 基线：主包 109 → **110 文件**、569.1 → **576.8 kB**（容差未动，仍是 `max(2.0 kB, 1%)`）。
  Xi 三项基线（34 文件 / 138.3 kB / 20 模块）**未动**。
- 新增测试：`tests/context-contract.js` 两条（v2 可离线验证 + v1 兼容）。
  `tests/graph-receipt.js` 的 11 条改为用 `v1Of()` 还原真 v1 再测升级 ——
  3.8 之后现场已经造不出 v1 回执，不还原就测不到「追加式」。

### 16.2 3.8 一段发（维护者决定）

- **不设 3.8.1**。收编线（6 项中的 4 项 + 遍历收敛锁 + `GRAPH-SCHEMAS.md`）在 3.8 内做完再发版。
- 因此 `ROADMAP` §4.2「3.9 依赖 3.8 全部验收」不需要例外条款。
- 代价：发版窗口由收编决定，而不是由已完成的 90% 决定。已完成的 Quan 存储/Merkle/性能线、
  Xi `--as-of`/预算上报、Yuan A/B/C 先留在树上，不发中间版本。
- 收编前必须先拍第 5 个 schema 决策：工作区图分**规范层（v4，参与 `graphRoot`）**
  与**注记层（`tag` / `pref` / `K` + 6 组派生边 + 4 条知识边，不进规范字节）**。
  理由是 v4 的 `NODE_TYPES` / `EDGE_TYPES` 对这 11 个类型没有落点，而 §4.2 的四个
  已批准决策从未覆盖它们（memo §0.3）。

### 16.3 本轮更正的三处文档事实

1. `npm run verify-format` 原本不存在（`scripts/verify-format.js` 在，但没接 script）。
   已在 `package.json` 补 `"verify-format": "node scripts/verify-format.js"`。
2. `ROADMAP` §6.6 的 Yuan 三条（缓存栅栏、整数缓存重建、12↔48 映射）**早就有测试锁**，
   本轮只补勾选与证据位置，没有改代码。
3. 体积口径：`lite/tests/metrics.js` 解析 `npm notice package size`，
   不是 `npm pack --dry-run --json` 的 `size` 字段（两者差 19 kB 量级）。引用时别混。

## 17. 追加：工作区图切到 v5（规范层 + 注记层），2026-12-10

> 落实 §16.2 拍板的第 5 个 schema 决策。代码、文档、测试同时落地，门禁全绿。

### 17.1 改了什么

- **缓存串** `workspace-graph/v4` → `workspace-graph/v5`。v4 时代工作区图说的是 legacy
  词汇，而 `node-graph/v4` 是另一套；两个「v4」指不同东西，是收编期最容易误读的地方。
- **规范层**：`buildPocket` 走 `createSnapshot(pocketDir).nodeGraph`，不再 `deriveLinks` +
  `parsePocketAll`。节点 id 变成 `pocket:event:T<n>` / `pocket:file:...` /
  `pocket:claim:<hash>` / `pocket:evidence:file:...`。
- **注记层**：`tag` 来自 `Event.provenance.tags`（不二次解析 log.md）；`pref` 来自
  `parser.parsePreferences`；`K` 来自 `knowledge/index.md`；`x-ref` 来自 `parseLogAll`
  的块正文。每节点/每边带 `layer`。
- **删除**：`qualifyNode` / `qualifyEdge` / `buildPreferenceNodes` / legacy `NODE_TYPE`，
  以及 `parsePocketAll`、`deriveLinks` 两条 require。
- **跨口袋引用**：`x-ref` 目标只允许 `Event` / `File`；指向 `Claim` 的缓存整份作废重建。
- **遍历**：`workspace-graph.js` 只剩 `graph-core.expandByDate` 一处；`node-graph.js`
  没有遍历。`graph-query.js` 的 `findPath` / `impact` 与 `links-core.expandGraph` 是
  另外两处独立实现，各有不能合并的理由（direction/route、quan 的 T-id 判活），不在本条。

### 17.2 代价与放弃的保证

1. **工作区图的 `graphRoot` 只覆盖规范层**，注记层不可证明。这是刻意的：
   `GRAPH-VERIFICATION.md` §5.2 已写明。
2. **消费者按图解析 id，不再自己拼**。四个消费者（`seedIdsFromSearch` /
   `seedIdsFromStatus` / `knowledgeSourceNodeId` / `resolveAsOfDate`）用别名表
   （`rawId` / `legacyId` / 去掉 `event:` 的形态）解析；解析不到退回 legacy 形态。
   放弃的是「id 形态永远不变」的假设 —— 换来的是切换不会静默变空。
3. **双跑的语义变了**。切换前比「legacy vs v4」，切换后比「工作区图 vs 每口袋独立投影」。
   后者更强：它同时锁住「工作区没自己再派生一套」与「注记层没漏进规范层」。
4. **Evidence 节点进工作区图**（每个源文档一个）。图比以前大，但这是 v4 投影本来的形状；
   缺了它，工作区图与 store 里的图就不是同一张。

### 17.3 验证判据

```text
node scripts/sync-core.js                 # 50 files / 109 copies
node scripts/sync-yuan-quan.js            # 25 files
npm run lint                              # 278 js
node tests/run.js                         # 全绿
node tests/run.js lang                    # 46 passed
node lite/tests/run.js                    # 25 / 8 / 12 / 1
node scripts/dualrun-workspace.js --strict  # 退 0
npm pack --dry-run --loglevel=notice      # 111 files / 583.3 kB
```

双跑实测：规范层 38 节点 / 14 边与每口袋投影逐条相同；注记层 9 节点 / 16 边；
派生边 9 条六组齐全；规范化失败 0；待查 0。

### 17.4 回滚

把 `WORKSPACE_GRAPH_VERSION` 改回 `workspace-graph/v4` 并恢复 `buildPocket` 的
legacy 实现即可 —— 但那需要把已删除的五个函数一起恢复，代价大于收益。更实际的回滚是
**回退这次提交**：缓存是派生物，旧版本代码读到 v5 缓存会因版本不符直接重建。
