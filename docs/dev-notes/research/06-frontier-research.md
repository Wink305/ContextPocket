# 06 前沿研究综述：2026 年的上下文与记忆系统

> 范围：2024–2026 年论文、综述与一线实验室工程文章；检索截止 2026-12-19，引用编号见文末。本文回答：已证明什么、仍缺什么、ContextPocket 可在哪里开创。

## 0. 一页结论

1. **长上下文不等于记忆**：输入越长越退化（context rot），且与任务难度、位置、干扰项相关，不只是"中间丢失"[1][2][3]。
2. **工程界已收敛到"写、选、压、隔"**：记忆工具、按需检索、压缩清理、子智能体隔离[4][5][6][7]；但全是启发式，无可验证的供给保证。
3. **记忆架构四路并进**：OS 分页、图/时序图谱、LLM/RL 记忆操作、技能库；共同短板是写入非确定、单用户评测、无并发语义、无溯源与验证。
4. **评测仍以"回忆"为中心**：LoCoMo 接近饱和，LongMemEval/MemoryAgentBench/MemoryArena 转向知识更新、冲突与行动闭环，仍缺多 Agent、并发、跨模型、成本与可验证性[28][29][30][31]。
5. **多智能体失败主因是协调与验证**（MAST 14 类）[34]；隔离优于共享草稿纸，但隔离后的"契约"无人定义。
6. **可验证记忆是空白**：Merkle、PROV、双时态、machine unlearning 各自成熟，却未被整合为 Agent 记忆原语。

## 1. 上下文工程：从"塞得下"到"供得对"

### 1.1 已证明的退化规律

- **Lost in the Middle**（2023）：信息在首尾利用率高、中段显著下降，呈 U 形偏差[1]。
- **Context Rot**（Chroma，2025）：18 个主流模型（含 GPT-4.1、Claude 4、Gemini 2.5）在 8 种长度、11 个位置上测试，即使"大海捞针"类简单任务，准确率也随输入增长而下降；通过 needle 测试不代表真实长上下文可用[2]。
- **结构性解释**（2026）：U 形注意力曲线在随机初始化模型中已存在，预训练难以消除，说明这是 Transformer 结构特征而非某代模型的 bug[3]。
- **工程结论**：窗口是有限预算而非免费存储；应供给"最小高信号 token 集合"[4]。

### 1.2 一线实验室的应对与失效模式

- **Anthropic《Effective context engineering for AI agents》**（2025-09）提出：compaction、structured note-taking、sub-agent architectures、just-in-time retrieval[4]。
- **Memory Tool + Context Editing**（2025）：前者给模型文件读写工具，由其决定写入什么；后者主动清理过时工具结果[6][7]。把"记什么"交给模型，灵活但**不可验证、不可复现**。
- **OpenAI Agents SDK Sessions**（2025）：框架管理会话历史，本质是持久化对话，不等于结构化记忆[8]。
- **失效模式**：摘要误差逐轮累积；压缩丢失来源与否定信息；自主写入会漏记、错记、重复记；清理后无法回答"为何删"。

### 1.3 RLM 的启示

MIT CSAIL 的 **Recursive Language Models**（2025-12）把超长输入作为 REPL 变量，让模型写代码分块、递归调用自身处理子问题，在 1000 万 token 级输入上把 OOLONG-Pairs F1 从不足 0.1% 提升到 58%[9]。它证明**窗口约束可借外部化 + 递归拆解绕开**；但展开策略、停止条件与子结果的可信合并仍未解决——这是"上下文供给"问题。

## 2. 记忆架构：四类路线与共同短板

| 系统（年份） | 核心机制 | 报告证据 | 主要局限 |
|---|---|---|---|
| MemGPT / Letta（2023–） | OS 分页：主上下文 + recall/archival，函数调用换页；Letta 增加 memory blocks 与 sleep-time agent[10][26] | 长对话一致性；有状态 Agent 运行时 | 换页由 LLM 决策，延迟/成本高；无并发写语义 |
| Mem0（2025） | 抽取事实后 ADD/UPDATE/DELETE，图版本 Mem0g[11] | 论文称较 OpenAI memory 准确率 +26%、p95 延迟 -91%、token -90% | 厂商自评；抽取与更新依赖模型，结果不稳定 |
| A-MEM（2025） | Zettelkasten 式原子笔记，自动生成关键词/标签/链接并动态重连[12] | 多跳推理优于静态记忆 | 链接质量依赖 LLM；图膨胀，缺遗忘机制 |
| MemoryOS（2025） | 短/中/长三层存储，FIFO、分段页与热度调度[13] | 长对话一致性提升 | 手工启发式；单用户假设 |
| Memory-R1（2025） | 用 PPO/GRPO 训练 Memory Manager 执行 ADD/UPDATE/DELETE/NOOP，另有 Answer Agent[14] | 验证记忆管理可作为可学习策略 | 训练数据与分布受限；训练成本高，难迁移 |
| HippoRAG 1/2（2024/2025） | 知识图谱 + 个性化 PageRank 做单步多跳；2 代加入非参数持续学习[15][16] | 2 代在关联记忆任务上较 SOTA 约 +7 分 | 构图成本与抽取错误；语料静态 |
| GraphRAG（2024） | LLM 抽实体图 + 社区摘要（Leiden），local/global 检索[17] | 全局总结类问答显著优于向量 RAG | 索引昂贵；摘要易过期；非增量时序 |
| Zep / Graphiti（2025） | 时序知识图谱：episode→实体/事实边，双时态（valid_at/invalid_at 与 created_at/expired_at）[18][19] | 论文称 DMR 94.8%、LongMemEval 最高 +18.5%、延迟 -90% | 厂商自评；摄入成本高；冲突消解仍靠 LLM |
| StructRAG（2024） | 先推断任务所需结构（表/图/算法/目录），再重构知识并路由[20] | 知识密集任务显著提升 | 结构类型路由与构造成本 |
| RAPTOR（2024） | 递归聚类 + 抽象摘要构建检索树，collapsed tree 检索[21] | QuALITY 上 GPT-4 绝对提升约 20 分 | 摘要漂移；重建昂贵；不保留证据链 |
| Generative Agents（2023） | memory stream + 近因/重要性/相关性打分检索，反思生成高层记忆[22] | 25 个 Agent 两天社会行为可信 | 规模小；重要性由 LLM 打分；无并发 |
| Reflexion（2023） | 语言化自我反思写入情景缓冲，指导下次尝试[23] | HumanEval pass@1 91% | 仅任务级经验，非长期多用户记忆 |
| Voyager（2023） | 可执行代码技能库，成功技能入库复用[24] | 独特物品 3.3×、速度 15.3× | 领域特定；技能正确性缺验证 |
| Sleep-time Compute（2025） | 空闲时离线整理/推理记忆，测试时直接取用[25] | 论文称同等准确率下测试时算力可降约 5× | 后台 token 成本；错误固化风险 |
| Cognee（2025） | ECL（extract-cognify-load）流水线，图+向量混合记忆[27] | 开源可组合管线 | 仍以检索为中心，缺证明与审批 |

**综合判断**：四类路线分别解决容量、关系与时序、写什么/何时写、程序性复用，但都把**写入与合并交给 LLM 或启发式**。没有系统能回答：记忆从哪来、为何采纳、与谁冲突、删除后哪些派生结论失效、两 Agent 并发写同一断言会怎样。

## 3. 评测基准：测了什么、漏了什么

| 基准（年份） | 测什么 | 关键发现 | 缺口 |
|---|---|---|---|
| LoCoMo（2024）[28] | 多会话长对话回忆（50 段、平均约 300 轮） | 2025 年后多项系统接近饱和 | 单用户、静态问答、无写冲突 |
| LongMemEval（2024/ICLR 2025）[29] | 500 题：信息抽取、多会话推理、时间推理、知识更新、弃权 | 商业助手与长上下文 LLM 准确率下降约 30% | 仍偏"回忆"，无多 Agent |
| MemoryAgentBench（2025/ICLR 2026）[30] | 增量多轮：准确检索、测试时学习、长程理解、冲突解决 | 现有系统在冲突解决与长程理解上明显偏弱 | 单 Agent；无并发写与成本核算 |
| MemoryArena（2026/ICML 2026）[31] | Memory-Agent-Environment 闭环，子任务相互依赖 | 顶尖系统任务成功率仍很低（有对比约 20%） | 刚起步；未覆盖团队协作 |
| τ-bench（2024）[32] | 工具-用户多轮交互，pass^k 可靠性 | GPT-4o 在 retail 域成功率不足 50%，多次重试一致性差 | 测任务可靠性，不测记忆结构 |
| SWE-bench（2023）[33] | 真实 GitHub issue 修复 | 上下文选择直接决定成败 | 非记忆基准，无长期状态 |

2026 年综述按"形式—功能—动态"与"自进化/长程"分类[35]，并出现记忆基底对比[37] 与安全综述[36]，但**多 Agent、并发写、跨模型、可验证性、成本**五维仍无标准基准。

## 4. 多智能体记忆：隔离、共享与失败模式

- **Anthropic 多智能体研究系统**（2025）：Orchestrator–Worker 架构，子 Agent 各自隔离探索、只回传压缩结果；多 Agent（Sonnet 4）在内部研究评测上比单 Agent（Opus 4）高 90.2%，但 token 约为聊天的 15 倍，用量解释约 80% 性能方差；紧耦合任务（如编码）不适合[5]。
- **MAST**（2025）：分析 7 个框架 1600+ 条轨迹（κ=0.88），归纳 14 类失败模式、三大类：规格与系统设计、Agent 间失配、任务验证与终止[34]；信息未传递、验证缺失即记忆设计问题。
- **共享 vs 隔离**：Blackboard 与 stigmergy 适合松耦合探索，但共享可变状态引入竞态、污染与责任不清；隔离 + 显式消息更可靠，却需**上下文契约**。
- **并发与一致性**：CRDT 与 local-first 软件提供无协调合并基础[38][39]，事件溯源提供可重放日志；但尚未与语义断言、证据强度、LLM 写入结合。
- **信任与安全**：2026 综述把长期记忆安全提升为"记忆主权"：投毒、越权持久化、遗忘验证都需治理[36]；主流架构仍缺来源信誉、审批与隔离。

## 5. 可验证与可审计记忆

- **内容寻址 / Merkle**：Git 对象模型与 Merkle DAG 证明内容未变、历史可重放[42]；适合做快照与收据，但主流记忆系统未采用。
- **溯源**：W3C PROV-O 给出实体-活动-Agent 溯源本体[40]；记忆可映射为"断言←证据←会话←模型调用"。
- **时间有效性**：Zep/Graphiti 的双时态建模是最完整的工程实现[18][19]；但"系统何时知道"与"事实何时为真"在多数系统中仍混淆。
- **冲突与遗忘**：machine unlearning 提供删除保证与验证思路[41]，MemoryAgentBench 把选择性遗忘列为四大能力[30]；但"删除事实后，派生摘要/图边/其他 Agent 副本是否失效"无标准与工具。
- **结论**：可验证性仍是碎片化原语，缺面向 Agent 记忆的**证明对象**：包含/遗漏什么、依据哪条证据、谁批准、影响哪些派生结论。

## 6. 2026 年仍未解决的问题

1. **上下文完备性**：给定查询与预算，如何判定"已供给上下文足以回答/应弃权"，并给出可校准的遗漏说明？top-k 与启发式压缩无形式化定义。
2. **子智能体上下文契约**：缺类型化契约（必需证据、预算、时效、信任级、写回范围）与违约检测，对应 MAST 的 Agent 间失配。
3. **并发记忆的确定性合并**：多 Agent 并发写同一断言时，缺无冲突语义、显式冲突记录与可重放根哈希。
4. **跨模型可移植性**：记忆绑定特定 embedding、prompt 与厂商 API，缺模型无关表示与跨模型评测。
5. **按需展开的最优策略**：RLM 证明递归可行，但"展开哪些分支、多深、何时停"缺成本最优策略与误差界。
6. **可验证遗忘与影响闭包**：更正/删除后如何证明所有派生视图、缓存与协作者副本均已失效？
7. **信任与成本**：跨 Agent 的来源信誉、权限与审批尚无标准；token、延迟、审批成本未进入统一评测。

## 7. 十条有证据支撑的设计原则

1. **上下文是有限预算，按任务供给**：越长越退化，追求最小高信号集合[2][4]。
2. **原始证据不可变，派生视图可重建**：摘要/索引只是缓存，源真相须保留[4][42]。
3. **写入显式、可审计、可回溯**：区分模型提议与批准，防止自主改写污染[6][36]。
4. **记忆携带来源、时间与置信度，冲突显式建模**：更新与时间推理是主要失败点[18][29]。
5. **检索按需、分层、可递归，而非一次性 top-k**：just-in-time 与 RLM 均更优[4][9]。
6. **遗忘与更新是一等操作，带 tombstone 与影响审计**[30][41]。
7. **子智能体默认隔离，用结构化契约交换最小上下文**[5][34]。
8. **共享状态用追加日志 + 确定性合并，不让 LLM 自由改写**[38][39]。
9. **评测同时报告准确率、遗漏率、成本、延迟与多次运行可靠性**[5][32]。
10. **记忆格式模型无关、可导出、可验证**：Markdown/JSON + 内容寻址 + 收据[11][18][42]。

## 8. 五个开创性方向（ContextPocket 版）

**方向 A：上下文完备性证明（Context Completeness Certificate）**
- 为什么现在：系统都在"选上下文"，却没人声明"选够了没有"；LongMemEval 知识更新与 MemoryAgentBench 冲突解决正需要它[29][30]。
- 凭什么 CP：断言图、Query IR、Capsule 的预算装配与遗漏审计、Merkle 收据、证据强度——只差把遗漏审计升级为可校准判定。
- 最小实验：200 题（抽取/多跳/更新/冲突各 50），对比 top-k RAG、全上下文、Capsule+证书；指标为准确率、**虚假完备率**、弃权校准（ECE）、token 成本；证书须在关键证据被排除时预测"不可回答"。

**方向 B：子智能体上下文契约（Subagent Context Contract）**
- 为什么现在：多 Agent 隔离上下文，但回传摘要丢信息，MAST 把 Agent 间失配列为主因[5][34]。
- 凭什么 CP：MCP、Query IR、显式审批与回执可直接承载契约；本地 Markdown 支持读写隔离。
- 最小实验：主 Agent + 2 个子 Agent 完成代码/研究任务；契约声明必需证据、预算、时效与写回范围；对比"自由共享"与"无契约隔离"，统计重复 token、缺上下文失败与 MAST 对应失败率。

**方向 C：并发记忆的确定性合并**
- 为什么现在：团队协作版需多 Agent 并发写；CRDT 只解决数据层，未解决语义断言与证据强度[38][39]。
- 凭什么 CP：append-only 日志 + 关系账本 + 断言图 + Merkle 根 + belief 传播，可定义确定性合并与冲突记录。
- 最小实验：8 个写者并发修改同一批断言，跨机器/跨模型重放；验证合并顺序无关的相同 Merkle 根、冲突全部显式、耗时与冲突率可接受。

**方向 D：图引导的按需递归展开**
- 为什么现在：RLM 证明递归拆解可突破窗口，但展开策略由模型自由发挥[9]；断言图提供确定性骨架。
- 凭什么 CP：Query IR + 断言图 + 证据强度可做"展开前沿"排序与停止条件，Merkle 收据记录每次展开。
- 最小实验：1M–10M token 合成语料与真实仓库上，对比 RLM 自由展开、图引导展开、top-k；测准确率、调用次数、token 成本与路径可解释性。

**方向 E：跨模型可移植的记忆协议**
- 为什么现在：记忆被 embedding 与厂商 API 锁定，跨模型协作与迁移缺评测[11][18]。
- 凭什么 CP：零依赖、本地 Markdown、模型无关 IR、MCP，可把记忆做成可携带的"记忆包"。
- 最小实验：同一记忆包经 MCP 供 Claude/GPT/Gemini/本地模型使用，跑 LongMemEval 子集；测召回一致性、重建索引成本、格式往返无损率。

> 备选：可验证遗忘与反事实回执（tombstone + 影响闭包 + Merkle 证明），并入 A/C。

## 9. 三个常见误区

1. **"窗口够大就不需要记忆系统"**：context rot 证明长度增加会退化[2][3]，LongMemEval 中长上下文 LLM 仍降约 30%[29]；全上下文还有成本与延迟，无法替代结构化供给。
2. **"让 LLM 自动摘要/改写记忆就够了"**：摘要丢来源与否定信息、误差累积；MemoryAgentBench 显示冲突解决与长程理解仍是短板[30]；自主写入难审计、易被投毒[36]。
3. **"多智能体共享上下文/记忆越多越好"**：多 Agent token 约为聊天 15 倍，用量解释约 80% 性能方差，紧耦合任务反而不适用[5]；共享可变记忆放大竞态与失配[34]。

## 参考来源

[1] Liu et al., *Lost in the Middle: How Language Models Use Long Contexts*, 2023. https://arxiv.org/abs/2307.03172
[2] Chroma, *Context Rot: How Increasing Input Tokens Impacts LLM Performance*, 2025. https://research.trychroma.com/context-rot
[3] Chowdhury et al., *Lost in the Middle at Birth*, 2026. https://arxiv.org/abs/2603.10123
[4] Anthropic, *Effective context engineering for AI agents*, 2025. https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
[5] Anthropic, *How we built our multi-agent research system*, 2025. https://www.anthropic.com/engineering/multi-agent-research-system
[6] Anthropic, *Memory tool*, 2025. https://docs.claude.com/en/docs/agents-and-tools/tool-use/memory-tool
[7] Anthropic, *Context editing*, 2025. https://docs.claude.com/en/docs/build-with-claude/context-editing
[8] OpenAI, *Agents SDK Sessions*, 2025. https://openai.github.io/openai-agents-python/sessions/
[9] Zhang, Kraska, Khattab, *Recursive Language Models*, 2025. https://arxiv.org/abs/2512.24601
[10] Packer et al., *MemGPT: Towards LLMs as Operating Systems*, 2023. https://arxiv.org/abs/2310.08560
[11] Chhikara et al., *Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory*, 2025. https://arxiv.org/abs/2504.19413
[12] Xu et al., *A-MEM: Agentic Memory for LLM Agents*, 2025. https://arxiv.org/abs/2502.12110
[13] Kang et al., *MemoryOS: Memory Operating System for LLM Agents*, 2025. https://arxiv.org/abs/2506.06326
[14] Yan et al., *Memory-R1: Enhancing Large Language Model Agents to Manage and Utilize Memories via Reinforcement Learning*, 2025. https://arxiv.org/abs/2508.19828
[15] Gutiérrez et al., *HippoRAG: Neurobiologically Inspired Long-Term Memory for LLMs*, 2024. https://arxiv.org/abs/2405.14831
[16] Gutiérrez et al., *From RAG to Memory: Non-Parametric Continual Learning (HippoRAG 2)*, 2025. https://arxiv.org/abs/2502.14802
[17] Edge et al., *From Local to Global: A Graph RAG Approach to Query-Focused Summarization*, 2024. https://arxiv.org/abs/2404.16130
[18] Rasmussen et al., *Zep: A Temporal Knowledge Graph Architecture for Agent Memory*, 2025. https://arxiv.org/abs/2501.13956
[19] Zep, *Graphiti: Real-Time Knowledge Graph for AI Agents*, 2025. https://github.com/getzep/graphiti
[20] Li et al., *StructRAG: Boosting LLM Reasoning via Hybrid Structured Knowledge*, 2024. https://arxiv.org/abs/2410.08815
[21] Sarthi et al., *RAPTOR: Recursive Abstractive Processing for Tree-Organized Retrieval*, 2024. https://arxiv.org/abs/2401.18059
[22] Park et al., *Generative Agents: Interactive Simulacra of Human Behavior*, 2023. https://arxiv.org/abs/2304.03442
[23] Shinn et al., *Reflexion: Language Agents with Verbal Reinforcement Learning*, 2023. https://arxiv.org/abs/2303.11366
[24] Wang et al., *Voyager: An Open-Ended Embodied Agent with LLMs*, 2023. https://arxiv.org/abs/2305.16291
[25] Lin et al., *Sleep-time Compute: Beyond Inference Scaling at Test-time*, 2025. https://arxiv.org/abs/2504.13171
[26] Letta (formerly MemGPT), 2025. https://github.com/letta-ai/letta
[27] Cognee, *Memory Engine for AI Agents*, 2025. https://github.com/topoteretes/cognee
[28] Maharana et al., *Evaluating Very Long-Term Conversational Memory of LLM Agents (LoCoMo)*, 2024. https://arxiv.org/abs/2402.17753
[29] Wu et al., *LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory*, 2024. https://arxiv.org/abs/2410.10813
[30] Hu et al., *Evaluating Memory in LLM Agents via Incremental Multi-Turn Interactions (MemoryAgentBench)*, 2025. https://arxiv.org/abs/2507.05257
[31] *MemoryArena*, 2026. https://arxiv.org/abs/2602.16313
[32] Yao et al., *τ-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains*, 2024. https://arxiv.org/abs/2406.12045
[33] Jimenez et al., *SWE-bench: Can Language Models Resolve Real-World GitHub Issues?*, 2023. https://arxiv.org/abs/2310.06770
[34] Cemri et al., *Why Do Multi-Agent LLM Systems Fail? (MAST)*, 2025. https://arxiv.org/abs/2503.13657
[35] *A Survey of Agent Memory in the Second Half: Towards Self-Evolving and Long-Horizon Agents*, 2026. https://arxiv.org/abs/2602.06052
[36] *A Survey on the Security of Long-Term Memory in LLM Agents: Toward Mnemonic Sovereignty*, 2026. https://arxiv.org/abs/2604.16548
[37] *A Holistic Evaluation of Memory Substrates in Memory Agents*, 2026. https://arxiv.org/abs/2608.15008
[38] Shapiro et al., *Conflict-free Replicated Data Types*, 2011. https://hal.inria.fr/inria-00609399
[39] Kleppmann et al., *Local-first software: You own your data, in spite of the cloud*, 2019. https://www.inkandswitch.com/local-first/
[40] W3C, *PROV-O: The PROV Ontology*, 2013. https://www.w3.org/TR/prov-o/
[41] Bourtoule et al., *Machine Unlearning*, 2021. https://arxiv.org/abs/1912.03817
[42] Git, *Git Internals — Git Objects (content-addressed storage)*. https://git-scm.com/book/en/v2/Git-Internals-Git-Objects
