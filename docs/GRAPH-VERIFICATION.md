# 图缓存的三级验证（3.8 a 档）

> 状态：3.8 已拍板（`docs/DECISIONS-3.8.md` §9.2 第 2 条）。
> 本文是这条决定的**规范件**：它写清读路径验证什么、不验证什么、谁来兜底。
>
> **它明确放弃了一条隐含保证：「加载即自洽」。** 以前从缓存读出来的图，每个节点的叶哈希
> 都被重新算过一遍，所以「读成功」等于「节点、边、叶表、根四者一致」。现在不是了。
> 这不是性能细节，是语义变更，必须让每一个拿到 `graphRoot` 的人知道。

## 1. 为什么要改

1k 图上，一次缓存加载 p50 **96.33ms**，其中 **75.02ms** 是「每个节点重算叶哈希 +
整棵树重算根」（`docs/PROFILE-3.8.md` §2.1）。而每次 CLI 调用都要付这一遍，
写缓存却是稀有事件。

把验证挪到写侧，读侧只做「便宜且能抓住随机损坏」的三件事：

| 位置 | 成本（1k，实测） |
|---|---|
| 读：段 CRC32 × 6 + 结构解析 + 根比对 | **22.57ms** p50 |
| 写：全量复算（`verifyDeep`） | 41.51ms（编码器优化后；此前约 75ms） |

## 2. 三个验证级别

| 级别 | 谁做的 | 证明了什么 | 没证明什么 |
|---|---|---|---|
| `constructed` | `buildState` / `updateState` | 叶哈希是从**本次派生**的节点与边算出来的，根由这些叶算出 —— 按构造成立，不需要复算 | 源本身对不对（那是 Markdown 的事） |
| `segment-crc+root` | `deserializeState` | 每个段的字节没被翻过（CRC32）、长度与 manifest 一致、结构可解析、依赖表与节点/边表自洽、**叶表算出的根 == `manifest.graphRoot`** | **节点内容与叶表的对应关系** —— `nodes.bin` 被改过且 CRC 一起改掉时，这里看不出来 |
| `deep` | `verifyDeep()` / 写缓存前 | 每个节点的叶哈希都从节点与边重新算过，逐条比对叶表，再重算整棵树根 | 缓存之外的东西（源、投影规则的正确性） |

级别写在两处，都不许省：

- **状态上**：`state.verification = { level, nodeLeavesChecked }`，`state.verified` 是布尔快版；
- **回执上**：`receipt.verification`（v2 字段）。不传就是 `constructed` —— 因为
  `upgradeReceipt` 拿到的是图对象本身，它是本次派生的。

## 3. 读路径现在保证什么

`deserializeState` 在以下任一情况拒绝（`StoreError`，指名到 segment）：

- manifest 缺失 / schema 或规范化版本不符 → `E_CACHE_MISSING` / `E_CACHE_VERSION`
- 段长度不符（截断）→ `E_CACHE_TRUNCATED`
- 段 CRC32 不符（随机位翻转、字节截断）→ `E_CACHE_CORRUPT`
- 解码越界、尾随字节、未知 stringId → `E_CACHE_CORRUPT`
- manifest 的 nodeCount / edgeCount / leafCount / danglingEdges 与解出来的表不符 → `E_CACHE_CORRUPT`
- 依赖表与节点/边表不自洽 → `E_CACHE_CORRUPT`
- **叶表算出的根与 `manifest.graphRoot` 不符** → `E_CACHE_CORRUPT`

**它不再保证**：节点内容与叶哈希一一对应。一份被**成对**改过（`nodes.bin` 内容 +
该段 CRC）的缓存能被读进来，`graph` 会返回一张与叶表不一致的图。

对随机损坏这不影响结论：随机翻一个字节必然撞 CRC32，读路径照样拒绝。
只有「有写权限、且愿意同步改 CRC」的对手能穿过这一层 —— 而那种对手同样能重算叶表和根，
任何本地校验都挡不住。**读路径的复算原本挡的不是攻击者，是「混版本缓存」和「实现 bug」**，
这两类现在由写时验证与 `--deep` 兜住。

## 4. 写路径是闸门

`serializeState()` 在写之前检查 `state.verified`：

- 由 `buildState` / `updateState` 产生的状态是 `true`（按构造成立），**不付复算成本**；
- 由 `deserializeState` 读出来的状态是 `false`，写之前必须过一次 `verifyDeep()`；
- 复算不通过就抛 `E_CACHE_INCONSISTENT`，拒绝写盘。

这条是必须的。否则「读侧只验 CRC」就成了洗白通道：改过的 `nodes.bin` 只要把 CRC
一起改掉，读侧放行，再写一次就永久留下来了。

增量更新会**继承**上一版的 `verified`：它只重算脏叶，其余叶子的「节点 ↔ 叶」结论沿用
上一版 —— 上一版没证明过的，这一版也没证明。

## 5. `graph verify --deep`

`store.verifyDeep(state)` 是它的本体：

```js
const report = store.verifyDeep(loadedState);
// { ok, level: 'deep', checkedNodes, checkedEdges, root, issues: [{ kind, nodeId?, message }] }
```

`issues[].kind` 取值：`missing-leaf` / `orphan-leaf` / `unencodable` / `leaf-mismatch` / `root-mismatch`。

**它必须能抓住读路径放过的那一档。** 这条由
`tests/graph-store.js` 的
`store: loading a cache does not recompute leaves, and deep verification still catches it`
锁住：造一份「段 CRC 全对、叶表与根自洽、但节点内容与叶表不咬合」的缓存，
断言 `deserializeState` 接受、`verifyDeep` 拒绝、`serializeState` 拒绝写回。

### 5.1 CLI 接法（2026-12-06 起）

3.8 store 已进 `shared/manifest.json`（只发 `lib/`），CLI 的接法分三档：

- `graph rebuild` 双写：`assets/graph.jsonl`（legacy 审计视图）+
  `assets/graph/`（manifest + 六个段）。同一快照删掉重建逐字节一致。
- 缓存图 = `createSnapshot(pocketDir).nodeGraph`，Git 快照作为 `__snapshot__`
  伪源进 `sources`。不能退回裸 `buildNodeGraph(pocketDir)`：同一口袋裸图只有
  Event/File，快照图还带 `evidence:file:*` / `evidence:git:*`，少一批 Evidence
  就不是旧的 `graph show`。
- `graph show` / `path` / `impact` / `lint` 走 `loadGraph()`：fresh 直接读
  store；**missing 现场派生但不写盘**（建不建缓存由 `graph rebuild` 显式决定）；
  stale / corrupt 原地重建并写回。fresh 的栅栏是 Markdown 源哈希 +
  Git `changedFilesHash`；读路径只跑一次 `git status`，不跑完整快照。
  `graphQuery` 先看注入的 `options.graph`，不再为拿 snapshot 重跑
  `createSnapshot`。
- `graph verify` 同时校验两个缓存：missing 通过；stale / corrupt / tampered
  失败。`--deep` 在 store 侧先 `verifyDeep(state)` 逐叶复算，再把
  `manifest.graphRoot` 与一次现场派生比对 —— 这补齐了「段和 manifest 一起被改」
  的那一档：读路径会放过，`--deep` 不会。

legacy `graph`（view）审计视图与 `search --expand` / `why --expand` 仍走
`assets/graph.jsonl`；它们的节点 id 是 links 图形态，迁到 `node-graph/v5` 需要
id 适配层，留到 3.9。`graph stats` / `graph merkle` 不读缓存，每次从当前 Markdown +
Git 快照现场派生。

## 5.2 工作区图：`graphRoot` 只覆盖规范层（2026-12-10）

`workspace-graph/v5` 起（4.0 M3 起为 `workspace-graph/v6`）工作区图分两层（`docs/GRAPH-SCHEMAS.md` §1）：

- **规范层** `Event` / `Claim` / `Evidence` / `File` / `Conflict` + `affects` / `supports` / `corrects` / `conflicts-with`，
  与单口袋 `node-graph/v5` 同一套投影 —— 这一层可以被 `graphRoot` 覆盖；
- **注记层** `tag` / `pref` / `K` + `tagged` / `updated-in` / `x-ref` / `derived-from`
  + 6 组派生边 —— **不进规范字节、不参与 `graphRoot`**，因此不可证明。

说清楚这件事比假装它能证明更重要：注记层是检索与聚合结构（标签、偏好、知识笔记、
跨口袋引用），不是断言。把它们算进图根，等于让「改了标签」和「改了事实」在身份上
不可区分。每个节点与每条边都带 `layer`，读侧与双跑都按层校验，混层即作废。

## 6. 代码位置

| 做什么 | 在哪 |
|---|---|
| 读路径校验（段 CRC / 结构 / 根比对） | `shared/graph-store.js` `deserializeState()` |
| 全量复算 | `shared/graph-store.js` `verifyDeep()` |
| 写时验证闸门 | `shared/graph-store.js` `serializeState()` |
| 验证级别写入回执 | `shared/graph-receipt.js` `upgradeReceipt()` / `normalizeVerification()` |
| 锁 | `tests/graph-store.js`（3 条）、`tests/graph-incremental.js`（损坏 fuzz 的新契约）、`tests/graph-receipt.js`（1 条） |
