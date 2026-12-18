# 3.9 基准与真实验证（M5 收口）

> 实测时间：2026-12-17。环境：Windows 11 / win32 x64、AMD Ryzen 7 8745HS（Radeon 780M）、13.8 GB RAM、Node v22.23.2。
> 三个脚本都是**手工基准**，不进 `npm test`；数据可用同一条命令复现。合成夹具与真实脱敏项目分开报告，**不把合成夹具当真实任务提升**。

| 脚本 | 测什么 | 命令 |
|---|---|---|
| `tests/profile-fastlane.js` | Xi 追加快路径 / 精确读取 / 最近窗口，快慢路径对照 | `node tests/profile-fastlane.js --sizes 100,500,2000 [--json]` |
| `tests/profile-retrieval.js` | Quan `graph-retrieval/v1`：100 / 1k / 10k / 100k 节点（10× 边）规模与查询对照 | `node tests/profile-retrieval.js [--large] [--json]` |
| `tests/profile-real-project.js` | 真实脱敏项目（token-dashboard）建口袋、八查询对照、上下文字节、Yuan 工作区对照 | `node tests/profile-real-project.js <projectDir> [--json] [--keep]` |

---

## 1. Xi Fast Lane（合成日志，快路径 vs 全量参考）

`--sizes 100,500,2000`（log 大小 KiB → 块数），所有快慢对照 `parity=OK`：

| log KiB | blocks | append fast ms | append full ms | exact fast ms | exact full ms | exact parsed fast/full | window fast ms | window full ms | window parsed fast/full |
|---|---|---|---|---|---|---|---|---|---|
| 100 | 603 | 25.03 | 91.38 | 4.43 | 25.24 | 1/603 | 4.09 | 19.11 | 5/603 |
| 500 | 2970 | 26.44 | 189.15 | 12.86 | 109.4 | 1/2970 | 12.51 | 102.62 | 5/2970 |
| 2000 | 11770 | 25.16 | 783.5 | 38.62 | 395.79 | 1/11770 | 45.8 | 345.93 | 5/11770 |

- 追加快路径耗时基本恒定（约 25 ms），全量路径随日志线性增长（91 → 784 ms）；快路径门槛 `FAST_TAIL_BYTES = 64 KiB`，所以没有测 20 KB 以下的小规模。
- 精确读取只解析 1 块（全量 603 → 11770 块）；最近窗口只解析 5 块；读取范围与结果一致（`parity=OK` 逐字比对）。
- 这是进程内函数级计时，不等价于冷启动 CLI 延迟；`lite/tests/fastlane.js` 另有功能与回退用例锁正确性。

## 2. Quan RetrievalBench（合成图，100k 节点 / 1M 边）

`node tests/profile-retrieval.js --large`。图由 `tests/fixtures/retrieval/generate.js` 确定性生成（边数 = 节点数 × 10）。

| 规模（节点/边） | locator B | pageCount | 单次命中读 B | hit p50 ms | filters B | Claim postings | wrong |
|---|---|---|---|---|---|---|---|
| 100 / 1,000 | 1,592 | 2 | 792 | 0.10 | 1,779 | 8 | 0 |
| 1,000 / 10,000 | 12,680 | 16 | 864 | 0.09 | 16,238 | 119 | 0 |
| 10,000 / 100,000 | 124,352 | 157 | 936 | 0.02 | 160,238 | 1,008 | 0 |
| 100,000 / 1,000,000 | 1,237,904 | 1,563 | 984 | 0.05 | 1,600,238 | 10,032 | 0 |

- 单次定位命中读取量 792 → 984 B：10k → 100k 图扩大 10 倍仅增加约 5.1%（远小于线性），`wrong=0`；locator / filters 段总大小随规模增长，但命中只读定位页，不反序列化全图。
- 100k / 1M 规模在 13.8 GB 机器上跑通（`CP_RETRIEVAL_LARGE=1 node tests/run.js retrieval-fixtures` 也通过）。

查询对照（快档句柄 vs 全量真值，业务载荷逐字比对）：

| 规模 | query | fast mode | fast ms | full ms | fast scanned | full scanned | ranges | retrievalBytes | returned | parity |
|---|---|---|---|---|---|---|---|---|---|---|
| 100 | filter-claim | exact-locator+filters | 0.23 | 0.11 | 8 | 100 | 0 | 32 | 8 | OK |
| 100 | evidence-for | exact-locator+adjacency-range | 0.36 | 0.15 | 1 | 100 | 1 | 872 | 6 | OK |
| 1,000 | filter-claim | exact-locator+filters | 0.41 | 0.68 | 119 | 1,000 | 0 | 476 | 20 | OK |
| 1,000 | evidence-for | exact-locator+adjacency-range | 0.20 | 1.49 | 1 | 1,000 | 1 | 852 | 3 | OK |
| 10,000 | filter-claim | exact-locator+filters | 1.86 | 3.96 | 1,008 | 10,000 | 0 | 4,032 | 20 | OK |
| 10,000 | evidence-for | exact-locator+adjacency-range | 0.21 | 17.98 | 1 | 10,000 | 1 | 1,000 | 3 | OK |
| 100,000 | filter-claim | exact-locator+filters | 24.91 | 43.03 | 10,032 | 100,000 | 0 | 40,128 | 20 | OK |
| 100,000 | evidence-for | exact-locator+adjacency-range | 0.37 | 173.20 | 1 | 100,000 | 1 | 1,028 | 4 | OK |

查询口径说明（实测，不粉饰）：

- 结构过滤 `filter-claim` 的扫描节点数随 postings 而非全图增长（100k 时 10,032 vs 100,000），读取 `filters.bin` 对应列 postings（40,128 B）；100k 单次快慢 24.91 vs 43.03 ms，只代表本次单机单次，不宣称普遍毫秒级加速。
- **一跳邻接 `adjacency-range` 已接入 Query IR 执行器**（`exact-locator+adjacency-range`）：`evidence-for` 的定位走 `locator.bin` 命中 1 个节点，Expand 只读该节点的邻接区间 `ranges=1`，扫描节点数 1 vs 100,000；`retrievalBytes` 在 100 / 1k / 10k / 100k 上为 872 / 852 / 1,000 / 1,028 B（只随 `log2(pageCount)` 与度数变化，100k 较 10k 仅 +2.8%）。100k 单次 0.37 vs 173.20 ms。`stats.loadedSegments` 为 `['locator.bin','adjacency.bin']`。
- `path` 的最短路径 BFS 也复用邻接区间（out / in / both，`path` 与 `pathEdges` 与全量逐字一致，`tests/graph-retrieval.js` 第 8 条），不再为找路径全表扫边。
- 邻接段沿用冻结的 `graph-store/v1` 布局：出方向读 `outOffsets/outTargets/outTypes`（`8 + 8×degree` B）；冻结布局里入方向只有 `inOffsets/inSources`、没有类型列，因此入方向 `types=null`、读 `8 + 4×degree` B，不修改布局与黄金向量。
- 未等值条件（如 `orphans` 的 `isNull`）仍如实走 `full-scan-reference`，`stats.loadedSegments=[]`、`retrievalBytes=0`，不冒充快档。

## 3. Context Capsule 夹具（小规模，不宣称省 Token）

`tests/profile-retrieval.js` 的 Capsule 夹具行（带一条 🔒 红线的 linked pocket）：

| pocket md B | 默认 pack B | capsule B | capsule / pack | complete | omissions | gaps |
|---|---|---|---|---|---|---|
| 5,455 | 1,270 | 1,955 | 1.539 | false | 0 | 1 |

小夹具上 capsule 的 JSON（带锚点、预算、缺口）比默认 pack 的紧凑文本更大；`gaps=1`、`complete=false` 如实给出。**Token 降幅 30% 只是实验目标，本次实测没有达成，也不作为发布承诺。**

## 4. 真实脱敏项目对照（token-dashboard）

项目：`C:\Users\13401\Desktop\项目\token-dashboard`（真实 TypeScript 小项目）。脚本把它复制到临时目录，按固定规则脱敏后建口袋，原项目一个字节不写。

- 脱敏副本：10 个文本文件 / 324,251 B；命中 `secret-assign=2`、`win-user-path=1`（只报次数，不打印原文）。
- 真实口袋：`2026-12-02.md` 的 **7 条真实工作记录**逐条写成 T-block；README 的“不访问外网，不上传数据，不需要额外账号”写成 🔒 硬约束。结果：**26 节点 / 9 边 / 8 个 File 节点**。
- CLI 级检查：`graph rebuild` ok；`graph verify --deep` ok；`graph relations` 10 条；`distill --candidates` 0 条（这份记录没有重复确认 / ADR 谱系，如实报 0）。

八个命名查询：快档（或如实回退）vs 全量真值，**8 / 8 载荷逐字一致（OK）**：

| query | fast mode | parity | returned | scanned fast/full | retrievalBytes |
|---|---|---|---|---|---|
| deps-of | exact-locator+adjacency-range | OK | 5 | 1/26 | 864 |
| evidence-for | exact-locator+adjacency-range | OK | 0 | 1/26 | 800 |
| tests-for-claim | exact-locator+adjacency-range | OK | 0 | 1/26 | 800 |
| claims-by-file | exact-locator+adjacency-range | OK | 0 | 1/26 | 800 |
| active-at | exact-locator+filters | OK | 0 | 0/26 | 0 |
| conflicts | exact-locator+adjacency-range | OK | 0 | 26/26 | 524 |
| orphans | full-scan-reference | OK | 0 | 26/26 | 0 |
| path | exact-locator+adjacency-range | OK | 0 | 1/26 | 808 |

- 6 个查询走 `locator.bin + adjacency.bin`（`conflicts` 的 `from=ALL` 仍扫 26 个种子节点，但 Expand 读邻接区间 524 B；其余 5 个只定位 1 个节点）；`active-at` 走 `filters.bin`；`orphans` 因 `isNull` 非等值条件如实走全量参考。
- `source-locator` 不另建冻结段：本版按「`from.node = file:<path>` 的 `exact-locator` 定位 + `filters.bin` 的 `source` 等值键」覆盖；无等值键的来源条件仍走 `full-scan-reference`。

上下文字节（任务：`openDashboard Windows 分支 URL 截断 修复`）：

| 口袋全部 md | 默认 pack | capsule | capsule complete | omissions |
|---|---|---|---|---|
| 9,551 B | 644 B | 1,196 B | true | 0 |

即使在这个 7 轮小口袋上，capsule 仍比默认 pack 大（1,196 vs 644 B）；这正是 §3 不宣称省 Token 的原因。

Yuan 工作区对照（同一脱敏口袋注册进临时 workspace）：

- `workspace init` / `workspace add` 成功；`workspace query deps-of real:event:T1 --json` 成功；
- 返回 5 个节点，`perPocket` 业务载荷与 Quan `graph deps-of event:T1` **逐字一致（OK）** —— 把 M4 的逐字差分从合成夹具复现到了真实脱敏口袋。

**未测 / 保留项**：

- `TaskBench`（真实模型任务成功率、返工次数、人工修正次数）**未建立、未测**；
- 另两个本地候选（VibeRMP、req-spy）没有 `YYYY-MM-DD.md` 日期工作记录，脚本建出的口袋是 0 轮的（只有 11 个模板节点），不适合做对照，弃用；
- 该真实项目只有 26 节点，是“现实语法 / 真实文件名 / 真实工作记录”的验证，不是“大图性能”验证（大图看 §2 合成夹具）。

## 5. 回滚路径验证（对应 PLAN §12）

| §12 回滚项 | 验证出处 | 结果 |
|---|---|---|
| Xi 快路径整体退回全量参考 | `lite/tests/fastlane.js`（`CP_LITE_FAST=0` 回落 full）+ 本文件 §1 parity | 通过 |
| Capsule 关闭后旧 `pack` 不变 | `tests/context-capsule.js`（默认 pack 输出与 schema 不回归） | 通过 |
| 删 `assets/graph/retrieval/` 退回全量参考，业务结果不变 | `tests/rollback.js`（本次新增，进主套件）：删目录后 `graph active-at` 自动回退 `full-scan-reference`（`plan.fallback=true`、`fallbackReason=STALE_RETRIEVAL_INDEX`、`stats.retrievalBytes=0`），业务载荷与删前逐字相同；`graph verify --json` 仍 `ok`；`graph rebuild` 后 retrieval 目录逐字节复原、查询回到 `exact-locator+filters` | 通过 |
| 全新未建缓存的口袋直接查询 | `tests/rollback.js`：full-scan 且 `plan.fallback=false`、`fallbackReason=null` | 通过 |
| 删 Relation Ledger 缓存不影响 Markdown 关系源 | `tests/workspace-relations.js`（账本可删可重建、`RELATION_SOURCE_MISSING` 告警） | 通过 |
| 未批准 Distill Candidate 不落盘 | `tests/distill-candidate.js`（未批准不落盘、不自动创建知识层）+ 本文件 §4 `--candidates` 只读 0 条 | 通过 |

## 5.1 MemoryBench / RelationBench（P0 确定性夹具，进主套件）

- **MemoryBench**（`tests/memory-bench.js`，2 条）：固定 linked pocket + 🔒 红线的黄金任务。必需证据召回 1.0（硬约束 / 当前决策 / 直接证据三类均命中）；被 Supersedes 的旧决策文本混入 0；锚点引用完整率 1.0（每条 `source-anchor/v1` 校验通过且 `sourceHash` 对得上快照）；锚定文本唯一率 1.0（无重复内容）。预算 256 B 时 3 条硬约束全部保留，被裁项带合法 anchor 进入 `omissions`（含 `budget` 与 `hard-constraint-over-budget`），`complete=false`；源文件追加一行后旧 capsule 展开报 `STALE_CAPSULE`。
- **RelationBench**（`tests/relation-bench.js`，2 条）：两口袋跨域关系的确定性生命周期。弱证据（`lexical`）确认被 `BASIS_TOO_WEAK` 拒绝；事件正文变更后 `snapshot` 关系变 `stale(SNAPSHOT_CHANGED)`，确认被 `STALE_REQUIRES_REBIND` 拒绝且不自动重绑；文件 `src/a.ts → src/b.ts` 改名后 `existence` 关系变 `stale(ENDPOINT_MISSING)`，显式 `rebind` 生成 `supersedes` 新关系、旧关系 `retracted`；撤回后确认被 `RETRACTED_TERMINAL` 拒绝；账本重算 `ledgerVersion` 相同；每条跨口袋关系两端的 `trustDomain` 均为 `td:` 且互不相等。实测全部通过（`verifyRelations` issues=0）。

## 5.2 TaskBench（`tests/task-bench.js`，手工基准，不进 `npm test`）

- **定位**：PLAN §9.1 第三层。测真实任务的「返工轮数 / 补充展开次数 / 完成结果」，必须由真实模型产生；没有模型就没有成功率。
- **无模型行为**：未设置 `CP_TASKBENCH_CMD` 时只打印 `SKIPPED — no model configured`，不输出任何成功率数字（`exit 0`）。
- **模型适配协议**：`CP_TASKBENCH_CMD` 指向的命令从 stdin 读整段 prompt、向 stdout 写答案正文、退出码 0 视为有答案；`CP_TASKBENCH_LABEL` 可给这次运行起名。
- **任务形状**：`[{ "id", "query", "expect": [...], "forbid": [...] }]`；`expect` 是答案必须包含的锚定文本，`forbid` 是不得出现的文本（被 Supersedes 的旧决策等）。可用 `--tasks` 指到自己的任务文件，`--dir` 指到真实口袋。
- **判分**：期望锚点全部命中且 forbidden 零命中才算通过；失败后最多重答 `--rounds` 轮（默认 2），每轮把 capsule 记过的 omissions 逐条展开（`--expand-per-round`，默认 2），展开条数如实计入 `expansions`；没有可展开内容时只重答、不虚增展开。全部任务通过时退出码 0，否则 1。
- **口袋定位**：`--dir` 可以指项目根（自动找 `ContextPocket/`）或直接指口袋目录；不传 `--dir` 时用内置合成夹具跑。
- **自检**：`node tests/task-bench.js --self-test` 用内置 stub 模型验证「泄漏被拒 → 重答通过」「不知道算失败」「无可用展开时不虚增 expansion」「返工轮数如实计」共 5 项，输出明确标注 stub，不是模型结果。
- **未测**：当前没有接入任何真实模型，因此**没有真实任务成功率**；本文件与 README 均不宣称任务成功率提升。

## 6. 门禁数字 vs 实验目标（PLAN §9.4 / §13）

**硬门禁（必须全绿）**

- 快档与全量参考路径业务载荷逐字一致：合成夹具 7 查询 + 100k 规模 + 真实项目 8 查询 + Yuan perPocket，`diff=0`（`tests/graph-retrieval.js`、`tests/workspace-retrieval.js`、`tests/rollback.js`）。
- 索引过期 / 损坏时报 `STALE_RETRIEVAL_INDEX` / `RETRIEVAL_INDEX_CORRUPT` 并回退全量，不指错节点（`tests/graph-retrieval.js`、`tests/rollback.js`，实测 `wrong=0`）；`adjacency.bin` 的 CRC 与 CSR 越界/截断/ordinal 越界都有独立用例（`graph-retrieval: adjacency-range validates CSR bounds and store crc before reading`）。
- Xi 快路径与参考路径一致：`lite/tests/fastlane.js` + §1 `parity=OK`。
- 旧 `pack` / v2 格式 / 零依赖 / 命令面（Xi 11/11、Quan 37/37、Yuan 12/48）不变：全套门禁。
- Yuan 含 Quan 全量能力、单口袋契约差异为零：`tests/capability.js`、`tests/workspace-retrieval.js`。
- 脱敏真实项目完成验证：§4。
- MemoryBench / RelationBench 确定性指标全绿：§5.1（`tests/memory-bench.js`、`tests/relation-bench.js`）。

**实验目标 / 未达标项（如实保留，不是发布承诺）**

| 项 | 状态 |
|---|---|
| Token / 上下文字节降幅 30% | **未达成**：小夹具上 capsule 比默认 pack 大（§3、§4）；没有真实任务对比，不宣称省 Token；按用户 2026-12-17 决定不再作为 3.9 阻塞项 |
| 一跳邻接扫描计数不随规模线性（§9.4 硬门禁） | **已达成**：`adjacency-range` 已接入执行器；100k `evidence-for` 扫描 1 vs 100,000，`retrievalBytes` 1,028 B，`ranges=1`，载荷 parity OK（§2） |
| 精确节点读取量不随无关图规模线性（§9.4 硬门禁） | **已达成**：单次定位读取量 10k→100k 仅 +5.1%（936→984 B），`wrong=0`（§2） |
| 端到端查询毫秒加速 | **分查询报告**：一跳 `evidence-for` 100k 单次 0.37 vs 173.20 ms；`filter-claim` 24.91 vs 43.03 ms，只代表单次实测，不宣称普遍毫秒级 |
| TaskBench 真实任务成功率 | **未测**：`tests/task-bench.js` 已建立（self-test 5 项通过），但未接真实模型，因此没有成功率；README / 文档不宣称任务成功率提升 |
| 100k / 1M 大图压测 | 已跑通（§2），但只是合成夹具 |

## 7. 复现

```powershell
cd "C:\Users\13401\Desktop\项目\ContextPocket-git"
node tests/profile-fastlane.js --sizes 100,500,2000
node tests/profile-retrieval.js --large
node tests/profile-real-project.js "C:\Users\13401\Desktop\项目\token-dashboard"
$env:CP_RETRIEVAL_LARGE = "1"; node tests/run.js retrieval-fixtures
node tests/run.js rollback
node tests/run.js memory-bench
node tests/run.js relation-bench
node tests/task-bench.js --self-test
# 接真实模型后（示例）：
# $env:CP_TASKBENCH_CMD = "node path\to\adapter.js"; node tests/task-bench.js --dir <pocket>
```

> 数字随机器、Node 版本与后台负载浮动；上表是 2026-12-17 单次实测，不作为绝对性能承诺。