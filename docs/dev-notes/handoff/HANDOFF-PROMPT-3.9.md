# 交接任务：ContextPocket 3.9 开工

> 用途：把本文件整段交给接手 3.9 的 AI。它应先用 §0 只做核对并汇报，等我确认后才进入 M0。
> 基线时间：2026-12-12。文中任何数字引用前必须复跑，估算不许当实测。
> 规划依据：`docs/PLAN-3.9.md`（施工版）。本文件只给纪律、顺序和门禁，不替代规划正文。

你是接手 ContextPocket 3.9 的工程负责人。3.9 的主题是**精准记忆供给与可信关联**：

> 同一份可信记忆，能否快速精准命中节点与关联内容，并用更少读取、更少 Token、更明确的关系，稳定地帮助 Agent 完成任务。

这一轮**先不要写代码**，先完成 §0 的核对并汇报。确认后再按 §6 的里程碑一个一个做。

## 0. 你这一轮只做这一件事

只读核对，不改任何文件，回复我 5 条：

1. 3.8 的实际发布状态：`git log -1`、`git tag --list '3.8*'`、`git status --short` 的结论；3.8 是否已 commit / tag / 发布 GitHub Release。
2. 三套测试当前的通过情况（命令见 §5），失败项原样列出，不许概括成“基本通过”。
3. 当前版本常量是否一致：根 / `lang` 的 `package.json` 与 `edition.json`、`lite/package.json`、三份 `lib/version.js` 是否都是 `3.8`。
4. 图契约实况：`node-graph/v4`、`canonicalization/v2`、`workspace-graph/v5`、`graph-store/v1` 是否仍与 `docs/GRAPH-SCHEMAS.md` / `docs/ARCHITECTURE.md` 一致。
5. 你对 M0 的第一个可交付物是什么，以及需要我先拍板的事（见 §9）。

**Gate 0（必须先回答，不许自己替我决定）**：3.8 尚未 commit / tag / Release 时，3.9 的基线是不可复现的工作树。你要明确告诉我你建议走哪条：

- **A**：先由维护者完成 3.8 发布闭环（commit / tag / Release / 远程 CI），3.9 从干净的 3.8 基线开工；
- **B**：在未发布的 3.8 工作树上直接开 3.9，接受“3.9 改动与 3.8 未提交改动混在同一棵树”的风险。

选 B 必须写清回滚方式和如何区分两版改动。**没有得到我的明确答复前，不进入 M0。**

## 1. 先读这些（按顺序，读完再动）

- `docs/PLAN-3.9.md`：3.9 施工版全文，尤其 §0 版本边界、§5.2 Precision Graph Retrieval、§8.1 Quan 全功能继承、§10 实施顺序、§11 P0/P1/P2、§12 停止条件、§13 完成定义。
- `docs/PLAN-3.10.md` §0：确认 3.10 不会替 3.9 补功能。
- `docs/ROADMAP.md`：§3 不变量、§5.1 代码预算、§5.2 删除规则、§5.3 兼容矩阵、§7–§8 原始设计、§16 停止条件。
- `docs/ARCHITECTURE.md` §5–§8：`node-graph/v4`、`graph-store/v1` 七个文件、三级验证、`workspace-graph/v5` 两层结构。
- `docs/GRAPH-SCHEMAS.md`、`docs/CANONICALIZATION.md`、`docs/GRAPH-VERIFICATION.md`、`docs/DERIVE-BLOCKS.md`。
- `docs/format-spec.md`、`docs/CONTEXT-RUNTIME.md`：口袋 `format: v2` 与写入约束。
- 代码侧先看：`shared/graph-store.js`、`shared/node-graph.js`、`lite/lib/writer.js`、`lite/lib/parser.js`、`lite/lib/query.js`、`lang/lib/workspace-graph.js`。
- `docs/dev-notes/handoff/HANDOFF-PROMPT-3.8-CLOSEOUT.md`：上一轮的收口口径与踩过的坑。

文档与代码冲突时，**以代码常量和测试为准**，然后停下来报告，不要按文档猜实现。

## 2. 仓库与环境

- 根目录：`C:\Users\13401\Desktop\项目\ContextPocket-git`
- 四个面：Quan = 仓库根；Xi = `lite/`；Yuan = `lang/`；Hai = `hai/`（骨架，本轮不动）
- Windows + PowerShell 7.x。跑真实 derive / git 前先：
  `$env:Path = "C:\Program Files\Git\cmd;" + $env:Path`
- Bash 在这台机器不可用，一律用 PowerShell 语法。
- 工作树里可能已有未提交改动。**禁止** `git reset`、`git checkout -- .`、`git stash`、`git clean`；不要靠 `git status` 的 M/?? 判断新旧。

## 3. 已经完成，不要重开

3.8 的内容开发已收口（发布动作另说）：

- Quan 图内核：`node-graph/v4` + `canonicalization/v2`；`graph-store/v1` 的 `strings / nodes / edges / adjacency / leaves / deps / manifest` 七件套；Merkle、三级验证、receipt v2、`deps/v2` 块级增量。
- Yuan 工作区图收编为 `workspace-graph/v5`（规范层 + 注记层，2026-12-10 切换）。
- Xi：五个核心 Markdown、零派生写盘、`--json` 字节稳定、差分对照真值。
- 命令面：Xi 11 命令 / 11 工具；Quan 37 / 37；Yuan 12 命令组 / 48 工具。
- 三份 SKILL.md、`tests/shared.js`、`tests/lang.js`、`lite/tests/core.js` 的版本断言已锁 `3.8`。

这些能力的**现状**不要在 3.9 里重写；3.9 只在它们之上增加能力，并按 §7 删除规则合并重复路径。

## 4. 3.9 范围

以 `docs/PLAN-3.9.md` §11 的 P0 为发布范围，摘要如下（细节回查规划，不要凭本摘要实现）：

1. **Xi Fast Lane**：Append / Tail / Exact / Streaming 四类快路径，全量参考路径差分，11 命令 / 11 工具与零派生写盘不变。
2. **Quan Precision Graph Retrieval**：`graph-retrieval/v1` 定位层、`strict / pinned` 新鲜度、页级校验、邻接范围展开、`--no-index` 全量对照。
3. **Query IR 与八查询**：六阶段、白名单、预算与计划计数；命名查询作为 Capsule 取证组件。
4. **Context Capsule**：硬约束 / 直接证据 / 决策 / 测试与文件 / 冲突 / 缺口，含入选原因、成本与 omissions；`STALE_CAPSULE`。
5. **Distill Candidate**：只生成有来源候选，走 ChangeSet 审批写回，不自动创建知识层、不删原始日志。
6. **文件关系契约**：`documents / tests / configures / generated-from / depends-on / affects / owns` 与 `explicit / structural / lexical / semantic` basis；`tests` 不等于通过。
7. **Yuan = Quan 全功能超集**：先通过单口袋契约重跑与 capability 清单 100% 覆盖，再加 `workspace-retrieval/v1` 路由、`knowledge/relations.md` 真相源、稳定端点、Pin Policy、禁止自动重绑。
8. **基准**：RetrievalBench / MemoryBench / RelationBench / TaskBench，含 100k 节点 / 1M 边压力夹具与至少一个脱敏真实项目。

## 5. 门禁命令（每次汇报都要贴真实输出摘要）

```powershell
$env:Path = "C:\Program Files\Git\cmd;" + $env:Path
cd C:\Users\13401\Desktop\项目\ContextPocket-git

npm run lint
node tests/run.js            # 主套件（含 lang.js / lite.js 套件块）
node tests/run.js lang       # Yuan 相关套件
node lite/tests/run.js       # Xi 全套（core / zero-write / metrics / compat）
node scripts/dualrun-workspace.js --strict
npm run verify-format
npm run smoke
```

引用“XX 个文件 / XX 条通过 / XX kB”时必须来自本次输出，并写清命令、Node 版本、Windows 还是 Linux。单次最快值不算性能结论，用 p50 / p95。

## 6. 执行顺序（一次只做一个里程碑）

每个里程碑结束：更新任务清单、贴门禁输出、写清未达标项，**停下來等我确认**再进下一个。不要连续跨里程碑。

### M0 基线与契约冻结（只写夹具、黄金样本、契约，不改行为）

- 固化 3.8 对照数据；建 100 / 1k / 10k / 100k 节点夹具。
- 写 Source Anchor、Capsule、Relation Source / Ledger 的黄金样本。
- 写 `graph-retrieval/v1` 的定位页、偏移、碰撞、邻接展开与全扫描对照黄金向量。
- 导出 Quan capability 清单，建立 Yuan 单口袋对照基线。
- 确认 CLI / MCP 兼容面；先有基准，再写优化。
- 退出条件：夹具与黄金样本可复跑；生产路径行为零变化。

### M1 Xi Fast Lane

- Append Fast Path：有界尾部检查 + 一次追加；结构不确定退回完整校验。
- Tail Read / Exact Read / Streaming Read；`scannedBytes`、`totalBytes`、`complete`、`truncated` 可审计。
- 边界用例：空文件、单块、跨日、归档、重复编号、fix、CRLF、BOM、大字段、UTF-8 截断。
- 退出条件：快路径与全量参考路径结果一致；零写盘；11 / 11 不变；`node lite/tests/run.js` 全绿。

### M2 Quan 快速检索、查询底座与只读 Capsule

- `graph-retrieval/v1`：`manifest / locator / filters / source-map`，邻接复用基础 `adjacency.bin`。
- 精确定位 → 来源验证 → 邻接范围 → 按需 materialize；`AMBIGUOUS_NODE`、`STALE_RETRIEVAL_INDEX`、`RETRIEVAL_INDEX_CORRUPT`、`STALE_SOURCE`、`STALE_SNAPSHOT`。
- Query IR 六阶段、八查询、预算与计划计数统一走同一执行器。
- 100k / 1M 压力夹具；损坏 / 过期索引回退；与全量参考路径业务载荷差分。
- 退出条件：业务载荷（`nodes / edges / relatedContent / complete / omissions` 与稳定游标）与全扫描一致；错误节点、错误来源为 0；`retrievalBytes` 不随无关图规模线性增长；旧 `pack` 不变。

### M3 沉淀候选与文件关系

- Distill Candidate 预览 / 审批 / 回滚；复用 ChangeSet。
- 文件关系类型、basis 与最低依据；`tests` 声明不等于通过。
- 退出条件：未批准候选不落盘；知识层默认不创建；审批路径有测试。

### M4 Yuan 全功能接入与 Relation Ledger

- 先让 Yuan 单口袋通过 Quan 全部契约与 capability 清单，**再**加工作区能力。
- `workspace-retrieval/v1`：稳定节点键路由、只加载命中口袋、显式关系扇出、`perPocket` 与总 omissions、快照隔离。
- `knowledge/relations.md` 真相源；`.contextpocket/relation-ledger.json` 可删重建；稳定端点；Pin Policy；`proposed / confirmed / stale / retracted`；**禁止 stale 后自动重绑**。
- 12 命令组 / 48 工具映射测试随新 action 更新，不新增 MCP 工具名。
- 退出条件：Quan 覆盖 100%、单口袋契约差异 0、自动重绑 0、跨口袋不传播证据强度。

### M5 真实验证与收口

- 至少一个脱敏真实项目跑通；文档、迁移、回滚说明齐全。
- 只发布实测结论；未达标项如实保留，不写进 README 当卖点。
- 退出条件：`docs/PLAN-3.9.md` §13 十条全部满足。

## 7. 红线（违反即停）

- Markdown 是唯一内容真相；mtime 不是事实时间；同快照必须确定性。
- 零新增运行时依赖；不引入常驻服务、图数据库、向量数据库。
- 口袋 `format: v2` 不变；不要求迁移现有 Markdown。
- Xi 不新增命令 / 工具，不写派生缓存，不变成第二个 Quan。
- 相似度、文本重合、目录相邻都不能自动成为事实或自动重绑。
- 跨口袋不传播证据强度；弱证据不支撑 GO；推导值不反写事实、不参与契约判定。
- 模型只能提议，不能自行改记忆；所有写回走显式审批。
- 效率不能以隐藏证据、降低正确率或放宽门禁换取。
- 未经我明确批准，不 commit / push / tag / Release，不发 npm。
- 代码预算按 `docs/ROADMAP.md` §5.1：3.9 为 Xi +200、Quan（含 `shared/`）+2,000、Yuan 独有 +900，测试与夹具不少于新增代码 30%。超了砍功能，不放宽版本。

## 8. 每次汇报的固定格式

```text
1. 本轮只做了什么（一句话）
2. 改了哪些文件（路径 + 为什么）
3. 跑过什么命令、真实结果（贴关键行）
4. 没做 / 已知风险 / 未达标项
5. 下一步建议 + 需要我批准什么
```

不要用“已完成”“基本没问题”“性能大幅提升”这类无证据结论。有数字就给命令与口径，没实测就说没实测。

## 9. 需要我拍板的事（先问，不要猜）

1. **Gate 0**：3.8 先发布再开 3.9（A），还是在未发布工作树上开工（B）。
2. M0 的 100k 节点 / 1M 边夹具：先用合成数据，还是要我先提供一个脱敏真实项目。
3. `graph-retrieval/v1` 与 `workspace-retrieval/v1` 的草案 schema 是否按规划直接冻结，还是 M0 先出两份备选让我选。
4. 3.9 期间是否允许动 `hai/`（默认：不动）。
5. Token 降幅 30% 的实验目标，是否仍按“只在基准实测后写进文档”处理（默认：是）。

除以上五条，其余实现细节按 `docs/PLAN-3.9.md` 自行推进，遇到规划没写清的地方先问我，不要自己扩范围。
