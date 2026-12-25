# ContextPocket 文档入口

> 新读者 30 秒导航：想了解产品与命令看根目录 [README.md](../README.md)（中文 [README.zh-CN.md](../README.zh-CN.md)）；
> 想理解**结构框架**（图里有什么、图怎么来、存在哪、怎么证明、三个版本怎么共用内核）看
> [ARCHITECTURE.md](ARCHITECTURE.md)。

本目录文档分三类：**现行规范**（描述当前实现）、**路线与决策**（计划、门禁、为什么这么做）、
**历史过程记录**（诊断、双跑、交接提示词，引用时注意时间点）。

## 1. 现行规范与说明

| 文档 | 回答什么问题 |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | 整套结构：四层结构、模块地图、node-graph/v5 模型、规范化与 Merkle 证明、分段存储与三级验证、工作区图 v6、上下文编译、三版本共用内核、不变量与边界 |
| [format-spec.md](format-spec.md) | 口袋文件格式 v2：T-block 编号硬规则、WHEN 五种形状、SESSION 重建、CP-EVENT 稳定身份、Attachments、知识层、兼容性 |
| [CANONICALIZATION.md](CANONICALIZATION.md) | 规范化字节规则、节点 / 边字段与缺省值、CAS 键、叶哈希、Merkle 根与黄金向量 |
| [GRAPH-SCHEMAS.md](GRAPH-SCHEMAS.md) | 工作区图 v6 规范层 / 注记层口径、legacy → v5 逐条映射、派生边与测试清单 |
| [GRAPH-VERIFICATION.md](GRAPH-VERIFICATION.md) | 图缓存三级验证、读 / 写路径保证、`graphRoot` 覆盖范围、`graph verify --deep` 接法 |
| [CONTEXT-RUNTIME.md](CONTEXT-RUNTIME.md) | 上下文编译、证据快照、Context Contract（GO/ASK/STOP）、回执与校验、语义检索 provider 契约 |
| [CONTEXT-FABRIC.md](CONTEXT-FABRIC.md) | 4.0 Proof-Carrying Context Fabric 发布说明：五个平面、默认签名、`ledger-bundle/v1` 六段账本离线验证、Hai 地基、`4.0-yuan-wb` 拆分与诚实边界 |
| [BENCH-4.0.md](BENCH-4.0.md) | 4.0 M6 多智能体 dogfood 实测：耗时、帧与切片大小、并行 merge 竞态、冲突与审批、越界拒绝码、离线验证及 Hai 4.1 启动条件评估 |
| [COMPATIBILITY.md](COMPATIBILITY.md) | 版本兼容矩阵、Yuan 15 命令 ↔ 55 MCP 工具映射 |
| [MIGRATION.md](MIGRATION.md) | 版本体系、数据格式兼容性与迁移步骤 |
| [FAQ.md](FAQ.md) | 深入边缘问题 FAQ |
| [handoff-scenario.md](handoff-scenario.md) | 跨对话 / 跨 Agent 记忆的可复现接手剧本（场景说明，非 benchmark） |

## 2. 路线、决策与测量

| 文档 | 回答什么问题 |
|---|---|
| [ROADMAP.md](ROADMAP.md) | 三版本定位、3.8 七条目标（§6.1）、性能与测试门禁（§13）、3.9+ 规划；部分早期章节为计划语气，现状以代码与 GRAPH-SCHEMAS 为准 |
| [DECISIONS-3.8.md](DECISIONS-3.8.md) | 3.8 待拍板事项、实测核对、决策与代价；§16 为 receipt v2 接主线，§17 为工作区图切 v5 |
| [BENCH.md](BENCH.md) | 图存储基准（1k / 10k 夹具，v4 重跑） |
| [BENCH-3.9.md](BENCH-3.9.md) | 3.9 基准与真实验证：Xi Fast Lane、Quan RetrievalBench（含 100k / 1M）、Capsule 夹具、脱敏真实项目、回滚表、硬门禁 vs 未达标项 |
| [DERIVE-BLOCKS.md](DERIVE-BLOCKS.md) | 块级派生契约与 `deps/v2` 实现约定 |
| [PLAN-3.8-FOLLOWUP.md](PLAN-3.8-FOLLOWUP.md) | 3.8 后续 A / B / C 档规划与落地状态 |
| [PLAN-3.9.md](PLAN-3.9.md) | 3.9 施工版：Xi Fast Lane、Quan / Yuan 快速精准图检索、Context Capsule、记忆沉淀、文件关系与 Yuan 全功能继承 / Relation Ledger；3.9.7 已并入原 3.10 规划 |
| [PLAN-3.10.md](PLAN-3.10.md) | 原 3.10 施工版（已并入 3.9.7）：记忆生命周期、证据传播、反事实任务推演、任务结果反馈、不变量与可解释性 |

## 3. 历史过程记录（不代表现状）

| 文档 | 说明 |
|---|---|
| [PROFILE-3.8.md](PROFILE-3.8.md) | 热查询五段剖析与增量失效面的只读诊断 |
| [PROFILE-3.8-BLOCK-LOCALITY.md](PROFILE-3.8-BLOCK-LOCALITY.md) | 真实 derive 路径上的块局部性与字节稳定性诊断 |
| [WORKSPACE-GRAPH-DUALRUN.md](WORKSPACE-GRAPH-DUALRUN.md) | 工作区图收编前的双跑差异报告（提案时状态，部分结论已被 GRAPH-SCHEMAS 与 `scripts/dualrun-workspace.js` 取代） |
| [ROADMAP-2.0.md](ROADMAP-2.0.md) | 2.0 / 2.0 Lite 早期路线图，已被 ROADMAP.md 吸收 |
| [dev-notes/changelog-archive.md](dev-notes/changelog-archive.md) | CHANGELOG 分层精简前的完整施工记录归档 |
| [dev-notes/handoff/](dev-notes/handoff/) | 各轮交接提示词与收口决策 memo，是给下一个 AI 的任务书，不是产品文档 |

## 4. 阅读顺序建议

1. 第一次接触：根目录 `README.md` → 本文 → [ARCHITECTURE.md](ARCHITECTURE.md)。
2. 要改图相关代码：[ARCHITECTURE.md](ARCHITECTURE.md) §5–§8 → [CANONICALIZATION.md](CANONICALIZATION.md) →
   [GRAPH-SCHEMAS.md](GRAPH-SCHEMAS.md) → [GRAPH-VERIFICATION.md](GRAPH-VERIFICATION.md)。
3. 要改口袋格式或写入逻辑：[format-spec.md](format-spec.md) → [CONTEXT-RUNTIME.md](CONTEXT-RUNTIME.md)。
4. 要了解版本规划与门禁：[ROADMAP.md](ROADMAP.md) §1、§6、§13；3.8 决策来由查 [DECISIONS-3.8.md](DECISIONS-3.8.md)；
   3.9 的实施范围查 [PLAN-3.9.md](PLAN-3.9.md)；原 3.10 规划已并入 3.9.7，详见 [PLAN-3.10.md](PLAN-3.10.md)。

> 事实源优先级：**代码常量与测试 > `GRAPH-SCHEMAS.md` / `CANONICALIZATION.md` / `GRAPH-VERIFICATION.md`
> 等现行规范 > `ROADMAP.md` / `DECISIONS-3.8.md` 的记录 > 历史过程文档**。
> `CHANGELOG.md` 的 3.8 段以图内核与存储为主，仍可能不全；能力清单以代码与现行规范为准。
