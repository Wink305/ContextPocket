# ContextPocket 架构说明：结构框架、节点图、存储与证明

> 状态：**4.0.0 发布基线**（2026-12-25）。`package.json` / `lang/package.json` / `lite/package.json`
> 的版本号均为 **4.0.0**（`edition.json` family 同为 `4.0.0`，展示版本 `4.0-quan` / `4.0-xi` / `4.0-yuan`）；
> 发布资产为 `ContextPocket-4.0-Xi` / `-Quan` / `-Yuan`，**不在 npm registry 分发**。WorkBuddy 插件包单独作为 `4.0-yuan-wb`（基于 Yuan），不含在 4.0 核心内。
> 4.0 在 `v2` 口袋格式不变的前提下，把图 schema 定为 `node-graph/v5` / `workspace-graph/v6` / `canonicalization/v3`（`v4 + v2` 冻结为只读 profile，旧回执仍可验证），
> 落地 Context Compiler、Continuity Kernel、Concurrency Fabric（§9.6）、Evidence Fabric 与 Exchange Fabric 五个平面，以及默认签名、`ledger-bundle/v1` 离线验证与 Hai 角色门禁地基（详见 [CONTEXT-FABRIC.md](CONTEXT-FABRIC.md)）。
> 本文回答一个问题：**这套东西的结构是什么**——图里有什么、图怎么算出来、存在哪、怎么证明、
> 三个版本怎么共用一套内核。规则细节引用各专项文档，本文只做串联与索引，不重复抄表。
>
> 事实以代码与 `docs/GRAPH-SCHEMAS.md`、`docs/CANONICALIZATION.md`、`docs/GRAPH-VERIFICATION.md` 为准；
> 写「14 个节点类型」时，读者应能在 `shared/graph-primitives.js` 一眼找到。

---

## 文档地图（30 秒导航）

| 你想了解 | 读哪份 |
|---|---|
| 产品是什么、有哪些命令、怎么上手 | `README.md` / `README.zh-CN.md` |
| 整套结构：图、存储、证明、内核（本文） | `docs/ARCHITECTURE.md` |
| 口袋 Markdown 文件格式 v2（T-block、WHEN、CP-EVENT） | `docs/format-spec.md` |
| 规范化字节规则、黄金向量、CAS 键与 Merkle 派生 | `docs/CANONICALIZATION.md` |
| 工作区图 v6 两层口径与逐条边映射 | `docs/GRAPH-SCHEMAS.md` |
| 缓存三级验证、`graphRoot` 覆盖范围、读写路径 | `docs/GRAPH-VERIFICATION.md` |
| `pack`、快照、Context Contract、回执、语义 provider | `docs/CONTEXT-RUNTIME.md` |
| 版本列车、3.8 七目标、性能与测试门禁 | `docs/ROADMAP.md` |
| 3.8 每个决策的来由、代价与实测 | `docs/DECISIONS-3.8.md` |
| 性能基准数字 | `docs/BENCH.md` |
| 历史过程记录（诊断、双跑、交接提示词） | `docs/PROFILE-3.8.md`、`docs/PROFILE-3.8-BLOCK-LOCALITY.md`、`docs/WORKSPACE-GRAPH-DUALRUN.md`、`docs/dev-notes/` |

`docs/README.md` 是同一份索引的精简入口。`docs/ROADMAP-2.0.md` 与 `docs/dev-notes/changelog-archive.md`
是历史归档，不再代表现状。

---

## 1. 这套东西是什么

三句话：

1. ContextPocket 把 AI 编码会话中有价值的记忆写成项目本地 `ContextPocket/` 目录下的**普通 Markdown**
   （口袋格式 `format: v2`）。Markdown 是唯一真相源，无数据库、无二进制索引、无云端。
2. 搜索索引、legacy links 图、`node-graph/v5` 断言图、`assets/graph/` 分段存储与 `.ctxpack.md` 回执
   都是**派生层**：可删除、可从 Markdown 重建，重建结果字节一致。
3. **quan（泉，仓库根）** 是图内核主线；**yuan（渊，`lang/`）** 在其上加多口袋工作区与 repo map；
   **xi（溪，`lite/`）** 是零缓存的独立精简实现；**hai（海）** 只有设计线，没有可安装实现。

四层结构（谁派生谁、谁可以删、谁不能手改）：

```mermaid
flowchart TD
  MD["① 真相源：ContextPocket/*.md（format v2，只追加/审批写入）"]
  IDX["② 检索索引：BM25 索引 + legacy links 图（links-core，可删可重建）"]
  GRAPH["③ 断言图：node-graph/v5（15 类节点 / 14 类边，纯投影，不可手改）"]
  STORE["④ 存储与证明：assets/graph/ 七文件 + graphRoot + 回执（派生缓存）"]
  MD --> IDX --> GRAPH --> STORE
```

- **① 真相源**：`ContextPocket/` 下的 Markdown。`log.md` 只追加；其余视图文件由命令生成或经 ChangeSet 审批写入。
- **② 检索索引**：BM25 搜索索引与 legacy links 关系图，服务 `search` / `why` / `recall`，删掉重建即可。
- **③ 断言图**：`node-graph/v5` 类型化投影，带证据强度、作用域、时间轴与来源；它是计算结果，不是手工数据。
- **④ 存储与证明**：`assets/graph/` 分段缓存（CAS + CRC + Merkle 根）与回执；缓存可删，`lib/`、`lang/lib/`
  里的同步副本是生成产物，同样不许手改。

---

## 2. 目录与模块地图

| 目录 / 文件 | 职责 | 同步关系 | 能不能手改 |
|---|---|---|---|
| `shared/` | 单一真相源：规范化、节点图、图存储、快照、契约、links、回执、策略、变更集与并发合并等 80 个清单文件 | `scripts/sync-core.js` 同步到 `lib/`（quan）与 `lang/lib/`（yuan）；`event-id.js`、`files.js` 另进 `lite/lib/` | **只改这里**；改后必须跑同步脚本 |
| `lib/` | quan 运行时副本（`shared/` 同步产物） | 由 `sync-core.js` 生成 | 不手改（漂移会被 `tests/shared.js` 与同步门禁抓到） |
| `lang/lib/` | yuan 运行时：共享副本 + yuan 独有模块 | 共享部分由 `sync-core.js` 生成；`sync-yuan-quan.js` 另锁 10 个 Quan 运行时模块、`help.js`→`quan-help.js`、`modes.js`→`quan-modes.js`、入口与模板 | 共享部分不手改；yuan 独有 22 个文件可在 yuan 线改 |
| `lite/` | xi 独立精简实现：自有 `lite/lib/links.js` 等派生，不参与主体同步 | 仅 `event-id.js`、`files.js` 两个小模块随 manifest 同步 | 可独立演进，但图形状被 `lite/tests/compat.js` 锁死 |
| `bin/context-pocket.js` | quan 入口（41 命令 / 41 工具，`lite/tests/metrics.js` 锁基线） | `sync-yuan-quan.js` 复制为 `lang/bin/quan-pocket.js` | 入口改动走同步脚本 |
| `lang/bin/context-pocket-yuan.js` | yuan 入口（15 命令 / 55 MCP 工具） | yuan 自有 | 可改 |
| `lite/bin/context-pocket-lite.js` | xi 入口（11 命令 / 11 工具） | xi 自有 | 可改 |
| `scripts/` | 门禁与工具：`sync-core.js`、`sync-yuan-quan.js`、`dualrun-workspace.js`、`release.js`、`bench-graph.js`、`bench-workspace.js`、`verify-format.js`、`pre-commit` | 随包发布（`package.json.files` 白名单） | 可改，属工具代码 |
| `tests/` | 主套件，入口 `tests/run.js`（76 个套件段、76 个套件文件）；3.9 手工基准 `profile-fastlane.js` / `profile-retrieval.js` / `profile-real-project.js` 不进 `npm test`；`node tests/run.js lang` 跑 yuan 套件 | 不随包发布 | 可改 |
| `lite/tests/` | xi 套件：`run.js`、`compat.js`、`metrics.js`、`zero-write.js`、`core.js`、`harness.js` | 不随包发布 | 可改 |
| `templates/` | quan 的 10 个核心口袋文件模板 | `sync-yuan-quan.js` 同步到 `lang/templates/` | 改模板后跑同步 |
| `lang/templates/`、`lite/templates/` | yuan（10 个）、xi（5 个）口袋模板 | 生成产物 / xi 自有 | 见上 |
| `docs/` | 设计规范、决策记录、过程文档（见 §13） | 部分随包发布（`package.json.files` 白名单） | 文档改动不影响代码门禁 |
| `hai/` | 团队版设计线：仅 `edition.json`、`package.json`、`README.md` | 无入口、无实现 | 设计稿 |
| `assets/`（仓库根） | 仓库自身品牌资源（logo、favicon） | 与运行时无关 | 与口袋缓存区分 |

> 注意区分两个 `assets/`：仓库根 `assets/` 是项目品牌资源；**运行时图缓存**在每个口袋的
> `ContextPocket/assets/graph/`（见 §7）。

关键模块体量（2026-12-20 实测行数，写「这张图有多大」时用真实数字）：

```text
shared/graph-primitives.js  1082 行   规范化 + 字段表 + Merkle + 有界 BFS
shared/node-graph.js         936 行   legacy 图 → node-graph/v5 投影
shared/graph-store.js       1821 行   分段存储 / CAS / CRC / 增量 / 深校验
shared/graph-receipt.js      361 行   回执 v2 升级与离线验证（含冻结 profile 分派）
shared/memory-snapshot.js    276 行   快照：Git + 源哈希 + memoryDigest
shared/context-contract.js   847 行   预算 / 硬约束 / GO-ASK-STOP
shared/graph-query.js       1319 行   Query IR 六阶段 + 八命名查询
shared/graph-retrieval.js    483 行   locator / filters 快档（方案 A）
shared/context-capsule.js    797 行   Capsule 生成 / 展开 / 双预算
shared/file-relations.js     453 行   relation-source/v1 校验与确定性派生
shared/distill-candidate.js  605 行   distill-candidate/v1 候选 / ChangeSet 提案 / 回滚
shared/links-core.js         708 行   legacy links 图（检索与回放）
shared/actor.js              323 行   actor/v1 身份与 Ed25519 签名
shared/agent-cap.js          804 行   agent-cap/v1 能力令牌、委托衰减与撤销账本
shared/agent-journal.js      573 行   journal-event/v1 写者分片与事件身份
shared/merge-kernel.js      1063 行   memory-op/v1 半格合并内核与证明重放
shared/merge-ledger.js       224 行   merge-ledger/v1 审批哈希链
shared/conflict-node.js      371 行   conflict-node/v5 物化与生命周期
shared/agent-merge.js       1297 行   agent dispatch / append / result / merge / audit / 读一致性
lang/lib/workspace-graph.js 1534 行   工作区图 v6（规范层 + 注记层）
lang/lib/graph-query.js     1319 行   show / path / impact / timeline / diff / lint（与 shared 同步）
lang/lib/relation-source.js  289 行   工作区显式关系源（knowledge/relations.md 固定块）
lang/lib/relation-ledger.js  523 行   relation-ledger/v1 稳定端点 / Pin Policy / 生命周期
lang/lib/workspace-relations.js 479 行 关系预览 / 审批写入 / rebind 服务（CLI 与 MCP 共用）
lang/lib/workspace-retrieval.js 613 行 workspace-retrieval/v1 路由、显式扇出与分口袋预算
lite/lib/links.js            971 行   xi 的独立派生
```

---

## 3. 真相源：口袋文件格式 v2 与 10 个核心文件

口袋是项目本地 `ContextPocket/` 下的纯 UTF-8 Markdown，无数据库、无二进制索引。格式规范见
`docs/format-spec.md`（T 编号硬规则、WHEN 五种形状、SESSION 重建、CP-EVENT 稳定身份、Attachments、
知识层与兼容性）。核心文件清单以 `shared/constants.js` 的 `CORE_FILES` 为准，共 10 个：

| 文件 | 作用 |
|---|---|
| `readme.md` | 口袋说明与 `format: v2` 声明；第三方实现据此识别格式版本 |
| `index.md` | 口袋索引：各文件条目、T 编号范围、资产目录，bootstrap 生成 |
| `log.md` | **事件日志主文件**。T-block 只追加、正文逐字不改；`T<n>-fix` 更正块指向被更正轮次 |
| `state.md` | 当前状态、下一步、运行命令、环境与已知坑 |
| `requirements.md` | 需求条目 R1–R<m>，状态 open / done / cancelled / ❓ |
| `decisions.md` | 架构决策 ADR |
| `preferences.md` | 偏好条目（工作区图注记层 `pref` 节点的来源） |
| `absolute.md` | 红线与不可违背规则；Context Contract 硬约束车道的来源之一 |
| `code-map.md` | 代码地图：文件 / 模块的人工记录 |
| `config.md` | 可选配置（`project_type`、`mode`、`archive_at`、`language`、`gitignore` 等）；缺省走 `DEFAULT_CONFIG` |

按需文件（`ON_DEMAND_FILES`，用到才创建）：

- `log-archive.md`：`log.md` 的只读归档，归档动作必须由人触发，不自动发生。
- `handoff.md`：可随时重新生成的接手卡片，**不是真值**；`generated-at` 落后于最新 T 时读侧拒绝交出「可据此开工」的段落。

可选层（缺省时完全不存在，工具不得自动创建）：

- 知识沉淀：quan 用单口袋 `knowledge.md`；yuan 用工作区根 `knowledge/index.md` + `knowledge/K-*.md`。
  知识笔记是内容与 Sources 的真相源，索引与图只是派生缓存。
- `policy.md`：声明式项目规则（`project-policy/v1` JSON 块，规则是数据不是代码），只有 `policy --init` 才创建。
- `assets/`：轮次附件（测试、工作流、符号、提交等显式声明）。

`format: v2` 是数据格式版本，与包版本（3.8）、SKILL 排版版本（v1）互不相干；抬包版本不等于抬数据格式版本。

---

## 4. 派生一：legacy links 图

legacy links 图是**检索用关系图**，实现于 `shared/links-core.js`（707 行）与 `shared/links.js`；
xi 有自己的独立实现 `lite/lib/links.js`（710 行），不共享代码。

- **为什么还留着**：`search` / `why` / `recall`、legacy `graph`（view）审计视图、`search --expand` 与
  `why --expand` 仍消费 links 图形态的节点 id；`memory-snapshot` 每次快照派生一次 links 图挂在快照上；
  它也是 `node-graph/v5` 投影的输入。
- **边的语义**：`modifies` / `mentions` / `references` / `decided-in` / `supersedes` / `last-changed` /
  `tagged` / `opened-in` / `completed-in` / `implements`，知识层另有 `derived-from` / `covers` /
  `supersedes` / `contradicts` / `duplicate-of`。每条边带 `source`、`tId`、`evidence`（强 / 弱）；
  弱证据 `mentions` 只表示「提到过」，不算改动，也不能作为交接依据。
- **什么时候被替换**：legacy `graph` 审计视图与 `search --expand` / `why --expand` 迁到 `node-graph/v5`
  需要一层 id 适配，按 `docs/GRAPH-VERIFICATION.md` §5.1 的记录留到 3.9。在此之前，links 图不是
  「第二套图数据库」，而是 v5 的输入层与旧命令的兼容层。

---

## 5. 派生二：node-graph/v5

实现：`shared/node-graph.js`（936 行）；枚举与规范化原语在 `shared/graph-primitives.js`（1082 行）。
schema 常量 `GRAPH_SCHEMA = 'node-graph/v5'`，规范化版本 `canonicalization/v3`；`node-graph/v4` +
`canonicalization/v2` 冻结为只读 profile（旧回执按 `(graphSchema, canonicalization)` 查表验证，不重算、不迁移）。

### 5.1 节点类型与 id 规则

**15 个节点类型**（`NODE_TYPES`）：

```text
Event  Claim  Evidence  File  Contract  Constraint  Decision
Commit  Test  Workflow  Symbol  Hypothesis  Impact  Rule  Conflict
```

普通口袋实际只产出前 4 类（Event / Claim / Evidence / File）；后 11 类由专门路径产出：
Contract 来自契约编译，Rule 来自 `policy.md`，Commit / Test / Workflow / Symbol 来自轮次 Attachments
的显式声明，Hypothesis / Impact 只存在于 `scenario` 与 `impact --explain` 的 overlay 中，Conflict 由合并内核
物化（`conflict:<id>`，见 §9.6 与 `docs/contracts/conflict-node.v5.md`）。

id 规则（`shared/node-graph.js` 与 `docs/GRAPH-SCHEMAS.md` §2）：

| 节点 | id 形态 |
|---|---|
| 轮次 T | `event:T1` |
| ADR | `event:adr:ADR-1` |
| 需求 R | `event:req:R1` |
| 更正块 | `event:T1-fix` |
| 断言 Claim | `claim:<内容哈希>` |
| 源文档证据 | `evidence:file:log.md` |
| Git 快照证据 | `evidence:git:<hash>` |
| 仓库文件 | `file:src/a.js`（同形 id） |

**Claim 的 id 是内容哈希**：断言文本一改 id 就变。因此**跨口袋引用只允许指向 Event 或 File，
不允许指向 Claim**；`readWorkspaceGraph` 有目标类型校验，`tests/lang.js` 有夹具。

### 5.2 字段表与缺省值

节点 14 个字段（`NODE_FIELDS`）：

```text
id  type  contentHash  source  recordedAt  occurredAt  validFrom  validTo
scope  status  evidenceStrength  provenance  legacyId  label
```

边 13 个字段（`EDGE_FIELDS`）：

```text
from  to  type  source  evidenceStrength  scope  recordedAt
occurredAt  span  basis  validFrom  validTo  provenance
```

缺省值在 `shared/graph-primitives.js` 的 `NODE_FIELD_SPEC` / `EDGE_FIELD_SPEC` 中显式写出（`null` 也写，
不省略键）：`contentHash` / `label` 默认 `''`；`source` / 各时间字段 / `provenance` / `legacyId` /
`basis` 默认 `null`；`scope` 默认 `'pocket'`；边 `span` 默认 `'intra'`；`status` 默认 `'active'`；
`evidenceStrength` 默认 `'strong'`。`id` / `type`（节点）与 `from` / `to` / `type`（边）必填，缺失即
`E_CANON_REQUIRED`。

**未知字段直接报错**（`E_CANON_UNKNOWN_FIELD`），不静默丢弃。丢掉未知字段会让两份不同的记录算出同一个
身份字节——那正是身份函数最不能犯的错。枚举取值：16 个 `status`（`active` / `ended` / `corrected` /
`superseded` / `uncertain` / `draft` / `stale` / `declared` / `unverified` / `unresolved` / `blocked` /
`hypothetical` / `retracted` / `open` / `resolved` / `dismissed`），5 档证据强度
（`unknown` / `inferred` / `weak` / `strong` / `verified`，格序 `unknown < inferred < weak < strong < verified`，
`unknown` 永不支撑 GO）。

### 5.3 边类型与映射表（含被丢弃的边及原因）

**14 个边类型**（`EDGE_TYPES`）：

```text
affects  depends-on  supports  refutes  verifies  violates
supersedes  corrects  implements  assumed-in  declared  hypothetical  predicts  conflicts-with
```

legacy links 边到 v5 的映射（`EDGE_MAP`，`shared/node-graph.js`）：

| legacy 边 | v5 边 | 说明 |
|---|---|---|
| `modifies` / `mentions` / `implements` / `covers` / `last-changed` | `affects` | 语义确定的「影响」关系 |
| `decided-in` | `depends-on` | ADR 在某轮被决定；该轮代码变了，决策需要重审 |
| `supersedes` | `supersedes` | 取代关系保留 |
| `contradicts` | `refutes` | 矛盾关系 |
| `derived-from` | `supports` | **方向翻转**：legacy 是「笔记 → 来源」，v5 表达为「来源 --supports--> 笔记」 |
| `references` | 仅 `via=corrects` 或 `via=fix` 时投影为 `corrects` | 普通引用是结构关系，不投影 |

以下 legacy 边在单口袋 v5 投影中**一律不投影**，计入 `unmapped` 计数，不硬套语义：

```text
tagged  updated-in  x-ref  opened-in  completed-in  duplicate-of
```

原因：它们是检索用结构关系（「曾在某轮被打开」「标签挂在轮次上」），说成「支持某条结论」会污染断言身份。
其中 `tagged` / `updated-in` / `x-ref` / `derived-from` 在 **yuan 工作区图 v6 的注记层**里由工作区投影
重新表达（见 §8），不是被永久丢弃。

### 5.4 双时间轴：recordedAt / occurredAt / validFrom / validTo

- `recordedAt`：**记录时间**，v4/v5 中保留轮次序号语义（T-id），回答「系统在哪一轮知道这件事」，决定因果顺序。
- `occurredAt`：**发生时间**，epoch day（`floor(UTC 毫秒 / 86400000)`），来自轮次 WHEN 日期或带时区的
  CP-EVENT `at`；回答「事件实际发生在哪一天」。
- `validFrom` / `validTo`：**有效期**，回答「这条事实在项目世界里何时有效」；`supersedes` 与显式更正会在
  替代发生的轮次关闭旧记录的 `validTo`。有效期与「记录时间」是两回事，不能混用。
- 时间字段只接受 `null`、整数（单位由 schema 声明，规范化不重新解释）或日期形字符串（`YYYY-MM-DD` 或带时区
  ISO-8601，转 epoch day）；其他字符串报 `E_CANON_TIME`。**不从文件 mtime 推断任何时间**。

### 5.5 投影不改旧图：legacyId 与兼容边界

每个 v5 节点保留 `legacyId`：Event 指向 `T<n>` / `adr:ADR-<n>` / `req:R<n>`，File 与 legacy 同形
（`legacyId: null`），Claim 无 legacyId（它的身份就是内容哈希）。投影是纯派生，**不改写旧图**：

- `recall` / `why` / `graph` 的旧 id 行为不变；
- 工作区消费者按 `rawId` / `legacyId` 建别名表解析 id，图里有哪种形态就用哪种，解析不到退回 legacy 形态，
  绝不猜指到别的节点（`docs/GRAPH-SCHEMAS.md` §5）；
- 旧整数版本缓存（工作区图 v3 及以前）因缓存串版本不符被识别并原地重建。

---

## 6. 身份与规范化：字节规则、contentHash、graphRoot、Merkle 证明

规范化规范件是 `docs/CANONICALIZATION.md`，实现是 `shared/graph-primitives.js`（纯函数：不读盘、不写盘、
不用时钟、不依赖 locale 与环境变量）。要点：

- **值编码**：7 个类型标签（`null` / `false` / `true` / 整数 / 字符串 / 数组 / 对象），结构分隔符固定 `0x1f`；
  字符串先做 Unicode NFC 再编码 UTF-8，不做大小写折叠；对象键按 UTF-16 码元升序（语言无关，不用 `localeCompare`）；
  整数十进制、无前导零、不用科学计数法；浮点、`NaN` / `Infinity`、`undefined`、循环引用一律报错。
- **节点 / 边投影**：进入通用编码前先投影成固定 14 / 13 字段形状，缺省值显式写出，未知字段报错。
- **派生标识**（域分离前缀 `0x00` / `0x01` / `0x02`）：
  - 节点 CAS 键：`sha256(0x00 ‖ canonicalNodeBytes(node))`；
  - 出边摘要：`sha256(0x02 ‖ canonicalEdgeBytes(edge))`；
  - 节点叶哈希：`sha256(0x00 ‖ canonicalNodeBytes(node) ‖ 出边摘要列表)`，出边按 `(to, type, digest)` 升序；
  - Merkle 内部节点：`sha256(0x01 ‖ left ‖ right)`；空树根为 `sha256(0x00)`；
  - `graphRoot`：`"sha256:" + hex(root)`。
- **证明**：`inclusionProof` 给出 O(log n) 兄弟路径，`verifyProof(proof, root)` 只依赖 root、proof 与 nodeId，
  不需要图、口袋或时钟，可离线重放；另有 `exclusionProof`（用排序叶表中夹住目标的两片相邻叶证明「不存在」）。
- **contentHash**：`shared/node-graph.js` 的 `contentHashOf` 只对 `type` / `label` / `status` / `scope`
  的稳定 JSON 取哈希，是「这段文字是不是同一段」的辅助身份字段，与 CAS 键（含全部规范化字段）不同。
- **跨机器一致**：`tests/canonicalization.js` 用冻结黄金向量
  （`tests/fixtures/canonicalization/golden-vectors.json`）逐字节锁死；Node.js 14+ 即可运行。
- **版本纪律**：当前规范化版本 `canonicalization/v3`、图 schema `node-graph/v5`；冻结 profile 按
  `(graphSchema, canonicalization)` 查表（`node-graph/v4 + canonicalization/v2`、`node-graph/v5 + canonicalization/v3`），
  交叉组合拒绝；比较 `graphRoot` 之前必须先比规范化版本——同一 `snapshotId` 下不同规范化版本算出的字节不可比。

---

## 7. 存储：assets/graph/ 的七个文件、CAS、CRC、三级验证、增量与 deps.json

存储实现：`shared/graph-store.js`（1820 行），schema `graph-store/v1`、依赖表 `deps/v2`。
位置：**每个口袋内** `ContextPocket/assets/graph/`（不进 Markdown 记忆）。

### 7.1 七个文件

| 文件 | 内容 |
|---|---|
| `strings.bin` | 字符串驻留表（stringId → 字节），节点字段存 stringId |
| `nodes.bin` | 节点记录（规范化字节 + 有序出边摘要列表），按 CAS 键去重 |
| `edges.bin` | 边记录 |
| `adjacency.bin` | 邻接表，只存下标（出 / 入邻接同构） |
| `leaves.bin` | 叶哈希表（节点 → 叶哈希） |
| `deps.json` | 依赖表：源文件 → 产出的节点 / 边，以及 nodeToSources 反查 |
| `manifest.json` | 每段 CRC32、节点 / 边 / 叶计数、`danglingEdges`、`graphRoot`、`leafCount`、schema 与规范化版本 |

节点走 CAS：键 = `sha256(0x00 ‖ 规范化节点字节)`，同内容只存一份；邻接只存下标。
`graph rebuild` 双写：旧审计视图 `assets/graph.jsonl`（legacy links 形态）与新 `assets/graph/`（manifest + 六段）；
同一快照删掉重建逐字节一致。

### 7.2 三级验证（规范件：`docs/GRAPH-VERIFICATION.md`）

| 级别 | 谁做的 | 证明了什么 | 没证明什么 |
|---|---|---|---|
| `constructed` | `buildState` / `updateState` | 叶哈希由本次派生的节点与边算出，根按构造成立 | 源本身对不对（那是 Markdown 的事） |
| `segment-crc+root` | `deserializeState`（读路径） | 段字节未被翻转（CRC32）、长度与 manifest 一致、结构可解析、依赖表自洽、叶表算出的根 == `manifest.graphRoot` | 节点内容与叶表的对应关系（成对篡改 nodes.bin + CRC 可穿过） |
| `deep` | `verifyDeep()` / 写缓存前 | 每个节点的叶哈希从节点与边重算并逐条比对，再重算整棵树根 | 缓存之外的东西（源、投影规则正确性） |

读路径在 manifest 缺失 / 版本不符（`E_CACHE_MISSING` / `E_CACHE_VERSION`）、段截断（`E_CACHE_TRUNCATED`）、
CRC 不符或解码越界（`E_CACHE_CORRUPT`）、计数不符、依赖表不自洽、根不符时指名到 segment 拒绝。
**写路径是闸门**：从磁盘读出的状态 `verified=false`，`serializeState()` 写回前必须过 `verifyDeep()`，
否则抛 `E_CACHE_INCONSISTENT`；增量更新继承上一版的 `verified`。`graph verify --deep` 先 `verifyDeep`
逐叶复算，再把 `manifest.graphRoot` 与一次现场派生的根比对，补齐「段和 manifest 一起被改」的一档。

### 7.3 增量与 deps.json

- `deps.json` 记录源文件 → 节点 / 边，按**源文件内容哈希**判断失效（不是 mtime + size）；
  内容变了但 size 与 mtime 没变也会失效重建。
- 派生要求源局部性：`derive(sources, [a]) ∪ derive(sources, [b])` 必须等于 `derive(sources, [a, b])`，
  跨源边归属到产出它的那一个源；属性测试锁死这一点。
- 实测（1k 夹具，v4 重跑，见 `docs/ROADMAP.md` §13.1 与 `docs/BENCH.md`）：单块增量约 **2.98 ms**
  （冷重建 74.79 ms 的 4.0%），增量与全量重建的 `graphRoot` 逐字节相同；块局部性实测失效面 1–5 个派生节点
  （中位 2，见 `docs/PROFILE-3.8-BLOCK-LOCALITY.md`）。
- 新鲜度栅栏同时看 Markdown 源哈希与 Git `changedFilesHash`；读路径只跑一次 `git status`，不跑完整快照。
  fresh 直接读 store；missing 现场派生但**不写盘**（建缓存由 `graph rebuild` 显式决定）；stale / corrupt 原地重建并写回。

---

## 8. 工作区图 workspace-graph/v6（yuan）

实现：`lang/lib/workspace-graph.js`（1534 行），缓存文件为工作区目录下的 `.contextpocket/workspace-graph.json`。
规范件：`docs/GRAPH-SCHEMAS.md`；决策来由：`docs/DECISIONS-3.8.md` §17。v6 消费单口袋 `node-graph/v5`
投影，规范层追加 `Conflict` 节点与 `conflicts-with` 边；`workspace-graph/v5` 旧缓存识别后整份重建。

### 8.1 并集规则

工作区图是**各口袋 v5 图的并集**：节点 id 加口袋前缀（`api:event:T1`、`api:file:src/a.js`），
不写任何口袋文件，也不改 format v2。

### 8.2 两层结构

每个节点与每条边都带 `layer: "canonical" | "annotation"`：

| 层 | 内容 | 进规范字节 | 参与 `graphRoot` | 归属 |
|---|---|---|---|---|
| **规范层** | `Event` / `Claim` / `Evidence` / `File` / `Conflict`；边 `affects` / `supports` / `corrects` / `conflicts-with` 等 | 是 | 是 | 内核（与单口袋图同一套投影） |
| **注记层** | `tag` / `pref` / `K` 节点；`tagged` / `updated-in` / `x-ref` / `derived-from` 边；6 种派生边 | 否 | 否 | Yuan 独有检索与聚合结构，不是断言 |

**为什么分两层**：图词汇表的 `NODE_TYPES` / `EDGE_TYPES` 对 `tag`、`pref`、`K` 与 `tagged`、`updated-in`、
`x-ref`、`derived-from`、`duplicate-*`、`shared-file`、`same-tag`、`temporal-near` 等 11 个类型没有落点，
硬塞进图等于给图身份加一批「不是断言的东西」（`DECISIONS-3.8.md` §4.2 决策 1、2）。

**代价必须如实写**：注记层**不进规范字节、不参与 `graphRoot`，因此不可证明**。工作区图的 `graphRoot`
只覆盖规范层（`docs/GRAPH-VERIFICATION.md` §5.2）。但注记层**不可删**：`same-tag` 与 `temporal-near`
完全依赖它，删掉 tag 节点会静默少边。

### 8.3 规范层逐条映射（均有测试证人）

- `T` 轮次 → `Event`（`legacyId = "T<n>"`）；`ADR` → `Event` + `Claim`；`R` 需求 → `Event` + `Claim`；
  `T<n>-fix` 更正 → `Event` + `corrects` 边；`file` → `File`（同形 id，`legacyId = null`）；
  每个源文档 → 一个 `Evidence` 节点。
- 规范层 38 个节点 / 14 条边与「每口袋独立投影」逐条相同（id 完全相等），没有容忍区。
- 工作区节点额外保留 `date`（`YYYY-MM-DD`，从轮次 WHEN 解析），只用于显示、`--as-of` 切片与时间近邻。

### 8.4 注记层与派生边

- `tag`：来自 `Event.provenance.tags`（不二次解析 `log.md`），节点 `pocket:tag:<name>`；
- `pref`：来自 `parser.parsePreferences`，`updated-in` 指向 `pocket:event:T<n>`；偏好不映射到 `Rule`
  （偏好没有证据强度）；
- `K`：来自 `knowledge/index.md`，id 保持 `kb:<id>`，`derived-from` 源端解析成 `pocket:event:T<n>`。
- 派生边在 `--expand --graph-edges` 时计算，**4 组 6 型**：duplicate 组（`duplicate-adr` / `duplicate-req` /
  `duplicate-pref`）、`shared-file`、`same-tag`、`temporal-near`；完全依赖注记层。
- 派生边上限（确定性顺序截断并报告）：`MAX_GROUP = 5`、`MAX_NEAR_PER_KEY = 20`、`MAX_NEAR_PAIRS = 400`、
  `MAX_DERIVED_EDGES = 2000`。
- 层边界双向锁：规范层出现任何注记类型即失败；注记层出现规范类型同样算待查。

### 8.5 缓存栅栏与跨口袋引用

- 缓存栅栏 = 每个口袋源文件的**内容哈希**（`pocketSignature`，缺文件记 `missing`）+ 知识库签名；
  内容变了但 size 与 mtime 没变也会重建。
- 跨口袋显式边 `x-ref` 的目标只允许 `Event` / `File`；指向 `Claim` 的缓存被拒并**整份作废重建**，不做局部修补。
- 双跑门禁：`node scripts/dualrun-workspace.js --strict` 把工作区图与每口袋独立投影逐条对照，
  层边界也计入待查，有待查或规范化失败即退 1。

---

## 9. 上下文编译：快照 → 预算 → 硬约束 → GO/ASK/STOP → 回执

规范件：`docs/CONTEXT-RUNTIME.md`；实现：`shared/memory-snapshot.js`（275 行）、
`shared/context-contract.js`（845 行）、`shared/graph-receipt.js`（355 行）。

1. **快照（snapshot）**：`createSnapshot(pocketDir)` 一次采集——Git 工作树（HEAD、branch、dirty、
   changedFiles、`changedFilesHash`、`--shortstat`）、口袋根所有 Markdown 的规范化 SHA-256（去 BOM、
   CRLF→LF）与按 `(path, hash)` 排序的 `memoryDigest`、投影版本（`memory-ir/2`、`node-graph/v5`、
   `context-contract/v1`、`temporal/v1`、`projection-kernel/v1`），并只编译一次 Memory IR 与 links 图挂在快照上。
   快照只读：不刷新搜索索引、不写图缓存，不是第二真相源。
2. **预算（budget）**：`pack` / `preflight` 在同一快照上编译上下文；默认字符预算 `DEFAULT_MAX_CHARS = 6000`，
   硬约束车道默认占 40%（`DEFAULT_HARD_RATIO`），待确认车道 20%（`DEFAULT_ASK_RATIO`），背景上下文用剩余预算。
3. **硬约束（hard constraint）**：`absolute.md` 红线、`[veto]`、未解决的 `[failure]`、阻塞冲突、
   阻塞性质量发现。硬约束优先占预算，**绝不被背景上下文挤掉**；放不下就是 STOP，原因码
   `HARD_CONSTRAINT_OVER_BUDGET` / `HARD_CONSTRAINT_OMITTED`，`omittedConstraintIds` 列出全部被省略项，
   `included + omitted` 恒等于快照中的完整集合。
4. **GO / ASK / STOP**：判定优先级 STOP > ASK > GO，带稳定原因码（`STALE_SNAPSHOT`、`INVALID_RECEIPT`、
   `HARD_CONSTRAINT_OVER_BUDGET`、`HARD_CONSTRAINT_OMITTED`、`UNRESOLVED_CONFLICT`、`MISSING_EVIDENCE`、
   `STALE_EVIDENCE`、`QUALITY_BLOCKER`）；空记忆或只有弱证据永远不能 GO。待确认项（缺失证据、过期结论、
   显式 `[open-question]`）触发 ASK。
5. **回执（receipt）**：`pack --contract --out task.ctxpack.md` 写正文加 HTML 注释回执
   （块标记 `contextpocket-receipt/v1` 自 3.6 未变）。v2 回执由 `upgradeReceipt` 追加 `v: 2`、`kernel`、
   `canonicalization`、`graphRoot`、`leafCount`、`proofs`、`verification`：
   - `proofs` 取硬约束的 `eventId`，先按 id / `legacyId` 映射成图节点 id（`T4` → `event:T4`），去重、
     按码点序、截断到 8 条；解析不到就不建证明（不退化成语义为假的排除证明）；
   - `verification.level = 'constructed'`（图是本次进程派生的）；
   - `prevReceiptHash` 恒为 `null`——回执账本不存在，不造链。
6. **校验**：`contract verify` 重算正文哈希与当前身份——正文不符 `INVALID_RECEIPT`；memory digest 或 HEAD
   变化 `STALE_SNAPSHOT`；作用域内仓库文件哈希变化 `STALE_EVIDENCE`。回执证明完整性与漂移，**不证明记忆客观为真**，
   回执本身不做签名或身份系统（4.0 M3 的 actor / agent-cap 签名用于协作授权，不改变回执格式）。

契约模式只读：不刷新索引、不写图缓存，唯一写入是显式 `--out`。

### 9.1 Capsule：一次任务的有预算上下文（`context-capsule/v1`）

规范件：`docs/contracts/context-capsule.v1.md` + `docs/contracts/source-anchor.v1.md`；实现：
`shared/context-capsule.js`（791 行）。只有 `pack --capsule` / `capsule:true` 才走这条路，默认 `pack` 不变。

1. **七个区块、13 个顶层字段**：`hardConstraints` / `directEvidence` / `decisions` / `testsAndFiles` /
   `conflicts` / `gaps` / `omissions` + `schema` / `snapshot` / `query` / `budget` / `complete` / `planCounters`；
   多一个字段就是 `UNKNOWN_BLOCK`。
2. **锚点**：`source-anchor/v1` 的七个字段里 `pocket` / `file` / `sourceHash` 必填；`block` 只在形如
   `T42` / `T42-fix` 时填（`R1` / `ADR-1` 这类显示坐标不进 `block`），`eventId` 从 `parseLogAll` 反查且
   **只在同一文件内**认领（`absolute.md#T1` 不会贴 `log.md` 的 T1 身份）；`span` / `excerptHash` 要原始
   字节偏移，与规范化哈希是两套口径，第一版不填。锚不上的条目进 `omissions`，不编造哈希。
3. **双预算**：`budget:{model:'codepoint-v1', bytes, tokens}`，bytes 走 UTF-8 实际字节、tokens 走
   CJK=1 / 其余 4 字符的估算。硬约束先占且**永不裁剪**；其余按「证据与有效决策 > 冲突 > 测试与文件 >
   缺口」裁剪，被裁的逐条进 `omissions`（带 `reason`，可定位的还带 `anchor`）。
4. **`complete`**：只有 `omissions` 为空且没有 `gaps` 时才为 `true`；直接证据为空必须写明原因。
5. **失效与展开**：`expandCapsule` 先比 memory digest、`graphRoot` 与每个锚点的源哈希，任一不符抛
   `STALE_CAPSULE`；展开结果受同一双预算约束。派生数据失效后重建，不做增量修补。

### 9.2 沉淀候选与文件关系（3.9 M3）

规范件：`docs/contracts/distill-candidate.v1.md`、`docs/contracts/relation.v1.md` §6；实现：
`shared/distill-candidate.js`（604 行）与 `shared/file-relations.js`（452 行）。

1. **`distill-candidate/v1`**：13 字段封闭白名单；无合法来源只能 `draft`（`ACTIVE_WITHOUT_SOURCE`）。
   确定性触发信号：同一决策 / 坑点在 ≥2 个独立事件重复确认、ADR `Supersedes` 谱系、ADR 与决定它的
   T-block 来源链。候选只读，`--candidates` 不写任何文件。
2. **审批复用 ChangeSet**：`distill --candidates --propose [--candidate <n>]` 生成只针对
   `knowledge.md` 的 ChangeSet（`before` 为当前全文，`after` 追加 K 块并同步头部 `# Knowledge · K<n>`），
   写回必须走 `review --changeset <file> --apply --approve <id>`；回滚由 `distill --rollback` 生成
   反向 ChangeSet，同样走审批与哈希链账本。`knowledge.md` 不存在返回 `KNOWLEDGE_LAYER_MISSING`，
   **知识层默认不创建**。
3. **`relation-source/v1`**：10 字段白名单；7 类型（`documents/tests/configures/generated-from/
   depends-on/affects/owns`）× 4 basis（`explicit/structural/lexical/semantic`）。`lexical` / `semantic`
   永远只能 `proposed`（`BASIS_TOO_WEAK`）；`owns` 只接受 `explicit`，其余最低 `structural`
   （`BASIS_BELOW_MINIMUM`）。
4. **单口袋确定性派生**（`graph relations` / MCP `action=relations`）：Action 文件 → `affects`；
   `### Attachments` 的 `test:<path>` + 同轮 Action 文件 → `tests`（声明≠通过）；已知源文件的相对
   `require`/`import` → `depends-on`；同名测试/实现 → `tests` 但只 `lexical/proposed`。纯只读、
   同快照字节稳定；`documents/configures/generated-from/owns` 由 M4 工作区显式关系源承载（见 §9.3）。

### 9.3 工作区关系源、账本与 `workspace-retrieval/v1`（3.9 M4）

规范件：`docs/contracts/relation.v1.md` §7–§8、`docs/contracts/workspace-retrieval.v1.md`；实现：
`lang/lib/relation-source.js`（288 行）、`relation-ledger.js`（522 行）、`workspace-relations.js`（478 行）、
`workspace-retrieval.js`（612 行）。入口不新增命令名 / 工具名：CLI `workspace relations ...` 与
`workspace query <named-query>`；MCP `context_pocket_workspace` 的 `action: "relations"` / `"query"`。

1. **真相源 `knowledge/relations.md`（`relation-source/v1`）**：固定 `## REL-<n>` 块 + 唯一 json 围栏，
   10 字段白名单；解析按 `<n>` 数值升序，渲染确定性（2 空格缩进、LF、末尾换行）。只有用户显式批准
   （`--apply --approve`）才创建该文件；只读命令与 `ledger --apply` 都不创建 `knowledge/`。
   `supersedes` 指向旧块并把旧块置 `retracted`（历史永久保留），禁止原地改 `type` / `pinPolicy` 解释。
2. **派生账本 `.contextpocket/relation-ledger.json`（`relation-ledger/v1`）**：可删可重建的投影。
   `ledgerVersion = sha256(规范 JSON(entries))`，`sourceDigest` 是关系源字节 sha256（缺失为 `missing`）。
   删账本不丢关系；删关系源则事实消失，缓存里还有 entries 时必须告警 `RELATION_SOURCE_MISSING`。
3. **稳定端点**：`workspace init` / `workspace add` 分配 `ws_<16hex>` / `pkt_<16hex>` 并写入清单；
   路径只是可修改属性，移动目录不改 ID。旧清单缺 ID 时按名称确定性派生，下一次写清单时固化。
   账本 `stableEndpoints` 用 `{workspace, pocket, nodeId, legacyId, contentHash, trustDomain}` 表达，
   不依赖路径；`verify --deep` 报告重复 name / path / id。
4. **Pin Policy 与生命周期**：由关系类型推导 `pinPolicy`（`existence`：documents/depends-on/owns；
   `declaration`：tests/configures/generated-from；`snapshot`：affects；`content` 留待后续版本）。
   `evidenceStrength`：`explicit`/`structural` 强、`lexical`/`semantic` 弱且永远只能 `proposed`。
   端点缺失 → `stale(ENDPOINT_MISSING)`；`snapshot` 内容漂移 → `SNAPSHOT_CHANGED`；`declaration`
   证据锚点哈希漂移 → `DECLARATION_CHANGED`。**禁止 `stale → confirmed` 自动转换**：`confirm` 报
   `STALE_REQUIRES_REBIND`，只能显式 `rebind` 生成新块（`supersedes` 旧块并置 `retracted`）。
5. **`workspace-retrieval/v1`**：身份绑定排序后的各口袋 `graphRoot + sourceSnapshotHash +
   graph-retrieval/v1`、`annotationDigest`（`knowledge/` 签名，只检测注记缓存变化）与 `ledgerVersion`，
   `id = sha256(规范 JSON(身份对象))`。每个命中口袋直接调用 Quan `runNamedQuery`（含
   `graph-retrieval/v1` 快档与 `plan.fallback` 回退），`perPocket` 业务载荷与 Quan 同名查询逐字一致；
   顶层只增加 `pocket / trustDomain / workspaceNodeKey / perPocket / crossPocket`。
6. **路由、扇出与预算**：节点参数支持 `pocket:event:T1` / `pocket:T1` / `pocket:file:...`；未限定别名
   命中多个口袋报 `AMBIGUOUS_NODE` 并带候选，不自动选择。只沿 `confirmed + explicit` 的跨口袋关系
   扇出；弱依据 / `proposed` 进 `crossPocket.skippedWeak`，`stale` / `retracted` 进 `skippedInactive`，
   `structural` 不扇出。分口袋预算经 overrides 传给 Quan；每口袋 `omissions` 带 `pocket` 汇总到总
   `omissions`，工作区级合并 `limit` 截断标 `scope: "workspace"`；`gaps` 记录不可用口袋与扇出端点缺口，
   存在 `gaps` 时 `complete` 为 `false`。合并按 `workspaceNodeKey` 与边端点码点序，同快照字节稳定。
7. **测试**：`tests/workspace-relations.js`（只读不创建、写入审批、稳定 ID、Pin Policy 漂移、禁止自动
   重绑、账本可删、MCP 闸门）与 `tests/workspace-retrieval.js`（单口袋载荷与 Quan 逐字对齐、歧义路由、
   显式扇出与弱/失效标注、身份绑定、预算/遗漏/缺口、CLI ↔ MCP 同口径）。

### 9.4 3.9 M5：基准、真实项目与回滚验证

规范件：`docs/BENCH-3.9.md`（2026-12-17 实测）。本轮不新增命令 / 工具；执行器补上 `adjacency-range` 一跳邻接读取，并新增 `tests/` 下的手工基准脚本与 P0 确定性套件（不进 npm 包）：

1. **`tests/profile-fastlane.js`**（手工）：Xi 追加 / 精确读取 / 最近窗口快慢路径对照，输出耗时、解析块数、`parity`。实测 100 / 500 / 2000 KiB 日志追加稳定约 25 ms（全量 91 → 784 ms），精确读 1 块、窗口读 5 块，全部 `parity=OK`。
2. **`tests/profile-retrieval.js`**（手工，`--large` 跑 100 / 1k / 10k / 100k 节点、边数 10×）：定位命中读取量 10k → 100k 为 936 → 984 B（+5.1%），`wrong=0`；查询快档 vs 全量业务载荷全部逐字一致。一跳邻接 `adjacency-range` 已接入执行器（含 `path` BFS 的 out / in / both 邻接寻址，`tests/graph-retrieval.js` 第 8 条）：100k `evidence-for` 扫描 1 vs 100,000 节点、`ranges=1`、`retrievalBytes=1,028 B`（10k → 100k +2.8%）、单次 0.37 vs 173.20 ms；`filter-claim` 扫描 postings 10,032 vs 100,000、40,128 B、24.91 vs 43.03 ms（单次实测，不承诺普遍毫秒级）。
3. **`tests/profile-real-project.js`**（手工）：把真实项目复制到临时目录脱敏（只报命中次数）→ `bootstrap` → 真实日期记录写成 T-block + README 红线写成 🔒 → CLI 检查、八命名查询快档 vs 全量、`pack` / `--capsule` 字节、Yuan `workspace query` 与 Quan `perPocket` 逐字对照。`token-dashboard` 实测 26 节点 / 9 边 / 8 File，8/8 `OK`（6 个走 `exact-locator+adjacency-range`、`active-at` 走 filters、`orphans` 如实 full-scan），`perPocket` 一致；capsule 1,196 B 比 pack 644 B 大，不宣称省 Token。
4. **`tests/rollback.js`**（进主套件，2 条）：删 `assets/graph/retrieval/` 后 `graph active-at` 自动回退 `full-scan-reference`（`plan.fallback=true`、`fallbackReason=STALE_RETRIEVAL_INDEX`、`stats.retrievalBytes=0`），业务载荷与删前逐字相同，`verify` 仍 ok，`rebuild` 后目录逐字节复原；全新口袋直接 full-scan 且 `fallback=false`。
5. **MemoryBench / RelationBench**（进主套件）：`tests/memory-bench.js`（2 条）锁必需证据召回、禁止证据混入、锚点引用、预算 omissions 与 `STALE_CAPSULE`；`tests/relation-bench.js`（2 条）锁弱证据拒绝、漂移 / 路径改名 stale、撤回终态、禁止自动重绑、显式 rebind `supersedes`、账本确定性与信任域隔离。`tests/graph-retrieval.js` 新增 `adjacency.bin` CSR 越界 / 截断 / CRC 损坏拒绝用例。
6. **`tests/task-bench.js`**（手工，不进 `npm test`）：TaskBench 第三层，量真实任务的返工轮数 / 补充展开次数 / 完成结果；`CP_TASKBENCH_CMD` 接 stdin/stdout 模型适配器，未配置时只打印 SKIPPED、不产出成功率；`--self-test` 用 stub 验证判分、泄漏拒绝、重答与展开计数共 5 项通过。当前未接真实模型，故没有真实任务成功率。
7. **未测 / 保留**：TaskBench harness（`tests/task-bench.js`）已建立并通过 self-test，但未接真实模型、没有真实任务成功率；`tests-for-claim` / `orphans` / `path` 仍单口袋（3.9 设计）；Token 降幅 30% 实验目标未达成且按维护者决定不再阻塞 3.9。硬门禁与实验目标分见 `docs/BENCH-3.9.md` §6。

---

### 9.5 3.9.7（原 3.10 规划）：记忆演化与可解释任务推演

> 原 3.10 规划已整体折进 3.9 系列，随 3.9.7 交付，不再单独发 3.10；本节沿用原里程碑编号。

规格：`docs/PLAN-3.10.md`；契约：`docs/contracts/{memory-lifecycle,belief,scenario-overlay,capsule-diff,what-changed,task-outcome,maintenance-proposal,invariant-check}.v1.md` 与 `docs/INVARIANTS.md`。

- **核心模块（`shared/`，同步到 `lib/` 与 `lang/lib/`）**：`memory-lifecycle.js`（`memory-lifecycle/v1` 生命周期视图，七类漂移含 `relation-stale` 与 `capsule-evidence-revoked`，显式原因，不自动遗忘）、`belief.js`（`belief/v1` 证据传播）、`scenario-overlay.js`（六算子 `scenario-overlay/v1` 与 `compileCapsuleForOverlay`）、`capsule-diff.js`（`capsule-diff/v1` 与只读 `what-changed/v1`，自动识别 capsule / lifecycle / document 并保留 `unexplained`）、`dedupe.js`（`graph-dedupe/v1` 重复与冲突提案）、`task-outcome.js`（`task-outcome/v1`、`task-feedback/v1`、`maintenance-proposal/v1`，proposal 生成覆盖 `distill` / `add-relation` / `mark-stale` / `mark-conflict` / `supersede` / `adjust-capsule-policy` / `keep-open`，只提议不写盘）、`invariant-check.js`（`invariant-check/v1`、最小核与 `why-not/v1`）。
- **接线**：Quan CLI `graph belief|drift|dedupe|check|why-not|what-changed`、`graph drift --relations`、`scenario --mutate`、`memory-diagnostics --outcome`；MCP `context_pocket_graph` 六个新 action（含 `what-changed`）、`context_pocket_scenario` 的 overlay 参数、`context_pocket_memory_diagnostics` 的 outcome 参数；Yuan `audit --drift --conflicts`（喂入关系账本 `stale/retracted`）与 `scenario --workspace`（`workspace-overlay/v1` 支持每口袋不同变异与跨口袋关系模拟，输出 `realGraph` 哈希不变校验与 `relationEffects`，跨口袋不传播证据强度）。
- **契约与测试**：`tests/contracts.js` 追加 8 个白名单校验器与 `tests/fixtures/contracts/` 黄金样本；新增 7 个模块单测套件与 `tests/cli-mcp-310.js` 集成套件（CLI / MCP / Yuan）。
- **边界**：Task Outcome 只输出反馈与维护提案（`--propose` 转 ChangeSet 预览），不自动 apply；Overlay / 推演全程只读，不改 Markdown、图根或快照。

---

### 9.6 4.0 M3：并发协作与合并内核（Concurrency Fabric）

规范件：`docs/PLAN-4.0.md` M3、`docs/contracts/agent-cap.v1.md`、`agent-result.v1.md`、`merge-plan.v1.md`、
`merge-proof.v1.md`、`conflict-node.v5.md`；实现：`shared/actor.js`（323 行）、`agent-cap.js`（804 行）、
`agent-journal.js`（573 行）、`merge-kernel.js`（1063 行）、`merge-ledger.js`（224 行）、`conflict-node.js`（371 行）、
`agent-merge.js`（1297 行）。

1. **身份与授权**：`actor/v1` 用 Ed25519（域分离 `CP-ACTOR-V1\n`）区分 `human` 与 `agent` 指纹前缀；`agent-cap/v1`
   （域分离 `CP-CAP-V1\n`）根 cap 必须由人类签发，子 cap 只能衰减（读范围、写类型、分片唯一
   `inbox/agents/<agentId>.md`、caveat 只增不减），撤销走哈希链账本，执行点默认拒绝。
2. **写者分片与事件身份**：每个写者只追加自己的 `inbox/agents/<writerId>.md`；`journal-event/v1` 的
   `eventId = evt_ + sha256(canonicalJson({writerId, seq, ctx, base, op}))` 前 24 位，`ctx[writerId] = seq - 1`，
   `prevEventHash` 成链；同一 `(writerId, seq)` 不同 `eventId` 判 `writer-fork`；`recordedAt` 只用于显示、租约与报告。
3. **纯函数合并内核**：`memory-op/v1` 20 个 `kind` 按三组语义合并——单调分量集合并（半格）、非单调分量取因果
   极大值（MV-Register）、`retract` 墓碑 retract-wins；`unlink` 必须携带 `seenTags`。`merge-plan/v1` 以 Kahn
   拓扑序（零入度按 `eventId` 升序）排事件，守恒式 `input = applied + changesets + conflicts + rejects + pending`；
   `merge-proof/v1` 记录 `proofDigest`、严格升序 `eventIds` 与 `ruleTrace`，可离线重放验证。F2 要求同一批事件
   在任意交错顺序下 `planId` 与合并结果逐字节相同，且与墙钟无关。
4. **冲突物化与审批**：合并冲突物化为 `conflict-node/v5` 的 `Conflict` 节点（`conflict:` id）与 `conflicts-with`
   边，落盘 `.contextpocket/conflicts/<hash>.json`，状态 `open / resolved / dismissed / superseded` 只能经 ChangeSet
   流转；红线文件（`knowledge.md` / `decisions.md` / `absolute.md`）即使持 cap 也不能直接单调写，返回
   `REDLINE_WRITE_DENIED`。`merge-ledger/v1` 以哈希链记录每次 apply 的审批，`agent audit` 校验账本、cap 与冲突。
5. **读一致性 `consistency/v1`**：`agentMerge.inbox()` 支持 `committed`（默认，只读已合并事件）、`own-writes`
   （叠加读者自己的分片）、`causal`（在 own-writes 上取 `ctx` 前驱闭包）与 `bounded-stale(k)`（按 merge-state
   的批次记录回放到 `currentBatch - k`）；默认读不泄漏任何未合并内容。
6. **入口**：CLI `agent dispatch|context|append|result|merge|status|conflicts|audit` 与 `agent cap issue|revoke|list`；
   MCP `context_pocket_agent`（Yuan 同款）；`context_pocket_intent` 展示 cap / 租约，`context_pocket_review` 可加载
   合并计划里的 ChangeSet。`agent-result/v1` 结果信封只是提案：无锚点 claim 只能 `inferred`，`passed` 只能作
   `claimedResult`，`host-verified` 必须带 `verifiedBy: host:` 与 `hostRunId`。

---

## 10. 三个版本怎么共用一套内核

| 版本 | 入口 | 规模（测试锁定） | 内核关系 |
|---|---|---|---|
| **quan 泉** | `bin/context-pocket.js` | 10 个核心 Markdown 文件；41 命令 / 41 工具 | 图内核主线，`shared/` 为单一真相源 |
| **yuan 渊** | `lang/bin/context-pocket-yuan.js` | 15 命令 / 55 MCP 工具 | 完整 Quan 命令经 `pocket <name> <cmd>` 限定到口袋；加工作区、repo map、跨口袋 |
| **xi 溪** | `lite/bin/context-pocket-lite.js` | 5 个核心 Markdown 文件；11 命令 / 11 工具；零磁盘缓存 | 独立精简实现，不参与主体同步 |
| **hai 海** | 无 | 设计线，未实现 | `hai/` 仅 edition 与 README |

- **shared 同步**：`scripts/sync-core.js` 按 `shared/manifest.json`（80 个文件）把共享内核同步到 `lib/` 与
  `lang/lib/`；`event-id.js`、`files.js` 额外同步进 `lite/lib/`。`scripts/sync-yuan-quan.js` 锁 Quan 运行时
  模块、`help.js` / `modes.js`、入口与模板到 yuan。**不要手改 `lib/` 或 `lang/lib/` 里被同步的文件**；
  改了 `shared/` 要跑两个同步脚本。
- **yuan 独有面**：`lang/lib/` 中 34 个不由 `shared/` 同步的 yuan 自有文件（`workspace-graph`、`workspace`、
  `repomap`、`workspace-knowledge`、`workspace-relations`、`workspace-retrieval`、`relation-source`、
  `relation-ledger`、`quan-bridge`、`audit`、`capture`、`consolidate`、`context`、`decay`、`diagnostics`、
  `forget`、`memory-workspace`、`merge-workspace`、`recap`、`workspace-index`、`quan-help`、`quan-modes` 等），
  清单与理由见 `docs/ROADMAP.md` §1.1。
- **xi 独立 + compat 锁**：xi 有自己的 `lite/lib/links.js`（710 行），**不复用** `shared/` 图实现；
  `lite/tests/compat.js` 用同一份口袋跑 xi 与 quan 的 `parser` / `query` / `links` / `writer`，对派生结果做
  `deepStrictEqual`，锁「同一口袋上 Lite 图与主图逐字节相同」；`lite/tests/zero-write.js` 锁只读命令后口袋
  逐字节不变。xi 可独立发版，但不能单方面改变图形状。
- **数据兼容**：三个版本共用 `ContextPocket/` 目录与 format v2 口袋，切换版本不需要数据迁移。

---

## 11. 不变量（每条附「违反了会怎样」）

1. **Markdown 是唯一真相源。** 搜索索引、links 图、v5 图、`assets/graph/` 缓存、回执都可删可重建。
   违反：手改缓存会在下次重建时被覆盖，且无法解释来源。
2. **同一份输入 → 同一份字节。** 规范化是纯函数，键序用 UTF-16 码元 / 码点序，与 ICU、locale、主机名、
   绝对路径无关。违反：跨机器 `graphRoot` 不可比，增量与全量结果不一致。
3. **未知字段报错，不静默丢弃。** `E_CANON_UNKNOWN_FIELD` 直接失败。违反：两份不同记录算出同一个身份字节。
4. **派生边恒为 `weak`，不当证据。** 注记层派生边（duplicate / shared-file / same-tag / temporal-near）
   是检索聚合结构。违反：聚合关系被误当断言，影响分析给出虚假确定性。
5. **硬约束不许被预算挤掉。** 挤不下就 STOP 并列出全部被省略项，`included + omitted = 全集`。
   违反：契约模式静默截断红线，GO 判定失真。
6. **跨口袋引用只指向 Event / File。** `x-ref` 指向 Claim 的缓存整份作废重建。违反：Claim 内容哈希一变，
   跨口袋引用悬空且无法稳定解析。
7. **注记层不进 `graphRoot`，但不可删。** 它不进规范字节、不可证明；`same-tag` / `temporal-near` 依赖它。
   违反：把「改标签」与「改事实」在身份上混为一谈；或删除注记层导致静默少边。
8. **零新增运行时依赖。** `shared/` 与 `lite/` 只用 Node 内置模块（`crypto` / `fs` / `path` 等）。
   违反：破坏零依赖分发、离线可跑与供应链边界。
9. **投影不改旧图身份。** v5 节点保留 `legacyId`，`recall` / `why` / `graph` 旧 id 行为不变；`node-graph/v4` +
   `canonicalization/v2` 冻结为只读 profile，旧回执继续可验证。
   违反：3.6 及以前的引用、回执与脚本失效。
10. **不用 mtime 推断事实时间或缓存失效。** 时间来自显式 WHEN / CP-EVENT；失效栅栏用源内容哈希，
    mtime 只能作辅助且必须能被内容哈希替换。违反：内容变而 mtime / size 不变时返回旧图，或从文件时间编造事实日期。
11. **并发合并零丢失、守恒可重放。** 已确认事件必落在 `applied / changesets / conflicts / rejects / pending`
    之一，`input = applied + changesets + conflicts + rejects + pending`；同一事件集任意交错顺序得到同一 `planId`
    与同一结果，`merge-proof/v1` 可离线重放。违反：并发写者互相覆盖，或合并结果依赖调度顺序。
12. **未合并内容不泄漏。** 默认 `committed` 读只暴露已合并事件；`own-writes` / `causal` / `bounded-stale(k)`
    必须显式选择且各自语义可验证。违反：隔离中的子代理改动提前污染主记忆。

---

## 12. 不做什么（明确边界）

- **无向量数据库、无内置 embedding provider**：默认确定性 BM25；语义检索必须显式 `--semantic` 启用，
  provider 是 `CONTEXTPOCKET_SEMANTIC_PROVIDER` 指向的本地可执行模块（与进程同权限，不是沙箱），
  向量只缓存在进程内存，无网络回退、启用后出错不静默退回词法检索。
- **无常驻服务**：CLI 与 stdio MCP server 按需启动，没有后台守护进程。
- **无云端**：不上传口袋、不内置网络调用；项目记忆留在本地仓库。
- **不声称「图整体可验证」**：工作区图注记层不可证明（见 §8）；单口袋 `graphRoot` 覆盖规范投影，
  不覆盖 Markdown 源本身的真实性。
- **不解析 AST、不做语义代码理解**：`Symbol` 节点来自 repo map 与显式 Attachments
  （`symbol:` / `test:` / `workflow:` / `commit:` 声明关联），不是编译器分析；`test:` / `workflow:`
  只表示声明关联，不表示测试已通过。
- **不做「零配置」**：需要 `bootstrap` 创建口袋；yuan 需要 `workspace init` 注册工作区。
- **不做签名 / 身份系统，不加密口袋**：回执证明完整性与漂移，不证明记忆客观为真；能读取仓库的人即可读取口袋内容。
- **不自动执行 Markdown 里提到的任何命令**；契约模式只读，唯一写入是显式 `--out`。
- **未实现 / 候选（只能在「以后」里出现，不得写成现状）**：
  - `hai` 团队版：仅设计线，无命令与工具；
  - 二进制 CSR 存储默认路径：`docs/ROADMAP.md` §6.2 的 P2 候选，当前段存储是 `strings/nodes/edges/adjacency/leaves` 二进制 + JSON；
  - 自由语法的查询语言：不做。3.9 只做 JSON IR 与八个命名查询（`deps-of` / `evidence-for` / `claims-by-file` / `tests-for-claim` / `active-at` / `conflicts` / `orphans` / `path`），与固定动作 `show` / `path` / `impact` / `timeline` / `diff` / `lint` 并存；
  - 跨工作区证明包：3.12 候选，未排期；
  - 回执链：`prevReceiptHash` 恒为 `null`，回执账本未建。

---

## 13. 文档地图：每份 docs/*.md 回答什么、哪些是历史记录

### 现行规范与说明

| 文档 | 回答什么 |
|---|---|
| `README.md` / `README.zh-CN.md` | 产品入口、版本家族、快速开始、命令速查与「工作原理」摘要 |
| `docs/ARCHITECTURE.md` | 本文：结构框架、模块地图、图模型、存储证明、内核共用与不变量 |
| `docs/README.md` | docs 目录精简入口索引 |
| `docs/format-spec.md` | 口袋文件格式 v2：T-block、WHEN、SESSION、CP-EVENT、Attachments、知识层、兼容性 |
| `docs/CANONICALIZATION.md` | 规范化值编码、节点 / 边字段与缺省、CAS 键、叶哈希、Merkle 与黄金向量 |
| `docs/GRAPH-SCHEMAS.md` | 工作区图 v6 规范层 / 注记层口径、逐条映射、派生边与测试清单 |
| `docs/GRAPH-VERIFICATION.md` | 三级验证、读 / 写路径保证、`graphRoot` 覆盖范围、store CLI 接法 |
| `docs/CONTEXT-RUNTIME.md` | 上下文编译、快照、Context Contract、回执、语义 provider 契约、检索评测 |
| `docs/COMPATIBILITY.md` | 版本兼容矩阵与 Yuan 15 ↔ 55 命令面映射规则 |
| `docs/MIGRATION.md` | 版本体系、数据格式兼容性与迁移步骤 |
| `docs/FAQ.md` | 一次会话内较少问到的深入边缘问题 |
| `docs/handoff-scenario.md` | 跨对话 / 跨 Agent 记忆的可复现接手剧本（场景说明，不是 benchmark） |

### 路线、决策与测量

| 文档 | 回答什么 | 性质 |
|---|---|---|
| `docs/ROADMAP.md` | 三版本定位、3.8 七条目标（§6.1）、性能与测试门禁（§13）、3.9+ 规划 | 计划 + 验收记录；§1 / §6 / §13 含现状与门禁，部分早期章节为计划语气，以代码与 `GRAPH-SCHEMAS.md` 为准 |
| `docs/DECISIONS-3.8.md` | 3.8 待拍板事项、实测核对、决策与代价；§16 为 receipt v2 接主线，§17 为工作区图切 v5 | 决策历史（「为什么」的来源），已有结论不改 |
| `docs/BENCH.md` | 图存储基准（1k / 10k，v4 重跑） | 测量记录，数字引用不重跑 |
| `docs/DERIVE-BLOCKS.md` | 块级派生契约与 `deps/v2` 实现约定 | 实现契约 |
| `docs/PLAN-3.8-FOLLOWUP.md` | 3.8 后续 A / B / C 档规划与落地状态 | 计划记录 |

### 历史过程记录（不再代表现状，引用时注意时间点）

| 文档 | 说明 |
|---|---|
| `docs/PROFILE-3.8.md` | 热查询五段剖析与增量失效面的只读诊断 |
| `docs/PROFILE-3.8-BLOCK-LOCALITY.md` | 真实 derive 路径上的块局部性与字节稳定性诊断 |
| `docs/WORKSPACE-GRAPH-DUALRUN.md` | 工作区图收编前的双跑差异报告（提案时状态，已被 `GRAPH-SCHEMAS.md` 与 `scripts/dualrun-workspace.js` 取代部分结论） |
| `docs/ROADMAP-2.0.md` | 2.0 / 2.0 Lite 早期路线图，已被 `ROADMAP.md` 吸收 |
| `docs/dev-notes/changelog-archive.md` | CHANGELOG 分层精简前的完整施工记录归档 |
| `docs/dev-notes/handoff/HANDOFF-PROMPT-*.md` | 各轮交接提示词（含本次 `HANDOFF-PROMPT-DOCS-STRUCTURE.md`），是给下一个 AI 的任务书，不是产品文档 |
| `docs/dev-notes/handoff/DECISION-MEMO-3.8-CLOSEOUT.md` | 3.8 收口决策 memo，数字为当时复跑实测 |

> 注意：`CHANGELOG.md` 的 3.8 段以图内核与存储为主，仍可能不全；能力事实以代码、`docs/GRAPH-SCHEMAS.md`
> 与 `docs/DECISIONS-3.8.md` 为准。当前 schema 常量为 `node-graph/v5` / `canonicalization/v3` /
> `workspace-graph/v6` / `graph-store/v1`（`node-graph/v4` + `canonicalization/v2` 为冻结 profile），
> 版本称谓以代码与 `docs/GRAPH-SCHEMAS.md` 为准。
