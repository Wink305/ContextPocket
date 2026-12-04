# ContextPocket 3.6 执行交接提示词

> **历史过程文档（已归档，2026-12-04）**
>
> 本文是 3.6 实现阶段使用过的交接提示词，**仅供追溯实现过程，不再是当前指令**。
> 其中「不要实现 3.7」的边界已被后续决策取代：3.6 最终合并了原规划的 3.7 范围一并发布，
> 3.7 这个版本号不再单独存在。当前排期以 `docs/ROADMAP.md` 与 `CHANGELOG.md` 为准。
>
> 用途：复制下方提示词到新的 Agent 会话，开始实现 3.6。
>
> 范围严格限制为 **Snapshot + Node Graph v1 + Context Contract**。不要实现 3.7、4.0 或后续路线。

---

```text
你接手 ContextPocket 仓库的 3.6 实现。请直接写代码、补测试、跑门禁，不要只给设计建议。

## 仓库与基线

- 仓库：C:/Users/13401/Desktop/项目/ContextPocket-git
- 当前代码基线：0b1687d release: ContextPocket 3.5 (xi / quan / yuan)
- 产品：零依赖、离线优先、Node >=14 的 CLI + MCP 记忆工具。
- 数据真相：ContextPocket/ 下的纯 Markdown；索引、图、receipt 都是可重建派生物。
- 当前工作树只有规划文档改动：
  - docs/ROADMAP.md（新增，主路线）
  - docs/ROADMAP-2.0.md（追加详细设计）
  不要覆盖或回滚它们。

## 先读这些文件

1. docs/ROADMAP.md，重点 §2、§3、§8、§9
2. docs/ROADMAP-2.0.md 的「3.6 → 4.0 技术路线」详细设计
3. shared/manifest.json：确认 shared/ 是唯一源码及同步目标
4. shared/working-tree.js：现有 Git 采集入口
5. shared/memory-ir.js：现有 claim、evidence、temporalState、lineage
6. shared/links-core.js、shared/graph-core.js：现有图原语，不要另造图数据库
7. lib/context-pack.js：现有 pack、budget、audit、trust
8. bin/context-pocket.js、mcp-server.js：CLI/MCP 共用编排
9. tests/context-pack.js、tests/memory-ir.js、tests/memory-quality.js

## 本次唯一目标

实现 3.6「可信上下文 + Node Graph v1」：

1. 统一证据快照
2. Node Graph v1 投影
3. 双车道 Context Contract
4. GO / ASK / STOP 判定
5. .ctxpack.md + 内嵌 receipt
6. preflight
7. 最小失败记忆进入安全车道

## 不可妥协的约束

- 默认 pack 行为、参数与返回 schema 保持不变；新能力只用显式 --contract 开启。
- 不迁移 format v2，不重写用户 Markdown，不自动执行 Markdown 中的命令。
- 不引入 npm 依赖、图数据库、向量库、常驻服务或云端能力。
- 不实现稳定事件 ID、双时间引擎、反事实、项目宪法、Mission、联邦证明；这些属于后续版本。
- 契约模式只读：不得暗中刷新搜索索引或图缓存。
- CLI 与 MCP 能力保持对称；新增命令必须同步 help、MCP schema、edition 元数据、文档和测试。
- Node >=14，禁止使用 Node 16+ 才有的 API。
- 不提交、不推送、不打 tag、不发 Release、不发布 npm；完成后保留工作树改动供审查。

## 实施顺序

### 1. 先跑基线门禁

至少确认以下命令当前通过：

npm run lint
node scripts/sync-core.js
node tests/run.js
npm run test-memory-quality
npm run evaluate-memory
npm run smoke
npm run smoke-live
node scripts/verify-format.js

如果基线失败，先报告，不要把它误判成新改动导致。

### 2. 统一证据快照

建议新增 shared/memory-snapshot.js，职责：

- 复用/扩展 shared/working-tree.js，一次采集 Git HEAD、分支、工作区状态、变更文件和 diff 摘要。
- 计算 living Markdown 源文件 SHA-256。
- 只编译一次 Memory IR。
- 只读派生一次 Node Graph v1。
- 输出稳定 snapshotId，并明确记录本次计算使用的投影版本。

让 compileMemoryIR、reviewMemory、checkMemoryQuality、validateEvidence 和 pack 能接受预编译结果，避免同一请求重复解析。不要为了快照引入第二套事实源。

### 3. Node Graph v1

在现有 links-core / memory-ir 之上增加统一投影，不要替换旧图 ID。

节点至少包括：

- Event：现有 T-block / fix / ADR / R / K 的映射
- Claim：复用 memory-ir 的 claim ID
- Evidence：来源文件、Git 快照、显式验证结果
- File：仓库相对路径
- Contract：本次工作契约

边至少包括：

- supports / refutes
- supersedes / corrects
- affects（文件与 claim 的确定性关联）
- verifies / violates（仅来自显式证据）

节点统一字段：

id、type、contentHash、source、recordedAt、validFrom、validTo、scope、status、evidenceStrength、provenance。

约束：

- 保留 legacyId 映射，不能破坏现有 recall / why / graph 行为。
- 边必须带 source、evidenceStrength、scope；弱证据不能单独支撑 GO。
- 图是纯派生投影，删掉缓存必须能重建。
- 3.6 不做稳定事件 ID，不做符号级代码分析。

### 4. Context Contract

建议新增 shared/context-contract.js，消费同一 snapshot 和 Node Graph v1。

输出：

- hardConstraints：红线、失败、否决、未决冲突、blocking quality findings
- openQuestions：缺失证据、过期结论、需要人决定的问题
- background：现有 pack 相关上下文
- verdict：GO / ASK / STOP
- reasonCodes：稳定机器可读原因码
- omittedConstraintIds：硬约束超预算时必须完整列出
- receipt

双车道预算：

- 先为硬约束保留可配置上限，默认总预算 40%。
- 背景上下文使用剩余预算。
- 硬约束放不下时返回 STOP，不得静默截断。
- 判定优先级：STOP > ASK > GO。

建议原因码：

STALE_SNAPSHOT
INVALID_RECEIPT
HARD_CONSTRAINT_OVER_BUDGET
HARD_CONSTRAINT_OMITTED
UNRESOLVED_CONFLICT
MISSING_EVIDENCE
STALE_EVIDENCE
QUALITY_BLOCKER

### 5. .ctxpack.md 与 receipt

新增显式入口：

context-pocket-quan pack --contract --json
context-pocket-quan preflight --json
context-pocket-quan contract verify <file.ctxpack.md> --json

.ctxpack.md：

- 人与 Agent 可读的 Markdown 正文
- 内嵌 contextpocket-receipt/v1 JSON 回执
- receipt 绑定 snapshotId、git HEAD、changedFilesHash、memoryDigest、constraints、omittedConstraintIds、verdict、reasonCodes、bodySha256

receipt 只证明完整性与漂移，不证明内容客观为真。不要引入签名或身份系统。

### 6. 最小失败记忆

复用现有 T-block tags 与 Pitfalls：

- [failure]
- [veto]
- [open-question]

未解决失败、否决和未决问题进入安全车道；通过现有 correction / supersedes 谱系关闭。不要新建 FailureDB，不要自动执行检查命令，不要从仓库文本自动发现命令。

### 7. CLI / MCP

- pack --contract 复用现有 cmdPack / toolPack 编排。
- 新增 preflight，输出 { workingTree, quality, contract }。
- 新增 contract verify。
- CLI 与 MCP 使用同一底层函数，不复制逻辑。
- 更新 help、MCP tools/schema、initialize instructions、edition command counts、SKILL 文档和相关测试。

## 必须新增的测试

建议新增：

- tests/memory-snapshot.js
- tests/node-graph.js
- tests/context-contract.js

至少覆盖：

1. 默认 pack 不传 --contract 时行为不变。
2. 同一快照、同一策略产生字节稳定 receipt。
3. 硬约束不会被背景挤出。
4. 硬约束超预算返回 STOP，且 omittedConstraintIds 完整。
5. 修改被引用源文件后，旧 receipt 验证失败。
6. 无关文件变化按明确作用域规则处理，不靠猜。
7. review blocker 能阻断 preflight。
8. [failure] / [veto] / [open-question] 能进入安全车道。
9. correction / supersedes 能关闭旧失败或否决。
10. 删除图缓存后可重建相同 Node Graph。
11. 契约模式不写索引或图缓存。
12. CLI 与 MCP 返回同一判定与原因码。
13. v2 样本保持兼容。
14. Node >=14 语法与 API 兼容。

## 文档收口

完成后更新：

- CHANGELOG.md：新增 3.6 working tree 节，明确未发布
- lite/CHANGELOG.md：如共享核心影响 Lite，说明只读/兼容边界
- README.md / README.zh-CN.md：新增 3.6 能力与安装方式
- SKILL.md：契约与 preflight 使用规则
- docs/ROADMAP.md：把 3.6 标记为实现中/待验收，不要提前标记完成
- docs/CONTEXT-RUNTIME.md：补充 snapshot、Node Graph v1、receipt 语义

不要发布 npm，不要打 tag。

## Definition of Done

- 上述七道门禁全部通过。
- 新增测试覆盖所有硬约束。
- git diff --check 通过。
- 默认 pack 与 v2 兼容性回归通过。
- 本仓库能运行 preflight，并至少真实产生一次有用的 GO/ASK/STOP。
- 工作树保留未提交改动。
- 最终报告：新增/修改文件、命令与 MCP 变化、测试结果、已知风险、是否达到 Definition of Done。

## 工作方式

先做最小可运行闭环，再补测试和文档。遇到设计分歧时，选择最小、确定、可回滚的方案；不要为了未来 3.7/4.0 提前抽象。若发现 3.5 已有缺陷会阻断契约正确性，先修并补回归，但不要扩大产品范围。

现在开始执行。
```
