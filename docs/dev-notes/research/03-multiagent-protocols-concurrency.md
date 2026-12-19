# 03 多智能体协作、子智能体与并发共享记忆

> 调研日期：2026-12-19。范围：协议标准、主流 Agent 框架的子智能体机制、纯文件存储的并发写方案、多智能体记忆研究与 WorkBuddy 实践。目标：回答行业如何让多个 Agent / 子智能体安全共享并并发修改同一份记忆，以及 ContextPocket 能借用什么、必须自创什么。

## 0. 结论摘要

1. **协议层不解决记忆并发。** MCP、A2A、AG-UI、AP2 只定义工具调用、任务、消息/工件与事件流，**均未定义共享记忆的存储模型或并发写语义**。一致性被留给宿主、框架或存储层。
2. **框架层的通行做法是"隔离 + 回传 + 串行合并"**：子智能体拥有独立上下文，只把压缩摘要与工件引用交回主智能体；共享可变状态要么由编排者单点写入，要么按文件/模块分片，并明确警告"不要让两个 Agent 同时改同一文件"。
3. **对 ContextPocket 的判断**：不必引入常驻协调者。应把现有"追加日志 + 审批 ChangeSet"升级为**多写者分片日志 + 哈希 CAS 乐观并发 + 单写者确定性合并 + 审批**；CRDT 只适合做可选的派生层，不适合做人类可读的唯一真相源。子智能体协议须自创，字段可对齐 A2A Task/Artifact 与 MCP Tasks 句柄。

---

## 1. 协议与标准

| 协议 | 最新进展（截至 2026-12） | 上下文/状态模型 | 是否定义记忆或并发写 |
|---|---|---|---|
| **MCP** | 最新规范 **2026-07-28**（第 5 版）。核心转为**无状态**：取消 initialize 握手与会话 ID，每个请求自包含、按请求协商能力；引入版本化扩展框架，含 **Tasks**（长任务：轮询、mid-flight 输入、持久句柄）、**Skills over MCP**、**MCP Apps**。上一稳定版为 2025-11-25 | Resources/Prompts/Tools + 扩展；Registry 负责服务发现（API 2025-10 冻结 v0.1） | **否**。无跨请求会话，服务端须自行处理工具幂等与并发；无记忆读写规范 |
| **A2A** | 2025-04 Google 发布，2025-06 移交 Linux Foundation；据公开解读 **v1.0 于 2026-03 发布**，2026-08-17 与 MCP 同归 **Agentic AI Foundation（AAIF）** | Agent Card 发现；`Task`（状态机：submitted/working/completed/failed/canceled/rejected/input-required/auth-required）、`Message`+`Part`、`Artifact`、`contextId`；支持轮询/SSE/Webhook | **否**。只约束同一任务多条 SSE 流收到相同顺序事件；Artifact 是输出交接，不是共享存储；未定义共享写 |
| **AG-UI** | CopilotKit 主导的事件协议，Agent 后端→前端的 typed event 流（SSE） | 用户界面事件流 | 否，不涉及 Agent 间记忆 |
| **AP2** | Google 的 Agent Payments Protocol，2026-04-28 捐赠给 FIDO Alliance 并发布 0.2 | 支付授权、Mandate 签名凭证 | 否。但其**可验证授权/审批凭证**思路值得借鉴到"写入审批" |

启示：MCP 无状态化与 ContextPocket"无常驻、离线、请求自包含"同构；A2A 的 Task/Artifact 可作子智能体派发/回传的外部契约。协议留白处，正是需自建"记忆写入协议"的位置。

---

## 2. 主流框架的子智能体机制

| 框架/机制 | 上下文从哪来 | 结果怎么回传 | 并行时共享状态如何合并 | 长期记忆 |
|---|---|---|---|---|
| **Claude Code Subagents** | 独立上下文窗口、独立工具/模型/权限；仅接收派发提示 | 只把最终摘要返回主对话 | 不共享可变状态；并行子任务需无依赖 | 可选 `memory: user/project`，写入 `~/.claude/agent-memory/` 或 `.claude/agent-memory/` |
| **Claude Code Agent Teams**（2026-02 实验） | 多个独立 Claude 实例，各持上下文 | 互相直接发消息（Mailbox），也向 lead 汇报 | 共享任务列表（`~/.claude/tasks/<team>/`），认领任务用**文件锁**；官方明确避免两人同改一文件 | 无内建项目记忆；靠文件系统 |
| **Claude Agent SDK** | 宿主进程构建子 Agent，独立会话 | 结构化结果/事件流 | 由宿主编排；子 Agent 无自动共享写 | 宿主自管 |
| **OpenAI Agents SDK** | Handoff 转移控制权，子 Agent 继承选定输入 | Handoff 返回或最终输出 | Runner 串行调度；Sessions 仅存会话历史 | 无跨会话共享记忆，需外接 |
| **OpenAI Codex** | `.codex/agents/` 定义子 Agent，fan-out 并行 | 结果折叠回主 Agent | 多线程靠 **git worktree** 隔离，再走 git 合并 | `AGENTS.md` 静态约定 |
| **Cursor 2.x** | 子 Agent + 并行 Cloud/本地 Agent | 摘要回传 | 每个并行 Agent 独立 **worktree**，由 git 合并 | Rules/Memories 为个人向 |
| **Devin** | 每会话独立 VM/工作区 | 会话产出 | 并行会话物理隔离；靠 PR 合并 | Knowledge 为组织级沉淀 |
| **Google ADK** | 层级 Agent / Agent-as-Tool / transfer | 事件与最终响应 | 同一 Session 的 State 共享，按事件顺序更新 | Memory Service 跨会话检索 |
| **LangGraph** | 子图/子 Agent 独立状态或共享父状态 | 写入父图 State | **Checkpointer** 按 thread_id 在每个超步快照；并行分支经 reducer 合并；同一 key 并发写默认后写覆盖；**Store** 按 namespace 跨线程长期存储 | Checkpointer（短期）+ BaseStore（长期） |
| **CrewAI** | 角色化 Agent，任务输出注入下一任务 | Task output 串联/汇总 | Crew 共享 Memory（短/长/实体），框架内嵌存储串行写入 | 内建记忆层，非纯文件 |
| **AutoGen / AG2** | 共享群聊消息历史 | 发言写入群聊 | 运行时串行化消息，无并发写合并 | 外挂 Memory 扩展 |
| **Microsoft Agent Framework** | Workflow 共享状态 + 子 Agent | 事件/输出 | 共享状态经 checkpoint 持久化；集成 A2A/MCP | 宿主存储 |
| **OpenAI Swarm**（实验） | Handoff，无状态 | 返回最后 Agent 消息 | 不维护共享状态 | 无 |

共性：**共享的是"任务/消息/工件"，不是"可并发写的记忆"**；长期记忆要么单人单写，要么交给数据库。纯 Markdown 上的并发，必须补上框架普遍回避的这一层。

---

## 3. 并发写人类可读存储的机制

| 机制 | 适用场景 | 代价 | 纯文件 + 无常驻进程下可行性 |
|---|---|---|---|
| **追加日志 + 事件溯源** | 审计、可回溯、多写者各写各段 | 读需重放/快照；日志膨胀 | **高**。与 CP-EVENT / `log append` 同构；多写者用分片段文件 |
| **乐观并发（版本/哈希 CAS）** | 基于同一基线的读改写 | 冲突需重试或升级人工 | **高**。ChangeSet 携带 base hash，不匹配即拒绝并产出冲突提案 |
| **锁文件 / 租约** | 极短临界区、任务认领 | 崩溃遗留 stale lock、PID 复用、网络盘不可靠 | 中低。只能作为活性优化，不能作为正确性基础 |
| **单写者队列/串行化合并器** | 所有写入经一个逻辑入口 | 合并器本身是瓶颈/单点 | **高**。无需常驻：由显式 `merge` 命令在子智能体回传/会话结束时担任单写者 |
| **按子智能体分片日志再合并** | 并行探索、互不阻塞 | 合并时需去重、定序、冲突检测 | **高**。`staging/<writer>/` 分片，合并为确定性顺序 |
| **git worktree / 分支合并** | 代码与文件级隔离、团队版 | 语义冲突、提交噪声、依赖 git | 中高。适合 Hai 团队版传输层，不宜作核心一致性机制 |
| **CRDT（Automerge/Yjs/Loro）** | 离线实时协同、文本/JSON 自动收敛 | 二进制格式、额外依赖、非人类可读、字节不确定 | 低（作为真相源）；中（作为可选派生/合并辅助） |
| **OT** | 集中式实时编辑 | 需中央服务器与转换函数 | 低 |
| **MVCC** | 快照读、长事务 | 版本管理复杂 | 中。可用追加日志 + 逻辑序号模拟，但复杂度过高 |
| **三方合并（diff3）** | 保留基线的文本合并 | 需保存基线版本 | 中高。可作为冲突提案生成器 |

---

## 4. 研究与工程实践

- **Anthropic 多智能体研究系统**（2025-06-13）：orchestrator-worker；Lead 拆解任务、并行启动 3–5 个子智能体；子智能体拥有**独立上下文**，并行压缩发现，只回传关键 token；结构化产出写入**外部文件系统/工件，只回传轻量引用**，避免"传话游戏"与上下文膨胀；Lead 把研究计划存入 Memory 以防 20 万 token 截断。其瓶颈是**同步等待**：子智能体无法互相协调、慢者阻塞全队；异步化将带来一致性与错误传播难题。成本约为聊天 15 倍，且**不适合上下文必须共享、依赖密集的任务（如多数编码任务）**。
- **上下文工程**（Anthropic，2025-09-29）：上下文是有限资源；三大手段为 compaction（压缩）、结构化笔记/外部记忆、子智能体架构；主张按需检索而非预载全部记忆。
- **共享 scratchpad / blackboard**：黑板模式利于协作，但缺乏所有权与来源标注时易被污染；外部内容进入共享记忆后可能成为后续 Agent 的指令（间接提示注入）。需来源、信任级、置信度三元标注，外部内容默认隔离、不得自动晋升。
- **记忆冲突解决**：语义记忆的"后写覆盖"会静默丢失信息；较稳妥的是确定性自动合并仅用于**不相交追加/字段**，语义冲突一律生成提案交由 Lead 或人类裁决。

---

## 5. WorkBuddy 与国内平台

- **WorkBuddy 记忆**（2026-12 资料）：个人偏好记忆，**每晚从当日会话重新生成**摘要，非实时；注入系统提示词并支持历史检索；仅本人可见；编辑是对话式"记住/忘记"，删除即清空；支持从其他 AI 导入画像。它**不是**项目级、多 Agent 并发写的共享记忆。
- **专家与专家团**（2026-08）：专家固化"视角"，Skill 固化"动作"；专家团由**团长**接收需求、拆任务、定先后、整合产出，用户只与团长交互；强调"何时需要人拍板"不能省。模式是中心化编排，未暴露共享可写记忆与并发合并。
- 对 ContextPocket：WorkBuddy 是现实的接入宿主（MCP 工具 + 技能），但团队版 Hai 需自建身份、信任域与审批，不能依赖宿主的个人记忆。

---

## 6. 机制评估表（面向 ContextPocket）

| 机制 | 优点 | 代价 | 适配度（纯文件/零依赖/离线/可审批） |
|---|---|---|---|
| 追加日志 + 事件溯源 | 可审计、可回放、天然追加、契合 CP-EVENT | 需快照与压缩；多写者需分片 | ★★★★★ |
| 哈希 CAS 乐观并发 | 简单、离线可用、失败即提案 | 需携带 base revision；高冲突时体验差 | ★★★★★ |
| 每写者分片 + 单写者合并 | 并行不阻塞、合并点唯一、易审批 | 需定义确定性定序与冲突规则 | ★★★★★ |
| 显式合并命令（无常驻） | 零依赖、离线、可重复 | 需用户/宿主在回传时触发 | ★★★★★ |
| 锁文件/租约 | 任务认领直观 | stale lock、跨平台差异、不可靠 | ★★☆☆☆（仅辅助） |
| git worktree 合并 | 隔离成熟、团队熟悉 | 依赖 git、语义冲突、噪声 | ★★★☆☆（Hai 可选） |
| CRDT（Automerge/Loro/Yjs） | 离线自动收敛 | 二进制、依赖、非人类可读 | ★★☆☆☆（仅派生层） |
| OT / MVCC | 实时或强快照 | 需中心或高复杂度 | ★☆☆☆☆ |
| 三方合并生成冲突提案 | 复用基线、确定性 | 需保留基线 | ★★★★☆ |

---

## 7. 并发模型候选与推荐

**方案 A：追加日志 + 每子智能体分片 + 单写者合并 + 审批（推荐）**
- 每个写者（会话/子智能体）只写 `staging/<writer_id>/` 下的追加段，事件携带 `writer_id`、`task_id`、`base_revision`、逻辑序号与意图。
- 读取时以已提交真相源为主；仅对自身分片可见"读己所写"，不把他人未合并内容注入上下文。
- 子智能体回传或会话结束时调用显式 `merge`：它充当**单写者**，按 `(逻辑时钟, writer_id)` 确定性排序，校验 base 哈希与写作用域，不相交追加自动合并，语义冲突生成 ChangeSet 提案，经 `--apply --approve` 落盘。无守护进程；短锁仅防并发执行同一 merge，崩溃可安全重跑。

**方案 B：CAS 乐观并发 + 冲突提案（作为 A 的提交闸门）**
- 所有写入携带期望 head 哈希；不匹配即拒绝写入并输出 diff/冲突提案，由写者 rebase 或上报 Lead。简单可解释，防止丢失更新；与 A 组合即"A 管并行合并，B 管提交校验"。

**方案 C：CRDT（不推荐作为真相源）**
- Automerge/Loro/Yjs 能离线自动合并，但二进制编码、额外依赖、字节不确定，且打破"Markdown 为唯一真相源"。仅可用于未来实时协同的派生索引或合并阶段的内部辅助，且须可丢弃重建。

**方案 D（补充）：git worktree**
- 可作为 Hai 团队版跨机器/跨分支的传输与隔离手段，核心一致性仍由 A+B 定义。

**推荐路线**：4.0 先在单会话内落地 A+B 的子智能体分片与合并；4.x 多写者/Hai 将 `writer_id` 扩展为成员身份并引入信任域与权限策略；C 不做规范存储，D 作为可选集成。

---

## 8. 子智能体上下文协议（最小字段与生命周期）

**派发（Dispatch）**
- 信封：`protocol_version`、`task_id`、`parent_turn`、`writer_id`（实例+模型+会话）、`trust_domain`、`base_revision`（哈希/逻辑版本）、`scope`（允许读/写的路径与节点）、`budget`（token/工具调用/时限）、`approval_policy`、`expires_at`。
- 载荷：目标、约束与不可违背规则、相关记忆**引用**（不复制全文）、允许工具、期望输出 schema。

**隔离（Isolate）**
- 子智能体绑定 `base_revision` 的只读快照；仅可写自己的 staging 分片；禁止直写真相源；外部/低信任内容带来源与信任标签。

**回传（Return）**
- `status`（completed/failed/blocked/needs-input）、`summary`（有界压缩）、`claims[]`（含证据引用与置信度）、`artifacts[]`（路径+哈希引用）、`proposed_changes[]`（基于 `base_revision` 的操作集）、`open_questions`、`cost`。

**合并（Merge）**
- 单写者校验 base 哈希、scope、预算与策略；幂等键 `(task_id, seq)`；不相交自动合并，冲突进入 ChangeSet 审批；拒绝的提案保留记录而非丢弃。

**审计（Audit）**
- 追加派发、回传、合并、审批事件，记录模型、时间、工具轨迹引用、决策与证据；回滚以反向 ChangeSet 表达，不改写历史。

---

## 9. 必须避免的坑

1. **隐式写/旁路写**：子智能体或"记忆自动抽取"直接改真相源，绕过审批与单写者，破坏唯一真相源。
2. **丢失更新**：不带 base 哈希的读改写；语义字段用后写覆盖。并发 `latest + 1` 生成相同轮次编号是典型症状。
3. **幽灵上下文**：注入过期快照、未验证记忆或失去引用的压缩摘要；摘要只是"主张"，须附证据可回查。
4. **跨信任域污染**：A 项目记忆流入 B 项目；外部 Agent/插件/网页内容被当作指令；共享黑板成为注入载体。需信任域隔离、外部内容默认隔离、不得自动晋升。
5. **把锁当安全**：stale lock 阻塞离线用户；锁只保活性，正确性须靠 CAS、追加与审批。
6. **无界复制与大输出回传**：造成上下文膨胀与传话失真；大产出写工件、只回传引用与哈希。
7. **合并不可复现**：依赖墙钟或遍历顺序；应使用逻辑时钟 + 确定性平局规则与规范序列化。
8. **审计缺口**：覆盖 staging、丢弃被拒提案，导致"为什么这样改"不可追查。

---

## 参考来源

- MCP 2026-07-28 规范：https://modelcontextprotocol.io/specification/2026-07-28 ；扩展总览：https://modelcontextprotocol.io/extensions/overview ；Tasks：https://modelcontextprotocol.io/extensions/tasks/overview ；Registry：https://github.com/modelcontextprotocol/registry
- A2A：Linux Foundation 公告（2025-06）：https://www.linuxfoundation.org/press/linux-foundation-launches-the-agent2agent-protocol-project-to-enable-secure-intelligent-communication-between-ai-agents ；v1.0 解读（2026-09-19）：https://blog.csdn.net/gitblog_01167/article/details/160624020 ；AAIF 合并报道（2026-09-01）：https://blog.csdn.net/shaobingj126/article/details/164249861
- AG-UI：https://github.com/ag-ui-protocol/ag-ui ；AP2 与 FIDO 报道（2026-04）：https://www.imooc.com/article/401372
- Anthropic 多智能体研究系统（2025-06-13）：https://www.anthropic.com/engineering/multi-agent-research-system ；上下文工程（2025-09-29）：https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Claude Code Subagents / Agent Teams 文档：https://code.claude.com/docs/en/sub-agents 、https://code.claude.com/docs/en/agent-teams ；实践解析（2026-04-10）：https://cloud.tencent.com/developer/article/2652960 ；Agent Teams 资料：https://baike.baidu.com/item/Claude%20Code%20Agent%20Teams/68593926
- Claude Agent SDK：https://docs.claude.com/en/api/agent-sdk/overview ；OpenAI Agents SDK：https://openai.github.io/openai-agents-python/ ；OpenAI Swarm：https://github.com/openai/swarm
- Codex 多 Agent 实战（2026-07-02）：https://www.cnblogs.com/vibecodinghuanzhe/p/21026531 ；Cursor/Codex/Claude Code 横评（2026-05-15）：https://blog.csdn.net/danga0500/article/details/161060111
- LangGraph 持久化与记忆：https://langchain-ai.github.io/langgraph/concepts/persistence/ 、https://langchain-ai.github.io/langgraph/concepts/memory/ ；Google ADK：https://google.github.io/adk-docs/ ；CrewAI Memory：https://docs.crewai.com/concepts/memory ；AutoGen：https://microsoft.github.io/autogen/stable/ ；Microsoft Agent Framework：https://learn.microsoft.com/en-us/agent-framework/overview/agent-framework-overview
- CRDT：Automerge https://automerge.org/ ；Loro https://loro.dev/ ；Yjs https://docs.yjs.dev/ ；git worktree：https://git-scm.com/docs/git-worktree
- WorkBuddy 记忆官方文档：https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Memory ；实操解析（2026-12-15）：https://cloud.tencent.com/developer/article/2811732 ；专家团（2026-08-24）：https://blog.csdn.net/zhuxianglong66/article/details/164012265 ；产品介绍（2026-07-10）：https://developer.cloud.tencent.com/article/2704994
- 项目内限制说明：`docs/ROADMAP.md:236`（3.8–3.11 单写者，多写者放 4.x）
