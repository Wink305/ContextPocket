# ContextPocket 3.7 执行交接提示词

> 用途：复制下方代码框内容到新的 Agent 会话，开始实现 3.7。
>
> **命名说明**：路线图 `docs/ROADMAP.md` §5 里叫「4.0 因果推演与治理」，
> 维护者决定**实际版本号用 3.7**（3.6 已吸收原 3.7 范围并发布，见 `docs/dev-notes/handoff/`）。
> 后续 4.x 与 5.0 不在本次范围。

```text
你在仓库 C:/Users/13401/Desktop/项目/ContextPocket-git 工作。请实现 ContextPocket 3.7，
内容对应 docs/ROADMAP.md §5「因果推演与治理 + Node Graph v3」，但**版本号用 3.7**。

## 先做
1. 读 docs/ROADMAP.md（§2 节点图骨架、§5 本次范围与退出 gate）。
2. 读 .workbuddy/memory/2026-12-04.md（3.6 发版记录、抬版本落点、遗留问题）。
3. 跑基线门禁，确认起点是绿的（见下）。
4. 读这些文件确认接缝，不要另起一套：
   shared/graph-query.js、shared/node-graph.js、shared/context-contract.js、
   shared/memory-snapshot.js、shared/projection-kernel.js、shared/memory-changeset.js、
   lib/preflight.js、bin/context-pocket.js、mcp-server.js。

## 基线（已完成，不要重做）
- HEAD = 548c469「release: ContextPocket 3.6」，工作树干净，3.6 已发布三个 GitHub Release。
- 已有能力：证据快照、Context Contract（GO/ASK/STOP + receipt）、preflight、
  稳定事件 ID（CP-EVENT）、确定性投影内核、双时间记忆、Node Graph v1/v2、
  intent 账本、graph show/path/impact/timeline/diff/lint、CLI 34 命令。

## 本次要做（3.7 = 路线图 §5）
1. **场景分析**：从契约快照创建隔离场景，比较判定差异。
2. **影响分析**：沿因果图计算直接与传递影响，并列出证据不足项。
3. **项目规则检查**：将关键约束表示为声明式、可验证规则。
4. **记忆诊断**：发现来源失效、孤立引用、重复与冲突，生成**可审批** ChangeSet。
5. **Node Graph v3**：加入 Hypothesis / Impact / Rule 节点与推演、违反边。

核心体验必须成立：改代码前能列出「哪些既有结论会被推翻、哪些测试证据失效、
哪些 ADR 需要重审、契约为何从 GO 变 ASK」，并给出可审计原因。

## 必须复用的现有接缝（不要重写）
- 新节点/边只从 shared/node-graph.js 的 NODE/EDGE_FIELDS 与 EDGE_MAP 入口加，
  保持字节稳定与 canonical JSON 规则（复用 memory-snapshot 的 canonicalJson）。
- 影响计算扩展 shared/graph-query.js 的 impact()：它已有 maxDepth / maxNodes /
  maxVisited 与 truncated 报告，必须继续有界终止并显式报告截断。
- 契约 diff 扩展已有 diffContract()，不要新建第二套对比。
- 所有推演共用同一 snapshot 与 projection kernel，禁止为 pack / review / impact 各建一套图。
- 记忆诊断的建议一律走 ChangeSet 的
  prepare → preview → apply（显式 approvedIds + base hash 校验 + hash-chain 审计），
  复用现有锁与回滚，不要旁路写 Markdown。
- 漂移/孤儿/重复/矛盾检测优先复用 memory-quality.js 与 repair.js 的既有判定。
- CLI 与 MCP 必须共用同一查询层，新增能力两边对称。

## 硬边界（不可协商）
- Markdown 仍是唯一内容真值；图、IR、索引、契约都是可删重建的投影。
- 反事实产物永远标记 hypothetical；**分支不能写主记忆，也不能写 Git 历史**。
- 宪法规则是声明式数据，**不加载任意代码、不执行 Markdown 里的命令**。
- 记忆诊断只提供建议，不静默改写、删除或自动裁决。
- LLM 可以解释图，不能篡改图事实。
- 默认 pack 行为与返回 schema 一字不变；format v2 只读兼容，不启动 v3 migrate。
- 零新增运行时依赖、离线优先、确定性（同一快照 → 字节一致）。
- 禁止用文件 mtime 推断事实时间。
- 不碰路线图 §6（Mission Runtime / Federated Proof）与 §7（CXP 协议）。

## 抬版本 3.6 → 3.7 的落点（漏一处 tests/unit.js 会红）
- package.json ×4 的 version；edition.json ×4 的 family（无 version 字段）。
- shared/version.js 的 FALLBACK_VERSION → `node scripts/sync-core.js --write` 同步 lib/ 与 lang/lib/；
  **lite/lib/version.js 是定制副本，不参与字节同步，必须手改**。
- tests/shared.js（含 edition.family === pkg.version 断言）、tests/lang.js、lite/tests/core.js 的绝对值。
- SKILL.md / lite/SKILL.md / lang/SKILL.md 的 frontmatter version:。
- 七处版本必须同值：package.json、SKILL.md、FALLBACK_VERSION、
  CHANGELOG 的 `## [3.7] - ` 定版标题、docs/COMPATIBILITY.md（`对应 skill 3.7`）、
  docs/FAQ.md（`"version":"3.7"`）、docs/MIGRATION.md（`` `3.7` | 遵循 [语义化版本] ``）。
- CHANGELOG.md 与 lite/CHANGELOG.md 新增 [3.7] 节；双语 README、lite/lang/hai README、
  SECURITY.md、docs/format-spec.md、docs/CONTEXT-RUNTIME.md 的版本与章节标题同步。
- lite/tests/metrics.js 的 package files / size 基线按 `npm pack --dry-run` 实测回填（容差 1%）。
- Xi 定位不变：零缓存、只读、不背策略引擎；新能力默认不进入 Xi，除非明确标注。

## 门禁（八道，必须全绿）
node scripts/sync-core.js · npm run lint · node tests/run.js ·
npm run test-memory-quality · npm run evaluate-memory · node scripts/verify-format.js ·
npm run smoke · npm run smoke-live · git diff --check

## 测试要求
为每个新能力补测试并锁住：反事实隔离（不写主记忆/Git）、影响查询有界且报告截断、
项目规则可验证且不执行代码、记忆诊断建议全部可预览/可审批/可回滚、
推演结果字节稳定且可重建。

## 验收（路线图 §5 退出 gate）
- 至少三个真实方案在改代码前完成契约 diff；
- 影响报告能解释到具体证据，而不是只给分数；
- 所有自动建议都可预览、可审批、可回滚。

## 收尾纪律
- 不提交、不推送、不打 tag、不发 Release、不发布 npm。
- 完成后把工作记录追加到 .workbuddy/memory/YYYY-MM-DD.md（新建当日文件）。
- 改动前把要动的文档备份到 .workbuddy/backup/<日期>/。
- 遇到与本提示词冲突的既有代码，以本提示词的硬边界为准；
  如果发现 3.6 的真实缺陷，先如实报告再决定是否顺手修。

## 附：三项已确认的待办（与 3.7 并行，可先做 A、B，C 需先向维护者确认）

以下是 3.6 发版后复核三个 edition 时实测确认的事实，不是猜测。

### 任务 A：重写 lang/README.md（必做，纯文档，零代码风险）

**问题**：`lang/README.md` 只有 61 行，是 quan（157 行）的 39%，但 yuan 的代码量最大
（lang/lib 58 文件 / 23,801 行 > lib 53 文件 / 22,034 行 > lite/lib 21 文件 / 7,333 行）。
README 篇幅与真实能力倒挂，导致 yuan 看起来比 quan 轻。

**已实测的硬事实（写文档时直接采用，不要重新统计）**：
- yuan 的 11 个命令是**命令组**，每个带子命令，不是扁平命令。
  已确认展开：`workspace`（init / add / remove / list / status / recall / knowledge）、
  `map`（update / view / verify）、`context`（build / explain）、
  `review`、`merge`、`capture`（--pr / --run）、
  `recap` / `audit` / `decay` / `forget` / `consolidate`。
  quan 的 34 是扁平命令。**两者计数口径不同，禁止用 34 vs 11 得出「quan 更强」的结论。**
- yuan 有 15 个 quan 没有的独有模块，目前 README 几乎未提：
  audit.js、capture.js、consolidate.js、context.js、decay.js、diagnostics.js、
  forget.js、memory-workspace.js、merge-workspace.js、recap.js、repomap.js、
  workspace-graph.js、workspace-index.js、workspace-knowledge.js、workspace.js。
  其中 **记忆生命周期管理（decay / forget / consolidate / audit）quan 完全没有**，
  现在被压缩成 README 里的一行表格。
- yuan 的 MCP 是 11 个工具（context_pocket_workspace / map / context / review / merge /
  capture / recap / audit / decay / forget / consolidate），入口为 lang/mcp-server-yuan.js。

**要求**：
1. 按真实能力重排结构，篇幅扩到约 120 行；
2. 加入「11 个命令组展开表」，明确每个子命令；
3. 加入「yuan 独有、quan 没有的能力」小节，突出多口袋工作区、repo map、
   记忆生命周期（decay / forget / consolidate / audit）、PR/CI 摘取（capture）；
4. 加入「yuan 做不到什么」诚实边界（见任务 C 的事实）；
5. 保持既有语气与格式风格（中文、表格、相对链接、版本状态表）；
6. 不改任何代码、不改 edition.json、不动 11 命令 / 11 工具的计数口径。

### 任务 B：给 quan 与 xi 的 README 补一句定位区分（必做，纯文档）

**问题**：用户无法从文档判断该装哪个版本，且容易误以为 yuan 是 quan 的轻量版。

**要求**：在 README.md / README.zh-CN.md 的家族版本表附近，用一两句话写明分工：
- **quan（泉）= 深度**：单项目、预算化上下文编译（pack）、开工前预检（preflight）、
  Context Contract 与 GO/ASK/STOP、语义检索；
- **yuan（渊）= 广度**：多口袋工作区、repo map、记忆生命周期、跨口袋合并与审计；
- **xi（溪）= 最小**：5 核心文件、11 命令、零缓存、只读。
明确说明 quan 与 yuan **不是上下级关系，而是两个不同轴**（深度 vs 广度）。
不要夸大，不要承诺未实现的能力。

### 任务 C：yuan 缺失契约能力——先确认方向，不要直接动手（需维护者决策）

> **后续决定（2026-12-05）**：维护者已明确选择让 Yuan 保留 Quan 的全部能力。原任务 C 的“不接入”约束已被这一决定取代；实现使用 `pocket <name> <Quan command>` 与独立 MCP 工具名。能力作用于单个已注册口袋，不新增跨口袋 Contract 判定。

**已实测确认的事实**：
- yuan 的 CLI 与 MCP **都没有** `pack`、`preflight`、`contract verify`、`--semantic` 入口
  （在 lang/bin/context-pocket-yuan.js 与 lang/mcp-server-yuan.js 中检索均为空）。
- 但 lang/lib 下**存在同步副本**：context-contract.js、node-graph.js、memory-snapshot.js、
  projection-kernel.js、graph-query.js —— 即能力在代码里，只是没接入口。
- yuan 现在的上下文汇总是 lang/lib/context.js 的 `buildContext`，走自己的三段预算
  （Start here 永不裁 / Facts / Related），**不是** Context Contract，没有 verdict、
  没有 receipt、没有 GO/ASK/STOP。
- quan 独有模块（yuan 没有）：context-pack.js、preflight.js、semantic-retrieval.js、
  distill.js、knowledge.js、importer.js、hooks.js、bootstrap.js、formatter.js、sync.js。

**因此准确的定位表述是**：yuan 在「广度」上最强，quan 在「深度」上最强。

**要求**：
1. 本次 3.7 **不要**擅自给 yuan 接 pack / preflight / 契约入口 —— 这会改变三个 edition 的
   分工，超出 §5 范围；
2. 把「yuan 是否接入 Context Contract」作为**待决策项**写进 3.7 的工作记录，
   列出两种方案的代价（接入 = yuan 体积与维护面上升；不接 = yuan 用户拿不到 GO/ASK/STOP）；
3. 如果 3.7 的场景分析 / 影响分析 / 项目规则检查只在 quan 实现，**在 CHANGELOG 与 README 里明确写明
   yuan 不含这些能力**，不要让 release notes 产生误解
   （已知 scripts/release.js 会让 xi / yuan 的 notes 复用主包 CHANGELOG 段落，
   这是既有行为，注意措辞不要误导）。

### 这三项的共同约束
- 全部是文档与记录任务，**零代码改动、零依赖、零格式迁移**；
- 不得修改 edition.json 的命令 / 工具计数，不得触发 tests/unit.js 的七处版本断言；
- 若改动 README 导致 lite/tests/metrics.js 的打包基线变化（当前 34 / 103 文件、
  134.3 / 563.7 kB，容差 1%），按 `npm pack --dry-run` 实测回填。
```
