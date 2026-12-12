# 交接任务：ContextPocket 3.9 —— M1 收口与 M2 开工

> 用途：把本文件整段交给接手 3.9 的 AI。它应先用 §0 只做核对并汇报，等我确认后才动手。
> 基线时间：2026-12-12 18:00。文中任何数字引用前必须复跑，估算不许当实测。
> 规划依据：`docs/PLAN-3.9.md`（施工版）。上一轮交接：`HANDOFF-PROMPT-3.9.md`。
> 决策记录：`docs/dev-notes/handoff/DECISION-MEMO-3.9-KICKOFF.md`。

你是接手 ContextPocket 3.9 的工程负责人。M0 已收口，M1 做完三分之二。这一轮的任务是**把 M1 收口，然后开 M2**。

## 0. 你这一轮只做这一件事

只读核对，不改任何文件，回复我 6 条：

1. 工作树状态。`git status --short` 应看到 **9 条 M + 2 条 ??**（清单见 §3.3）。`git log --oneline -5` 的 HEAD 是什么，上一轮的四个 commit 在不在。
2. 三套门禁的真实输出（命令见 §5），失败项原样贴出来，不许概括成"基本通过"。
3. 快路径实况：`node lite/tests/run.js fastlane` 是否 14 条全绿；`lite/lib/fastlane.js` 里的 `readTurns` / `readExact` / `planAppend` 三个入口在不在。
4. 版本常量是否仍是 `3.8`（根 / `lang` / `lite` 三份 `package.json`、四份 `edition.json`、三份 `lib/version.js`）。**M1 不升版本号**，如果发现有人升了，先报给我。
5. 你认为 M1 还差什么，以及 §4 里我列的剩余项是否准确。
6. 你打算怎么开 M2 的第一件事（一句话），以及需要我拍板的事（见 §9）。

**Gate 1（必须先回答，不许自己替我决定）**：M1 的改动目前**全部未提交**（9 M + 2 ??，零 commit）。你要明确告诉我走哪条：

- **A**：先把 M1 收口（补完 §4.1 的 Streaming Read），一并提交成一个里程碑 commit，再从干净基线开 M2；
- **B**：现在就把已完成的追加 / Tail / Exact 三条快路径提交，Streaming Read 单独一个 commit；
- **C**：在未提交的树上直接开 M2，接受"两个里程碑的改动混在同一棵树"的风险。

选 C 必须写清回滚方式和怎么区分两版改动。**没有得到我的明确答复前，不写代码。**

## 1. 先读这些（按顺序，读完再动）

- `docs/PLAN-3.9.md` §6 M1 / M2、§11 P0/P1/P2、§12 回滚与停止条件、§13 完成定义。
- `docs/dev-notes/handoff/DECISION-MEMO-3.9-KICKOFF.md`：上一轮七条拍板的结论，尤其 §1.5（`graph-retrieval/v1` 冻结为方案 A）与 §1.2（亚毫秒计时锁的绝对差出口）。
- `lite/lib/fastlane.js`：本轮的核心产出，608 行。**先读文件头的注释块**，那里写清了"为什么只读尾部"、"崩溃语义的代价"、"为什么切片仍交给同一个 parser"。
- `lite/lib/writer.js` 的 `appendLogBlock`、`lite/lib/query.js` 的 `recall` / `recallWindow`：看双路径是怎么接的。
- `lite/tests/fastlane.js`：452 行，14 条断言。**这是 M1 的验收标准本身**——它不比"快不快"，只比"是不是同一个答案"。
- `docs/PROFILE-3.8-BLOCK-LOCALITY.md`：块局部性的原始测量，M1 的设计依据。
- 代码侧再补：`lite/lib/parser.js` 的 `parseLogText` / `mergeLogs`、`lite/lib/search.js` 的 `scanAll`、`lite/lib/event-id.js` 的 `legacyEventIdForBlock`。

文档与代码冲突时，**以代码常量和测试为准**，然后停下来报告，不要按文档猜实现。

## 2. 仓库与环境

- 根目录：`C:\Users\13401\Desktop\项目\ContextPocket-git`
- 四个面：Quan = 仓库根；Xi = `lite/`；Yuan = `lang/`；Hai = `hai/`（本轮仍不动）
- 这台机器上 **Bash 可用**（Git Bash），但 `wc -c < "$f"` 这类组合在某些路径下会解析失败，统计字节改用 `fs.statSync().size` 或 PowerShell 的 `[System.IO.File]::ReadAllBytes()`。
- **禁止** `git reset`、`git checkout -- .`、`git stash`、`git clean`。上一轮全仓行尾规范化后 `git status` 冒出 30 条幻影 M，是靠 `git add --renormalize .` 清掉的——不要用 reset 解决这类问题。
- `shared/` 是共享核真相源：改 `lite/lib/parser.js` 等于改 `shared/parser.js`。正确顺序是**改 shared，再跑 `node scripts/sync-core.js --write`**，否则 `tests/shared.js` 会红（本轮踩过，见 §6.1）。
- 未提交不等于未完成。不要靠 `git status` 的 M/?? 判断新旧。

## 3. 已经完成，不要重开

### 3.1 M0（基线、契约、夹具）—— 已收口

- 四份契约落地：`docs/contracts/source-anchor.v1.md`、`context-capsule.v1.md`、`relation.v1.md`、`graph-retrieval.v1.md`。
- `graph-retrieval/v1` **冻结为方案 A**（CSR 邻接 + 64 条/页的 `locator.bin`）。否决 B 方案的理由在 `graph-retrieval.v1.md` §3，不是"等基准"，是代码证据：`shared/graph-store.js` 的 `encodeAdjacency()` 是标准 CSR，寻址公式不含总规模。
- 夹具与黄金向量可复跑（sha256 锁）：`tests/fixtures/retrieval/`、`tests/fixtures/contracts/`、`tests/fixtures/capability/`。
- 新增三套测试进 `tests/run.js`：`capability.js`、`retrieval-fixtures.js`、`contracts.js`。
- 行尾契约检查 `tests/verify-eol.js`（放 `tests/` 不放 `scripts/`，因为 `scripts/` 整目录在 npm `files` 白名单里，实测进包 +2.1 kB）。

### 3.2 M1 —— 追加 / Tail / Exact 三条快路径已完成

`lite/lib/fastlane.js`（新增 608 行）一个模块装两侧：

**写入侧**
- `planAppend()`：有界尾部检查（64 KiB），六种拿不准的情形一律退回全文——文件小于窗口、不以换行结尾、尾部无 T 标题、尾部编号非单调、截断且无 SESSION 行、`CP_LITE_FAST=0`。
- `appendBlock()`：单次 `appendFileSync`，不碰既有字节。
- `firstTFromHead()`：头部窗口读 `T<first>`，避免为 index 头再全文解析一次。

**读取侧**
- `scanStructure()`：一次扫描只认三类行（SESSION 分隔线、`## T<n>`、`## T<n>-fix`），逐行 `indexOf('\n')` 而不是 `split('\n')`（38 万行切成字符串数组会先分配 38 万个对象，其中只有 1% 是结构行）。
- `readTurns()`：只解析这一页的块。`total` 仍全量数一遍标题（CLI 会印出来，拿近似值糊过去就是撒谎）。
- `readExact()`：只解析这一块 + 全部更正块，`logData` 形状喂给原有的 `correctionsFor()`。
- 两条读路径都认 `CP_LITE_FAST=0`，与追加侧同一根拉杆。

**实测（同一台机器，best-of-5，单次进程内）**

| log.md | 块数 | `recall T1` 快 | 全量 | 窗口 5 条 快 | 全量 |
|---|---|---|---|---|---|
| 20 KB | 137 | 1.5 ms | 6.0 ms | 1.5 ms | 3.8 ms |
| 200 KB | 1 391 | 3.7 ms | 29.3 ms | 3.1 ms | 21.0 ms |
| 2 MB | 13 923 | 26.4 ms | 274.6 ms | 26.8 ms | 236.5 ms |
| 5 MB | 34 383 | 119.4 ms | 1 093.7 ms | 120.7 ms | 1 036.2 ms |

**小文件上也没有变慢**——所以不需要像 `planAppend` 那样加体积闸。20 KB 档位快 4 倍，因为 `recall` 原本是"全文解析 + 再全文读一遍取 rawText"，快路径把两次全量读都省了。

**可审计字段**：`recall` 与窗口模式的 `--json` 都带 `read: { path, totalBytes, scannedBytes, complete, truncated, parsedBlocks }`。`parsedBlocks` 是真正说明问题的那个数——5 MB 档位 `1` vs `34383`。

**验收（`lite/tests/fastlane.js`，14 条）**
- 追加侧 6 条：字节等价、只读尾部、连续追加、六种退回（每条都断言**退回原因**，不只是断言退回了）、回滚开关、SESSION 边界。
- 读取侧 8 条：逐字段等价、窗口等价、T 号窗口走快路径而日期窗口退回、**十种边界形状的矩阵**（空文件 / 单块 / 跨日 / 重复编号 / fix 块 / CRLF / BOM / 大字段 / UTF-8 截断 / 仅归档）、更正可达、回滚开关。

### 3.3 工作树的 11 条改动（未提交）

```
 M shared/parser.js                 只多导出一个 parseTags
 M lib/parser.js                    sync-core 同步产物
 M lang/lib/parser.js               sync-core 同步产物
 M lite/lib/parser.js               sync-core 同步产物
 M lite/lib/query.js                recall / recallWindow 接快路径（+101 行）
 M lite/lib/writer.js               appendLogBlock 双路径 + updateIndexHeader 加 firstTHint（+75 行）
 M lite/bin/context-pocket-lite.js  窗口模式 --json 加 read 字段
 M lite/tests/metrics.js            package files 34→35、package size 138.3→148.4
 M lite/tests/run.js                SUITES 加 fastlane.js
?? lite/lib/fastlane.js              新增 608 行
?? lite/tests/fastlane.js            新增 452 行
```

四个已有 commit（均未 push）：`7ad25e9` 规划基线 → `01889c2` 行尾契约检查 → `b9bc45b` M0 基线与契约冻结 → `7ed5672` 冻结 `graph-retrieval/v1` 方案 A 与黄金向量。

## 4. M1 还差什么

### 4.1 Streaming Read（P0 之外的第四项，还没做）

`PLAN-3.9.md` §6 的 M1 列了四项读取路径，前三项已完成。**Streaming Read 未做**，原因写在下面，需要你判断要不要做。

现状：`search` 是四条读路径里最慢的一条——5 MB 档位 1 342 ms。成本拆开是两半：`parseLogAll` 646 ms（建 3.4 万个块对象），`collectDocs` + 逐文档 `tokenize` 约 700 ms。

**不要用第二个解析器换速度。** 上一轮刻意守住的约束是"一个 parser，两种数据源"：`fastlane` 只决定切哪一段，理解那一段永远交给 `parseLogText`。写一个流式解析器能让 `search` 更快，但它和 `parseLogText` 对同一份文件的理解决不可能长期一致，而 `compat.js` 比的是最终块对象。

**可以安全做的那一半**：`scanAll` 里给每个候选文档加一层廉价预筛。依据是一个可证明的必要条件——`tokenize(text)` 产出的每个词元都是 `text` 的子串（CJK 二字组是子串，拉丁词是 `split` 出来的片段），所以"文档含全部查询词元"必然推出"文档含全部查询词元的子串"。用 `indexOf` 预筛只会拒绝**确定不命中**的文档，永远不会误杀真命中。这一步不改任何匹配语义，只需要在 `compat.js` 现有的跨包对照下复跑。

要不要做、做到哪一步，见 §9 第 3 条。

### 4.2 MCP 进程内复用（P1，可以不做）

`PLAN-3.9.md` §11 把它列在 P1："有真实需求再纳入 3.9，否则进入 3.9.x"。上一轮没有做，这一轮默认也不做——除非有人量出 MCP 侧重复解析真的占了大头。

## 5. 门禁命令（每次汇报都要贴真实输出摘要）

```bash
cd "C:/Users/13401/Desktop/项目/ContextPocket-git"

node lite/tests/run.js          # Xi 全套：25 + 8 + 1 + 12 + 14 = 60 条
node tests/run.js               # 主套件：743 条（含 lite.js 内嵌跑一遍 Xi）
npm run lint                    # 语法检查，288 个 js 文件
npm run verify-eol              # 行尾契约，396 个文本文件
npm run verify-format           # 金样本与格式
node scripts/sync-core.js       # 共享核一致性（--write 才写）
```

当前基线（2026-12-12 17:45 实测）：以上全部通过。Xi 包 35 文件 / 149.1 kB；命令面 11 / 11 未变。

## 6. 这一轮踩到的坑（别重踩）

### 6.1 改 `lite/lib/parser.js` 必须改 `shared/parser.js`

`tests/shared.js` 要求各版本与 `shared/` 逐字节相同。我一开始只改了 `lite/lib/parser.js`，主套件报 `lite/lib/parser.js 与 shared/parser.js 漂开`。正确顺序是改 `shared/` 再 `node scripts/sync-core.js --write`，它会同步 `lib/`、`lang/lib/`、`lite/lib/` 三份。

### 6.2 `eventId` 是派生的，不能在解析后再补字段

`legacyEventIdForBlock()` 用 `gist + when + session + sections` 算哈希。切片解析看不到 SESSION 行，我先解析再补 `block.session`，结果快慢两路给出不同的 `evt_…`——它们本该是同一个事件。

正确做法：**给切片前面垫一行合成的 `--- SESSION: <date> ---`**，让 parser 自己算出会话与身份，再把这垫出来的一行从行号里减掉。补在解析之前，不是解析之后。

### 6.3 `rawBlockText` 的边界比 `parseLogText` 宽一格

`rawBlockText` 的正则是 `/^##\s+T\d+\s*·/`，匹配不上 `## T1-fix ·`（`T1` 后面跟着 `-fix`，不是 `·`）。所以**更正块的正文会留在被更正轮的 `rawText` 里**。

这看着像 bug，但它是 3.8 既有的输出。快路径必须逐字复现，不能自作主张切干净——`recall` 打印的原文得一样。两个边界因此是分开的：解析边界认 `t|fix`，原文边界认 `t|session`。

### 6.4 `correctionsFor` 的 `[correction]` 分支依赖 `corrects`，而 `corrects` 只从 `gist + sections` 提取

按 `SKILL.md` 把 `Corrects T<n>: …` 写在块开头（preamble）时，`parseLogText` 会丢掉那行（它不在任何小节里），`corrects` 就是空的，这条更正永远不会被 `recall` 认领。

这是既有口径，快慢两路一致，所以不是 M1 的回归。**要不要修，见 §9 第 2 条**——修它会改变 `recall` 的输出，属于行为变更，不属于快车道。

## 7. 红线（违反即停）

- 未经明确批准不 commit / push / tag / Release。
- 不改 Markdown 作为唯一内容真相的地位；不为快路径引入任何派生缓存文件。
- 不新增运行时依赖。`fastlane.js` 只 require 了 `fs`、`path`、`constants`、`io`、`parser`。
- 口袋 `format: v2` 不变；Xi 不新增命令 / 不新增工具（11 / 11）。
- 快路径与全量路径结果不一致 → 立刻退回，先修正确性再谈性能。
- 不为性能数字降低正确性门禁：`metrics.js` 的绝对基线只能因为"功能真的变了"而上调，并在注释里写清是哪一行代码带来的。本轮上调两次（文件数 34→35、体积 138.3→148.4），理由都写在注释里。
- 只在合成夹具上宣称真实任务提升。M1 的数字是**解析成本**的数字，不是 Token 降幅，不许混为一谈。

## 8. 每次汇报的固定格式

1. **这一轮做了什么**（一句话）
2. **验证**（贴门禁真实输出摘要，失败项原样列）
3. **偏离计划的地方 + 理由**
4. **待你拍板的事**
5. **下一步**

## 9. 需要我拍板的事（先问，不要猜）

1. **Gate 1**：M1 未提交的 11 条改动怎么落？（见 §0，A / B / C）
2. **`[correction]` 的 preamble 引用行**：`correctionsFor` 现在认不到写在块开头的 `Corrects T<n>: …`。修它会让 `recall` 多出更正条目（行为变更，且要同步主包），不修则这类更正永远沉默。修 / 不修 / 留到 M3？
3. **Streaming Read**：按 §4.1 的"廉价预筛"做一半，还是整个推到 M2 的基准阶段一起做？我倾向于**现在做预筛**——它是纯收益、可证明安全、且能让 `search` 从 1 342 ms 降到百毫秒级；但如果你认为 M1 应该在"三条路径 + 差分"处收口，我就停在这里。
4. **`rawText` 边界**：`rawBlockText` 把更正块算进被更正轮的原文，看着像 bug。3.9 要不要顺手修（属于输出变更），还是只记录不修？
5. **M2 的起点**：`graph-retrieval/v1` 已冻结为方案 A，M2 第一件事是做 `locator.bin` 的生产实现（`shared/` 侧），还是先把 `--no-index` 对照跑通？
