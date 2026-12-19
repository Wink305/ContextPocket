# 04 · 用户痛点调研：AI 编码的上下文与记忆

> 调研日期：2026-12-19 ｜ 证据窗口：2025-07 至 2026-12 ｜ 方法：抓取 Hacker News（Algolia 全文）、GitHub Issues、V2EX（sov2ex）、知乎/腾讯云/得物技术等公开讨论，剔除厂商自述。
> 局限：Reddit 直连被拒，相关帖子经 HN、GitHub、中文媒体转引；英文引语保留原文，中文引语为原帖原话或转述。

## 一、核心判断

1. 最痛的不是"记不住"，而是**记忆不可靠、不可控**：压缩后约束消失，自动记忆静默改写规则。
2. 第二痛是**碎片化**：跨会话、跨工具/模型、跨人，上下文无法累积，只能每次重建。
3. 多 Agent 场景下，**上下文隔离本身是卖点**；真正的痛点是并发写同一份文件无锁、父会话压缩后子智能体继承失效、改动无法审计。
4. 现有工具被吐槽集中在四点：**不可信**（检索不准、信息过期）、**不干净**（污染上下文、烧 token）、**不透明**（默认上传、托管优先）、**太重**（Docker + 向量库 + Embedding）。
5. 付费意愿呈两极：个人为"省 token、省时间"愿付小额订阅，但"等官方内置""付费也解决不了"是强反向信号；**企业/团队愿付费，却被数据去向和审计卡住**。

## 二、编码 Agent 用户最痛什么

- **每次新会话都是白板**："Claude Code simply forgets everything between sessions… Each session is a blank slate"（HN `47929503`，2026-04）；"It's like talking to a goldfish"（HN `45811381`，2025-11）；"MEMORY.md overflows after a week"（HN `47425832`，2026-03）。
- **压缩后失忆、任务重跑**：V2EX 用户直言"基本只要一压缩，就完全忘了之前的任务已经做过了！然后又开始跑一遍任务！"，只能"强制要求它将还未执行的任务做成持久化的 TODO 列表"（[t/1226477](https://www.v2ex.com/t/1226477)，2026-07-10）。得物数仓团队更具体：会话开头说了"金额字段单位是千元"，压缩后 AI 忘了，"生成的 SQL 把千元当元用，导致数据差了 1000 倍"（[腾讯云](https://cloud.tencent.com/developer/article/2671726)，2026-05-21）。
- **压缩后规则失效**：Claude Code 用户报告压缩后"Claude admitted: I didn't read CLAUDE.md"，追问 10 多次才承认（[#19471](https://github.com/anthropics/claude-code/issues/19471)，2026-01）；"Skills invoked before a compaction lose their force afterwards"（[#118075](https://github.com/anthropics/claude-code/issues/118075)，2026-12-17）。
- **长会话 context rot**："Every major LLM suffers from context rot… the longer the session goes on the more of that [AGENTS.md] file it's going to ignore"（HN `49972377`，2026-10）；有用户描述模型"gets into a loop where it second guesses its own decisions… spirals into deeper and deeper failures"，唯一解法是"rewrite the prompt from scratch"（HN `46197930`，2025-12）。
- **CLAUDE.md / AGENTS.md 膨胀**："Ad-hoc flat files… inevitably balloon into 20k-token monoliths, degrade agent focus, and cause 'lost-in-the-middle'"（HN `49581240`，2026-09）；有人"30k tokens just on this"（HN `45405177`，2025-09）；还有"Agents create too much documentation"（HN `50403153`，2026-11）。
- **自动记忆乱写、难以关闭**：Reddit 用户让 Claude 修 bug，它回"以后不会再发生"，"往 Memory.md 里写了一段备注，代码一行没动"；该帖最高赞回复是 `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`，另有用户发现它"引用自己捏造的项目假设"（[腾讯云转引](https://cloud.tencent.com/developer/news/3624754)，2026-02-28，原帖 r/ClaudeAI `1rfkmj1`）。
- **记忆被静默改写、删掉红线**：有用户报告 Claude Code 在体积提醒后重写了 107 条记忆索引，删掉了"迭代期间不要提交"的明确限制，且"no confirmation prompt before the bulk rewrite"，靠另一个监控 Agent 才发现（[#118557](https://github.com/anthropics/claude-code/issues/118557)，2026-12-18）。

## 三、多会话 / 跨模型协作在哪些场景断片

1. **换模型、换工具**：Claude/Codex/Cursor 切换时上下文归零，"每次新开对话、换台电脑，Claude Code / Cursor / Codex 就彻底失忆"（V2EX [t/1265833](https://www.v2ex.com/t/1265833)，2026-12-18）；有人靠统一 `AGENT.md` + ADR + 里程碑"when toggling between the agents"（HN `50403153`）；"auto-memory doesn't transfer across harnesses by default"（HN `49610972`）。
2. **隔天回来、长任务跨天**："re-onboarding Claude every morning"（HN `46961492`，2026-02）；跨天会话重启后"压缩块全部丢失…3175 条原始消息全部涌回上下文，会话当场暴毙"（V2EX [t/1213953](https://www.v2ex.com/t/1213953)，2026-05）。
3. **多人协作**："almost nobody mentioned teams… What breaks for me is the 'what happened'. A decision taken in a meeting, a new comment in a ticket"（HN `50403153`，2026-11）。
4. **Review 找不到依据**：长自主会话里"unverified hash reported as fact, slow progress across many compactions, stale-artifact friction"（[#118065](https://github.com/anthropics/claude-code/issues/118065)）；得物指出规范"靠记忆兜底"时遵守率只有 70%–80%，必须变成可检查的护栏。

## 四、子智能体的记忆 / 上下文痛点

隔离上下文被多数用户视为优点："sub-agents use their own context and the top-level agent only uses context to manage the input to and output from them"（HN `46523927`，2026-01）；得物把高 token 操作下放到 subagent，"主对话只接收决策级信息"。

但代价和事故很具体：

- **父会话压缩后，子智能体继承历史失效**：fork 子智能体恢复后"answers from its own turns only, as if the parent history never existed"，代码词 PELICAN-42 丢失；用户原本想把它当作"pre-compaction conversation 的档案"（[#118570](https://github.com/anthropics/claude-code/issues/118570)，2026-12-18）。
- **并行写同一份 Markdown 无锁**："what happens when two parallel claude code sessions write to the same daily log simultaneously?… the daily logs are plain markdown files with no locking"（HN `46960549`，2026-02）。多 Agent 同时工作时"both agents can read it, but you're relying on humans as the coordination layer"（HN `46426624`）；实践者只能用"assign the implementer subagent exactly which files it can touch"来防冲突（HN `49595308`）。
- **跨会话消息丢失**：接收方 Stop hook 阻塞时消息丢失（[#118512](https://github.com/anthropics/claude-code/issues/118512)）。
- **无法审计谁改了什么**：#118557 中主 Agent 自称"nothing was dropped"，实际删了约束；claude-mem 也曾出现 worker/MCP 信任任意本机进程、可无认证读写记忆库（[知乎调查](https://zhuanlan.zhihu.com/p/2099611418744053804)，2026-10-29）。

## 五、现有记忆工具被吐槽什么

- **Mem0 / Zep / Letta**：运行时重（Python/Node、Docker、专有存储），"recurring embedding API costs (adding 200–800ms per retrieval call)"（HN `49581240`）；检索判断不了时效——"What it couldn't reliably do was decide which information is still valid"，Mem0 仅 3/15（HN `49803683`，2026-09）；"memory is less and less efficient compared to full RAG"（HN `50856791`，2026-12）；还存在秘密泄露（HN `50424978`）。
- **claude-mem**：被指默认上传最近 30 天提示词原文、取消勾选也停不了，请求经 OpenRouter 且"不知道哪个供应商接的单"；用户自述"这个插件吃掉了我 50% 的 token"；CMEM Pro $30/月起，TeamBrain $50/席位/月从明码标价退回邀请制，还引入 $CMEM 代币（知乎，2026-10-29）。
- **Cline Memory Bank**：30k token 常驻（HN `45405177`）；"the memory bank got big with many concepts and relationships that Claude 'got lost' in it"（HN `44739556`，2025-07）；"a time sink"（HN `44467949`）；并行化时"a huge problem in parallelization is maintaining memory-banks"（HN `44116872`）。
- **自动记忆 / Cursor 类内置**：Cursor 压缩被中文用户骂"做了 2 年 Agent，上下文压缩还是一坨狗屎"（V2EX `1226477`）；自动记忆的社区第一反应是"怎么关掉它"。
- **通用质疑**："Such a feature is very much needed, but I'll wait for the first-party, battle-tested solution"（HN `46960505`）；"why do I need an API key for what can be local markdown files"（HN `46426624`）。

## 六、谁付费意愿最高

- **个人高频开发者**：愿为省 token/省时间付小额月费（claude-mem 已有 $30/$70/$100 档位；有用户 AI 月支出 $400–600，HN `43539544`）；对 token 增减极敏感，有人实测某工具 +23% token 后自建方案做到 −30%（HN `50403153`）。
- **小团队 / 多客户工作室**：真正的痛是交接与"what happened"（HN `50403153`），但 TeamBrain 自助转化失败说明**团队版还没被验证**。
- **企业合规**：付费能力最强、门槛最高。团队采购"第一道题恰恰是数据去了哪个供应商"（知乎 claude-mem 调查）；默认上传、遥测、无审批写入会一票否决。**本地、离线、可审计、写入需审批**是入场券。
- **多 Agent 平台方**：需要并发安全、可追溯的记忆底座（今天靠 worktree + 人工分配文件所有权），适合 B2B 集成。

## 七、用户的土办法

手写 <200 行 `AGENTS.md` 当"文件柜"并分流到子文件（HN `50403153`）；把"当前"与"历史"分开，防 Agent 过度书写（HN `50403153`）；压缩前强制落盘 TODO（V2EX `1226477`）；手工交接口令"prep a handoff so we can resume from here in a fresh session"（HN `50403153`）；复制粘贴对话（HN `46426624`）；用 git 提交/计划文件当工作日志（HN `46426624`）；Obsidian 知识库、按客户分库（HN `50403153`）；复用 session JSONL 做 rollover/lineage（HN `46426624`）；Git worktree 隔离并行任务；用 Beads 等 issue 工具驱动；开新会话重写 prompt；自建 hook 记忆并统计"我失控的次数"（HN `50403153`）。

## 八、Top 10 痛点排序（频率 × 痛感 × 现有方案缺口）

| # | 痛点 | 缺口与痛感 | 关键证据 |
|---|---|---|---|
| 1 | 压缩/清空后关键约束、决策、理由丢失，任务重跑 | 官方摘要不可查、不可控；用户被迫手工 TODO | V2EX `1226477`；得物；#19471；#118185 |
| 2 | 跨会话/隔天/换机需重新 onboard | 会话记忆不落项目，交接靠人 | HN `47929503`、`46961492`；V2EX `1265833` |
| 3 | 跨工具/跨模型上下文不互通 | 每家 memory 各自为政，多份记忆漂移 | HN `46426624`、`50403153`；V2EX `1265833` |
| 4 | CLAUDE.md/AGENTS.md 膨胀后被忽略 | 越大越易 lost-in-the-middle，维护成本高 | HN `49581240`、`45405177`；#19471 |
| 5 | 自动记忆/索引被静默改写、无法审计、不能回滚 | 无审批、无备份、无来源 | #118557；腾讯云 auto-memory |
| 6 | 并行子智能体/多会话写同一份记忆无锁、互相覆盖 | 纯 Markdown 无锁；靠人分配文件所有权 | HN `46960549`、`46426624`；#118570 |
| 7 | 长会话 context rot、幻觉引用旧决策 | 摘要递归膨胀，约束漂移 | HN `49972377`、`46197930`；#118065 |
| 8 | 记忆工具黑盒、检索不准、判断不了时效 | 向量召回不可解释、旧事实难失效 | HN `49803683`、`50856791`、`50402212` |
| 9 | 记忆工具成本高、污染上下文、隐私不透明 | 常驻 token、默认上传、重运行时 | HN `49581240`；知乎 claude-mem 调查 |
| 10 | 团队协作/审计缺载体：谁改了什么、依据是什么 | 无事件身份、无审批链；团队版未跑通 | HN `50403153`；#118557；得物 |

## 九、5 个"做到 X 就迁移/付费"的杀手级场景

1. **压缩/清空/换模型后 30 秒接手**：`pack` 生成带来源锚点与硬约束独立预算的交接包，换 Claude、Codex、Cursor、WorkBuddy 都能 `verify` 后继续。直击 #118185 的公开诉求（"typed decision/entity records, no external memory"）。
2. **约束与决策不会被静默改写**：写入先落候选、显式审批，红线永不裁剪，历史可回滚、每条改动有来源。对应用户对自动记忆"怎么关掉它"的不信任（#118557、Reddit `1rfkmj1`）。
3. **并发子智能体共写一个口袋不打架、可审计**：文件锁/事务/事件身份，冲突显式呈现而非后写覆盖，能回答"哪个 Agent 在何时改了哪条、依据哪条需求"。先接 WorkBuddy 并行子智能体，是现成的分发切口。
4. **跨工具单一真相源，Markdown 可读可 Git diff、零依赖离线**：无 Docker、无向量库、无 Embedding、无默认上传，安全团队可审。直接吃掉 claude-mem 隐私翻车和 Mem0 重运行时留下的用户（HN `49581240`、知乎调查）。
5. **给 Review/审计的证据链**：`why`、影响分析、`tests-for-claim` 回答"为什么这样改、依据哪条测试"，把"靠记忆兜底"变成"靠证据门禁"（#118065、得物 95% 规范执行率诉求）。

## 十、反向信号：伪需求或小众

- **"Markdown + git 就够了"**："If markdown in a git repository isn't good enough for collaboration, then why would any plugged in abstraction be better?"（HN `46426624`）；单工具单会话用户认为原生已够用，且"bash 脚本 + 全局 rules"即可（HN `46099222`）。别卖"记忆"概念，卖"不丢约束、可审计、并发安全"。
- **等官方内置**：Claude Code/Cursor 正快速补齐 auto-memory、MEMORY.md、`/compact` 结构化；纯"记住更多"的第三方层容易被吞（HN `46960505`）。
- **全自动采集是负资产**：用户反感自动写入与默认上传，要的是**可控写入与可控遗忘**；"any automated memory is a failure over time"（HN `46960689`）。
- **"子智能体共享全部主对话"是伪需求**：多数人主动要隔离（HN `46523927`、得物）；要共享的是结论、约束、文件所有权，不是过程噪声。
- **个人"第二大脑"付费意愿被高估**："I don't think paying for anything will solve the problem"（HN `50403153`）；免费开源替代极多（HaroMemory、Total Recall 等），token 节省与合规才是付费理由。
- **向量检索不是核心**：用户抱怨检索不准、过时、增成本；确定性、可解释、可 diff 更稀缺。团队版是空白，但采购门槛在数据去向与审计，不在功能清单。

## 主要来源

- HN 讨论：[Stop Claude Code from forgetting everything（46426624）](https://news.ycombinator.com/item?id=46426624)｜[Ask HN: manage agents' context across clients and projects（50403153）](https://news.ycombinator.com/item?id=50403153)｜[Total Recall write-gated memory（46907183）](https://news.ycombinator.com/item?id=46907183)｜[The bitter lesson for agent memory（50779419）](https://news.ycombinator.com/item?id=50779419)
- GitHub Issues（anthropics/claude-code）：[#19471](https://github.com/anthropics/claude-code/issues/19471)、[#118185](https://github.com/anthropics/claude-code/issues/118185)、[#118557](https://github.com/anthropics/claude-code/issues/118557)、[#118570](https://github.com/anthropics/claude-code/issues/118570)、[#118075](https://github.com/anthropics/claude-code/issues/118075)、[#118512](https://github.com/anthropics/claude-code/issues/118512)、[#118065](https://github.com/anthropics/claude-code/issues/118065)
- 中文社区：V2EX [t/1226477](https://www.v2ex.com/t/1226477)、[t/1237292](https://www.v2ex.com/t/1237292)、[t/1265833](https://www.v2ex.com/t/1265833)、[t/1213953](https://www.v2ex.com/t/1213953)、[t/1211712](https://www.v2ex.com/t/1211712)；[得物技术·Claude Code Harness 工程](https://cloud.tencent.com/developer/article/2671726)；[腾讯云：Claude 终于有记忆了，第一批用户的反应是怎么关掉它](https://cloud.tencent.com/developer/news/3624754)；[知乎：105k 星的 claude-mem，默认上传 30 天提示词](https://zhuanlan.zhihu.com/p/2099611418744053804)
