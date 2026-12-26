# ContextPocket 文档入口

> 现状：现行文档已按**读者任务**原地重写（4.0-v1），中文为主；重写过的页面另有英文版 `<同名>.en.md`。
> 历史与冻结材料（`PLAN-*`、`ROADMAP-2.0`、`DECISIONS-3.8`、`PROFILE-3.8*`、`BENCH*`、`docs/contracts/`、`docs/dev-notes/`）保持原样，代码注释按章节号引用它们。
> 想先了解产品与命令，看根目录 [README.md](../README.md)（中文 [README.zh-CN.md](../README.zh-CN.md)）。

## 1. 按你要做的事进

| 你要做的事 | 从这里进 |
|---|---|
| 30 分钟内跑通并看懂输出 | [快速开始](QUICKSTART.md) · [Quick start](QUICKSTART.en.md) |
| 搞懂名词与心智模型 | [核心概念与术语](CONCEPTS.md) · [Core concepts](CONCEPTS.en.md) |
| 改代码前看结构 | [架构](ARCHITECTURE.md) · [Architecture](ARCHITECTURE.en.md) |
| 读写口袋文件 / 做第三方实现 | [口袋格式 v2](format-spec.md) · [Pocket format v2](format-spec.en.md) |
| 查命令与工具 | [CLI 与 MCP 参考](CLI-AND-MCP.md) · [CLI and MCP](CLI-AND-MCP.en.md) |
| 选版本、装插件 | [版本边界](EDITION-BOUNDARIES.md) · [Edition boundaries](EDITION-BOUNDARIES.en.md) |
| 理解 4.0 新增能力 | [上下文供给层](CONTEXT-FABRIC.md) · [Context fabric](CONTEXT-FABRIC.en.md) |
| 编译上下文 / 跨会话续接 | [上下文运行时](CONTEXT-RUNTIME.md) |
| 多智能体协作、读一致性、冲突与守恒 | [智能体协议](AGENT-PROTOCOL.md) |
| 关联图、规范化、验证、块级派生 | [规范化](CANONICALIZATION.md) · [图模式](GRAPH-SCHEMAS.md) · [图验证](GRAPH-VERIFICATION.md) · [块级派生](DERIVE-BLOCKS.md) · [不变量](INVARIANTS.md) |
| 代码级证据与证明包的契约字段 | [契约目录](contracts/) |
| 密钥、角色、隐私与信任阶梯 | [上下文供给层](CONTEXT-FABRIC.md) §2 · [安全策略](../SECURITY.md) |
| 升级与回滚 | [兼容性](COMPATIBILITY.md) · [迁移指南](MIGRATION.md) |
| 常见疑问 | [FAQ](FAQ.md) |
| 实测数据与后续规划 | [BENCH-4.0](BENCH-4.0.md) · [BENCH-3.9](BENCH-3.9.md) · [BENCH](BENCH.md) · [路线图](ROADMAP.md) |
| WorkBuddy 插件 | [插件 README](../integrations/workbuddy/README.md) |
| 接手别人的项目 | [接手剧本](handoff-scenario.md) |

建议阅读路径：

```mermaid
flowchart LR
  A[快速开始] --> B[核心概念]
  B --> C{你要做什么}
  C -->|日常使用| D[CLI 与 MCP]
  C -->|改代码| E[架构]
  C -->|多智能体| F[智能体协议]
  C -->|升级| G[兼容与迁移]
  E --> H[口袋格式 v2]
  E --> I[规范化 / 图模式 / 图验证]
  F --> J[上下文供给层]
  D --> K[FAQ]
```

## 2. 现行规范与说明

| 文档 | 回答什么问题 |
|---|---|
| [QUICKSTART.md](QUICKSTART.md) | 前置条件、建口袋、记一轮、状态与健康、编上下文、接 MCP、第一次多智能体、排错速查 |
| [CONCEPTS.md](CONCEPTS.md) | 六个必须分清的概念、术语表、五条全局规则、常见误解 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 四层结构、数据流、模块地图与同步规则、落盘布局、图模型摘要、存储与验证、运行时边界、改代码前检查清单 |
| [format-spec.md](format-spec.md) | 口袋格式 v2：T-block 编号硬规则、WHEN 五种形状、SESSION 重建、CP-EVENT 稳定身份、Attachments、知识层、policy.md、兼容性、一致性校验 |
| [CLI-AND-MCP.md](CLI-AND-MCP.md) | 能力面、Quan 41 命令全表与 41 工具、Yuan 15 ↔ 55、Xi 11、通用约定与常见拒绝码 |
| [EDITION-BOUNDARIES.md](EDITION-BOUNDARIES.md) | 三版本定位、依赖方向、硬规则、Xi 同步清单与红线、Yuan 委派、打包基线、门禁命令、新增共享文件步骤 |
| [CONTEXT-FABRIC.md](CONTEXT-FABRIC.md) | 4.0 五个平面、信任脊与默认签名、`ledger-bundle/v1` 六段账本离线验证、Hai 地基、WorkBuddy 独立版本、诚实边界 |
| [CANONICALIZATION.md](CANONICALIZATION.md) | 规范化字节规则、节点 / 边字段与缺省值、CAS 键、叶哈希、Merkle 根与黄金向量 |
| [GRAPH-SCHEMAS.md](GRAPH-SCHEMAS.md) | 工作区图 v6 规范层 / 注记层口径、legacy → v5 逐条映射、派生边与测试清单 |
| [GRAPH-VERIFICATION.md](GRAPH-VERIFICATION.md) | 图缓存三级验证、读 / 写路径保证、`graphRoot` 覆盖范围、`graph verify --deep` 接法 |
| [DERIVE-BLOCKS.md](DERIVE-BLOCKS.md) | 块级派生契约与 `deps/v2` 实现约定 |
| [INVARIANTS.md](INVARIANTS.md) | 一阶不变量清单与有界模型检验口径 |
| [CONTEXT-RUNTIME.md](CONTEXT-RUNTIME.md) | 上下文编译、证据快照、Context Contract（GO/ASK/STOP）、回执与校验、语义检索 provider 契约 |
| [AGENT-PROTOCOL.md](AGENT-PROTOCOL.md) | 多智能体六阶段协议、cap / lease / 分片 / 合并、读一致性、留言与会商边界 |
| [COMPATIBILITY.md](COMPATIBILITY.md) | 版本兼容矩阵、Yuan 15 命令 ↔ 55 MCP 工具映射 |
| [MIGRATION.md](MIGRATION.md) | 版本体系、数据格式兼容性与迁移步骤 |
| [FAQ.md](FAQ.md) | 深入边缘问题 |
| [handoff-scenario.md](handoff-scenario.md) | 跨对话 / 跨 Agent 记忆的可复现接手剧本（场景说明，非 benchmark） |

## 3. 路线、决策与测量

| 文档 | 回答什么问题 |
|---|---|
| [ROADMAP.md](ROADMAP.md) | 三版本定位、性能与测试门禁、后续规划；部分早期章节为计划语气，现状以代码与 GRAPH-SCHEMAS 为准 |
| [PLAN-4.0.md](PLAN-4.0.md) | 4.0 施工规划与里程碑 |
| [PLAN-3.9.md](PLAN-3.9.md) | 3.9 施工版：Xi Fast Lane、精准图检索、Context Capsule、记忆沉淀、文件关系与 Yuan 全功能继承 |
| [PLAN-3.10.md](PLAN-3.10.md) | 原 3.10 施工版（已并入 3.9.7）：记忆生命周期、证据传播、反事实任务推演、任务结果反馈、不变量与可解释性 |
| [PLAN-3.8-FOLLOWUP.md](PLAN-3.8-FOLLOWUP.md) | 3.8 后续 A / B / C 档规划与落地状态 |
| [DECISIONS-3.8.md](DECISIONS-3.8.md) | 3.8 待拍板事项、实测核对、决策与代价 |
| [BENCH-4.0.md](BENCH-4.0.md) | 4.0 M6 多智能体 dogfood 实测：耗时、帧与切片大小、并行 merge 竞态、冲突与审批、越界拒绝码、离线验证及 Hai 4.1 启动条件评估 |
| [BENCH-3.9.md](BENCH-3.9.md) | 3.9 基准与真实验证：Xi Fast Lane、RetrievalBench、Capsule 夹具、脱敏真实项目、回滚表、硬门禁 vs 未达标项 |
| [BENCH.md](BENCH.md) | 图存储基准（1k / 10k 夹具） |

## 4. 历史过程记录（不代表现状）

| 文档 | 说明 |
|---|---|
| [PROFILE-3.8.md](PROFILE-3.8.md) | 热查询五段剖析与增量失效面的只读诊断 |
| [PROFILE-3.8-BLOCK-LOCALITY.md](PROFILE-3.8-BLOCK-LOCALITY.md) | 真实 derive 路径上的块局部性与字节稳定性诊断 |
| [WORKSPACE-GRAPH-DUALRUN.md](WORKSPACE-GRAPH-DUALRUN.md) | 工作区图收编前的双跑差异报告（提案时状态，部分结论已被 GRAPH-SCHEMAS 与 `scripts/dualrun-workspace.js` 取代） |
| [ROADMAP-2.0.md](ROADMAP-2.0.md) | 2.0 / 2.0 Lite 早期路线图，已被 ROADMAP.md 吸收 |
| [dev-notes/](dev-notes/) | 各轮交接提示词、收口 memo 与研究记录，是给下一个 AI 的任务书，不是产品文档 |
| [contracts/](contracts/) | 冻结契约（35 份），是实现与测试的地基，不重写 |

## 5. 事实源优先级

1. **代码常量与测试**（`shared/`、`lib/`、`lang/lib/`、`lite/lib/`、`tests/`）
2. **契约文档**（`docs/contracts/`）与现行规范（`CANONICALIZATION.md` / `GRAPH-SCHEMAS.md` / `GRAPH-VERIFICATION.md` / `DERIVE-BLOCKS.md`）
3. **本文 §2 列出的现行文档**
4. **路线、决策与历史过程文档**（引用时注意版本时间点）

实现细节只以代码为准的地方，文档直接标注，不做推测性描述。

## 6. 版本与维护

- 包版本：`package.json` / `edition.json` 锁 `4.0-v1`，展示版本 `4.0-xi-v1` / `4.0-quan-v1` / `4.0-yuan-v1`；插件包独立 `4.0-yuan-wb-v1`。
- 数据格式版本与包版本互不相干：口袋 `readme.md` 的 `format:` 仍是 `v2`，抬包版本不等于抬数据格式版本。
- 每次改代码后请同步对应文档；若实现与文档冲突，以代码为准并修文档。
- 待人工补充项在各篇末尾以 `> 待补：` 标出，不留空白。
