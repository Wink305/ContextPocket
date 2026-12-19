# ContextPocket 3.9.7 施工规划（原 3.10）：记忆演化与可解释任务推演

> 状态：已并入 3.9 系列并完成实现与验证，2026-12-19 收口（初版 2026-12-11，2026-12-12 修订；原 3.10 规划不再单独发版）。§1–§7 代码、契约文档与测试已在 3.9.7 落地；§12 真实脱敏项目任务反馈闭环与 3.9 效率复跑已完成（见 §12 验证记录）；版本号统一为 3.9.7。
> 前置：3.9 的 Source Anchor、Precision Graph Retrieval、Context Capsule、Distill Candidate、Relation Ledger 与基准体系验收完成；Yuan 已通过 Quan 全功能对齐门禁。
> 上位约束：Markdown 唯一真相、显式审批、零新增运行时依赖、弱证据不支撑 GO、推导不反写事实、跨口袋不传播证据强度。
> 原规划承接：证据传播、反事实 Overlay、重复与冲突检测、漂移检查、原 3.10.x 最小核与 `why-not` 全部保留并已并入 3.9.7。

## 0. 一句话与版本边界

3.9.7（原 3.10 规划）要解决的是：

> **项目变化以后，记忆如何有依据地演化；一个方案被采用以前，能否先看清它对任务、证据和上下文的影响。**

3.9 让记忆“供得上、供得准、供得省”；3.9.7（原 3.10 规划）让记忆“变得对、变得可解释、变得可复盘”。

| 版本 | 3.9.7（原 3.10）定位 | 明确不做 |
|---|---|---|
| Xi | 继续作为无状态、零派生写盘的对照实现 | 不加入证据强度、Claim 状态机或推演 |
| Quan | 单项目记忆生命周期、任务反馈与反事实推演 | 不自动遗忘、不自动执行测试、不反写推导值 |
| Yuan | **继承 Quan 全部能力**，并提供分信任域的工作区演化分析与方案比较 | 不削减 Quan 能力，不跨口袋传播强度，不建立全局自动治理 |

## 1. Memory Loop：从记录历史到维护记忆

完整闭环为：

```text
Capture 记录
  → Distill 沉淀候选
  → Link 关系确认
  → Compile 任务 Capsule
  → Execute 外部 Agent / 人执行任务
  → Outcome 导入可核验结果
  → Maintain 生成记忆维护提案
  → Approve 明确批准后写回 Markdown
```

ContextPocket 不把“模型说自己完成了”当作结果。反馈证据按来源分级，所有维护动作先成为提案。

### 1.1 新增版本化契约

- `memory-lifecycle/v1`
- `belief/v1`（沿用原 3.10 设计，已并入 3.9.7）
- `scenario-overlay/v1`
- `task-outcome/v1`
- `capsule-diff/v1`
- `maintenance-proposal/v1`
- `invariant-check/v1`（原 3.10.x，已并入 3.9.7）

这些是派生、交换或提案契约，不自动改变口袋 `format: v2`。任何需要写入的持久结论仍落到现有 T-block、ADR、知识 Markdown 或显式关系源。

## 2. 记忆生命周期

### 2.1 状态与置信分离

沿用现有知识层语义，不另造冲突状态：

- `Status`: `draft / active / stale / superseded / archived`；
- `Confidence`: `confirmed / inferred / disputed`；
- Claim 的 `active / refuted / retracted` 等图状态按各自 schema 处理，不强塞进 K 状态；
- `disputed` 不是生命周期状态，冲突中的记忆仍可处于 active，但必须显示争议与双方证据。

生命周期视图是派生结果；只有显式批准的维护提案才改变 Markdown 中的声明状态。

### 2.2 转移规则

| 当前 | 事件 | 建议状态 | 必要条件 |
|---|---|---|---|
| draft | 来源补齐且用户批准 | active | 合法 Sources、Updated 与审批 |
| active | 来源消失或绑定声明失效 | stale | 可定位的失效依据 |
| active | 出现相反证据 | active + disputed | 双方来源均保留 |
| active | 明确更正 / 取代 | superseded | 显式谱系，不因“较新”自动成立 |
| stale | 新证据重新确认 | active | 新确认记录与当前来源 |
| stale / active | 用户明确归档 | archived | 审批；历史仍可查 |
| archived | 用户明确恢复且来源有效 | active / stale | 重新核对，不直接假定有效 |

### 2.3 不允许的推断

- 文件 mtime 变化不等于事实失效；
- 长时间未使用不等于应该遗忘；
- 新文档出现不等于旧决策被取代；
- 文本相似不等于重复；
- 测试声明不等于测试通过；
- 某人口径强烈不等于证据强度更高；
- 关系 stale 不等于端点内容本身为假。

### 2.4 漂移检查

保留原规划三类条件并扩展来源：

1. `validTo < asOf` 而状态仍为 active；
2. 存在 `supersedes` 入边但状态未同步；
3. 证据 File 的内容哈希变化，且 Claim 此后没有新的支持；
4. Relation Ledger 中 pin 到内容或声明的关系变为 stale；
5. Source Anchor 无法在原文件定位；
6. 3.9 Capsule 曾依赖的证据现在被禁止或撤回。

输出必须区分：

- `source-missing`：来源无法找到；
- `source-changed`：来源变化，但语义影响未知；
- `relation-stale`：关系失效，不自动推断结论失效；
- `explicitly-superseded`：有明确取代；
- `time-expired`：显式有效期结束；
- `conflict-unresolved`：争议未解决。

### 2.5 生命周期验收

- 每种转移有正例、反例和来源缺失例；
- mtime-only 变化不能触发事实状态变化；
- `disputed` 不覆盖 Status；
- archived / superseded 历史仍可查、可回指；
- 无审批时口袋 Markdown 逐字节不变；
- 相同快照得到相同生命周期视图与提案顺序。

## 3. 证据传播：保留 belief/v1

### 3.1 两个输出值

- `bestPathStrength(claim)`：所有支持路径强度的最大值，路径强度取路径最弱边；
- `independentSupportCount(claim)`：除起点 Claim 与终点 Evidence 外不共享中间节点的支持路径数，上限默认 3。

强度格保持：

```text
inferred < weak < strong < verified
```

传播只沿明确允许的支持 / 反驳边进行；共享文件、同标签、文本相似、注记层关系不参与。

### 3.2 反驳真值表

| 最强支持 | 最强反驳 | 派生状态 |
|---|---|---|
| verified | 无 | verified |
| verified | < verified | verified + disputedNote |
| 任意 | ≥ 最强支持 | disputed |
| 无支持 | 有反驳 | refuted |
| 无支持 | 无反驳 | unsupported |

### 3.3 收敛与解释

- join 满足结合、交换、幂等；
- 迭代到不动点，轮数有图上界；
- 输出 `rounds / converged / capped / perRound`；
- 每条派生值带 `derived: true`、`derivedBy: belief/v1` 与 trace；
- 不写回真实图，不修改证据原值；
- 不直接参与 GO / ASK / STOP；若要影响契约，必须另立明确版本化决策，不在 3.9.7 暗中接通。

### 3.4 Yuan 分域传播

- 每个口袋独立计算；
- 跨口袋显式边只显示“存在连接”；
- 结果按口袋与信任域并列，不合并为一个全局分数；
- 将跨口袋边加入输入前后，各口袋强度结果必须不变；
- 跨口袋反驳用于提示复核，不自动改变另一个口袋的 Claim 状态。

## 4. Scenario Overlay：反事实任务推演

### 4.1 纯函数 Overlay

```text
Overlay = 基线快照 + 有序变异集
```

保留六个变异算子：

- `addNode`
- `removeNode`
- `addEdge`
- `removeEdge`
- `setField`
- `retractClaim`

`setField` 仅允许原规划白名单字段；其他字段拒绝并给稳定错误码。

### 4.2 代数约束

- `apply` 不修改 base，幂等；
- `compose` 按顺序合并，同目标冲突后者胜并记录；
- `diff(a, b)` 生成从 a 到 b 的变异集；
- 所有 Hypothesis / Impact 节点保持 `hypothetical`；
- 运行前后每个真实口袋的 `graphRoot` 不变；
- 不复制整个 Pocket，不创建临时真相副本。

### 4.3 从图差异升级为任务差异

3.9.7 新增 Capsule 投影比较：

```text
同一任务 + 基线快照 + Overlay A / B / C
  → 分别编译 Capsule
  → 比较证据、约束、遗漏、成本与缺口
  → 解释造成差异的最小关系 / 节点集合
```

`capsule-diff/v1` 至少输出：

| 字段 | 含义 |
|---|---|
| `added / removed / changed` | 上下文项目变化 |
| `constraintChanges` | 硬约束变化，禁止静默隐藏 |
| `coverageDelta` | 必需来源覆盖变化 |
| `costDelta` | 同一成本模型下的预算变化 |
| `gapDelta` | 证据缺口变化 |
| `causedBy` | 导致变化的 Overlay 算子与节点 |
| `partial` | 是否因预算只完成部分比较 |

不同成本模型的 Capsule 不直接做 Token 数字相减。

### 4.4 多方案比较

`scenario` 从单方案检查扩展为多方案并列：

- 撤回旧决策；
- 替换文件或模块；
- 确认 / 撤回一条跨口袋关系；
- 新增测试证据声明；
- 将 Claim 标记为失效；
- 比较不同实现路线。

结果只回答“在这些显式假设下会怎样”，不预测现实成功率，不自动选择最佳方案。

### 4.5 Yuan 工作区 Overlay

- 一次可对多个口袋施加变异；
- 各口袋图根分别校验不变；
- 跨口袋关系可模拟 stale / retracted，但不跨域传播强度；
- 每口袋预算、截断和缺口独立上报；
- 输出可分口袋回看，避免一个全局汇总掩盖局部损失。

## 5. Task Outcome：任务结果反馈

### 5.1 输入不是模型自评

`task-outcome/v1` 由显式用户动作或外部工具结果导入：

```json
{
  "schema": "task-outcome/v1",
  "capsuleId": "...",
  "snapshotId": "...",
  "task": "...",
  "changedFiles": ["src/auth.js"],
  "tests": [
    {
      "id": "npm test",
      "reportedExit": 0,
      "sourceKind": "user-report",
      "evidence": "test-output.txt"
    }
  ],
  "usedSources": ["..."],
  "missingEvidence": ["..."],
  "corrections": ["..."],
  "userConfirmed": false
}
```

来源级别：

- `user-report`：用户报告，保留为报告，不冒充工具实测；
- `ci-artifact`：外部 CI 产物，可校验文件哈希与来源，但真实性边界写清；
- `tool-observed`：只有 ContextPocket 在显式批准下亲自观察到的结果才可使用；
- 模型生成文本本身不是独立验证证据。

3.9.7 不默认执行测试或任意命令。真实测试证据的 deeper provider / 执行集成仍与 3.11 对齐。

### 5.2 反馈分析

导入后只读比较：

- Capsule 中哪些来源被实际使用；
- 哪些入选内容没有作用；
- 哪些缺失证据导致补充上下文；
- 实际改动文件与预测影响集合的差异；
- 哪些 Claim 被用户明确纠正；
- 哪些关系被真实任务支持或否定；
- 哪些冗余可以安全降低优先级。

“未使用”不直接等于“无用”；一次任务结果不能单独触发归档或降级。

### 5.3 Maintenance Proposal

反馈最终生成 `maintenance-proposal/v1`，动作包括：

- `distill`：形成知识候选；
- `add-relation`：建议文件 / 跨口袋关系；
- `mark-stale`：建议失效；
- `mark-conflict`：记录冲突；
- `supersede`：基于显式更正建议取代；
- `adjust-capsule-policy`：建议调整供给策略版本，不自动修改权重；
- `keep-open`：证据不足，保持开放。

所有提案带基础快照、来源、影响文件和审批 ID。基线变化后旧提案拒绝应用。

## 6. 可解释性：why / why-not / what-changed

### 6.1 三类问题

| 问题 | 回答 |
|---|---|
| `why included` | 该来源为何进入 Capsule，经过哪条查询与关系 |
| `why-not` | 删除哪个最小证据集会使指定判定翻转 |
| `what-changed` | 两次 Capsule / 契约 / 生命周期结果为何不同 |

### 6.2 归因来源

每次差异必须尽可能归因到：

- Markdown 内容变化；
- 文件新增、删除或显式改名；
- 证据增加、撤回或强度变化；
- 关系确认、stale 或 retracted；
- 生命周期状态变化；
- 查询、投影、策略或成本模型版本变化；
- 预算变化；
- 截断和部分覆盖。

无法归因时明确输出 `unexplained`，不得补一个看似合理的故事。

### 6.3 原 3.10.x（已并入 3.9.7）：最小核与不变量

先完成 `docs/INVARIANTS.md` 再实现，保留原规划：

- 仅 `forall / exists / not`；
- 不支持递归、聚合、跨不变量引用；
- 编译为有界模型检验；
- 默认 `maxDepth = 3`、`maxNodes = 5000`；
- 删除式最小化得到一个确定性核，不承诺数学上唯一；
- 预算耗尽必须输出 partial 与 covered；
- `why-not` 找到的最小集删除后必须真的使判定翻转。

## 7. 重复与冲突检测

保留原规划的确定性方案：

- Unicode 字母数字 + CJK 单字 + 下划线分词；
- 固定停用词、固定种子；
- MinHash 128 置换，16 带 × 8 行；
- LSH 只产候选；
- Jaccard 与归一化文本精确复核；
- 输出 `merge / downgrade / mark-conflict` 提案；
- 批准前不写盘。

附加边界：

- 展开期的确定性弱边与 overlap 报告的相似候选仍是两种用途，不混称；
- `same-tag` / `temporal-near` 不因为注记层存在就升级为证据；
- 自动合并、自动删除和自动跨口袋统一结论继续禁止。

## 8. 任务效率评价

### 8.1 不用单一分数掩盖代价

TaskBench 分列报告：

- 任务是否完成及其证据来源；
- 首轮 Capsule 是否覆盖必需证据；
- 补充展开次数；
- 人工纠正次数；
- 实际改动与预测影响的偏差；
- 输入成本与总成本；
- 过期 / 冲突证据是否造成返工；
- 维护提案接受率与误报率。

### 8.2 评价纪律

- 无真实模型或用户执行时，只报告确定性检索与图指标；
- 模型端到端实验单独标注模型、参数、成本和样本；
- 同一任务比较 3.9.6 / 3.9.7（原 3.10）时使用相同输入、预算口径与外部工具；
- 不用模型给自身答案打分后直接宣称准确率；
- 失败样本进入公开可复现的脱敏回归集；
- 效率提升不能以降低硬约束覆盖或隐藏遗漏换取。

## 9. 实施顺序

### M0：语义与基准先行

- 冻结生命周期状态 / 置信边界；
- 完成 `docs/INVARIANTS.md` 初稿；
- 建立漂移、传播、Overlay、Outcome 与 Capsule Diff 黄金样本。

### M1：只读生命周期与 belief/v1

- 漂移来源分类；
- 证据传播、收敛证书与 trace；
- Yuan 分域隔离测试。

### M2：Overlay 与任务方案比较

- 六算子、代数属性、零写盘；
- 多方案与 Capsule Diff；
- 真实图根前后不变。

### M3：Task Outcome 与维护提案

- 显式导入、来源分级；
- 使用 / 缺失 / 纠正分析；
- ChangeSet 审批写回；
- 不自动执行命令。

### M4：3.9.7（原 3.10.x）与真实验证

- 最小核、`why-not`、`what-changed`；
- 真实脱敏项目前后对照；
- 未达标项和模型实验边界写入发布说明。

## 10. P0 / P1 / 内部里程碑

### P0：3.9.7 发布必须完成（原 3.10 规划）

- 生命周期与漂移分类；
- belief/v1、独立支持、反驳真值表、收敛证书；
- 六算子 Overlay 与多方案比较；
- Capsule Diff 与变化归因；
- Task Outcome 显式导入和 Maintenance Proposal；
- Yuan 分域传播与工作区 Overlay；
- 重复 / 冲突提案；
- 全部零写盘、图根不变与审批测试。

### P1：按真实瓶颈进入 3.9.x（原 3.10.x）

- 更高效的独立路径计算；
- 更多外部 CI 产物适配器；
- 供给策略离线对照工具；
- 更大图的有界模型检验优化。

### 不做

- 自动遗忘、自动合并、自动跨口袋统一；
- 跨口袋证据强度传播；
- 将派生强度反写成事实；
- 让推演直接控制 GO / ASK / STOP；
- 默认执行测试、Shell 或模型生成的命令；
- 用单一“记忆健康分”替代具体证据与风险。

## 11. 回滚与停止条件

### 回滚

- 生命周期、belief、Overlay、Outcome 分析均只读，可直接移除派生产物；
- 未批准提案无落盘；
- 已批准写回沿用 ChangeSet 备份与审计；
- 删除任何派生缓存后，Markdown 与真实图根不变；
- 新输出不替代旧 `scenario` / `review` 默认行为，除非有独立兼容决策。

### 任一发生即停止

- 打乱边顺序会改变传播结果；
- 独立重复路径被误算成独立证据；
- Overlay 运行改变真实文件或真实图根；
- 跨口袋边改变任一单口袋强度结果；
- 用户报告被冒充为工具实测；
- 推导值无 trace、被写回事实或直接影响契约；
- 生命周期因 mtime / 未使用时长自动删除或降级内容；
- `why-not` 的最小集不能复现判定翻转；
- 未解释差异被隐藏，或预算耗尽未标 partial。

## 12. 3.9.7 完成定义（原 3.10 规划）

1. 每条生命周期变化有显式原因，历史没有因“演化”而被抹掉；
2. 证据传播确定、收敛、可解释，且与真实事实隔离；
3. 任意 Overlay 前后真实 Pocket 与图根完全不变；
4. 多方案比较能同时展示证据、约束、成本和缺口，不只给图计数；
5. 任务结果有来源级别，模型自述不能成为独立验证；
6. 所有记忆维护都通过提案与审批；
7. Yuan 信任域隔离有行为级测试；
8. 至少一个真实脱敏项目完成任务反馈闭环，失败和未达标项同样进入记录；
9. 3.9 的效率门禁没有因 3.9.7（原 3.10）新分析而回退。

### 2026-12-19 验证记录

- **#8 真实脱敏项目任务反馈闭环**（`node tests/profile-task-feedback.js "C:\Users\13401\Desktop\项目\token-dashboard"`，仅操作 `os.tmpdir()` 脱敏副本）：在真实 2026-12-02 工作记录建的口袋里写入历史知识 `K1`（旧 Windows 分支用 `cmd.exe /c start`），对任务「openDashboard Windows 分支 URL 截断 修复」生成基线 Capsule（1,667 B，`complete=false`，`omissions=1`，如实报告）；显式导入 `task-outcome/v1`（4 个改动文件；typecheck 与手工 HTTP 探测均如实标为 `user-report` / `report-only`；缺失自动化回归；纠正 `K1`）；`memory-diagnostics --outcome --propose` 生成反馈与维护提案，动作含 `keep-open`、`distill(K1)`、`supersede(K1)`、4 个 `add-relation(<改动文件>)`；`proposalToChangeSet` 转出 `change-a3`，经 `review --changeset --apply --approve change-a3` 审批写回后 `K1` 为 `Status: superseded`。非直接可编辑动作全部如实列入 `skipped`（`NO_DIRECT_EDIT`）。
- **顺带修复的阻塞级缺陷**：`shared/derive-blocks.js` 的 `k:` 锚点定位把 `k:K1` 拼成 `k:k:K1`，导致带 `knowledge.md` 的口袋 `graph rebuild` 报 `E_DERIVE_BLOCKS_INCOMPLETE: 1 node(s), 0 edge(s) unclaimed`；已修为去重前缀并同步 `lib/`、`lang/lib/`，`tests/derive-blocks.js` 新增回归用例。
- **#9 3.9 效率复跑**：`tests/profile-fastlane.js --sizes 100,500,2000` 三档 parity 均 `OK`；`tests/profile-real-project.js` 真实脱敏项目 26 节点 / 9 边 / 8 File，八命名查询 8/8 `OK`、Yuan `perPocket` `OK`（与 3.9 基线一致）；`lite/tests/run.js metrics` 通过；`tests/profile-task-feedback.js` 闭环耗时约 7.3 s。
- **2026-12-19 门禁**：`node tests/run.js` 全量 `ALL TESTS PASS`（1160 行）；修 `k:K1` 锚点后受影响 7 套（derive-blocks 8、graph-store 7、graph-store-commands 7、graph-incremental 5、context-contract 22、memory-changeset 3、distill-candidate 6）共 58 项复跑全过；`npm run lint` 352 个 js、`verify-eol` 484 个文本文件、`verify-format`、`smoke`、`sync-core --check`、`sync-yuan-quan --check` 全通过。
- **边界**：未接真实模型，不宣称任务成功率提升；`user-report` 不代表 ContextPocket 亲自观察；`Capsule` 的 `complete=false` / `omissions=1` 原样保留，不隐藏。
