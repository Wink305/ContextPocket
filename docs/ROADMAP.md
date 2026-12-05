# ContextPocket 整合路线图：可验证项目状态机

> 状态：主路线与进度 · 更新于 2026-12-05
>
> 本文是后续版本的排期依据；`ROADMAP-2.0.md` 保留历史记录与详细设计。
>
> 原则：**版本号慢、能力层清晰、节点图贯穿始终。** 不按功能数量频繁抬版本，不为路线图上的每个模块单独发版。

## 0. 一句话

ContextPocket 3.5 已经解决“找得到记忆”。

下一步把它变成 **Proof-Carrying Context + Causal Node Graph**：

- 任务开始前，给出带证据、有效期和 GO / ASK / STOP 的工作契约；
- 项目演进中，用节点图记录“记忆—代码—测试—CI—任务”的因果关系；
- 真正改代码前，能够推演哪些既有结论会失效；
- 多 Agent、多仓库协作时，仍然能证明每条引用指向哪条事实。

终局不是更大的笔记库，而是：

> **一个离线优先、可重建、可审计的项目状态验证层。**

## 1. 整合后的版本列车

| 版本列车 | 主题 | 吸收的原规划 | 当前状态 / 完成标志 |
|---|---|---|---|
| **3.6** | 可信上下文 + 项目节点图与时间 | 原 3.6 的 Context Contract，以及原计划 3.7 的稳定事件 ID、投影内核、双时间记忆、Node Graph v2、多写者正确性 | 已于 2026-12-04 发布 GitHub Releases；npm 未发布 |
| **3.7** | 因果推演与治理 + Node Graph v3 | 原路线图 4.0：反事实实验室、影响半径、项目宪法、Memory Gardener | Quan / Xi / Yuan GitHub Releases 已于 2026-12-05 发布；真实方案 gate 已由维护者豁免；npm 未发布 |
| **后续 4.x** | 任务与联邦 | Mission Runtime、跨项目证明包、模式迁移 | 多 Agent 围绕同一目标工作，经验可跨项目安全传递 |
| **5.0 及以后** | 开放协议 | CXP、SDK、第三方实现 | 不装 ContextPocket 也能交换上下文，装了才能验证与续写 |

排期约束：

- 后续版本原则上须等前一列车的 dogfood gate 通过；3.6 发布时对真实任务 dogfood 的替代与缺口已记录，3.7 验收前仍须明确处置该残余风险。
- 3.7 是一个完整能力世代，可以包含多个内部里程碑，但不拆成 3.8 / 3.9 逐个发版。
- 3.7 的四个治理能力共用一套因果图，不拆成多个“大版本”（原规划称 4.0）。
- 后续 4.x 与 5.0 没有时间承诺；没有真实需求证据，不启动。

## 2. 节点图是贯穿所有版本的主骨架

节点图不是 3.7 的一个附加功能，而是 3.6 之后所有能力的共同数据模型。

### 2.1 节点分层

| 层级 | 节点 | 引入版本 | 回答的问题 |
|---|---|---|---|
| 证据层 | Event、Claim、Evidence、File | 3.6 | 项目相信什么，依据是什么 |
| 项目层 | Commit、Test、Workflow、Symbol | 3.6（原计划 3.7） | 这些结论依赖哪些代码与检查 |
| 契约层 | Contract、Constraint、Decision | 3.6 | 当前任务能做什么，不能做什么 |
| 推演层 | Hypothesis、Impact、Rule | 3.7（原计划 4.0） | 如果发生变化，会推翻什么 |
| 协作层 | Mission、Intent、ProofPacket | 后续 4.x | 谁在推进什么，经验如何跨项目传递 |

### 2.2 节点标准字段

所有节点共享同一组身份与溯源字段：

```text
id              稳定身份，不随 T 号或文件名改变
type            节点类型
contentHash     规范化内容摘要
source          Markdown / Git / 外部证据来源
recordedAt      系统何时知道这件事
validFrom       事实何时开始成立
validTo         事实何时结束
scope           适用项目、目录、任务或环境
status          active / stale / superseded / hypothetical ...
evidenceStrength strong / weak / inferred / verified
provenance      来源事件、批准记录、导入策略
```

禁止使用文件 mtime 推断事实时间。显示编号 `T<n>` 只服务于阅读，不再承担身份。

### 2.3 边类型

| 类别 | 边 | 含义 |
|---|---|---|
| 证据 | `supports / refutes` | 支持或反驳一个 claim |
| 因果 | `affects / depends-on` | 改动或依赖关系 |
| 验证 | `verifies / violates` | 某个检查验证或违反约束 |
| 时间 | `supersedes / corrects` | 替代、更正与失效 |
| 工作 | `implements / assumed-in` | 实现目标，或作为假设被使用 |
| 协作 | `intends / imports` | 写者意图、证明包导入 |

每条边都必须带来源、证据强度与有效范围。弱证据可以参与检索，但不能单独支撑 GO。

### 2.4 存储与投影

- **Markdown 仍是唯一内容真值**；
- 节点图、IR、索引、handoff、contract 都是可删除重建的投影；
- 图缓存使用版本化 JSONL，不引入图数据库或常驻服务；
- 同一快照与同一投影版本必须产生字节稳定结果；
- 所有查询共享同一图，不为 pack、review、impact 各建一套关系。

### 2.5 节点图命令面

```text
graph show <node-id>          节点卡片与直接邻居
graph path <from> <to>        解释两个节点间的有向路径
graph impact <target>         有界影响闭包
graph timeline <scope>        时间切片
graph diff <contract-a> <contract-b>
graph lint                    孤儿、幽灵引用、环与弱证据
```

这些命令是现有图能力的自然扩展，不要求新增 MCP 工具形状；CLI 与 MCP 必须共用同一查询层。

## 3. 3.6：可信上下文 + Node Graph v1

> **状态：3.6 已于 2026-12-04 发布 Quan / Xi / Yuan GitHub Releases；HEAD 为 `548c469`。npm 未发布。**
> 原路线图 3.7 的「项目节点图与时间」范围已并入本次 3.6 发布，详见 §4。
> 真实任务 dogfood 当时以隔离双口袋验收替代，未证明为有用的项目级 preflight；2026-12-05 对当前仓库请求执行 preflight 返回 `ASK / MISSING_EVIDENCE`，因 Pocket 尚无 claim-bearing memory。它没有猜测 GO，但不能冒充已完成的项目级 dogfood。

### 目标

让 Agent 在开工前拿到一份可信、可验证、不会因预算而静默丢失红线的工作契约。

### 范围

1. **统一证据快照**：Git 状态、Markdown 哈希、Memory IR 一次采集。
2. **Node Graph v1**：Event / Claim / Evidence / File / Contract，以及支持、反驳、更正、影响边。
3. **双车道 Context Contract**：硬约束优先，背景使用剩余预算。
4. **GO / ASK / STOP**：稳定原因码，不用自然语言掩盖判定。
5. **`.ctxpack.md` + receipt**：可携带正文与机器可验证回执。
6. **preflight**：CLI / MCP 共用一次采集，输出工作树、质量与契约。
7. **最小失败记忆**：`[failure]`、`[veto]`、`[open-question]` 进入安全车道；解决后通过谱系关闭。

### 明确不做

- 不改默认 pack 行为；
- 不迁移 v2；
- 不自动执行 Markdown 中的命令；
- 不做符号级代码理解；
- 不做反事实与项目宪法。

### 退出 gate

- 硬约束永远不被静默省略；
- 源文件或 Git 状态漂移能使旧回执失效；
- 本仓库连续真实任务中，preflight 至少提供一次有效阻断或澄清；
- 全部检查离线、确定性、零新增运行时依赖。

## 4. 3.6 扩展：项目节点图 + Node Graph v2（原计划 3.7）

> **状态：与 §3 一并于 2026-12-04 发布，已不再是独立的 3.7 版本列车。**

### 目标

把“记忆图”升级为“记忆—代码—证据”的项目图，并让它在时间与多写者环境下仍然可靠。

### 范围

1. **稳定事件 ID**：跨重编号、跨机器合并保持身份；T 号仅显示。
2. **确定性投影内核**：从同一事件快照重建 IR、图、索引、契约。
3. **双时间记忆**：记录时间与事实有效时间分离，支持历史切片。
4. **Node Graph v2**：加入 Commit / Test / Workflow；Symbol 先支持显式绑定。
5. **文件级因果图**：`affects / depends-on / verifies / violates` 可用于影响查询。
6. **多写者正确性**：意图账本、稳定 ID 合并、审批写回。
7. **图查询**：show、path、impact、timeline、diff、lint。

### 明确不做

- 不自动解析所有语言；
- 不自动合并互相矛盾的决策；
- 不启动反事实与宪法；
- 不为每个图功能拆小版本。

### 退出 gate

- 同一事件重复合并幂等；
- 删除全部缓存后投影字节一致；
- 历史切片不读取 mtime；
- 影响查询有界终止，并明确报告截断；
- v2 仓库保持只读兼容，不被强制迁移。

## 5. 3.7：因果推演与治理 + Node Graph v3（原计划 4.0）

> **状态：Quan / Xi / Yuan GitHub Releases 已于 2026-12-05 发布；「改代码前的三个真实方案」gate 已由维护者于 2026-12-05 豁免；npm 未发布。**
> 全量自动门禁 567 项通过。另已在隔离临时口袋中验证双口袋 CLI 合并幂等，以及
> `graph timeline` / `graph impact --explain` / `graph lint` 命令可运行。
> 「至少三个真实方案在改代码前完成契约 diff」无法在实现完成后追溯证明。本次对
> Yuan 是否接入 Contract 做过三分支临时口袋比较，但三支都返回 ASK，不能当作三个真实方案的验收证据。
> 当前仓库 Pocket 也没有 claim-bearing memory，实际 preflight 返回 `ASK / MISSING_EVIDENCE`。
> 该 gate 按维护者决定豁免；仍记录为未满足，不将临时样例冒充验收证据。

### 目标

让节点图从“解释现状”升级为“计算变化”。

### 范围

1. **Counterfactual Lab**：从契约快照创建隔离假设分支，比较判定差异。
2. **影响半径**：沿因果图计算直接与传递影响，输出证据不足项。
3. **Project Constitution**：把关键绝对约束编译为声明式、可验证规则。
4. **Memory Gardener**：发现漂移、孤儿、重复与矛盾，生成可审批 ChangeSet。
5. **Node Graph v3**：加入 Hypothesis / Impact / Rule，以及推演与违反边。

### 核心体验

> 把 Redis 换成进程内缓存之前，系统先列出将被推翻的并发结论、失效的测试证据、需要重审的 ADR，以及契约为何从 GO 变为 ASK。

### 边界

- 反事实产物永远标记 `hypothetical`；
- 分支不能写主记忆或 Git 历史；
- 宪法规则不加载任意代码；
- Gardener 只建议，不静默改写、删除或自动裁决；
- LLM 可以解释图，但不能篡改图事实。

### 退出 gate

- 至少三个真实方案在改代码前完成契约 diff（**由维护者于 2026-12-05 豁免；不宣称已满足**）；
- 影响报告能解释到具体证据，而不是只给分数（测试与隔离 CLI 验收通过）；
- 所有自动建议都可预览、可审批、可回滚（Gardener / ChangeSet 自动测试通过；最终仍待维护者验收）。

## 6. 后续 4.x：任务与联邦

只有在前述节点图稳定后，才启动两个扩展方向。

### Mission Runtime

- 目标、验收条件、子契约、证据与状态机；
- 多 Agent 围绕同一 Mission 工作；
- 记忆由任务运行时可靠生成，而不是事后补日志。

### Federated Proof Network

- 通过 Git 交换证明包，不要求中心服务器；
- 导入不等于信任，默认不继承传递信任；
- 证明包带作用域、证据哈希、脱敏信息与可选本地签名；
- 跨项目迁移模式时，先比较假设与环境，指出不成立条件。

Memory Gardener 在这一阶段继续承担维护职责，但不升级为自动记忆管理员。

## 7. 5.0 及以后：开放协议

当事件身份、节点图、契约和证明包都稳定，且出现真实第三方需求后：

- 发布 CXP（Context Exchange Protocol）；
- 提供黄金样本与一致性测试；
- 支持第三方读取 `.ctxpack.md`、验证 receipt、导入 proof packet；
- 提供薄 SDK 与 MCP 适配层，不绑定 Agent 框架。

协议目标不是让所有 Agent 安装 ContextPocket，而是：

> **所有 Agent 都能交换工作上下文；愿意遵守证据规则的一方，可以证明自己的记忆没有失真。**

## 8. 版本纪律

1. 一个版本解决一个完整问题，不为每个模块抬版本。
2. 数据格式版本、图 schema 版本、包版本三者独立。
3. 3.6 与 3.7 的 Markdown 数据格式都保持 v2、不强制迁移；Node Graph v3 是投影 schema 版本，不等于格式 v3。
4. 4.x 是一个能力世代，内部里程碑不对外乱发版本。
5. 没有 dogfood 证据，不进入下一个版本列车。
6. npm 发布继续保持搁置，除非维护者重新明确授权。

## 9. 当前唯一推荐动作

**3.7 已发布；后续 4.x 仍须等待真实需求与 dogfood 证据。**

截至 2026-12-05，3.7 实现、567 项自动测试、全门禁、打包基线与隔离双口袋 CLI 验收已完成；
真实方案 gate 已豁免；Quan / Xi / Yuan GitHub Releases 已发布，npm 仍搁置。

- 不启动原路线图 §6 的 Mission Runtime / Federated Proof；
- 不把真实方案 gate 的维护者豁免描述成已满足；
- 没有新的明确授权前不做 npm 发布；
- Yuan 是否接入 Context Contract 维持 handoff 中「本次不接入」的处理；若要改变该决定，另行明确授权。
