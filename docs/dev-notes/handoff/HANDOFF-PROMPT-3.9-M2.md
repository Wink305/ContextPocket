# 交接任务：ContextPocket 3.9 —— M2 开工

> 用途：把本文件整段交给接手 3.9 M2 的 AI。它应先用 §0 只做核对并汇报，等我确认后才动手。
> 基线时间：2026-12-13 17:30。文中任何数字引用前必须复跑，估算不许当实测。
> 规划依据：`docs/PLAN-3.9.md`（施工版）§5 / §10 M2 / §11 P0；上一轮交接：`HANDOFF-PROMPT-3.9-M1.md`。
> 决策记录：`docs/dev-notes/handoff/DECISION-MEMO-3.9-KICKOFF.md`（§1.5 已冻结 `graph-retrieval/v1` 为方案 A）。
> 当前基线：`develop` HEAD `91a13cc`，版本 **3.9.2**，M0 / M1 均已收口并合并推送。

你是接手 ContextPocket 3.9 的工程负责人。M1 已把 Xi 的读写路径收干净，这一轮开 **M2：Query IR、Precision Graph Retrieval 与只读 Capsule**。

## 0. 你这一轮只做这一件事

只读核对，不改任何文件，回复我 6 条：

1. **工作树状态**：`git status --short` 与 `git log --oneline -5`。确认 `develop` 与 `origin/develop` 同点，HEAD 是 `91a13cc`。
2. **版本一致性**：三份 `package.json` 是否都是 `3.9.2`；`SKILL.md` ×3、`lib/version.js` ×3 + `shared/version.js`、`edition.json` ×3、三份 README、三份 docs 抄本是否同值（`tests/unit.js` 有逐处锁）。`hai` 应仍是 `3.8`（planned，未发放）。
3. **三套门禁的真实输出**：命令见 §5。失败项原样贴出来，不许概括成"基本通过"。
4. **M1 遗产核对**：`lite/tests/run.js` 应为 9 个套件、95 条；`graph --from T1 --json` 应给 `action:"neighbor"`；`lite/bin`、`lite/mcp-server-lite.js`、`lite/lib/parser.js` 里应能找到 M1 的三项实现（streamLog / neighborView / enableParseCache）。
5. **你认为 M2 还差什么**，以及 §4 里我列的剩余项是否准确、有没有漏掉 P0 条目。
6. **你打算怎么开 M2 的第一件事**（一句话），以及需要我拍板的事（见 §9）。

**Gate 1（必须先回答，不许自己替我决定）**：M2 第一件事走哪条？

- **A**：先做 `locator.bin` 的生产实现（`shared/` 侧），把定位页与偏移跑通，再接查询执行器；
- **B**：先跑通 `--no-index` 对照与 `full-scan-reference` 真值，确认差分基准后再写加速层；
- **C**：先做 Query IR 六阶段 + 八查询的纯逻辑层，检索执行器后接。

选 C 必须写清怎么避免"先写优化再挑基准"（PLAN §10 M0 明确禁止）；选 A 必须说明方案 A 的黄金向量怎么继续当门禁。**没有得到我的明确答复前，不写代码。**

## 1. 先读这些（按顺序，读完再动）

- `docs/PLAN-3.9.md` §5（Query IR、Precision Graph Retrieval、Capsule）、§10 M2、§11 P0/P1。
- `docs/contracts/graph-retrieval.v1.md`：`graph-retrieval/v1` 已冻结为方案 A（CSR 邻接 + 64 条/页的 `locator.bin`）；否决 B 方案的理由是代码证据，不是"等基准"。
- `docs/dev-notes/handoff/DECISION-MEMO-3.9-KICKOFF.md` §1.5（schema 冻结）与 §6（三条未修发现）。
- `shared/graph-store.js` 的 `encodeAdjacency()`：寻址公式不含总规模，这是方案 A 成立的代码依据。
- `tests/fixtures/retrieval/`、`tests/retrieval-fixtures.js`：100k / 1M 夹具与黄金向量，sha256 锁；任何加速层都得在这里过差分。
- `lite/tests/neighbor.js` 与 `lite/lib/links.js` 的 `neighborView`：Xi 已经有一套"结构邻接"语义，M2 的 `adjacency-range` 要与它对齐口径（弱边处理、方向、稳定排序）。
- 代码与文档冲突时，**以代码常量和测试为准**，然后停下来报告，不要按文档猜实现。

## 2. 仓库与环境

- 根目录：`C:\Users\13401\Desktop\项目\ContextPocket-git`；四个面：Quan = 仓库根、Xi = `lite/`、Yuan = `lang/`、Hai = `hai/`（本轮仍不动）。
- Bash 可用（Git Bash），但 `wc -c < "$f"` 这类组合在某些路径下会解析失败，统计字节改用 `fs.statSync().size`。Git Bash 的 `/tmp` 与 Node 看到的路径不一致，临时脚本写进 `os.tmpdir()` 再用绝对路径引用。
- **禁止** `git reset`、`git checkout -- .`、`git stash`、`git clean`。上一轮全仓行尾规范化后 `git status` 冒出幻影 M，是靠 `git add --renormalize .` 清掉的，不要用 reset 解决。
- `shared/` 是共享核真相源：改 `lite/lib/parser.js` 等于改 `shared/parser.js`。正确顺序是**改 shared，再跑 `node scripts/sync-core.js --write`**，否则 `tests/shared.js` 会红。
- 未提交不等于未完成。不要靠 `git status` 的 M/?? 判断新旧；M0 / M1 的产出都在历史 commit 里。

## 3. 已经完成，不要重开

### 3.1 M0（基线、契约、夹具）—— 已收口

- `docs/contracts/` 下四份契约：`source-anchor.v1.md`、`context-capsule.v1.md`、`relation.v1.md`、`graph-retrieval.v1.md`。
- `graph-retrieval/v1` 冻结为方案 A；夹具与黄金向量可复跑（sha256 锁）；`capability.js` / `retrieval-fixtures.js` / `contracts.js` 三套测试进 `tests/run.js`。
- `tests/verify-eol.js` 行尾契约在 `tests/`（不在 `scripts/`，因为 `scripts/` 整目录在 npm 白名单里，实测进包 +2.1 kB）。

### 3.2 M1（Xi Fast Lane）—— 已收口，3.9.2

- **写入**：`planAppend()` 有界尾部检查（64 KiB），六种拿不准一律退回全文；`appendBlock()` 单次追加，不碰既有字节。
- **最近 / 精确**：`readTurns()` 只解析目标页、`readExact()` 只解析目标块 + 更正块；`recall` 与窗口模式接双路径，`CP_LITE_FAST=0` 可整体回退。
- **全局（§4.3C）**：`createLogParser()` 是唯一增量解析器，`parseLogText` 退化为薄包装；`streamLog()` 64 KiB 按 `\n` 分块单遍读；`search` / `why` / 全量 `graph` 改走流式，`--expand` 用 `createGraphBuilder` 在同一次扫描里累积图，不再二次读 `log.md`。
- **审计语义**：`complete` / `truncated` / `stopReason` / `unscanned` 描述扫描，`outputTruncated` / `hasMore` 描述分页，两者独立；未扫描范围给出精确字节区间。
- **单跳邻接（§4.3E）**：`graph --from <node>` 复用现有命令与工具，结构查询（出入边都算、弱边照列、自环不冒充邻居），码点序、字节稳定，未知节点报错。
- **进程内复用（§4.4）**：MCP 解析缓存键为文件身份 + 解析器版本 + 内容 sha1，不是 mtime；只在内存、不写盘；省解析成本，不宣称零 I/O。
- Xi 仍是 5 个核心文件、11 命令 / 11 工具、零派生写盘。Lite 9 套件 95 条全绿。

### 3.3 版本与文档 —— 3.9.2 已同步

版本真值与六处抄本、三份 edition.json、三份 SKILL.md、README（中英 + Xi + Yuan）、CHANGELOG `## [3.9.2] - 2026-12-13`、`docs/COMPATIBILITY.md` / `FAQ.md` / `MIGRATION.md` 均已同步；三份测试里的版本断言同步。历史 3.9.1 记录在 CHANGELOG 保留，不改写。

## 4. M2 还差什么

按 PLAN §10 M2，四块都是 P0：

1. **`graph-retrieval/v1` 加速层**：`manifest.json` / `locator.bin` / `filters.bin` / `source-map.bin`，按页定位、不反序列化全图；邻接仍读基础 `adjacency.bin`，不复制一份图。范围读取必须区分"快照 + 本次访问页"与整图 deep verification；页哈希不符必须报错。删除检索层不得改变 Markdown、graphRoot 或查询语义。
2. **Query IR 与八查询**：Scan → Filter → Expand → Filter → Project → Limit 六阶段，每阶段计数与预算、确定性平局、禁止 eval / 子查询 / 聚合 / 写操作。八查询是 Capsule 的取证组件，不是要用户学查询语言。
3. **查询计划与精确回退**：`exact-locator` / `source-locator` / `filtered-postings` / `adjacency-range` / `full-scan-reference`；文本检索只产生候选，最终命中必须验证节点与来源；多个精确别名目标返回 `AMBIGUOUS_NODE`，不得静默取第一个；`stats` 记录计划、候选数、验证数、扫描节点数、读取段与回退原因，但性能统计不参与业务排序。
4. **Compact Capsule**：生成流程、审计与按需展开，`pack` 默认行为不变；覆盖与遗漏审计要能回答"哪段没给、为什么"。

配套：100k / 1M 压力夹具、损坏 / 过期索引回退、全量业务载荷差分；这些在 M0 已有夹具骨架，M2 要接上执行器。

## 5. 门禁命令（每次汇报都要贴真实输出摘要）

```bash
cd "C:/Users/13401/Desktop/项目/ContextPocket-git"

node lite/tests/run.js          # Xi 全套：9 套件 / 95 条
node tests/run.js               # 主套件（含 lite.js 内嵌跑一遍 Xi）
npm run lint                    # 语法检查，292 个 js 文件
npm run verify-eol              # 行尾契约，400 个文本文件
npm run verify-format           # 金样本与格式
node scripts/sync-core.js       # 共享核一致性（--write 才写）
```

2026-12-13 17:30 实测基线：以上全部通过；Xi 包 164.7 kB / 主包 619.5 kB（metrics 有 1% 容差，基线随功能变化上调，不放宽容差）；命令面 Xi 11 / 11、Quan 37 / 37、Yuan 12 / 48。

## 6. 这一轮踩到的坑（别重踩）

- **改 `lite/lib/parser.js` 必须改 `shared/parser.js`**：`tests/shared.js` 要求各版本逐字节相同。改 shared，再 `node scripts/sync-core.js --write`。
- **`eventId` 是派生的**：切片解析看不到 SESSION 行，要垫一行合成的 `--- SESSION: <date> ---` 让 parser 自己算身份，再把垫出来的一行从行号里减掉。解析后补字段会让快慢两路给出不同 `evt_…`。
- **`rawBlockText` 边界比 `parseLogText` 宽一格**：正则认 `T<n> ·`，匹配不上 `T<n>-fix ·`，所以更正块正文留在被更正轮原文里。看着像 bug，但它是 3.8 既有输出，快路径必须逐字复现。要不要修见 §9。
- **`correctionsFor` 认不到 preamble 的 `Corrects T<n>: …`**：`corrects` 只从 gist + sections 提取，写在块开头那行会被 parser 丢掉。既有口径，快慢一致；修它会改变 `recall` 输出，属于行为变更。要不要修见 §9。
- **流式产出的是文件序，不是 id 序**：`why` 原来靠 `changed.reverse()`，流式下必须显式按 id 降序，否则答案顺序会随文件扫描顺序变。
- **审计字段别混**：`complete` / `truncated` 说扫描，`outputTruncated` / `hasMore` 说分页，`read.truncated` 与 graph 现有的 `truncated`（边列表分页）也不是一回事。
- **体积基线只能因功能真的变了而上调**，并在注释里写清是哪一行带来的；不要放宽容差来消红。

## 7. 红线（违反即停）

- 未经明确批准不 commit / push / tag / Release。
- 不改 Markdown 作为唯一内容真相的地位；Xi 不为快路径引入任何派生缓存文件。
- 不新增运行时依赖（零 npm 依赖）；口袋 `format: v2` 不变；Xi 不新增命令 / 工具（11 / 11）。
- 快速检索结果与 `full-scan-reference` 不一致 → 立刻退回，先修正确性再谈性能。
- 不用墙钟时间决定返回哪些事实；预算必须在执行前确定。
- 只在合成夹具上宣称真实任务提升；性能报告分别给出冷 / 热、Windows / Linux、样本量与 p50 / p95，不用单次最快值宣传。**M1 目前只有 Windows 冷启动 p50，这块仍是缺口（§9 第 4 条）。**

## 8. 每次汇报的固定格式

1. **这一轮做了什么**（一句话）
2. **验证**（贴门禁真实输出摘要，失败项原样列）
3. **偏离计划的地方 + 理由**
4. **待你拍板的事**
5. **下一步**

## 9. 需要我拍板的事（先问，不要猜）

1. **Gate 1**：M2 第一件事走 A / B / C 哪条（见 §0）。
2. **`[correction]` 的 preamble 引用行**：修它会让 `recall` 多出更正条目（行为变更，且要同步主包），不修则这类更正永远沉默。修 / 不修 / 留到 M3？
3. **`rawText` 边界**：`rawBlockText` 把更正块算进被更正轮原文。3.9 顺手修（输出变更），还是只记录不修？
4. **性能口径缺口**：§4.5 要求冷 / 热 × Windows / Linux × p50 / p95，目前只有 Windows 冷启动 p50。这一轮补，还是单列一个基准任务？谁能提供 Linux 真机？
5. **M2 与 Capsule 的边界**：先做检索执行器（§4 第 1–3 块）还是先做 Capsule 生成（第 4 块）？两者的差分基准是否共用同一套夹具？
