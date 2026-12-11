# 交接任务：ContextPocket 3.8 决策与后续推进

> **已被 `HANDOFF-PROMPT-3.8-CLOSEOUT.md` 取代（2026-12-09）。** 本文件的基线是 2026-12-06，
> 其中 §4.1 的四个 schema 决策已拍板、§4.3 的 `engines.node` 已落地、§4.6 之外还新增了
> Xi `graph --as-of` 与预算上报、CLI ↔ MCP 一致性测试锁。要接手 3.8 请读 CLOSEOUT 那份；
> 本文件只作决策沿革保留，数字与状态均已过期。

> 用途：把本文件整段交给下一个接手 3.8 的 AI。它应先用第 3 节核对现状，再按第 4 节做决策、第 8 节交付，不要直接改代码。
> 基线时间：2026-12-06。所有数字引用前必须复跑，估算不许当实测。

你是接手 ContextPocket 3.8 的工程负责人。这一轮先不要写代码，先完成三件事：

1. 对第 4 节的待决策逐条给出**最终选择**（不是只列选项），写清理由、代价、验证方式、回滚方式；
2. 给出按收益/风险排序的后续任务清单，每项带 go/no-go 判据；
3. 给出“先做哪一件”的建议。

等我确认后再改代码。低风险、纯只读、补测试类的任务可以申请直接做。

## 1. 先读这些（按顺序，读完再动）

- `docs/DECISIONS-3.8.md`：3.8 全部决策、实测与待拍板；§9 是已拍板的性能线，§10–14 是落地记录
- `docs/PLAN-3.8-FOLLOWUP.md`：Yuan 的 A/B/C 三档与收尾
- `docs/ROADMAP.md` §13.1：门禁原文与场景变更记录
- `docs/BENCH.md`、`docs/PROFILE-3.8.md`、`docs/WORKSPACE-GRAPH-DUALRUN.md`
- `docs/GRAPH-VERIFICATION.md`、`docs/CANONICALIZATION.md`、`docs/DERIVE-BLOCKS.md`
- `shared/manifest.json`、`package.json` 的 `files`、`lite/tests/metrics.js`

## 2. 仓库与环境

- 根目录：`C:/Users/13401/Desktop/项目/ContextPocket-git`
- 四个面：Quan = 仓库根；Xi = `lite/`；Yuan = `lang/`
- Windows + PowerShell 7.6；跑真实 derive / git 前先：
  `$env:PATH = "C:\Program Files\Git\cmd;" + $env:PATH`
- 当前版本仍是 **3.7**，3.8 未发版；工作树未 commit / push / tag
- 工作树里有大量未提交改动（3.8 全部工作）。不要 reset / checkout / stash，也不要按 `git status` 的 M/?? 判断新旧

## 3. 已经完成、不要重开

**Quan 3.8 存储与查询**

- store 内核：manifest + strings/nodes/edges/adjacency/leaves/deps，`graph-store/v1`
- `graph rebuild` 双写 legacy JSONL + store 缓存；同一快照删掉重建逐字节一致
- `graph stats` / `graph merkle [--proof|--absent]` / `graph verify --deep`
- v3 查询面 `show/path/impact/lint` 切 fresh store；stale/corrupt 自愈；missing 现场派生但不写盘
- 缓存图必须走 `createSnapshot(pocketDir).nodeGraph`，带 Evidence 节点；裸 `buildNodeGraph` 只有 2 个节点，不可用
- 新鲜度同时比 Markdown 源哈希与 Git `changedFilesHash`

**Quan 3.8 性能线（已按 BENCH 实测通过 1k 三条门禁）**

- 编码器单缓冲 + 黄金向量锁
- b 档：`outEdgeSummary` 惰性化，查询路径不算摘要
- a 档：读路径只做段 CRC + 结构可解析 + manifest 根比对；全量叶/根复算挪到写时与 `graph verify --deep`；“加载即自洽”已显式放弃并写入文档
- `deps/v2` 块粒度增量；单块增量 1k 4.1%、10k 3.9%
- 1k：冷重建 p95 92.18ms（≤300）、热查询 p95 2.87ms（≤5）、单块增量 4.1%（≤10%）
- 10k：冷重建 p95 853.68ms（≤1.5s）、单块增量 3.9%（≤5%）、内存 131.7MB（≤200）
- 10k 热查询 p95 28.14ms 未达 ≤10ms，但 ROADMAP 明确 10k 只在有真实 10k 口袋时才作发布门禁，目前仅记录

**Yuan 后续线**

- A 档：5 个图模块进 `lang/lib`，Yuan 的 6 个 graph action 与 MCP 工具恢复
- C1：`context --schema`，词汇表逐条核自代码
- C2：12 命令 ↔ 48 工具映射锁；`quan-pocket.js` 的 40 条 `require('../lib/…')` 解析锁
- B3：缓存版本字符串 `workspace-graph/v4`；`localeCompare` 清零，全部码点排序
- B1：`workspace graph [--deep]` 只读盘面
- B2：`workspace overlap` 跨口袋重叠报告，MinHash → 精确 Jaccard，只读、非证据、不进 `--expand`
- 顺带修掉：带 ADR 的口袋因块归属缺失导致 `graph rebuild/stats/verify` 退 1 的 Quan 回归（`degradedHome()`）

**当前基线（引用前必须复跑，数字会随机器漂）**

- `sync-core` 49 files / 107 copies；`sync-yuan-quan` 25 files
- lint 275 个 js；`tests/run.js` 42 个套件块 699 条全过，lang 41 passed
- 主包 109 文件 / 566995 字节，`lite/tests/metrics.js` 基线 567.0
- Yuan 包 99 文件 / 477455 字节
- Lite metrics：Lite 134.9 kB / full 567.0 kB

## 4. 待你决策（按优先级）

### 4.1 收编的 4 个 schema 决策 + Claim 不变量（最高优先）

现状只是建议，未拍板：

- **tag**：建议不给 v3 加 `tag` 节点 / `tagged` 边；放 Yuan 注记层，稳定键 `pocket:tag:name`；加锁“注记层不产生 claim / evidence”
- **pref**：建议不映射到 `Rule`（会把偏好伪装成有证据强度的断言）；同样放注记层
- **日期**：建议新增可选 `occurredAt`（epoch day），保留 `recordedAt` 为轮次序号；改 `recordedAt` 会让现有 v3 语义全变
- **scope / basis**：建议 v3 边新增 `span: intra|cross` 与 `basis: string`，不复用 `scope`；加锁“v3 的 scope 永不取 intra/cross”
- **Claim 引用不变量**：跨口袋引用不得指向 `Claim`（id 是内容哈希，会漂移），只允许 `Event` 或 `File`

你要逐条选一个方向，并说明：改动面（`NODE_FIELD_SPEC` / `EDGE_FIELD_SPEC` / canonicalization / 黄金向量 / 缓存版本）、迁移影响、测试锁、回滚方式。若选择“动 v3 词汇”，必须给出比现有建议更强的理由。

### 4.2 收编切换本身

建议仍是**不切**。前置条件：4.1 定完；四个硬编码旧 id 的消费者（`seedIdsFromSearch`、`seedIdsFromStatus`、`knowledgeSourceNodeId`、`resolveAsOfDate`）迁移完；门禁全绿。切换顺序：定决策 → 映射表 → 迁消费者 → 双跑逐条对齐 → 人工确认 → 删旧实现。给一个明确的 go/no-go 清单。

### 4.3 `engines.node`

现状三个包都是 `>=14`，CI 只有 18/20/22。建议 Quan/Yuan 改 `>=18`；Xi 保持 `>=14`，但必须先在 CI 加 14/16 job 跑 `lite/tests/run.js`，跑通后再写进文档。你决定是否现在做、分几步。

### 4.4 receipt v2 接 `compileContract`

需要把 4 个文件加进 `shared/manifest.json`：`graph-primitives.js`、`graph-store.js`、`merkle.js`、`graph-receipt.js`；`targetsByFile` 只给 `["lib","lang/lib"]`，**不带 `lite/lib`**。主包与 Yuan 包的文件数/体积基线会变，Xi 三项基线不许上漂；同步 `lite/tests/metrics.js`。你决定接不接、何时接。

### 4.5 `graph-primitives` 真零 require

建议不做：只 require 内置 `crypto`，已满足“零新增运行时依赖”；手写 SHA-256 是安全关键代码，风险大于收益。除非要把“浏览器离线验证证明包”单独立项，否则维持现状。

### 4.6 版本与发布

3.8 代码已在树上但版本仍是 3.7。你决定：发 3.8、拆 3.8.1（只含 A 档修复），还是先不发。发之前必须跑发布相关门禁：`npm run test-memory-quality`、`npm run evaluate-memory`、`npm run smoke`、`npm run smoke-live`，并说明哪些没跑。不要自行 `git commit/push/tag`。

### 4.7 3.9 边界

已知要留给 3.9：c 档零拷贝查询；legacy `graph`（view）与 `search --expand` / `why --expand` 迁 v3（需要 id 适配层）；跨口袋 `--workspace` 查询形式；`docs/QUERIES.md` 作为 3.9 前置。3.12 才是证明包交换。你给出 3.9 的最小范围建议，不要顺手扩项。

## 5. 硬约束

- **不改门禁数字**；场景变更必须写日期、原因，两个口径都报，不许只报好看的那个
- **估算不冒充实测**；每步汇报“改了哪些文件、跑了哪些命令、实测数字、估算与实测的区别、还有什么没解决”
- 一次只推进一条；先读代码与文档，再改
- 改 `shared/manifest.json` 后跑 `sync-core` / `sync-yuan-quan`；改主包白名单文件后同步 `lite/tests/metrics.js`；Xi 的文件数/体积/模块数基线不许上漂
- 不新增 MCP 工具名（3.12 除外）；Xi 保持 11 命令 / 11 工具
- 不 commit / push / tag
- 既存脏改动不要动：`lite/lib/help.js`、`lang/lib/graph-query.js`、`.trae/documents/*`、`docs/HANDOFF-3.7-CAUSAL.md`、`docs/dev-notes/handoff/HANDOFF-3.6.md`、`HANDOFF-3.7.md` 的删除
- 破坏性或改 v3 词汇的决定：先交决策 memo，等我确认后再写代码

## 6. 必跑门禁

```text
node scripts/sync-core.js
node scripts/sync-yuan-quan.js
npm run lint
node tests/run.js
node tests/run.js lang
node lite/tests/run.js metrics
npm pack --dry-run --json        # 仓库根
cd lang && npm pack --dry-run --json
```

基准：`node scripts/bench-graph.js`（默认不写盘）；剖析：`node tests/profile-graph.js`（只读，只写 `os.tmpdir()`）。

## 7. 已知坑

- PowerShell 向原生进程传含空格的字符串不会拆分，用显式参数数组
- `log append` 必须带 `--gist`
- `workspace add <name> <path>` 两个位置参数；`pocket` 的第二个词是口袋名，不是 action
- MCP 的 `isError` 是显式 `false`（不是 undefined）；server 启动横幅在 stderr
- 内联 `node -e` 带正则容易被 PowerShell 引号打断，写临时 `.js` 文件
- 环境可能掉线；未确认结果的写操作不要重放，先 `manage_environment` 确认
- 看到 `{"ok":false}` 不要猜原因，读完整错误字段或直接跑底层模块定位

## 8. 交付格式

先给我三样东西，不要动代码：

1. **决策 memo**：七组逐条，格式为
   `决定 / 理由 / 代价与放弃的保证 / 验证判据（命令 + 期望） / 回滚`
2. **任务清单**：P0/P1/P2，每项含
   `目标 / 改动面 / 完成判据 / 风险 / 依赖 / 预计需要我拍板的点`
3. **一句话建议**：先做哪一件，为什么。

有不确定就写明假设，不要编数字。现在开始。
