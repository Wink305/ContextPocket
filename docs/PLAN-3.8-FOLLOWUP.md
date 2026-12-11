# 3.8 后续规划：Quan 收口 + Yuan 新线

> 起草：2026-12-06。状态：**A / B / C 三档已全部落地**（B1 附带修掉一个 Quan 侧阻塞回归）。
> 本文只做规划与实测记录，不含发布动作。
> 后续状态：tag / pref / date / span+basis 已批准并实现为 `node-graph/v4`；
> Yuan workspace 图仍保持 legacy 投影，收编切换仍暂停。下文的 v3 记录是当时的基线。
> 前置：3.8 第一层（store 内核 + 门禁数字 + 只读 stats/merkle/verify --deep）与
> 第二层（双写、v3 查询面切缓存、verify 两缓存）已完成，全量门禁通过。
> 本文不重议已拍板的口径：单块增量门禁数字、a/b 档、deps/v2、编码器单缓冲、
> c 档零拷贝归 3.9、Yuan 收编暂停、不新增 MCP 工具名、Xi 保持 11/11。

## 0. 起点：Yuan 有一个必须先修的回归（实测）

3.8 第二层把 `bin/context-pocket.js` 的 graph 分支改成依赖 `graph-store-bridge`，
`scripts/sync-yuan-quan.js` 又把这个文件同步成 `lang/bin/quan-pocket.js`；
但 `shared/manifest.json` 里 5 个新模块的 `targetsByFile` 只有 `["lib"]`，
`lang/lib/` 没有它们的副本。

实测（临时工作区 + 一个 bootstrap 口袋，`pocket api graph …`）：

| 调用 | 结果 |
|---|---|
| `pocket api graph stats` | 退 1，`Cannot find module '../lib/graph-store-bridge'` |
| `pocket api graph show event:T1` | 同上 |
| `pocket api graph rebuild` | 同上（`MODULE_NOT_FOUND`） |
| `pocket api graph verify` | 同上 |
| `pocket api graph lint` | 同上 |
| MCP `context_pocket_pocket_graph` + `positionals:["stats"]` | `isError: true`，同上 |
| `pocket api status` | 正常 |
| MCP graph 不带 positionals（legacy view） | 正常，走 `lang/lib/links.js` |

缺失文件：`lang/lib/graph-primitives.js`、`merkle.js`、`graph-store.js`、
`derive-blocks.js`、`graph-store-bridge.js`。`lang/lib/graph-query.js` 已在清单内
（`targetsByFile` 含 `lang/lib`），所以它已经是"注入图优先"的新版，只是拿不到图。

门禁没抓到，因为 `tests/lang.js` 没有任何一条测试跑 `pocket <name> graph …`。
这不是"少一个功能"，是 Yuan 的 6 个 graph action 在 CLI 与 MCP 两侧都不可用。

附带缺口：`lang/lib/help.js`（Yuan MCP 的 `TOOL_DESCRIPTIONS` 来源，不在
`shared/manifest.json`、也不被任何 sync 脚本或测试锁）与 `lib/help.js` 已经不同，
里面没有 `stats` / `merkle` / 双缓存的任何描述。

## 1. 范围与不变量

在 Yuan 独有文件内工作，不分叉内核：

- 不改 `shared/manifest.json` 清单内文件的实现，只改 `targetsByFile` 之类的同步目标。
- 不切换工作区图收编，不动 `deriveLinks` / `qualifyNode` / `qualifyEdge` /
  `buildPreferenceNodes`。
- 不新增 MCP 工具名；新增能力只走已有工具的 `positionals` / `options`，
  或 Yuan CLI 的新 flag / 新 action。
- 不把派生相似关系当证据：任何相似度产出只能标为检索辅助，不入图、不进 `--expand` 证据链。
- 估算值不写进文档；本文所有数字都标了来源。

## 2. 分档

### A 档：修回归（阻塞，必须先做）——**已完成 2026-12-06**

**A1 — 5 个图存储模块同步进 `lang/lib`** ✅

`shared/manifest.json` 的 `targetsByFile` 给 `graph-primitives.js`、`merkle.js`、
`graph-store.js`、`derive-blocks.js`、`graph-store-bridge.js` 加了 `lang/lib`
（仍不进 `lite/lib`）。`sync-core` 现为 **49 files / 107 copies**（原 102）。

实测：Yuan CLI 的 `graph rebuild|stats|show|path|impact|lint|verify --deep|merkle`
全部退 0；MCP 6 个 action `isError` 均不为 true；在同一口袋上与 Quan 对照，
`verify --deep` 的 stale → rebuild → fresh 行为一致；`stats` 与 CLI 同根。

代价实测：主包 109 文件 / **566163 字节**（help 摘要 +15 字节，文件数不变）；
Yuan 包 94 → **99 文件 / 470751 字节**；Lite 文件数与体积基线不变。

**A2 — Yuan 侧 graph action 测试锁** ✅

`tests/lang.js` 新增 `yuan: pocket graph actions reach the 3.8 store bridge over CLI and MCP`：
逐条跑 8 个 CLI action，断言 store 根与 `stats` 一致、两缓存 fresh、store 图含
Evidence 节点；再走 MCP `positionals` 对比同一 `graphRoot`。判据已验证：
把 `lang/lib/graph-store-bridge.js` 临时改名，该测试必红（34 passed · 1 FAILED）。

**A3 — Yuan MCP 描述同步** ✅

描述实际来自 `lib/help.js` 的 HELP_GROUPS `graph` 摘要（经 `sync-yuan-quan` 变成
`lang/lib/quan-help.js`），不是 `lang/lib/help.js`；已补 `stats` / `merkle` /
双缓存口径，并在新测试里锁住描述包含 `stats` 与 `store`。

### B 档：Yuan 的新东西（不依赖收编）

**B1 — 工作区级图存储面：`workspace graph [--deep]`** ✅

只读。汇总每个注册口袋的 `assets/graph/` store 状态：

- 每口袋一行：`status`（missing / fresh / stale / corrupt）、`graphRoot`、`nodes`、
  `edges`、`leafCount`、`gitHead`；stale 带原因，corrupt 带 issues。
- `--deep` 逐口袋跑 `verifyStore({deep:true})`，把缓存根与现场派生比对，
  额外状态（inconsistent / tampered）覆盖浅查结果。
- 缺失的 store 报 `missing`，**不代为重建**——建缓存仍然是 `pocket <name> graph rebuild` 的显式动作。
- `ok` 的定义：没有 corrupt / inconsistent / tampered；missing 与 stale 不算失败，退出码 0。

落点：`lang/lib/workspace-graph.js` 的 `storeStatus()`（Yuan 独有文件，不进清单），
CLI 走 `workspace graph`，MCP 走 `context_pocket_workspace` 的 `action=graph`
（`deep=true`），不新增工具名，48 不变。

**B1 实测中发现并修掉的 Quan 侧回归（比 B1 本身重要）**：任何带 ADR 的口袋，
`graph rebuild` / `stats` / `verify` 全部退 1，报 `E_DERIVE_BLOCKS_INCOMPLETE: 1 node(s) unclaimed`。
根因：bootstrap 模板的 `decisions.md` 自带示例标题
`## ADR-1 · <title, e.g. "Use Express over NestJS"> · T<n>`，它看起来像 ADR 但不是规范形态，
`decisionsSpec` 按设计整文件退化；此时 `adr:ADR-1` 事件节点找不到块归属，`assertComplete` 直接抛错。
修复：`shared/derive-blocks.js` 增加 `degradedHome()` —— 只有当该源**确实退化**（有内容、零块）时，
才把这类锚点归到整文件单元；文件有块但 id 对不上仍然报未归属，不掩盖真问题。
这条回归此前没被门禁抓到，因为夹具都在 `derive-blocks` 层造块，没有走过"带 ADR 的真实口袋 rebuild"。

实测：最小 ADR 口袋 rebuild 由退 1 变为 `ok:true`，store 12 节点 / 0 边、
`verify --deep` fresh；B1 夹具两口袋 16 节点 / 3 边，`workspace graph` 依次报
missing×2 → fresh+missing → stale → corrupt（corrupt 退 1）。

测试两条：`tests/derive-blocks.js` 锁"非规范 ADR 标题 → 整文件退化但 ADR 节点必须被认领"；
`tests/lang.js` 锁 `workspace graph` 的 missing / fresh / stale / corrupt 四种状态、
数字与 `pocket graph rebuild` 一致、`--deep` 同源、MCP 与 CLI 同 summary。

实测体积：主包 109 文件 / **566995 字节**（`shared/derive-blocks.js` 在包内，
degradedHome 修复约 +410 字节，基线 566.6 → 567.0）；Yuan 包 99 文件 / **474023 字节**。

**B2 — 跨口袋重叠报告：`workspace overlap`** ✅

只读报告，不产生边、不写入任何缓存。对每对注册口袋：

- 现场派生每口袋的图（`buildStore`，不读也不写 `assets/graph/`），取 `Claim`
  与没有对应 Claim 的 decision 类 `Event`；requirement 的 Event 与 Claim 同文，不重复计。
- 文本 = `label` + 对应源块正文（`requirements.md#R1` / `decisions.md#ADR-1`），
  NFKC + 小写后按码点取 3-gram；只有标题时 MinHash 几乎无信息，正文才撑得起阈值。
- 128 置换的 MinHash ≥ 阈值（默认 0.85）进入候选，再做一次精确 Jaccard 复核；
  输出同时给 `minhash`、`jaccard`、`confirmed`。
- 输出按 `(pocketA, pocketB, idA, idB)` 码点序稳定排序；默认 `--limit 20`，
  `--limit 0` 全量，超限时 `total` 与 `truncated` 如实报，截断按 jaccard 降序再取前 N。
- 入口：CLI `workspace overlap [--min-similarity <n>] [--limit <n>]`；
  MCP `context_pocket_workspace` `action="overlap"` + `minSimilarity` / `limit`。
  **不新增工具名**，仍是 48 个工具 / 12 个命令。

为什么是新的：问题诊断第 6 条是"跨口袋拿不到结论与证据"。收编暂停期间，
这条用只读报告先把"两口袋是不是在讲同一件事"变成可查的，同时不碰工作区图。
报告固定带 `note: retrieval aid only; candidates are not evidence and never enter context --expand`。

风险与护栏：`Claim` 的 id 是内容哈希（双跑报告 §6），断言一改 id 就变——
所以报告只能给"当前快照下的重叠"，不能给稳定引用。缺口袋或派生失败会进 `skipped`
并以 exit 1 提示报告不完整，但仍输出其余口袋的结果。

实测（两口袋，三条同文断言）：3 对全部 `minhash 1 / jaccard 1 / confirmed`，
`--limit 1` 时 `shown 1 / total 3 / truncated true`，`--limit 0` 全量；
单口袋 `pairs: []`、exit 0；注册但缺目录的口袋进 `skipped`、exit 1；
两次同快照输出逐字节一致；跑完两个口袋都没有 `assets/graph/`、也没有工作区图缓存。

测试 `yuan: workspace overlap reports cross-pocket assertions read-only`：
两条同文需求成对、单边 ADR 不成对、只读（不建 store / 工作区缓存）、
逐字节确定性、limit 截断语义、人类可读标题、MCP 与 CLI 同 summary。

**B3 — 工作区图确定性 + 版本标识字符串化** ✅

- `workspace-graph.js` 的 `localeCompare` 调用清零（7 行 8 处：节点 id、边的
  from/to/type、口袋代表节点、temporal-near 的 date/id），全部换成
  `compareByCodePoint`——直接复用 `lang/lib/graph-primitives.js` 的导出，
  与 Xi 侧 `lite/lib/links.js` 同一语义（逐码点，代理对按码点而不按 UTF-16 码元）。
- `WORKSPACE_GRAPH_VERSION` 从整数 `3` 改为字符串 `'workspace-graph/v4'`，
  与 `node-graph/v3` 同一命名规则。`readWorkspaceGraph` 只认这个字符串，
  旧整数缓存被识别后原地重建，不做静默兼容。
- `describeSchema` 的 `schema` 与 `version` 同步改为 v4；note 明确区分
  "缓存格式是 v4" 与 "词汇仍是 legacy、node-graph/v3 收编未开"。
  （B3 当时的口径。v4 落地后 note 已改写为"schema 已定、收编未切"，
  见 `docs/DECISIONS-3.8.md` §15。）

测试 `yuan: workspace graph declares a string schema and orders by code point`：
缓存写字符串版本、节点与边都按码点序落盘、同源二次构建不重写且字节完全一致、
把缓存版本改回 `3` 后必须重建成 v4 且节点集合不变、比较器对 `😀` vs `U+FFFF`
给出码点序（UTF-16 码元序会排反）。

实测：主包 109 文件 / 566585 字节（B3 只动 `lang/` 与 `tests/`，不在主包白名单，
体积不变）；Yuan 包 99 文件 / 472141 → **472327 字节**。

### C 档：补齐已承诺项

**C1 — `context --schema`** ✅

`lang/lib/workspace-graph.js` 新增只读 `describeSchema(root)`：schema 标识
（B3 之后为 `workspace-graph/v4`）、`collected: false`、`migrated: false`，
节点 8 类 / 边 22 类 / scope `intra|cross`，缓存路径与存在性（存在时附版本、
生成时间、节点与边计数、实测类型分布）。词汇表不是抄文档，是从 `links-core`
的节点/边创建点和 `deriveWorkspaceEdges` 的派生组逐条核出来的。

入口两个：CLI `context --schema [--json]`，MCP `context_pocket_context`
`action="schema"`（不新增工具名，只扩 action 枚举）。两者同源，测试里对比。
`--schema` 不构建、不写盘（测试断言跑完缓存文件仍不存在）。

**C2 — 命令面与工具面对称化测试** ✅

`tests/lang.js` 新增两条：

- `yuan: CLI commands and MCP tools stay in a 12 ↔ 48 mapping`：CLI 的 12 个命令
  （11 个工作区命令 + `pocket`）、`lang/lib/quan-help.js` 与 `lib/help.js` 的命令面
  逐条 deepEqual、37 个 pocket 工具按命名规则生成、MCP `tools/list` 的实际集合与
  期望集合完全一致、`edition.json` 的 12/48 与实测对齐。
- `yuan: quan-pocket resolves every module it requires from lang/lib`：静态解析
  `lang/bin/quan-pocket.js` 的 40 条 `require('../lib/…')`，断言每条都能在
  `lang/lib` 解析，且除 `formatter`（require 改写）与 `quan-help`/`quan-modes`
  （改名）外副本与 `lib/` 逐字一致。这条是 A1 那类回归的结构性防线。

已验证判据：临时改名 `lang/lib/graph-store-bridge.js`，两条测试同时变红
（35 passed · 2 FAILED），恢复后复绿。`docs/COMPATIBILITY.md` 补了命令面映射规则。

## 3. 需要你拍板

1. **A1 的同步目标**：5 个模块进 `lang/lib`（改 `targetsByFile`）是唯一不违反"内核不分叉"的做法。
   确认后 `sync-core` copies 数与 Yuan 包体积会变，主包 / Lite 基线不变。
2. **Yuan 能否新增独有文件**：B1 / B2 已塞进现有 `lang/lib/workspace-graph.js`，没有新增文件；
   这条仍待确认，只影响以后的新能力要不要拆文件。
3. ~~**B2 算不算 3.8**~~：已按"算 3.8 最后一项"执行并完成。
4. **是否把 A 档单独作为 3.8.1**：Yuan 当时是坏的，A 档与其余项混在一个版本里会拖长修复窗口。

## 4. 不做

- 不切换工作区图收编；schema 决策已定并实现为 v4，但映射表、消费者迁移与逐项双跑尚未完成，
  且切换仍需单独批准。
- 不动 `deriveLinks` / `qualifyNode` / `qualifyEdge` / `buildPreferenceNodes`。
- 不做跨口袋合并（3.8 不做）、不做 3.9 的 `--workspace` 查询形式、不做 3.12 的证明包交换。
- 不新增 MCP 工具名；Xi 保持 11 命令 / 11 工具。
- 不改 `docs/ROADMAP.md`（它在主包 `files` 白名单里，改动会让打包基线漂移）。
  本文不进白名单，不影响 109 文件 / 567.0 kB 基线。

## 5. 建议顺序与门禁

0. ~~A1 → A2 → A3~~（已完成，Yuan 恢复可用并被测试锁住）
1. ~~C2 → C1~~（已完成）
2. ~~B3~~（已完成）
3. ~~B1~~（已完成；顺带修掉"带 ADR 的口袋不能 rebuild"的 Quan 侧回归）
4. ~~B2~~（已完成：`workspace overlap`，跨口袋重叠报告）

3.8 后续三档至此全部落地；版本是否切 3.8.1 / 封版由你拍板，本文不含发布动作。

每步之后跑：`node scripts/sync-core.js && node scripts/sync-yuan-quan.js && npm run lint && node tests/run.js`，
Yuan 专项看 `node tests/run.js lang`。

A 档完成后的门禁实测：`sync-core` 107 copies、`sync-yuan-quan` 25 files、
lint 275 个 js、`tests/run.js` 全套绿（lang 35 passed）、`lite/tests/run.js metrics` 绿。
