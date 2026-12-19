# 01 · AI 记忆 / 上下文工程市场格局（2026-12）

> 调研日期：2026-12-19。说明：原定市场调研子智能体超时未产出，本报告由主智能体基于 2026-12 的公开检索（WebSearch，结果多为二手解读/媒体转述）与同批已完成的 `02-oss-teardown.md`、`04-user-pain-points.md`、`06-frontier-research.md` 交叉整理。**标注「据公开报道/二手」的数字进入决策前需以官方来源复核；本报告不引用厂商自评数字作为承诺。**

## 0. 一页结论

1. **"AI Memory" 在 2025–2026 已成为独立赛道，但主流叙事仍是"存得更多、检索更准、托管 API"。** Mem0、Zep/Graphiti、Letta、Cognee、Supermemory、LangMem 等记忆层/API 产品，以及 Claude Code / Cursor / Windsurf / Cline / Devin 等编码 Agent 的内置规则与记忆，构成主要玩家。
2. **平台内置正在吞掉"通用记忆"这一层。** 长上下文（据公开报道，2026 年主流模型 API 默认 128K、企业档 400K 级别）与平台记忆能力（Claude 的 memory tool / context editing / compaction / 自动记忆、OpenAI Agents SDK Sessions、Google ADK Memory Bank）持续补齐；第三方只做"记得更多"会被吞掉（04 §十）。
3. **企业/团队市场是付费能力最强、门槛也最高的空白。** 采购第一问是"数据去了哪个供应商"（04 §六）；默认上传、遥测、无审批写入会被一票否决；本地、离线、可审计、写入需审批是入场券。
4. **市场空白不在"记忆存储"，在四个交叉点**：① 可验证的上下文供给（给了什么/缺什么/模型当时知道吗）；② 子智能体并发写的确定性合并与审计；③ 跨工具/跨模型可移植的续接；④ 团队评审与权限。当前没有一个商业产品把这四件事作为核心卖点（02 §5–§6、06 §6）。
5. **对 ContextPocket**：正面竞争"记忆 API/向量库"没有胜算，也不必要；定位应是**项目所有、模型中立、可验证、可并发**的上下文供给层——从 WorkBuddy 切入，先解决"不丢约束、可审计、并发安全"，而不是卖"记忆"。

---

## 1. 市场地图（按类别）

### 1.1 记忆层 / 记忆 API（服务型为主）

| 玩家 | 形态与真相源 | 商业模式（公开信息） | 强项 | 关键短板（相对 4.0 目标） |
|---|---|---|---|---|
| **Mem0 / OpenMemory** | 托管记忆 API + 开源自托管（Postgres/Qdrant 等）；2026 年公开算法强调 ADD-only、实体链接、时间推理（02 §2.2） | 开源 Apache-2.0 + 托管按量/订阅；据二手报道 2025–2026 完成 Series A（约 2,400 万美元，待复核） | 开发者认知度高、SDK 多、基准营销强（厂商自评） | 依赖 LLM/服务栈；写入与更新不可审批；数据不在项目内；单写者/无并发记忆语义 |
| **Zep / Graphiti** | 时序知识图谱（Neo4j / FalkorDB / Neptune 等）；双时态（valid_at/invalid_at） | 开源 Apache-2.0 + Zep Cloud | 时间推理与图谱表达最完整；论文与基准声量高 | 需图库；并发摄入默认串行、opt-in 且状态在内存/单进程；无多租户/鉴权（02 §2.4） |
| **Letta（MemGPT）** | 有状态 Agent 运行时（core memory blocks + archival/recall 向量）；自托管 Postgres + pgvector | Apache-2.0；旧 server 仓库 2026-08 归档，转向 letta-code（02 §2.3） | OS 分页类比、Agent 运行时整合 | 平台重、绑定自身运行时；无并发写与审批；非项目本地 Markdown |
| **Cognee** | ECL 管线，图 + 向量 + SQL；独立 cognee-mcp | Apache-2.0，约 34k stars（02 §2.5） | 可组合管线、有多用户/组/数据集级锁 | 依赖重；并发锁为进程内；仍以检索为中心 |
| **Supermemory** | 通用记忆 API / 上下文基础设施；据公开资料 2025 年种子轮约 260 万美元、宣称 ASMR 多 Agent 并行推理流水线（百度百科，待复核） | 托管 API + 开源计划 | 面向应用开发者的"记忆 API"叙事、基准声量 | 与项目内真值、审批、离线相悖；数字多为自评 |
| **LangMem / LangGraph Store** | LangChain 生态的 KV + 向量 Store + 后台记忆管理 | MIT；绑定 LangGraph | 与 LangChain 工作流无缝 | 强绑定生态、无 MCP、维护弱（02 §2.6） |
| **mcp-memory-service** | 共享记忆服务：SQLite/Cloudflare/Hybrid/Milvus + 类型边图；MCP + REST + SSE；`X-Agent-ID` 标签 | Apache-2.0，单人维护（02 §2.1） | 服务化多 Agent 共享、工具档案（full 29 / core 12 / minimal 5） | 依赖 Python/向量库；profile 不按项目隔离；矛盾检测启发式；不是项目内真值 |

### 1.2 编码 Agent 的内置规则 / 记忆

| 产品 | 机制 | 局限（对 4.0 的机会） |
|---|---|---|
| **Claude Code** | `CLAUDE.md`（层级加载）+ 自动记忆 / MEMORY.md（据社区报告）+ Memory Tool（客户端执行 `/memories` 文件操作）+ Context Editing / Compaction + Subagents / Agent Teams（2026-02 实验，独立上下文 + 文件锁任务列表，03 §2） | 规则文件会膨胀（20k–30k token，04 §二）；压缩后规则/技能失效（#19471、#118075）；自动记忆被指静默改写（#118557）；跨工具不迁移（HN `49610972`） |
| **Cursor** | Rules（.cursorrules / .mdc）+ Memories + Team Rules（组织 Dashboard 下发，Team > Project）+ 并行 Agent（worktree）+ 子智能体（03 §2、05 §B3） | 记忆偏个人/IDE 内；Team Rules 仅规则分发，不是项目事实库；并行 Agent 靠 git 合并、无共享记忆并发语义 |
| **Windsurf（Cascade）** | Cascade 记忆引擎 / 持久化项目知识（据二手评测，05/搜索结果） | 绑定 IDE；无跨工具、无审批/回执 |
| **Cline Memory Bank** | 约定的一组结构化 Markdown（projectbrief / activeContext / progress 等），少量工具 | 30k token 常驻、越大越易 lost-in-the-middle；并行化时难维护（04 §五） |
| **OpenAI Codex** | `AGENTS.md` 静态约定 + `.codex/agents/` 子 Agent + worktree 隔离（03 §2） | 静态文件、无审批与可验证供给；跨工具规则易冲突 |
| **Devin** | 组织级 Knowledge 沉淀 + 独立 VM 并行会话 | 绑定托管平台；项目本地不可控 |
| **WorkBuddy** | 云端记忆 + 用户 `_memory.md` + 工作区每日日志 + 专家团/并行子智能体（05 §A） | 个人/会话向、无 ID/锚点/去重/并发协议；**正因如此才是 ContextPocket 的第一宿主** |

### 1.3 本地优先 / 文件式记忆

Basic Memory（Markdown + SQLite 索引，AGPL，云订阅 $19–249/月，单写者）、claude-mem（用户目录 SQLite + 本地向量，9 hooks + 3 工具，约 12 万 stars，Cloud Sync 约 $12/月，被指默认上传/资源泄漏）、ai-memory（Rust 单二进制，Git 内 Markdown wiki + SQLite，MIT，约 1.7 万 stars）、官方 MCP knowledge-graph memory（单 `memory.jsonl` + 文件锁 + 整图读改写，9 工具）——详见 `02-oss-teardown.md`。

**共同点**：证明了"本地 Markdown + MCP"的需求与分发路径（hooks 零摩擦捕获、渐进披露）；**共同短板**：单写者、缺审批/回执、缺跨模型续接、缺并发合并。它们的 issue 列表就是 ContextPocket 的避坑清单。

---

## 2. 2025–2026 市场动态（据公开检索，二手来源，待复核）

1. **资本与赛道化**：Mem0 据报完成约 2,400 万美元 A 轮（2026 年融资博客被二手转述）；Supermemory 2025 年种子轮约 260 万美元；记忆层被视为 Agent 基础设施的独立赛道（腾讯云《AI Memory 赛道分析》2026-07）。
2. **上下文窗口继续变大，但没有杀死记忆层**：据二手报道 2026-06 OpenAI 把默认 API 上下文放到 128K、Enterprise 400K；同时 Anthropic 把 Claude 的 memory tool 从预览转正式（2026-06）。行业共识转向"窗口是预算，不是存储"（06 §1）。
3. **平台把记忆做成内置能力**：Anthropic Memory Tool + Context Editing + Compaction + Subagents/Agent Teams；OpenAI Agents SDK Sessions；Google ADK Memory Bank。第三方"通用记忆"被平台挤压，**剩下的空间是跨工具、项目所有、可审计与团队协作**。
4. **编码 Agent 进入多智能体并行期**：Claude Code Agent Teams（2026-02 实验，成本约为单实例 3–7 倍，百度百科转述）、Codex/Cursor 并行 Agent + worktree、WorkBuddy 专家团与并行子智能体。**并行带来了新的共享状态/记忆冲突，但框架都没解决**（03 §2、04 §四）。
5. **团队/企业市场出现规则分发，但还不是记忆协作**：Cursor Team Rules（组织级规则下发）、GitHub Copilot 组织自定义指令（覆盖有限）、Claude Code 团队/Agent Teams（共享任务列表 + 文件锁）。它们分发"规则"，不提供"事实记忆的并发写 + 评审 + 审计"（05 §B3）。
6. **社区对记忆工具的反弹**：默认上传/隐私（claude-mem 争议）、token 成本、自动记忆"怎么关掉"、重运行时——用户要的是**可控写入、可控遗忘、可审计**（04 §五、§十）。

---

## 3. 竞争格局判断

### 3.1 谁和 ContextPocket 正面竞争，谁互补

- **正面竞争（文件式）**：Basic Memory、claude-mem、ai-memory、Cline Memory Bank、官方 MCP memory。ContextPocket 的差异是：项目内 Markdown 唯一真值 + 字节确定 + 显式审批 + 证据/不变量/回执 +（4.0）可验证供给与并发合并。短板：自动捕获/零摩擦体验、分发与安装、语义检索、公开基准（02 §5）。
- **正面竞争（服务型/平台型）**：当客户接受"数据上云 + 绑定运行时"时，Mem0/Zep/Letta/平台内置更省事。ContextPocket 不打"更准的检索"，打**离线/合规/可审计/可并发/模型中立**。
- **互补**：WorkBuddy / Claude Code / Cursor / Codex 是宿主而非敌人；模型/Agent 框架是调用方；语义 embedding provider 是可插拔的可选件（既有 `pack --semantic` 机制）；git/共享目录是 Hai 的传输层；企业微信等连接器是可选集成（05 §B）。
- **潜在吞并风险**：平台内置记忆快速补齐"跨会话 + 审批 + 团队规则"；应对是把 ContextPocket 做成**跨宿主的中立协议/格式**（`.ctxpack.md` / `.ctxsession.md` / journal 分片）与可验证回执，而不是单宿主插件。

### 3.2 市场空白（按价值排序）

| 空白 | 现有玩家状态 | ContextPocket 4.0 的答案 |
|---|---|---|
| **可验证的上下文供给**：这次调用给了什么、缺什么、模型当时知道吗 | 无人提供；平台记忆与 RAG 都是黑盒检索 | Context Frame + 暴露账本 + `frame audit` 四态 |
| **子智能体并发写的确定性合并** | 全是单写者/单 worker/文件锁/服务端串行；框架靠 worktree 或人分配文件 | 租约 + 分片日志 + CAS + 确定性合并 + 冲突显式 |
| **跨模型/跨工具可续接**：模型中立、可迁移、可验证硬约束 0 丢失 | claude-mem 跨 17+ 宿主但数据在用户目录；Mem0/Letta/平台绑定自身 | Session Capsule + Model Profile + `.ctxsession.md` + continuity check |
| **团队评审/审计**：谁提议、谁批准、谁合并、依据哪条 | 只有规则下发或共享任务列表；无事实记忆审批链 | `actor/v1` + 签名审批 + 哈希链账本 → Hai 4.1 |
| **离线/零依赖/合规入场券** | 服务型/云为主；文件式部分本地 | 保持零运行时依赖、离线、Markdown 可读可 diff |

### 3.3 定价与付费意愿信号

- 文件式/记忆工具常见模式：开源核心 + 云同步/托管订阅（Basic Memory 云 $19–249/月；claude-mem Cloud 约 $12/月；claude-mem Pro $30/月起；TeamBrain $50/席位/月退回邀请制——02 §1.2、04 §五）。
- 个人高频开发者愿为"省 token/省时间"付小额月费，但"付费也解决不了""等官方内置"是强反向信号；**企业/团队付费能力最强，被数据去向与审计卡住**（04 §六）。
- 推论：ContextPocket 4.0 先不追个人订阅；以"本地免费 + 团队/合规价值（Hai）"为主，WorkBuddy 分发获取真实使用证据。

---

## 4. 对 ContextPocket 的定位与机会假设

**定位一句话**：*The context fabric for agents — 证明模型知道什么，让模型换人不换脑，让子智能体并发写而不丢一条记忆。*

**三条机会假设（M0–M4 验证；反证即调整）**：

- **H1 可验证供给**：存在一批用户（安全敏感团队、长任务重度用户）愿意用"帧 + 审计"替代黑盒摘要/RAG；验证信号：WorkBuddy dogfood 后主动使用 `--frame` 与 `frame audit` 的比例、是否有人用其回答"当时模型是否知道红线"。
- **H2 并发合并**：子智能体并发的第一痛点是丢更新/覆盖/无法审计；验证信号：真实并行任务中的冲突率、合并后 0 丢失、用户是否接受"显式冲突队列"。
- **H3 跨模型续接**：换模型/换工具/隔天长任务是最强付费场景；验证信号：`.ctxsession.md` 在 2 个以上宿主被真实消费、pinned 硬约束 0 丢失、续接返工轮数下降（需真实模型实验，未做前不宣称）。

**不建议做的**：通用记忆 API、托管向量/图服务、自动摘要/自动改写、以"更多记忆"为卖点的个人第二大脑、通用 RAG 检索（已有强敌且同质化）。

---

## 5. 来源与证据质量

- 一手/较可靠：各项目 GitHub 仓库、README、LICENSE、issues、官方文档（见 `02-oss-teardown.md` 来源列表）；本机 WorkBuddy 文件证据（见 `05`）；HN / V2EX / GitHub Issues 原帖（见 `04`）；论文与实验室工程文章（见 `06`）。
- 二手/待复核：本报告 §2 的融资、上下文窗口数字、memory tool GA、Agent Teams 成本等来自 CSDN / 腾讯云 / 百度百科 / 51CTO 等转述（2026-06 至 2026-12），**未经官方公告逐条核对**；进入对外材料前需复核。
- 无用户访谈、无付费测试、无真实模型基准；所有"付费意愿/机会"均为待验证假设。
