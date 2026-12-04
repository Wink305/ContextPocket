# ContextPocket 2.0 / 2.0 Lite 路线图

> **当前主路线见 [`ROADMAP.md`](./ROADMAP.md)**：3.6 起已整合为「可信上下文 → 项目节点图 → 因果推演 → 任务与联邦 → 开放协议」，版本节奏以主路线为准。
>
> 本文保留历史规划与详细设计；其中 3.6 之后的版本划分是早期草案，已被主路线吸收。

> 状态：历史规划 + 当前进度 · 2026-11-27 更新
> 原文草案始于 2026-11-08，基线版本 1.6.1（`e0c2a74`）。Phase 0–2、早期版本号和实测数字保留为历史记录，不代表当前命令行或发布计划。
> 当前基线：3.2 家族（quan / xi / yuan 已正式发布，hai 仍为规划）；数据格式 v2。当前状态与下一步见 §13。
> 本文是规划，不是承诺。每个阶段都有退出 gate：不值就停，不把复杂度硬堆上去。

---

## 0. 一句话

ContextPocket 2.0 用节点式上下文把轮次、文件与决策连起来；2.0 Lite 建立在这套设计与共用的 **Node schema v2** 上，面向小型项目和日常对话记忆，把读取/写入路径做得更轻、更直接。Lite 保留确定性的单跳关联但不建图缓存；完整 2.0 面向更大的口袋，提供图索引、多跳与时间有效性。图用来**扩展**检索，不替换现有的分词倒排。

---

## 1. 基线：1.6.1 的家底（实测数字）

| 项 | 现状 | 出处 |
|---|---|---|
| 代码量 | 17,995 行 JS；23 个 `lib/` 模块；`bin` 2,605 行、`mcp-server` 2,457 行 | `wc -l` |
| 命令面 | 27 个 CLI 子命令 = 27 个 MCP 工具，**对称是硬约束** | `lib/help.js` / `mcp-server.js` |
| 数据文件 | 10 个核心 + 2 个按需 Markdown；`--mode lite` 只建 5 个（`LITE_CORE_FILES`） | `lib/constants.js` / `lib/bootstrap.js:236` |
| 检索 | 分词 AND 倒排 + 子串校验；`why <file>` 单跳反查 | `lib/indexer.js:634` / `lib/query.js:470` |
| 已有语义层 | conflicts 六维规则、verify drift（`code-newer-than-log`）、corrections 闭环、时间窗口 | `lib/query.js` / `lib/validator.js` |
| 门禁 | 292 用例 / 9 套件；lint 38 个 js；smoke；smoke-live；CI 对 main 与 `v*` tag 都跑 | `tests/` / `.github/workflows/ci.yml` |
| 工程约束 | 6 处版本号抄本全部上锁；`migrate` / `repair` 已有；npm 包 59 文件 | `tests/unit.js` / `package.json` |
| 设计原则 | Completeness > Brevity、T 号永久递增、纯文本 Markdown、Agent-agnostic、零依赖 | `README.zh-CN.md:360` |

**最关键的发现**：`--mode lite` 已经存在，但它只裁文件数量，不裁命令面、不裁能力、没有独立入口，也没有独立数据格式。所以「2.0 Lite 更轻」不是从零造一个新产品，而是把已有的 lite 数据面**升格**。

**第二关键的发现**：T-block 之间没有任何边。`recall T7` 只吐 T7 自己的正文，`why src/a.ts` 只能答「哪几轮提过这个文件」。节点化要补的就是这一维。

---

## 2. 要解决的问题，以及明确不做的事

解决的问题：

- **P1 孤立节点**：一轮记录拿不到「谁引用过我、我受哪条 ADR 约束、我改的文件后来又被谁动过」。这是「节点关联上下文」真正值钱的地方，不是画一张好看的图。
- **P2 Lite 不真轻**：lite 目前只是少建 5 个文件，装到用户机器上仍是同一份 17,995 行代码和同 27 个命令。
- **P3 多跳问题答不了**：「这个决策后来影响了哪些文件」「改动这条链路的有哪些轮」需要跨 T 号 / 文件 / ADR 的连通性。

明确不做（守住 1.x 的资产）：

- 不引入图数据库、向量库、常驻服务或 npm 运行时依赖。
- 不把每轮写入变成 LLM 抽取；默认零模型调用、离线可跑。
- 不替换 `search` 的分词 AND 语义；图只负责召回后的邻接扩展与排序。
- 不做图形化 UI；输出保持纯文本 Markdown + JSON。
- 不破坏 v1 口袋：老版本必须仍能读 v2 写出来的文件。

---

## 3. 核心设计：Node schema v2

### 3.1 节点类型与 ID

| 类型 | ID 形式 | 来源 | Phase 0 |
|---|---|---|---|
| 轮次 | `T<n>` | `log.md` / `log-archive.md` 的 T-block | 是 |
| 文件 | `file:<path>` | Action 的 `files`、code-map 的树 | 是 |
| 决策 | `adr:ADR-<n>` | `decisions.md` 的 `## ADR-n · title · T<n>` | 是 |
| 需求 | `req:R<n>` | `requirements.md` | Phase 1 |
| 标签 | `tag:<name>` | T-block 的 `[tags]` | Phase 1 |

ID 用「类型前缀 + 原样标识」，保证纯文本可读、grep 得到、不引入新编号体系。T 号继续沿用「永久递增、绝不重置」。

### 3.2 边类型、方向与证据等级

| 边 | 方向 | 派生来源 | 证据 | 可溯源到 |
|---|---|---|---|---|
| `modifies` | T → file | `parseLogAll().blocks[].actions[].files` | 强 | log.md 的 Action 行 |
| `mentions` | T → file | `blocks[].mentions`（`weakMentions`） | 弱 | 非 Action 小节 |
| `references` | T → T | `blocks[].corrects`（`Corrects T<n>`）、`fixBlocks.targetId` | 强 | log.md 的更正行 |
| `decided-in` | ADR → T | `parseDecisions().adrs[].createdAt` | 强 | decisions.md 标题 |
| `supersedes` | ADR → ADR | `adrs[].supersedes` | 强 | decisions.md 字段 |
| `last-changed` | file → T | code-map 树里的 `T<n>:` 行 | 强 | code-map.md |
| `co-occurs` | T ↔ T | 同一文件被多轮改动 | 弱（推导） | 由 `modifies` 派生 |

**强/弱分层直接照搬 `lib/parser.js` 现成的设计**：`actions.files` 是「这轮动过」，`weakMentions` 是「这轮谈到过」。混在一起会让 `why` 把「待确认里提了一句」答成「这轮改了」，也会让 verify 看到幻影覆盖。弱边必须带 `evidence: 'weak'` 标记，默认不进上下文摘要。

### 3.3 存储：图是派生品，不是真值

真值永远在 `log.md` / `code-map.md` / `decisions.md` 里。图必须满足：

- **可重建**：删掉索引缓存，从三份 Markdown 现场重算，结果逐字一致。
- **可 diff**：纯文本、逐行一条记录、能进 git。
- **可人工修**：人改的是源 Markdown，不是缓存。

Phase 0 **完全不落盘**（纯运行时派生，零迁移风险）。Phase 1 再决定缓存载体，候选：

| 方案 | 优点 | 缺点 | 倾向 |
|---|---|---|---|
| `graph.jsonl`（一行一边） | 可 diff、易解析、MCP 官方 Memory server 同款 | 引入第二种数据格式 | 推荐，但定位成**可删的索引缓存** |
| `links.md`（Markdown 表） | 与「全是纯文本 Markdown」一致 | 大口袋下人读不动、解析更脆 | 备选 |
| 不落盘，每次现算 | 最简、零一致性问题 | 大口袋每次 recall 都要全量扫 | Phase 0 用它；Phase 3 再评估 |

### 3.4 确定性派生规则（逐条，禁止靠模型猜）

1. 每个 T-block 建一个 `T<n>` 节点；归档块同样建，带 `archived: true`。
2. 每轮 Action 的每个 `files` 路径建 `file:<path>` 节点 + 一条 `modifies` 边。
3. 非 Action 小节里出现的路径建 `mentions` 弱边，不参与默认上下文。
4. `Corrects T<n>` 与 `## T<n>-fix` 建 `references` 边，指向被更正轮。
5. 每个 ADR 建 `adr:ADR-n` 节点，按标题里的 `T<n>` 建 `decided-in` 边。
6. `Supersedes: ADR-x` 建 `supersedes` 边。
7. code-map 树里 `T<n>:` 行按最近的文件节点建 `last-changed` 边。
8. 每条边必带 `source` 与产出它的 T 号；**无来源的边一律不建**。

### 3.5 时间有效性（2.0，Phase 3）

借 Graphiti/Zep 的 bi-temporal 思路，但用 T 号当天然时间轴，不引入时间戳数据库：

- `recordedAt = T<n>`：事实在哪一轮被记下；`validFrom` 默认等于 `recordedAt`。
- `validTo` 是**不包含**的 T 号边界：普通 T-block 的 `Corrects T<n>` 关闭被更正轮的事实边；ADR 的 `Supersedes: ADR-n` 关闭旧 ADR 的有效期。更正引用和 `supersedes` 边本身保留为历史关系。
- `log amend` 只补充原 T-block 缺失内容，并不记录独立的修改轮次；因此补出的边沿用原 T 号作为 `recordedAt`，无法还原 amendment 实际发生时间。
- 「T7 当时我以为 X」类问题答的是 recordedAt，不是当前值；现有 `superseded` 语义已经把新旧并存，正好接上。

### 3.6 可溯源性

每条边输出时都带 `source` 与 `tId`。做不到溯源的边（例如纯语义相似）在 2.0 与 Lite 里都不进入图。

---

## 4. 检索契约

```
query → 倒排召回（现有 search，语义不变）
      → 图邻接扩展（Lite 1 跳 / 2.0 默认 2 跳，上限 3）
      → 输出：命中节点 + 入向上下文 + 每条边的来源
      → 排序：文本得分优先，图距离只做次级权重
```

**硬性回归锁**：同一组简单关键词查询，在「开图 / 关图」两种模式下的命中集合与顺序必须一致。图不能把简单查询变差——这是 2025 年 GraphRAG 系统评估反复出现的翻车点。

入向上下文的最小定义（Phase 0 先实现前四项）：

1. 谁引用了我（`references` 反向 + corrections）
2. 我改过的文件后来又被哪些轮改过（`modifies` 同文件、T 号更大）
3. 我关联到哪些 ADR（`decided-in` 反向）
4. 我碰过哪些文件、它们在 code-map 里的最后改动轮
5. 弱证据提及（默认折叠，需 `--include-weak`）

### 命令 / 工具面（CLI 与 MCP 必须同步）

| 能力 | CLI | MCP | 阶段 |
|---|---|---|---|
| 单轮带上下文 | `recall T<n> --with-context` | `context_pocket_recall` + `withContext` | Phase 0 |
| 查看派生图 | `graph [--type <type>] [--json]` | `context_pocket_graph` | Phase 1 |
| 文件多跳反查 | `why <file> --expand <n> [--as-of <T>]` | `context_pocket_why` + `expand` / `asOf` | Phase 3 |
| 搜索邻接扩展 | `search <kw> --expand <n> [--as-of <T>]` | `context_pocket_search` + `expand` / `asOf` | Phase 3 |
| 重建索引缓存 | `graph rebuild` / `graph verify` | 同 | Phase 1 |

---

## 5. 两版分化矩阵

| 维度 | 2.0 Lite | 2.0 |
|---|---|---|
| 数据文件 | 5 个（现有 `LITE_CORE_FILES`） | 10 + 2（现有全集） |
| 命令 / 工具 | 最小面：bootstrap / status / log append / recall / search / why / verify / graph | 现有 27 + 新增 |
| 图能力 | 运行时派生、单跳邻接、不建索引 | 图索引、多跳、时间有效性 |
| LLM | 完全不用 | 不提供 LLM 路径 |
| 运行时依赖 | 0 | 0（两者都保持） |
| 目标场景 | 小项目、纯 skill 模式、无 Node.js 的复制式安装 | 长周期、多人、跨模型、大口袋 |
| 数据格式 | **Node schema v2（共用）** | **Node schema v2（共用）** |

**共用 schema 是硬要求**。两版若各用一份格式，用户/Agent 在两版间迁移就要转换，生态立刻裂成两半；Lite 是构建在 2.0 节点式上下文之上的「同一格式、更少能力」，不是「另一种格式」。

「更轻」必须可量化，Phase 2 的验收口径：核心文件数、CLI 命令数、MCP 工具数、包内文件数、冷启动到 `status` 的耗时、包体积——六项都要比完整包小，且写进回归锁。冷启动同时锁模块加载数（稳定代理）并以同机 best-of-5 墙钟实测作断言。

| 指标 | 2.0 Lite | 完整包 | 回归锁 |
|---|---:|---:|---|
| 核心文件 | 5 | 10 | 常量数组绝对值 + Lite < full |
| CLI 命令 | 8 | 28 | `help --json` 现场数 + 绝对值 |
| MCP 工具 | 8 | 28 | stdio `tools/list` 现场数 + 绝对值 |
| 包内文件 | 27 | 61 | `npm pack --dry-run` 解析文件数 |
| 冷启动模块数 / `status` best-of-5 | 17 / 97.0 ms | 25 / 114.3 ms | 模块数绝对值 + 墙钟耗时实测比较 |
| npm 包体积 | 96.8 kB | 约 407.8 kB | dry-run 输出基线锁；npm 只显示一位小数，容差 1% 且不低于 2 kB |

---

## 6. 数据格式与迁移

- v1 → v2 是**增量**：既有 Markdown 结构一字不改，只新增可派生的图索引层。
- v2 读 v1：没有图缓存时现场派生，行为与 v1 一致。
- v1 读 v2：忽略新增的 `graph.jsonl`，不报错（现有 reader 本来就读白名单内的文件）。
- `migrate` 扩展一条 graph 缓存重建；`repair` 增加「缓存与源不一致」的自愈。
- `docs/MIGRATION.md` 已有 v1 章节，接着写 v2；版本号六处抄本与回归锁照旧。

---

## 7. 分阶段里程碑与退出 gate

| 阶段 | 内容 | 退出 gate（不达标就停） |
|---|---|---|
| **Phase 0** | 只读原型：`lib/links.js` 确定性派生 + `recall --with-context`（CLI/MCP 同步） | 已完成；当时的退出 gate 与数字见 §13 历史记录 |
| **Phase 1** | Node schema v2 定稿、graph 缓存、migrate/repair、MIGRATION v2 章节 | 已完成；删缓存逐字重建、v1 可读、篡改检测与自愈均有回归 |
| **Phase 2** | 2.0 Lite 独立轻量包：面向小项目与日常对话记忆，简化读写路径 | 已完成； Lite 已独立为 xi，仍保持 5 文件 / 11 命令 / 零缓存 |
| **Phase 3** | 完整 2.0 的图索引、多跳与时间有效性 | 已完成并继续增强；当前 quan 图为 `graph/4`，yuan 支持跨口袋图与时间切片 |
| **Phase 4** | 生态：npm 首发收尾、示例口袋、文档双语 | 部分完成；GitHub Release 与双语文档已落地，npm registry 仍未发布，示例口袋不再作为当前下一步 |

Phase 0 是**验证价值**的阶段：如果入向上下文在实际使用里没人看，后面全部不做。

---

## 8. 版本计划

沿用「一个问题一个版本」：

- `1.6.2`（或 1.7.0）：Phase 0 只读原型（不改数据格式，可保持 minor/patch 讨论）
- `1.7.x`：Phase 1 schema + 缓存
- `2.0-lite`：Phase 2 独立轻量包；`2.0`：Phase 3 完整节点式上下文能力（同源 schema，见 §12）

**历史决定（2026-11-08）**：当时对外版本号统一两位（`2.0`、`2.1`、`2.0-lite`），并计划让 npm 包内版本使用三位 semver。

**当前实现（2026-11-27）**：四个 `package.json` 与 `edition.json` 的版本字面值均为 `3.2`；发布脚本要求 `--version`、包版本和 edition family 字面相等，并不再执行“包内自动补第三位”。当前发布渠道是 GitHub Release 归档，不经过 npm registry。若将来恢复 npm 发布，应先用目标 npm 验证版本串与 dist-tag，再单独授权，不能沿用历史三位规则。

当前发版入口为 `scripts/release.js`：preflight → 五道门禁 → `npm pack` → ZIP → notes → `gh release create`。默认 dry-run，只有 `--yes` 才创建 Release。3.2 实际 tag 为 `ContextPocket-3.2-Quan` / `-Xi` / `-Yuan`；脚本默认 tag 格式为 `ContextPocket-<version>-<edition>`。

**Hotfix 追加规则（2026-11-08，`2.0.1-hotfix1`）**：带 `-` 后缀的预发布/hotfix 版
**对外显示完整串**（主包 `2.0.1-hotfix1`、Lite `2.0.1-Lite-hotfix1`）——后缀本身有语义，
砍成两位就丢了「第几个 hotfix」。稳定版仍两位。两包 `lib/version.js` 的 `DISPLAY_VERSION`
按这条规则取值，主包 `tests/unit.js` 与 Lite 测试各自锁规则本身（不是锁某个具体号），
升版本时不用改用例。

---

## 9. 测试策略

- 帮助文本单源（`tests/help.js`）继续钉死 CLI / MCP / initialize 三个入口。
- 新增每条派生规则配「反证」用例：把源文本里那一行改掉，边必须消失——防止正则写成永远通过的摆设（1.5.3 的做法）。
- 跨平台：所有涉及 mtime / 路径 / 换行的用例显式错开输入（1.5.2 的教训）。
- 五道门禁（lint、shared-core 一致性、tests、MCP smoke、真实 CLI smoke-live）+ `npm pack --dry-run` 每次定版必跑；CI 对 main、PR、`[0-9]*`、`v*` 与 `ContextPocket-*` tag 都会跑，Node 矩阵为 18 / 20 / 22。
- 性能预算：图派生在大口袋（>800 行 log）下不得让 `recall` 变慢一个数量级。
- 「简单查询不退化」锁：开图/关图两种模式的命中集合与顺序一致。

---

## 10. 风险与反面证据

- **图不总比倒排好**：2025 年有系统评估发现 GraphRAG 在很多真实任务上不如普通 RAG，优势集中在多跳 / 时序 / 关系查询，平均延迟约 2.4 倍，早期索引成本极高（LazyGraphRAG 才降到 0.1%）。所以是 hybrid，不是 replace。
- **弱边污染**：`weakMentions` 的分层必须照搬，否则「待确认里提了一句」会被当成「这轮改了」。
- **LLM 成本**：每个 episode 多次 LLM 调用是 Graphiti/Cognee 的常态，会直接毁掉零依赖与离线可跑；已确定 2.0 与 Lite 都不带 LLM 路径。
- **复杂度反噬**：17,995 行已经不小。Lite 若只是「再加一层抽象」而不是真减文件、真减命令，就是失败。
- **schema 分裂**：两版格式不一致是最容易发生的架构事故。
- **既有尾巴**：npm registry 仍未发布（登录与 2FA 必须维护者本人完成，且需单独授权）；`v1.5.1` tag 已 force-move 到 `97d2b91`，已 clone 旧 tag 的人需 `git fetch --tags --force`。当前 CI 使用 Node 18 / 20 / 22 与 `actions/checkout` / `setup-node` v5；本地另在 Node 24 验证通过。

---

## 11. 参考项目对照

| 项目 | 抄什么 | 不抄什么 |
|---|---|---|
| MCP 官方 Knowledge Graph Memory（`@modelcontextprotocol/server-memory`） | 三原语 entities/relations/observations、单个本地 JSONL、无服务无账号；与本仓库「零依赖、纯文本、可 diff」同哲学，最贴的参照 | 边全靠模型自觉写、无确定性派生、无时间维度 |
| Obsidian / Roam / Logseq | 反向链接 = 入向上下文自动可用；Roam/Logseq 的块级引用对应 T-block | 手工 `[[链接]]`，漏写就断链；自动记录场景不可靠 |
| Graphiti / Zep（时态知识图） | bi-temporal：事实「何时成立」与「何时被记录」分开，边带失效区间；对应 T 号时间线与 `superseded` | Neo4j/FalkorDB + 每 episode 多次 LLM |
| LightRAG | 轻量图 + 增量更新（改一处只更新局部），正是 Lite 的样子 | 它是 RAG 框架，没有 agent memory 写入面 |
| Microsoft GraphRAG | 社区摘要能答「这项目整体在往哪走」这类全局问题 | 批处理静态语料、索引成本高 |
| Cognee | 从代码建符号/依赖图，`code-map.md` 有现成升级路径 | 图 + 向量 + 关系三套存储、多模型依赖 |

---

## 12. 待决问题（需要确定）

1. **~~Lite 的形态~~ 已确定（2026-11-08）：独立包**。Lite 以独立 npm 包（候选名
   `context-pocket-lite`）发行，建立在 ContextPocket 2.0 节点式上下文设计之上，
   与完整 2.0 共用 Node schema v2；Lite 面向小型项目与日常对话记忆，优先减少读写路径与维护负担。
   代码先放**同一仓库的独立目录**（如 `lite/` 自带 `package.json`），不发 monorepo 工具、
   不拆仓库：schema 一致性靠同仓测试互查（Lite 的用例直接读 2.0 仓库的口袋样本），
   「schema 分裂」这个最大架构风险用同仓锁住；将来若体积或发布流程冲突再拆仓库，
   拆的时候 schema 版本号必须双向断言。
2. **~~图缓存载体~~ 已确定（2026-11-08）：`graph.jsonl`****（一行一边，定位成可删的索引缓存）**。
   真值永远在源 Markdown；删缓存后 `graph rebuild` 必须逐字重建。
3. **~~版本号关系~~ 已确定（2026-11-08）**：Lite 独立版本线（`2.0-lite`、`2.1-lite`…），
   与 2.0 主线各自递增，不共用 major 通道；对外展示统一两位，见 §8。
4. **~~LLM 增强~~ 已确定（2026-11-08）：不做**。2.0 不带任何 LLM 路径，
   不设 `graph enrich` 命令——零模型调用、离线可跑是 Lite「更便宜」与 2.0 零依赖的共同底线；
   语义相似类边彻底不进图。将来真有需求再单独立项评审。
5. **~~breaking change 容忍度~~ 已确定（2026-11-08）：v1 口袋必须零改动可读**（维持本文设计）。
6. **~~Phase 0 的观测方式~~ 已确定（2026-11-08）：加 `graph --json`**，
   它同时是 Phase 1 `graph` 命令的输出底座，人工验边与程序断言共用一份结构。

六个问题全部确定，Phase 1 进入实现。

---

## 13. 落地进度

### Phase 0（已完成，未提交）

- 本文：`docs/ROADMAP-2.0.md`（新增，进 `docs/` 白名单，不触发版本号变更）。
- 只读原型：`lib/links.js`、`lib/query.js`（导出 `extractFilesFromBlock`）、`bin/context-pocket.js`、`mcp-server.js`、`lib/help.js`、`tests/harness.js`、三处测试、`CHANGELOG.md [Unreleased]`。
- 验证结果：`npm test` 302/0（新增 10 条）、`lint` 39 个 js、`smoke` ALL PASS、`smoke-live` 6/6、`npm pack --dry-run` 61 文件。§1 表里的 292 / 38 / 59 是**基线 1.6.1** 的数字，Phase 0 后已变为 302 / 39 / 61。
- **不发版、不提交、不写 npm**。Phase 0 是验证价值的实验，等人工确认有用再定版本号。

### Phase 1（已完成，未提交）

- §12 六个待决问题全部确定（见该节），本文 §8 / §12 已回填。
- `lib/links.js` 缓存层：`assets/graph.jsonl`（`schema: "graph/1"`，一行一条记录，
  meta 第一行带四源 sha1 签名）、`writeGraphCache` / `graphCacheStatus` /
  `verifyGraphCache`（逐字节比对，抓签名未动的篡改）/ `readGraph`（读取时自愈）。
- CLI `graph` / `graph rebuild` / `graph verify` + MCP `context_pocket_graph`
  （`action: view/rebuild/verify`），命令面 27 → 28，CLI/MCP 对称依旧；
  `recall --with-context` 仍走运行时派生，与缓存解耦。
- `migrate` / `repair` 收尾重写已存在的缓存（`graphCacheRebuilt`），没建过的不新建。
- `docs/MIGRATION.md` v2 派生层章节；`SKILL.md` / `COMPATIBILITY.md` / 中英 README 同步 28。
- 验证结果：`npm test` **318/0**（新增 16 条：删缓存逐字重建、v1 零改动可读、
  篡改检测、自愈路径、migrate/repair 两分支）、`lint` 39、`smoke` ALL PASS、
  `smoke-live` 6/6、`npm pack --dry-run` 61 文件。
- 依旧**不发版、不提交、不写 npm**。

### Phase 2（已发行：commit `e7cff19`，tag `v2.0`，已推送 origin/main）

- `lite/` 是基于 2.0 节点式上下文/schema 的独立轻量包，适用于小型项目和日常对话记忆；
  以 5 个核心文件、8 条 CLI 命令 / 8 个 MCP 工具、现场扫描及运行时图派生，降低启动和维护负担。
- Lite 测试：9 条行为测试、1 条六项量化指标回归锁、4 条 schema/读写互认测试；
  主包 `tests/lite.js` wrapper 将 Lite 套件纳入 `npm test`。
- 六项指标实测（Lite / 主包）：核心文件 **5 / 10**；CLI 命令 **8 / 28**；
  MCP 工具 **8 / 28**；包内文件 **27 / 61**；启动模块数 **17 / 25**，status best-of-5
  实测 **97.0 / 114.3 ms**（一次本机样本；指标测试会在每次运行时重新实测并比较）；
  npm 包体积 **96.7 / 398.4 kB**。Lite 的 `npm pack --dry-run` 保持 27 files，
  主包保持 61 files；HANDOFF 中 Phase 1 主包实测为 395.4 kB（较早的 381.9 kB 基线，
  因 Phase 1 的 `docs/ROADMAP-2.0.md` 与扩充后的 `docs/MIGRATION.md` 纳入 `docs/` 白名单）。
  本轮 README 与路线图/Unreleased 变更记录补入 2.0 Lite 定位、并更新完整包版本抄本后，
  当前工作树主包复测约 398.4 kB
  （测试对 npm 输出的一位小数显示值留 0.1 kB 容差）。
- 行为/兼容锁覆盖五文件 bootstrap、追加与时间结构、recall 窗口/上下文、扫描分页、why 证据层级、
  verify 密钥扫描与 T 号连续性、graph 零写盘、CLI/MCP 对称、parser/links/search schema 一致及双向写入互认。
- 已由用户确认并发行：commit `e7cff19`（Release ContextPocket 2.0）、tag `v2.0`、已推送；
  经 GitHub Release 分发，未写 npm registry。

### 2.0.1-hotfix1（review 修复；主包 `2.0.1-hotfix1` / Lite `2.0.1-Lite-hotfix1`）

- 2.0 发行后 review 发现三处问题，本 hotfix 修复：
  ① 主包 `--version` 标题行直接打三位 semver，违反 §12「对外两位」——补上
  `DISPLAY_VERSION` 展示层（标题行打展示版、次行打完整 semver、`--json` 加 `display`），
  与 Lite 入口同形；② 本节 Phase 2 状态停留在「未提交、待确认」，与已发行事实矛盾——已纠偏；
  ③ lite/tests/core.js 一行断言原样重复——已删。
- 展示规则追加：稳定版对外两位（`2.1`），带 `-` 的 hotfix/预发布显示完整串
  （`2.0.1-hotfix1` / `2.0.1-Lite-hotfix1`）——后缀有语义，砍掉就丢了「第几个 hotfix」。
  主包 `tests/unit.js` 与 Lite 测试各自把这条规则钉死；docs 三处锚点正则整串匹配
  semver（含 prerelease），不再截断误报。
- Lite 新增自己的版本抄本锁（package.json ↔ lib/version.js ↔ SKILL.md）。
- tag 命名追加：「以后不要v了」——自本次起 tag 直接用版本号（`2.0.1-hotfix1` /
  `2.0.1-Lite-hotfix1`），CI 闸门改认 `['[0-9]*', 'v*']`（新命名 + 历史兼容），
  unit.js 的触发条件锁与 CONTRIBUTING 第 6 步同步更新。
- 文档与 CHANGELOG 增长后复测包体积：Lite **96.8 kB** / 主包 **400.8 kB**（文件数不变
  27 / 61），§5 表与 metrics.js 绝对值锁已同步；Phase 2 小节里的 96.7 / 398.4 是当时实测，
  作为历史记录保留。

### 3.0–3.2 当前进度（2026-11-27）

- **产品线**：quan / xi / yuan 已转正并发布 3.2；hai 仍为 private 规划骨架，没有可安装命令。四版数据格式均为 v2。
- **3.2 能力**：quan 与 yuan 增加有来源链的 K 知识节点；quan 图缓存为 `graph/4`、搜索索引为 v8；yuan 工作区索引为 v2、工作区图为 v3。xi 保持 5 文件 / 11 命令 / 零缓存，不接入知识沉淀层。
- **旧名移除**：3.2 起只保留 `context-pocket-quan*` 与 `context-pocket-xi*` 命令；`context-pocket*` 与 `context-pocket-lite*` 旧入口已移除。
- **发布状态**：已核对 GitHub Release，`ContextPocket-3.2-Quan`、`ContextPocket-3.2-Xi`、`ContextPocket-3.2-Yuan` 均于 2026-11-27 正式发布；npm registry 未发布。
- **共享核心**：`shared/` 为 29 个文件、66 份目标副本；CI 会逐字检查漂移。
- **3.2 发版基线验证**：主套件 438 项、内嵌 Lite 套件 12 项全部通过；163 个 JS 文件语法检查、共享核心一致性、MCP 冒烟与 6 项真实 CLI 活测全部通过。3.3 工作树验证见下节。

### 3.3 可用性收口（2026-11-29，工作树未提交）

- **第 1 周已完成**：安装与初始化文档真实性收口。三版安装入口、旧别名移除、bootstrap 的 CLI/MCP 幂等与库层拒覆盖边界已对齐；`--no-hub` / `noHub` 明确只跳过本次 bootstrap 登记，后续写入仍可能补登记。包 bin、归档安装可用性、版本号与文档契约已有回归。
- **第 2 周已完成**：首次使用闭环。quan / xi 的新 Pocket bootstrap 输出路径和首轮 `log append` / `recall 1` 示例；空 `status` 在没有真实 `nextSteps` 时给出同一组引导；MCP bootstrap / status 给对应工具调用示例。三版均支持 `help <command>`，CLI stdout 非 TTY 时默认无 ANSI。
- **第 3 周已完成**：Agent 写入可靠性。MCP schema / initialize instructions 与 SKILL 明确 User 原话、Action 的 `<操作> <仓库相对路径> — <结果>`、`when` 默认写入时刻，以及 `state.md` Summary 默认整体替换、`appendSummary: true` 才追加；保留缺小节先落盘再 amend 的恢复路径。Quan MCP `verify` 与 Lite/CLI 对齐，体检错误返回 `isError: true`；Quan/Lite 均补“缺 Action → amend → recall → verify”端到端回归。
- **当前验证**：主套件 429 项、内嵌 Lite 36 项全部通过；独立 Lite core / metrics / compat 为 23 / 1 / 12；163 个 JS 语法检查、共享核心 29 文件 / 66 副本一致、MCP 冒烟 29 工具、6 项真实 CLI 活测及 `git diff --check` 全部通过。Xi / Quan 包体基线回填为 139.1 / 499.4 kB，容差与轻量约束不变。
- **边界**：不新增顶层命令 / MCP 工具，不改 v2 格式、Node 最低版本或 append/amend 参数形状；不实现 hai、不发布 npm、不提交或发 Release。

### 下一步

1. **第 4–5 周：真实 Pocket dogfooding**：选小型新项目、长期项目、双 Agent 同仓三类口袋，各连续记录 10 轮；每天 verify/sync，只修复前三个可复现断点。
2. **确认 Node 最低版本**：当前包声明 Node ≥14，但 CI 只覆盖 18 / 20 / 22；选择补 Node 14 验证，或正式提高最低版本并同步声明。
3. **保持发布文档同步**：交接记录、路线图与 CHANGELOG 只记录已核实状态；本地 tag 缺失不能用来判断远端 Release 是否发布。
4. **hai 单独立项**：协作版仍处于规划；先明确共享、冲突、评审、RBAC 与审计的真实需求，再决定是否实现。
5. **npm 发布保持搁置**：未经维护者重新要求并单独授权，不恢复 npm 登录、2FA 或 publish 流程。

---

## 3.6 → 4.0 技术路线：Proof-Carrying Context（2026-12-02，提案）

> 状态：方向已收敛，尚未实现；以下版本号是规划槽位，不代表已发布。
>
> 一句话：**3.5 解决“找得到记忆”，下一阶段解决“敢不敢照这份记忆动手”。**

### 1. 终局判断

ContextPocket 不该继续演化为另一个向量数据库或通用 Agent 框架。它的独特性在四个已经成立的事实：纯 Markdown 是事实源、离线优先、写入有审批链、家族共享同一核心。

因此下一阶段把“记忆”提升为一种可计算产物：

> **一份带证据、有效期和判定结果的工作契约，能在任务开始前告诉 Agent：GO / ASK / STOP。**

终局交付物不是私有数据库，而是可携带的 `.ctxpack.md`：

- 不装 ContextPocket 的 Agent 也能读懂它并开始工作；
- 装了 ContextPocket 的 Agent 才能验证它没有漂移、续写它、合并它；
- 人可以审计它为什么包含某条约束、为什么省略某段背景。

### 2. 当前真正的技术缺口

3.5 的 `pack / review / ChangeSet` 已有大量正确积木，但尚未形成闭环：

1. **快照不统一**：pack 会刷新索引或图缓存，review、quality 各自重新解析；无法回答“这份上下文验证的是哪一版记忆”。
2. **两套信任视图**：pack 的 `assessTrust` 与 review 的 Memory IR 派生逻辑正在分叉。
3. **硬约束没有预算特权**：红线、未决冲突和失败先例仍可能与背景材料争抢 token。
4. **能检查，不能作为工作门禁**：review finding 不会自动阻断一次危险的开工。
5. **引用身份依赖序号**：跨机器写回后 `T<n>` 会撞号；`repair` 只能列出模糊的旧引用，无法证明它指向哪一块。
6. **失败经验没有一等公民地位**：可以写普通 T-block，但未解决失败、已解决失败与当前任务之间的关联仍靠检索运气。

结论：先修证据与快照，再谈更多检索算法、协作后端或 format v3。

### 3. 3.6：可验证工作契约（主线，quan 先行）

#### 3.1 统一证据快照

新增薄层 `shared/memory-snapshot.js`，一次采集并贯穿 pack / review / preflight：

- Git HEAD、分支、工作区状态、变更文件与 diff 摘要；
- living Markdown 与相关归档的规范化 SHA-256；
- 只编译一次的 Memory IR；
- 需要时只读获取现有索引和图缓存，契约模式不暗中刷新它们。

`compileMemoryIR / reviewMemory / checkMemoryQuality / validateEvidence` 接受可选 `snapshot` 注入，避免同一请求重复解析。快照不是新事实源，只是本次计算的身份与边界。

#### 3.2 契约编译器

新增 `shared/context-contract.js`，消费同一快照并输出三部分：

| 部分 | 内容 | 行为 |
|---|---|---|
| 硬约束 | 红线、禁止事项、未解决失败、明确否决、阻塞冲突 | 优先分配预算，不可静默省略 |
| 待确认项 | 不确定结论、过期证据、缺失来源、需要人决定的问题 | 进入 ASK，并列出所需决定 |
| 背景上下文 | 历史、图邻居、相关代码记忆、语义检索结果 | 使用剩余预算，可压缩或省略 |

预算策略采用**双车道**：先为硬约束保留可配置上限（默认总预算的 40%），再分配背景。若硬约束本身超过上限，返回 STOP 与完整 `omittedConstraintIds`，而不是截断后假装完整。

这不是“让模型更听话”的提示词技巧，而是编译期不变量：**产物中的硬约束集合必须完整覆盖快照中的硬约束集合。**

#### 3.3 判定语义

| 判定 | 触发条件 | Agent 行为 |
|---|---|---|
| GO | 快照有效、硬约束完整、无阻塞问题 | 可按契约工作 |
| ASK | 存在未决冲突、缺失证据、过期结论或显式待确认项 | 先问人，再继续 |
| STOP | 快照漂移、回执损坏、结构错误、硬约束超预算或被静默省略 | 重新编译或修复，不得开工 |

判定必须带稳定的 `reasonCodes`，例如 `STALE_SNAPSHOT`、`HARD_CONSTRAINT_OVER_BUDGET`、`UNRESOLVED_CONFLICT`、`MISSING_EVIDENCE`。文案可以变化，机器契约不能含糊。

#### 3.4 可携带产物与回执

默认 `pack` 行为保持不变；新增显式入口：

```text
context-pocket-quan pack --contract --json
context-pocket-quan preflight --json
context-pocket-quan contract verify <file.ctxpack.md> --json
```

`.ctxpack.md` 由两部分组成：

1. 面向 Agent 与人的 Markdown 工作正文；
2. 机器可读的 `contextpocket-receipt/v1` JSON 回执。

回执至少包含：

```json
{
  "schema": "contextpocket-receipt/v1",
  "snapshotId": "sha256:...",
  "git": { "head": "...", "dirty": true, "changedFilesHash": "sha256:..." },
  "memoryDigest": "sha256:...",
  "constraints": [
    { "claimId": "...", "source": "decisions.md#...", "state": "active" }
  ],
  "omittedConstraintIds": [],
  "verdict": "GO",
  "reasonCodes": [],
  "bodySha256": "sha256:..."
}
```

边界必须诚实：哈希证明**完整性与漂移**，不证明记忆内容客观为真；来源链证明**可追溯**，不替代人工责任。3.6 不做签名服务或身份系统。

#### 3.5 模块落点

| 模块 | 改动 |
|---|---|
| `shared/memory-snapshot.js` | 新增：统一快照、源哈希、只读 IR 编译入口 |
| `shared/memory-ir.js` | 接受预编译 IR；导出约束、时效与谱系派生 |
| `shared/memory-quality.js` | 消费同一快照，输出 blockers / advisories |
| `shared/context-contract.js` | 新增：双车道预算、判定、原因码、回执 |
| `lib/context-pack.js` | 复用快照与 IR；新增 contract 输出，不改变默认 pack |
| `bin/context-pocket.js`、`mcp-server.js` | 增加 `pack --contract`、`preflight`、`contract verify` 的共用编排 |
| `shared/working-tree.js` | 复用一次 Git 采集，避免 CLI 与 MCP 分叉 |
| `tests/context-contract.js` | 新增：快照漂移、预算不变量、回执、兼容性回归 |

同步修正 3.5 侦察中发现的候选归一化、重复 trust 计算和 audit counterfactual 缺项；这些是回执可信的前置条件，不单独发版。

### 4. 3.6 的发布切片与硬验收

按可独立验证的顺序推进，任一片段未绿不进入下一段：

1. **Snapshot 切片**：pack / review / quality 使用同一输入身份；默认输出兼容。
2. **Contract 切片**：硬约束双车道、GO/ASK/STOP、原因码、内嵌回执。
3. **Verify 切片**：源文件、Git 状态、正文或回执任一漂移都能被发现。
4. **Preflight 切片**：CLI / MCP 共用一次采集，输出 `{ workingTree, quality, contract }`。
5. **Dogfood 切片**：仓库自身先运行 `preflight`，修复前三个真实断点。

必须钉死的回归：

- 硬约束永远不因低优先级背景而被静默挤出；
- 硬约束超预算只能 STOP，且省略项完整列出；
- 相同快照与相同策略产生字节稳定的回执；
- 改一个被引用源文件能使旧回执失效；
- 无关文件变化是否使契约失效由明确的作用域规则决定，不能凭文件名猜测；
- 不传 `--contract` 时，3.5 的 pack 行为与 schema 不变；
- v2 Markdown 不需要迁移，xi 仍保持零缓存、只读契约能力；
- 所有检查离线、确定性、无新增运行时依赖。

### 5. 3.7：让契约拥有“失败记忆”和显式验证

3.6 证明上下文可信，3.7 证明工作结果可被下一轮复用。

- 在现有 T-block 与 Pitfalls 上增加显式 `[failure]`、`[veto]`、`[open-question]` 标记，不另建 FailureDB。
- 失败记录区分“尝试过什么、观察到什么、下次避免什么”；解决时通过现有 correction / supersedes 谱系关闭。
- pack / preflight 对同文件、同任务带出**未解决失败**；已关闭失败保留来源，但不继续作为红线。
- 策略文件可声明检查命令，但只是意图与证据模板。**绝不从 Markdown 自动发现并执行仓库命令。**
- 验证由人或显式集成的 Agent 执行，结果作为新 T-block 证据回写；ChangeSet 负责审批沉淀。
- yuan 接入显式 capture 的 PR / CI 失败，作为带来源的负向证据；不做隐式平台监听。

技术重点是把 trust 从“标签”升级为 IR 的派生视图：来源、更正谱系、验证状态共同决定一项记忆当前能做什么。

### 6. 4.0 / hai：多写者正确性，而不是云端套件

hai 是否启动，取决于一个真实问题能否被解决：**两个 Agent 在不同机器上基于同一份记忆工作，合并后仍能证明每条引用指向同一条事实。**

先做：

1. **不可变事件身份**：每个 T-block 生成稳定 ID；`T<n>` 退化为人类显示序号，不再承担身份。
2. **意图账本**：记录“我准备修改哪条 claim / 文件区段”，在写入前发现意图冲突。
3. **稳定 ID 合并**：按事件 ID 去重、映射引用，输出可预览计划；撞号不再靠 repair 猜。
4. **审批合并**：复用 ChangeSet 的哈希校验、显式批准与审计账本。
5. **可携带契约协作**：不同 Agent 交换 `.ctxpack.md`，验证彼此依据是否漂移。

暂不做：

- 云端 RBAC、组织目录、计费与托管同步；
- 为协作而协作的 CRDT / OT 全家桶；
- 自动合并互相矛盾的决策；
- 在没有跨机器写回需求前启动 format v3。

v3 只有在“稳定事件 ID 无法在 v2 兼容层可靠表达”时才启动；格式迁移必须先双写验证、提供回滚，再切默认。

### 7. 版本分工

| 版本 | 下一阶段职责 | 明确不承担 |
|---|---|---|
| quan | 工作契约、证据有效期、显式验证、失败记忆 | 团队权限与托管 |
| yuan | 跨口袋契约、PR / CI 负向证据、工作区级合并 | 自动裁决冲突 |
| xi | 零缓存小内核，只读与验证契约 | 策略引擎与缓存 |
| hai | 稳定事件身份、意图冲突、审批合并 | 先做 SaaS 与 RBAC |

### 8. 风险、取舍与维持不变的边界

- **性能风险**：统一快照可能放大首次解析成本；用单次编译与缓存解决，不重新引入状态分叉。
- **复杂度风险**：契约不能变成通用规则语言；3.6 只支持声明式约束与少量固定原因码。
- **误信任风险**：界面必须区分“有来源”“已验证”“仍有效”，不能把 trust 显示成事实证明。
- **兼容风险**：新产物使用新扩展名与新命令；v2 文件、默认 pack、MCP 旧工具形状不变。
- **安全风险**：契约只描述检查，不自动执行命令；仓库文本永远不能提升为代码执行权限。
- **范围风险**：3.6 不新增 benchmark、不继续堆检索 provider、不发布 npm、不启动云服务。

### 9. 建议的下一步实现顺序

**先做 3.6 Snapshot + Contract 两个切片，跑绿后立刻用本仓库 preflight 自己验证。** 如果它不能在本仓库真实任务中给出有用的 ASK/STOP，就收缩范围，而不是继续扩展格式。

3.7 与 hai 立项的前置条件分别是：至少一条失败记忆真实改变了后续开工判定；至少一次跨机器双写真实暴露了引用身份歧义。没有这两个证据，不提前建设。

---

## 4.0 之后：Causal Memory Fabric（2026-12-02，远期提案）

> 这一节回答的不是“下几个版本加什么命令”，而是“当多写者身份、契约与失败记忆都成立后，ContextPocket 还值得成为什么”。
>
> 我的判断：**它有机会成为项目状态的验证层——一个能回答“项目现在相信什么、为什么相信、改哪里会让这些结论失效”的本地状态机。**
>
> 以下均为候选架构，按依赖关系排列；每项都有独立立项门槛，不承诺全部实现。

### 10. 架构跃迁：从文档中心到事件与投影中心

4.0 只解决稳定身份；4.1 起再把这种身份变成整个系统的组织原则。

#### 10.1 不可变事件层

每个记忆事件拥有稳定 `eventId`，与人类可读的 `T<n>` 分离。建议 v3 使用独立的元数据行，例如：

```markdown
## T42 · 迁移缓存策略 · [storage]
--- CP-EVENT: evt_01J... | parent: evt_01J... ---
```

这样旧解析器会把未知行当作标题与第一个小节之间的散行忽略，不会破坏旧块语义；新工具则获得跨合并、跨重编号稳定的身份。

事件摘要包含作者、显式时间、父事件、规范化正文与 nonce，不包含显示序号。重复导入同一事件必须幂等；两个内容相同但独立发生的事件不得被误去重。

**不推翻 Markdown 真值**：4.1 仍从现有 Markdown 编译事件与投影；只有 v3 写入稳定后，才讨论把事件流作为规范源。禁止在 4.1 自动重写用户仓库。

#### 10.2 确定性投影内核

新增 `Projection Kernel`，把同一事件快照投影为：

- Memory IR 与 claim 谱系；
- 关系图、检索索引、handoff；
- 工作契约、影响报告、时间切片；
- 可审计的投影回执。

硬约束：

1. 输入快照相同、投影版本相同，输出字节稳定；
2. 删除全部派生缓存后，可从 Markdown 重建；
3. 读取投影不暗中改写事实源；
4. 投影规则版本进入回执，规则变化必须可解释；
5. 所有上层引擎消费同一证明图，不各自重新发明 trust。

这是后续所有“大胆功能”的地基。没有它，时间旅行、反事实和联邦证明会变成四套互相漂移的记忆系统。

### 11. 4.1：双时间记忆与 Memory Time Machine

当前记忆主要回答“现在有效什么”。4.1 要回答“在某个代码版本、某个决策时点，什么证据有效”。

引入两个互不混淆的时间轴：

| 时间轴 | 含义 | 来源 |
|---|---|---|
| 记录时间 | 系统何时知道这件事 | 事件记录、导入时间 |
| 有效时间 | 这件事在项目世界中何时成立 | `validFrom / validTo`、显式 WHEN、Git 历史 |

禁止使用文件 mtime 推断事实时间。未提交工作区作为临时快照头，不伪装成 Git 提交。

新增能力：

```text
memory at <git-ref> --task <task>
memory history <claim-id>
memory why <claim-id>
memory changed-since <contract-id>
```

产品价值不是“看旧笔记”，而是让 Agent 能说清：**这条结论当时依赖哪个提交、哪次测试、哪个尚未结束的假设。** 当代码回到旧状态时，也能恢复当时有效的约束，而不是把今天的新结论套过去。

### 12. 4.2：Counterfactual Lab（反事实记忆实验室）

这是我认为最有辨识度的下一步：在真正改代码前，先对记忆世界做一次可回滚的“如果”。

```text
memory fork --from <contract-id> --name "replace-cache"
memory assume <fork-id> --evidence <file-or-observation>
memory diff <fork-id> --explain
memory promote <fork-id> --changeset <id>
```

工作方式：

1. 从某个契约快照创建隔离分支；
2. 注入类型明确的假设：代码变更、测试结果、失败观察、人工决定；
3. 由因果图计算受影响 claim、失效证据、冲突与新判定；
4. 对比原契约与分支契约的 GO / ASK / STOP；
5. 只有显式批准的分支才能通过 ChangeSet 晋升到主记忆。

边界：

- 反事实结果永远标记为 `hypothetical`，不得写成既成事实；
- 分支不能修改主记忆、Git 历史或外部系统；
- 3.x–4.x 不自动执行仓库命令；验证结果由人或显式适配器提供；
- 确定性图推演与 LLM 解释分离，模型可以解释影响链，但不能篡改图事实。

示例：把 Redis 换成进程内缓存，系统先列出受影响的并发结论、失效测试、需要重审的 ADR，以及新契约为何从 GO 变成 ASK。

### 13. 4.3：Causal Project Graph（因果项目图）

把“记忆图”升级为“记忆—代码—证据”的因果图。当前图主要连接 T、文件、决策和标签；新图引入：

| 节点 | 示例 |
|---|---|
| Claim | 某并发策略在场景 A 下安全 |
| File / Symbol | `src/cache.js` / `refresh()` |
| Test | 某个测试用例或测试报告 |
| Workflow | CI 检查、构建、部署 |
| Commit | 引入或修复行为的代码快照 |
| Observation | 一次真实失败、PR 评论、人工确认 |
| Contract / Goal | 开工契约、验收目标 |

边必须带类型与证据强度：`supports / refutes / affects / depends-on / verifies / violates / supersedes / assumed-in`。

第一版只做**文件级确定性关联**，不幻想用正则理解所有语言。符号级关联由显式适配器提供，且始终注明“自动推断”或“人工绑定”。

核心查询：

```text
impact --file src/cache.js --depth 3
explain --claim <id>
constitution check --scope changed
```

影响分析输出必须区分直接影响、传递影响、证据不足和预算截断。图允许环，但环必须被显式报告，不能无限遍历。

### 14. 4.4：Project Constitution（项目宪法）

把 `absolute.md` 与关键决策中“不可违反”的部分，编译成可检查的声明式规则。

示例：

```json
{
  "id": "no-secrets-in-pocket",
  "scope": "ContextPocket/**",
  "rule": "secret-scan",
  "severity": "block",
  "evidence": "local-scanner",
  "approvedBy": "ADR-7"
}
```

设计原则：

- 规则是声明式数据，不加载任意 JavaScript；
- 每条规则绑定证据来源、作用域与批准记录；
- 检查失败输出可追溯原因，而不是只给分数；
- Agent 可以请求修规则，但不能在任务中自行降低规则；
- 自动推断出的规则只能是 `proposed`，批准后才成为约束。

这把 ContextPocket 从“提醒 Agent 注意什么”推进到“项目自身拥有一部可执行宪法”。但宪法只负责判定与取证，不自动执行破坏性修复。

### 15. 5.0：Mission Runtime（任务状态机）

到目前为止，ContextPocket 围绕对话轮次组织记忆。5.0 引入一等公民 **Mission**：

```text
mission new "迁移缓存层" --accept "tests:green" --accept "no-regression"
mission plan --contract
mission verify --evidence <id>
mission close --changeset <id>
```

Mission 状态机：

`proposed → planned → executing → verifying → done`，另有 `blocked / abandoned`。

每个 Mission 包含目标、验收条件、子契约、证据与决策谱系。多 Agent 可以分别认领子任务，但所有子任务共享同一目标身份与验收证据。

真正的产品变化是：**记忆从工作的副产品变成工作协议本身。** Agent 不再先聊天、事后补日志，而是领取契约、提交证据、关闭目标；T-block 与 Markdown 由运行时可靠生成。

### 16. 5.1：Federated Proof Network（联邦证明网络）

不做云同步，先做**证明包交换**。

```text
proof export --claim <id> --include-evidence
proof import <file.cpproof>
proof verify <file.cpproof>
proof compare --with <local-claim>
```

证明包包含：

- claim 及其来源事件；
- 证据对象的内容哈希；
- 适用作用域与失效条件；
- 已明确脱敏的文本；
- 可选的本地签名。

关键规则：

1. Git 只是传输层，不要求中心服务器；
2. 导入不等于信任，必须匹配本地来源策略与作用域；
3. 默认不继承传递信任：A 相信 B，不自动意味着 A 相信 B 导入的 C；
4. 原始证据缺失时降级为 ASK，不得伪装成已验证；
5. 不设计全局 trust score；信任是带范围、可解释的本地决策。

更有野心的能力是**模式迁移**：把项目 A 已被证据支持的并发模式带入项目 B 时，先比较两边假设、运行时与测试覆盖，指出“这条经验在 B 不成立的条件”。这比跨项目语义搜索更有价值。

### 17. 5.2：Memory Gardener（记忆园丁）

记忆系统不能只写不长，否则最终会变成一座越来越吵的仓库。

Gardener 是确定性建议引擎，不是自动整理机器人：

- 发现过期结论、孤儿引用、重复事件、矛盾claim 与缺失证据；
- 生成带理由、影响预览和回滚信息的 ChangeSet；
- 提出“事件 → 知识 → 宪法”的晋升建议；
- 对低频但仍有价值的内容降低检索权重，不自动删除；
- 删除、归档与冲突裁决永远显式批准。

“衰减”只影响排序与推荐，不改变事实有效性。记忆可以变安静，但不能被悄悄抹掉。

### 18. 6.0：从产品走向协议

当事件身份、投影内核、契约与证明包都稳定后，ContextPocket 的最大价值不是独占格式，而是成为**可验证记忆协议的参考实现**：

- 发布 CXP（Context Exchange Protocol）规范；
- 提供独立一致性测试与黄金样本；
- 允许第三方实现读取 `.ctxpack.md`、验证 receipt、导入 proof packet；
- 提供薄 SDK 与 MCP 适配层，但不绑定某个 Agent 框架；
- 本地签名优先，远端公证与托管服务永远可选。

终局不是“所有 Agent 都必须安装 ContextPocket”，而是：

> **所有 Agent 都能交换工作上下文；只有愿意遵守证据规则的一方，才能证明自己的记忆没有失真。**

### 19. 新架构模块落点

| 模块 | 职责 | 依赖 |
|---|---|---|
| `shared/event-id.js` | 稳定事件 ID、规范化摘要、幂等去重 | 4.0 |
| `shared/projection-kernel.js` | 确定性重建 IR、图、索引、契约 | 4.1 |
| `shared/proof-graph.js` | claim—代码—证据因果图 | 4.3 |
| `shared/temporal.js` | 双时间轴、历史切片、证据时钟 | 4.1 |
| `shared/counterfactual.js` | 隔离假设分支、判定 diff、晋升协议 | 4.2 |
| `shared/impact.js` | 有界影响闭包、路径解释、截断报告 | 4.3 |
| `shared/constitution.js` | 声明式规则、证据提供器、阻断原因 | 4.4 |
| `shared/mission.js` | 目标、验收、子契约与状态机 | 5.0 |
| `shared/proof-packet.js` | 证明包、脱敏、作用域与本地验证 | 5.1 |
| `shared/gardener.js` | 漂移检测、晋升与整理建议 | 5.2 |

这些模块仍保持 Node 内置依赖、离线优先与可删除缓存。复杂语言适配器放在插件边界，不进入共享内核。

### 20. 远期架构的硬验收

- 同一事件重复合并两次，结果与合并一次完全相同；
- 重编号、换显示 T 号不改变事件身份与引用；
- 删除所有缓存后，投影字节完全一致；
- 历史切片只使用显式时间与 Git 事实，绝不读取 mtime；
- 反事实分支无法写入主记忆，且产物始终带 `hypothetical`；
- 影响分析在有环、深链与预算不足时仍终止，并明确报告截断；
- 导入证明包不会自动扩大本地信任范围；
- 宪法规则不能加载任意代码，不能由 Agent 自行降级；
- v2 仓库可以只读升级，不被强制迁移或重写；
- 任一自动建议都能回到 ChangeSet 审批与审计链。

### 21. 押注顺序与止损点

| 押注 | 立项证据 | 止损条件 |
|---|---|---|
| 4.1 投影内核 | 多视图漂移已造成真实错误 | 无法在不重写 Markdown 下稳定投影 |
| 4.2 时间机器 | 用户需要恢复旧决策的有效上下文 | Git 历史不足以还原事实时间 |
| 4.3 反事实 | 多个危险方案需要在改代码前比较 | 影响图只能给出模糊语义猜测 |
| 4.4 项目宪法 | 关键约束频繁被 Agent 违反 | 规则无法绑定可验证证据 |
| 5.0 Mission | 多轮任务常丢失验收目标 | 运行时生成记录反而增加负担 |
| 5.1 联邦证明 | 多项目重复踩同一类坑 | 跨项目证据无法界定作用域 |
| 6.0 协议 | 出现真实第三方实现需求 | 规范长期只有参考实现一个用户 |

**最值得期待的独档不是 6.0 协议，而是 4.2 反事实 + 4.3 因果图。** 二者组合后，ContextPocket 会第一次具备一种普通笔记工具没有的能力：

> 在付出真实代码代价之前，先计算“如果这样做，项目已经相信的哪些东西会倒塌”。

这就是 3.7 之后仍然值得继续做、而且很难被通用 Agent 记忆功能替代的方向。
