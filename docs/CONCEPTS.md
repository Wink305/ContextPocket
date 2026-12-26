# 核心概念与术语

先建立心智模型，再看命令。这一页只解释"它是什么、为什么这样、边界在哪"，不重复命令细节。

## 1. 一句话心智模型

> **Markdown 是唯一真相源；其他一切都是可重建的派生层；跨写者的合并只有一个入口；任何"看起来像事实"的东西都要能被核验。**

```mermaid
flowchart TD
  T[真相层<br/>ContextPocket/*.md] --> D[派生层<br/>索引 / 图 / 帧 / 快照]
  D --> R[可删可重建]
  W[写者<br/>人或子智能体] --> S[分片 inbox/agents/*.md]
  S --> M[单点合并 agent merge]
  M --> T
  M --> A[账本与检查点<br/>可离线核验]
```

## 2. 六个必须分清的概念

| 概念 | 是什么 | 不是什么 |
|---|---|---|
| **真相源** | `ContextPocket/` 下的 Markdown（格式 v2） | 不是索引、不是图、不是缓存 |
| **派生数据** | BM25 索引、legacy links 缓存、`assets/graph/` 分段存储、`.ctxpack.md` 回执 | 不是事实；删掉只损失一次重建 |
| **提案** | 子智能体事件、留言、会商纪要、`agent-result/v1` | 不是事实；未合并不可见，合并后也不自动变成真相 |
| **真相写入** | 合并时落 `log.md` 的 T-block、审批后的 ChangeSet、显式 `log append` | 不会由工具自动发生 |
| **快照身份** | `snapshotId` = 投影版本 + Git 提交身份 + 变更摘要 + 记忆摘要 | 不含分支名与 diffStat（可读性信息不是身份） |
| **可证明** | 完整性与漂移可验（回执、帧、证明包、账本链） | 不证明内容客观真实 |

## 3. 术语表

### 口袋与格式

| 术语 | 含义 |
|---|---|
| **口袋（pocket）** | 项目本地 `ContextPocket/` 目录，纯 UTF-8 Markdown |
| **T-block** | `log.md` 里的一轮记录，标题形如 `## T<n> · <gist> · [tags]` |
| **SESSION 行** | `--- SESSION: YYYY-MM-DD ---`，只在日期变化时插入 |
| **WHEN 行** | 紧跟标题的时间行，五种形状；`stated: <用户原话>` 逐字保留不换算 |
| **fix 块** | `## T<n>-fix · ...`，指向被更正的轮次，不参与发号 |
| **CP-EVENT** | `evt_<32hex>` 稳定事件身份；`T<n>` 只管显示顺序 |
| **知识层（K）** | 可选持久节点（quan `knowledge.md`、yuan `knowledge/K-*.md`）；无 Sources 只能是 draft |
| **policy.md** | 可选声明式项目规则，固定算子集合，结果只有 satisfied / violated / unknown |

### 图与证明

| 术语 | 含义 |
|---|---|
| **legacy links 图** | 读取时从 Markdown 派生的关系图，用于检索与 `why` |
| **node-graph/v5** | 类型化断言图：15 节点类型 / 14 边类型，带证据强度、时间轴与溯源 |
| **workspace-graph/v6** | Yuan 的多口袋图：规范层可证明，注记层不可证明但不可删 |
| **canonicalization/v3** | 规范化字节规则；`v4 + v2` 冻结为只读 profile |
| **graph-store/v1** | `assets/graph/` 分段存储（6 段 + `manifest.json`），带 Merkle `graphRoot` |
| **三级验证** | `constructed` / `segment-crc+root` / `deep` |
| **回执（receipt）** | `.ctxpack.md` 内嵌的快照绑定与校验信息；证明完整性与漂移 |
| **CIR** | 上下文中间表示（`cir/v1`），需求面到供给面的编译产物 |
| **帧（frame）** | `context-frame/v1`，编译后的可交付上下文 |
| **覆盖证书** | `coverage-certificate/v1`，逐字段可验的覆盖说明 |
| **证明包** | `proof-packet/v1`（experimental）：最小充分子图 + 包含/排除证明 + 脱敏 + 签名 |

### 协作与权限

| 术语 | 含义 |
|---|---|
| **actor/v1** | 身份模型：`human` / `agent`；人类默认 `owner` + `reviewer`，agent 默认 `contributor` |
| **cap（agent-cap/v1）** | 能力令牌，只收窄不放大；子 cap 由父 cap 委托 |
| **lease** | 租约，绑定 `baseSnapshotId` 与过期时间 |
| **分片** | `inbox/agents/<writerId>.md`，只追加，每条事件一行规范 JSON |
| **journal-event/v1** | 分片里的事件；`eventId` 内容寻址，重试字节相同即幂等 |
| **merge-plan/v1** | 合并计划；动作只有 4 类：`append-block` / `changeset` / `conflict` / `coordinate` |
| **ChangeSet** | 提案态变更记录，需显式审批；合并后状态为 `proposed` 或已批准 |
| **Conflict 节点** | 显式冲突，两个候选都保留，不自动裁决 |
| **守恒** | 每个输入事件恰落入 `applied` / `changeset` / `conflict` / `reject` / `pending` 之一 |
| **读一致性** | `committed` / `own-writes` / `causal` / `bounded-stale(k)` 四种视图 |
| **检查点** | `journal-checkpoint/v1`，覆盖前沿 + 分片摘要 + 未决冲突 + 墓碑；默认签名 |
| **账本包** | `ledger-bundle/v1`，六段哈希链账本，可离线验证 |
| **信任阶梯** | `unsigned` < `self-signed` < `pinned`（`--key` 钉住才算 `okForTrust`） |
| **留言** | `msg:to:<agentId>` 目标的 `assert-note` / `annotate`，属 `4.0-yuan-wb-v1` |
| **会商纪要** | `council-minutes/v1`，强制 `proposalOnly: true`，属 `4.0-yuan-wb-v1` |

### 版本与发布

| 术语 | 含义 |
|---|---|
| **包版本** | `package.json` 的 `version`（如 `4.0-v1`） |
| **数据格式版本** | 口袋 `readme.md` 的 `format:`（`v2`） |
| **展示版本** | `4.0-xi-v1` / `4.0-quan-v1` / `4.0-yuan-v1`；插件 `4.0-yuan-wb-v1` |
| **family** | `edition.json` 的 `family`，必须等于包版本 |
| **门禁** | 发版前必跑的检查集合（lint、verify-eol、sync、tests、smoke 等） |

三个"版本"互不相干：抬包版本不等于抬数据格式版本。

## 4. 五条贯穿全局的规则

1. **只追加，不改写历史。** 更正走 fix 块或审批后的 ChangeSet；合并内核不改写既有 T-block。
2. **派生可删，真相不动。** 删索引、图缓存、回执只损失一次重建。
3. **未合并不可见。** 子智能体写入在 `merge --apply` 之前对普通读不可见。
4. **冲突显式。** 并发不同值必产生 `Conflict`，两个候选都保留。
5. **不自动晋升。** 知识层、决策、红线只能由人审批后写入；证据不足是 `unknown`，不是"通过"。

## 5. 常见误解

| 误解 | 纠正 |
|---|---|
| "改了图就改了记忆" | 图是派生的；改图会在下次重建时被 Markdown 覆盖 |
| "`pack` 给了我上下文，所以这些是事实" | `pack` 给的是带来源的证据集合；证据强度有五档（unknown / inferred / weak / strong / verified） |
| "有签名就不可伪造" | 签名证明来源与完整性；本地哈希链是 tamper-evident，不是 tamper-proof |
| "子智能体说测试通过了" | `passed` 不可自述；宿主重新解析报告并核对摘要后才生成 `Test` 节点 |
| "会商纪要进了记忆" | 纪要只进提案审计清单，不写 `log.md`、不进快照与图 |
| "换版本要迁移数据" | 三版共用 v2 口袋格式，切换不需要迁移 |

> 待补：证据强度五档在真实项目里的典型取值示例（当前只有契约与测试里的定义）。
