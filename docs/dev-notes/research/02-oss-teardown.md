# 开源 Agent 记忆项目架构拆解（2025–2026）

> 调研日期：2026-12-19。来源为各项目 GitHub 仓库、README、issues 与官方文档（URL 见文末）。事实与数字均为当日页面所载；star 数随页面读取，标注“约”。

## 1. 文件式 / 本地优先

### 1.1 Basic Memory
- **真相源**：磁盘上的纯 Markdown（frontmatter + 正文），每个文件一个 Entity，含 Observations 与 wikilink 关系；SQLite 只是本地索引（FTS + FastEmbed 向量），可 `reindex` 重建；可选 Postgres/Milvus。Cloud 模式文件放 S3。
- **读写与检索**：MCP 工具约 18 个（`bm_write/read/edit/search/context/schema_*` 等），加 `bm_context` 图查询；同步器带 file watcher，且索引器会回写 `permalink:` frontmatter。
- **并发**：官方要求“一个 vault 只留一个写者”，其余客户端用 `BASIC_MEMORY_READ_ONLY=true` + `BASIC_MEMORY_INDEX_CHANGES=false`；只读模式不约束索引器。无多写者冲突方案，本地跨设备靠 Git/Syncthing。
- **issue 真实抱怨**：watcher 静默死亡/多进程 N 个 watcher 互相竞争（#580、#758）、`reset --reindex` 后僵尸进程持旧 SQLite inode（#765）、`write_note` 索引未完成即返回（#763）、sqlite-vec 加载失败后静默跳过 embedding（#578）、permalink 缺 workspace 维度导致十余个路由 bug（#782–#834）、工具面膨胀（约 25 个）。
- **许可/活跃**：AGPL-3.0；2026-12-19 仍有提交；云端订阅 $19–249/月。

### 1.2 claude-mem
- **真相源**：`~/.claude-mem/claude-mem.db`（SQLite，FTS5 + 本地 embedding 混合检索），不是项目目录内文件，不可随仓库迁移；另有可选 Cloud Sync（cmem.ai，$12/月）。
- **读写与检索**：9 个 Claude Code hook（SessionStart/UserPromptSubmit/PostToolUse/SubagentStop 等）→ 本地 Bun worker（HTTP）→ 第二 Agent（observer）把工具调用压成 observations，会话末生成 summary；MCP 只有 3 个核心搜索工具 `search/timeline/get_observations`，渐进式披露（索引 50–100 token/条）。
- **并发**：单 worker 串行服务多 harness；官方未说明多写者锁；Windows 上 worker_threads 泄漏持续占用 SQLite 致 7–13 核（#7399）、空闲内存约 +140MB/h（#7121）、部分宿主无 live capture（#6499）、hook 注入促销（#6517）；历史上被审计出 API key 明文风险，并因 $CMEM 代币引发争议。
- **集成/规模**：适配 17+ Agent（Claude Code、Codex、Cursor、OpenCode 等），TypeScript，Apache-2.0；约 123.4k stars、v17.14.1（2026-12-19）。

### 1.3 ai-memory（2026 新秀）
- Rust 单二进制，MIT，约 17k stars。**真相源**：Git 仓库里的 Markdown wiki；伴随 SQLite（FTS5 + 实体 + 链接邻居）索引，向量可选，库可完全重建；默认零 LLM 调用。
- 工具刻意收窄到十几个；并发上禁止“返回后后台索引”，索引与源同事务提交，30 秒全量对账，reset/reindex 前检查兄弟进程；hook 走 sub-second HTTP POST。其设计文档直接引用 Basic Memory 的 issue 作为反模式清单。

### 1.4 官方 MCP knowledge-graph memory server
- **真相源**：单个 `memory.jsonl`（entity/relation/observation），路径由 `MEMORY_FILE_PATH` 指定，无索引；9 个工具 + 1 个 Resource。
- **并发**：每次写入持 `<file>.lock`、整图读改写、临时文件 rename 原子替换；锁 60 秒超时，崩溃锁 30 秒回收。**痛点**：#5525 10 万实体/24MB 时一次写约 0.4 秒，成本随文件线性增长；不可解析行永久残留只能手改；网络盘不支持独占创建则不安全。Node 24+，MIT→Apache-2.0 过渡。

### 1.5 其他
- **sqlite-memory-mcp**（MIT）：SQLite 即真相源（WAL、FTS5/BM25、可选 sqlite-vec），声称 10+ 会话并发不冲突；7 个微服务共 **110 个工具**，canonical 事实需操作员一次性审批，跨机靠私有 GitHub 仓库 bridge 同步。工具面与私有扩展边界是明显风险。
- **memory-bank MCP**：一堆约定好的结构化 Markdown（projectbrief/activeContext/progress 等），`initialize_memory_bank`、`update_context` 等少量工具，无索引、无语义检索，多 fork 各自演化。

## 2. 服务型 / 图 / 向量 / 框架

### 2.1 mcp-memory-service
- **真相源**：SQLite（sqlite-vec）/ Cloudflare / Hybrid（本地 5ms 读 + 后台同步）/ Milvus 四选一；带类型边（causes/fixes/contradicts）的实体图；向量 + BM25 混合检索，ONNX 本地嵌入，缺 extra 时降级 hash embedding。
- **集成**：MCP + REST + SSE + OAuth 2.0 + CLI + dashboard；工具档案 full 29 / core 12 / minimal 5；`X-Agent-ID` 给记忆打 agent 标签，SSE 广播跨 agent 变更，hook 适配 Claude Code/Codex/OpenCode。
- **并发/局限**：共享服务天然支持多 agent，但“profiles 不按项目隔离”、矛盾检测仅启发式（置信上限 0.6）、单人维护、Python 3.11+、重型依赖。Apache-2.0，v13.5.0（2026-12-18），活跃。

### 2.2 OpenMemory / Mem0
- OpenMemory MCP（2025-05）：`docker compose` 起 API + Postgres + Qdrant，MCP over SSE，工具约 5 个（add/search/list/delete memories），本地私有但需 Docker 栈。
- Mem0 2026-04 新算法：单次 LLM 调用 ADD-only（不 UPDATE/DELETE，记忆只增不减）、实体链接、语义+BM25+实体融合、时间推理；**必须依赖 LLM**，且基准高分含托管平台专有优化，开源 SDK 不可复现；Apache-2.0，约 70.7k stars，2026-12-16 仍有提交。

### 2.3 Letta（MemGPT）
- 分层记忆：可编辑 core memory blocks + archival/recall（向量检索）；自托管用 Postgres + pgvector，agent 状态与消息全入库。**重要变化**：旧 server 仓库已归档（2026-08），活跃源码迁至 `letta-ai/letta-code`，变为 npm CLI/App Server/Agent SDK 形态。许可 Apache-2.0。

### 2.4 Zep / Graphiti
- Graphiti：时序上下文图，实体 + 带有效期的边 + episode 溯源；新事实到来时旧边“失效而非删除”，支持双时间轴历史查询；混合检索（embedding + BM25 + 图遍历）。
- 后端 Neo4j / FalkorDB（含嵌入式 Lite）/ Neptune / Relate；**并发**：同 group 默认串行摄入，`ConcurrentIngestionConfig(window=4)` 为 opt-in，状态默认仅在内存/单进程，且未在 Neo4j/Neptune 测试；只有 `group_id` 分区，无用户/租户/鉴权；参考 MCP server 无认证、无 prompt-injection 防护。Apache-2.0（Zep 托管版另有 Konig 图库）。

### 2.5 Cognee
- Apache-2.0，约 34.1k stars，2026-12-19 活跃。ECL（Extract–Cognify–Load）管线把数据变成“图 + 向量”；后端含 Postgres/Neo4j/LanceDB 等；独立 `cognee-mcp` 包；有多用户/组/权限与数据集级串行锁，但本地 revision 锁是进程内锁，在途 LLM 并发上限默认关闭且仅按进程，近期推 COGX 1.0 / Open Memory Protocol。

### 2.6 LangMem / LangGraph Store
- 无 MCP；LangGraph `BaseStore` 按 namespace 存 KV + 向量索引（InMemory / AsyncPostgresStore），LangMem 提供热路径 manage/search 工具与后台记忆管理器，做 semantic/episodic/procedural 提取与 prompt 优化。强绑定 LangChain 生态，维护以修依赖为主，非独立记忆服务。

## 3. 厂商官方记忆原语

- **Anthropic**：Memory Tool（`memory_20250818`）+ Context Editing + 服务端 Compaction。Memory 完全客户端执行：模型对 `/memories` 发起 view/create/str_replace/insert/delete/rename 六命令，你的 handler 决定真实存储；官方 SDK 提供 Python/TS/C#/Java 示例与本地文件系统实现。没有索引、并发、冲突处理；路径穿越防护、大小上限、过期清理全由应用负责；`view` 超 16,000 字符截断。
- **OpenAI Agents SDK**：Sessions 只有会话级历史回放（SQLiteSession / Redis / SQLAlchemy / MongoDB / Dapr / Conversations），按 `session_id` 隔离，无跨会话长期记忆、无检索/摘要；文档明确并发注意（中断 run 期间不要开新 run；压缩包装器串行化）。
- **Google ADK / Vertex AI Memory Bank**：`MemoryService` 抽象 + 托管 Memory Bank，以 session events 为原料，但需显式 `add_session_to_memory` 触发，托管且绑定 GCP。

## 4. 对比表

| 项目 | 真相源 / 格式 | 检索方式 | 并发 / 多 Agent | 集成面 | 许可 / 活跃（2026-12） | 关键短板 |
|---|---|---|---|---|---|---|
| ContextPocket 3.9.7 | 项目内 Markdown（唯一真值）+ 可重建派生索引/图 | 预算化 pack/capsule、图查询、显式证据 | 当前单写者；审批 ChangeSet | 37/48 MCP 工具 + CLI + hook | MIT；活跃 | 无并发写、无自动捕获、无 embedding 默认 |
| Basic Memory | Markdown + SQLite 索引 | FTS + 向量 + 图 | 单写者，其余只读 | ~18 MCP 工具 + Skills | AGPL-3.0；活跃 | watcher/同步脆弱，只读不锁索引器 |
| claude-mem | `~/.claude-mem/*.db` | SQLite FTS5 + 本地向量 | 单 worker，无写者协议 | 9 hooks + 3 核心工具，17+ Agent | Apache-2.0；约 123k★ | 非项目所有、难迁移，资源泄漏 issue |
| ai-memory | Git 内 Markdown wiki + SQLite | FTS5 + 实体 + 可选向量 | 同事务索引 + 进程守护 | hooks + MCP 十几工具 | MIT；约 17k★ | 生态新，写入并发未公开验证 |
| 官方 MCP memory | 单个 JSONL | 无索引，`search_nodes` 全表 | 文件锁 + 整图重写 | 9 工具 | MIT/Apache-2.0；活跃 | 大图 O(n) 写，畸形行不可修 |
| mcp-memory-service | SQLite/Cloudflare/Hybrid/Milvus | 向量 + BM25 + 类型边图 | 共享服务 + agent 标签 + SSE | MCP/REST/SSE，29 工具 | Apache-2.0；活跃 | 单人维护，profile 不隔离项目 |
| OpenMemory/Mem0 | Postgres + Qdrant | 向量 + 图（Mem0 管线） | 服务端共享，无冲突说明 | MCP ~5 工具 + SDK | Apache-2.0；约 71k★ | 必须 LLM、Docker 重、只增不减 |
| Letta | Postgres + pgvector | core blocks + archival 向量 | 服务端多 agent | CLI/SDK/App Server | Apache-2.0；迁移中 | 旧 server 归档，平台重 |
| Graphiti/Zep | 图库（Neo4j/FalkorDB/Neptune） | 时序图 + 向量 + BM25 | 默认串行；并发摄入 opt-in | MCP 参考实现 + SDK | Apache-2.0；活跃 | 需图库、无多租户、参考 MCP 无鉴权 |
| Cognee | 图 + 向量 + SQL | 图/向量混合 | 数据集锁，进程内锁 | SDK + cognee-mcp | Apache-2.0；约 34k★ | 依赖重、并发上限仅进程 |
| LangMem/Store | BaseStore（内存/Postgres） | 向量 + KV | 依赖存储后端 | LangGraph 工具 | MIT；低维护 | 强绑定 LangChain，无 MCP |
| Anthropic memory tool | 客户端自定义（通常文件） | 模型按需 view | 无 | API 工具 + 4 SDK | 官方文档/示例 | 无检索/并发/审批，全靠应用 |
| OpenAI Sessions | SQLite/Redis/PG 等 | 按 session 回放 | 同 session 串行 | Agents SDK | MIT | 无长期记忆与跨会话召回 |

## 5. ContextPocket 的差异点与短板

**真正差异**：不是“记得多”，而是“记得可审计”。(1) 真相源在项目目录内、随仓库走，字节确定 + 派生缓存可重建，比 claude-mem/Letta/Mem0 的私有库可迁移；(2) 写入要显式审批并生成 ChangeSet，竞品几乎都是 Agent 直接写；(3) 证据图、不变量检查、反事实 Overlay、`why-not`、双时间轴与信任域，把“事实 / 推断 / 提案”分开，这是 Basic Memory、ai-memory 都没有的；(4) 有预算、列明省略项的 Capsule/Context Contract，比“top-k RAG”更接近“上下文窗口解放”。

**短板**：(1) 并发仅单写者，无锁/租约/事件追加/合并协议，多子智能体同时 `log append` 会互相覆盖或需串行；(2) 无自动捕获 sidecar，依赖 hook 与 Agent 自觉调用，claude-mem 的零摩擦体验领先；(3) 无内置 embedding，语义检索依赖外部 provider，冷启动弱于 Basic Memory/ai-memory；(4) 工具面 37/48 偏重，缺少 claude-mem 式“3 个工具 + 渐进披露”的轻入口；(5) 无公开发布到 npm、无一键安装、无 LoCoMo/LongMemEval 类公开基准、无团队同步；(6) 规模证据只到 1k/10k 图夹具，未证明万级记忆的写延迟。

## 6. 竞品在三个方向上的空白

1. **子智能体并发**：几乎所有项目是“单写者 + 全局锁/单 worker”。MCP memory 整图锁、Basic Memory 明确只允许一个写者、Graphiti 并发摄入仅 opt-in 且状态在内存、Cognee 锁限于进程、claude-mem 单 worker 且已暴露线程泄漏。**没人提供**：子智能体身份与作用域租约、追加式事件账本、确定性冲突合并与可回放审计。
2. **上下文窗口解放**：主流仍是 SessionStart 注入摘要（claude-mem）或 RAG top-k（Mem0/Graphiti）；Anthropic 把“记什么”交给模型自行决定；没有项目提供“硬约束永不裁剪 + 逐项省略清单 + 可验证契约”的确定性上下文包。
3. **跨模型协作**：claude-mem 覆盖多宿主但数据在用户目录；Mem0/Letta/Google 绑定自家服务；Anthropic memory tool 无格式标准。**空白**是：模型中立、随仓库迁移、带来源锚点与审批痕迹的开放交接格式（类似“记忆的 Markdown + 可验证 envelope”）。

## 7. 最值得对标的 3 个对象

1. **Basic Memory**：理念最接近（Markdown 真值 + 派生索引 + MCP），它的 issue 就是 ContextPocket 的避坑清单；应对标其文件布局、`doctor/reindex` 自愈体验与只读客户端模式，同时用 MIT 与“写入需审批”做差异。
2. **claude-mem**：分发与集成标杆（hooks 自动捕获、observer 压缩、渐进披露、17+ Agent、123k★）；ContextPocket 必须补上“WorkBuddy/Claude Code 零摩擦捕获 + 轻量读取入口”，否则再好也无人用。
3. **mcp-memory-service**：共享服务与 Hai 的参照（REST + MCP + SSE、`X-Agent-ID`、工具档案、矛盾检测、多后端）；它的“服务化多 agent 共享”正是 ContextPocket 从单写者走向并发读写的下一站，但要避免其单人维护与重型依赖。
- 候补：**ai-memory**（MIT、Rust、Git 内 Markdown + SQLite，增长快），是文件式赛道最直接的新对手。

## 来源

- Basic Memory：https://github.com/basicmachines-co/basic-memory ；issues：https://github.com/basicmachines-co/basic-memory/issues （2026-12-18/19 条目）
- claude-mem：https://github.com/thedotmack/claude-mem ；issues：https://github.com/thedotmack/claude-mem/issues （#7399、#7121、#6517、#6499）
- 官方 MCP memory server：https://github.com/modelcontextprotocol/servers/tree/main/src/memory （issue #5525、#5485）
- mcp-memory-service：https://github.com/doobidoo/mcp-memory-service （v13.5.0，2026-12-18）
- Mem0：https://github.com/mem0ai/mem0 （2026-12-16）；OpenMemory：https://docs.mem0.ai/openmemory/overview
- Letta：https://github.com/letta-ai/letta ；https://github.com/letta-ai/letta-code
- Graphiti：https://github.com/getzep/graphiti （LICENSE 为 Apache-2.0）
- Cognee：https://github.com/topoteretes/cognee （2026-12-19）
- LangMem：https://github.com/langchain-ai/langmem
- Anthropic Memory Tool：https://docs.claude.com/en/docs/agents-and-tools/tool-use/memory-tool
- OpenAI Agents SDK Sessions：https://openai.github.io/openai-agents-python/sessions/
- Google ADK / Memory Bank：https://docs.cloud.google.cn/gemini/platform/troubleshooting/memory-bank
- ai-memory 设计溯源：https://blog.csdn.net/gitblog_00756/article/details/154047062 （2026-09-16）
- sqlite-memory-mcp：https://github.com/RMANOV/sqlite-memory-mcp
- Memoria：https://baike.baidu.com/item/Memoria/69020880 （2026-03-20 开源）
- memory-bank MCP：https://www.mcpworld.com/zh/detail/317992785dc473a8d31b6436dcb16474
