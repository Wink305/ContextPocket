# 3.8 第 0 步：真实 derive 路径上的块局部性与字节稳定性

> 状态：**只读诊断**。没有改任何产品代码路径、没有改 `shared/manifest.json`、
> 没有改任何门禁数字、没有改 `docs/ROADMAP.md`、没有 commit / push / tag。
>
> 本文与 `tests/profile-block-locality.js` 都**不在** `package.json` 的 `files` 白名单里
> （`tests/` 整目录不在，`docs/` 只列 6 个单文件），因此不影响打包文件数与体积基线
> —— `lite/tests/metrics.js` 的 `package files = 104` / `package size = 509.6 kB` 仍然通过。
>
> 目的：回答 `docs/DECISIONS-3.8.md` §9.3 第 0 步的两个 go / no-go 问题。
> 判据是「真实 derive 是否块局部」，因为块粒度 `deps/v2` 的全部收益押在它上面（§8.4）。

## 0. 结论

**两项都成立，可以按 §9.3 的顺序继续。**

1. **真实 derive 是块局部的。** 改一个 block，失效的派生节点是 **1–5 个**（中位 2），
   不是整文件。同一口袋里 `log.md` 相关节点是 **236 / 530 = 44.5%**，文件粒度会把这
   236 个全判脏；块粒度只需要重算 2 个量级。
2. **真实 `buildNodeGraph()` 走新存储字节稳定。** 530 节点 / 578 边的真实图，
   `serializeState` → `deserializeState` → `serializeState` **逐字节相同**；
   改一个 block 后走真实 `updateState()`，与全量 `buildState()` **逐字节相同**；
   store 图根与 `graph-primitives.merkleRoot` **逐字符相同**；增量结果能被
   `deserializeState` 重新接受（deps 表自洽）。

块局部性成立，所以**不需要**维护者在两个替代方案里做选择，也没有改任何门禁数字。

## 1. 方法

- 夹具：`bootstrap()` 出来的真实口袋，写成**真实 Markdown 格式**
  （`## T<n> · gist · [tag]` + `--- WHEN: ---` + `### User/Action/Decisions & Constraints/
  Uncertain/Attachments`），200 轮 `log.md` + 30 条 ADR + 一份 200 文件的 `code-map.md`。
- derive 走**真实路径**：`createSnapshot(pocketDir)` → `snapshot.nodeGraph`，也就是
  `deriveLinks()` → `compileMemoryIR()` → `buildNodeGraph()`，不是
  `scripts/bench-graph.js` 的合成 derive。
- 失效集合 = 节点 id 的对称差 + 同一 id 的 `canonicalNodeBytes` 变化。用规范化字节比较，
  不用 `JSON.stringify`（键序不稳）。
- 基线与变异**来自同一个口袋的副本**。两边各自 bootstrap 会把临时目录名（`readme.md`
  的 `project:` 行）和当前日期带进来，那些字节变化会被误算成失效 —— 第一版就踩了这个坑，
  多出来的那一个节点是 `evidence:file:readme.md`，不是真实依赖。
- 每个变异都断言「至少改到一个源文件」，否则抛错。变异没生效时 diff 是空的，看起来像
  「块局部性完美」，那是假绿。

## 2. ① 块局部性（真实 derive）

图：530 节点 / 578 边 / 11 个源。`log.md` 相关节点 236（44.5%）。
每块自有节点数（按 `provenance.node` / `provenance.legacyId` 归属）：
中位 **1**、p95 **2**、最大 **3**、合计 235，覆盖 200 块。

| 变异（改一个 block） | 失效节点 | 占全图 | 占 `log.md` 节点 | 失效边 |
|---|---|---|---|---|
| 改 gist（`Event.label`） | 2 | 0.38% | 0.85% | 0 |
| 改 Action 的文件路径 | 3 | 0.57% | 1.27% | 3 |
| 标题加一个 tag | 2 | 0.38% | 0.85% | 0 |
| 改 `WHEN` 日期 | **1** | 0.19% | 0.42% | 0 |
| 改 Decisions 段（Claim 文本） | 3 | 0.57% | 1.27% | 4 |
| 改 Attachments 的 `test:` 绑定 | 5 | 0.94% | 2.12% | 4 |
| 追加一轮（T201） | 3 | 0.57% | 1.27% | 1 |
| 把 T100 搬到 `log-archive.md` | 3 | 0.57% | 1.27% | 1 |
| T100 新增 `Corrects T99`（跨块引用） | 2 | 0.38% | 0.85% | 5 |
| 改被 `Corrects` 指向的 T99 | 2 | 0.38% | 0.85% | 0 |

### 2.1 三条必须记住的结构事实

1. **`evidence:file:<源>` 是「每改必动」的那个节点。** 它的 `provenance` 里带着该文件的
   `sha256` 与 `bytes`，任何一个 block 改动都会让它变。每个源 **1 个**，与块数无关。
   所以块粒度下「零失效」不存在，下限是 **1 个节点 / 1 个源**。
2. **跨块引用只在 `Corrects` / `supersedes` 这一类显式引用上发生。** 加一条
   `Corrects T99` 会改到 T99 的 claim 血缘（`provenance.lineage`）和 T99 出边的
   `validTo`（`links-core.js` 的「后来的更正关闭先前一轮的事实边」）。
   代价是 **1 个相邻块**，不是全文件。
3. **`WHEN` 日期在 v3 投影里几乎不可见。** Event 节点的 `recordedAt` / `validFrom` 是
   轮次序号，不是日期；改日期只动 `evidence:file:log.md`。这不是缺陷，但说明
   「改一个日期」的失效面比「改一句 gist」还小 —— 不要拿它当块局部性的代表样本。

### 2.2 对 `deps/v2` 的直接含义

块粒度可行，但归属规则不能只是「这个 block 直接产出的节点」：

- 每个 block 的 `nodeIds` 要**再并上**它的显式引用目标块（`Corrects` / `supersedes`）的节点；
- `evidence:file:<源>` 要作为**源级**单元参与失效（任一 block 脏就重算这 1 个节点）；
- 否则增量与全量会在「T99 的边 `validTo`」这一处不一致 —— 而那正是
  「增量必须与全量逐字节一致」要挡的。

这三条都不需要放宽门禁，也不需要动 v3 词汇。

## 3. ② 真实 derive 走新存储的字节稳定性

| 项 | 实测 |
|---|---|
| 节点 / 边 / 源 | 530 / 578 / 11（10 个 `.md` + 1 个 `__snapshot__` 伪源） |
| 物化口袋的图 == 原口袋的图 | 是（`canonicalBytes` 比较） |
| 归不到源的节点 / 边 | 0 / 0 |
| `buildState` | 454ms |
| `deserializeState` | 112ms |
| `updateState`（改一个 block，脏源 `log.md`） | 338ms，触碰 236 个节点 |
| 序列化总字节 | 614,375 |
| `serialize` → `deserialize` → `serialize` 逐字节相同 | **是** |
| store 图根 == `graph-primitives.merkleRoot` | **是**（`sha256:…` 逐字符） |
| 增量与全量逐字节一致 | **是** |
| 增量结果可被 `deserializeState` 重新接受（deps 自洽） | 是 |

绝对时间不能当性能数字用：这里的 derive 每次都重新物化一个口袋目录并跑完整
`createSnapshot()`（含 Git 采集），比真实增量路径贵一个数量级。这一步量的是**字节**，
不是耗时。

### 3.1 为什么需要 `__snapshot__` 伪源

`evidence:git:<hash>` 由 `snapshot.git` 派生，不属于任何 `.md` 文件。存储层的
`sources` 是「文件名 → 内容」，没有它的位置。这里的做法是给它一个伪源
（内容 = `canonicalJson({head, changedFilesHash})`），让它可以被归属、被脏判定。
真实接入时这一条要么并进 manifest 的 `snapshot` 字段，要么单独成源 —— **不能**硬塞进
某个 `.md`，否则那个文件的哈希变化会连带把 Git 证据判脏，反过来也是。

## 4. 与 `docs/BENCH.md` 的关系（重要，别混用）

`docs/BENCH.md` 的数字来自 `scripts/bench-graph.js` 的**合成 derive**：200 轮 log 产出
1615 个派生节点（≈8/轮）。真实 derive 在同样 200 轮上只产出 530 个节点（≈2.65/轮）。

| 量 | 合成 derive（BENCH） | 真实 derive（本文） |
|---|---|---|
| 1k 档节点 | 1101 | 530 |
| `log.md` 相关节点占比 | 84.6% | **44.5%** |
| 每块自有节点 | —（无块概念） | 中位 1 |
| 改一个 block 的失效面 | 1268（按文件，78%） | **1–5（0.2%–0.9%）** |

结论不受影响（块局部性在两套夹具上都成立，真实夹具上更彻底），但**数字不能互相代入**：

- BENCH 的 84.6% 是「合成夹具里 log.md 装了 84.6% 的节点」，不是真实 derive 的属性；
- BENCH 的 8.79ms / 9.7% 固定成本地板，是在合成夹具、合成 derive 上量的；
- 第 3 步的 ≤3% 目标要按 BENCH 口径验收（门禁定义在那儿），但要知道它测的是一个
  比真实 derive 更重的合成投影。

这条不改任何门禁，只是提醒：**不要用本文的 44.5% 去反驳 BENCH 的 84.6%**，
它们是两份不同夹具上的两个不同事实。

## 5. 复现

```bash
node tests/profile-block-locality.js            # Markdown 表格
node tests/profile-block-locality.js --json     # 原始数字（含每个变异的节点 id 明细）
node tests/profile-block-locality.js --keep     # 保留临时口袋，便于手工复查
```

只读：唯一写入是 `os.tmpdir()` 下的临时口袋，跑完即删（`--keep` 除外）。
不挂 `tests/run.js`，不进 npm 包。

## 6. 没做的 / 未解决

- **没测 10k 档**。真实 derive 在 10k 节点上要跑几百次派生，单轮成本太高；块局部性是
  结构性质，1k 档的结论可以直接外推，但**没有实测**。
- **没做块粒度的真实增量**。本文只证明「失效集合是 1–5 个节点」与「按文件粒度增量
  字节稳定」。把失效集合真正接进 `updateState` 是第 5 步（`deps/v2`）的事，
  第 0 步不改产品代码。
- **没验证 `Corrects` 链式传播**（A 更正 B、B 更正 C）的深度。单跳已测（1 个相邻块），
  链式最多再付一跳，但没测。
- **没测 `policy.md` 存在时的 Rule / violates 节点**。规则求值依赖 provisional 图，
  改一个 block 可能让某条规则的 `violated` 状态翻转，那是跨块的。夹具里没有 `policy.md`，
  这一条**没有覆盖** —— 第 5 步开工前应当补测。
- 没跑发布相关门禁（`test-memory-quality` / `evaluate-memory` / `verify-format` /
  `smoke` / `smoke-live`）。

## 7. 本轮门禁

| 门禁 | 结果 |
|---|---|
| `node scripts/sync-core.js` | ok（44 files / 97 copies） |
| `node scripts/sync-yuan-quan.js` | ok（25 files） |
| `npm run lint` | ok（261 js —— 新增的 `tests/profile-block-locality.js` 也过了语法检查） |
| `node tests/run.js` | **ALL TESTS PASS，0 failed**（36 个套件；含 Lite 套件与 `metrics.js` 的打包基线） |
| 打包 | 104 文件 / 509.6 kB 基线未动（新文件在 `tests/`，不在白名单） |
| 工作树 | 未 commit / push / tag |
