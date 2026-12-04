# ContextPocket 3.7 执行交接提示词

> **历史过程文档（已归档，2026-12-04）**
>
> 本文是原 3.7 实现阶段使用过的交接提示词，**仅供追溯实现过程，不再是当前指令**。
> 维护者最终决定把 3.7 的全部能力并入 **3.6** 一起发布，3.7 这个版本号不再单独存在；
> 下一班版本列车是 4.0。当前排期以 `docs/ROADMAP.md` 与 `CHANGELOG.md` 为准。
>
> 用途：复制下方提示词到新的 Agent 会话，开始实现 3.7。
>
> 3.6 已被维护者接受；当前代码仍在工作树中，未提交、未打 tag、未发布。

---

```text
你接手 ContextPocket 仓库的 3.7 实现。请直接写代码、补测试、跑门禁，不要只给设计建议。

## 仓库与当前基线

- 仓库：C:/Users/13401/Desktop/项目/ContextPocket-git
- 最后提交仍是：0b1687d release: ContextPocket 3.5 (xi / quan / yuan)
- 3.6 已实现但尚未提交，当前工作树包含：
  - shared/memory-snapshot.js
  - shared/node-graph.js
  - shared/context-contract.js
  - lib/preflight.js
  - tests/memory-snapshot.js、tests/node-graph.js、tests/context-contract.js
  - CLI/MCP/help/edition/README/SKILL/CHANGELOG 等配套改动
- 规划文档：
  - docs/ROADMAP.md 是唯一主路线
  - docs/ROADMAP-2.0.md 保留历史与详细设计
  - docs/HANDOFF-3.6.md 是上一阶段交接
- `.workbuddy-ai/` 是未跟踪目录，不要删除、不要提交、不要猜测其用途。

## 已完成的 3.6 基线验证

2026-12-03 已实际跑过：

- node scripts/sync-core.js：36 files / 80 copies，一致
- npm run lint：196 个 JS 文件通过
- node tests/run.js：主套件与内嵌 Lite 套件全部通过
- npm run test-memory-quality：通过
- npm run evaluate-memory：通过
- npm run smoke：通过
- npm run smoke-live：6/6 通过
- node scripts/verify-format.js：通过

你仍须在动手前重跑基线；若失败，先报告，不要把旧失败误判成 3.7 回归。

## 本次唯一目标

实现 3.7「项目节点图与时间」：

1. 稳定事件 ID
2. 确定性投影内核
3. 双时间记忆
4. Node Graph v2：Commit / Test / Workflow / Symbol
5. 文件级因果图
6. 多写者正确性：意图账本、稳定 ID 合并、审批写回
7. 图查询：show / path / impact / timeline / diff / lint

## 不可妥协的约束

- 不实现 4.0 的反事实、项目宪法、Memory Gardener。
- 不实现 Mission、联邦证明、CXP、云服务、RBAC。
- 不引入 npm 依赖、图数据库、向量库或常驻服务。
- Markdown 仍是内容真值；图、索引、投影、意图账本都是可重建或可丢弃的派生物。
- 不自动解析所有语言，不自动执行测试/CI，不从文件 mtime 推断事实时间。
- 不自动合并互相矛盾的决策，不静默覆盖冲突。
- v2 仓库必须保持只读兼容，不被强制迁移或重写。
- 默认 pack、preflight、contract 的 3.6 行为保持兼容；新能力显式开启。
- CLI 与 MCP 共用同一查询层，能力保持对称。
- Node >=14，禁止使用 Node 16+ 才有的 API。
- 不提交、不推送、不打 tag、不发 Release、不发布 npm；完成后保留工作树改动。

## 先读这些文件

1. docs/ROADMAP.md §2、§4、§8、§9
2. docs/ROADMAP-2.0.md 的 3.7 与 Causal Memory Fabric 详细设计
3. shared/memory-snapshot.js、shared/node-graph.js、shared/context-contract.js
4. shared/parser.js、shared/writer.js、shared/when.js
5. shared/links-core.js、shared/graph-core.js、shared/memory-ir.js
6. shared/merge.js、shared/repair.js、shared/memory-changeset.js
7. shared/manifest.json、scripts/sync-core.js
8. bin/context-pocket.js、mcp-server.js、lib/help.js
9. tests/memory-snapshot.js、tests/node-graph.js、tests/context-contract.js
10. tests/merge.js、tests/repair.js、tests/parser.js（以实际文件名为准）

## 实施顺序

### 1. 更新 3.6 状态

把 docs/ROADMAP.md 的 3.6 状态改为：

- 维护者已接受；
- 代码与门禁已完成；
- 仍未提交、未打 tag、未发布；
- 3.7 开始。

不要标记 3.6 已发布，也不要把 3.6 自动提交。

### 2. 稳定事件 ID 层

新增 shared/event-id.js，负责：

- 生成全局稳定事件 ID，建议 `evt_` + 128-bit 随机十六进制；
- 生成/解析父事件关系；
- 校验 ID 形状与重复冲突；
- 为旧 v2 事件生成确定性的 legacy 派生 ID。

新写入的 T-block 与 fix block 增加独立元数据行，建议形态：

```markdown
--- CP-EVENT: evt_<id> | parent: evt_<id> | at: 2026-12-03T20:30:00+08:00 ---
```

要求：

- T 号只是显示序号，eventId 才是身份。
- append、amend、archive、merge、repair 必须保留 CP-EVENT 行。
- parser 读取 CP-EVENT 到 block.eventId / parentEventId / recordedAt。
- 没有 CP-EVENT 的旧事件使用确定性 legacy ID，并标记 `identity: legacy-derived`。
- 相同事件重复合并必须幂等；内容相同但独立发生的事件不能误去重。
- 如果现有 v2 writer 无法在 amend/merge 中无损保留 CP-EVENT：
  - 先做兼容层修复；
  - 若仍无法保证，才设计显式 v3 opt-in 与 migrate；
  - 不得静默声称 v2 已支持稳定 ID。
- 不自动给用户现有 Markdown 补写 CP-EVENT。

### 3. 确定性投影内核

新增 shared/projection-kernel.js，统一从同一 snapshot 生成：

- Memory IR
- Node Graph v2
- Contract
- 可选的检索索引投影
- 投影回执

要求：

- 输入快照、投影版本相同，输出字节稳定。
- 删除全部缓存后可重建相同结果。
- 读取投影不暗中写索引或图缓存；写缓存必须是显式 rebuild。
- pack / review / quality / preflight / graph 查询共用同一投影，不重复解析。
- 更新 memory-snapshot 的 PROJECTION 版本，旧 receipt 能识别投影规则变化。

### 4. 双时间记忆

新增 shared/temporal.js，区分：

- recordedAt：系统何时知道这件事；
- validFrom / validTo：事实在项目世界中何时成立。

提供：

- knownAt(asOf)
- activeAt(asOf)
- timeline(scope)
- 历史切片查询

要求：

- 显式 CP-EVENT.at 或 WHEN 作为时间来源；
- 没有明确时间时返回 unknown，不使用 mtime、文件大小或目录顺序猜；
- legacy T 顺序只能标记为 `legacy-sequence`，不能伪装成真实时间戳；
- 历史切片必须能解释“当时知道什么”和“当时什么有效”的区别。

### 5. Node Graph v2

在 shared/node-graph.js 上扩展，保留 3.6 的 legacyId 映射与默认行为。

新增节点：

- Commit：来自 Commits 小节或显式 commit 绑定；
- Test：来自显式测试绑定；
- Workflow：来自显式 CI/工作流绑定；
- Symbol：仅支持显式绑定，不做自动语言解析。

建议复用现有 `### Attachments` 表达显式绑定，避免新增 v2 小节：

```text
test:tests/cache.test.js
workflow:.github/workflows/ci.yml
symbol:src/cache.js#refreshCache
commit:<sha>
```

语义要求：

- Attachments 中出现 test/workflow 只表示“声明关联”，不表示测试已通过。
- 只有显式验证结果才能产生强 `verifies`；声明绑定使用 `declared` 或弱证据。
- 无法解析的 commit 保留为 unresolved 节点，不伪造 Git 事实。
- Symbol 节点必须带文件路径与符号名，作用域不得超出该文件。
- 文件级 `affects / depends-on / verifies / violates` 可用于影响查询。

### 6. 多写者正确性

#### 6.1 意图账本

新增轻量 intent 账本，建议路径：

`.contextpocket/intents.jsonl`

它只是协作状态，不是记忆真值。每条意图至少包含：

- intentId
- eventId / claimId
- author
- files
- baseSnapshotId
- createdAt
- expiresAt
- status：open / closed / expired / conflicted

CLI 建议：

```text
intent open --file <path> --claim <id> --ttl <minutes>
intent list
intent close <intent-id>
```

要求：

- 打开意图时检查文件/claim 重叠；
- 过期意图只报告，不自动删除历史；
- 不引入网络锁或中心服务；
- 本地锁继续复用现有 withPocketLock。

#### 6.2 稳定 ID 合并

改造 shared/merge.js：

- 优先按 eventId 去重；legacy 事件回退到现有 contentKey。
- 合并预览必须输出：
  - eventIdMap
  - displayTMap
  - referenceRemap
  - 重复事件
  - 冲突项
  - planId / baseSnapshotHash
- 保留源事件 CP-EVENT，不改写事件身份。
- 只重映射显示 T 号、附件名与文本引用。
- 重复执行同一合并计划必须幂等。
- apply 必须显式，并校验 planId/base hash；不得静默应用过期计划。
- 保留现有快照回滚与 verify 不恶化规则。
- 如果 ChangeSet 无法安全表达整份 merge，不要硬套字符串替换；至少保证 preview → approve → hash check → atomic apply → audit。

#### 6.3 repair 兼容

- 重编号不改变 eventId。
- CP-EVENT 行必须留在原块内。
- 能通过 eventId 确定的引用才自动重映射；模糊旧引用仍只报告。
- 不把 T 号重新当成稳定身份。

### 7. 图查询命令

扩展现有 `graph` 顶层命令，不要为每个子命令新增顶层命令：

```text
graph show <node-id>
graph path <from> <to>
graph impact <target> [--depth N] [--json]
graph timeline [--scope <scope>] [--as-of <time>]
graph diff <contract-a> <contract-b>
graph lint
```

要求：

- 复用 Node Graph v2 与同一投影内核。
- path 必须输出有向路径、边类型、来源与证据强度。
- impact 有界遍历，设置 maxNodes / maxDepth / maxVisited；达到上限明确 hasMore/truncated。
- 图允许环，但 lint 必须报告环，遍历不得死循环。
- timeline 不读取 mtime。
- diff 比较两张契约的节点、边、约束与判定差异。
- MCP 提供对应 graph action，与 CLI 共用函数。

### 8. CLI / MCP / 元数据

- 扩展 graph 子命令与 MCP graph action。
- 新增 intent 子命令与 MCP intent 能力。
- 更新 help、initialize instructions、SKILL、edition command/tool counts。
- 保持 3.6 pack --contract / preflight / contract verify 返回兼容。
- 如果新增命令导致 edition 数量变化，同步所有测试与文档中的绝对值。

## 必须新增的测试

建议新增：

- tests/event-id.js
- tests/projection-kernel.js
- tests/temporal.js
- tests/graph-v2.js
- tests/intent.js
- tests/merge-event-id.js

至少覆盖：

1. append 生成 CP-EVENT，amend 后保持不变。
2. archive 后 eventId 不变。
3. merge 保留源 eventId，显示 T 号可以改变。
4. 同一事件重复合并两次，结果与一次相同。
5. 内容相同但独立生成的两个 eventId 不被误去重。
6. legacy v2 事件生成稳定 legacy ID。
7. repair 重编号不改变 eventId。
8. knownAt 与 activeAt 使用不同时间轴。
9. 没有明确时间时不使用 mtime。
10. 删除缓存后投影字节一致。
11. Node Graph v2 保留 3.6 legacyId 映射。
12. test/workflow 绑定不会自动标记 verified。
13. impact 在有环、深链、预算不足时有界终止并报告截断。
14. intent 重叠冲突、过期与关闭行为正确。
15. merge 预览 → 批准 → hash 校验 → apply 流程完整。
16. 过期 planId 不能 apply。
17. graph show/path/impact/timeline/diff/lint 的 CLI 与 MCP 结果一致。
18. 3.6 默认 pack、preflight、contract verify 回归通过。
19. v2 金样本与现有 pocket 保持兼容。
20. Node >=14 语法与 API 兼容。

## 文档收口

完成后更新：

- CHANGELOG.md：新增 3.7 working tree 节，明确未发布
- README.md / README.zh-CN.md：稳定事件 ID、时间切片、Node Graph v2、intent/merge
- SKILL.md：CP-EVENT、显式测试绑定、intent 使用规则
- docs/format-spec.md：CP-EVENT 与显式绑定语法；若启动 v3，写清迁移边界
- docs/CONTEXT-RUNTIME.md：投影内核、双时间、图查询与合并语义
- docs/ROADMAP.md：3.7 标记为实现中/待验收，不提前标记完成
- lite/README.md / lite/CHANGELOG.md：说明 Lite 的只读/兼容边界

不要发布 npm，不要打 tag。

## Definition of Done

- 上述七道门禁全部通过。
- 新增测试覆盖稳定身份、双时间、投影、图查询、intent 与 merge。
- git diff --check 通过。
- 3.6 行为与 v2 兼容性回归通过。
- 本仓库能运行 graph timeline / graph impact / graph lint，并用一次双口袋合并验证事件 ID 幂等。
- 工作树保留未提交改动。
- 最终报告：新增/修改文件、CLI/MCP 变化、测试结果、v2/v3 决策、已知风险、是否达到 Definition of Done。

## 工作方式

按“事件 ID → 投影内核 → 双时间 → 图 v2 → intent/merge → 查询命令”的顺序推进。先做最小可运行闭环，再补测试和文档。遇到 v2 无法无损表达 stable ID 时，明确报告并选择显式 v3 opt-in；不要静默迁移用户数据，不要提前做 4.0。

现在开始执行。
```
