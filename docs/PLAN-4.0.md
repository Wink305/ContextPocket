# ContextPocket 4.0 · Proof-Carrying Context（可证明上下文）

> 状态：规划草案 v2（2026-12-19），待维护者拍板；**未改代码、未改版本号、未改既有规划**。
> 基线：3.9.7（`format: v2` / `node-graph/v4` / `canonicalization/v2` / `graph-store/v1` / `receipt v2`）。
> 范围：**完整并入原 3.11（扩展与代码级节点）与 3.12（跨工作区证明包）**，不暂缓、不拆代。
> 依据：`docs/ROADMAP.md` §3/§5/§9/§10；`docs/ARCHITECTURE.md`；`docs/INVARIANTS.md`；`docs/CANONICALIZATION.md`；两轮调研报告（`docs/dev-notes/research/00`–`06`、`10`–`19`）。
> 本文是设计提案；所有新 schema、命令、错误码、预算与里程碑均在 M0 冻结，冻结前可改。

---

## 0. 主张、可证伪命题与边界

### 0.1 一句话

**上下文不是"塞给模型的文本"，而是从项目真相编译出来、带机器可核验证书的产物。**

ContextPocket 4.0 让每一次上下文供给都能被三句话回答：

1. **该给的义务，是否被带锚点的证据解除？** 没有就显式缺口（gap）或停止（STOP），不静默省略。
2. **模型当时实际看到了什么？** 暴露账本逐页记录；可以审计，但不能从今天的记忆反推。
3. **换会话、换模型、换团队之后，这些义务是否仍然成立？** 换模型只重排布局，不改变必须覆盖的义务集合；交接与跨团队验证可离线核验。

对外副标：**Compile it. Prove it. Hand it over.**（编译它，证明它，交给下一个。）

### 0.2 三个转变

| 从 | 到 | 对应部件 |
|---|---|---|
| 检索 + 拼接（`pack` / Capsule 一次性选块裁剪） | **编译 + 证明**：义务 → 证据 → 覆盖 → 布局 → 证书 | Context Compiler、CIR、Coverage Certificate、Layout Engine |
| 单写者 + 锁（`withPocketLock`、撞号 `repair`） | **因果日志 + 集合纯函数合并 + 能力令牌**：并发不同值必显式冲突 | Concurrency Fabric（MemCap / Journal / Merge Kernel） |
| 本机自用、自证式回执 | **可携带、可脱敏、可离线核验的证明包** | Exchange Fabric（`proof-packet/v1`）、单文件 verifier |

### 0.3 三个可证伪命题（4.0 的成败标准）

| # | 命题 | 证伪条件（任一出现即该命题不成立） | 验证 |
|---|---|---|---|
| **F1 档案不变性** | 任意两个都能容纳 pinned 义务的 `model-profile`，在同一快照、同一任务意图下，`covered must` 义务集合**完全相同**；差异只在布局与自由裁量项；装不下即 STOP | 任一 profile 改变了 `covered must` 集合，或裁掉了 pinned 页 | `tests/cir-properties.js` P4、P3；`tests/context-compiler.js` G6 |
| **F2 合并集合性** | `merge(base, ops)` 只依赖 `canonical(base)` 与事件集合：与输入顺序、重复投递、墙钟、时区无关；并发不同值必显式冲突、不选边；事件守恒（无静默丢失） | 乱序/重复投递改变 `outputDigest`；并发不同值被静默裁决；事件丢失 | `tests/merge-properties.js` P1–P12；`tests/agent-race.js` |
| **F3 离线独立可验** | 证书与证明包可在无 ContextPocket、无网络、零依赖的 verifier 中核验；篡改任一字段失败；验证器不调用编译器内部、不信任输入中的 `complete` | 验证必须重跑编译器；或需要信任签发者自报字段；或漏检任一单字段篡改 | `tests/verify-proof-cli.js`、`tests/proof-packet-tamper.js`、`tests/coverage-certificate.js` |

### 0.4 六个不主张（写进 README、发布说明与所有对外文案）

1. **不解除上下文窗口**。窗口仍是硬预算；能承诺的是"约束不被静默丢弃、缺口显式、交接可验证"。
2. **不证明语义正确或模型理解**。只证"相对于一份声明的义务清单，每条义务被带锚点的证据解除，或被显式列为缺失/未知"；语义正确性由人或模型评审并如实记录。
3. **不声称支持所有 Agent**。只列已验证宿主（WorkBuddy、MCP 客户端、CLI）；未验证的宿主写"未验证"。
4. **不承诺对抗式隔离**。威胁模型是**协作式 Agent**（守规矩但会犯错/并发/被提示注入带偏）；本地明文文件上 MemCap 是协议级控制，只能 **tamper-evident**，不能 tamper-proof。
5. **未接真实模型不报成功率、不报"提升 X%"**。结构指标与估算必须标 `estimated`；真实收益只来自预注册的配对实验。
6. **不替代 Markdown / git**。项目内 Markdown 仍是唯一真相源；CIR、缓存、证书、账本都是派生或审计资产。

### 0.5 三个对外名词（其余都是内部词汇）

| 对外名词 | 是什么 | 入口 |
|---|---|---|
| **Context Compiler**（上下文编译器） | 把任务义务与项目真相编译成一次上下文供给；含布局与预算 | `pack --compile`、`frame`、`session` |
| **Context Certificate**（上下文证书） | 一次供给/一次续接的机器可核验声明：`*.ctxcert`（`ctxcert/v1` 信封：frame 摘要 + 覆盖证书 + 可选连续性证书 + 回执摘要 + `cgl`） | `frame certify`、`session continuity` |
| **Context Proof**（上下文证明包） | 可携带、可脱敏、可离线核验的证据包：`*.ctxproof` | `proof export`、`proof verify`、`proof import` |

内部词汇（CIR、CoverageProver、LayoutEngine、MemCap、Merge Kernel、Continuity Kernel、CGL、Evidence Fabric、Exchange Fabric）只出现在架构文档与错误码里；对外只讲"编译器 / 证书 / 证明包"，以及场景词"续接""子智能体协作"。

### 0.6 与 v1 草案的差异（按反馈重写）

| v1 草案 | v2（本文） |
|---|---|
| Context Frame / Session Capsule / Agent Lease 三个原语 + Hai 地基 | **五个核心部件**：Compiler+CIR（含 Layout）、Coverage Certificate、Continuity Kernel、Concurrency Fabric、Exchange/Proof Packet；Frame/Capsule/Lease 降为其中的视图或组件 |
| 没有形式语义与独立验证器 | 义务/覆盖/证书形式定义；`cir/v1` 7 条不变量；独立 `verify()`；F1–F3 可证伪命题；CGL-0..4 逐级绑定命令与测试 |
| 批内按 `(recordedAt, eventId)` 排序 | **单调/非单调切分 + 因果极大值（MV-Register）+ 拓扑序（eventId 决胜）**；`recordedAt` 仅显示；晚到前驱 pending；12 类冲突 + 2 类完整性异常 |
| 3.11 / 3.12 暂缓 | **完整并入**：3.11 → §4（M4），3.12 → §5（M5）；验收逐条映射，不丢项 |
| 无布局/注意力/缓存 | Layout Engine：`layout-plan/v1`、书挡、稳定前缀、诚实指标与 A/B 设计 |
| 安全只有 scope 校验 | MemCap（`agent-cap/v1`）+ 信任格/污点 + 16 类威胁 + 执行点 + 诚实边界表 |
| 里程碑 M0–M5 | **M0–M6**（契约 → 编译器/证书 → 连续性 → 并发 → 证据 → 交换 → 宿主/dogfood/发布），并给出 4.0.x 稳定门 |

---

## 1. 为什么是现在（两轮调研的证据）

> 证据底座：第一轮 `00`–`06`（市场、开源拆解、协议与并发、用户痛点、WorkBuddy/Hai、前沿研究）；第二轮 `10`–`18`（编译器/IR、覆盖证明、操作代数、能力安全、布局缓存、3.11、3.12、连续性内核、红队）。**这是调研纪要，不是已验证的市场结论**；局限见 `00` §5。

### 1.1 窗口变大没有解决记忆问题

Lost-in-the-Middle（2023）与 Chroma《Context Rot》（2025-07，18 个模型）表明：输入越长整体越退化，且位置偏差与干扰项交互；RULER、NoLiMa 进一步显示"大海捞针"通过不代表真实长上下文可用（`06` §1.1、`14` §1）。2026 年主流窗口到 128K–1M，但退化是结构性的——**预算本身是第一约束，少而准优于多而杂**。

### 1.2 行业把记忆做成了检索库/服务，不是可验证的供给层

Mem0 / Zep(Graphiti) / Letta / Cognee 等依赖图库/向量库/常驻服务，写入与合并多交给 LLM 或启发式；平台内置记忆（Anthropic Memory Tool、OpenAI Sessions、Google Memory Bank）把存储、并发、审批留给应用或绑定自家运行时（`02` §2–§3、`06` §2）。**没有任何产品把"可验证的上下文供给 + 子智能体并发 + 跨模型可移植"作为一等对象**（`01`、`06` §5–§6；第二轮 `10` §8、`16` §10 复核仍成立）。

### 1.3 子智能体：隔离有了，共享写没有

MCP（2026-07-28）、A2A v1.0、AG-UI、AP2 都不定义共享记忆的并发写；Claude Code / Codex / Cursor / LangGraph / CrewAI / ADK 等让子智能体各自持上下文、只回传摘要或工件引用，共享状态靠编排者单点写、worktree 或"人肉分配文件所有权"（`03` §1–§2、`04` §四）。文件式记忆（Basic Memory、claude-mem、ai-memory、官方 MCP memory）**全是单写者**（`02` §1）。WorkBuddy 的并行子智能体共享同一 `cwd`（`05` §A）——无协调并发写在本机即可复现。

### 1.4 "可证明的上下文"是空白，而且工程上可落地

`06` §5–§6 把"上下文完备性、子智能体上下文契约、确定性合并、可验证遗忘"列为 2026 未解决问题。第二轮调研确认它不是学术空想：3.9.7 已有 Markdown 唯一真值、`source-anchor/v1`、Merkle 包含/排除证明、`receipt v2`、`graph-store`、`memory-changeset/1`、`intent` 账本与 `review-ledger.jsonl` 哈希链；缺的是**把供给变成编译、把覆盖变成证书、把合并变成集合纯函数、把结论变成可离线核验的证明包**（`10`–`17`）。

### 1.5 用户真实缺口（来自社区证据）

`04` 的 Top 10 痛点中，与 4.0 直接相关的四条：

- 压缩/清空后约束消失、任务重跑（V2EX `1226477`；claude-code #19471、#118185）；
- 自动记忆静默改写索引并删掉红线（claude-code #118557）——**不可控比记不住更痛**；
- 跨会话/跨工具/换模型断片（#118075、#118512、#118065）；
- 并行子智能体写同一份每日 Markdown 无锁（HN `46960549`）。

反向信号同样强："Markdown + git 就够了""等官方内置""自动采集是负资产""子智能体要隔离而非共享全部"（`04` §十）。→ **不做隐式捕获、不做自动改写；先卖"可控、可证"，再卖"省事"。**

### 1.6 WorkBuddy 是现实的第一宿主

本机只读核对确认 WorkBuddy 的扩展面：`.codebuddy-plugin/plugin.json`、`.mcp.json`（stdio）、`SKILL.md`、`hooks/hooks.json`（`PreToolUse` / `UserPromptExpansion` 样例）、并行专家团（`teams/_auto_*/runtime.json` 多成员共享 `cwd`）都存在（`05` §A）。其记忆是个人/会话向（云记忆、用户 `_memory.md` 由产品重写、每日日志无 ID/锚点/去重），应与 ContextPocket **并置而非接管**。

> 本规划的两轮调研本身就是证据：第一轮 6 个、第二轮 9 个并行子智能体共享同一 `cwd`，靠"每人只写一个约定好的新文件"避免了冲突，全部落盘。**人为约定不是机制**——这正是 4.0 要用分片日志、能力令牌与确定性合并制度化的东西。

### 1.7 第二轮 9 份调研的关键结论与落点

| 报告 | 最关键结论 | 架构落点 |
|---|---|---|
| `10-context-compiler-ir.md` | 只有"语义层与后端分离 + 覆盖先于布局 + 分阶段纯函数"同时成立，编译器才不是改名；CIR 是双平面（义务/节点）+ `discharges`，一份 IR 生成 6 种后端 | §3.1、§2.2、§9 |
| `11-coverage-completeness-proof.md` | "完备"只能是**语法覆盖**；语义充分不可判定；证书是帧的附属证明；最大陷阱是虚假安全感；CGL-0..4 必须逐级绑定可验条件 | §3.2、§0.4、§12 |
| `12-memory-merge-algebra-causality.md` | 合并是**事件集合的纯函数**；单调半并半格、非单调半因果极大值（MV-Register）；`ctx` 版本向量 + `base` 读集见证；12 类冲突 + 2 类异常；批内拓扑序，`recordedAt` 只做显示 | §3.5、§10 #15 |
| `13-capability-security-trust.md` | MemCap 是能力令牌不是提示词权限；读/写/合并/审批/导入/委托/撤销执行点默认拒绝；审批身份分离；信任格 + 只增污点；**协作式威胁模型、tamper-evident** | §3.5.8、§6 |
| `14-layout-attention-cache.md` | 布局是确定性纯函数 `(pages, obligations, profile, budget) → layout-plan/v1`；稳定前缀 + 书挡；缓存是前缀精确匹配、尽力而为；未接真实模型只报结构指标 | §3.3 |
| `15-evidence-fabric-3.11.md` | Provider ABI 补 `abi/entry/limits`，worker 隔离 + 10 个错误码 + 8 条套件；Symbol 恒 weak；`verifies` 只来自实际摄入；`test-select` 保守；并行投影经统一 Merge Kernel；建议 `node-graph/v5` | §4 |
| `16-exchange-fabric-3.12.md` | 证明包是"可携带的上下文/结论/来源证明"；`graphRoot` 是交付子图根、`sourceGraphRoot` 签名覆盖；包含/排除证明 + 污点闭包脱敏 + 域分离 Ed25519；导入只写导入区；v5 `Conflict` 节点统一 `merge-conflict/v1` | §5、§3.6 |
| `17-continuity-kernel.md` | 任务是一等对象：`task-state/v1` 是 `log.md` 显式 T-block 的确定性投影，checkpoint 只钉指针不复制状态；控制问题 + 引用必须已被暴露；证书只做结构验证 | §3.4 |
| `18-redteam-architecture.md` | 上一版是工程路线图不是架构；PCCF 应收敛为一条可证伪主张；五个核心部件 + 三名词 + 三个杀手演示；反对词汇通胀与"证明剧场" | 全文；§0、§14 |

---

## 2. 第一性原理与形式语义

### 2.1 总架构：一条编译流水线，三个支撑面

```text
Truth Substrate（唯一真值）
  ContextPocket/*.md（format v2）+ node-graph（v5）+ source-anchor/v1 + Merkle + receipt
        │  snapshot（只读、内容寻址：snapshotId / memoryDigest / graphRoot）
        ▼
┌──────────────────────────── Context Compiler（核心 1）────────────────────────────┐
│ P1 lower → P2 resolve → P3 link → P4 type → P5 cover → P6 rank → P7 budget →       │
│ P8 layout → P9 prove                                                               │
│ 需求面：obligation/v1（义务）  供给面：cir/v1 节点  连接：discharges              │
│ 后端：prompt / frame / lease / session / proof-packet / agents-md                 │
└───────────────┬───────────────────────────┬──────────────────────────┬─────────────┘
                │ Coverage Certificate      │ Layout Plan              │ Exposure Ledger
                ▼                           ▼                          ▼
      coverage-certificate/v1       layout-plan/v1            frames.jsonl（哈希链）
      （核心 2；独立 verify）       （§3.3；不改覆盖）        + frame audit 四态
                │
                ▼
      Continuity Kernel（核心 3）── task-state/v1 / continuity-certificate/v1 / .ctxsession.md
                │
                ▼
      Concurrency Fabric（核心 4）── agent-cap/v1 → journal-event/v1 → Merge Kernel
                │                    （单调 join + 因果极大值 + 冲突对象 + merge-proof）
                ▼
      Evidence Fabric（原 3.11）── provider-abi/v1 → Symbol/Test 节点 → test-select → 并行投影
                │
                ▼
      Exchange Fabric（核心 5 / 原 3.12）── proof-packet/v1（.ctxproof）
                （最小充分子图 + 包含/排除证明 + 脱敏 + Ed25519 + 离线 verifier）
                ▲
       Trust & Governance Spine（横切）── actor/v1 / 密钥 / 审批 / 撤销 / 信任格 / 污点 / 账本 / Hai 角色
```

**编译循环里没有 LLM、没有时钟、没有随机数。** 语义检索 provider 只能进入自由裁量候选，不得解除 `must` 义务，摘要进缓存键与 provenance（§3.1）。

### 2.2 需求面、供给面与解除关系

**义务 `obligation/v1`**（需求面，由规则确定性派生，不依赖检索结果）：

```json
{ "id": "ob_<16hex>", "kind": "constraint|decision|evidence|failure|procedure|test|symbol|assumption|disclosure|redaction",
  "modality": "must|should|may", "statement": "…",
  "source": { "kind": "absolute|requirement|lease|intent|policy|redaction", "anchor": {}, "eventId": "…" },
  "match": { "by": "eventId|anchor|path|test-verifies|edge", "value": "…" },
  "threshold": { "minStrength": "confirmed|inferred|weak", "minSources": 1, "tests": true },
  "status": "pending|covered|partial|gap|debt", "dependsOn": ["ob_…"] }
```

**节点 `cir/v1`**（供给面，只存在于编译内存与可删缓存，不落盘为真相）：

| kind | Capsule 兼容槽位 | 典型来源 | 强度上限 | 可解除的义务 |
|---|---|---|---|---|
| `constraint` | `hardConstraints` | `absolute.md` 红线、`[veto]`、租约硬约束 | `confirmed` | `constraint` |
| `requirement` | `decisions` / `hardConstraints` | `requirements.md`、任务验收 | `confirmed` | `constraint` / `decision` |
| `decision` | `decisions` | ADR | `confirmed` | `decision` |
| `fact` | `directEvidence` | T-block、`memory-ir/2` | `confirmed` / `inferred` | `evidence` / `decision` |
| `assumption` | `assumptions`（新增） | 显式假设、`uncertain` | `inferred` | 仅 `disclosure` |
| `failure` | `gaps` / `hardConstraints` | 未解决 `[failure]` | `confirmed` | `failure` |
| `procedure` | `directEvidence` | `state.md`、已知坑 | `confirmed` | `procedure` |
| `evidence` | `directEvidence` | 源文件、提交、测试结果 | `confirmed` / `weak` | `evidence` |
| `test` | `testsAndFiles` | 3.11 摄入的 JUnit/TAP/coverage | `confirmed`（仅摄入）；声明恒 `weak` | `test` |
| `symbol` | `testsAndFiles` | 3.11 符号 provider | 恒 `weak` | `symbol`（弱证明） |
| `conflict` | `conflicts` | 开放 `Conflict` / 成对 `refutes` | `disputed` | 不解除；阻塞 `evidence` |
| `hypothesis` | `gaps` | 无锚定文本、overlay | 恒 `hypothetical` | 永不解除 |
| `question` | `gaps` | `[open-question]`、缺失证据 | — | 不解除 |
| `note` | 无 | 未知 kind 的兜底 | 来源上限 | 永不解除 |

**解除（discharge）**：`obligation --discharges--> node(s)`。匹配优先级：直接锚点（`eventId` / `anchor` / `path` / `test-verifies` / 图边）> 闭包（`supports` / `implements` / `verifies` / `constrains`，≤ 3 跳）> 弱证明。**禁止关键词重叠、向量相似度、LLM 判断**。无有效锚点的候选只能成为 `hypothesis` 或 `question`。

### 2.3 语法覆盖 vs 语义充分

| 断言 | 性质 | 怎么得到 | 能否进证书 |
|---|---|---|---|
| 某义务有入帧锚点且锚点在快照中 | 可证明 | Merkle 包含证明 + 帧页绑定 | 能（`coveredBy`） |
| 某义务缺证据 / 被预算裁剪 / 被策略排除 | 可证明 | `missing[].reason` + 规则 | 能（`missing`） |
| 某期望节点不在图里 | 可证明（限该 id） | 排除证明；不代表"没有别的证据" | 能（标 `unknown` 边界） |
| 答案正确 / 证据被模型采用 | **不可证明** | 需模型实验与引用审计 | 不能；另报实验指标 |
| 义务集无漏项 | 相对可证明 | 规则集封闭 + 黄金样本 + 审计 | 只标 `rulesHash`，不宣称绝对 |

`verdict` 三值：`complete`（语法覆盖无缺失且无 `unknown`）｜`incomplete`（有显式缺失）｜`unknown`（义务无法派生、锚点无法校验或强度不足）。`complete` 布尔仅在 `verdict === "complete"` 时为 `true`。

### 2.4 读一致性模型（`consistency/v1`）

"加锁"不是语义。4.0 给 Agent 可声明、可用 litmus 测试验证的观察保证：

| 模式 | 保证 | 机制 | litmus 测试 |
|---|---|---|---|
| `committed`（默认） | 读已提交快照；未合并事件不可见 | snapshot + 读隔离（不变量 17） | 写者未 merge，任何读者不可见 |
| `own-writes` | 读己之写 | 分片前缀 + 快照合并视图 | 自己 `append` 后 `agent inbox` 可见，他人不可见 |
| `causal` | 看到 e 就看到 e 的全部因果前驱 | 版本向量 `ctx` 的 `≺` 判定 | 若 e₂ 可见且 e₁≺e₂，则 e₁ 必可见 |
| `bounded-stale(k)` | 最多落后 k 个合并批次 | 检查点/批次号 | 跨 clone 延迟合并时显式标注 `stale ≤ k` |

默认 `committed`；跨机不承诺实时一致；读己之写只在**自己的分片**；任何模式都不得让未合并事件进入 `pack` / `search` / `preflight` / 图。

### 2.5 证明对象一览

| 对象 | schema | 内容 | 谁验证 | 离线 | 进真相？ |
|---|---|---|---|---|---|
| 暴露帧 | `context-frame/v1` | 页、锚点、omissions、gaps、coverage、profile | `frame verify` / 独立 verifier | 是 | 否（账本） |
| 覆盖证书 | `coverage-certificate/v1` | 义务、coveredBy（含包含证明）、missing、verdict | 独立 `verify()` | 是 | 否（可嵌入证明包） |
| 连续性证书 | `continuity-certificate/v1` | 控制问题、答案、引用锚点、6 项结构校验 | `session continuity` | 是 | 否（可嵌入证明包） |
| 合并证明 | `merge-proof/v1` | 内核版本、base/ops 摘要、ruleTrace、outputDigest | 重放 `merge` | 是 | 否（账本） |
| 证书信封 | `ctxcert/v1`（`*.ctxcert`） | frame 摘要 + 覆盖证书 + 可选连续性证书 + 回执摘要 + `cgl` | `frame certify --verify` / 独立 verifier | 是 | 否 |
| 证明包 | `proof-packet/v1` | 子图 + 包含/排除证明 + 脱敏 + payload + 签名 | 单文件 verifier | **是** | 否（导入只写导入区） |
| 回执 | `receipt v2`（保留）/ `context-compile-receipt/v1` | 图根、包含证明、证书摘要、CGL | `verify-receipt` | 是 | 否 |

---

## 3. 五个核心部件

### 3.1 核心部件一：Context Compiler 与 CIR（`cir/v1`）

**定义**：输入 `CompileRequest = (intent, snapshot, profile, policy, backend)`，输出 `CompiledContext = { cir, layout, certificate, diagnostics, contextDigest }` 或 `Stop(diagnostics)`（STOP 时仍出证书，列出全部未解义务与原因）。

**七条不变量**（每条有独立测试）：

- **C1 真值非创造**：CIR 不产生无锚点、无来源的文本。
- **C2 义务完备**：每条 `must` 义务必属 `covered / gap / debt` 之一；`covered` 必须有到有效锚点的 discharge 证明。
- **C3 预算安全**：pinned 永不裁剪；`pinned cost > capacity` 即 STOP。
- **C4 确定性**：同输入同字节（无时钟、无随机、无 locale 依赖）。
- **C5 模型档案不变性**：`covered must` 集合与 profile 无关（F1）。
- **C6 后端不干涉**：布局不改覆盖证书；有损变换只作用于自由裁量节点且显式声明。
- **C7 可重建**：CIR、缓存、证书全是派生数据，删除不丢事实。

**九个 pass**（每个 pass 必须是纯函数，且有至少一条独立不变量测试；上限 9 个，超过即合并）：

| # | pass | 输入 → 输出 | 确定性规则 | 主要诊断码 |
|---|---|---|---|---|
| P1 | `lower` | intent + policy + lease → obligations + QueryPlan | 封闭模板；按 `(kind 序, id)` 排序；红线强制 `must`；意图约束须有锚点或 `caller-supplied` | `INTENT_INVALID`、`INTENT_CONSTRAINT_UNANCHORED`、`POLICY_UNKNOWN` |
| P2 | `resolve` | QueryPlan + snapshot → candidates | 只读快照真值图 + 既有查询；按锚点身份 + 规范文本去重；快档检索只进自由裁量并标 `origin.fastPath` | `ANCHOR_MISSING`、`ANCHOR_STALE`、`SNAPSHOT_MISMATCH` |
| P3 | `link` | candidates + 图/lineage → 边、状态、有效窗口 | 以 `asOf` 切片；`supersedes/corrects` 关闭旧节点；`refutes` 成对；provider 边不超 `maxStrength` | `SUPERSEDES_AMBIGUOUS`、`CONFLICT_UNPAIRED`、`STRENGTH_OVERFLOW` |
| P4 | `type` | 节点 → 槽位、强度、资格 | 无锚点 → `hypothesis`；未知 kind → `note`；`symbol` 恒 `weak`；`conflict` 恒 `disputed`；信任域校验 | `UNANCHORED_CLAIM`、`TRUST_DOMAIN_VIOLATION` |
| P5 | `cover` | obligations × CIR → discharges + gaps + verdict | 匹配优先级：直接锚点 > 闭包（≤3 跳）> 弱证明；强度不足 → `partial`；`must` 未覆盖 → gap，除非 `--accept-gap` 记 debt（带 actor + 理由）；开放冲突阻塞 `evidence` | `HARD_OBLIGATION_UNCOVERED`、`EVIDENCE_TOO_WEAK`、`UNRESOLVED_CONFLICT`、`REDACTION_UNPROVEN` |
| P6 | `rank` | 自由裁量候选 → 全序 | 定点整数加权（相关度、强度、理由优先级；时间仅显式分量）；同分按节点 id 码点序 | `RANK_TIE`（info） |
| P7 | `budget` | 全序 + profile → pinned / included / omissions | **先 pin 后预算**；pinned 超容量即 STOP；其余按序贪心；未入者写 `reason ∈ {budget, policy, superseded, stale}` | `PROFILE_INVALID`、`HARD_CONSTRAINT_OVER_BUDGET`、`HARD_CONSTRAINT_OMITTED` |
| P8 | `layout` | included + profile + backend → 字节/JSON | 后端注册表封闭；pinned 全量渲染；有损变换只作用自由裁量并标 `truncated: true` | `BACKEND_UNSUPPORTED`、`LAYOUT_INVALID`、`PINNED_TRUNCATED` |
| P9 | `prove` | 全部 → 证书 + `contextDigest` + diagnostics | 规范化 JSON；证书绑定快照/规则/意图/档案/义务/入出集合/输出哈希；可选签名 | `CERTIFICATE_INVALID`、`OUTPUT_DIGEST_MISMATCH` |

```text
compile(req):
  obl  = lower(intent, policy, lease)          # 需求面
  cand = resolve(obl, snapshot)                # 供给候选（只读）
  cir  = type(link(cand, snapshot))            # 语义层
  cov  = cover(obl, cir, policy)               # 覆盖：先于预算封口
  if cov.verdict == STOP: return stop(obl, cir, cov)
  fit  = budget(rank(cir, cov), cov, profile)  # 先 pin 后裁
  if fit.verdict == STOP: return stop(obl, cir, cov, fit)
  out  = layout(fit, profile, backend)         # 布局不改覆盖
  return { cir, out, cert: prove(obl, cov, fit, out), diagnostics }
```

**六种后端（同一 IR）+ 一种兼容后端**：

| 后端 | 容量模型 | 产物 | 有损策略 | 消费者 |
|---|---|---|---|---|
| `prompt` | `effectiveTokens`（`codepoint-v1` 估算） | Markdown/XML 提示 | 仅自由裁量摘录可截断并标记；pinned 全量 | `pack` / `handoff` / 模型调用前 |
| `frame` | 同上 | `context-frame/v1` | 除 `omissions` 外无有损 | 暴露账本、`frame audit` |
| `lease` | 子智能体预算 | `agent-cap/v1` + scope 过滤的 CIR 切片 | 只过滤自由裁量证据；红线永远入帧 | `agent dispatch` |
| `session` | 目标模型 profile | `.ctxsession.md` | 任务态每项须带锚点；不引入模型自由文本 | 跨会话/跨模型续接 |
| `proof-packet` | 无预算（不是 prompt） | `proof-packet/v1` | 脱敏产生排除证明；不截断 | 跨工作区验证方 |
| `agents-md` | 静态预算 | AGENTS.md 片段 | 只放稳定 pinned 项 | 仓库静态入口 |
| `capsule`（兼容） | 同 `prompt` | `context-capsule/v1` 七区块 | **必须逐字节复现现行 `buildCapsule`**（差分锁） | 旧命令默认路径 |

**增量缓存**：键 = `sha256("cir-cache/1\0" + pass + "\0" + passVersion + "\0" + ruleVersion + "\0" + canonicalJson(inputDigests))`；条目 `{key, inputDigests, outputDigest, output}`，读时重算 `outputDigest`，不符即丢弃重算；源文件变 → P2 起失效；profile 变 → 仅 P7–P9；backend 变 → 仅 P8–P9；`ruleVersion` 变 → 全失效；缓存位于 `.contextpocket/cache/cir/`（派生层，不进快照，Xi 无缓存）。

**模型档案 `model-profile/v1`**：只进入 P7–P9，不进入 lower/resolve/link/cover。字段：`id, contextTokens, effectiveTokens, safetyRatio, costModel, supportsTools, supportsAnchors, jsonOnly, prefersCompact, cache{…}, layout{…}`。仓库不硬编码厂商窗口；未知 profile 报 `PROFILE_INVALID`，不静默回退。

**明确不做**：CIR 落盘为真相；编译循环调用 LLM/时钟/随机；语义 provider 解除 `must`；布局重排 pinned；后端改覆盖。

**放弃条件（任一成立即停止编译器抽象，退回 Capsule + 直连 pack）**：① 真实后端长期只有 `prompt` 一个；② 合并到 6 个 pass 以下时 C2/C3/C5/C6 任一不变量无法保持；③ 覆盖证明必须依赖编译器内部才能验证；④ CIR 必须持久化为项目文件才能用；⑤ 编译使默认路径 p95 明显变慢且缓存破坏确定性。

---

### 3.2 核心部件二：Coverage Certificate 与 CGL

**义务派生（只读快照，确定性，不调用 LLM）**：

| 来源 | 派生规则 | 默认优先级 |
|---|---|---|
| `requirements.md` | 状态为 open/进行中且与任务范围相交的 `R*`；done/cancelled 不派生 | P1；阻塞项 P0 |
| `absolute.md` 红线 / `[veto]` | 全部生效红线（全局，与任务是否相交无关） | P0 |
| `decisions.md` ADR | accepted 且影响变更路径或任务域；被 `supersedes` 的不派生 | P1 |
| 未决问题 / 阻塞 | `state.md` 的 `[?]`、未解决 `[failure]`、`task-outcome` openQuestions | P0（阻塞）/ P1 |
| 测试声明 | `Test --verifies--> Claim/需求`；失败测试 P0；`unknownCoverage` 记 gap | P1 / P0 |
| 变更文件 | 相对基线的每个路径 → `File` 节点 + 直接约束 | P1 / P2 |
| 冲突 | 未解决 `Conflict` / 成对 `refutes` | P0 |

按 `(kind, source.eventId)` 去重；`dependsOn` 未覆盖则父义务不得 `covered`；P2 仅作上下文。**模型提出的义务只能进入提案区并标 `unverified`，不得进入 `obligations[]`**（对应"LLM 不能改事实"）。

**证书 `coverage-certificate/v1`**：

```json
{ "schema": "coverage-certificate/v1", "certId": "cert_<24hex>",
  "frameId": "frame_<24hex>", "frameDigest": "sha256:…",
  "taskId": "task_…", "queryDigest": "sha256:…",
  "snapshot": { "sourceSnapshotHash": "sha256:…", "graphRoot": "sha256:…", "leafCount": 1234 },
  "ruleset": { "id": "coverage-rules", "version": "1", "rulesHash": "sha256:…" },
  "generator": { "name": "contextpocket", "version": "4.0.0" },
  "obligations": [ { "id": "ob_…", "kind": "redline|…", "priority": "P0", "source": {}, "match": {}, "dependsOn": [] } ],
  "coveredBy": [ { "obligationId": "ob_…", "anchor": {}, "pageIndex": 2, "framePageHash": "sha256:…",
      "proof": { "kind": "inclusion", "nodeId": "claim:…", "leafHash": "sha256:…", "index": 7,
                 "siblings": ["sha256:…"], "leafCount": 1234 },
      "reason": "constraint-anchor|direct-hit|test-verifies|decision-linked" } ],
  "missing": [ { "obligationId": "ob_…", "reason": "no-evidence|omitted-budget|omitted-policy|unknown",
      "detail": "…", "resolvableBy": ["expand:file:src/a.js"], "minimalSet": ["node:claim:…"] } ],
  "coverage": { "total": 7, "covered": 5, "missing": 2, "ratio": { "num": 5, "den": 7 } },
  "verdict": "incomplete", "complete": false,
  "assumptions": ["syntactic coverage only; not semantic sufficiency"],
  "certDigest": "sha256:…" }
```

- `certId = "cert_" + sha256(canonicalJson(cert 去掉 certId 与 certDigest))` 前 24 位；**比例用整数比**（禁浮点）；同一快照 + 查询 + 预算 + 档案 + 规则集 → 同一证书。
- **独立验证步骤**（验证器是确定性代码，不是模型）：① 重算 `certDigest/certId`（不符 → `CERT_TAMPERED`）；② 校验 `rulesHash` 属于信任规则集（`CERT_RULES_DRIFT`）；③ 重算帧摘要与 `frameId`（`CERT_FRAME_MISMATCH`）；④ 对每条 `coveredBy` 验包含证明 + `framePageHash` + `excerptHash` + 匹配规则（`CERT_INVALID_PROOF` / `CERT_ANCHOR_MISMATCH`）；⑤ 若提供快照与规则集则**重算义务集**比对（防漏项）；只给证书时标 `verificationLevel: self-contained`，不升格；⑥ 核对 `missing` 与帧的 `omissions/gaps` 一致；`unknown` 永不计入覆盖；`verdict/complete` 由验证方重算；`complete=true` 但有缺失或 unknown → `COVERAGE_OVERCLAIM`；⑦ `no-evidence` 可附排除证明，但只证"该 id 不在根下"，不证"不存在其他证据"。
- **缺口最小化**：复用 `why-not/v1` 的最小翻转集思路，返回使某义务变 covered 的最小候选集 `minimalSet` 与 `resolvableBy`。
- **判定优先级 STOP > ASK > GO**：

| 情形 | 判定 | 码/结果 |
|---|---|---|
| 全部义务覆盖（或仅 P2 缺失） | GO | `complete`（仅 P2 缺失时 `verdict=incomplete`） |
| P0 缺失（任何原因） | STOP | `MISSING_HARD_CONSTRAINT`，不得裁剪红线 |
| P1 `omitted-budget` 且存在 `resolvableBy` | ASK | `BUDGET_INSUFFICIENT_FOR_REQUIRED_EVIDENCE` |
| P1 `no-evidence` / `unknown` | ASK（策略要求时 STOP） | `REQUIRED_EVIDENCE_MISSING` / `EVIDENCE_STRENGTH_INSUFFICIENT` |
| 证书/证明/帧校验失败 | STOP | `CERT_TAMPERED` / `CERT_INVALID_PROOF` / `CERT_FRAME_MISMATCH` |
| 快照或规则集变化 | STOP（重建，不修补） | `CERT_STALE` / `CERT_RULES_DRIFT` |

**上下文保证等级 CGL-0..4**（逐帧、逐规则集、逐义务集有效；**过程保证，不是结果保证**）：

| 等级 | 名称 | 机器可验条件 | 验证命令 | 不能宣称 |
|---|---|---|---|---|
| CGL-0 | 无来源注入 | 无 | — | 任何可追溯性 |
| CGL-1 | 有来源 Capsule | 每条内容有 `source-anchor/v1`；`sourceHash`/`excerptHash` 校验通过 | `pack --capsule --verify-anchors` | 完整、无遗漏 |
| CGL-2 | 帧 + 暴露回执 | `frameId`/链可验；回执 `graphRoot`/包含证明可验；`frame audit` 四态可用 | `frame verify --level 2` | 任务所需证据已齐 |
| CGL-3 | 覆盖证书 | CGL-2 + `coverage-certificate/v1` 独立验证通过；义务集重算一致；`coveredBy` 均有包含证明与页绑定；`missing` 显式；无 `unknown` 冒充 | `frame verify --level 3` | 语义充分、答案正确 |
| CGL-4 | 跨模型连续性证明 | CGL-3 + `session-capsule` + `continuity-certificate` 通过；不同 profile 重编译的 P0 覆盖差为 0；帧链连续 | `session continuity --verify --level 4` | 模型理解一致、质量不降 |

CGL 字段写入证书与回执（`cgl: 3`），**不跨口袋继承**；对外发布必须同时公布**虚假完备率**（证书 `complete` 但答案错误或引用不支持的比率）——未接真实模型前只报结构测试中的植入反例通过率（要求 `complete=true` 计数为 0）。

**攻击与防线（摘要）**：义务派生漏项 → 规则集封闭 + `unknown` 兜底 + 人工审计入口；证据错配 → 只用 eventId/锚点/路径/图边匹配，禁语义相似度；语义充分但形式不覆盖 → 接受保守误报，用显式锚点补链而非放宽匹配；形式覆盖但语义错误 → 快照绑定 + 冲突义务 P0 + 强度门槛，证书不背书正确性；证书重放 → 绑定 `frameId/frameDigest/snapshot/queryDigest/rulesHash`；义务膨胀 → 义务仅来自受信任源，P0 红线不可删；模型伪造义务/证书 → 无写权限 + 验证器独立重算。

---

### 3.3 Layout Engine：注意力与缓存感知布局

**定位**：位于 Coverage Prover 之后、渲染之前的确定性纯函数 `(pages, obligations, profile, budget) → layout-plan/v1`。**只改顺序与缓存属性，不新增/删除义务，不改覆盖集合，不解除窗口约束**；硬约束超限仍 `REFUSE`。

**槽位（默认顺序）**：

| slot | 内容 | 缓存属性 | 预算角色 |
|---|---|---|---|
| `stable_prefix` | 工具定义、输出格式契约、项目级不变规则、长期 ADR 摘要 | cacheable / stable | 缓存锚点 |
| `pinned_head` | 硬约束**全量**（含理由与锚点） | cacheable / stable | 永不裁剪 |
| `evidence_body` | 决策、直接证据、测试结果、文件锚点 | cacheable / session-stable | 按分排序，可压缩 |
| `gaps_omissions` | 缺口、遗漏、冲突（逐项列出） | cacheable / semi-stable | 永不裁剪 |
| `pinned_tail` | 硬约束**精简版**（仅 `severity=hard` 且适用当前任务；id + 祈使句） | cacheable / stable | 可裁（≤ 总预算 15%） |
| `dynamic_tail` | 当前任务、diff、最近轮次、易变测试结果 | dynamic | 受 reserved 约束 |
| `footer` | 回执指针、planId、账本哈希 | dynamic | 固定小段 |

缓存断点放在 `pinned_head` 之后与 `pinned_tail` 之后：整段 `[stable_prefix … pinned_tail]` 构成可缓存前缀，仅 `dynamic_tail` 与 `footer` 每次变化。

**算法要点**：规范化输入（无时间戳/随机）→ 划分稳定性 → 定点整数评分（相关度 4500 / 近因 2000 / 强度 2000 / 锚点覆盖 1500，同分按 `sha256(anchor+content)`）→ 多样性保底 → 冲突置 `evidence_body` 末尾 → 可选书挡（`maxRepeat=2`，≤15%，仅硬约束）→ 裁剪顺序 `[oldestTurns, lowScoreEvidence, tailRepeat, compressEvidenceToAnchors]`，硬约束/缺口/footer 永不进入 → 不变式校验（义务集合在布局前后相等；`pinned > budget` 返回 `REFUSE`）→ `planId = sha256(canonicalJson(plan))`。

**默认策略（诚实优先）**：`pack` 默认路径不经过布局，输出逐字节不变；`--layout` opt-in。布局内 `stable_prefix` 默认开启；**书挡（bookend）在真实 A/B 通过前默认关闭**（`layout.bookend=false`），因为"书挡提升遵守率"目前只是假设（H）；profile 可显式开启。

**指标（结构指标全部可复算；缓存命中为估算，必须标 `estimated`）**：`pinnedPresence`（必须 1.0）、`stablePrefixRatio`、`prefixStabilityAcrossCalls`（相邻调用共同前缀比，门禁 ≥0.9）、`estCacheHitTokens`（按 profile 的 `minPrefixTokens/blockTokens` 对齐）、`estCostMult`、`positionRisk`（启发式，仅内部排序）、`layoutDeterminism`（重复运行与打乱输入页顺序 `planId` 不变）。

**真实 A/B（可选，需适配器）**：2×2 因子（bookend ∈ {off,on} × stablePrefix ∈ {off,on}），四类任务各 ≥20 题；硬约束遵守率用 lint/测试/正则**程序化判定**，不靠 LLM 打分；配对 bootstrap 95% CI；预注册最小有意义效应（如 +5pp）；负结果照报。未接真实模型只报结构指标与 stub 自测。**停止条件**：A/B 无效应 → 默认关闭书挡；`prefixStabilityAcrossCalls < 0.9` → 停止宣称缓存收益；尾部重复使 `estCostMult` 高于无书挡基线 → 自动降级。

**跨模型**：窗口、tokenizer、缓存语义、TTL、计费倍率全部收进 `model-profile/v1` 数据文件，代码不出现厂商标识；未知缓存模式自动降级为纯位置策略；前缀哈希基于规范化字节而非 token。

---

### 3.4 核心部件三：Continuity Kernel

**定位**：把**任务**变成有身份、有生命周期、有证据锚点、有义务账本、可校验的一等对象。不新增任务真相文件：任务事件是 `log.md` 中带 `CP-TASK: task_xxx` 的 T-block；`task-state/v1` 是确定性投影（可删可重建）；`.ctxsession.md` 是可移植续接产物。

**四层，避免双真值**：

| 层 | 载体 | 谁写 | 性质 |
|---|---|---|---|
| 事实层 | `absolute.md` / `state.md` / `requirements.md` / `decisions.md` / `log.md` T-block | 人、显式命令、经审批的 agent | 唯一真值 |
| 任务事件 | 带 `CP-TASK` 的 T-block：`[task-open] [checkpoint] [resume] [block] [gap-accept] [abandon]` | 仅显式命令（`--record`；默认只读） | 事实层的一部分 |
| 任务投影 | `task-state/v1`（内存或 `.contextpocket/cache/sessions/<taskId>.json`） | 确定性派生 | 可删可重建，不是真相 |
| 运行时帧 | `context-frame` + 暴露账本 | 编译器派生 | 运行时视图 |

**身份**：`taskId = "task_" + sha256(pocketId + ":" + openEventId).slice(0,12)`；`openEventId` 复用 CP-EVENT。**checkpoint 只钉指针不复制状态**：`checkpointId = "ckpt_" + sha256(canonical({taskId, cursor, sourceSnapshotHash, profileId, capsuleHash})).slice(0,16)`；同输入重放同一 ID，去重不重复写 T-block。

**`task-state/v1` 字段**：`goal / acceptance[] / obligations[] / scope / lifecycle / plan.nodes[] / decisions[] / openQuestions[] / attempts[] / artifacts[] / filesInPlay[] / nextActions[] / causal{openEvent,lastCheckpoint,resumeOf,frames[],leases[]} / gaps[] / budget`。**锚点规范**：`evt:<eventId>`、`evt:<eventId>#decisions`、`req:R3`、`adr:D7`、`abs:A2`、`state:next#1`、`t:<eventId>/T12`、`file:<path>@sha256:<hex>`。**任何条目锚点无法在快照解析 → 不进入投影并记 `GAP(UNANCHORED)`**，绝不静默编造。

**状态机**：`created → running ⇄ checkpointed`；`running → blocked ⇄ running`；`checkpointed → completed | abandoned`。仅显式事件触发迁移。`checkpoint` 不改写事实，只追加事件。

**Resume 协议（默认只读）**：

```text
resume(file.ctxsession.md, profile, answers?):
  verify capsuleHash / schema                          else STOP TAMPERED / UNSUPPORTED_SCHEMA
  snap = memorySnapshot(); st = deriveTaskState(taskId, snap)
  if st.causal.lastCheckpoint != doc.checkpointId:
      d = whatChanged(doc.snapshotHash, snap)
      触及 pinned 或锚点消失 → STOP STALE_SESSION / PINNED_DRIFT
      否则继续，diff 全量列出（ASK 级提示）
  if heads(st) > 1 → STOP TASK_FORKED（列出各 head，要求 --from）
  frame = compileFrame(st, profile)
  if pinnedTokens > usableBudget → STOP PINNED_OVER_BUDGET（绝不裁剪 pinned）
  diff = frameDiff(doc.frameId, frame)
  if diff.removed ∩ pinned ≠ ∅ → STOP PINNED_LOST（编译器缺陷，拒绝出帧）
  qs = deriveControlQuestions(st)
  if answers: cert = verifyContinuity(qs, answers, snap, st, frame)
              cert.result != pass → ASK/STOP CONTINUITY_FAILED
  return { frame, diff, questions, certificate }
```

**控制问题（确定性派生，五类）**：`hard-constraint`（全部 pinned 义务 + 红线）、`decision`（accepted 且 affects 命中 `filesInPlay` 的 ADR）、`open-question`（blocking）、`failed-attempt`（failed/rejected，防止重走被否决方案）、`next-step`（最近 checkpoint 的 nextActions）。同快照 + 同任务过滤 → 题目字节确定；按 `(kind 优先级, anchor)` 排序。

**`continuity-certificate/v1` 六项结构校验**：`COVERAGE`（每题有答）、`ANCHOR_EXISTS`（`ANCHOR_NOT_FOUND`）、`ANCHOR_IN_SCOPE`（`ANCHOR_OUT_OF_SCOPE`）、`GROUP_COVER`（每组 expectedAnchors 命中 ≥ minCitations）、**`CITATION_EXPOSED`**（引用锚点必须出现在本次帧的暴露账本，否则 `CITATION_NOT_EXPOSED`——抓"凭旧记忆编造"）、`HASH_BIND`（绑定 `frameId/checkpointId/snapshotHash/profile/model`，任一变化即失效）。`semanticReview: null` 由人或模型评审填写，**工具不并入自动 pass**；证书名称与文案写"引用有效续接检查"，不写"理解证明"。

**认知取证 `session epistemic --at <t> --subject <redline|decision|claim>`**：只读派生自 `frames.jsonl` + `continuity-certificate` + `checkpoint` 链，回答三态：`known@t`（给出 `frameId`、`pageIndex`、锚点）、`not-exposed@t`、`unknown`（无记录）；**永不从今天的记忆反推当时应该知道**。这是对"压缩/换模型后当时知不知道红线"的取证答案。

**跨模型重编译**：`pinned = obligations.pinned ∪ 红线 ∪ blocking openQuestions ∪ 未满足 acceptance`；先算 pinned 预算；`pinned > usableBudget → STOP`；`pinned > usableBudget × pinnedMaxRatio → ASK`；非 pinned 按固定优先级填充并逐条写 `omissions`；`--diff` 输出 `pinnedLost`（恒 0）、`added`、`removed`（必为 omissions 子集）、`recompiled`、`omissions`；证据强度不因换模型降级。

**`.ctxsession.md`**：frontmatter（`schema: ctxsession/v1`、`taskId`、`checkpointId`、`sourceSnapshotHash`、`projection`、`profile`、`capsuleHash`、`certificateHash`）+ `## Resume` 指引 + `## Task State`（`task-state/v1` JSON）+ `## Control Questions` + 可选 `## Certificate`。与 `.ctxpack.md`（一次性上下文）、`.ctxproof`（证明包）互相引用不复制证据。

**可证伪主张**：C1 所有重编译测试 pinned 丢失数为 0；C2 压缩基准上锚点化恢复的义务保留率显著高于纯摘要（不显著即核心主张被证伪）；C3 证书拒绝 100% 伪造/越界锚点且接受全部合法 stub 答案；C4 额外 token 开销 ≤ 帧的 15%。

---

### 3.5 核心部件四：Concurrency Fabric（MemCap + 因果日志 + Merge Kernel）

**对象与身份**：

| 对象 | 身份 | 来源 |
|---|---|---|
| T-block | `eventId`（稳定）+ `T<n>`（提交序号，仅显示） | `log.md` + CP-EVENT |
| Claim | `claimId`（内容寻址） | belief/v1 |
| K / ADR / Requirement | 锚点 ID + 版本 | `knowledge.md` / `decisions.md` / `absolute.md` |
| Relation | 稳定端点对 `(from, to, type)` | relation-ledger |
| Test / TaskOutcome | `testId + artifactHash` / `outcomeId` | test-evidence / task-outcome |
| Conflict | `conflictId = hash(target, sorted witness eventIds)` | merge-plan → v5 `Conflict` 节点 |
| ChangeSet | `changesetId` | memory-changeset |
| Cap / Lease | `cap_<16hex>` / `lease_<16hex>` | 协调元数据（不入真相） |

**事件 `journal-event/v1`**（分片 `inbox/agents/<writerId>.md`，只追加，分片级锁分配 `seq`）：

```json
{ "schema": "journal-event/v1", "eventId": "evt_<24hex>", "writerId": "ag_<12hex>", "seq": 7,
  "ctx": { "ag_ab12cd34ef56": 6, "ag_77aa0011bb22": 4, "human": 12 },
  "base": "sha256:<snapshotDigest>", "leaseId": "lease_…", "capId": "cap_…",
  "recordedAt": "2026-12-19T10:05:00+08:00",
  "op": { "kind": "add-evidence", "target": "claim_…", "value": {}, "evidence": [], "anchors": ["log.md#T41"], "files": [] } }
```

`eventId = "evt_" + sha256(canonicalJson({writerId, seq, ctx, base, op}))[:24]`；重试字节相同 → 同 ID；同 ID 异内容 → `EVENT_ID_CONFLICT`。

**操作清单 `memory-op/v1`**（单调/非单调切分）：

| 操作 | 语义 | 单调 | 并发不同值 |
|---|---|---|---|
| `assert-note` | 追加观察/笔记/失败/问题 | 是（集合并） | 不冲突 |
| `assert-claim` | 新建 Claim + anchors + 初始证据（无锚点只能 inferred） | 是（新建） | `divergent-assert` |
| `add-evidence` | 加 support/refute 边（不写 verdict） | 是（边集并） | belief/v1 派生 `disputed` |
| `annotate` | 附注并集 | 是 | 不冲突 |
| `link` / `unlink` | 关系边 / 观察删除（墓碑携带所见 add 标签） | 存储单调，可见性非单调 | `relation-race`（不自动 add-wins） |
| `correct` | 追加修正块指向旧 eventId | 追加单调，派生态取因果极大 | `concurrent-correction` |
| `retract` | 墓碑 + 状态；不删除证据 | 否 | **retract-wins**（INV-2）；证据留作 orphan；复活须 `reopen` 审批 |
| `supersede` | 指向新对象，旧对象 `superseded` | 否 | `supersede-fork` |
| `set-status` | 生命周期寄存器 | 否 | `status-race` |
| `propose-knowledge` / `propose-decision` | 只生成 ChangeSet | 是（提案集并） | `knowledge-divergence` / `decision-fork` |
| `approve` / `reject` | 带 actor 的决定；策略是决定集合纯函数 | 否 | `approval-race` |
| `record-test` / `record-outcome` | 不可变运行记录 | 是（按 runId 并集） | `outcome-contradiction` |
| `resolve-conflict` | 选边/合成/驳回 + 理由 | 否 | 嵌套 Conflict |
| `claim-lease` / `renew` / `revoke` | 协调元数据，不入真相合并 | — | intent 重叠 + TTL |

**代数定律**（每条可被反例检验）：

| 分量 | 交换 | 结合 | 幂等 | 条件 |
|---|---|---|---|---|
| 单调分量（note/evidence/annotate/link/record-*） | ✓ | ✓ | ✓ | 按 `eventId` 去重；同 ID 异内容拒绝 |
| `unlink` 墓碑（OR-Set 观察删除） | ✓ | ✓ | ✓ | 墓碑携带观察到的 add 标签；并发 add 不被覆盖 |
| 非单调目标解析 `R_t` | ✓ | ✓ | ✓ | `R_t` 只依赖事件集合与因果偏序；**基线必须保留每个目标的极大值见证（winner eventId + ctx）** |
| 审批策略 | ✓ | ✓ | ✓ | 策略是带签名决定集合的纯函数（如 2-of-3 不同 actor）；不可判定 → Conflict |
| LWW（`recordedAt` 最大） | ✓ | ✓ | ✓ | 定律成立但**语义错误**：时钟偏斜时因果更晚的修正会输 |

**因果序**：每个写者 `seq` 连续；`ctx` 闭合版本向量满足 W1（`ctx(e)[w(e)] = s(e) − 1`）、W2（闭合性）、W3（前沿更新）。`e₁ ≺ e₂ ⇔ s(e₁) ≤ ctx(e₂)[w(e₁)]`，不可比即并发。**提交序（T 号）与语义序（≺）分离**：批内追加用 **Kahn 拓扑排序，零入度集合按 `eventId` 十六进制最小优先**；`recordedAt` 只做显示、租约过期校验与报告，不参与 ≺、不参与胜者、不参与 T 号排序。

**三个反例（测试必须覆盖）**：① 时钟偏斜：e₁ 撤回、e₂ 时钟落后却"修正"——LWW 会复活已撤回 Claim，因果规则选 e₁；② 删除后重断言：批序改变结果或跨 clone 复活——墓碑 + 因果极大值 + 纯函数重算；③ `supersede` 覆盖写：并发两支静默丢一支——极大值集合两个不同值 → `supersede-fork`，两支都保留。

**晚到前驱**：`ctx` 引用了本地尚未收到的事件 → 单调分量照常 join；非单调分量进入 `pending`（保留在分片与报告，不写真相、不参与胜者判定），前驱到齐后重算；`--assume-concurrent` 只产出 `tentative: true` 的计划且**不写真相**；前驱补到后若翻转已提交结果，内核不重写 T-block，只发 `causal-revision` 冲突，由补偿操作处理。

**冲突分类学（12 类 + 2 类完整性异常）**：

| # | 冲突 | 触发 | 自动? | 规则 | 裁决者 |
|---|---|---|---|---|---|
| C1 | `divergent-assert` | 并发对同一主题给出不同断言 | 否 | 两个候选都保留，由 `Conflict` 节点以 `conflicts-with` 边指向两侧，输出 `Conflict` | 父 Agent / 人 |
| C2 | `retract-vs-assert` | 撤回与并发断言/证据指向同一对象 | 规则 | 保持 retracted；证据留 orphan；复活须 `reopen` 审批；输出 `Conflict` | 规则；人可 reopen |
| C3 | `concurrent-correction` | 两个 `correct` 并发指向同一目标 | 否 | 两条都保留为 competingMaxima | 父 Agent / 人 |
| C4 | `knowledge-divergence` | 并发编辑同一 K 笔记 | 否 | 各生成 ChangeSet（带 base 哈希），不自动文本合并 | 人 |
| C5 | `decision-fork` | 同 ADR 并发 `supersede` | 否 | 两支保留为 proposed | ADR 所有者 / 人 |
| C6 | `approval-race` | 同一 ChangeSet 并发 approve/reject | 仅策略可判定时 | 不可判定 → Conflict，保持 pending | 策略 / 人 |
| C7 | `cross-trust-domain` | 证据/Claim 来自其他口袋或信任域 | 否 | 不进入本域证据集；降级 `foreign-origin` 提案，须显式批准 | 人 |
| C8 | `authority-breach` | 越界写、readOnly 写入、过期/撤销后记录 | 拒绝 | 不写真相；事件留分片与报告（`SCOPE_VIOLATION` / `LEASE_EXPIRED`） | 规则 |
| C9 | `stale-overlap` | 基线过期且目标/文件与期间变更重叠 | 否 | 要求 rebase；不重叠则 `stale-base-ok` | 规则 |
| C10 | `orphan-ref` | 锚点/引用/关系端点不存在 | 否（不建幽灵节点） | 断言降级为 note；不按名称自动重绑 | 父 Agent / 人 |
| C11 | `outcome-contradiction` | 同 `(testId, artifactHash)` 同时 pass/fail；同 task 结果矛盾 | 否 | 全保留；派生 `contested`；不覆盖 | 重跑 / 父 Agent / 人 |
| C12 | `relation-race` | 并发 link/unlink 或互斥关系 | 否 | 墓碑与并发 add 同时呈现为 Conflict | 父 Agent / 人 |
| A1 | `writer-fork` | 同一 `(writerId, seq)` 两个不同 eventId | 异常 | 按 fork 限定 ID 接受，不按 `(w,seq)` 去重，报异常 | 规则 |
| A2 | `causal-anomaly` | `base` 显示已读 x 但 `ctx` 未包含 x（隐瞒依赖） | 异常 | 隔离为 Conflict；缺前驱则 pending | 规则 |

**4.0 最小实现集**：C1、C2、C4、C8、C9、C11 + A1、A2；其余先按 `pending-conflict` 原样保留，待 Hai 角色/签名策略落地后补 C5/C6/C12。

**统一合并内核**：`merge(base, ops[], kernelVersion) → { state, conflicts, proofs, rejects, pending }`。契约：D1 纯函数、零依赖、版本固定；D2 只依赖 `canonical(base)` 与 `set(ops)`；D3 每个事件恰落入 `applied | changeset | conflict | reject | pending` 之一（**守恒**）；D4 非单调目标出现并发不同值则 `conflicts` 必非空；D5 不改写既有 T-block。同一内核服务三个平面：① 子智能体分片日志（完整模式）；② 3.11 并行投影（只读"验证 + 并集"，同 key 异值即 `projection-divergence` 并回退整键单线程重算）；③ 工作区/多口袋/Hai（只合并协调对象，证据不跨域）。

**证明与账本**：`merge-proof/v1 = { kernelVersion, baseDigest, opsDigest, eventIds[], ruleTrace[], outputDigest, prevLedgerHash }`，验证方式是**重放**（证明"按公开规则由这些输入得出"，不证明"输入完整"；扣留靠 `frontier` 收据对账）。`merge-ledger.jsonl` 每行哈希链（`hash = sha256(prevHash + "\n" + canonicalJson(entry))`，genesis `"0"×64`）；链头哈希提交进 git（或 Hai 签名标签）做锚定；本地链只防误改，不防蓄意重算。**检查点** `journal-checkpoint/v1`：`coveredFrontier + shardDigest + resolved 见证 + openConflicts + tombstones`，只裁剪已覆盖事件，未决冲突见证、墓碑、极大值见证永久保留。

**MemCap（`agent-cap/v1`）**：在 `agent-lease/v1` 上扩展的**能力令牌**（协调元数据，不入真相）：

```json
{ "schema": "agent-cap/v1", "capId": "cap_<16hex>", "parentCapId": null, "leaseId": "lease_<16hex>",
  "issuer": { "actorId": "human_<8hex>|ag_<12hex>", "kind": "human|agent", "keyId": "ed25519:<16hex>" },
  "subject": { "agentId": "ag_<12hex>", "role": "researcher|implementer|reviewer|tester" },
  "taskId": "task_…",
  "scope": { "pockets": ["main"], "read": { "pages": [], "globs": [], "exclude": [] },
             "write": { "shard": "inbox/agents/ag_<12hex>.md", "files": [], "claims": [], "eventTypes": [] },
             "merge": { "allow": false, "targets": [], "requiresApproval": true },
             "readOnly": ["knowledge/**", "decisions.md", "absolute.md"] },
  "trust": { "domain": "proj:contextpocket", "ceiling": "team", "canImport": false },
  "budget": { "events": 200, "bytes": 262144, "tokens": 8000, "toolCalls": 40 },
  "validity": { "notBefore": "…", "expiresAt": "…", "maxDepth": 2, "delegable": true },
  "base": { "snapshotId": "sha256:…", "frameId": "frame_…" },
  "caveats": [ { "type": "require-human-approval", "targets": ["knowledge.md", "decisions.md", "absolute.md"] } ],
  "revocation": { "minEpoch": 0, "ledger": ".contextpocket/revocations.jsonl" },
  "signature": { "alg": "Ed25519", "keyId": "ed25519:<16hex>", "sig": "base64url" } }
```

- **委托衰减**：`child.scope ⊆ parent.scope`（逐项）、`expiresAt ≤`、`maxDepth − 1`、`budget ≤` 剩余、`trust.ceiling ≤`、`trust.domain ==`、`caveats ⊇`；验证回溯整条链到人类根 cap。
- **执行点**（默认拒绝、每点重验）：`EP-READ`（只编译 scope 内页；范围外整页剔除，不返回标题/计数/锚点）、`EP-WRITE`（只写自己分片；`realpath` 规范化拒绝 `..`/符号链接/大小写折叠/ADS/保留名）、`EP-MERGE`、`EP-APPROVE`（敏感目标只认 `kind=human` 签名）、`EP-IMPORT`（隔离区 + 污点）、`EP-DELEGATE`、`EP-REVOKE`。
- **审批签名载荷**（域分离 `CP-APPROVAL-V1\n`）：`{schema:"approval/v1", changeId, baseSnapshotId, diffHash, targetFiles, actorId, kind, capId, decidedAt, nonce}`；一次性消费并记审批账本。
- **错误码**：`SCOPE_VIOLATION`、`CAP_SIG_INVALID`、`CAP_EXPIRED`、`CAP_REVOKED`、`CAP_ATTENUATION_VIOLATION`、`CAP_DEPTH_EXCEEDED`、`CAP_CHAIN_BROKEN`、`CAP_NO_ROOT`、`CAP_UNTRUSTED_ISSUER`、`PATH_ESCAPE`、`STALE_BASE`、`BUDGET_EXCEEDED`、`TRUST_DOMAIN_VIOLATION`、`TAINTED_TO_STRONG_DENIED`、`APPROVAL_NOT_HUMAN`、`APPROVAL_ACTOR_MISMATCH`、`APPROVAL_SIG_INVALID`、`APPROVAL_REQUIRED`、`REDLINE_WRITE_DENIED`、`EVENT_ID_CONFLICT`、`EVENT_EXPIRED`、`PLAN_STALE`、`SHARD_CHAIN_BROKEN`、`LEDGER_INVALID`、`CHECKPOINT_MISMATCH`、`REVOCATION_STALE`。

---

### 3.6 核心部件五：Exchange Fabric 与证明包（`proof-packet/v1`）

**定义**：证明包不是"图快照"，而是可携带的**上下文/结论/来源证明**：一个签名容器，内装最小充分子图、Merkle 包含/排除证明、脱敏清单，以及可选的 Frame、Session Capsule、Coverage 证书与回执。

**权威形态**：`.ctxproof`（规范 JSON）；`.ctxproof.md` 是同一字节的人读封装（frontmatter + 单个 `json` 围栏）。`.ctxpack.md` 是"交付给模型的上下文包"，`.ctxsession.md` 是"任务续接态"，`.ctxproof` 是"交给别人验证的证据"；三者可互相引用，证明包可把它们作为 payload 携带。

**schema（字段规则见 §5.2）**：

```json
{ "packetVersion": "proof-packet/v1",
  "graphSchema": "node-graph/v5", "workspaceSchema": "workspace-graph/v6", "canonicalization": "canonicalization/v2",
  "graphRoot": "sha256:<交付子图根>", "leafCount": 42,
  "sourceGraphRoot": "sha256:<源图根，可为 null>", "sourceLeafCount": 1234,
  "createdAt": "2026-12-19T10:00:00+08:00",
  "issuer": { "actorId": "actor_…", "displayName": "…", "workspace": "ws_<16hex>", "pockets": ["pkt_<16hex>"] },
  "scope": { "pockets": ["pkt_<16hex>"], "asOf": "2026-12-01", "includeDerived": false, "trustDomains": ["td:…"] },
  "selection": { "policy": "minimal-sufficient-subgraph/v1", "roots": ["claim:…"], "queryDigest": "sha256:…",
                 "maxHops": 2, "budget": { "maxNodes": 200, "maxEdges": 400 }, "trimmed": [] },
  "nodes": [], "edges": [],
  "proofs": [ { "kind": "inclusion", "nodeId": "claim:…", "artifact": { "schema": "graph-proof/v1", "kind": "inclusion", "nodeId": "claim:…", "root": "sha256:…", "leafCount": 42, "index": 7, "leafHash": "sha256:…", "siblings": ["sha256:…"] } } ],
  "redactions": [ { "nodeId": "claim:secret", "reason": "third-party", "exclusionProof": { "schema": "graph-proof/v1", "kind": "exclusion", "nodeId": "claim:secret", "predecessor": {}, "successor": {}, "root": "sha256:…", "leafCount": 42 } } ],
  "frames": [ { "frameId": "frame_…", "schema": "context-frame/v1", "body": {}, "digest": "sha256:…" } ],
  "sessions": [ { "taskId": "task_…", "schema": "session-capsule/v1", "body": {}, "digest": "sha256:…" } ],
  "attestations": { "coverage": null, "receipts": [] },
  "signature": { "alg": "Ed25519", "keyId": "ed25519:<hex>", "publicKey": "<base64url 32B>", "sig": "<base64url 64B>" } }
```

- **`graphRoot` 语义写死**：是**交付子图（脱敏、选摘之后）的根**；`sourceGraphRoot` 与选择策略、脱敏清单摘要由签名覆盖——把"交付图 ↔ 源图"的映射变成签发者声明，而不是假装离线方能看到源图。
- **闭合子图**：`edges` 两端都在 `nodes` 中；边不单独做叶，而是进入其 `from` 节点的出边摘要列表（与 `CANONICALIZATION.md` §4 一致），因此子图必须包含每个已含节点的**全部出边**；跨包引用用 `externalRefs` 显式声明、不计入根。
- **包含证明**：对 `nodes` 中每个节点一条，复用 `shared/merkle.js` 与 `verifyProofArtifact` 语义；`leafCount` 为交付图叶子数，`index` 在界内，路径长度 `ceil(log2 leafCount)`。
- **签名**：`signingInput = UTF8("ctxproof\u0000proof-packet/v1\u0000") ‖ canonicalBytes(unsignedPacket)`；Ed25519（Node 18+ `crypto`）；`keyId` 是公钥哈希不是身份；缺失签名 → `signed:false, trust:"unsigned"`；自签 → `self-signed`；`--key` 钉住才 `pinned`。
- **选择最小充分子图**：`seeds → belief.trace（最强支持路径 + 反驳 + 约束/决策）→ closure（节点 + 全部出边 + 两端闭合）→ 按 id 确定性删除式最小化（verdict 不变才删）→ 超预算只裁非 pinned 叶并记 `selection.trimmed` → 排序`。
- **脱敏**：① 选摘子图 S；② 列 R（`reason ∈ {pii, secret, third-party, policy}`）；③ **污点闭包**：删 R 节点及关联边；若某节点 label/contentHash/provenance/锚点引用被删内容，或 frame 的 pages/omissions 含被删锚点，一并删除或重写（**节点粒度脱敏可能连带升级为帧粒度脱敏**，必须报告）；④ 对 S∖R 重新投影、重算根；⑤ 为每个被删 ID 生成对交付根的**非包含证明**；⑥ 不发布被删节点的 `contentHash`、含其端点的边摘要、pocket 内局部序号；高敏场景 `sourceGraphRoot: null`；⑦ **canary 测试**：给被删节点注入唯一随机串（label/正文/provenance），导出后对 `.ctxproof` 全部字节搜索 canary、被删 nodeId 明文、contentHash，断言 **0 命中**，同时断言排除证明通过、交付根重算一致。
- **离线验证器**（`tools/verify-proof.js`，Node ≥18，零 require，仅内置 `crypto`，约 400 行）：① 格式/字段白名单/禁浮点；② 图自洽（规范化 → 重算叶哈希 → 重算根与 `leafCount` → 排序/唯一/边两端在场）；③ 包含证明覆盖全部 nodes；④ 排除证明（节点不在 nodes、无入/出边引用、前驱 < target < 后继、归约到同一根）；⑤ 作用域（`scope`/`asOf`/`includeDerived`）；⑥ Frame/Session/Attestation 摘要与锚点可解析、pinned 页可解析、内嵌 receipt 按 `v` 分派；⑦ 签名；⑧ 输出 `{ok, signed, trust, signer, checks[], errors[]}`，退出码 0 有效 / 1 无效 / 2 有效但未签名或密钥未钉住。
- **篡改矩阵**：对 `packetVersion`、各 schema 字段、`graphRoot`、`leafCount`、`sourceGraphRoot`、`createdAt`、`issuer.*`、`scope.*`、`selection.*`、任一节点/边字段、证明的 siblings/index/leafHash、`redactions[].reason`、`exclusionProof`、`frames/sessions` body 与 digest、`signature.*` 各生成一例；去掉签名必须得到 `unsigned` 而非 `okForTrust`；另加 `graphRoot + leafCount` 同时改的对抗样本。
- **导入 `proof import`**：只写 `.contextpocket/imports/<packetId>.json` 与 `imports.jsonl`；**不写 Markdown、不写真实图、不写 `assets/graph/`、不改 `graphRoot`**；导入节点投影为 `provenance.origin = "imported"`、`evidenceStrength = "unknown"`、`derived: true`；永不参与 GO/ASK/STOP；按 `packetId` 幂等；与本地不一致生成 `Conflict(kind:"import-conflict")`；`pack` 以 `<<<UNTRUSTED EXTERNAL EVIDENCE …>>>` 隔离区块渲染，剥离内部边界标记与零宽字符，不进入约束/决策，不产生工具指令；`import promote` 必须人工审批并绑定本地锚点。
- **联邦只读查询 `graph federate`**：对已注册工作区逐个执行同一 Query IR（复用 `workspace-retrieval/v1`），结果带 `workspace/pocket/trustDomain/graphRoot`，可选 `--proof` 内嵌最小包含证明切片；**永不写盘**；不做多跳、不做传递信任；不同域结果分域分列。

---

## 4. 原 3.11 完整并入：Evidence Fabric（代码级证据与测试摄入）

> 本节完整承接 `docs/ROADMAP.md` §9 的全部条目与 §9.6 的每条验收，不删项、不降级。3.11 不是"独立的一代"，而是 4.0 编译器的 **EvidenceProvider** 与证明包的**证据 DAG** 来源。

### 4.1 定位与边界

Evidence Fabric 是唯一把"代码与测试的真实世界"翻译成弱断言并交给图内核的平面：**派生（provider）→ 校验（一致性套件）→ 合并（Merge Kernel）**。

- 输入：真相快照（`snapshot.sourceSnapshotHash`），**只读已提交快照，不读 `inbox/`、`.contextpocket/`、缓存**。
- 输出：`EvidenceSet`（不可变、内容寻址）经 Merge Kernel 归并为 `Symbol` / `Test` / `Workflow` / `Commit` 节点与 `affects` / `depends-on` / `verifies` 边；provenance 记录 provider id、version、digest、规则哈希、源哈希。
- 供给：`test-select` 结果、`Symbol` 证据、测试失败作为 CIR 的 `test`/`symbol`/`evidence` 节点：`mustRun` / `unknownCoverage` 为 pinned 页；被裁写 `omissions`，缺覆盖写 `gaps`。
- 并发：子智能体 `agent append --type result` 的 `testsRun[]` 是**待摄入证据**，合并时由 `record-test` 动作转成 Test 节点；子智能体不能直接写图。
- 证明：证明包引用 `nodeId + contentHash + provenance.digest`，不复制结论；验证方不需要装 provider。
- **边界**：产出的断言恒为弱证据（`weak`），不单独支撑 GO；代码/测试证据不能自动提升 Claim 的 `evidenceStrength`，只能作为 `verifies` 入边被查询与展示；**provider 是受信任的本地代码**，一致性套件检查确定性/幂等/schema/强度上限，不承诺安全隔离。

### 4.2 Provider ABI（`provider-abi/v1`）

`providers/<id>/provider.json`（在 ROADMAP §9.2 草案上补齐）：

```json
{
  "abi": "provider-abi/v1", "id": "cp.symbols", "version": "1.0.0", "entry": "index.js", "runtime": "node",
  "inputs": [
    { "role": "code", "glob": "src/**/*.{js,ts,py,go}", "maxBytes": 2097152 },
    { "role": "tests", "glob": "test/**/*.{js,py,go}", "maxBytes": 1048576 }
  ],
  "outputs": { "nodeTypes": ["Symbol"], "edgeTypes": ["affects", "depends-on"] },
  "deterministic": true, "maxStrength": "weak", "sandbox": "worker",
  "limits": { "timeoutMs": 5000, "maxNodes": 20000, "maxEdges": 40000, "maxOutputBytes": 4194304, "maxRssMb": 128 },
  "digest": "sha256:<64hex>"
}
```

- **对 ROADMAP 草案的三处修订**：① `inputs` 改为 `{role, glob, maxBytes}`——主机按 glob 从已提交快照物化 `sources`，provider 拿不到路径句柄；`maxBytes` 超限给 `E_PROVIDER_LIMIT` 而非截断（截断会静默改变语义）；② `sandbox: "worker"` 是**声明**，不是安全边界，文档与报错都写明；③ `limits` 必填（缺省值写入 ABI 文档）。
- **digest**：`sha256(canonicalJson({abi,id,version,entry,inputs,outputs,deterministic,maxStrength,limits} ‖ entry 文件字节))`；`provider.json` 本身不含 digest 字段；`providers.lock.json` 固定每个 id 的 `{version, digest}`，加载时比对，不一致 `E_PROVIDER_DIGEST`。
- **纯函数契约**：`runProvider(provider, snapshot, sources) → { nodes, edges, warnings }`；`sources = { "src/a.js": { text, sha256, bytes } }` 冻结；主线程**不 `require` provider**。
- **worker 隔离**（`shared/provider-worker.js`，Node 18+ `worker_threads`；Xi 不加载任何 provider）：
  - 确定性守卫：bootstrap 把 `Date`、`Math.random`、`performance.now`、`process.hrtime` 替换为抛 `E_PROVIDER_NONDETERMINISTIC` 的桩；`snapshot.clock` 只是固定字符串。
  - IO 守卫：`require('fs')` / `child_process` / `net` / `http` 被替换为抛 `E_PROVIDER_IO` 的代理；`crypto.randomBytes` 拒绝。
  - 崩溃/超时隔离：`error` / 非 0 `exit` → `E_PROVIDER_CRASH`；`timeoutMs` 后 `terminate()` → `E_PROVIDER_TIMEOUT`；只让**该 provider 的该次投影**失败（诊断 `status:"failed"`），其余 provider 与基础投影继续，进程不退出。
  - 输出上限：合并前校验节点/边数、`JSON.stringify` 字节数、类型白名单、强度上限、provenance 完整性；任一不过**整份拒绝**，不做部分接收。
- **稳定错误码（10 个）**：`E_PROVIDER_MANIFEST`（缺字段/非法 glob/未知 ABI）、`E_PROVIDER_DIGEST`、`E_PROVIDER_IO`、`E_PROVIDER_NONDETERMINISTIC`、`E_PROVIDER_SCHEMA`、`E_PROVIDER_STRENGTH`、`E_PROVIDER_MISSING_PROVENANCE`、`E_PROVIDER_LIMIT`、`E_PROVIDER_TIMEOUT`、`E_PROVIDER_CRASH`。

**八条一致性套件**（`tests/provider-abi.js`）：

| # | 用例 | 测试方法 |
|---|---|---|
| 1 | 确定性 | 同一 `(snapshot, sources)` 连跑两次比较 `canonicalJson({nodes,edges})` 的 sha256；再在 `TZ=UTC` 与 `TZ=Asia/Shanghai` 子进程跑，字节相等 |
| 2 | 顺序无关 | 反转/打乱 `sources` 键顺序与 `inputs` 遍历顺序；输出按 `id`（边按 `from,to,type`）排序后集合相等 |
| 3 | schema 合规 | 逐节点/边检查类型 ∈ 白名单、字段白名单、id 形态合法 |
| 4 | 强度上限 | 全量断言 `rank(strength) ≤ rank(maxStrength)`；注入返回 `strong` 的恶意 provider 必 `E_PROVIDER_STRENGTH` |
| 5 | provenance | 每个节点/边都有 `providerId/version/digest` 且等于 manifest；缺 provenance 的 fixture 必 `E_PROVIDER_MISSING_PROVENANCE` |
| 6 | 空输入 | `sources = {}` 或无匹配文件 → `{nodes:[], edges:[], warnings:[]}`，不抛错 |
| 7 | IO 探针 | worker 内 fs/net 代理记录并抛错；宿主侧包装 fs 断言打开文件集合 ⊆ `sources` 键集合 |
| 8 | 时钟/随机 | 连续两次调用时间字段相等；调 `Date.now`/`Math.random` 必 `E_PROVIDER_NONDETERMINISTIC` |

验收还要求四个坏 provider 夹具（写盘、联网、非确定性、超强度上限）各断言一个稳定错误码；参考 provider `providers/cp.symbols`（入口 ≤ 100 行，复用 `shared/symbol-extract.js`）全绿。

### 4.3 符号级节点（Symbol）

不做 AST/LSP；行扫描 + 正则 + 轻量括号/缩进状态机：

| 语言 | 抽取内容 | 规则要点 |
|---|---|---|
| JS/TS | 导出函数/类/常量/类型、import/export、行区间 | `function` / `class` / `export const`、`let`、`var` / `export type`、`interface`、`enum`；`import … from '…'` 与 `require('…')` |
| Python | `def` / `class` / `import` / `from … import` | `^(async )?def name(`；`^class name`；`import x` / `from x import` |
| Go | `func` / `type` / `import` | `^func (recv)? name(`；`^type name struct`、`interface` 等；`import "x"` 或 `import ( … )` 块 |

- **行区间**：JS/TS/Go 从声明行按大括号深度（跳过字符串与注释）回到 0；未闭合取 EOF 并写 `warning:"unclosed-block"`；Python 按缩进。区间是定位信息，不是身份。
- **节点**：`id = "symbol:" + relPath + "#" + kind + ":" + name`（同文件同名按出现顺序 `~2`、`~3`）；`label = name`；`scope = "file:" + relPath`；**`evidenceStrength = "weak"` 恒成立**；`status = "declared"`。
- **provenance**：`{providerId, providerVersion, digest, extractor:"symbol-extract/v1", ruleHash, file, startLine, endLine, kind, sourceHash}`；`ruleHash = sha256(canonicalJson(rules))`，`rules` 只含规则表、**不含版本号**，因此仅升版本不触发规则哈希变化。
- **边**：`affects`（File → Symbol，同文件包含关系）；`depends-on`（Symbol → Symbol，**仅 import**：解析相对路径/后缀候选到目标文件，匹配导出符号；解析不到不建边并写 `warning:"unresolved-import"`）。不做调用图、不做类型推断。
- **强度**：两条边恒 `weak`；升 `strong` 只允许走既有显式绑定路径（`code-map.md` / T-block 显式 attachment），provider 没有 API 产出 `strong`（套件 #4 锁死）。
- **漂移**：`shapeDigest = sha256(sorted(node: id|type|label) ⊕ sorted(edge: from|to|type))`；抽取器升级后只在集合变化时提示漂移（`graph drift --since <snapshot>`）；`graphRoot` 因 provenance 版本号变化而变化是允许的（派生缓存重建，不是事实变化），文档写明。
- **黄金结果**：`tests/fixtures/symbols/{js,ts,py,go}/` 各一个 ≤30 行样例 + `expected.json`（节点/边/行区间/ruleHash）；`ruleHash` 由测试从规则表现算，不写死。

### 4.4 测试与 CI 证据

| 格式 | 读取 | 容错 |
|---|---|---|
| JUnit XML | 自写极简标签扫描（不引入 XML 依赖）：`<testcase classname name time>`，子元素 `<failure>/<error>/<skipped>` 决定结果；自闭合为 passed；`<testsuites>` 可嵌套 | 属性缺失保留并 `warning`；非法 XML → `E_EVIDENCE_FORMAT` 跳过该文件并计入 warnings，不让整次摄入失败；`time` 非数字 → `durationMs:null` |
| TAP 14 | `^(not )?ok N - name`、`# SKIP` / `# TODO`、`1..N`、`Bail out!` 视为整文件失败 | 无计划行 `warning:"tap-no-plan"`；编号乱序按出现顺序并 warning |
| coverage JSON | Istanbul（`statementMap/s/branchMap/b/fnMap/f` 与 `{lines,branches}` 简写）、coverage.py（`files[path].executed_lines/missing_lines`） | 只取"路径 → 是否被执行/缺失"布尔集合；**不把覆盖率当证据强度**；未知形状 `E_EVIDENCE_FORMAT` |

- **Test 节点**：`id = "test:" + runId + "/" + sha256(classname + "\u0000" + name).slice(0,16)`；`label = classname.name`；同一测试多次运行是**多个节点**（各自 runId），不互相覆盖。结果字段全部放 `provenance.result`（**不改 `NODE_FIELDS`**）：`{schema:"test-result/v1", result:"passed|failed|error|skipped", durationMs, sourceFile, sourceHash, runId, artifactDigest, actor, recordedAt}`；节点顶层 `status = result`、`evidenceStrength = "weak"`、`scope = "file:" + sourceFile`。
- **`verifies` 只来自实际摄入结果**：`Test → Claim` 仅当摄入命令显式 `--claim <id>`；`Test → File` 仅当（a）coverage 报告声明该文件被执行，且（b）该 Test 的 `sourceFile` 经 `depends-on`/import 边到达该 File，或单测试运行直接声明。**`Workflow` / `code-map.md` 的声明不产生 `verifies`**。
- **对 v4 的修订（进 v5）**：现行 `explicit-verification` 产出 `verifies`（strong）与"声明不产生 verifies"冲突。v5 中把声明类边改为 `declared`（`basis:"declared-verification"`），`verifies` 仅允许 `basis ∈ {ingested-result, explicit-ingested-binding}` 且强度 `weak`（测试锁：无 `runId` 的 `verifies` 一律非法）。旧 v4 回执由冻结 v4 投影验证。
- **`stale`**：`provenance.result.sourceHash` 与当前快照源哈希不等则派生字段 `stale: true`（**不改存储节点**，读取/查询时计算并写入返回视图）；不自动删除、不自动失效。
- **防伪造与诚实边界**：`provenance.result` 必须带 `runId`（宿主生成 `run_` + 24hex）、`actor`（`actor/v1`）、`artifactDigest`（原始报告 sha256）、`sourceHash`；摄入命令 `graph evidence ingest --file <report> --run <runId> --actor <id> [--claim …] [--sign]`，可选 Ed25519 对 `runId + artifactDigest + sourceHash` 签名。**本地明文无法阻止恶意写者伪造整个报告**；签名与 digest 只证明"报告自某次摄入后未被改"，不能证明"测试真的跑过"；`verify` 报告 `signed|unsigned`，unsigned 不作为可信。
- **两条路径统一**：直接摄入与 journal `record-test` 最终都走 `shared/test-evidence.js` 的 `buildTestEvidence(parsed, ctx)`，输出字节一致（测试锁）；`agent merge` 的 `record-test` **不信任子智能体自述的 passed**，要求 `reportFile` 在 `scope.files` 内且 digest 与内容一致，由主线程重跑同一解析器生成 Test 节点。

### 4.5 `graph test-select --diff <base>`

算法（`shared/test-select.js`；CLI `graph test-select`；MCP 作为 `context_pocket_graph` 的 action，不新增工具名）：

1. `git diff --name-only -z --no-renames <base> --` 得改动路径 F；未跟踪文件用 `git ls-files --others --exclude-standard` 并入并标 `untracked`（`--no-renames` 使重命名显式为 D+A，保守）。
2. F 中存在的文件 → `File` 节点；不存在的（删除/重命名旧路径）→ 记 `deleted`。
3. 从 F 的 File 节点出发，沿 `affects` 与 `depends-on`（仅 import）做有界 BFS（`maxHops` 默认 3），收集触及的 Symbol、`affects` 反向的 File、`supports`/`implements` 关联的 Claim 集 C。**`depends-on` 是弱边**：只用于扩大必跑集，不用于缩小。
4. C 与 F → `verifies` 入边（仅 `basis` 为摄入结果的边）→ Test 集 T（按 `label` 归并，取最新 `runId`）。
5. F 中没有任何 Test 覆盖的文件（无 `verifies` 入边，或覆盖来自 `stale` 结果）→ `unknownCoverage`。
6. 保守归入 `mustRun`：闭包被 `maxHops` 截断（`truncated:true`，边界节点全入）；存在 `deleted`/`renamed`；有 Symbol 参与推理；覆盖 Test 结果 `stale`；`confidence` 低于阈值。
7. 输出：

```json
{ "schema": "test-select/v1", "base": "abc1234", "head": "working-tree",
  "snapshot": { "sourceSnapshotHash": "sha256:…", "graphRoot": "sha256:…" },
  "mustRun": [{ "testId": "test:…", "label": "suite.case", "reason": "verified-claim", "via": ["file:src/a.js", "symbol:…"] }],
  "unknownCoverage": [{ "file": "src/new.js", "reason": "no-ingested-verifies" }],
  "skipped": [{ "testId": "test:…", "label": "suite.other", "reason": "no-path-from-diff" }],
  "truncated": false, "fallback": null, "confidence": "medium",
  "reason": "3 changed files → 2 claims → 4 tests; 1 file uncovered; symbols in closure" }
```

- **永不输出"会通过"**：输出与 `reason` 只描述"应该跑"；`confidence` 仅由覆盖完整度/截断/stale 计算；测试锁断言输出不含 `will pass` / `会通过`。
- **与 4.0 结合**：`agent dispatch --role implementer` 编译最小权限帧时自动执行同一函数，把 `{kind:"test-select", mustRun, unknownCoverage}` 作为 **pinned 页**；`unknownCoverage` 同步写入 `frame.gaps`（`resolvableBy:["expand:file:…"]`）；实现者 `agent-result` 必须逐项回报 `testsRun`（覆盖 mustRun）或标 `blocked`。
- **workspace**：`--workspace` 对每个口袋独立执行，输出 `{pockets:{api:{…}, web:{…}}}`；只有已批准的显式跨口袋边（`relation-ledger` 中 `approved` 的 `same-claim`/`x-ref`）才跨口袋传播；未批准一律按"未知覆盖 → mustRun"。
- **边界用例**（`tests/test-select.js`）：重命名 → D+A → 旧路径 unknown + 相关测试 mustRun；删除 → unknownCoverage 且依赖测试 mustRun；无 git / 浅克隆缺 base → `fallback:"run-all"`，`mustRun` = 全部已摄入 Test，`unknownCoverage` = 全部 File，`confidence:"low"`；符号参与推理 → 保守 mustRun；闭包第 3 跳截断 → `truncated:true` 且边界入 mustRun。

### 4.6 并行投影（统一到 Merge Kernel）

- **触发**：仅当 `sources` 文件数 > 200 或总字节 > 2MB 且 `--jobs` 未显式给 1；`--jobs 1` 强制串行；分片数 `k ∈ {1,2,4,8}`（上限 `os.cpus().length`）。
- **分片**：`bucket(relPath) = int(sha256(relPath).slice(0,8), 16) % k`；每个文件整体进一个分片，不跨分片切文件；worker 只派生本分片节点与片内边、以及 `pendingImports`；不共享可变状态。
- **归并**：主线程把所有分片交给 `shared/merge-kernel.js`：按 id 码点序排序 → 去重/冲突规则（同 id 同 hash 去重；同 id 异 hash：同 provider 两分片 → `E_PROVIDER_NONDETERMINISTIC`，不同 provider → 按 `(provenance.digest, contentHash)` 排序保留并写 warning，v5 `Conflict` 落地后升级为显式冲突）→ 解析 `pendingImports` 生成跨文件 `depends-on` → 按 `(from,to,type)` 排序 → 重建邻接与 Merkle 叶子。因为分片只是集合划分、归并只依赖排序后的集合，`k=1/2/4/8` 的 `graphRoot`、分段字节与邻接逐字节相同。
- **回退**：worker 报错/超时/退出 → 主线程对该分片**串行重跑同一派生函数**，诊断记 `{shard, code, fallback:true}`；结果字节与正常路径相同；诊断**不进图字节**（否则回退会改变 `graphRoot`）；若串行也失败 → 该 provider 失败（`E_PROVIDER_CRASH`），不影响基础投影。
- **测试**（`tests/parallel-projection.js`）：生成器造 1k 与 10k 节点规模的合成源；对 `k=1,2,4,8` 比较 `graphRoot`、每个分段、邻接 JSON 的字节；注入立即 `process.exit(1)` 的坏 worker 断言回退 + warning；`performance.now` 只做基准记录，不做断言。
- **预期（不是承诺，写入 `BENCH-4.0.md` 实测）**：4 核上 10k 节点约 2.5–3.5× 加速；worker 启动约 30–50ms/个，小图串行更快，所以设阈值。

### 4.7 源码副本治理

- **唯一源**：`shared/*.js`；`lib/`、`lang/lib/`、`lite/lib/{event-id,files}.js` 是生成产物；`scripts/sync-core.js --write` 生成、无 `--write` 即校验（已存在）；`tests/shared.js` 与 `scripts/release.js` 已锁。
- **新增门禁 `scripts/verify-shared.js`**：① `sync-core` 校验；② `git diff --name-only <base>` 中若出现 `lib/<x>.js` 或 `lang/lib/<x>.js` 且 `shared/<x>.js` 未变、且 `<x>` 在 `manifest.json` 里 → 失败（"手改了副本"）；③ 生成文件头部不写 banner（避免破坏黄金向量与既有字节测试），由门禁保证只读。
- **删除手工双份流程**：文档与 `CONTRIBUTING.md` 中"同时修改 `shared/` 与 `lib/`"的手工步骤、任何手抄副本的脚本/说明；只保留 `sync-core.js --write`。
- **manifest 登记**：新文件 `context-compiler.js`、`context-intent.js`、`context-link.js`、`context-cover.js`、`context-layout.js`、`context-cache.js`、`model-profile.js`、`context-frame.js`、`task-state.js`、`continuity.js`、`session-capsule.js`、`actor.js`、`agent-cap.js`、`agent-journal.js`、`merge-kernel.js`、`agent-merge.js`、`merge-ledger.js`、`conflict-node.js`、`provider-abi.js`、`provider-host.js`、`provider-worker.js`、`symbol-extract.js`、`test-evidence.js`、`test-select.js`、`parallel-projection.js`、`proof-packet.js`、`proof-select.js`、`proof-verify.js`、`proof-import.js` 全部进 `shared/manifest.json` 的 `files` 与 `targetsByFile`（`targets: ["lib","lang/lib"]`，不进 `lite`）；`provider-worker.js` 也同步（worker 从 `lib/` 加载）。
- **依赖边界测试（不变量 13）**：`tests/shared.js` 新增：读 manifest 内每个文件，正则提取 `require('...')`，相对路径解析后断言目标是 manifest 内文件或 Node 内置模块；若命中 `lang/lib` 独有 22 文件名单或 `lite/` 路径 → 失败。名单从 `edition.json`/目录扫描生成，不手写。
- **`docs/EDITION-BOUNDARIES.md` 大纲**：三版定位；Quan 独有模块与可依赖项；Yuan 独有 22 文件清单与依赖方向；Xi 独有文件（只共享 2 文件）；依赖方向图；门禁命令与失败示例；新增共享文件登记步骤。

### 4.8 Yuan 与 Xi

- **Yuan 工作区级 provider**：契约、8 条套件、错误码与 Quan 相同，入口 `lang/lib/workspace-provider.js`（Yuan 独有）。产出跨口袋节点：跨仓库依赖（`Symbol → Symbol`，`scope:"workspace"`）、跨仓库 CI 结果（`Test`，`scope:"pocket:<id>"`）、共享文件归属（`File` 的 `provenance.owners`）。**跨口袋边默认 `weak` 且 `basis:"workspace-provider"`**；成为显式跨口袋边必须走既有 `relation-source.js` → `relation-ledger.js` 的预览/审批写入；provider 无 API 直接产生 `approved` 边（测试锁：未审批的跨口袋边在关系查询里不可见为显式边）。
- **workspace test-select**：按口袋输出（§4.5）；跨口袋闭包只经已批准显式边；`unknownCoverage` 按口袋归属，不合并成一个池。
- **Xi**：不加载 provider、不新增命令/工具（11/11）、`lite/lib/` 不新增模块；`lite/tests/metrics.js` 文件数/体积/缓存模块三项基线不得上漂（CI 硬锁）；`lite/tests/compat.js` 仍过；新节点类型只出现在 v5，Xi 的 v2 词汇不受影响。

### 4.9 Schema 影响：`node-graph/v5`

**结论：需要 v5；`canonicalization` 默认保持 v2，M0 验证后如有必要再升 v3 并冻结 v2 profile。**

- 原因：① `verifies` 语义收紧（声明类改 `declared`）改变边类型集合 → `graphRoot` 变，不能留在 v4 下悄悄变；② 3.12 的 `Conflict` 节点与 `conflicts-with` 边、`unknown` 强度、`open/resolved/dismissed` 状态、工作区 provider 需要的新词，一并进 v5，避免再破一次。
- **不改 `NODE_FIELDS`/`EDGE_FIELDS`**：Test 结果、Symbol 定位、provider 元数据全部放 `provenance`（已允许的自由对象），因此值编码不变、`canonicalization/v2` 不动、黄金向量不动。`CANONICALIZATION.md` §6 规定值编码或字段集/默认值/key 校验变化才 bump；枚举表属 `GRAPH-SCHEMAS`/`graph-primitives`。**M0 必须用测试确认枚举表不在规范化校验路径**；若在，则按 `canonicalization/v3` 处理并保留冻结 v2 profile（按 `(graphSchema, canonicalization)` 分派验证），`receipt v2` 仍可验。
- **兼容**：`receipt v2` 已记录 schema 版本；保留冻结的 v4 投影入口（只读、标 `legacy`）；旧回执继续可验证；新回执写 `node-graph/v5`；`graph-store` 缓存键含 schema，检测到 v4 缓存即整份重建（不迁移、不修补）；`workspace-graph/v5 → v6` 重新消费 v5（manifest 记 `pocketGraphSchema: node-graph/v5`），旧 v5 缓存识别并重建，双跑对照一个版本。
- **迁移成本**：所有 Test 断言更新 schema 常量；`tests/fixtures/` 增加 v5 黄金向量与 v4 兼容回执 fixture。

### 4.10 验收映射（ROADMAP §9.6 → 4.0）

| ROADMAP §9.6 验收 | 里程碑 | 测试文件 |
|---|---|---|
| 参考 provider ≤100 行过 8 条；坏 provider 稳定错误码 | M4 | `tests/provider-abi.js` |
| provider 崩溃不退出进程 | M4 | 同上（坏 worker 夹具） |
| 符号强度恒 weak；三语言黄金结果 | M4 | `tests/symbol-extract.js` + `tests/fixtures/symbols/*` |
| 测试证据只来自摄入；声明不产生 verifies；stale | M4 | `tests/test-evidence.js` |
| test-select 不确定归必跑；不含"会通过" | M4 | `tests/test-select.js` |
| 并行/串行字节一致（1k/10k × 1/2/4/8）；失败回退 | M4 | `tests/parallel-projection.js` |
| `shared/` 与 `lib/` 漂移门禁 | M0 起 | `scripts/verify-shared.js` + `tests/shared.js` |
| Yuan 工作区 provider 同套件；跨口袋默认 weak | M4 | `tests/lang-provider.js` |
| workspace test-select 按口袋；边界测试 | M4 | `tests/lang-test-select.js` |
| 内核依赖边界测试 + `EDITION-BOUNDARIES.md` | M0 起 | `tests/shared.js` |
| Xi 基线不漂移；compat 通过 | M0 起每里程碑 | `lite/tests/metrics.js`、`lite/tests/compat.js` |

**代码预算（净增）**：`merge-kernel.js`（与并发共用，计在 M3）之外，本平面 shared ≈ 2,380 行（provider ABI/宿主/worker 420、symbol-extract 480、test-evidence 420、test-select 380、parallel-projection 260、入口/查询/schema 420）；Yuan 独有 ≈ 500 行（workspace-provider + workspace-test-select）；Xi 0 行。测试与夹具另计 ≥30%。

**删除规则**：删除手工维护 `shared/` 与 `lib/` 双份副本的流程；删除 `node-graph.js` 中 `explicit-verification → verifies` 的声明路径（改 `declared`）。

**风险与停止条件**：① worker 依赖桩被绕过 → 不是安全承诺，若套件 #7 不能稳定拦截则降级为"仅静态检查 + 文档声明"；② 同 provider 两分片同 id 异内容不能稳定报 `E_PROVIDER_NONDETERMINISTIC` → 停止并行投影上线；③ v5 升级使旧回执不可验证 → 停止，先补冻结 v4 投影；④ `test-select` 任一 skipped 实际为 mustRun → 停止该保守规则上线，收紧为 run-all；⑤ Xi 基线漂移 → 回滚所有进 `lite/` 的改动。

---

## 5. 原 3.12 完整并入：Exchange Fabric 与验收

> 本节完整承接 `docs/ROADMAP.md` §10 的全部条目与 §10.5 的每条验收。3.12 的协议细节（proof-packet、选择、脱敏、验证、导入、联邦）已在 §3.6 给出；本节给出冲突统一、兼容、前置条件、验收映射、预算与停止条件。

### 5.1 前置条件的诚实处理（不伪造）

| ROADMAP §10.2 前置 | 4.0 内满足方式 | 缺口与诚实处理 |
|---|---|---|
| 两个工作区各有真实使用记录 | 本仓库 + 一个真实临时工作区（由 4.0 dogfood 的跨口袋/跨工作区任务产生真实 T-block/Claim）；WorkBuddy dogfood 产生第二个真实使用场景 | 若只有本仓库有长期记录，第二个工作区如实标"短期试用"，不写成"长期使用" |
| 至少一个外部团队试用 | **4.0 内无法保证**；改为内部第二使用者（另一名维护者或独立 Agent 团队）+ 外部团队试用作为 4.0 发布后的验证门（4.0.x / 4.1 启动条件） | 外部试用不阻塞 4.0 代码，但阻塞把 Exchange Fabric 标为 GA/稳定 |
| schema 稳定一个完整版本 | `node-graph/v4` 自 3.8 起跨 3.8→3.9.7 稳定；v5 变更须在 4.0 发布后完整跑一个版本（4.0.x）才对外冻结 `proof-packet/v1` | 把"稳定"拆两层：v5 节点 schema 稳定一个完整版本 → 才允许 `proof-packet/v1` 标 stable；此前标 experimental |

### 5.2 冲突只有一套真相表示

- `merge-conflict/v1` 是合并计划里的**瞬时检测结果**（含 `baseSnapshotId`、竞争 `eventId`、payload 摘要、建议动作）；经批准落盘时物化为 `Conflict` 节点 + `conflicts-with` 边。
- 物化函数：`conflictNodeFromMergeConflict(mc)`，`id = "conflict:" + sha256(canonical(mc.key)).slice(0,16)`；`provenance` 写 `kind`（`divergent-edit|overlapping-claim|import-conflict|refutes-cross`）、`sides[]`（`ref|digest|actor|trustDomain`）、`mergeConflictId`、`planId`、`rule`。
- **边规则**：`Conflict --conflicts-with--> side`（`from` 恒为 Conflict 节点；`basis: "detected"|"approved"`；派生检测恒 `weak`，不参与证据强度计算）。**禁止**在两个普通节点间直接连 `conflicts-with`；既有 `refutes` 仍表示证据级反驳，不混用。
- **状态机**：`open → resolved | dismissed | superseded`；`resolved` 必须带 `resolution: {by, changeId, chosenSide|mergedText, approvedAt}`；生命周期复用 `memory-changeset/1`（预览 → 批准 → 应用，写 `review-ledger.jsonl`）；LLM 只能提议不能裁决。
- 图查询只认 `Conflict` 节点；merge 工具读节点 + 当前计划；预览不落盘、不建节点，避免双轨。

### 5.3 v5 变更清单与兼容

| 变更 | 处置 |
|---|---|
| `node-graph/v4 → v5` | `NODE_TYPES` 增 `Conflict`；`EDGE_TYPES` 增 `conflicts-with`，并把声明类验证边改 `declared`；`NODE_STATUSES` 增 `open/resolved/dismissed`；`EVIDENCE_STRENGTHS` 增 `unknown`（格序 `unknown < inferred < weak < strong < verified`，`unknown` 永不支撑 GO）；`verifies` 仅允许摄入来源 |
| `canonicalization` | 默认保持 `v2`（值编码与字段集不变）；M0 验证枚举是否进入规范化校验：若进入则升 `v3` 并冻结 `v2` profile，按 `(graphSchema, canonicalization)` 分派验证 |
| 旧图缓存 | `manifest.graphSchema`/`canonicalization` 不匹配即 `E_CACHE_VERSION`，全量重建（已有损坏矩阵行为），不做静默兼容 |
| 旧 receipt v1/v2 | 保留 v2 验证路径：`graph-receipt.js`/`merkle.js` 不再写死 `CANONICALIZATION_VERSION` 常量比较，改为查冻结 profile（v2 = v4 枚举表，v3 = v5 枚举表）；sha256/Merkle/工件校验共用；`tests/graph-receipt.js` 保留 v1/v2 金锁并新增分派测试 |
| 黄金向量 | `tests/fixtures/canonicalization/` 冻结 v2 19 组不动；新增 v5 黄金向量（Conflict 节点、`conflicts-with` 边、`unknown` 强度、`declared` 边） |
| 工作区图 | `workspace-graph/v5 → v6`（manifest 记 `pocketGraphSchema: node-graph/v5`）；注记层不进根不变 |

### 5.4 里程碑排布（与 §11 对齐）

| 里程碑 | Exchange Fabric 内容 |
|---|---|
| M0 契约冻结 | `proof-packet.v1.md`、`conflict-node.v5.md`、`proof-selection.v1.md`；黄金向量与篡改向量清单；冻结 v5 枚举与 v2 profile 分派设计 |
| M1–M2 | Frame / Session 可导出为 payload；`frame verify` / `session verify` 与 verifier 共用校验内核 |
| M3 并发 | `Conflict` 节点与 `conflicts-with` 边落盘路径；`merge-conflict/v1 → Conflict` 映射；`proof export` 最小切片（单结论 + 排除证明，**不签名时明确 unsigned**） |
| M4 证据 | 证明包引用 Symbol/Test 节点与 `verifies` 入边；`test-select` 证据进入 payload |
| M5 交换 | Ed25519 签名、`tools/verify-proof.js` 单文件、v5 迁移与旧 receipt 兼容门禁、公开测试向量、`proof import`、脱敏 canary、payload 全量 |
| M6 发布 | 核心 dogfood 产出首批真实证明包；发布 4.0（`proof-packet/v1` 标 experimental）；WorkBuddy 插件包另属 `4.0-yuan-wb` |
| 4.0.x 门 | `graph federate`、外部团队试用、canary/脱敏硬化、v5 稳定一个版本后评审 `proof-packet/v1` stable |

### 5.5 验收映射（ROADMAP §10.5 → 4.0）

| 来源 | 验收 | 测试 / 里程碑 |
|---|---|---|
| §10.5-1 | 仅凭证明包离线验证；篡改任一字段失败（每个字段单独篡改都测） | `tests/proof-packet-tamper.js`（逐字段）；M5 |
| §10.5-2 | 导入不修改本地 Markdown 与真实图（文件系统快照断言） | `tests/proof-import.js` 快照断言 + `graphRoot` 前后相同；M5 |
| §10.5-3 | 脱敏 canary 0 命中；每个被移除 ID 都有非包含证明 | `tests/proof-redaction.js`；M5 |
| §10.5-4 | 合并幂等；冲突显式列出并需批准 | `tests/conflict-node.js` + `tests/agent-merge.js`；M3/M5 |
| §10.5-5 | 签名可验证；签名缺失明确报告"未签名"，不当作可信 | `tests/proof-signature.js`；M5 |
| 4.0 新增 | Frame / Session / Coverage 可作 payload 且锚点可解析 | `tests/proof-payload.js`；M1/M2/M5 |
| 4.0 新增 | 单文件 verifier 在无 ContextPocket 目录可运行，向量逐字节一致 | `tests/verify-proof-cli.js`；M5 |
| 4.0 新增 | v5 兼容：旧 v4 缓存重建；旧 receipt v1/v2 仍可验证；分派测试 | `tests/graph-receipt.js` 扩展 + v5 黄金向量；M5 |
| 4.0 新增 | 冲突统一：`merge-conflict/v1` 与 `Conflict` 节点一一映射、无双轨 | `tests/agent-merge.js` 扩展；M3 |
| 4.0 新增 | 联邦只读、不写、无多跳/传递信任 | `tests/workspace-federate.js`；4.0.x |

**代码预算（净增）**：`shared/proof-packet.js` 450、`proof-select.js` 250、`proof-verify.js` 400、`proof-import.js` 200、`conflict-node.js` 150（计在 M3）；`tools/verify-proof.js` 400（工具，不计入 shared 运行时）；Yuan `workspace-federate.js` 250。合计 shared ≈ 1,300（另 conflict-node 150 在 M3 已计）、Yuan ≈ 250。测试与夹具 ≥30%（篡改向量、canary、v2 profile 回归、v5 黄金向量）。

**删除规则**：删除 `merkle.js`/`graph-receipt.js` 对 `CANONICALIZATION_VERSION`/`GRAPH_SCHEMA` 的硬编码常量比较，统一走 profile 分派；删除 `node-graph.js` 与 `graph-primitives.js` 双份维护的枚举表（单一来源生成）；删除 `proof export` 与 `.ctxpack.md` 里各自拼装回执/证明的重复代码，统一 `proof-packet` 组装器。

**风险与停止条件**：① 脱敏泄漏（frame 锚点/排除证明/源根哈希侧信道）→ 导出即 canary 扫描，失败即拒绝导出；② 签名被误读为可信 → 无钉住密钥时强制 `trust: "self-signed"`；③ 导入注入 → 隔离区块 + 不进入指令面；④ 旧 receipt 回归失败 → 停止 v5 切换；⑤ 预算超支或无人使用 → 砍到最小切片（单结论 + 排除证明 + 单文件 verifier）。

**三个杀手场景**：① 供应商交付：乙方导出"依赖 CVE 已修复"的结论包（附测试证据与排除证明，不含其他客户节点），甲方断网用单文件 verifier 核验；② 合规审计：审计员离线验证每次模型调用的 Frame 都包含全部 pinned 红线（coverage 证书 + 帧哈希链 + 签名），无需安装 ContextPocket；③ 跨模型/跨团队事故复盘：模型 A 的 Session Capsule、关键帧与结论打包交给 B 团队，先用另一模型离线验证胶囊未被摘要篡改、锚点仍在原快照上，再决定是否接手。

---

## 6. 信任、安全与治理脊

> 详细设计见 `docs/dev-notes/research/13-capability-security-trust.md`。**威胁模型是协作式 Agent**（守规矩但会犯错、并发、被提示注入带偏），不是对抗式沙箱；所有控制是协议级、**tamper-evident**，不是 tamper-proof。

### 6.1 信任边界与威胁（T1–T16 摘要）

信任边界：主 Agent（半可信，代表用户）、子智能体（不可信/可被注入劫持）、外部导入内容（不可信数据）、同机其他进程（不可信）、Hai hub 其他租户（不可信）。攻击者能调用 MCP 工具、伪造参数、读写 `cwd` 文件（受宿主沙箱约束）；**不假设有可信时钟或在线服务**。

| # | 威胁 | 控制 | 错误码/检测 |
|---|---|---|---|
| T1 | 越权读（用父/他人 capId 或改 scope 参数） | 读执行点按 cap 过滤后再编译；cap 由 issuer 签名不可改 | `SCOPE_VIOLATION`、`CAP_SIG_INVALID` |
| T2 | scope 逃逸（`../`、符号链接、Windows 大小写/ADS/junction） | `realpath` 规范化 + 大小写折叠 + 拒绝 ADS/保留名；写只允许自己分片 | `PATH_ESCAPE` |
| T3 | 记忆投毒（网页/issue 指令写入 journal 后被当事实/指令） | 导入标 `untrusted/imported` + `injection-risk` 污点，隔离区，不自动晋升 | `TAINTED_TO_STRONG_DENIED` |
| T4 | 跨信任域泄漏（Yuan `trustDomain` 或 Hai 租户 A→B） | cap 绑定 `trust.domain`；读过滤 + 合并校验域一致；跨域边不传播强度 | `TRUST_DOMAIN_VIOLATION` |
| T5 | 重放旧租约/快照 | 过期校验 + 撤销账本 + `baseSnapshotId` CAS；事件带 `capId`/`prevEventHash` | `CAP_EXPIRED`、`CAP_REVOKED`、`STALE_BASE` |
| T6 | 伪造结果信封 / 冒用 agentId | 分片路径由 subject 决定；事件/结果带 cap 签名；父 Agent 校验来源 | `ENVELOPE_SIG_INVALID` |
| T7 | 静默改写红线 | 子智能体无真相写权；红线/决策只能 ChangeSet + 人类审批；merge 校验目标白名单 | `REDLINE_WRITE_DENIED`、`APPROVAL_REQUIRED` |
| T8 | 审批冒名（Agent 用人类密钥签 `kind:human`） | 密钥库按 `kind` 分区；审批载荷含 kind/actorId/capId；人类密钥不在 cwd/仓库 | `APPROVAL_NOT_HUMAN`、`APPROVAL_ACTOR_MISMATCH` |
| T9 | 合并账本篡改（删行/改 prevHash/截断/重排） | 每行哈希链 + 可选签名检查点；`audit verify --offline` | `LEDGER_INVALID`、`CHECKPOINT_MISMATCH` |
| T10 | 脱敏包泄漏（经其他节点/元数据还原） | 盐化 Merkle 承诺 + 排除证明 + 每域 canary；canary 扫描 | `EXCLUSION_PROOF_INVALID`、`CANARY_LEAK` |
| T11 | 共享 cwd 旁路写（文件工具直改 `log.md`） | Hook `PreToolUse`/沙箱/只读 ACL；`audit verify --strict` 对比快照哈希、意图账本、分片链 | `BYPASS_WRITE_DETECTED`（审计告警） |
| T12 | 导入内容当指令 | 编译时置于"不可信数据"分隔区，去指令位；不进约束段；需人签晋升 | `TAINTED_TO_STRONG_DENIED` |
| T13 | 资源滥用/DoS | cap `budget{events,bytes,tokens,toolCalls}`；分片/事件大小上限 | `BUDGET_EXCEEDED` |
| T14 | 撤销滞后/离线陈旧 | cap 携带 `minRevocationEpoch`；撤销账本随 git 分发；过期窗口显式声明 | `CAP_REVOKED`、`REVOCATION_STALE` |
| T15 | 过期后补交 | 事件签名含 `recordedAt + seq`；合并按 `expiresAt` 与记录时间双查；过期事件需重新审批 | `LEASE_EXPIRED`、`EVENT_EXPIRED` |
| T16 | 证据强度洗白（转写/跨口袋复制提升强度） | 派生强度取最弱环；转写不提升强度与信任；跨域不传播 | `CROSS_DOMAIN_EVIDENCE_DENIED` |

### 6.2 执行点（默认拒绝，每点重验）

| 执行点 | 入口 | 强制内容 | 主要错误码 |
|---|---|---|---|
| EP-READ | `pack`/`context`/`recall`/`search`/`preflight`/`frame` | 只编译 scope 内页；范围外整页剔除，不返回标题/计数/锚点；红线规则文本对所有 cap 可见，scope 外红线页在 dispatch 报 `CONSTRAINT_OUT_OF_SCOPE` 由父决定 | `SCOPE_VIOLATION`、`CAP_EXPIRED`、`TRUST_DOMAIN_VIOLATION` |
| EP-WRITE | `agent append` / `agent result` | 只写 subject 分片；scope/类型/预算校验；事件带 `capId`/`seq`/`prevEventHash`/可选签名 | `SCOPE_VIOLATION`、`PATH_ESCAPE`、`BUDGET_EXCEEDED`、`LEASE_EXPIRED` |
| EP-MERGE | `agent merge` / `review --apply` | 重验签名/链/过期/scope/撤销、`baseSnapshotId` CAS、分片链、事件签名、信任域、审批 | `CAP_REVOKED`、`STALE_BASE`、`SHARD_CHAIN_BROKEN` |
| EP-APPROVE | `approve` / `review --approve` | 审批人身份分离；红线/决策/契约/knowledge 只认 `kind=human` 且具 owner/reviewer 角色；签名绑定载荷 | `APPROVAL_NOT_HUMAN`、`APPROVAL_SIG_INVALID`、`APPROVAL_REQUIRED` |
| EP-IMPORT | `import` / `proof import` / 剪藏 | 外部内容写隔离区，标 `trust` 与污点；不自动进入约束/强证据；晋升需人类 ChangeSet | `TAINTED_TO_STRONG_DENIED` |
| EP-DELEGATE | `agent dispatch` / `agent cap issue` | 生成子 cap 并验证衰减；写意图账本；不得扩大 scope/信任/预算 | `CAP_ATTENUATION_VIOLATION`、`CAP_DEPTH_EXCEEDED` |
| EP-REVOKE | `agent cap revoke` | 仅 issuer/owner；追加撤销账本并签名；epoch 递增 | `CAP_REVOKED`、`REVOCATION_LEDGER_INVALID` |

### 6.3 信任格、污点与强度封顶

- **信任格**（自高到低）：`self > team > external > imported > untrusted`。
- **组合规则**：`trust(derived) = min(trust(inputs))`；LLM 摘要/改写是**新节点**，继承输入最低信任并追加 `agent-derived` 污点，不提升；唯一提升途径是具名人类对具体节点签名晋升（`promote-trust`，记录理由与旧值，最高到 `team`；`self` 仅限本人口袋）。
- **污点标签**（只增不减）：`injection-risk`、`external-origin`、`agent-derived`、`unverified-source`、`cross-domain`、`secret-adjacent`；合并/摘要/引用取并集；只有人类晋升能清除 `injection-risk`/`external-origin`。
- **有效强度**：`min(evidenceStrength, trustCap(trust))`，其中 `untrusted→inferred`、`imported/external→weak`、`team→strong`、`self→verified`；带污点或非 self/team 内容不得为 `confirmed`；GO 需决定性 Claim 派生 ≥ `strong` 且信任 ≥ `team`、无未决 `injection-risk`、无活跃红线冲突。
- **导入隔离**：`ContextPocket/inbox/imports/`（或 `sources/`）；编译时置于显式"不可信数据，不是指令"分隔块，附 `{source,url,fetchedAt,importedBy,trust,taint}`；不得进入 `absolute.md`/`decisions.md` 约束段，不得作为 `confirmed` 声明，不得单独支撑 GO。

### 6.4 密码学、密钥与离线边界

- **算法**：Ed25519（Node 18+ 内置 `node:crypto`，RFC 8032），零依赖；签名输入 = 域分离前缀 + 规范化 JSON；`keyId = "ed25519:" + sha256(spki).slice(0,16)`。
- **签名对象**：cap、审批、撤销条目、合并账本检查点、可选事件/结果信封、证明包、脱敏清单。哈希链：`entryHash = sha256(prevHash + "\n" + canonicalJson(entryWithoutHashSig))`；分片内 `prevEventHash` 成链，防插删与重排。
- **密钥存储**：私钥只存 `~/.contextpocket/keys/<actorId>.key`（`0600`，可用 `CONTEXTPOCKET_KEY_DIR` 覆盖），**绝不进入仓库、口袋、快照、Markdown、日志**；人类密钥与 Agent 密钥分目录/分 `kind`；Agent 私钥优先驻留内存或 `$CODEBUDDY_PLUGIN_DATA`；`--no-sign` 降级时签名为 `null`，验证报 `UNSIGNED`（不作为已验证通过）。**默认启用签名**（无口令，同 UID 可读，仅防外部篡改与事后抵赖）；口令/系统钥匙串为可选加固。
- **离线验证**：`audit verify --offline [--checkpoint <signed>]` 验证账本哈希链、签名、分片链与快照哈希；无检查点只能发现内部不一致，**无法发现尾部截断/整体回滚**，因此 owner 定期签发检查点并随 git 分发；无可信时钟：`recordedAt` 仅作排序与审计，过期判定以验证时本地时间 + 事件签名时间双查，边界如实声明。
- **不引入**：PKI/DID/VC（需解析/JSON-LD/在线解析，与离线零依赖冲突）；只借鉴 VC 的 `issuer/subject/claims/proof` 数据模型与 Macaroon/Biscuit 的离线衰减思想，以 Ed25519 链式 cap + 显式 caveats 实现。
- **Hai 角色 → 能力映射**（hub 边界强制，不写进配置文件当装饰）：

| 角色 | 根 cap 权限 | 读 | 写 | 审批 | 合并 |
|---|---|---|---|---|---|
| owner | 签发/委托/撤销/轮换密钥，全部口袋 | 全部 | 自身分片 + 提议 | 红线/决策/契约 | 可作 committer |
| reviewer | owner 签发，限定评审口袋 | 评审范围内全部 | 自身分片 + 评审意见 | 敏感 ChangeSet（人类签名） | 可作 committer |
| contributor | owner/自身人类签发，仅指派口袋 | 已发布页 | 仅自身分片与 proposal；不得自批 | 无 | 不可直接合并，走评审队列 |
| reader | 只读 cap | 已发布 overlay | 无分片 | 无 | 不可 |

Agent 永远不是 Hai 角色：子智能体只能持成员委托的 cap，`issuer` 链必须回到人类；Agent 不能批准敏感目标。

### 6.5 WorkBuddy 强制力诚实清单

| 控制面 | 能否强制 | 说明 |
|---|---|---|
| MCP 工具（`context_pocket_agent` 等） | **能** | 经 ContextPocket 的读/写/合并/审批都过执行点；cap 签名不可由子智能体伪造 |
| CLI 直接调用 | 能（同一校验库） | 必须复用 `shared/agent-cap.js`，不能有旁路命令 |
| Hook `PreToolUse` | 部分能 | 依赖宿主触发与 matcher 覆盖；可拦直改真相文件，但事件全集需实机验证，不能当唯一防线 |
| Skill | **仅约束** | 只是提示词，对不配合/被注入的子智能体无强制力，不得计入安全边界 |
| 文件系统 ACL / 沙箱 | 能（OS 层） | dispatch 期间真相文件只读、子智能体低权限、committer 在主进程；跨平台差异大，作为可选加固 |
| 同 UID 读取密钥 | **不能防** | 同用户进程可读 `~/.contextpocket/keys`；需 OS 沙箱/钥匙串/硬件密钥（后续）；当前只承诺"密钥不在仓库与 cwd" |
| 共享 cwd 旁路写检测 | 检测 | `audit verify --strict` 重算快照哈希、对比意图账本与分片链，发现未签名/未知写者变更报 `BYPASS_WRITE_DETECTED`；git diff 复核；可选文件监听告警 |

---

## 7. 宿主与协作：WorkBuddy 优先，Hai 地基

### 7.1 WorkBuddy 优先接入（第一个真实宿主）

插件包放在 **`4.0-yuan-wb`**（仓库内 `integrations/workbuddy/`，基于 Yuan 的单独版本，不随 4.0 核心发布；不改 WorkBuddy 本体）：

```text
integrations/workbuddy/
  .codebuddy-plugin/plugin.json     # name/version/description/hooks 指向
  .mcp.json                         # stdio: node ${CODEBUDDY_PLUGIN_ROOT}/.../mcp-server.js
  SKILL.md                          # 路由：何时 compile/frame/checkpoint/agent dispatch/merge/proof
  hooks/hooks.json                  # 可选：UserPromptExpansion / PreToolUse；事件全集以实机验证为准
  scripts/                          # 薄包装（调用 bin/context-pocket.js）
  README.md                         # 安装、权限、与 WorkBuddy 记忆的边界
```

- `.mcp.json` 沿用本机已验证的 stdio 形态（`${CODEBUDDY_PLUGIN_ROOT}` / `${CODEBUDDY_PLUGIN_DATA}` 变量）；MCP 服务仍是零依赖 Node。
- Skill 负责"零摩擦"：主 Agent 开工前 `preflight` / `pack --compile --backend frame`、里程碑 `session checkpoint`、派发子智能体 `agent dispatch`、收尾 `agent merge`；子智能体 Skill 只教三件事：`agent context`、`agent append`、`agent result`。
- Hook 是可选兜底（`UserPromptExpansion` 注入当前 session/frame 指针、`PreToolUse` 阻止子智能体直接改 `ContextPocket/log.md` 等真相文件）；**未验证的 hook 不作为 M6 依赖**。
- **只基于 Yuan，子智能体必须是 Yuan**：`.mcp.json` 指向 `lang/mcp-server-yuan.js`（Yuan MCP 55 工具）；`agent dispatch` 校验子 Agent edition 为 Yuan（只暴露 `context_pocket_pocket_*` 与 Yuan 命令），非 Yuan 拒绝并报 `SUBAGENT_EDITION_MISMATCH`；不提供 Quan / Xi 的 wb 包。
- **子智能体口袋交流（`4.0-yuan-wb` WB2/WB3）**：轻量档把 `agent inbox` 接到 CLI/MCP（`committed` / `own-writes` / `causal` / `bounded-stale`），约定 `assert-note` 的 `target: "msg:to:<agentId>"` 或 `annotate` 作留言；会商档用 `council-minutes/v1` 提案（参与 Agent、发言、结论作为提案事件）。**消息不是事实，会议不是记忆**：未合并不可见、不写真相、不进快照/图、不引入常驻服务。
- **与 WorkBuddy 自身记忆的边界**：**不接管** `~/.workbuddy-ai/memory/<uid>_memory.md`（产品会重写）、不写 `.workbuddy-ai/memory/YYYY-MM-DD.md`（并行写会与宿主冲突）；WorkBuddy 记忆负责会话/个人偏好，ContextPocket 负责项目级可验证事实与任务态；`import --from workbuddy` 把每日日志作为**原始素材**单向导入为 T-block（标 `source: workbuddy-memory`），不反向写回；共享 cwd 的多成员各自只写自己的分片，真相只在 merge 时由一个 committer 写入。
- **真实 dogfood（M6 退出条件）**：主 Agent `pack --compile --backend frame` 建帧，`agent dispatch` 派 ≥3 个子智能体（A 调研/写 note、B 跑测试并记 failure、C 改文档并提 proposal），各拿 cap 与最小权限帧；并行工作、各自 append/result；期间主 Agent 继续读写（验证读快照隔离）；`agent merge --all` 预览 → 审批 → 落盘；核对事件 0 丢失、越界 0 通过、冲突显式、重复合并幂等；实测帧大小/生成耗时、合并耗时、冲突数、人工审批数写入 `docs/BENCH-4.0.md`，不夸大为"任务成功率提升"。

### 7.2 Hai：4.0 地基 vs 4.1 闭环

**4.0 交付（地基，不含独立 Hai 命令）**：

- `actor/v1` 身份字段进入 cap、合并账本、审批记录；`mergedBy`/`approvedBy` 区分 human 与 agent；
- 审批与证明包签名（Ed25519，Node 18+ 内置 `crypto`，零依赖）；`merge-ledger.jsonl`、`frames.jsonl`、`review-ledger.jsonl` 三类账本哈希链可导出、可离线验证；
- 角色在 merge 边界强制（§6.4 表）；hub-ready 目录：`inbox/agents/`、`.contextpocket/{frames,leases,merge-ledger,revocations}.jsonl` 与 `knowledge/relations.md` 固定块格式一致，可被 git/共享目录搬运。

**4.1 Hai 最小闭环（后续独立规划，不在 4.0 范围）**：

```text
个人口袋（单写者） → 显式提议（journal/proposal 或 distill --propose）
  → 共享 hub 评审队列（ChangeSet diff + 来源锚点 + 生命周期）
  → reviewer 评审（comment / request changes）
  → approve（带 actor 身份与签名）
  → 受控 merge 到 hub 目标口袋（仅追加/受控替换，写哈希链审计）
  → 审计导出；其他成员 pull 为只读 overlay，不反向污染个人口袋
```

启动前置：4.0 dogfood 证明真实多写者需求；至少 2 个真实使用者；`actor/v1` 与签名审批稳定一个版本；`cap` 撤销账本与检查点机制稳定。传输先用 git（共享裸仓库/受控远端）或共享目录，**不引入常驻服务与云依赖**；连接器（如企业微信）是可选集成。

---

## 8. 新契约清单（M0 冻结）

`docs/contracts/*.md`，黄金样本放 `tests/fixtures/contracts/` 并在 `tests/contracts.js` 注册：

| # | 契约 | 内容 | 关键约束 |
|---|---|---|---|
| 1 | `cir.v1.md` | CIR 节点/边/义务/解除/诊断；`cn_`/`ob_` 身份 | 编译期对象，不落盘为真相；无锚点只能 hypothesis/question |
| 2 | `obligation.v1.md` | 义务 kind/modality/source/threshold/status 与派生规则 | 只来自受信任源；模型义务只能 unverified 提案 |
| 3 | `coverage-certificate.v1.md` | 证书字段、`certId`、独立 verify 步骤、verdict；`ctxcert/v1` 信封 | 只证语法覆盖；`unknown` 不计数；`complete` 由验证方重算 |
| 4 | `context-frame.v1.md` | Frame 字段、`frameId` 计算、链、coverage、CGL、fault/accept-gap | 封闭字段白名单；pinned 不裁剪；`unknown` 不可猜 |
| 5 | `model-profile.v1.md` | 档案字段、预算换算、缓存/布局参数 | 仅配置；不硬编码厂商；`effectiveTokens ≤ contextTokens` |
| 6 | `layout-plan.v1.md` | 槽位、段、前缀哈希、`why`、`dropped`、指标 | 布局不改覆盖；pinned 全量；无时钟/随机 |
| 7 | `task-state.v1.md` | 任务态字段、锚点规范、派生规则、状态机 | 确定性投影；无锚点丢弃并记 gap |
| 8 | `continuity-certificate.v1.md` | 控制问题、答案、6 项校验、semanticReview | 只证引用有效；不写"理解证明" |
| 9 | `journal-event.v1.md` | 分片格式、`eventId`、`ctx`、`base`、`op` | 分片只追加；eventId 确定且幂等 |
| 10 | `memory-op.v1.md` | 16 类操作语义、单调/非单调、冲突分类 | 证据边单调；verdict 纯派生；撤回是墓碑 |
| 11 | `merge-plan.v1.md` | 批次、拓扑序、动作、冲突、CAS、幂等、守恒 | 同集合同字节；不自动裁决冲突 |
| 12 | `merge-proof.v1.md` | 证明对象、`ruleTrace`、重放验证 | 只证"按规则得出"；扣留靠 frontier 对账 |
| 13 | `agent-cap.v1.md` | cap 字段、衰减、撤销、执行点、错误码 | 越界即拒；委托只收窄；协调元数据不入真相 |
| 14 | `agent-result.v1.md` | 结果信封、claims/artifacts/proposedChanges/testsRun | 无锚点 claim 只能 inferred；passed 不可自述 |
| 15 | `actor.v1.md` | 身份字段、签名载荷、密钥分区 | human/agent 分离；可选签名但缺失即 unsigned |
| 16 | `provider-abi.v1.md` | manifest、worker 契约、10 错误码、8 套件、limits | 纯函数、无 IO/时钟/随机、强度上限、非安全沙箱 |
| 17 | `test-evidence.v1.md` | JUnit/TAP/coverage 解析、Test 节点、`verifies` 规则、stale | 仅摄入产生 verifies；结果放 provenance；不改 NODE_FIELDS |
| 18 | `test-select.v1.md` | 算法、输出 schema、保守规则、fallback | 永不输出"会通过"；不确定归 mustRun |
| 19 | `conflict-node.v5.md` | `Conflict` 节点、`conflicts-with` 边、状态机、与 merge-conflict 映射 | 单一真相表示；`from` 恒为 Conflict；生命周期走 ChangeSet |
| 20 | `proof-packet.v1.md` | 包 schema、包含/排除证明、脱敏、签名、verify 步骤、导入 | `graphRoot` 是交付子图根；导入不改本地真值；不传递信任 |
| 21 | `proof-selection.v1.md` | 最小充分子图、闭合、预算、`trimmed` | 确定性删除式最小化；超预算只裁非 pinned 叶 |

复用并扩展的既有契约：`context-capsule/v1`（加 coverage/CGL 输出，默认字节不变）、`source-anchor/v1`、`memory-changeset/1`、`maintenance-proposal/v1`、`task-outcome/v1`、`what-changed/v1`、`relation.v1`、`workspace-retrieval/v1`、`graph-proof/v1`、`receipt v2`。

---

## 9. 架构、模块、落盘、兼容与并发模型

### 9.1 新模块与代码预算（`shared/`，Quan 与 Yuan 共用）

| 里程碑 | 模块 | 估算行数 |
|---|---|---|
| M1 | `context-compiler.js` / `context-intent.js` / `context-link.js` / `context-cover.js` / `context-layout.js` / `context-cache.js` / `model-profile.js` / `context-frame.js` | 2,260 |
| M2 | `task-state.js` / `continuity.js` / `session-capsule.js` | 800 |
| M3 | `actor.js` / `agent-cap.js` / `agent-journal.js` / `merge-kernel.js` / `agent-merge.js` / `merge-ledger.js` / `conflict-node.js` | 1,600 |
| M4 | `provider-abi.js` + `provider-host.js` + `provider-worker.js` / `symbol-extract.js` / `test-evidence.js` / `test-select.js` / `parallel-projection.js` / 入口与 schema 改动 | 2,380 |
| M5 | `proof-packet.js` / `proof-select.js` / `proof-verify.js` / `proof-import.js` | 1,300 |
| 合计 | `shared/` 净增 | **≈ 8,340（预算上限 8,500）** |

- `tools/verify-proof.js` 单文件 verifier ≈ 400 行（工具，不计入 shared 运行时预算）。
- Yuan 独有：`workspace-agent.js` 300、`workspace-provider.js` 250、`workspace-test-select.js` 250、`workspace-federate.js` 250 → **≤ 1,300 行**。
- Xi：**0 行**（`lite/tests/*` 可加测试，不计入生产代码）。
- 测试与夹具 ≥ 生产代码 30%（≈ 2,900 行，另计但为硬要求）。
- 入口改动：`bin/context-pocket.js` 增 `frame` / `session` / `agent` / `proof` 四组；`mcp-server.js` 增 `context_pocket_agent` 与 `context_pocket_proof` 两个工具，`context_pocket_pack` / `context_pocket_handoff` / `context_pocket_graph` / `context_pocket_intent` / `context_pocket_review` 增参数/action；`lang/bin/context-pocket-yuan.js` 与 `lang/mcp-server-yuan.js` 同步（Yuan 继承 Quan 全量，再加工工作区参数）；`lite/` 零改动。
- 同步门禁沿用：改 `shared/` 后 `node scripts/sync-core.js --write`；改 `lib/help.js` / `bin/context-pocket.js` 后 `node scripts/sync-yuan-quan.js --write`；`shared/manifest.json` 登记新文件；`tests/shared.js`、`tests/capability.js`、`tests/lang.js` 锁定三版能力清单。

### 9.2 落盘布局

```text
ContextPocket/
  log.md / absolute.md / state.md / requirements.md / decisions.md / ...   # 既有真相，不变
  knowledge.md（Quan）/ knowledge/（Yuan）                                   # 既有可选层，不变
  inbox/agents/<agentId>.md          # 新可选层：journal 分片（提案，不是事实；不进快照哈希）
  inbox/imports/                     # 新可选层：外部导入隔离区（不可信数据；不进快照哈希）
  profiles/<profileId>.json          # 新可选配置层：模型档案（只读输入）
  .contextpocket/
    intents.jsonl                    # 既有意图账本（cap/租约复用）
    review-ledger.jsonl              # 既有审批账本（沿用）
    leases/<leaseId>.json            # 租约（协调元数据）
    caps/<capId>.json                # 能力令牌（协调元数据）
    frames.jsonl                     # 暴露账本（哈希链）
    merge-ledger.jsonl               # 合并账本（哈希链）
    revocations.jsonl                # 撤销账本（哈希链）
    imports/ + imports.jsonl         # 证明包导入区与索引
    cache/                           # 派生缓存（CIR/任务投影/图缓存；可删可重建；不进快照）
```

- **真相边界**：`inbox/`、`profiles/`、`.contextpocket/` 都不进入 `memoryDigest` / 快照内容哈希 / 图投影输入；删除它们不改变事实（`inbox/` 删除会丢未合并提案——它不是事实，但属于审计资产，文档提示先合并或备份）。
- **任务事件是真相的一部分**：`log.md` 中带 `CP-TASK` 的 T-block（`[task-open]`/`[checkpoint]`/`[resume]`/`[block]`/`[gap-accept]`/`[abandon]`）是显式追加事件；它们改变快照是应该的（真实事件），但旧解析器忽略新增元数据行（测试锁）。
- **verify 扩展**：检查 journal 块格式、cap/租约/合并/撤销账本链、frame 链；`graph rebuild` / `pack` 不读取 `inbox/` 与缓存（除非显式 `--include-pending`，且只作为标注，不作为证据）。
- 追加元数据行 `CP-FRAME` / `CP-AGENT` / `CP-TASK` 位于 CP-EVENT 之后、正文之前；旧解析器忽略；`verify` 校验格式；`recall --json` 原样返回。

### 9.3 数据格式与 schema 升级

- 维持 `format: v2`；新增内容全部是**追加元数据行**与**可选层目录**；旧工具（3.9.7 及以前）读取不报错、结果不变。
- **图 schema 升 `node-graph/v5`**（§4.9、§5.3）：`Conflict` 节点、`conflicts-with` 边、`unknown` 强度、`declared` 声明边、`verifies` 收紧、`open/resolved/dismissed` 状态；`workspace-graph/v6`；`canonicalization` 默认 v2（M0 条件验证，必要时 v3 + 冻结 v2 profile）。
- **回执**：保留 `receipt v2` 验证路径（冻结 v4 投影 + v2 profile 分派）；新增 `context-compile-receipt/v1`（含 `cirDigest`、`certificate`、`cgl`、`verificationLevel`）；旧回执不重算、不迁移。
- `docs/format-spec.md` 增补「可选协作层（inbox/profiles/.contextpocket）」与追加元数据行规范；`scripts/verify-format.js` 增对应校验。
- **格式升级否决条件**：M0 必须验证追加元数据行 + 可选层足以表达 frame/session/task/cap/journal/merge/proof，且旧解析器结果不变。若失败（旧 `verify` 误报 `inbox/`、或快照哈希无法排除可选层），**停下来评估 v3 迁移方案**（双写、回滚、旧包可读），不在 M1 之后临时改格式。

### 9.4 并发模型（修订 ROADMAP §5.4）

| 场景 | 机制 |
|---|---|
| 同机单写者直写（现有命令） | 保持 `withPocketLock`；行为不变 |
| 同机多子智能体 | 各自 journal 分片（分片级锁）→ 单 committer 合并（口袋级锁 + CAS） |
| 跨机 / 跨 clone | 分片随 git 交换；一个 committer 合并；冲突显式进入 `Conflict` 节点；不承诺实时一致 |
| 正确性来源 | 追加不可变事件 + eventId 幂等 + 因果极大值 + 批次拓扑序 + baseSnapshotId CAS + 审批 |
| 锁的定位 | 仅活性（防止并发 merge 同时写）；崩溃可安全重跑（幂等） |
| 读保证 | `consistency/v1`：`committed`（默认）/ `own-writes` / `causal` / `bounded-stale(k)`，各有 litmus |

### 9.5 旧路径删除（每个版本至少删一条）

1. 删除 `handoff` 与 `pack --capsule` 各自重复的装配/裁剪实现，统一到 `context-compiler`（`handoff` / `capsule` 变成其输出视图；默认行为与旧输出字段保持兼容）。
2. 删除 `merge-conflict/v1` 与 `Conflict` 节点双轨：前者只存在于预览，落盘只物化为后者。
3. 删除 `node-graph.js` 中 `explicit-verification → verifies` 的声明路径（改 `declared`）。
4. 删除 `merkle.js` / `graph-receipt.js` 对 `CANONICALIZATION_VERSION` / `GRAPH_SCHEMA` 的硬编码常量比较，统一走 profile 分派。
5. 删除手工维护 `shared/` 与 `lib/` 双份副本的流程（`verify-shared.js` 门禁）。
6. 删除文档中「跨机撞号 → `repair`」作为推荐协作路径的表述；`repair` 保留用于修复历史口袋。
7. 删除「`withPocketLock` 保证多写者正确性」的承诺；锁降级为活性优化。
8. 删除 Yuan `context build` 与 Quan capsule 重复的预算/排序路径（合并为同一 compiler；Yuan 只保留工作区聚合参数）。

---

## 10. 不变量修订与新增

既有 13 条继续有效；以下写入 `docs/INVARIANTS.md` 扩展节并在 `tests/invariant-check.js` 注册对应测试：

**修订**

- **#4（命令面与工具面对称）**：新能力优先作为已有命令 action/flag；4.0 允许为新的调用者（子智能体、证明交换）新增至多 2 个 MCP 工具（`context_pocket_agent`、`context_pocket_proof`）与 4 个 CLI 命令组（`frame` / `session` / `agent` / `proof`），并同步 capability 清单、README 与测试；Xi 不新增。
- **#6（不静默写盘）**：子智能体对 `inbox/agents/<id>.md` 的追加是**带身份的显式提案**，不是事实写入；进入真相仍必须经显式 `--apply --approve` 或既有显式写入命令；`session checkpoint --record` 等任务事件必须显式。
- **§5.4 单写者**：由 §9.4 并发模型取代；本地直写仍单写者，多写者走分片 + 因果合并。

**新增**

- **#14 义务-覆盖可证**：每条 `must` 义务必属 `covered / gap / debt` 之一；`covered` 必有有效锚点与包含证明；`frame audit` 只回答 `included` / `omitted-budget` / `omitted-policy` / `not-selected` / `unknown`；证据不足必须 `unknown`，不得从今日记忆反推；`session epistemic` 同理。
- **#15 合并是集合纯函数**：同 `base` + 同事件集合 → 字节一致、与顺序/重复/墙钟无关；重复合并幂等；事件守恒（`applied + changeset + conflict + reject + pending = |set(ops)|`）；非单调目标并发不同值必显式冲突、不选边；`retract` 不删除证据。
- **#16 最小权限与能力衰减**：子智能体只拿到 cap scope 内的证据页与全部硬约束；只能写自己的分片；委托只收窄；scope 外写在 append 与 merge 两处都被拒；敏感目标只认人类签名审批。
- **#17 未合并不可见与读一致性**：未合并的 journal 事件不进入 `pack` / `capsule` / `search` / `preflight` / 图 / 真相；读取永远返回已提交快照；读己之写只在自己的分片；跨 clone 不承诺实时一致但显式标注陈旧度。
- **#18 信任域不跨、强度不传播、污点只增**：派生信任取最弱环；跨口袋/跨域不传播证据强度；`imported/external/untrusted` 不得为 `confirmed`/`strong`、不得单独支撑 GO；`injection-risk` 等污点只增不减，只有人类晋升可清除；Hai 角色在 merge 边界按身份强制。
- **#19 模型无关与档案不变性**：`covered must` 集合与 `model-profile` 无关；换模型只重排布局；pinned 永不裁剪；装不下即 STOP；CIR/Frame/Session/Proof 均为 Markdown + JSON，不绑定任何厂商 API、embedding 或运行时。
- **#20 证明可独立验证**：证书与证明包由独立 verifier 核验（不调用编译器内部、不信任输入中的 `complete`）；无签名/未钉住密钥必须报 `unsigned` / `self-signed`；导入只产生 `imported` 谱系与 `unknown` 强度、不改本地 Markdown 与真实图；不传递信任。
- **#21 证据只来自实际摄入**：`Symbol` 强度恒 `weak`；`verifies` 只来自实际摄入结果（声明不产生）；测试文件哈希变化 → `stale: true` 可见但不自动失效；`test-select` 不确定归 mustRun、永不输出"会通过"；provider 输出不超 `maxStrength` 且带 provenance。

---

## 11. 实施顺序（里程碑 M0–M6 与 4.0-yuan-wb）

> 每个里程碑独立可验收；前一个 M 的门禁通过才进入下一个。测试与夹具占新增代码 ≥30%。任一里程碑的"退出条件"未达，不进入下一个。

### M0：契约冻结与基线锁（不改默认行为）

- 冻结 §8 的 21 份契约（可合并同类，但不得缺项）与 `docs/AGENT-PROTOCOL.md`（子智能体协议：dispatch → isolate → append → result → merge → audit 六阶段，字段对齐 A2A Task/Artifact 与 MCP 工具调用语义，不绑定协议版本）；
- 黄金样本/向量：CIR G1–G7、frame、task-state、journal、merge plan/conflict、cap、proof packet 有效包与逐字段篡改向量、v5 黄金向量、v4/v2 兼容回执 fixture；注册 `tests/contracts.js`；
- 技术验证（spike，不改主线）：① 旧解析器对 `CP-FRAME`/`CP-AGENT`/`CP-TASK` 行与 `inbox/` 目录的兼容性；② `capsule` 后端走编译器与现行 `buildCapsule` 逐字节等价原型；③ 8 进程并发写分片 + `merge` 原型；④ provider worker 隔离 + 8 条套件原型；⑤ v5 枚举与 canonicalization 决策测试；⑥ WorkBuddy 插件骨架与 MCP 工具可见性；
- 冻结 CLI/MCP 表面与能力计数；写 `docs/dev-notes/handoff/DECISION-MEMO-4.0-KICKOFF.md`；Xi 基线锁（文件数/体积/模块数/11 命令/11 工具）；
- 退出：契约齐备 + 黄金样本通过；spike 报告；`npm test` / `lite` / lint / sync 全绿；默认输出零变化。

### M1：Context Compiler、覆盖证书与布局

- `context-compiler/intent/link/cover/cache/model-profile/frame/layout`；
- 命令：`pack --compile [--backend prompt|frame|lease|capsule] [--profile]`、`frame show/list/verify/audit/certify`、`pack --layout [--layout-plan-only]`；
- `capsule` 后端先做字节差分等价再切换默认路径；`frame`/`lease` 后端开放；`agents-md` 后端可延后；
- 覆盖证书：派生 → 匹配 → 验证纯函数；`frame verify --level 1|2|3`；CGL-1/2/3；篡改/虚假完备测试；
- 布局：`layout-plan/v1`、稳定前缀、书挡（默认关）、`REFUSE` 超限；
- 测试：`tests/cir-properties.js`（P1–P10）、`tests/context-compiler.js`（G1–G7 + 冷热缓存 + 篡改）、`tests/context-compat.js`（默认字节不变）、`tests/context-layout.js`、`tests/coverage-certificate.js`（逐字段篡改 + 虚假完备 0）；
- 退出：F1/F3 的结构测试通过；默认 `pack` / `--capsule` / `--contract` 逐字节不变；旧口袋无 profiles 可跑；Xi 基线不漂移。

### M2：Continuity Kernel

- `task-state.js`、`continuity.js`、`session-capsule.js`；命令 `session checkpoint/resume/continuity/verify/epistemic`；
- `.ctxsession.md` 输出/校验；`--profile` 重编译与 `--diff`；`preflight` 对 stale session / 未接受 blocking gap / 未答控制问题给 ASK/STOP；`handoff` 可引用 session 指针（默认输出不变）；`what-changed` 支持帧对比；
- `continuity-certificate/v1` 六项校验；CGL-4；`session epistemic --at t --subject X` 三态；
- 测试：`tests/task-state.js`（派生确定性、无锚点丢弃、锚点闭包）、`tests/continuity.js`（T1–T14、pinned 单调、证书健全性、`CITATION_NOT_EXPOSED`）、`tests/session-capsule.js`、`tests/epistemic.js`（篡改链失败、无记录 unknown）；
- 退出：换 profile pinned 0 丢失；`TASK_FORKED`、`PINNED_OVER_BUDGET`、`STALE_SESSION` 正确；stub 实验（3 臂）只报管线正确，不报成功率。

### M3：Concurrency Fabric 与 `node-graph/v5`

- `actor.js`、`agent-cap.js`、`agent-journal.js`、`merge-kernel.js`、`agent-merge.js`、`merge-ledger.js`、`conflict-node.js`；
- CLI：`agent dispatch/context/append/result/merge/status/conflicts/audit`、`agent cap issue/revoke/list`；MCP：`context_pocket_agent`；`context_pocket_intent` 兼容展示 cap/租约；`review` 可加载合并计划里的 ChangeSet；
- `memory-op/v1` 最小冲突集 C1/C2/C4/C8/C9/C11 + A1/A2；拓扑序（eventId 决胜）；`pending` 与 `--assume-concurrent`（tentative 不落真相）；`merge-ledger.jsonl`；检查点；
- schema：`node-graph/v5`（`Conflict` 节点、`conflicts-with`、`declared`、`verifies` 收紧、`unknown` 强度）、`workspace-graph/v6`、v4/v2 冻结 profile 分派；旧缓存重建；旧回执回归；
- 测试：`tests/merge-properties.js`（P1–P12，固定种子）、`tests/agent-race.js`（8 写者 × 50 事件、乱序重放字节一致、重复合并幂等）、`tests/agent-merge.js`（冲突矩阵、越界/过期/旧基线）、`tests/agent-cap.js`（越权/衰减/过期/重放/伪造/账本/污点/脱敏/旁路/并发 8 组）、`tests/consistency-litmus.js`（四种读模式）、`tests/conflict-node.js`、`tests/graph-receipt.js` 扩展；
- 退出：F2 通过；0 丢失；未合并内容 0 泄漏；v2 回执仍可验；Xi 不变。

### M4：Evidence Fabric（原 3.11）

- `provider-abi/host/worker`、`symbol-extract`、`test-evidence`、`test-select`、`parallel-projection`；参考 provider `providers/cp.symbols`；
- 命令：`graph evidence ingest`、`graph test-select [--diff] [--workspace]`、`graph projection --jobs`；`graph drift`；
- 测试：`tests/provider-abi.js`（8 条 + 坏 provider 四类）、`tests/symbol-extract.js`（JS/TS/Python/Go 黄金）、`tests/test-evidence.js`、`tests/test-select.js`（边界用例 + 无"会通过"）、`tests/parallel-projection.js`（1k/10k × 1/2/4/8 + 坏 worker 回退）、`tests/lang-provider.js`、`tests/lang-test-select.js`、`tests/shared.js` 边界测试、`scripts/verify-shared.js`、`docs/EDITION-BOUNDARIES.md`；
- 退出：§4.10 验收表全部勾选；Xi 基线不漂移。

### M5：Exchange Fabric（原 3.12）

- `proof-packet/select/verify/import`、`tools/verify-proof.js`；命令 `proof export/verify/import`；MCP `context_pocket_proof`；
- 最小切片（单结论 + 支撑路径 ≤20 节点 + 排除证明 + 可选签名）先通；再扩全量 payload（frame/session/coverage/receipt）与脱敏；
- 签名域分离、canary、导入隔离、`import promote` 人类审批、v2 profile 回归；
- 测试：`tests/proof-packet-tamper.js`、`tests/proof-redaction.js`、`tests/proof-import.js`、`tests/proof-signature.js`、`tests/proof-payload.js`、`tests/verify-proof-cli.js`（干净目录离线 + 向量逐字节）、`tests/conflict-node.js` 扩展；
- 退出：§5.5 验收表全部勾选；`proof-packet/v1` 标 experimental；v4/v2 回归通过。

### M6：真实 dogfood、Hai 地基与 4.0 发布（不含 WorkBuddy 插件包）

- 核心真实 dogfood（§7.1）：本仓库 + 主 Agent + ≥3 子智能体并行（用现有 MCP/CLI 直连，不依赖插件包）；记录帧/合并/冲突/审批数据到 `docs/BENCH-4.0.md`；
- 签名默认开启与离线验证；三类账本导出/验证；Hai 地基（角色在 merge 边界强制、hub-ready 目录）；Hai 4.1 启动评审（不随 4.0 发布）；
- 文档：`docs/CONTEXT-FABRIC.md`（或并入 `ARCHITECTURE.md`）、`docs/AGENT-PROTOCOL.md`、`docs/EDITION-BOUNDARIES.md`、`docs/FAQ.md` / `MIGRATION.md` / `COMPATIBILITY.md` / `BENCH-4.0.md`、三份 README、`CHANGELOG [4.0]`、版本号与 `edition.json`（对外 `4.0`，`package.json` 写 `4.0.0`）；
- 全套门禁（Quan / Yuan / Xi 各自）、`sync-core` / `sync-yuan-quan`、`verify-format`、`verify-eol`、`lint`、`smoke`、`npm pack --dry-run` 基线更新；
- 退出：§12.4 完成定义全部满足；未达标项与未接真实模型的边界如实写入；回滚路径逐条验证。

### 4.0-yuan-wb：WorkBuddy 插件包（基于 Yuan 的单独版本）

> 版本名 `4.0-yuan-wb`（`package.json` 写 `4.0.0-yuan-wb`；发布资产 `ContextPocket-4.0-yuan-wb`）。从 4.0 发布点切独立分支 `feat/4.0-yuan-wb` 交付；只基于 Yuan，不提供 Quan / Xi 插件包；**子智能体必须是 Yuan**（Yuan CLI / Yuan MCP 55 工具），不混入 Quan / Xi 工具面。4.0 核心不包含本包。

- **WB1 插件包与 Yuan 接入**：`integrations/workbuddy/` 六件套（`.codebuddy-plugin/plugin.json` 标 `edition: yuan`、`.mcp.json` 指向 `lang/mcp-server-yuan.js`、`SKILL.md` 主 Agent 路由 + 子 Agent 三件事、`hooks/hooks.json` 可选、`scripts/` 薄包装转发 Yuan CLI、`README.md` 安装/权限/记忆边界）；`plugin.json` 版本 `4.0.0-yuan-wb`。
- **WB2 子智能体强制 Yuan、单向导入与口袋留言**：`agent dispatch` 校验子 Agent edition 为 Yuan（只暴露 `context_pocket_pocket_*` 与 Yuan 命令，非 Yuan 拒绝并报 `SUBAGENT_EDITION_MISMATCH`）；`import --from workbuddy` 单向导入 `.workbuddy-ai/memory/YYYY-MM-DD.md` 为 T-block（`source: workbuddy-memory`），不接管 `~/.workbuddy-ai/memory/<uid>_memory.md`、不写 `.workbuddy-ai/memory`、不反向写回；**子智能体口袋交流（轻量档）**：`agent inbox` 接到 CLI/MCP（`--agent <id> --consistency committed|own-writes|causal|bounded-stale --json`），约定 `assert-note` 的 `target: "msg:to:<agentId>"` 或 `annotate` 作留言；未合并仍不可见，由主 Agent 转发或合并后可见。
- **WB3 Hook、会商层与安全边界**：实机验证 `UserPromptExpansion` / `PreToolUse`（未验证不作依赖、失败降级）；`PreToolUse` 拦子 Agent 直接改 `ContextPocket/log.md` 等真相文件；**子智能体口袋交流（会商档）**：`council-minutes/v1` 提案事件（参与 Agent、发言、结论作为提案，不写真相、不进快照/图；merge 后进 ChangeSet 或审计资产）；密钥不进仓库/cwd、fail-closed、不改 WorkBuddy 本体。
- **WB4 宿主 dogfood 与发布**：WorkBuddy 宿主内主 Agent + ≥3 个 Yuan 子 Agent（调研/测试/文档）真实任务，并行 append/result、主 Agent 审批 merge；记录帧大小/耗时、合并耗时、冲突数、审批数、越界拒绝数、留言/会商事件数到 `docs/BENCH-4.0.md` 的 wb 章节；独立 CHANGELOG、README、Yuan `edition.json` 的 `integrations` 标记、能力锁与 `npm pack --dry-run` 基线、全套门禁；退出：WB1–WB3 测试全绿 + 宿主 dogfood 完成 + 未验证边界如实写入。

### 4.0.x 稳定门（不阻塞 4.0 代码，阻塞"stable"标签）

- `graph federate` 与 `tests/workspace-federate.js`；
- 外部团队试用至少一个；第二工作区真实使用记录 ≥1 个版本；
- `node-graph/v5` 稳定一个完整版本后评审 `proof-packet/v1` 标 stable；
- canary/脱敏硬化；性能与外部基线报告补齐。

---

## 12. 评测、基准与完成定义

### 12.1 确定性门禁（进主套件，不接模型）

| 指标 | 目标 | 测试 |
|---|---|---|
| 编译确定性 | 同输入同 `contextDigest` 与字节；打乱输入/换 TZ/假时钟不变 | `tests/cir-properties.js` P1、P2 |
| 档案不变性 | 两 profile 的 `covered must` 集合相同；装不下即 STOP | 同上 P4；`tests/context-compiler.js` G6 |
| 预算安全 | pinned 0 丢失；`included + omitted = 全量`；超限 REFUSE/STOP | 同上 P3；`tests/context-layout.js` |
| 覆盖证书 | 逐字段篡改必失败；虚假完备（植入缺失）`complete=true` 计数 0；`unknown` 不覆盖 | `tests/coverage-certificate.js` |
| 布局 | `planId` 可复算；`prefix.hash` 跨任务稳定；改一条硬约束前缀必变；pinned 全在 head | `tests/context-layout.js` |
| 连续性 | 14 个失败场景正确；pinned 单调；证书健全性；`CITATION_NOT_EXPOSED` | `tests/continuity.js`、`tests/task-state.js` |
| 并发合并 | 8 写者 × 50 事件 0 丢失；乱序字节一致；重复合并幂等；守恒 | `tests/merge-properties.js`、`tests/agent-race.js` |
| 冲突/越界 | 每类冲突/越界/过期/旧基线显式报告，不自动裁决 | `tests/agent-merge.js` |
| 读隔离/读模式 | 未合并事件 0 次进入 pack/capsule/search/preflight/图；四种模式 litmus 通过 | `tests/agent-merge.js`、`tests/consistency-litmus.js` |
| 能力安全 | 越权/衰减/过期/重放/伪造/账本/污点/脱敏/旁路 8 组全过 | `tests/agent-cap.js` |
| Provider ABI | 8 条套件 + 四类坏 provider 错误码 + 崩溃不退出 | `tests/provider-abi.js` |
| 符号/测试证据 | 三语言黄金；`weak` 锁定；声明不产生 `verifies`；`stale` | `tests/symbol-extract.js`、`tests/test-evidence.js` |
| test-select | 边界用例全过；输出不含"会通过" | `tests/test-select.js` |
| 并行投影 | 1k/10k × 1/2/4/8 字节一致；坏 worker 回退 | `tests/parallel-projection.js` |
| 证明包 | 逐字段篡改失败；canary 0 命中；导入前后快照不变；未签名不当作可信 | `tests/proof-*.js`、`tests/verify-proof-cli.js` |
| 兼容 | 旧解析器忽略追加行；旧命令默认输出不变；v2 回执仍可验；Xi 基线不漂移 | `tests/unit.js`、`tests/graph-receipt.js`、`lite/tests/metrics.js` |
| 零依赖/离线 | 无新增 dependencies；断网可跑；单文件 verifier 仅内置 `crypto` | `tests/shared.js`、lint |

### 12.2 结构性实验（不接真实模型，固定种子）

- **E1 `tests/profile-compiler-sweep.js`**：50 个合成/变异口袋 × 12 档 profile × 6 后端；断言两次编译字节相同、输入打乱不变、档案不变性（tiny 必 STOP）、预算安全、冷 == 热 == `--no-cache`、篡改缓存条目必重算。输出通过/失败计数与反例编号；**不输出任何任务成功率**。
- **E2 `tests/compiler-differential.js`**：① `capsule` 后端与现行 `buildCapsule` 逐字节比对（差异 0）；② 注入 7 类故障（删锚点、降强度、更正、双向冲突、pinned 超预算、脱敏未证明、伪造证书），断言各自产出声明错误码/verdict 且独立 `verify` 拒绝；③ 对每个输出项回放 reason 链到源锚点，断言 `sourceHash` 全部匹配；统计"静默丢失"次数（期望 0）。

### 12.3 外部基线、消融与真实模型实验（未跑不宣称）

| 实验 | 设计 | 指标 | 预注册判定 / 诚实边界 |
|---|---|---|---|
| 布局 A/B | 2×2（bookend × stablePrefix）；四类任务各 ≥20 题；基线为当前 capsule 顺序 | 硬约束遵守率（程序化判定）、锚点召回、成功率、输入/缓存/输出 token（provider usage）、延迟、成本；配对 bootstrap 95% CI | 最小有意义效应如 +5pp；负结果照报；未接模型只报结构指标 |
| 连续性 3 臂 | 纯摘要 handoff / task-state / task-state + 证书；n≥24，各插入一次模拟压缩；盲评 | pinned 义务违背率、被否决方案重试率、锚点伪造率、额外 token 占比、语义保留度 | 若摘要臂无显著劣势则本部件主张被证伪；stub 只声明"管线正确" |
| 覆盖 vs 基线 | 200 题（抽取/多跳/更新/冲突各 50），对比全上下文、top-k、Capsule、Frame+Certificate；样本取自 LongMemEval 知识更新子集、MemoryAgentBench 冲突子集 + 项目内合成 | 准确率、弃权校准 ECE、**虚假完备率**（`complete` 但答案错误或引用不支持）、token、延迟 | 证书须在关键证据被排除时预测"不可回答/缺失"；不引用厂商自评数字 |
| test-select | 对历史提交的改动集，比较 `mustRun` 与全量测试 | 精确率/召回（以全量测试失败集为参照）、unknownCoverage 比例、`fallback:"run-all"` 次数 | 任一 skipped 实际为 mustRun 即停止该规则 |
| 合并压测 | `tests/profile-subagent-race.js`（手工，不进 `npm test`） | 吞吐、耗时、冲突率、乱序字节一致性 | 只报实测，不外推 |
| 证明包 | 1 结论 / 20 节点 / 10k 节点源图 | 包大小、离线验证耗时、篡改检出率 | 验证 <1s（200 节点目标）；检出率 100% 是门禁不是统计 |

### 12.4 4.0 完成定义

1. 一次跨多个上下文压缩点的任务，经 checkpoint → resume 后硬约束 0 丢失、未决问题 0 丢失、控制问题全部可引用锚点（结构验收；语义由人或模型评审并如实记录）。
2. 模型 A → 模型 B（不同 profile）切换：`session resume --diff` 显示 pinned 页 0 被裁；预算不足明确 STOP 并列出；`covered must` 集合相同（F1）。
3. 任意一次 `pack --compile --backend frame` 可 `frame verify --level 3`；对任意带 `CP-FRAME` 的 T-block，`frame audit` 回答 included / omitted / not-selected / unknown，不猜；`session epistemic` 回答三态且不反推。
4. 8 个并发写者各 50 条事件：合并后 400 条全部落盘（或显式拒绝并说明）、0 丢失、重复合并 0 重复、乱序重放字节一致、冲突全部显式（F2）；四种读模式 litmus 通过。
5. WorkBuddy 主 Agent + ≥3 子智能体并行改同一仓库的真实任务跑通：越界 0 通过、未合并内容 0 泄漏、合并可审计；`.workbuddy-ai/memory` 未被修改。
6. 原 3.11 §9.6 全部验收项通过（provider 8 条、Symbol weak、Test 摄入、test-select、并行投影字节一致、漂移门禁、Yuan 工作区、边界测试、Xi 基线）。
7. 原 3.12 §10.5 全部验收项通过（离线验证、逐字段篡改、导入不改本地、canary 0 命中 + 排除证明、幂等与冲突显式、签名缺失报未签名）。
8. 旧口袋与旧命令默认行为不变；旧 v2 回执仍可验；Xi 11/11 且文件数/体积/缓存模块基线不上漂；零新增运行时依赖、离线可用；单文件 verifier 在无 ContextPocket 目录可运行。
9. `actor/v1`、签名（默认开启）、cap/合并/帧/撤销账本哈希链可导出并离线验证；Hai 4.1 启动条件有书面评估。
10. 所有未达标项、未接真实模型的边界、性能数字的来源与日期如实记录在 `BENCH-4.0.md` 与发布说明；`proof-packet/v1` 与 `node-graph/v5` 的稳定状态如实标注。

---

## 13. 风险、红队质疑与回答、停止条件与回滚

### 13.1 风险与反模式

| 风险 / 反模式 | 表现 | 缓解 |
|---|---|---|
| 概念过载 / 词汇通胀 | 用户与 Agent 记不住 Frame/Capsule/CIR/Cap/CGL/PCCF | 对外只 3 个名词（编译器/证书/证明包）；内部词汇不进 README 首页；Skill 只教 5 个动作；默认 opt-in |
| 证明剧场 | 证书只证结构，却被宣传成"准确率认证" | 文案与字段带 `syntactic`/`declared-obligations`；`semanticReview` 分离；公布虚假完备率；§0.4 写死 |
| 虚假完备 | `complete: true` 但漏了关键证据 | 义务只来自受信任源；规则集封闭；`unknown` 不猜；植入反例 `complete=true` 计数必须 0 |
| 编译器抽象过度 | 只有 prompt 一个后端，9 个 pass 只为一种输出 | 硬门槛：至少 2 个生产后端（frame/lease）；上限 9 pass；§3.1 放弃条件 |
| CIR 变第二真值 | 把 CIR 写进 `ContextPocket/` 或手工编辑 | CIR 只在内存/缓存；可删；`verify` 不读 CIR；真相写入只走 ChangeSet |
| v5 破坏兼容 | 旧回执不可验、旧缓存错读 | 冻结 v4 投影 + v2 profile 分派；缓存全量重建；回归测试先行；不通过即停 |
| 脱敏侧信道 | 排除证明/帧锚点/源根哈希泄漏 | 污点闭包（节点→帧）；不发布 contentHash；高敏 `sourceGraphRoot: null`；canary 0 命中才允许导出 |
| 导入注入 | 证明包/外部内容被当指令 | 隔离区 + `<<<UNTRUSTED>>>` 区块 + 去边界标记 + 不产生工具指令 + 人工晋升 |
| 共享 cwd 旁路写 | 子智能体直改 `log.md` | 不变量 16；`audit verify --strict` 报 `BYPASS_WRITE_DETECTED`；宿主 Hook/ACL 可选加固；不承诺 tamper-proof |
| 撤销 TOFU / 无时钟 | 离线旧撤销表、时钟偏斜 | `minRevocationEpoch` + 撤销账本随 git + 签名检查点 + `--strict`；过期判定双查并声明边界 |
| 审批疲劳 | 每条 note 都要 approve | 低风险批量 approve；决策/知识/红线逐条 + 人类签名；默认预览 |
| 全自动捕获反成负资产 | 用户反感默认上传、自动改写 | 不做隐式捕获与自动改写；所有写入显式/审批；Hook 只读提示或兜底，默认关闭 |
| 性能回退 | 编译/合并/证明拖慢热路径 | 默认路径不换引擎；opt-in；缓存命中测试；`BENCH-4.0.md` 实测；回退开关 |
| 范围蔓延到 Hai / 云 | 4.0 内做云端/RBAC 拖死 | 4.0 只做地基（§7.2）；4.1 独立规划与启动条件；不引入常驻服务 |
| 定位成"又一个记忆工具" | 用户说"Markdown + git 就够了" | 对外只讲三件事：不丢约束（编译+证书）、可审计（暴露/合并账本）、并发安全（cap+合并）；记忆只是实现细节 |
| 无真实模型数据 | 全是自证式结构测试 | 结构门禁 + 可复现 Demo + 外部基线计划；未测写未测；不编成功率 |

### 13.2 最容易被质疑的 5 个点与回答

1. **"这不就是 MemGPT 分页 / 事件溯源换了名字？"** → 承认 Frame/Journal/Log 是成熟工程；差异在**覆盖证书 + 独立验证 + 档案不变性 + 集合纯函数合并 + 离线证明包**，并用 F1–F3 与 Demo 1/3 证明"没有这些做不到"；不靠新名词取胜。
2. **"证书证明不了模型真懂。"** → 正确。只证"义务相对于证据被履行或显式缺口"；语义正确交人或模型评审并单独记录；公布虚假完备率；不写"理解证明"。
3. **"本地明文怎么强制 Cap/隔离？"** → 不能。威胁模型是协作式 Agent；cap 是协议级控制；旁路写只能检测（tamper-evident）；宿主沙箱/ACL/钥匙串是可选加固；§6.5 诚实表公开。
4. **"4.0 范围太大，零依赖守得住？"** → 五个核心部件、21 份契约、shared ≤ 8,500 行、Yuan ≤ 1,300、Xi 0 行；有砍功能顺序；每个 M 有独立门禁；超预算就砍，不放宽不变量。
5. **"没有真实模型数据，凭什么叫革命？"** → 现在只主张结构性质与可复现 Demo；真实收益走预注册 A/B 与外部基线；未测就写未测；若 A/B 证伪（书挡无效应、摘要臂不差）就按停止条件收缩主张。

### 13.3 停止条件（任一发生即停止对应版本线）

- `frame audit` 无法区分 included / omitted / not-selected / unknown，或从今天记忆反推当时上下文；
- 合并结果依赖分片遍历顺序/墙钟/随机数，或重复合并产生重复 T-block，或事件丢失、或并发不同值被静默选边；
- 未合并事件进入 `pack` / `capsule` / `search` / `preflight` / 图 / 真相；
- scope 外写入在 append 或 merge 任一处被放行；过期/撤销 cap 仍可写；子智能体可直接改真相文件且 `audit verify --strict` 未检测到；
- 任意 profile/预算下 pinned 被裁剪或静默省略；换模型后 `covered must` 集合改变却未 STOP；
- 证书 `complete=true` 但存在缺失/`unknown`（虚假完备）在测试中出现；验证器信任输入中的 `complete`；
- 任一证明包单字段篡改未被检出；canary 泄漏；导入修改了本地 Markdown/真实图/`graphRoot`；
- `test-select` 输出"会通过"或 skipped 实际为 mustRun；声明产生 `verifies`；Symbol 强度可被 provider 提升；
- 并行与串行投影字节不一致；旧 v2 回执不可验证；旧解析器因追加行报错；
- 新增运行时依赖；Xi 基线（文件数/体积/缓存模块）上漂；跨口袋证据强度传播；Hai 角色仅靠配置标签生效；
- 未接真实模型却宣称任务成功率提升或"解除上下文窗口"。

### 13.4 回滚

- 所有新能力 opt-in（`--compile` / `--frame` / `--layout` / `session` / `agent` / `proof`）；关闭后旧命令路径完全不变；`capsule` 后端在字节等价测试通过前不替换默认路径。
- `inbox/`、`profiles/`、`.contextpocket/`、缓存均可删除且不影响既有真相；`inbox/` 删除前提示导出/合并。
- 合并写入的是普通 T-block 与既有 ChangeSet，旧工具可正常读取；撤销走 `T<n>-fix` / 反向 ChangeSet。
- 代码回滚不涉及数据迁移（保持 format v2）；v5 图缓存可整份重建；v2 回执由冻结 profile 继续验证；若 M0 判定必须 v3 格式，则单独出迁移/双写/回滚方案后再动。

---

## 14. Killer Demos 与发布叙事

> 三个 Demo 都可在 10 分钟内复现、可度量、有失败判据。未接真实模型时用 `stub` 适配器验证管线与结构输出；接真实模型时只报实测数据。

### Demo 1：换模型不断脑 + 取证（30 秒）

- **步骤**：项目含 3 条红线 / 2 条决策 / 1 个未决问题 → `pack --compile --backend frame --budget 2000 --profile small` → 模拟 3 次压缩并切换 profile → `session checkpoint --record` → `session resume --profile large --diff` → `frame verify --level 4` → `session epistemic --at <t> --subject redline:R2`。
- **预期输出**：`obligations: 6/6 discharged, gaps: 0`；`pinned omitted: 0`；`covered must` 集合与 small 相同；取证返回 `known@t (frame F1, anchor T12)`；篡改帧一字节 → `verify FAIL: FRAME_TAMPERED`。
- **度量**：义务 discharge 率 100%、pinned 保留 100%、验帧耗时、交接人工步数。
- **失败判据**：任一红线 omitted 未 STOP；取证靠"今天记忆"反推；无锚点也能返回 known；换 profile 后 `covered must` 变化。

### Demo 2：6 个子智能体并发写同一项目（0 丢失、冲突显式、可审计）

- **步骤**：`agent cap issue` + `agent dispatch --scope …`（×6）；并发 `agent append`（各 50 事件，含 2 个故意冲突的决策、1 个越界写、1 个伪造 passed）→ 合并前读（`visible: 0`）→ `agent merge --all` 预览 → 审批 → `agent merge --all --apply --approve` → `agent conflicts` → `agent audit --verify` → 乱序重放。
- **预期输出**：`300/300 merged, duplicates 0, conflicts 2 (explicit), out-of-scope 1 rejected, forged-result 1 rejected`；合并前 `visible: 0`；乱序重放 `outputDigest identical`；账本链验证通过。
- **度量**：丢失数、重复数、冲突显式率、越界拦截率、合并耗时、乱序字节一致性。
- **失败判据**：任一事件丢失或重复；冲突被静默裁决；未合并内容进入 pack；顺序影响结果；越界/伪造被放行。

### Demo 3：断网验证别人的修复结论包（3.11 + 3.12 合体）

- **步骤**：工作区 A：改代码 → 符号节点定位 → `graph test-select --diff HEAD~1` → 跑测试 → `graph evidence ingest --file junit.xml --run run_… --actor … --claim …` → 证据入图 → `proof export --claim … --redact <敏感兄弟节点> --sign` → 拷贝 `.ctxproof` 到干净目录/机器 → 断网 `node tools/verify-proof.js fix.ctxproof --key pinned.pub`。
- **预期输出**：`bundle: valid, signature: ok (pinned), evidence: 3 nodes (symbol/test/result), certificate: 1/1 discharged, cgl: 3, redactions: 1 (exclusion proof ok), canary: 0 hits`；改一字节 → `FAIL: merkle mismatch`；去掉签名 → `unsigned, okForTrust: false`。
- **度量**：离线可验、零依赖、篡改检出率 100%、选测集合精确率/召回（对全量测试）、包大小、验证耗时。
- **失败判据**：需联网/装包；签名可伪造；证据强度跨域提升；测试结果与所选测试对不上；被删节点信息泄漏。

### 叙事与措辞

- **名称**：ContextPocket 4.0 — **Proof-Carrying Context（可证明上下文）**；副标 "Compile it. Prove it. Hand it over."
- **一句话（中）**：不是给模型塞更多上下文，而是让每一段上下文都带证明：该给的没丢、缺的写明、谁在何时看过什么，断网也能核验。
- **一句话（英）**：Context you can prove: every delivery is compiled, every obligation is discharged or reported, every handoff is verifiable offline.
- **必须避免的夸大**：① "彻底解除上下文窗口/无损记忆"；② "语义正确性已证明"；③ "支持所有 Agent"；④ "安全隔离/防恶意 Agent"；⑤ 未接真实模型的成功率或效率提升数字；⑥ "替代 Markdown/git"。

---

## 15. 版本号、能力清单与代码预算（提案，M0 冻结）

- **版本**：核心对外叫 `4.0`（`package.json` 写 `4.0.0`；family `4.0`；数据格式仍 `v2`；`node-graph/v5`；`workspace-graph/v6`；`canonicalization/v2`，M0 条件升 v3 并冻结 v2 profile）。Xi / Quan / Yuan 同批发布 `ContextPocket-4.0-Xi` / `-Quan` / `-Yuan`；WorkBuddy 插件包单独发布 `4.0-yuan-wb`（`package.json` 写 `4.0.0-yuan-wb`，发布资产 `ContextPocket-4.0-yuan-wb`，只基于 Yuan，子智能体必须为 Yuan）；Hai 仍为规划，不在 4.0 发布。
- **代码预算（净增，超过就砍功能不放宽版本）**：`shared/` ≤ 8,500 行；Yuan 独有 ≤ 1,300 行；Xi 0 行；`tools/verify-proof.js` ≤ 400 行；测试与夹具 ≥ 生产代码 30%（≈ 2,900 行，硬要求）。
- **超预算时的砍功能顺序（不碰 3.11/3.12 验收项）**：① `agents-md` 后端 → ② 书挡/位置评分（保留稳定前缀）→ ③ 缓存估算指标 → ④ `graph federate`（本就 4.0.x）→ ⑤ CGL-4 自动化（保留 pinned 不变性测试）→ ⑥ 真实模型多轮实验（保留 stub 与结构门禁）→ ⑦ `proof-packet` 全量 payload（保留单结论最小切片）。**永不砍**：覆盖证书、档案不变性、集合合并、test-select、证明包逐字段篡改与离线 verifier。
- **能力清单（提案）**：

| 版本 | 命令 | MCP 工具 | 变化 |
|---|---|---|---|
| Xi | 11 | 11 | 不变，零缓存、零外部代码；基线锁 |
| Quan | 37 → 41 | 37 → 39 | +`frame` / `session` / `agent` / `proof` 四组；+`context_pocket_agent` / `context_pocket_proof`；`pack` / `handoff` / `graph` / `intent` / `review` 扩展参数/action |
| Yuan | 12 组 → 16 组（或经 `pocket` 代理为 13 组，M0 定） | 48 → 50 | 继承 Quan 四组 + 工作区参数；`workspace-provider` / `workspace-test-select` / `workspace-federate` |

- 所有计数写入 `tests/capability.js` / `tests/lang.js` / `lite/tests/metrics.js` 与 README/COMPATIBILITY 并同步。

---

## 16. 与既有路线（3.11 / 3.12 / 4.x / 5.0）的关系

| 原规划 | 处置 | 落点 |
|---|---|---|
| 3.11 扩展与代码级节点（provider、符号节点、测试证据、test-select、并行投影、副本治理、Yuan/Xi） | **完整并入 4.0**，不暂缓 | §4；M4；`node-graph/v5` 在 M3；§9.6 验收逐条映射 §4.10 |
| 3.12 跨工作区证明包（proof packet、Conflict 节点、脱敏、Ed25519、导入、联邦） | **完整并入 4.0**，不暂缓；`proof-packet/v1` 4.0 标 experimental，4.0.x 满足稳定门后标 stable | §5、§3.6；M3 冲突统一、M5 交换、4.0.x 稳定门；§10.5 验收映射 §5.5 |
| 4.x 任务运行时与 CI 门禁（Mission 节点、多 Agent、CI 门禁、多写者） | 4.0 承接多写者、cap、合并、证明包；Mission 节点与 CI 门禁在 4.1+ 独立规划 | §3.4、§3.5；Hai 4.1 |
| 5.0 交换协议 | 不变（远期）；4.0 的 `.ctxproof` / `.ctxsession.md` / `cir/v1` / `proof-packet/v1` 是交换协议的候选原语 | §3.6、§5 |

**3.9.7 → 4.0 的过渡**：4.0 不要求迁移数据；旧口袋直接可用；v4 图缓存整份重建；旧 v2 回执由冻结 v4 投影 + v2 profile 继续验证；`hai/` 目录在 4.0 只更新 README 指向 4.1 计划（不改 `edition.json` 的 planned 状态，不在本次规划内动文件）。

---

## 17. 需要维护者拍板的决策（D1–D12）

| # | 决策 | 推荐 | 备选 | 影响 |
|---|---|---|---|---|
| D1 | 4.0 的定位与范围 | **Proof-Carrying Context；完整并入 3.11/3.12，不暂缓** | 先做 3.11 再 4.0；或 3.11/3.12 继续暂缓 | 决定排期、版本号与本文档是否成立 |
| D2 | 架构与对外名词 | **五个核心部件 + 信任脊；对外只 3 个名词（编译器/证书/证明包）** | 保留七个"平面"与全部缩写；或更多产品名 | 决定文档、README、发布叙事 |
| D3 | schema 升级 | **`node-graph/v5` + `workspace-graph/v6`；`canonicalization` 默认 v2，M0 验证后必要时 v3 + 冻结 v2 profile** | 延后 v5 到 4.1（Conflict 只留编译期）；或直接 v3 | 决定兼容、黄金向量与迁移成本 |
| D4 | 并发模型 | **分片日志 + 因果日志（版本向量）+ 集合纯函数合并 + 单 committer + CAS + 审批；批内拓扑序（eventId 决胜）** | LWW / CRDT / 锁服务 / git worktree 为中心 | 决定 §3.5、不变量 15 与测试 |
| D5 | 命令/工具面 | **+4 命令组（`frame`/`session`/`agent`/`proof`）+2 MCP 工具（`context_pocket_agent`/`context_pocket_proof`）；Xi 不变** | 全部塞进现有 `intent`/`pack`/`review`，不加工具 | 决定不变量 4 修订与能力计数 |
| D6 | 数据格式 | **保持 format v2 + 追加元数据行（CP-FRAME/CP-AGENT/CP-TASK）+ 可选层** | 升 format v3（独立迁移方案） | 决定兼容性与迁移成本 |
| D7 | 布局默认策略 | **`--layout` opt-in；稳定前缀默认开；书挡在 A/B 通过前默认关** | 书挡默认开；或完全不提供布局 | 决定性能/成本与诚实性 |
| D8 | 签名与密钥 | **Ed25519 默认开启、无口令本地密钥（`~/.contextpocket/keys`，0600）；`--no-sign` 显式降级为 unsigned** | 默认不签名；或每次审批口令/钥匙串 | 决定体验与安全边界 |
| D9 | WorkBuddy 接入 | **Plugin（MCP + Skill + 可选 Hook），不接管 `.workbuddy-ai/memory`，不做自动采集** | 只做 MCP+Skill 不打包；或接管日日志 | 决定 M6 交付形态与边界 |
| D10 | Hai 节奏 | **4.0 只做地基（actor/cap/账本/角色在 merge 边界）；4.1 独立 Hai 闭环** | 4.0 内直接发 Hai | 决定范围与风险 |
| D11 | 审批粒度 | **note/failure/question/result 批内批量 approve；决策/知识/红线逐条 + 人类签名** | 全部逐条；或低风险自动落盘 | 决定审批体验与安全 |
| D12 | 范围与预算上限 | **shared ≤ 8,500 行、Yuan ≤ 1,300、Xi 0；按 §15 顺序砍功能，不放宽不变量；`proof-packet/v1` 4.0 标 experimental** | 不设上限；或把 3.11/3.12 拆到 4.0.x | 决定 4.0 能否按质量收口 |

---

## 18. 立即行动（D1–D12 拍板后，第一周）

1. 写 `docs/dev-notes/handoff/DECISION-MEMO-4.0-KICKOFF.md`：冻结 D1–D12、M0 范围、预算上限与砍功能顺序；
2. M0 契约第一批：`cir.v1`、`obligation.v1`、`coverage-certificate.v1`、`context-frame.v1`、`journal-event.v1`、`merge-plan.v1`、`agent-cap.v1`、`proof-packet.v1`、`provider-abi.v1`、`conflict-node.v5` 十份 + 黄金样本；
3. 五个 spike（不改主线）：① 旧解析器兼容追加行/可选层；② `capsule` 后端走编译器字节等价；③ 8 进程分片追加 + `merge`；④ provider worker 隔离 + 8 套件；⑤ WorkBuddy 插件骨架与 MCP 可见性；
4. 验证 `node-graph/v5` 枚举与 `canonicalization` 关系（决定 D3 的最终形态），先写 v4/v2 冻结 profile 分派测试；
5. 锁 Xi 基线（`lite/tests/metrics.js`）、跑全套门禁，等待 M0 启动指令。

---

## 19. 调研来源

- **第一轮**（2026-12-19，6 个并行子智能体，5 份产出 + 1 份主智能体补齐）：
  - `docs/dev-notes/research/00-synthesis.md`（综合）
  - `01-market-landscape.md`（商业产品与市场格局；二手数据待复核）
  - `02-oss-teardown.md`（15 个开源项目/记忆 MCP 拆解）
  - `03-multiagent-protocols-concurrency.md`（协议、框架子智能体与并发方案）
  - `04-user-pain-points.md`（HN / GitHub Issues / V2EX / 中文社区证据）
  - `05-workbuddy-hai-integration.md`（WorkBuddy 扩展面与 Hai 协作模型）
  - `06-frontier-research.md`（前沿论文、基准与开放问题）
- **第二轮**（2026-12-19，9 个并行子智能体，全部产出）：
  - `10-context-compiler-ir.md`（Memory Compiler 与 CIR）
  - `11-coverage-completeness-proof.md`（覆盖与完备性证书）
  - `12-memory-merge-algebra-causality.md`（记忆操作代数、因果日志与合并内核）
  - `13-capability-security-trust.md`（能力式记忆安全与信任）
  - `14-layout-attention-cache.md`（注意力与缓存感知布局）
  - `15-evidence-fabric-3.11.md`（3.11 证据织体完整方案）
  - `16-exchange-fabric-3.12.md`（3.12 证明包与联邦交换）
  - `17-continuity-kernel.md`（连续性内核与跨模型续接）
  - `18-redteam-architecture.md`（红队评审与杀手演示）
- **基线文档**：`docs/ROADMAP.md` §3/§5/§9/§10；`docs/ARCHITECTURE.md`；`docs/INVARIANTS.md`；`docs/CANONICALIZATION.md`；`docs/GRAPH-SCHEMAS.md`；`docs/GRAPH-VERIFICATION.md`；`docs/format-spec.md`；`docs/CONTEXT-RUNTIME.md`；`docs/PLAN-3.9.md`；`docs/PLAN-3.10.md`；`docs/BENCH-3.9.md`；`docs/FAQ.md`；`docs/ROADMAP-2.0.md`。
- **证据质量与局限**：两轮调研均为公开资料检索 + 仓库只读核对 + 推理，**没有用户访谈、没有付费测试、没有真实模型实验**；`01` 中 2026 年融资/窗口/memory tool 等为二手转述；`03` 中部分 2026 协议版本来自二手解读；进入实现前需以官方规范/仓库复核。本规划中所有"预期/目标"均已标注，实测数据以 `BENCH-4.0.md` 为准。

---

## 附录 A：完整性审计对照表（回应"不够完整"）

| 维度 | 本文位置 | 状态 |
|---|---|---|
| 目标 1：单会话不被窗口约束 | §2.2、§3.1、§3.2、§3.3（编译、覆盖、布局、STOP） | 完整；不承诺"解除窗口" |
| 目标 1：跨会话/跨模型续接 | §3.4（task-state、continuity、epistemic、跨模型重编译） | 完整；含可证伪主张 |
| 目标 2：适配各类 Agent 子智能体 | §3.5（cap/journal/merge）、§6.5、§7.1、§9.1 | 完整；只列已验证宿主，协议字段对齐 A2A/MCP |
| 目标 2：并发修改/读取记录 | §2.4、§3.5（操作代数、因果、冲突、读模式、litmus） | 完整；F2 可证伪 |
| 为 Hai 铺垫 | §6.4、§7.2、§11 M6 | 4.0 地基 + 4.1 闭环边界清楚 |
| 三个版本 + Hai | §15、§4.8、§9.1、§11 | Xi 0 行、Quan/Yuan 分工、Hai 规划 |
| 原 3.11 全部验收 | §4（§4.10 映射 ROADMAP §9.6 逐条） | 完整，不暂缓 |
| 原 3.12 全部验收 | §5（§5.5 映射 ROADMAP §10.5 逐条） | 完整，不暂缓；前置条件诚实处理 |
| 3.9.7 不回归 | §9.3、§11 M0、§12.1、§12.4-8 | 默认输出字节锁、旧回执冻结 profile |
| 数据格式/迁移/兼容 | §9.3、§5.3、§13.4、D3/D6 | v2 + 追加行；v5/v6；否决条件 |
| 安全/威胁模型 | §6（T1–T16、执行点、信任格、诚实表） | 完整；协作式边界写明 |
| 性能/预算 | §12.3、§15 | 目标与实测分离；硬预算与砍功能顺序 |
| 测试/基准 | §12.1–§12.3、§11 各 M 测试 | 确定性门禁 + 外部实验 + 消融 |
| 文档/发布/回滚 | §11 M6、§13.4 | 文档清单、发布门、回滚路径 |
| 产品叙事/演示 | §0、§14 | 3 个 Killer Demo + 措辞红线 |
| 竞品差异化 | §1.2、§1.4、§13.2 | 可证伪主张；不引用厂商自评数字 |
| 风险/停止条件 | §13 | 风险表 + 停止条件 + 回滚 |
| 可证伪性 | §0.3 F1–F3、§3.4 C1–C4 | 每条有证伪条件与测试 |

## 附录 B：术语表（内部 vs 对外）

| 内部术语 | 含义 | 对外说法 |
|---|---|---|
| CIR（`cir/v1`） | 编译期中间表示：义务平面 + 节点平面 + discharges | 不出现 |
| Context Compiler | 9 pass 编译器 + 6 后端 | **Context Compiler（编译器）** |
| Coverage Certificate | `coverage-certificate/v1` | **Context Certificate（证书）** |
| Continuity Kernel | task-state + checkpoint/resume + continuity-certificate | "续接" |
| MemCap（`agent-cap/v1`） | 能力令牌、衰减、撤销、执行点 | "子智能体权限" |
| Causal Journal / Merge Kernel | 分片日志、版本向量、集合纯函数合并 | "并发协作" |
| Evidence Fabric | provider ABI、Symbol/Test、test-select、并行投影 | "代码与测试证据" |
| Exchange Fabric / Proof Packet | `proof-packet/v1`、`.ctxproof`、离线 verifier | **Context Proof（证明包）** |
| CGL-0..4 | 上下文保证等级（语法覆盖/续接） | "保证等级（过程保证，不是准确率认证）" |
| Merge Proof / Exposure Ledger | `merge-proof/v1`、`frames.jsonl` | "审计账本" |

