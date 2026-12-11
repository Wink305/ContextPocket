# 交接任务：ContextPocket 3.8 收口与 3.9 起步

> 用途：把本文件整段交给下一个接手的 AI。**先读第 1 节核对现状，再按第 5 节做决策、第 9 节交付，不要直接改代码。**
> 基线时间：2026-12-09。所有数字引用前必须复跑，估算不许当实测。
> 与 `HANDOFF-PROMPT-3.8.md`（基线 12-06）的关系：那份的 §4.1–4.3 已全部拍板或落地，本文件是它的续写。

你是接手 ContextPocket 的工程负责人。这一轮先不要写代码，先完成三件事：

1. 对第 5 节的待决策逐条给出**最终选择**（不是只列选项），写清理由、代价、验证方式、回滚方式；
2. 给出按收益/风险排序的任务清单，每项带 go/no-go 判据；
3. 给出「先做哪一件」的建议。

等我确认后再改代码。低风险、纯只读、补测试类的任务可以申请直接做。

---

## 1. 先读这些（按顺序，读完再动）

- `docs/ROADMAP.md`：**§4.3 版本矩阵**（路线设计总表）、§5 工程约束、§6.4 Xi 契约、§6.6 验收清单
- `docs/DECISIONS-3.8.md`：3.8 全部决策与实测。§9 已拍板的性能线，§10–15 是落地记录，§15 是 schema v4 收尾
- `docs/PLAN-3.8-FOLLOWUP.md`：Yuan 的 A/B/C 三档与收尾
- `docs/WORKSPACE-GRAPH-DUALRUN.md`：收编的双跑差异报告（**当前是 v3/v1 口径，收编前必须在 v4/v2 上重测**）
- `docs/BENCH.md`、`docs/PROFILE-3.8.md`、`docs/PROFILE-3.8-BLOCK-LOCALITY.md`
- `docs/GRAPH-VERIFICATION.md`、`docs/CANONICALIZATION.md`、`docs/DERIVE-BLOCKS.md`
- `shared/manifest.json`、`package.json` 的 `files`、`lite/tests/metrics.js`

## 2. 仓库与环境

- 根目录：`C:/Users/13401/Desktop/项目/ContextPocket-git`
- 四个面：Quan = 仓库根；Xi = `lite/`；Yuan = `lang/`
- Windows + Git Bash（工具链是 bash，不是 PowerShell）
- 当前版本仍是 **3.7**，3.8 未发版；工作树未 commit / push / tag
- 工作树里有大量未提交改动（3.8 全部工作）。**不要 reset / checkout / stash**，也不要用 `git status` 的 M/?? 判断新旧

---

## 3. 路线设计：三个面为什么这么分工

这是理解全部规划的前提，不要绕过它直接改代码。

**Quan（仓库根）= 内核与权威。** 规范化、增量投影、Merkle、receipt、缓存栅栏、共享图原语都在这里。它是唯一有 `assets/graph/` 缓存的面，负责「什么是正确的图」。

**Yuan（`lang/`）= 工作区级聚合。** 继承 Quan 内核，负责跨口袋：工作区图、跨口袋显式边、命名查询的 `--workspace` 形式。它不重新实现内核，只做聚合与映射。

**Xi（`lite/`）= 轻量 + 差分对照真值。** 零写盘、零缓存、每次现场派生。它的双重身份是产品（轻量）和**回归网**：同一份口袋，Xi 现场派生的节点集合与边集合必须等于 Quan 增量重建后的结果，差异必须为 0。缓存算错了，Xi 会指出来。

**由此产生的硬推论**：改 `deriveLinks` 这类共用派生层会同时影响三个面，而 `lite/tests/compat.js` 用 `deepStrictEqual(liteGraph, mainGraph)` 锁死整图逐字一致 —— **任何派生层改动都要主包同步，且立刻打到这条锁**。这是 3.8 里最容易被低估的约束。

## 4. 现有规划：版本矩阵（`docs/ROADMAP.md` §4.3）

「不给某个版本加功能，也是这个版本的决定，需要写明理由。」—— 扩项前先读这张表。

| 版本 | Xi | Quan | Yuan |
|---|---|---|---|
| **3.8** | 零写盘测试、字节稳定 JSON、无状态对照真值、`--as-of`、预算上报 | 规范化、增量投影、Merkle、receipt v2、缓存栅栏、共享图原语 | 继承内核；收编工作区图；修缓存栅栏；统一版本标识与词汇映射 |
| **3.9** | 单跳邻接 JSON 输出；不做查询 IR | JSON 查询 IR、8 个命名查询、位图与时间索引、结果缓存 | 跨口袋命名查询、跨口袋显式边、预算分口袋上报、命令/工具映射测试 |
| **3.10** | 不做（没有证据强度与 claim） | 证据传播、overlay、重复检测、漂移检查 | 传播不跨口袋、工作区级 overlay、audit 增两类输出 |
| **3.10.x** | 不做 | 最小核、why-not | 继承 |
| **3.11** | 不做 provider；基线不漂移 | provider、符号节点、测试证据摄入、test-select、并行投影、副本治理 | 工作区级 provider、workspace test-select、内核依赖边界 |
| **3.12** | 不做 | 证明包导出与验证 | 跨工作区证明包交换 |

**明确不属于 3.8，别顺手扩**：10k 热查询 p95（只在有真实 10k 口袋时才作门禁）；3.9 的 c 档零拷贝、legacy `graph` view 与 `search --expand` 迁 v4、`docs/QUERIES.md`；3.12 的证明包交换。

**3.9 前置**：`docs/QUERIES.md` 要列出八个命名查询各自回答什么、不回答什么。

---

## 5. 3.8 当前状态

### 5.1 已完成，不要重开

**Quan 存储与查询**：store 内核（manifest + strings/nodes/edges/adjacency/leaves/deps，`graph-store/v1`）；`graph rebuild` 双写 legacy JSONL + store 缓存，删掉重建逐字节一致；`graph stats` / `graph merkle [--proof|--absent]` / `graph verify --deep`；v3 查询面 `show/path/impact/lint` 切 fresh store（stale/corrupt 自愈，missing 现场派生但不写盘）。

> 坑：缓存图必须走 `createSnapshot(pocketDir).nodeGraph`（带 Evidence 节点）；裸 `buildNodeGraph` 只有 2 个节点，不可用。

**Quan schema v4**：`node-graph/v4` + `canonicalization/v2`。新增 epoch-day `occurredAt`，保留 `recordedAt` 的轮次语义；边新增 `span` 与 `basis`，`scope` 不再承载 `intra`/`cross`。tag / pref 仍是注记，不投影为 Claim / Evidence（§4.1 的四个 schema 决策已全部拍板，见 `DECISIONS-3.8.md` §15）。

**Quan 性能线（1k 三条门禁已实测通过）**：冷重建 p95 ≤300ms、热查询 p95 ≤5ms、单块增量 ≤10%。10k 单块 ≤5% 也过。10k 热查询未达标，但按 ROADMAP 只记录、不作门禁。**「性能线未达标」这个旧认知已作废，不要再当缺口。**

**Yuan A/B/C 三档**：A 档 5 个图模块进 `lang/lib`、6 个 graph action 与 MCP 工具恢复；B1 `workspace graph [--deep]` 只读盘面；B2 `workspace overlap`（MinHash → 精确 Jaccard，只读、非证据、不进 `--expand`）；B3 缓存版本 `workspace-graph/v4` + `localeCompare` 清零全部码点排序；C1 `context --schema`；C2 12 命令 ↔ 48 工具映射锁。

**Xi（3.8 声明范围已全部落地）**：零写盘测试、字节稳定 JSON、差分对照真值、`graph --as-of`、预算上报 `visitedNodes`/`visitedEdges`。

**本轮（12-08/12-09）新增，不要重做**：

- Xi `graph --as-of <T-id>` + 预算上报。`lite/lib/links.js` 的 `activeAtAsOf()` / `asOfGraphView()` 是纯函数，**没有动 `deriveLinks`**（动了会打到 compat 整图锁）。CLI 与 MCP 同源，`lite/tests/core.js` 有 2 条测试锁（切片语义 + CLI↔MCP 同源）。
- **as-of 口径已决**：§6.4 P1 原写的 `<YYYY-MM-DD>` 是文档 bug，已更正为非负整数 T-id。三条理由写在该节，**别按旧日期口径「修」实现**。
- §6.6 第二条门禁：CLI ↔ MCP 输出一致的行为级测试锁（`tests/mcp.js`），逐条对比 `stats` / `merkle` / `merkle --proof` / `merkle --absent`，显式排除 `elapsedMs`。
- `engines.node`：Quan/Yuan 抬到 `>=18`，Xi 保持 `>=14`；CI 加 `xi-lite` job（14/16）跑 core / zero-write / compat，metrics 标 toolchain-sensitive；`docs/COMPATIBILITY.md` 已同步。

**当前基线（引用前必须复跑）**：`sync-core` 49 files / 107 copies；`sync-yuan-quan` 25 files；lint 275 js；`tests/run.js` ALL TESTS PASS；`lite/tests/run.js` 全绿（core 25 / zero-write 8 / compat 12 / metrics 1）；Lite 138.3 kB vs full 569.1 kB。

### 5.2 剩余缺口（§6.6 现有 10 项未勾、17 项已勾）

**A. Yuan 收编线 —— 6 项，全部互相绑定，是 3.8 最大的未完项**

- 工作区图不再调用 `parsePocketAll` / `deriveLinks`（测试锁：这两条 require 从 `workspace-graph.js` 消失）。**当前 `lang/lib/workspace-graph.js:243-244` 仍在调。**
- 双跑差异报告存在，每组差异都有结论，「意外」与「待查」为 0
- 内容变化但 size 与 mtime 不变时，缓存失效并重建正确（测试锁）
- 工作区图 schema 为字符串标识；旧整数版本缓存被识别并重建
- `docs/GRAPH-SCHEMAS.md` 的每条映射有测试；两个「暂不映射」项各有「不产生该类节点」的测试。**该文件目前不存在。**
- 派生边四组在 v3 词汇上的新定义各有测试；超限按确定性顺序截断并报告

收编的前置条件（`lang/lib/workspace-graph.js:1002` 的 note 写明了）：四个硬编码旧 id 的消费者（`seedIdsFromSearch`、`seedIdsFromStatus`、`knowledgeSourceNodeId`、`resolveAsOfDate`）必须先迁移；双跑必须在 **v4/v2** 上重新逐条对齐（现有报告是 v3/v1 口径，不能直接用）。

**B. 遍历收敛锁 —— 1 项，跟收编是同一件事**

§6.6 原文是「`node-graph.js` 与 `workspace-graph.js` 不再各自实现遍历」。它点名的是 **workspace-graph**，不是 graph-query —— 而 workspace-graph 还在自派生，所以这条锁**收编完成前加不了**。

> 补充：`node-graph.js` 的 `compareStrings` 是裸 `<`（UTF-16 码元序），`graph-primitives` 的 `compareByCodePoint` 是码点序，代理对场景下顺序相反。**但实测 `buildLeaves` 内部用 `stableSortById` 重排，两种排序下 `graphRoot` 完全相同** —— 图根安全，风险比表面看起来低。另外 `primitives.bfs` 只返回 `order/depthByNode/truncated`，替代不了 `graph-query` 的 `findPath`（要完整 route + 路径边）与 `impact`（要 `direction` + `via`）。

**C. 明确不作门禁 —— 1 项**：10k 热查询 p95，只记录、不对外承诺。

**D. Node 14/16 实跑 —— 1 项**：CI job 已加，但**本地只有 Node 22，14/16 从未实跑验证过**。`lite/tests/metrics.js` 会 require 主包并解析 `npm pack` 输出，Node 14/16 自带 npm 版本旧，可能因工具链而红而非因 Xi 代码而红 —— 这是已知的、已在 job 里标注的。

**E. 两条疑似已完成但没勾选（请核实后勾，不要直接照抄我的判断）**

- 「工作区图 schema 为字符串标识；旧整数版本缓存被识别并重建」：`lang/lib/workspace-graph.js:35-37` 的注释明确说旧缓存写整数 3、`readWorkspaceGraph` 只认字符串、升级后会原地重建。**实现看起来已完成**，但「重建正确」是否有测试锁我没验。
- 「12 命令 / 48 工具的映射有测试」：`tests/lang.js:249` 存在 `yuan: CLI commands and MCP tools stay in a 12 ↔ 48 mapping`。**测试存在**，但「不对称项已逐条决定」这半句我没验。

---

## 6. 待你决策（按优先级）

### 6.1 3.8 的切割（最高优先）

3.8 代码已在树上，但收编线（A 组 6 项）没动。两个选择：

- **最小可发**：v4 + 存储/性能线 + Yuan A/B/C + 两条测试锁 + engines/CI + Xi as-of/预算上报。把 receipt v2、收编（连带 `GRAPH-SCHEMAS.md` 与遍历收敛锁）、Xi P1 显式推到 3.8.1 / 3.9。
- **完整 3.8**：把收编做完再发。代价是 3.8 周期显著拉长，且收编要重跑双跑。

我倾向最小可发，但这是你的决定。给一个明确的 go/no-go 清单。

### 6.2 receipt v2 接 `compileContract`

现状：`shared/graph-receipt.js` 已存在、11 项测试过，但**不在 `shared/manifest.json`**，`compileContract` 没调用它。

接线需要把 4 个文件加进 manifest：`graph-primitives.js`、`graph-store.js`、`merkle.js`、`graph-receipt.js`；`targetsByFile` 只给 `["lib","lang/lib"]`，**不带 `lite/lib`**。

**这不是纯打包动作**：`upgradeReceipt` 是追加式的（v1 字段不动，测试锁住了），但一旦 `compileContract` 调用它，`.ctxpack.md` 的内嵌回执就多出 `v / kernel / canonicalization / graphRoot / leafCount / proofs / prevReceiptHash / verification`。现有 `verifyCtxpack` 按 `RECEIPT_BLOCK_RE` 匹配 `contextpocket-receipt/v1` 且只校验 `bodySha256 / memoryDigest / git.head / scope` —— 追加字段它不认也不拒，所以 **v1 兼容性成立**，但**字节稳定性会变**，且同时动主包和 Yuan 包基线（Xi 不进）。

你决定接不接、何时接。

### 6.3 收编切不切

若选 6.1 的「完整 3.8」，切换顺序：定决策 → 映射表 → 迁四个消费者 → 在 v4/v2 上双跑逐条对齐 → 人工确认 → 删旧实现。**不要跳过双跑直接切。**

### 6.4 版本与发布

三包版本号仍是 `3.7`，`CHANGELOG.md` 里 3.8 还挂在 `[Unreleased]`。发之前必须跑发布门禁：`npm run test-memory-quality`、`npm run evaluate-memory`、`npm run smoke`、`npm run smoke-live`、`npm run verify-format`，并说明哪些没跑。**不要自行 `git commit / push / tag`。**

npm 发布继续搁置，除非维护者重新明确授权。

### 6.5 `graph-primitives` 真零 require

建议**不做**：只 require 内置 `crypto`，已满足「零新增运行时依赖」；手写 SHA-256 是安全关键代码，风险大于收益。除非要把「浏览器离线验证证明包」单独立项，否则维持现状。

---

## 7. 硬约束

- **不改门禁数字**；场景变更必须写日期、原因，两个口径都报，不许只报好看的那个
- **估算不冒充实测**；每步汇报「改了哪些文件、跑了哪些命令、实测数字、估算与实测的区别、还有什么没解决」
- 一次只推进一条；先读代码与文档，再改
- 改 `shared/manifest.json` 后跑 `sync-core` / `sync-yuan-quan`；改主包白名单文件后同步 `lite/tests/metrics.js`
- **Xi 的文件数 / 体积 / 模块数基线不许上漂**（体积容差是 `max(2.0 kB, 1%)`，基线随定版更新、容差不动）
- **不新增 MCP 工具名**（3.12 除外）；Xi 保持 11 命令 / 11 工具
- 不 commit / push / tag
- 既存脏改动不要动：`lite/lib/help.js`、`lang/lib/graph-query.js`、`.trae/documents/*`、`docs/HANDOFF-3.7-CAUSAL.md`、`docs/dev-notes/handoff/HANDOFF-3.6.md` 与 `HANDOFF-3.7.md` 的删除
- 破坏性或改 v4 词汇的决定：先交决策 memo，等我确认后再写代码

**门禁测试本身的陷阱**：加 CI job / 新增 flag 时，门禁测试可能因为「单点替换」判据而假绿。本轮踩过两次 ——

1. CI 加 `xi-lite` job 后文件里有两个 `actions/checkout@v5`，测试用 `wf.replace()` 只替换第一个，回退第一个时另一个仍命中，门禁不再报红。已改为「不得出现 v4 及更早」+ 全局替换，**判据已验证会红**。
2. Xi 新增 flag 后体积基线 134.9 → 138.3 kB 超出 2.0 kB 容差。按该文件惯例上调基线并注明原因，没有放宽容差、没有砍解释性注释。

改门禁测试时，**必须验证它仍然会红**（注入偏差跑一次），否则等于把门禁改松。

## 8. 必跑门禁

```text
node scripts/sync-core.js
node scripts/sync-yuan-quan.js
npm run lint
node tests/run.js
node tests/run.js lang
node lite/tests/run.js
npm pack --dry-run --json        # 仓库根
cd lang && npm pack --dry-run --json
```

基准：`node scripts/bench-graph.js`（默认不写盘）；剖析：`node tests/profile-graph.js`（只读，只写 `os.tmpdir()`）。

## 9. 已知坑

- `log append` 必须带 `--gist`
- `workspace add <name> <path>` 两个位置参数；`pocket` 的第二个词是口袋名，不是 action
- MCP 的 `isError` 是显式 `false`（不是 undefined）；server 启动横幅在 stderr
- 内联 `node -e` 带正则容易被引号打断，复杂逻辑写临时 `.js` 文件
- 环境可能掉线；未确认结果的写操作不要重放
- 看到 `{"ok":false}` 不要猜原因，读完整错误字段或直接跑底层模块定位
- `lite/tests/compat.js` 是整图逐字锁（`deepStrictEqual(liteGraph, mainGraph)`），不是字段投影 —— 改派生层前先想清楚

## 10. 交付格式

先给我三样东西，不要动代码：

1. **决策 memo**：第 6 节逐条，格式为
   `决定 / 理由 / 代价与放弃的保证 / 验证判据（命令 + 期望） / 回滚`
2. **任务清单**：P0/P1/P2，每项含
   `目标 / 改动面 / 完成判据 / 风险 / 依赖 / 预计需要我拍板的点`
3. **一句话建议**：先做哪一件，为什么。

有不确定就写明假设，不要编数字。现在开始。
