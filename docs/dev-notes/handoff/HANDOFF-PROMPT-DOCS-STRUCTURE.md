# 交接：README 与「结构框架 / 节点图」文档重写

> 目标仓库：`C:/Users/13401/Desktop/项目/ContextPocket-git`（Windows + Git Bash）。
> 本文件是**给下一个 AI 的提示词**，不是给人看的纪要。直接按它执行。

---

## 0. 你的任务

README 现在只讲「有哪些命令、解决什么问题」，**完全没有讲这套东西的结构**：
节点图长什么样、图怎么算出来的、存在哪、怎么证明、三个版本怎么共用一套内核。
`docs/` 里有十几份设计文档，但都是过程记录（决策、验收、复盘），不是给新读者看的架构说明。

你要做三件事：

1. 给 `README.md`（英文）和 `README.zh-CN.md`（中文）各加一节 **How it works / 工作原理**，
   把结构框架讲清楚（约 60–90 行）。
2. 新建 `docs/ARCHITECTURE.md`（中文），写完整的结构说明（约 250–400 行），
   README 那一节链接到它。
3. 在 `docs/` 下补一个入口索引（可以放在 `ARCHITECTURE.md` 顶部，也可以新建
   `docs/README.md`），说明十几份文档各自回答什么问题、哪些是历史记录。

**只改文档，不改代码逻辑。** 唯一允许的代码侧改动是把新文档加进 `package.json.files`
（见 §5.3）。

---

## 1. 先读什么（按顺序，别跳）

| 顺序 | 文件 | 你要从里面拿到什么 |
|---|---|---|
| 1 | `README.md` / `README.zh-CN.md` | 现有语气、章节顺序、英文/中文用词。新增章节要接在 `## What ships in 3.7` 之后、`## Choose a workflow` 之前 |
| 2 | `docs/ROADMAP.md` §1、§6、§13 | 三个版本定位、3.8 的七条目标、性能与测试门禁 |
| 3 | `docs/GRAPH-SCHEMAS.md` | 工作区图两层口径与逐条映射（**已经是最新事实**） |
| 4 | `docs/CANONICALIZATION.md` | 规范化规则、黄金向量、字节锁 |
| 5 | `docs/GRAPH-VERIFICATION.md` | 三级验证、`graphRoot` 覆盖范围 |
| 6 | `shared/graph-primitives.js` | `GRAPH_SCHEMA` / `NODE_TYPES` / `EDGE_TYPES` / `NODE_FIELDS` / `EDGE_FIELDS` / 状态与证据强度枚举 |
| 7 | `shared/node-graph.js` 头部注释 + `EDGE_MAP` | legacy 图怎么投影成 v4、哪些边被丢弃 |
| 8 | `shared/graph-store.js` 头部注释 + `SEGMENT_NAMES` | 存储目录里到底有哪些文件 |
| 9 | `lang/lib/workspace-graph.js` 顶部常量 | 工作区图 v5 的两层与派生边上限 |
| 10 | `docs/DECISIONS-3.8.md` §16 / §17 | 为什么分两层、为什么缓存串是 v5、代价是什么 |

读完再动笔。**不要根据文件名猜内容。**

---

## 2. 事实基线（已核实，写之前你必须自己再核一遍）

### 2.1 版本状态

- `package.json` / `lang/package.json` / `lite/package.json` 的版本仍是 **3.7**；
  3.8 的功能已经在工作树里，未 commit / 未 tag。
- 所以 README 里不要写「3.8 已发布」。用「3.8 development」或直接讲能力、不绑版本号。
- `CHANGELOG.md` 的 3.8 段目前只有 3 条（schema v4），**严重不全**。这不是你的任务，
  但你要知道：README 不能拿 CHANGELOG 当事实源。

### 2.2 三个版本与代码布局

| 版本 | 入口 | 规模 |
|---|---|---|
| quan | `bin/context-pocket.js` | 10 个核心文件，37 命令 / 37 工具 |
| yuan | `lang/bin/context-pocket-yuan.js` | 12 命令组 / 48 工具，含 workspace / repo map |
| xi | `lite/bin/context-pocket-lite.js` | 5 个核心文件，11 命令 / 11 工具，零缓存 |
| hai | 无 | 设计线，未实现 |

代码布局（写「模块地图」时用）：

- `shared/` —— 单一真相源。`scripts/sync-core.js` 把它同步到 `lib/`（quan）与
  `lang/lib/`（yuan）。**不要手改 `lib/` 或 `lang/lib/` 里被同步的文件**。
- `lite/` —— 独立精简实现，不参与同步，`lite/tests/compat.js` 锁「同一口袋上
  Lite 图与主图逐字节相同」。
- `lang/lib/` —— yuan 独有模块（`workspace-graph.js`、`graph-query.js`、`repo-map` 等）。
- `scripts/` —— 门禁与工具（`sync-core.js`、`sync-yuan-quan.js`、`dualrun-workspace.js`、
  `release.js`）。
- `tests/` —— 主套件；`lite/tests/` —— xi 套件；`tests/run.js` 是入口。

关键模块体量（写「这张图有多大」时用真实数字，别估）：

```text
shared/graph-primitives.js   963 行   规范化 + 字段表 + Merkle + BFS
shared/node-graph.js         916 行   legacy 图 → node-graph/v4 投影
shared/graph-store.js       1820 行   分段存储 / CAS / CRC / 增量 / 深校验
shared/graph-receipt.js      355 行   回执 v2 升级与离线验证
shared/memory-snapshot.js    275 行   快照：Git + 源哈希 + memoryDigest
shared/context-contract.js   845 行   预算 / 硬约束 / GO-ASK-STOP
shared/links-core.js         707 行   legacy links 图（检索与回放）
lang/lib/workspace-graph.js 1534 行   工作区图 v5（规范层 + 注记层）
lang/lib/graph-query.js      401 行   show / path / impact
lite/lib/links.js            710 行   xi 的独立派生
```

### 2.3 节点图 `node-graph/v4`

- **14 个节点类型**：`Event` `Claim` `Evidence` `File` `Contract` `Constraint`
  `Decision` `Commit` `Test` `Workflow` `Symbol` `Hypothesis` `Impact` `Rule`。
  普通口袋实际只产出前 4 类；后 10 类由契约、仓库地图、假设叠加等专门路径产出。
- **13 个边类型**：`affects` `depends-on` `supports` `refutes` `verifies` `violates`
  `supersedes` `corrects` `implements` `assumed-in` `declared` `hypothetical` `predicts`。
- **节点 14 个字段**：`id` `type` `contentHash` `source` `recordedAt` `occurredAt`
  `validFrom` `validTo` `scope` `status` `evidenceStrength` `provenance` `legacyId` `label`。
- **边 13 个字段**：`from` `to` `type` `source` `evidenceStrength` `scope` `recordedAt`
  `occurredAt` `span` `basis` `validFrom` `validTo` `provenance`。
- **12 个 status**、**3 档证据强度**（`strong` / `weak` / `inferred`）。
- **id 规则**：`event:T1`、`event:adr:ADR-1`、`event:req:R1`、`event:T1-fix`、
  `claim:<内容哈希>`、`evidence:file:log.md`、`evidence:git:<hash>`、`file:src/a.js`。
  `Claim` 的 id 是内容哈希 —— 文本一改就变，所以**跨口袋引用不许指向 Claim**。
- **时间两条轴**：`recordedAt`（轮次 T-id，因果顺序）与 `occurredAt`（epoch day，
  实际发生日期）。`validFrom` / `validTo` 是有效期，与「记录时间」不是一回事。
- **边映射**（`EDGE_MAP`，写文档时列成表）：
  `modifies` / `mentions` / `implements` / `covers` / `last-changed` → `affects`；
  `decided-in` → `depends-on`；`supersedes` → `supersedes`；`contradicts` → `refutes`；
  `derived-from` → `supports`（**方向翻转**：来源支持笔记）；
  `references` 只有 `via=corrects|fix` 才变 `corrects`，普通引用不投影。
  `tagged` / `updated-in` / `x-ref` / `opened-in` / `completed-in` / `duplicate-of`
  一律不投影，计入 `unmapped`。
- **投影不改旧图**：每个 v4 节点保留 `legacyId`，`recall` / `why` / `graph` 的旧 id 行为不变。

### 2.4 存储与证明

- 位置：`ContextPocket/assets/graph/`（口袋内，不进 Markdown 记忆）。
- 文件：`strings.bin` / `nodes.bin` / `edges.bin` / `adjacency.bin` / `leaves.bin` /
  `deps.json` / `manifest.json`。
- 节点走 CAS：键 = `sha256(0x00 || 规范化节点字节)`，同内容只存一份；邻接只存下标。
- `manifest.json` 记录每段 CRC32、节点/边计数、`graphRoot`、`leafCount`。
- 三级验证：`constructed`（本次派生）→ `segment-crc+root`（读路径）→ `deep`
  （逐叶复算 + 与现场派生比对根）。
- 增量：`deps.json` 记录源文件 → 节点/边，按**内容哈希**判断失效（不是 mtime + size）；
  单块增量约 3ms，增量与全量重建的 `graphRoot` 逐字节相同。
- `graphRoot` 是 Merkle 根，单条 claim 可以带 O(log n) 包含证明离线验证，
  不需要持有整图。

### 2.5 工作区图 `workspace-graph/v5`

- 定义：**各口袋 v4 图的并集**，节点 id 加口袋前缀（`api:event:T1`）。
- 分两层，每个节点/边带 `layer`：
  - **规范层**：`Event` / `Claim` / `Evidence` / `File` + `affects` / `supports` / `corrects`。
    进规范字节、**参与 `graphRoot`**。
  - **注记层**：`tag` / `pref` / `K` 节点 + `tagged` / `updated-in` / `x-ref` /
    `derived-from` + 6 组派生边（duplicate-adr/req/pref、shared-file、same-tag、
    temporal-near）。**不进规范字节、不参与 `graphRoot`**。
- 为什么分：v4 的词汇表对这 11 个类型没有落点，硬塞会污染图身份。代价是
  **注记层不可证明** —— 这一点必须如实写，不许含糊成「图整体可验证」。
- 派生边上限：`MAX_GROUP=5`、`MAX_NEAR_PER_KEY=20`、`MAX_NEAR_PAIRS=400`、
  `MAX_DERIVED_EDGES=2000`，超限按确定性顺序截断并报告。
- 缓存栅栏：按每个口袋源文件的**内容哈希**（`pocketSignature`）+ 知识库签名；
  内容变了但 size 与 mtime 没变也会重建。

### 2.6 现有文档分工（别重复写）

| 文档 | 它回答什么 | 你该怎么处理 |
|---|---|---|
| `docs/CANONICALIZATION.md` | 规范化规则与黄金向量 | 只引用，不重抄规则表 |
| `docs/GRAPH-SCHEMAS.md` | 工作区两层与逐条映射 | 只引用，不重抄映射表 |
| `docs/GRAPH-VERIFICATION.md` | 三级验证与 `graphRoot` 边界 | 引用 §5.2 |
| `docs/format-spec.md` | 口袋文件格式 v2 | 引用 |
| `docs/CONTEXT-RUNTIME.md` | 上下文运行时与契约 | 引用 |
| `docs/ROADMAP.md` | 版本列车与验收 | 只在「以后会有什么」里引用 |
| `docs/DECISIONS-3.8.md` | 决策与代价 | **架构文档的「为什么」来源** |
| `docs/BENCH.md` | 性能数字 | 引用数字，不重跑 |

---

## 3. 要产出什么

### 3.1 `README.md` 新增 `## How it works`（英文，60–90 行）

放在 `## What ships in 3.7` 之后、`## Choose a workflow` 之前。必须包含：

1. **一张数据流图**（mermaid `flowchart TD`，GitHub 能渲染）：Markdown 源 →
   legacy links 图 → `node-graph/v4` → `assets/graph/` 存储；旁支 →
   `workspace-graph/v5`（规范层 / 注记层）。
2. **四层结构**一段话：真相源 / 检索索引 / 断言图 / 存储与证明。每层一句话说明
   「谁派生谁、谁可以删、谁不能手改」。
3. **节点图模型**：14 类型 / 13 边 / 双时间轴 / `legacyId` 兼容。用一张表，别超过 8 行。
4. **证明与增量**：`graphRoot` 是 Merkle 根、单条 claim 可离线证明、增量按内容哈希、
   三级验证。四句话。
5. **工作区图两层**：一句话说清「规范层进图根、注记层不进」，并明确
   「注记层不可证明」。
6. 一条指向 `docs/ARCHITECTURE.md` 的链接。

### 3.2 `README.zh-CN.md` 对应章节（中文，与英文同结构）

标题用 `## 工作原理`。**不是逐句翻译**：中文读者更关心「我改了什么会被重建」
「我能不能手删缓存」，可以在同样结构下换例子。但事实、数字、表格行必须一一对应。

### 3.3 `docs/ARCHITECTURE.md`（中文，250–400 行）

建议目录（可调整，但每一节都要有）：

```text
1. 这套东西是什么（三句话）+ 四层结构图
2. 目录与模块地图（表格：目录 / 职责 / 谁同步给谁 / 能不能手改）
3. 真相源：口袋文件格式 v2 与 10 个核心文件各自的作用
4. 派生一：legacy links 图（为什么还留着、谁在用、什么时候会被替换）
5. 派生二：node-graph/v4
   5.1 节点类型与 id 规则
   5.2 字段表与缺省值（为什么未知字段要报错）
   5.3 边类型与映射表（含被丢弃的边及原因）
   5.4 双时间轴：recordedAt / occurredAt / validFrom / validTo
   5.5 投影不改旧图：legacyId 与兼容边界
6. 身份与规范化：字节规则、contentHash、graphRoot、Merkle 证明
7. 存储：assets/graph/ 的七个文件、CAS、CRC、三级验证、增量与 deps.json
8. 工作区图 v5：并集规则、规范层 / 注记层、派生边与上限、缓存栅栏
9. 上下文编译：快照 → 预算 → 硬约束 → GO/ASK/STOP → 回执（引用 CONTEXT-RUNTIME）
10. 三个版本怎么共用一套内核：shared/ 同步、lite 独立、compat 锁
11. 不变量（10 条以内，每条一句，附「违反了会怎样」）
12. 不做什么（明确边界：无向量库、无常驻服务、无云端、注记层不可证明）
13. 文档地图：每份 docs/*.md 回答什么问题、哪些是历史记录
```

**第 11 节「不变量」是重点**，建议至少覆盖：

- Markdown 是唯一真相源，缓存可删可重建。
- 同一份输入 → 同一份字节（规范化 + 码点序，与 ICU / locale 无关）。
- 未知字段报错，不静默丢弃。
- 派生边恒为 `weak`，不当证据。
- 硬约束不许被预算挤掉，挤掉就 STOP 并列出全部被省略项。
- 跨口袋引用只指向 Event / File。
- 注记层不进 `graphRoot`。
- 零新增运行时依赖。

### 3.4 `docs/` 入口

`ARCHITECTURE.md` 顶部加一段「文档地图」，或新建 `docs/README.md`。要求：
新读者能在 30 秒内知道「想了解 X 该读哪份」。

---

## 4. 写作规则

1. **每个结构性断言都要能指到代码或文档**。写「14 个节点类型」时，读者应该能在
   `shared/graph-primitives.js` 里一眼找到。不要写「支持丰富的节点类型」这种话。
2. **不吹**。没有「强大」「优雅」「业界领先」。数字就是数字，边界就说边界。
3. **不写没实现的东西**。`hai`、二进制 CSR 默认路径、查询语言、跨工作区证明包
   都还没做；只能在「不做什么 / 以后」里出现，且标明未实现。
4. **术语一致**：`规范层` / `注记层`、`派生边`、`图根（graphRoot）`、`回执（receipt）`、
   `硬约束`、`快照（snapshot）`。英文用 `canonical layer` / `annotation layer` /
   `derived edge` / `graph root` / `receipt` / `hard constraint` / `snapshot`。
5. **图只用 mermaid 或表格**，不要放截图、不要放需要外部托管的图片。
6. **中文文档用中文标点**，代码标识符保持原样（`graphRoot` 不译）。
7. 段落短。每节开头一句话说结论，再展开。

---

## 5. 不许做

### 5.1 不许改的东西

- 任何 `shared/` / `lib/` / `lang/lib/` / `lite/lib/` / `bin/` 下的代码逻辑。
- 测试与门禁阈值。
- `docs/DECISIONS-3.8.md`、`docs/ROADMAP.md` 的历史记录（可以加一行「见
  ARCHITECTURE.md」，不许改已有结论）。
- 版本号（还是 3.7，发版是另一件事）。

### 5.2 不许出现的说法

- 「3.8 已发布」——没有。
- 「图整体可验证」——注记层不可证明。
- 「自动理解代码」——图是 Markdown 的投影，不解析 AST（`Symbol` 节点来自 repo map，
  不是语义分析）。
- 「零配置」——需要 bootstrap，需要注册 workspace。

### 5.3 如果新增文档要进包

`package.json.files` 目前只白名单了 7 份 docs。若要让 `docs/ARCHITECTURE.md` 随包发布：

1. 加进 `package.json.files`；
2. `npm pack --dry-run --loglevel=notice` 看文件数（当前 111）与体积（当前 583.3 kB）；
3. 同步 `lite/tests/metrics.js` 的 `package files` / `package size kB` 基线，并在注释里
   写清「新增一份随包文档，+1 文件，+x kB」；
4. 跑 `node lite/tests/run.js metrics`。

**容差 `max(2.0 kB, 1%)` 不许动。** 不想动基线就别把新文档加进白名单——但那样
README 链接会指向一个不随包发布的文件，要在链接旁注明「仓库内文档」。

---

## 6. 验收

### 6.1 可执行检查

```bash
# 1. 文档里的链接都真实存在
grep -o 'docs/[A-Za-z0-9._-]*\.md' README.md README.zh-CN.md | sort -u   # 逐个 ls

# 2. 数字与代码一致（自己核，别信本文）
node -e "const p=require('./shared/graph-primitives');console.log(p.NODE_TYPES.length,p.EDGE_TYPES.length,p.NODE_FIELDS.length,p.EDGE_FIELDS.length)"

# 3. 两份 README 的章节一一对应
grep -c '^## ' README.md README.zh-CN.md

# 4. 文档改动不影响门禁
npm run lint
node tests/run.js
node tests/run.js lang

# 5. 如果动了打包白名单
npm pack --dry-run --loglevel=notice
node lite/tests/run.js metrics
```

### 6.2 人工判据

- 一个没读过这个仓库的人，只看 README 的 `How it works` + `docs/ARCHITECTURE.md`，
  能回答：图里有什么、图怎么来的、存在哪、怎么证明、什么不进图根。
- 每一节都能指到具体文件；没有「大概」「可能」「据说」。
- 中文版不是英文版的逐字翻译，但事实与数字完全一致。

---

## 7. 已知坑

1. **`lib/` 与 `lang/lib/` 是同步产物**。改了 `shared/` 要跑
   `node scripts/sync-core.js` 和 `node scripts/sync-yuan-quan.js`；但本次你只改文档，
   不该触发同步。若 `sync-core` 报漂移，说明有人手改过副本，先查清再动。
2. **`docs/ROADMAP.md` 里 3.8 的部分章节是「计划语气」**，不是现状。比如 §6.3 把
   `duplicate` 派生边定义成「Claim 文本 MinHash ≥ 0.85」，实现里展开期是归一化文本
   精确匹配，MinHash 那套在 `workspace overlap` 只读报告里。**以代码和
   `GRAPH-SCHEMAS.md` 为准**，偏差已在 §6.6 如实记录。
3. **`CHANGELOG.md` 3.8 段只有 3 条**，别拿它当能力清单。
4. **`lite/` 是独立实现**，不要写「lite 复用 shared」——它有自己的 `links.js`，
   靠 `compat` 测试锁一致性。
5. **`graph-store` 的段文件名是七个**（含 `manifest.json`），不是「一堆二进制文件」；
   写错数量会被下一轮核对打回。
6. **注记层不是「次要数据」**：`same-tag` 与 `temporal-near` 完全依赖它，删了会静默
   少边。文档里要写清「不可证明」但「不可删」。

---

## 8. 交付

1. 改完的 `README.md`、`README.zh-CN.md`；
2. 新建 `docs/ARCHITECTURE.md`（+ 可选 `docs/README.md`）；
3. 若动了 `package.json.files` 与 `lite/tests/metrics.js`，在回复里单独说明改了哪两个
   数字、为什么；
4. 回复里给一张「新增/修改文件 + 行数」的清单，以及 §6.1 五条检查的实测输出。
5. 不要 commit / push / tag。
