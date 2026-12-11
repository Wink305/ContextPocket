# derive 的块契约（3.8 第 5 步）

> 状态：已实现并接入 `shared/graph-store.js` 的 `deps/v2`。本文只描述**契约**与
> **实测**，不重复决策（见 `docs/DECISIONS-3.8.md` §9.2 第 6 条、§9.3 第 5 步）。
> 门禁数字一个都没改；不达标的地方在 §8 明说。

## 1. 为什么需要块契约

`deps/v1` 的失效单位是**文件**。`log.md` 一个文件装了合成夹具 84.6%、真实夹具 44.5%
的节点，所以「改一轮」会被放大成「改半个图」——`docs/BENCH.md` 里单文件增量
113.42ms / 全量 130.59ms = 86.9%，门禁要的是 ≤10%。

第 0 步实测（`docs/PROFILE-3.8-BLOCK-LOCALITY.md`）：在真实 derive 上改一个 block，
失效面是 1–5 个节点、中位 2。块局部性成立，所以把失效单位从 `(source)` 改成
`(source, blockKey)` —— 但前提是 derive 能**说出**「这个块影响哪些记录」。

## 2. 接口

derive 是一个函数，可以带两个可选能力：

```js
derive(sources, names, hint?) -> { nodes, edges, units? }
derive.blocks(sources, name) -> [{ key, hash }]      // 可选
```

- `hint.blocks`：`Map<source, Set<blockKey>>`，store 告诉 derive **哪些块是脏的**。
  给了就只需要产出这些块的记录；干净块的记录按单元契约不可能变，旧状态里已经有。
  不给 / 不认识的 derive 照旧全量派生 —— 提示是优化，不是正确性前提。
  一个例外：脏块带跨块 `corrects` 时，被更正块的记录也要一起产出（它自己的块没脏，
  但 status / validTo / 出边会变）。

- `blocks`：块清单。`key` 是块标识（`T100` / `T100-fix` / `ADR-3` / `R5` / `K7`），
  `hash` 是块字节的 `sha256:<hex>`。`''` 保留给「整文件」单元，`blocks` 不许返回它。
- `units`：派生结果携带的单元表。每个单元是

  ```js
  { source, blockKey, blockHash, nodeIds: [...], edgeIds: [...] }
  ```

  语义是**影响集合**，不是产出集合：这个块的内容变化会让哪些记录的字节变化。
  一条记录被几个块影响，就出现在几个单元里。

`units` 可以只报**这次真正派生过的单元**（拿 `hint` 时就是脏块 + 闭包目标块）；
store 按 `(source, blockKey)` 与旧表归并，干净块的单元原样沿用。只要有一个单元，
store 就按块粒度失效；没有 `units` 就走 `unitsOf()` 的整文件兜底。

## 3. 块边界

| 源 | 块 | key | hash 覆盖 |
|---|---|---|---|
| `log.md` / `log-archive.md` | 一个 `## T<n> · …` 块 | `T<n>`；同一 turn 的 `- fix:` 块加 `-fix`，重复再 `#2` | trim 后的块文本（首行到下一块前，不含尾部空行） |
| `decisions.md` | 一个 `## ADR-<n> · … · T<n>` | `ADR-<n>` | 块文本 |
| `requirements.md` | 一条 `- [ ] R<n> …` | `R<n>` | **状态标题 + 条目文本** |
| `knowledge.md` | 一条 `## K<n> · …` | `K<n>` | 块文本 |
| 其它 / 解析不了的形态 | 整文件 | `''` | 整个文件 |

两处细节是踩过的坑：

- **requirements 的 status 在块外**（`## Open` / `## Done` / `## Cancelled`）。
  hash 必须把状态标题并进去，否则「Open 移到 Done」会被判定成没改。
- **尾部空白不计**。否则追加一块会把最后一块的 hash 改掉，`blockProbe` 每次
  都多报一个脏块。实测 200 块追加 0/200 变。

## 4. 归属规则

`shared/derive-blocks.js` 的 `attribute(sources, graph)` 把每条记录归到
`(source, blockKey)`：

1. **锚点节点**：`Evidence(source-file)` → 整文件单元，标签指向哪个源就归哪个；
   `Evidence(git-snapshot)` → `__snapshot__`；`legacyId` / `provenance.node`
   命中 `T<n>` / `adr:` / `req:` / `k:` 的，归对应块。
2. **File / Test / Workflow / Symbol / Commit**：看「谁指向它」的边。优先
   `source-document`，否则 from/to 同源时归该源的块，再退 `tId`。
3. **剩下的**按 `node.source` 退整文件单元 —— 宁可多算，不能让记录没有归属。
4. **边**：按 `edge.source` 的文件 + 端点 home 归属；存在性闭包只对非 `''`
   端点生效（整文件单元不背「目标被删」的账）。

每个源、每个块都先建一个**空单元**，没有记录的块也在表里 —— 否则脏检查会
把「块从有记录变成空」误判成没变。

## 5. 跨块闭包

`Corrects` / `Supersedes` 是块与块之间的依赖，必须并进**发起方**的单元：

- `T20 Corrects T19`：T19 的 Claim 记录（血缘 / `validTo`）与它产出的全部边
  （`validTo`）并进 T20 的单元。T19 的 Event 与 File 节点**不**并 —— 实测它们
  的字节确实不变。
- `ADR-3 Supersedes ADR-2`：被取代 ADR 的 Event（status / `validTo`）与 Claim
  并进 ADR-3 的单元。

闭包只覆盖**同一次派生里报出的源**。跨**源**的更正（`log.md` 的块更正
`decisions.md` 的块）没有实现：store 的契约检查会当场报 `E_STORE_UNITS`，
不会静默算错。真实夹具里没有这种形态（Corrects 都在 log 内、Supersedes 都在
decisions 内）。

## 6. 退化

没有 `blocks()` 的 derive：`blockProbe` 只返回 `''` 一个条目，`unitsOf()` 把该源的
全部产出记成一个整文件单元 —— 等价于 `deps/v1` 的粒度。这条路径有测试锁：
`tests/derive-blocks.js` 用同一份真实图分别走「无块契约」与「块契约」，断言
`strings/nodes/edges/adjacency/leaves` 五段**逐字节相同**（只有 deps 布局不同）。

## 7. 存储侧 deps/v2

`state.deps = { schema: 'deps/v2', units, nodeToSources }`。

- **脏检查**：先比整文件 hash，没变直接跳过（块 hash 必然不变）；变了才
  `blockProbe` 逐块比 hash，得到脏单元 `(source, blockKey)`。
- **块级派生提示**：脏单元聚成 `hint.blocks = Map<source, Set<key>>` 传给 derive；
  derive 只产出这些块（+ 闭包目标块）的记录。干净块的记录留在状态里不重算。
- **失效面**：脏单元的**旧影响集 ∪ 新影响集**。只有这个并集里的记录会重落地。
- **落地**：赢家规则与全量一致 —— 同一 id 的认领源里源名码点序最大的写最后；
  它脏就重新落地，它没换且旧记录还在就沿用。认领表只给被触碰的记录建：
  扫一遍旧单元（脏源的旧认领作废），不走全表反向索引。
- **依赖表按 (source, blockKey) 归并**：旧表里没被新单元覆盖的条目留下，两边都已
  排序，线性归并 —— 不整表重排，也不整段替换脏源（那会丢掉干净块的单元）。
- **反向索引惰性化**：增量不维护 `nodeToSources`，`deps` 上挂 getter，真读
  （deep verify / 写盘 / 外部查询）才从 units 反推一次并缓存。写盘时键按 id
  排序，补丁式增量与全量重建的字节才相同。
- **契约检查**：脏块的单元声称的每个 id 必须在本轮产出里，缺一个就
  `E_STORE_UNITS` 当场失败 —— 「只报直接产出、没报闭包」的 derive 会被抓住。
- **写缓存**：`verifyDepsAgainstTables()` 校验 schema、单元形状、重复
  `(source, blockKey)`、id 必须在表里、全表覆盖、`nodeToSources` 与 units 一致。
- **克隆**：本次没碰的记录表（节点/边/叶子）直接共享上一版，只复制真正会写的
  那一张；被删除的叶子在落地时逐个删，不扫全表。

## 8. 实测（本机 Windows / Node 22）

真实夹具（200 轮 log + 30 ADR + code-map，`tests/profile-block-locality.js`）：

- 530 节点 / 578 边，241 个单元，`assertComplete` 通过，归不到源的记录 0 / 0。
- 单块失效面 1–5 节点（中位 2）。
- 序列化 → 反序列化 → 再序列化逐字节相同；增量与全量逐字节一致；store 根 ==
  primitives 根。真实 derive（`createSnapshot`）本身约 250ms，所以这条路径的
  `updateState` 267ms 里绝大部分是重新派生，不是存储 —— 它证明正确性，不用于门禁。

合成夹具（`scripts/bench-graph.js`，1k 节点，200 采样 + 预热，`docs/BENCH.md`）：

| 场景 | p50 | 占冷重建（76.55ms） | 门禁 |
|---|---|---|---|
| 单块增量（gist，影响 6 节点） | 3.15ms | **4.1%** | ≤10%，达标 |
| 单块增量 + 跨块闭包（影响 7 节点） | 3.57ms | 4.7% | 同上，达标 |
| 单文件增量（追加一轮，记录基准） | 16.59ms | 21.7% | 不作门禁 |
| 全量对照 | 78.22ms | — | — |

10k 档（5 采样）：单块增量 31.53ms / 冷重建 814.18ms = **3.9%**（闭包 32.97ms，4.0%），
门禁 ≤5%，达标。单文件 158.03ms（19.4%，记录基准）。

改动前的同口径：1k 单块 8.64ms（13.0%）、10k 101.02ms（16.3%）。两档都降了约 60–70%。

**数字的波动要说清楚**：这台机器上冷重建 p50 在 520–815ms 之间跳（同一份代码、
同一组采样跑两次，10k 冷重建可以差 50%），单块本身的 p50 倒是稳定在 30–32ms。
以冷重建 522ms 的那次算，10k 单块是 30.0ms = 5.7%，**贴着 5% 线**；以本轮
`--write` 那次（814ms）算是 3.9%。结论按 `docs/BENCH.md` 的当次记录报，但 10k
的余量并不厚 —— 想稳过需要再砍掉 `derive.blocks` 的逐块 hash（3.5ms）或状态克隆
（约 3ms）里的一块，属于下一轮的事。

**为什么从 13–16% 降到 4% 左右**（剖析实测）：单块改动的固定成本重新回到 O(影响面)
附近，而不是 O(脏源)：

1. derive 只派生脏块（`hint`），10k 的 `log.md` 不再整源重算（原 57ms → 0.6ms）。
2. deps 表按 `(source, blockKey)` 线性归并，不整表重排；反向索引惰性化
   （10k 省掉 6ms 的全量拷贝）；认领表只扫被触碰的 id。
3. 状态克隆只复制本次会写的表（节点/边/叶子按需共享），叶子重算只收被触碰节点的出边。
4. 还剩下的固定成本：`derive.blocks` 逐块 sha256（10k 2000 块约 3.5ms）、
   一张被复制表的 `new Map`（约 1.3ms）、块 hash 之外的全源 hash、以及 GC。

序列化总字节变大：整文件单元 1053674 → 块单元 1110277（+56603，约 +5.4%，差值全在
`deps.json`：同一个节点的「影响集合」按块拆开，共享节点会出现在多个单元里）。
节点/边/邻接/叶子四段一个字节没动。
字节锁 1110277：`nodeToSources` 写盘改按 id 排序，键序变了、长度没变，CRC 的十进制
位数跟着变（1k −1 字节、10k +1 字节）—— 都是索引里那一个字节，不是内容变了。

## 9. 已知边界（没做）

- 跨**源**闭包（见 §5）。真实夹具里没有这种形态；store 会以 `E_STORE_UNITS` 当场
  失败，不会静默算错。
- **删掉一个 `corrects` 指针**时，被更正块不会被重新派生：`hint` 只按**新文本**里
  现存的 `corrects` 展开闭包，旧指针指向的目标块不在脏集合里，它的 status 会停在
  `corrected`。当前数据没有这种形态（更正只增不减），bench 的闭包场景也只新增
  `corrects`；要支持删除，hint 得带上「脏块上一版指向谁」。
- CLI `graph verify --deep` 没接、store 没进 `shared/manifest.json`
  （决策 §9.2 第 7 条），能力与锁只在 store 层就位。
- `shared/derive-blocks.js` 未进 `shared/manifest.json`，`scripts/bench-graph.js`
  的块实现是**内联**的（bench 随包发布，`shared/` 不发布）。
