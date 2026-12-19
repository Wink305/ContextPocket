# ContextPocket 3.9 施工规划：精准记忆供给与可信关联

> 状态：已收口并正式发布，2026-12-19 更新（初版 2026-12-11）。M0–M5 与原 3.10 规划（记忆演化与可解释任务推演）已全部实现并折入 3.9.7，随 `ContextPocket-3.9-Xi`、`ContextPocket-3.9-Quan`、`ContextPocket-3.9-Yuan` 三个正式 Release 发布；
> 除已实现部分外，本文其余章节仍是计划，不表示功能已经实现。
> 前置：3.8 完成提交、tag、GitHub Release 与远程 CI 闭环；3.9 功能不回塞到 3.8。
> 上位约束：`docs/ROADMAP.md` §3 的 13 条不变量与 §16 停止条件继续有效。
> 原规划承接：原 3.9 的 JSON Query IR、八个命名查询、跨口袋显式边、分口袋预算与映射测试全部保留；
> 本文把它们从“版本主角”调整为精准上下文与可信关联的执行底座。

## 0. 一句话与版本边界

3.9 要解决的不是“图里还能查什么”，而是：

> **同一份可信记忆，能否快速精准命中节点与关联内容，并用更少读取、更少 Token、更明确的关系，稳定地帮助 Agent 完成任务。**

三个版本分别回答：

| 版本 | 3.9 定位 | 明确不做 |
|---|---|---|
| Xi | 极速、准确的 Markdown 记忆读写 | 不做查询 IR、持久索引、图缓存、证据推演 |
| Quan | 单项目的任务记忆编译器 | 不做跨口袋信任传播，不让模型自动改写记忆 |
| Yuan | **Quan 全功能超集** + 多项目、多口袋的可信关系与取证层 | 不削减任何 Quan 能力；不做无边界全局大图，不把相似度当事实 |

**功能继承是硬约束**：`Yuan = Quan 全量能力 + Workspace 能力`，不是“只继承图内核”。这既包括 3.8 已有的全部单口袋搜索、图、pack、审计、写入与审批能力，也包括 3.9 新增的 Query IR、八类命名查询、Precision Graph Retrieval、Context Capsule、Distill Candidate、文件关系、预算、审计与基准能力；它们在 Yuan 的单口袋和工作区模式中都必须可用。后续原 3.10 规划已并入 3.9.7，也同样继续遵守这一规则。Yuan 可以增加工作区参数、来源口袋和信任域字段，但不能减少 Quan 的查询选项、来源信息或安全门禁；新增 Quan 能力必须在同一版本接入 Yuan，不留下“以后再同步”的功能债。

3.9 不改变口袋 `format: v2`，不要求迁移现有 Markdown，不新增运行时依赖，不引入常驻服务、图数据库或向量数据库。

## 1. 问题定义

### 1.1 Xi：轻量不等于每次都做笨重工作

当前 Xi 的优势是五个核心 Markdown 文件、11 命令、零派生写盘。3.9 不增加这些数字，而是优化已有命令的内部路径：

- 追加写入不应为校验和排版反复读取整个日志；
- 最近上下文不应随日志变长而线性增加读取量；
- 精确 T-id 已有快路径，应继续扩大其复用并锁定正确性；
- `search` / `why` 等确实需要全局结果的命令不能假装可以只看尾部；
- CLI 单次进程与 MCP 长驻进程应有不同、但都正确的优化方式。

### 1.2 Quan：检索命中不等于任务够用

现有 `pack` 已具备预算、审计、来源和可选语义检索，但图规模变大后，还需要同时回答“能否不整图扫描就准确找到节点与关联内容”，以及：

- 为什么这条证据被选中；
- 同一证据的多个重复副本浪费了多少预算；
- 哪些直接证据被多跳弱关系挤掉；
- 哪些遗漏会导致任务无法继续；
- 能否先给最小充分上下文，再按明确缺口展开；
- “省 Token”是否以牺牲任务成功率为代价。

### 1.3 Yuan：图上相连不等于关系可信

跨项目、跨口袋检索必须先完整复用 Quan 能力，再解决工作区路由；图上相连也不等于关系可信。必须区分：

- 用户明确确认的同结论、反驳、取代；
- 文件结构、附件、测试声明等确定性关系；
- 共享文件、同标签、文本相似等候选关系；
- 项目路径变化与内容语义变化；
- 关系仍存在、已失效、已撤回三种不同状态。

任何端点变化都不得触发“寻找最相似的新节点并自动接上”。

### 1.4 记忆沉淀：总结不等于知识

3.9 的沉淀必须同时保留：

- 原始事件；
- 结论及来源；
- 支持和反驳；
- 有效时间；
- 更正与取代谱系；
- 关联文件；
- 审批与状态。

缺少来源的文本只能保持草稿，不能因为读起来通顺就成为活跃知识。

## 2. Memory Fabric 总体结构

Memory Fabric 是组织名称，不是一个新运行时。它由四层组成：

```text
事实层   Markdown / 显式关系源 / 测试与用户确认
           ↓
关系层   node-graph/v4 / workspace-graph/v5 / Relation Ledger
           ↓
供给层   Precision Graph Retrieval / Query IR / 命名查询 / Context Capsule / 按需展开
           ↓
反馈层   MemoryBench / TaskBench / 覆盖、成本、漂移与任务结果
```

单向原则不变：事实派生关系，关系服务供给，反馈只生成提案。反馈不得绕过审批回写事实。

### 2.1 四个核心对象

| 对象 | 性质 | 是否真相源 |
|---|---|---|
| Source Anchor | 文件、块、事件与来源区间的稳定定位 | 指向 Markdown 真值 |
| Context Capsule | 面向一次任务的有预算、可解释上下文 | 否，可重建 |
| Distill Candidate | 从事件与证据产生的沉淀候选 | 否；批准后写入现有知识 Markdown |
| Relation Ledger | 显式、结构、候选关系的统一投影与生命周期视图 | 否；显式关系另有 Markdown 源 |

### 2.2 新增版本化契约

以下名称是 3.9 草案标识，实现前冻结字段与黄金样本：

- `context-capsule/v1`
- `relation-source/v1`
- `relation-ledger/v1`
- `distill-candidate/v1`
- `memory-bench/v1`
- `task-bench/v1`

它们都是新能力的派生或交换契约。只有确实改变既有规范图字节时，才单独评估图 schema 升级；不得因为文档出现新对象就顺手抬 `node-graph` 版本。

## 3. 公共契约：Source Anchor

所有 Capsule、沉淀候选和关系记录使用同一种来源锚点。

```json
{
  "pocket": "api",
  "file": "log.md",
  "block": "T42",
  "eventId": "evt_...",
  "span": { "utf8Start": 18320, "utf8End": 19144 },
  "sourceHash": "sha256:...",
  "excerptHash": "sha256:..."
}
```

规则：

1. `file` 使用口袋内相对路径；跨口袋时必须带稳定 `pocket` 身份。
2. `span` 是原始 UTF-8 字节的左闭右开区间，不使用依赖运行环境的字符列号。
3. 用于跨平台快照身份的内容哈希沿用现有 BOM / CRLF 规范化；用于定位原始字节的 `span` 不做这种混淆，二者字段分开。
4. 旧事件没有 `CP-EVENT` 时保留确定性 legacy 身份，不批量补写旧 Markdown。
5. `T<n>` 是显示与兼容坐标，稳定事件身份优先使用 `eventId`。
6. 锚点失效时返回 `STALE_SOURCE`，不得按相似文本悄悄移动区间。

## 4. Xi Fast Lane

### 4.1 目标与不变量

- 保持 5 个核心 Markdown 文件、11 个 CLI 命令、11 个 MCP 工具；
- 除显式写入命令外，口袋目录逐字节不变；
- 不创建 `assets/`、`.contextpocket/`、索引文件或内存数据库文件；
- 同一输入与同一命令的结果保持兼容；
- 快路径结果必须与现有全量解析参考路径一致；
- 性能下降不能通过放宽正确性测试或上调体积基线掩盖。

### 4.2 写入路径：Append Fast Path

`log append` 采用一次有界尾部检查加一次追加：

1. 读取文件尾部有界窗口，确认末尾块边界、最新显示 T 号和当天 SESSION 状态；
2. 若尾部窗口不足以确定状态，逐步向前扩大，达到明确上限后退回完整校验；
3. 在内存中一次性构造完整 T-block；
4. 打开文件一次，追加后关闭；
5. 不重新格式化、不重写既有块，不扫描与本次写入无关的知识和图文件。

发号冲突不能靠快路径隐藏。尾部证据不足、检测到重复最新编号、文件结构异常时必须退回完整校验，而不是直接追加。

`amend`、`repair`、`archive` 不属于普通追加快路径，继续走各自完整安全流程。

### 4.3 读取路径：三类快路径

#### A. Tail Read：最近上下文

服务 `status`、`handoff` 和任何只需要最近 N 个完整块的内部调用：

- 从文件末尾按 UTF-8 安全边界反向读取窗口；
- 只解析已读窗口中的完整块；
- 收满 N 块并找到必要 SESSION 上下文后立即停止；
- 当前 `log.md` 不足时，按既有归档可见性规则决定是否读取 `log-archive.md`；
- 结果必须包含 `scannedBytes`、`totalBytes`、`complete`、`truncated`，让“快”可审计。

不得从半个多字节字符或半个 T-block 开始解析。

#### B. Exact Read：精确身份

服务 `recall <T>` 与内部稳定事件定位：

- 复用并扩展现有精确 T-id 快路径；
- 只扫描到目标块及其 SESSION 重建所需位置；
- 发现重复目标编号时返回结构错误，不选择“第一个看起来像的”；
- `T<n>-fix` 与被更正块的关系按现有规则处理，不能因只读目标块而漏掉适用的显式更正提示。

#### C. Streaming Read：全局问题

`search`、`why`、全量 `graph` 等需要全局语义时：

- 单遍流式读取，不重复加载同一文件；
- 不宣称尾部读取可以回答全局问题；
- 有 `limit` 时也必须区分“已找到足够的有序结果”与“已扫描全部候选”；
- 截断和未扫描范围必须报告；
- 排序若依赖全局分数，就必须完成必要候选扫描。

#### E. Neighbor Read：单跳邻接（P1）

保留原规划中的 `graph --from <node>` 单跳邻接 JSON，用作 Xi 与 Quan / Yuan 的差分对照：

- 复用既有 `graph` 命令，不新增命令或 MCP 工具；
- 只回答指定节点的一跳邻接，不引入 Query IR 或命名查询；
- 输出顺序确定，`--json` 保持字节稳定；
- 不为邻接查询增加派生缓存，跨实现结果必须一致。

### 4.4 MCP 进程内复用

Xi 可以在一个 MCP 进程内保存只读解析视图，但：

- 只在内存，不写盘；
- 键包含文件身份、解析器版本与内容哈希；
- 每次复用前必须验证内容身份，不能只信 mtime；
- 内容哈希仍需读取文件时，只能宣称省去解析成本，不能宣称零 I/O；
- 进程退出即消失；
- 与冷启动全量解析结果逐字节一致。

### 4.5 Xi 验收

- 追加快路径不读取与尾部校验无关的全文；退回路径有测试。
- 最近 N 块的读取字节数不随未读取的旧日志部分增长。
- 空文件、单块、跨日、归档、重复编号、fix、CRLF、BOM、大字段、UTF-8 截断边界各有测试。
- 所有快路径与全量参考路径结果一致。
- CLI 与 MCP 同源；11 命令 / 11 工具不变。
- 既有零写盘、兼容、字节稳定、文件数与体积基线全部通过。
- 性能报告分别给出冷 / 热、Windows / Linux、样本量与 p50 / p95；不用单次最快值宣传。

## 5. Quan / Yuan：Query IR、Precision Graph Retrieval 与 Context Capsule

### 5.1 原查询规划的去向

保留原规划的：

- 字段、算子和类型白名单；
- Scan → Filter → Expand → Filter → Project → Limit 六阶段；
- 每阶段计数与预算；
- 确定性平局规则；
- 八个命名查询；
- 位图、时间索引与随快照失效的结果缓存；
- 禁止 eval、子查询、聚合、写操作和表面语法。

命名查询成为 Capsule 的取证组件，调用方不需要先学习一套查询语言。

### 5.2 Precision Graph Retrieval：节点与关联内容直达

Quan 与 Yuan 共用一套快速精准检索内核，草案标识为 `graph-retrieval/v1`。它服务于节点定位、关联边展开和来源内容读取，不是另建一个搜索引擎，也不是用向量相似度替代图事实。

#### A. 四段式执行

```text
Locate  精确 ID / 别名 / 来源 / 结构条件定位种子
  → Verify  校验节点身份、快照与 Source Anchor
  → Expand  按需读取入边 / 出边，做有界邻接与路径扩展
  → Materialize  按 include 选项读取关联内容，返回引用、成本与遗漏
```

- **Locate**：优先节点 ID、稳定端点、`legacyId`、`eventId`、内容哈希和 Source Anchor；文本检索只负责产生候选种子。
- **Verify**：哈希只用于定位，必须回读并比较完整节点 ID、端点和来源哈希；别名冲突返回冲突，不按相似度任选一个。
- **Expand**：复用现有 `adjacency.bin` 的入 / 出邻接，区分关系类型、方向和 canonical / annotation 层；默认一跳，多跳必须有深度、节点、边与工作预算。
- **Materialize**：默认返回节点、关系与来源锚点；调用方显式请求时才读取关联 Markdown 内容，避免“查一个节点”变成“把整张图塞进上下文”。

#### B. 在现有 graph-store 上增加加速层

不重写 3.8 的 `graph-store/v1`，不复制一份图数据库。草案目录为每口袋 `ContextPocket/assets/graph/retrieval/`：

| 文件 | 作用 | 加载策略 |
|---|---|---|
| `manifest.json` | `graph-retrieval/v1`、基础 graphRoot、基础 store manifest 哈希、源快照哈希、索引页与基础段按页哈希、分片 CRC / 长度 | 每次必读的很小热数据 |
| `locator.bin` | 完整节点 ID / 稳定别名 → nodeIndex、节点记录位置、Source Anchor 位置 | 按页定位，不反序列化全图 |
| `filters.bin` | 类型、状态、强度等位图与有序时间列 | 仅读取查询涉及的列 |
| `source-map.bin` | 节点 → 来源文件、块、字节区间与哈希 | 命中后按需读取 |

入 / 出邻接继续来自基础 `adjacency.bin`，检索层只保存定位与偏移，不再存一份邻接副本。基础图仍是派生物，检索层更是可删除、可重建的二级派生物；删除它不得改变 Markdown、graphRoot 或查询语义。

范围读取必须区分验证范围：建立检索层时先通过基础段完整 CRC / 必需的 deep 验证，再为可范围读取的基础页计算页哈希；查询时只校验本次访问的索引页和基础页，返回 `verification: "snapshot+accessed-pages"`。这不等于整个图通过 deep verification，全图保证仍由显式 `graph verify --deep` 提供。访问页哈希不符必须报错，不能借“快速路径”跳过损坏。

节点 ID 使用完整哈希作为定位键，哈希碰撞时仍以完整 ID 比较为准。索引页大小、整数编码和排序规则进入 `graph-retrieval/v1` 黄金向量，不能依赖平台端序或进程内 Map 顺序。

#### C. 查询计划与精确回退

Query IR 的六阶段不变，只在 Scan / Expand 前增加确定性计划选择：

| 计划 | 适用输入 | 允许避免的读取 |
|---|---|---|
| `exact-locator` | 节点 ID、稳定端点、eventId、精确内容哈希 | 全图节点扫描 |
| `source-locator` | 文件、块、Source Anchor、eventId | 无关节点与无关来源 |
| `filtered-postings` | 类型 / 状态 / 强度 / 时间等白名单条件 | 不符合条件的节点记录 |
| `adjacency-range` | 已定位节点的一跳 / 有界多跳 | 全图边扫描 |
| `full-scan-reference` | 未索引条件、索引缺失或显式对照 | 不避免，作为正确性真值 |

- 文本分词、现有 `search-index` 和可选语义 provider 只能进入候选生成；最终命中必须经过节点与来源验证。
- 任意子串、未索引自由文本或复杂语义查询不能假装有精确索引；必须显示 `full-scan-reference`、截断和扫描范围。
- 同一查询有多个精确别名目标时返回 `AMBIGUOUS_NODE`，不得静默取第一个。
- 计划、候选数、验证数、扫描节点数、读取段、读取字节和回退原因写入 `stats`，但性能统计不参与业务排序。

#### D. 关联展开与确定性预算

- 邻接按关系类型、方向、目标节点 ID 做稳定排序；平局规则与 Query IR 共用。
- `maxDepth`、`maxNodes`、`maxEdges`、`maxContentBytes`、`workUnits` 均在执行前确定；不能用不稳定的墙钟时间决定返回哪些事实。
- 路径查询使用 visited 位图 / 集合去重，输出路径和经过的边，不把“有路径”误写成“有因果”。
- annotation 边可以提供导航候选，但不能升级为规范证据；`stale` / `retracted` 关系默认不展开，显式审计模式除外。
- `complete=false` 时必须给出 `omissions`、触发预算和下一页稳定游标；不能静默截断关联内容。

#### E. 返回契约草案

```json
{
  "schema": "graph-retrieval-result/v1",
  "snapshotId": "snapshot-or-workspace-retrieval-id",
  "plan": {
    "mode": "exact-locator+adjacency-range",
    "index": "graph-retrieval/v1",
    "fallback": false
  },
  "verification": "snapshot+accessed-pages",
  "nodes": [
    {
      "id": "event:T7",
      "pocket": ".",
      "matchedBy": "eventId",
      "source": { "file": "log.md", "block": "T7", "sourceSha": "..." }
    }
  ],
  "edges": [],
  "relatedContent": [],
  "stats": {
    "candidates": 1,
    "verified": 1,
    "scannedNodes": 0,
    "freshnessBytes": 2048,
    "retrievalBytes": 4096,
    "loadedSegments": ["manifest.json", "locator.bin"]
  },
  "complete": true,
  "omissions": []
}
```

`relatedContent` 只有在 `includeContent` 时填充，并且每项带节点 ID、Source Anchor、内容哈希和实际成本。性能字段可以因运行而异；正确性对照只比较规范化后的 `nodes / edges / relatedContent / complete / omissions` 与稳定游标。

#### F. 新鲜度与故障语义

检索 manifest 至少绑定：基础 `graphRoot`、基础 store manifest 哈希、源快照哈希、`node-graph/v4`、`canonicalization/v2` 与检索 schema。

新鲜度有两种显式模式：默认 `strict` 沿用 3.8 内容哈希 / changedFilesHash 栅栏，不能只用 mtime；`pinned` 必须给出不可变 `snapshotId`，服务的是该历史快照而不是冒充当前状态。两种模式的源验证成本都与图检索成本分开上报为 `freshnessBytes` 和 `retrievalBytes`。进程内复用只有在 pinned 快照未变或 strict 栅栏重新验证通过后才能生效，不能宣传为零 I/O。

- 任一绑定变化，旧索引不得服务新快照；返回 `STALE_RETRIEVAL_INDEX` 或按显式策略重建 / 回退全量参考路径。
- 基础段 CRC、索引分片 CRC、偏移或计数不符时返回指名分片的 `RETRIEVAL_INDEX_CORRUPT`，禁止部分命中后混搭。
- 来源锚点验证失败仍返回 `STALE_SOURCE`；不得寻找相似文本自动重定位。
- 快照在查询途中变化时放弃本次结果并重试一次；仍变化则返回 `STALE_SNAPSHOT`，不输出跨快照拼接图。
- 结果缓存沿用“快照 ID + 规范化 IR”的基础键，并纳入 projection、includeContent、预算、排序、成本模型和检索 schema；不能只靠原两字段缓存不同输出。

#### G. 大体量下的性能口径

- 精确节点定位的**图索引读取量**应取决于索引页与单个命中记录，不随无关节点总数线性增长。
- 一跳关联的**图索引读取量**应取决于定位页和该节点邻接范围，不应反序列化全部节点与边。
- 结构过滤可以读取对应 postings，但不得为了一个小结果集加载所有过滤列。
- 全局文本、全局排序与未索引复杂条件仍可能需要全扫描；性能宣传必须按查询类型分别报告。
- M0 冻结冷 / 热、Windows / Linux、Node 版本、硬件、样本量和 p50 / p95 口径；除现有 1k / 10k 外，增加 100k 节点 / 1M 边的合成压力夹具与至少一个脱敏真实项目。
- 相对全量参考路径的延迟提升目标在首轮基线后冻结；**读取量复杂度和结果一致性是硬门禁，未实测的毫秒数字不是发布承诺**。

#### H. 检索验收

- 同一快照下，所有索引路径与全量参考路径的规范化业务载荷完全一致，稳定排序和游标也一致。
- 节点 ID、别名冲突、重复内容、同路径不同内容、同内容不同路径、悬挂边、反向边、环、深链和高度节点均有 golden cases。
- 对每次命中间隔做来源哈希验证；注入索引错位、过期 manifest、CRC 损坏、半页与越界偏移时必须失败或回退，不能错指。
- 结果中每个关联内容都能回指节点与来源；文本候选未被验证时不得进入最终命中。
- 冷 / 热缓存、索引缺失、索引关闭和显式 `--no-index` 都走同一语义；关闭索引只影响速度，不影响答案。

### 5.3 Capsule 生成流程

```text
任务文本 / 显式任务约束
  → 用 Precision Graph Retrieval 定位并验证候选种子
  → 收集硬约束
  → 收集直接证据
  → 用命名查询补足决策、测试、文件与冲突
  → 去重与来源分组
  → 在冻结成本模型下编制 Capsule
  → 输出覆盖、遗漏与可展开缺口
```

可选语义 provider 只能额外提供候选，沿用显式 opt-in、无网络回退、无静默降级规则。

### 5.4 成本模型

“Token 效率”必须先说明按什么计数：

- 默认沿用现有确定性估算 / Unicode code point 预算；
- 成本模型标识写入 Capsule，例如 `codepoint-v1`；
- 模型专用 tokenizer 只能作为显式适配器输入，不内置、不联网；
- 不同成本模型的结果不得直接比较；
- 基准报告同时给出字符、估算 Token 和实际输入大小，禁止混称。

### 5.5 选择规则

选择不是一个“真理分数”，而是有优先级的确定性编排：

1. 硬约束完整覆盖；
2. 任务直接证据与当前有效决策；
3. 显式更正、反驳、冲突和失败；
4. 测试、文件和来源的独立覆盖；
5. 有界图扩展；
6. 弱候选与背景。

同优先级排序考虑来源相关度、证据强度、有效状态、独立来源数、冗余和成本。排序键、平局规则和权重版本写入审计；不使用当前时间制造随机变化。

### 5.6 Capsule 格式草案

```json
{
  "schema": "context-capsule/v1",
  "snapshotId": "...",
  "costModel": "codepoint-v1",
  "budget": 12000,
  "sections": [
    {
      "kind": "hard-constraints",
      "items": [
        {
          "id": "...",
          "source": { "pocket": "...", "file": "absolute.md" },
          "reason": "explicit-red-line",
          "cost": 180,
          "strength": "verified",
          "expandable": false
        }
      ]
    }
  ],
  "coverage": {
    "required": 12,
    "included": 12,
    "independentSources": 4
  },
  "omissions": [
    { "id": "...", "reason": "budget", "expandable": true }
  ],
  "gaps": [],
  "truncated": false
}
```

硬约束集合仍必须满足现有 Context Contract 的完整性要求；Capsule 不得成为绕过 STOP / ASK 的另一条通道。

### 5.7 两级供给

- 默认产出 Compact Capsule，只包含最小充分集合与缺口；
- 展开必须指定 Capsule 身份及节点 / 缺口；
- 展开前重新校验 `snapshotId`、来源哈希和关系状态；
- 快照变化时返回 `STALE_CAPSULE`，不把旧上下文拼进新快照；
- 展开仍受总预算约束，并保留新增与替换原因；
- 除显式 `--out` 外不写文件。

### 5.8 Capsule 验收

- 必需证据覆盖率、禁止证据、引用、预算与审计一致性问题加入 golden tasks。
- 同快照、同任务、同策略、同成本模型产生相同字节。
- 重复来源不会以不同 ID 重复占用预算。
- 直接证据不能被多跳弱边挤出。
- 所有省略项有原因；硬约束省略仍触发既有 STOP。
- 旧 `pack` 默认输出与 JSON schema 保持兼容，Capsule 是显式新模式。

## 6. Distill Candidate：有来源的记忆沉淀

### 6.1 触发信号

候选可以由以下确定性信号触发：

- 用户显式要求沉淀；
- 同一问题被多轮独立事件重复确认；
- 更正或取代形成稳定谱系；
- ADR / 需求 / 规则与事件、文件形成完整来源链；
- 测试声明与实现文件形成待核对关系；
- 任务反馈指出一条长期可复用的经验（3.9.7 已接入完整反馈）。

文本相似只能提示“可能重复”，不能单独触发活跃知识晋升。

### 6.2 候选内容

```json
{
  "schema": "distill-candidate/v1",
  "kind": "decision | how-to | pitfall | reference | concept",
  "title": "...",
  "summary": "...",
  "sources": ["SourceAnchor..."],
  "supports": ["..."],
  "refutes": ["..."],
  "files": ["repo-relative/path.js"],
  "validity": { "from": "2026-12-11", "to": null },
  "supersedes": [],
  "conflicts": [],
  "proposedStatus": "draft | active",
  "baseMemoryDigest": "..."
}
```

无合法来源只能建议 `draft`；建议 `active` 仍须满足现有知识层的 Updated、来源和审批要求。

### 6.3 审批与落盘

- 候选先预览，复用 ChangeSet 的 ID 选择、源哈希检查与审计；
- 批准后写入 Quan `knowledge.md` 或 Yuan 现有知识 Markdown；
- 不自动创建知识层；用户未启用时只返回候选；
- 不删除原始日志，不把候选内容反写成“曾发生过的原话”；
- 基线变化时拒绝应用旧候选；
- 冲突候选并列展示，不自动合并。

## 7. 文件关系契约

### 7.1 关系类型

3.9 先做文件级关系，符号级因果仍归 3.11。

| 关系 | 含义 | 最低依据 |
|---|---|---|
| `documents` | 文档描述文件或模块 | 显式文档声明或明确路径绑定 |
| `tests` | 测试针对实现或结论 | 显式 Attachment / 测试声明；不等于通过 |
| `configures` | 配置影响模块 | 显式声明或确定性配置引用 |
| `generated-from` | 产物来自源文件 | 构建声明或显式映射 |
| `depends-on` | 文件级依赖 | 可确定的静态引用或显式声明 |
| `affects` | 事件 / 结论影响文件 | 沿用图内显式依据 |
| `owns` | 模块负责某类规则或记忆 | 人工 / ADR 显式声明 |

路径共现、同名、同标签、BM25 或向量相似只能形成 `candidate`，不能直接成为上表的确认关系。

### 7.2 来源和强度分离

每条关系同时记录：

- `basis`: `explicit | structural | lexical | semantic`；
- `status`: `proposed | confirmed | stale | retracted`；
- `evidenceStrength`: 沿用既有格，不由关系类型自动升级；
- `source`: Source Anchor；
- `pinPolicy`: 见 Yuan 关系账本；
- `confirmedBy`: 用户动作、已批准合并或明确的系统结构证据。

`tests` 关系不表示测试通过；`generated-from` 不表示产物当前最新；`depends-on` 不自动推出业务因果。

## 8. Yuan：Quan 全功能超集与 Workspace Relation Ledger

### 8.1 Quan 全功能继承与工作区检索路由

Yuan 不另写一套“工作区专用但功能更少”的查询实现。它复用 Quan 的全部检索与上下文能力，再增加工作区路由：

```text
workspace-retrieval/v1 定位目标口袋与快照
  → 每个相关口袋调用 Quan Precision Graph Retrieval
  → 仅沿已确认的显式跨口袋关系扩展
  → 二次验证目标端点、Pin Policy 与来源
  → 按口袋分组、确定性合并并报告 perPocket 成本 / 缺口
```

- 单口袋 Yuan 必须能执行 Quan 当前全部单口袋能力，以及 3.9 的全部 Query IR、八查询、节点 / 关联内容检索、Capsule、沉淀候选、文件关系与预算审计。
- Yuan 的结果可以增加 `workspace / pocket / trustDomain / perPocket`，不能删除 Quan 的来源、审计、安全门禁或遗漏字段。
- 工作区路由只保存稳定节点键 → 口袋 → 本地 locator 的映射，不把全部口袋节点、边和来源内容复制进一个全局索引。
- 未限定口袋的别名命中多个目标时返回冲突候选，必须让用户消歧；不能按项目名相似度或注册顺序自动选择。
- 只有路由命中的口袋加载本地 locator / adjacency；未命中口袋不反序列化图。跨口袋扩展只走 confirmed 显式关系，弱候选单独标注。
- 合并排序以稳定工作区节点键和原查询排序键为准，任一口袋的截断都进入 `perPocket` 与总 `omissions`。

`workspace-retrieval/v1` 的身份必须绑定排序后的各口袋 `graphRoot + sourceSnapshotHash + graph-retrieval/v1`、工作区 `annotationDigest` 和 Relation Ledger 版本。由于 `workspace-graph/v5` 的 graphRoot 不覆盖注记层，`annotationDigest` 只用于检测注记缓存是否变化，**不因此把注记升级成可证明断言**。任一口袋或关系账本变化时，不混用旧路由和新本地结果。

**全功能对齐门禁**：

1. Quan 的 CLI / MCP 契约套件必须在 Yuan 单口袋适配层重跑，核心载荷语义一致；只允许工作区附加字段不同。
2. 维护机器校验的 Quan capability 清单，Yuan 必须包含全部条目；禁止靠手工表格声明“已继承”。
3. 同一口袋、同一快照、同一查询，Quan 与 Yuan 的节点、边、来源、预算和遗漏一致。
4. Yuan 工作区合并不得改变单口袋结果内部的排序、证据等级或信任域。
5. 后续新增 Quan 能力若没有同步接入 Yuan，对应版本验收直接失败。

### 8.2 真相源与派生账本分离

显式跨口袋关系必须有人可读、可审查的 Markdown 真相源：

- 草案位置：工作区可选 `knowledge/relations.md`；
- 只有用户显式建立第一条关系时才创建；
- 使用 `relation-source/v1` 的固定块结构；
- 旧版本没有该文件时行为完全不变；
- `.contextpocket/relation-ledger.json` 只是可删除重建的查询投影；
- 删除账本不删除任何显式关系；删除关系源则关系事实本身消失，必须在预览中明确警告。

路径、注册顺序和 JSON 文件不是跨口袋内容的唯一真相。

### 8.3 稳定端点

```json
{
  "workspace": "workspace-local-stable-id",
  "pocket": "pocket-local-stable-id",
  "nodeId": "...",
  "legacyId": "...",
  "contentHash": "...",
  "trustDomain": "..."
}
```

- 口袋稳定 ID 在工作区注册时分配；路径只是可修改属性。
- 项目或口袋移动目录不自动改变稳定 ID。
- 同一目录被注册成两个身份时必须报告冲突，不能静默合并。
- `legacyId` 用于兼容展示，不作为跨口袋唯一身份。

### 8.4 Pin Policy：不同关系有不同失效规则

| Pin Policy | 适用关系 | 端点变化后的行为 |
|---|---|---|
| `content` | `same-claim`、`supersedes-across`、`refutes-across` | 内容哈希变化即 `stale`，禁止自动重绑 |
| `existence` | 文件归属、文档导航等只要求目标存在的关系 | 删除或身份消失才失效；普通内容编辑不必然失效 |
| `declaration` | `tests`、`configures`、`generated-from` | 声明或绑定证据变化时失效，而不是任意字节变化都失效 |
| `snapshot` | 只对某一历史快照成立的证明关系 | 快照变化后保留历史，但不得冒充当前关系 |

Pin Policy 是关系定义的一部分，建立后如需修改必须产生新关系版本，不能原地改解释。

### 8.5 生命周期

```text
proposed --confirm--> confirmed --endpoint/declaration change--> stale
    |                     |                                      |
    +------reject-------- +----------------retract--------------→ retracted
```

- `stale` 关系仍可审计，但不进入默认任务取证；
- 重新确认必须基于当前端点产生新确认记录；
- `retracted` 永久保留历史，不物理抹除；
- 禁止 `stale → confirmed` 的无证据自动转换。

### 8.6 跨口袋查询

原规划的跨口袋命名查询全部保留：

- `deps-of`、`evidence-for`、`claims-by-file`、`conflicts`、`active-at` 在工作区可用；
- `tests-for-claim`、`orphans`、`path` 先保持单口袋，直到跨口袋语义明确；
- 每条结果带来源项目、口袋、节点和信任域；
- 任一口袋超预算都在 `perPocket` 与 `gaps` 中报告；
- 派生相似边保持 weak / 注记，不进入证据推理；
- 显式跨口袋边存在不代表证据强度跨域传播。

### 8.7 命令面原则

具体拼写在实现前冻结，但遵守：

- 优先扩展现有 `graph`、`workspace`、`review`、`pack` 的 action / flag；
- 不新增 MCP 工具名；
- 关系建立、确认、撤回均有 dry-run / preview 与显式批准；
- 12 命令组与 48 工具的映射测试随新 action 更新；
- CLI 与 MCP 共用同一关系服务，不各写一套生命周期判断。

## 9. RetrievalBench / MemoryBench / TaskBench

### 9.1 基准分层

| 层 | 回答 | 是否可作为 CI 门禁 |
|---|---|---|
| MicroBench | Xi 读写、图查询、节点定位、邻接展开、Capsule 编译速度 | 是，使用固定夹具和回归容差 |
| RetrievalBench | 精确命中、关联完整性、全扫描对照、读取字节、索引新鲜度与大型图扩展 | 是，正确性硬门禁，性能基线冻结后设门禁 |
| MemoryBench | 必需证据、禁止证据、引用、预算、冗余、失效 | 是，确定性黄金任务 |
| RelationBench | 关系精度、漂移、撤回、路径改名、信任域隔离 | 是，确定性变异夹具 |
| TaskBench | 真实任务的返工、补充上下文、完成结果 | 单独报告；无模型时不得伪造成功率 |

### 9.2 必备夹具

- 100 / 1k / 10k 轮 Markdown 日志；
- 更正、取代、冲突、失效、弱证据与重复来源；
- 文件改名、删除、内容变化、声明变化；
- 两口袋同结论、相似但不同结论、跨口袋反驳；
- 同内容不同路径、同路径不同内容；
- 中文、英文、代码、CRLF / BOM 与长块；
- 100k 节点 / 1M 边压力图，包含高连接度节点、深链、环、反向边和稀疏 / 密集口袋；
- 同 ID 别名冲突、哈希碰撞注入、陈旧索引、错位偏移与索引分片损坏；
- Quan / Yuan 单口袋全功能对齐，以及多口袋路由扇出与单口袋失效；
- 至少一个脱敏真实项目，仅作现实性验证，不用合成数据替代它。

### 9.3 指标

- 必需证据召回、禁止证据混入、引用完整率；
- 独立来源覆盖、重复内容占比；
- 输入字符 / 估算 Token / 模型实测 Token（若显式提供）；
- 首轮可用上下文比例、补充展开次数；
- 任务返工次数与人工修正次数；
- 错误确认关系数、自动重绑数、失效识别率；
- 节点精确命中率、错误节点 / 错来源数、关联边完整率、与全量参考路径的差异数；
- 候选放大倍数、实际扫描节点 / 边数、索引读取字节、回退率与索引重建成本；
- Quan 能力在 Yuan 的覆盖率、单口袋契约差异数、工作区路由错投数；
- p50 / p95 延迟、读取字节数、峰值内存；
- 同快照输出字节稳定性。

### 9.4 草案目标与正式门禁

- 正确性、引用、预算、零自动重绑、零弱证据升级：硬门禁；
- Xi 快路径与参考路径一致：硬门禁；
- Quan / Yuan 索引路径与全图参考路径业务载荷一致、错误节点与错误来源为零：硬门禁；
- Quan 能力在 Yuan 的覆盖率为 100%，单口袋契约差异为零：硬门禁；
- 精确节点 / 一跳关联的 `retrievalBytes` 不随无关图规模线性增长：以读取字节和扫描计数做硬门禁，源新鲜度成本另列；
- 既有输出兼容、零依赖、零 Xi 派生写盘：硬门禁；
- Token 降幅先以相对 3.8 的中位数 30% 为实验目标，**不是未实测的发布承诺**；
- 真实 TaskBench 未建立前，不在 README 宣称“任务成功率提升”；
- 性能门槛在基准首轮实测后冻结，记录硬件、Node 版本、样本量与方差。

## 10. 实施顺序

### M0：基线与契约冻结

- 固化四类基准夹具与 3.8 对照数据；
- 写 Source Anchor、Capsule、Relation Source / Ledger 的黄金样本；
- 写 `graph-retrieval/v1` 定位页、偏移、碰撞、邻接展开和全扫描对照黄金向量；
- 导出 Quan capability 清单并建立 Yuan 单口袋全功能对照基线；
- 确认 CLI / MCP 兼容面；
- 不先写优化再挑基准。

### M1：Xi Fast Lane

- 追加快路径、Tail Read、Exact Read、Streaming Read；
- MCP 内存复用；
- 全量参考路径差分与零写盘验收。

### M2：Quan 快速检索、查询底座与只读 Capsule

- `graph-retrieval/v1`、精确定位、来源验证、邻接范围读取与 `--no-index` 对照；
- JSON IR、八查询、预算与计划计数，全部可复用快速检索执行器；
- 100k / 1M 压力夹具、损坏 / 过期索引回退与全量业务载荷差分；
- Compact Capsule、审计与按需展开；
- 默认 `pack` 不变。

### M3：沉淀候选与文件关系

- Distill Candidate 预览 / 审批；
- 文件关系类型、basis 与最低依据；
- 知识层缺省不创建。

已实现（3.9.4，2026-12-15）：

- 契约 `docs/contracts/distill-candidate.v1.md`（13 字段封闭白名单、无来源只能 `draft`、审批走 ChangeSet、
  `baseMemoryDigest` 漂移拒绝）与 `docs/contracts/relation.v1.md` §6（7 类型 × 4 basis、最低依据表、
  单口袋派生口径），黄金样本进 `tests/fixtures/contracts/` 并由 `tests/contracts.js` 校验；
- `shared/distill-candidate.js`：确定性候选（重复确认 / ADR `Supersedes` / ADR 来源链）、
  `prepareCandidateChangeSet(s)`（只写 `knowledge.md`，缺层返回 `KNOWLEDGE_LAYER_MISSING` 且绝不创建）、
  `buildRollbackChangeSet`（反向 ChangeSet，`after` 不唯一报 `ROLLBACK_BLOCKED`）；
- `shared/file-relations.js`：`validateRelation` 与 `deriveFileRelations`（affects / tests / depends-on；
  `lexical` / `semantic` 只能 `proposed`，`owns` 只接受 `explicit`；`tests` 声明不等于通过）；
- 入口不新增工具名：CLI `distill --candidates/--propose/--candidate/--out/--rollback`、
  `graph relations [--type/--status/--basis]`；MCP `context_pocket_distill`（candidates/propose/candidate/
  out/rollback/limit）与 `context_pocket_graph`（`action=relations` + relationType/relationStatus/relationBasis）；
- 测试：`tests/file-relations.js`、`tests/distill-candidate.js`（未批准不落盘、知识层不自动创建、审批与回滚）。

### M4：Yuan 全功能接入与 Relation Ledger

- 先接入 Quan 全量能力并通过单口袋契约重跑，再增加工作区路由；
- `workspace-retrieval/v1`、分口袋快速检索、显式关系扇出与快照隔离；
- Markdown 显式关系源；
- 稳定端点、Pin Policy、生命周期与派生账本；
- 跨口袋查询、分口袋预算与映射测试。

已实现（3.9.5，2026-12-16）：

- 契约 `docs/contracts/relation.v1.md` §7–§8（`knowledge/relations.md` 固定块、`relation-ledger/v1`、
  稳定端点、Pin Policy 映射、生命周期与写入审批）与 `docs/contracts/workspace-retrieval.v1.md`，
  黄金样本 `tests/fixtures/contracts/workspace-retrieval.samples.json` 由 `tests/contracts.js` 校验；
- `lang/lib/relation-source.js`：`relation-source/v1` 固定块解析 / 确定性渲染 / 原子写；只读命令绝不创建
  `knowledge/`，只有显式批准写入才创建；`supersedes` 保留旧块并置 `retracted`；
- `lang/lib/relation-ledger.js`：`relation-ledger/v1` 派生账本（可删重建）；稳定端点用 `ws_`/`pkt_` 稳定 ID
  与 `trustDomain`；Pin Policy 由类型推导（`existence` / `declaration` / `snapshot`）；端点缺失、快照漂移、
  声明锚点漂移只报 `stale`，禁止 `stale → confirmed` 自动转换；删关系源时告警 `RELATION_SOURCE_MISSING`；
- `lang/lib/workspace-relations.js`：`list / ledger / verify / add / confirm / retract / rebind` 共用服务；
  `add / confirm / retract / rebind` 默认预览，`--apply` 缺 `--approve` 报 `APPROVAL_REQUIRED`；`rebind`
  只对 `stale` 生效并生成 `supersedes` 新块；
- `lang/lib/workspace.js` / `diagnostics.js`：`workspace init` / `add` 分配并固化 `workspaceId` / `pockets[].id`，
  旧清单确定性派生；`verify --deep` 报告重复 name / path / id；
- `lang/lib/workspace-retrieval.js`：`workspace-retrieval/v1` 身份绑定（各口袋 `graphRoot + sourceSnapshotHash +
  graph-retrieval/v1`、`annotationDigest`、`ledgerVersion`）；逐口袋直接调用 Quan `runNamedQuery`（含快档与
  fallback），`perPocket` 载荷与 Quan 逐字一致；路由歧义报 `AMBIGUOUS_NODE` 并带候选；仅沿 `confirmed +
  explicit` 关系扇出，弱 / 失效关系只标注；分口袋预算、总 `omissions`（含 `scope:'workspace'`）与 `gaps`；
- 入口不新增命令名 / 工具名：CLI `workspace relations ...`、`workspace query <named-query>`；MCP
  `context_pocket_workspace` 的 `action: "relations"` / `"query"`；Yuan 命令面仍 12 命令 / 48 工具；
- 测试：`tests/workspace-relations.js`（8 例）与 `tests/workspace-retrieval.js`（6 例），含单口袋载荷与
  Quan 同名查询逐字差分、MCP 同口径与错误结构、稳定 ID 迁移、Pin Policy 漂移与禁止自动重绑。

### M5：真实验证与收口

- 脱敏真实项目对照；
- 完整门禁、文档、迁移与回滚说明；
- 只发布实测结论，保留未达标项。

已实现（3.9.6，2026-12-17）：

- 基准脚本（手工，不进 `npm test`）：`tests/profile-fastlane.js`（Xi 追加 / 精确读取 / 最近窗口快慢对照）、`tests/profile-retrieval.js`（100 / 1k / 10k / 100k 节点，`--large` 含 100k / 1M）、`tests/profile-real-project.js`（脱敏真实项目对照）；
- 回滚验证：`tests/rollback.js` 进主套件，锁「删 `assets/graph/retrieval/` → 自动回退全量、业务载荷逐字相同、`rebuild` 逐字节复原」与「全新口袋直接 full-scan」；
- **一跳邻接 `adjacency-range` 接入 Query IR 执行器**（`shared/graph-retrieval.js` / `graph-query.js` / `graph-store-bridge.js`）：Expand 读 `adjacency.bin` CSR 区间，`path` 最短路径 BFS 也走邻接区间（out / in / both），`plan.mode` 区分 `exact-locator+adjacency-range` / `exact-locator+filters` / `full-scan-reference`；`loadRetrieval` 校验 `adjacency.bin` CRC，`readAdjacencyRange` 校验长度 / 偏移 / ordinal 越界；出方向 `8+8×degree`，冻结布局入方向只有 `inSources` 无类型列（`types=null`、`8+4×degree`）；`FilterTo` 只遍历 reached；非等值条件如实 full-scan。100k / 1M 合成图 `evidence-for` 扫描 1 vs 100,000 节点、`ranges=1`、`retrievalBytes=1,028 B`（10k→100k +2.8%）、单次 0.37 vs 173.20 ms，硬门禁达成，载荷 8/8 parity OK；
- **MemoryBench / RelationBench**：`tests/memory-bench.js`（2 条）锁必需证据召回 1.0、禁止证据混入 0、引用完整率 1.0、锚定文本唯一率 1.0、预算 256 B 保留全部硬约束并把裁剪项带 anchor 记入 `omissions`、源变化 `STALE_CAPSULE`；`tests/relation-bench.js`（2 条）锁弱证据 `BASIS_TOO_WEAK`、事件漂移 `SNAPSHOT_CHANGED`、文件改名 `ENDPOINT_MISSING`、`STALE_REQUIRES_REBIND` 禁止自动重绑、显式 `rebind` 生成 `supersedes` 且旧关系 `retracted`、`RETRACTED_TERMINAL`、账本重算 `ledgerVersion` 相同、跨口袋 `trustDomain` 互不相等；`tests/graph-retrieval.js` 新增 `adjacency.bin` CSR 越界 / 截断 / CRC 损坏用例；
- **TaskBench harness**：`tests/task-bench.js`（手工基准，不进 `npm test`）按 §9.1 第三层测「返工轮数 / 补充展开次数 / 完成结果」；`CP_TASKBENCH_CMD` 接任意 stdin/stdout 模型适配器，未配置时只打印 SKIPPED、不产出成功率；`--self-test` 用 stub 验证判分、泄漏拒绝、重答与展开计数共 5 项通过。当前**未接真实模型，故无真实任务成功率**，文档不宣称；
- 真实脱敏项目：`token-dashboard` 副本 10 文件 / 324,251 B，7 条真实日期记录 + README 🔒 → 26 节点 / 9 边 / 8 File 节点，八查询 8/8 载荷一致（6 个 adjacency-range、`active-at` filters、`orphans` full-scan），Yuan `perPocket` 与 Quan 逐字一致；
- 大图压测：`CP_RETRIEVAL_LARGE=1 node tests/run.js retrieval-fixtures` 通过（100k 节点 / 1M 边）；
- 文档：新增 `docs/BENCH-3.9.md`（基准、真实项目、回滚表、MemoryBench / RelationBench、硬门禁 vs 实验目标、未达标项），同步 `ROADMAP.md`、`ARCHITECTURE.md` §9.4、`contracts/graph-retrieval.v1.md`（入方向实现备注）、`README.md`（docs 入口）、`MIGRATION.md`、`FAQ.md`、`COMPATIBILITY.md`、`CHANGELOG.md`；
- 未达标项如实保留：Token 降幅 30% 未达成（capsule 在小口袋上比 pack 大；按维护者 2026-12-17 决定不再作为 3.9 阻塞项）；端到端延迟按查询类型只报单次实测（`filter-claim` 100k 24.91 vs 43.03 ms）；TaskBench harness 已建立并通过 self-test，但未接真实模型，**没有真实任务成功率**；`source-locator` 由 `exact-locator(file 节点) + filters.bin source 等值键` 覆盖，未新增冻结段；`tests-for-claim` / `orphans` / `path` 保持单口袋。

已并入（3.9.7，2026-12-19）：原 3.10 规划「记忆演化与可解释任务推演」整体折进 3.9 系列，不再单独发 3.10。已实现 `memory-lifecycle/v1`、`belief/v1`、`scenario-overlay/v1`、`capsule-diff/v1`、`what-changed/v1`、`task-outcome/v1`、`task-feedback/v1`、`maintenance-proposal/v1`、`graph-dedupe/v1`、`invariant-check/v1` 与 `why-not/v1`，接入 Quan / Yuan 的既有 CLI、MCP 与 `audit` / `scenario` 入口，并完成真实脱敏项目任务反馈闭环与全套门禁；规格、契约与验证记录见 [`docs/PLAN-3.10.md`](PLAN-3.10.md) §12 和 `docs/INVARIANTS.md`。

## 11. P0 / P1 / P2

### P0：3.9 发布必须完成

- Xi 追加 / 最近 / 精确读取快路径及全量差分；
- Query IR 与八查询；
- Quan / Yuan Precision Graph Retrieval：精确定位、关联展开、来源验证、全量对照与大型图基准；
- Yuan 包含 Quan 全部现有及 3.9 新增能力，单口袋契约与 capability 清单校验通过；
- Compact Capsule、覆盖与遗漏审计；
- Distill Candidate 的只读提案与审批写回；
- 文件关系的显式 / 结构 / 候选分层；
- Yuan Markdown 关系源、稳定端点、Pin Policy、禁止自动重绑；
- MemoryBench / RelationBench 与既有全套回归。

### P1：有真实需求再纳入 3.9，否则进入 3.9.x

- MCP 进程内 Xi 解析复用；
- Xi `graph --from <node>` 单跳邻接 JSON 与三版本差分；
- 查询 / Capsule 结果缓存与自适应位图、时间索引调优（基础定位、过滤和邻接读取已在 P0）；
- 模型专用 tokenizer 适配器；
- 更复杂的静态依赖 provider；
- 多轮按需展开策略优化。

### P2：不在 3.9 做

- 符号级因果、自动测试选择：3.11；
- 跨工作区证明包：3.12；
- 跨口袋证据强度传播：不做；
- 表面查询语言、图数据库、常驻向量服务：不做；
- 自动合并冲突、自动遗忘、自动重绑：不做。

## 12. 回滚与停止条件

### 回滚

- Xi 快路径可整体退回全量参考路径，数据不变；
- Capsule 是显式新输出，关闭后旧 `pack` 不变；
- 删除 `assets/graph/retrieval/` 或统一使用 `--no-index` 即可退回全量参考路径，业务结果不变；
- 删除 Relation Ledger 缓存不影响 Markdown 关系源；
- 未批准的 Distill Candidate 不落盘；
- 已批准知识 / 关系写入沿用 ChangeSet 审计和备份，不通过删日志回滚。

### 任一发生即停止对应版本线

- Xi：快路径与全量结果不一致、出现派生写盘、命令 / 工具数膨胀、基线上漂；
- Quan：硬约束被静默省略、旧 `pack` 不兼容、增量与全量结果不一致、索引命中错节点 / 错来源、新增运行时依赖；
- Yuan：缺少任何 Quan 能力、工作区结果与单口袋参考不一致、显式关系只存在 JSON、端点变化后自动重绑、跨口袋弱关系进入证据推理、无法解释的工作区差异；
- 全局：只在合成夹具上宣称真实任务提升，或为了性能数字降低正确性门禁。

## 13. 3.9 完成定义

只有同时满足以下条件，3.9 才可发布：

1. 三个版本各自门禁全绿，既有 3.8 不变量没有回退；
2. Xi 的快、Quan / Yuan 的检索快与上下文省均有可复现基准，且正确性数据同页呈现；
3. 快速检索与全图参考路径的节点、边、来源和遗漏一致，过期 / 损坏索引不会错指；
4. Capsule 每条内容有来源与入选原因，遗漏可见；
5. 沉淀候选可审批、可回滚、可回指原始历史；
6. Yuan 包含 Quan 全量能力，单口袋契约和 capability 清单校验通过；
7. Yuan 显式关系有 Markdown 真相源，所有漂移可解释，自动重绑为零；
8. 默认旧工作流不变，新能力均显式启用；
9. 文档明确哪些数字是硬门禁、哪些只是实验目标；
10. 至少一个真实脱敏项目完成验证，未满足的任务效果项如实保留。
