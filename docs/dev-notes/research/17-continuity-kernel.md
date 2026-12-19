# 17 · Continuity Kernel：把任务变成可检查点、可恢复、可重编译、可证明义务未丢失的一等对象

> 调研日期：2026-12-19 · 适用版本：ContextPocket 4.0（并入原 3.11/3.12）· 定位：Proof-Carrying Context Fabric 的核心部件
> 关联：[PLAN-4.0.md](../../PLAN-4.0.md) §4.2、[06-frontier-research.md](06-frontier-research.md)、[04-user-pain-points.md](04-user-pain-points.md)、[handoff-scenario.md](../../handoff-scenario.md)

## 0. 结论先行

Session Capsule 仍是"更好的交接文档"；Continuity Kernel 要做的是把**任务**变成有身份、有生命周期、有证据锚点、有义务账本、可被校验的一等对象。它不新增任务真相文件：`goal/acceptance/obligations` 与 `checkpoint/resume/abandon/gap-accept` 作为显式 T-block 写入 `log.md`（Markdown 唯一真值），`task-state/v1` 只是**确定性投影**，可删可重建。内核提供三件事：确定性状态投影、保 pinned 的跨模型重编译、结构化可验的 `continuity-certificate/v1`。它不证明模型"理解了"，只证明"引用有效、覆盖完整、快照一致"。

## 1. 分层：避免双真值

| 层 | 载体 | 谁写 | 性质 |
|---|---|---|---|
| 事实层 | `absolute.md` / `state.md` / `requirements.md` / `decisions.md` / `log.md` T-block | 人、显式命令、经审批的 agent | 唯一真值 |
| 任务事件 | `log.md` 中带 `CP-TASK: task_xxx` 的 T-block（`[task-open] [checkpoint] [resume] [block] [gap-accept] [abandon]`） | 仅显式命令（`--record` / `--no-write` 默认只读） | 事实层的一部分，不新建文件 |
| 任务投影 | `task-state/v1`（内存或 `ContextPocket/sessions/<taskId>.json` 缓存） | 确定性派生 | 可删可重建，不是真相 |
| 运行时帧 | `context-frame`（profile 编译）+ 暴露账本 | 派生 | 运行时视图 |

关键设计：**checkpoint 不复制状态，只钉住指针**（`taskId + cursor + sourceSnapshotHash + profileId + capsuleHash`）。因此不存在"胶囊里的义务 vs `requirements.md` 里的义务"两个版本；重编译永远回到投影。任务身份 `taskId = "task_" + sha256(pocketId + ":" + openEventId).slice(0,12)`，`openEventId` 来自 `lib/event-id.js` 的 CP-EVENT，稳定且无需新 ID 体系。

## 2. 对象模型 `task-state/v1`

### 2.1 字段与来源

| 字段 | 来源（全部带锚点） | 派生/显式 |
|---|---|---|
| `goal`, `acceptance[]`, `obligations[]`, `scope` | `[task-open]` T-block 的 `### Action` / `### Decisions & Constraints` | 显式一次 |
| `lifecycle`, `causal.lastCheckpoint/resumeOf` | `[checkpoint]/[resume]/[block]/[abandon]` 事件 | 显式 |
| `plan.nodes[]` | 带 `task:<id>` 标签的 `requirements.md` 条目 + `[step]` T-block；状态由 `requirements` 状态与事件推导 | 派生 |
| `decisions[]` | `decisions.md` 中 `affects` 命中 `filesInPlay` 或带 task 标签的 ADR（含 superseded 谱系） | 派生 |
| `openQuestions[]` | `requirements.md` 的 `❓`、T-block `### Uncertain`、`[open-question]` | 派生 |
| `attempts[]` | 带 task 标签的 `[failure]` / `[rejected]` / `[attempt]` T-block | 派生 |
| `artifacts[]`, `filesInPlay[]` | 任务事件涉及的 `### Commits` / `### Attachments` ∩ 当前 Git 快照；`lib/memory-snapshot.js` 哈希 | 派生 |
| `nextActions[]` | `state.md`「下一步」+ 最近 checkpoint 的 `### Next` | 派生 |
| `gaps[]` | `[gap]` 事件、`task-outcome/v1.missingEvidence`、已接受的 capsule omissions | 派生 + 显式 accept |
| `budget` | `lib/context-capsule.js` 编译结果；运行时成本来自调用账本，缺失为 `null` | 派生 |

**锚点规范**（可解析、可哈希）：`evt:<eventId>`、`evt:<eventId>#decisions`、`req:R3`、`adr:D7`、`abs:A2`、`state:next#1`、`t:<eventId>/T12`、`file:<path>@sha256:<hex>`。任何字段条目若锚点无法在快照中解析，**不进入投影**并记 `GAP(UNANCHORED)`，绝不静默编造。

### 2.2 骨架与完整例子

```json
{
  "schema": "task-state/v1",
  "taskId": "task_9c1e4b7a2f03",
  "projection": "task-state/1",
  "snapshot": { "sourceSnapshotHash": "sha256:5d0c…", "graphRoot": "sha256:a91f…", "cursor": "evt_7b2c…" },
  "lifecycle": { "state": "checkpointed", "lastEvent": "evt_7b2c…", "checkpointId": "ckpt_3e8a…", "actor": "human" },
  "goal": { "text": "实现 Continuity Kernel 并保持默认 handoff 字节不变", "anchor": "evt:evt_0a11…" },
  "acceptance": [
    { "id": "A1", "text": "session checkpoint/resume 可用", "status": "open", "anchor": "evt:evt_0a11…#A1", "evidence": [] },
    { "id": "A2", "text": "旧 handoff.md 读取路径不回归", "status": "open", "anchor": "evt:evt_0a11…#A2", "evidence": [] }
  ],
  "obligations": [
    { "id": "O1", "kind": "hard", "pinned": true, "status": "active", "text": "Markdown 唯一真值，不新建任务真相文件", "anchor": "abs:A1" },
    { "id": "O2", "kind": "hard", "pinned": true, "status": "active", "text": "零依赖、离线、读命令零写入", "anchor": "abs:A4" },
    { "id": "O3", "kind": "decision", "pinned": false, "status": "active", "text": "默认 handoff/pack 输出字节不变，新能力 opt-in", "anchor": "adr:D12" }
  ],
  "plan": { "nodes": [
    { "id": "s1", "text": "task-state 投影与锚点解析", "deps": [], "status": "doing", "anchor": "req:R14" },
    { "id": "s2", "text": "checkpoint/resume 命令", "deps": ["s1"], "status": "todo", "anchor": "req:R15" },
    { "id": "s3", "text": "continuity 证书与校验", "deps": ["s2"], "status": "todo", "anchor": "req:R16" }
  ]},
  "decisions": [
    { "id": "D12", "status": "accepted", "text": "checkpoint 只钉指针不复制内容", "anchor": "adr:D12", "affects": ["file:lib/task-state.js"] }
  ],
  "openQuestions": [
    { "id": "Q1", "blocking": false, "text": "跨机同步时 cursor 回退如何呈现", "anchor": "evt:evt_5c02…#uncertain" }
  ],
  "attempts": [
    { "id": "X1", "outcome": "rejected", "text": "独立 sessions/<id>.md 作为任务真相", "reason": "形成双真值", "anchor": "evt:evt_44d9…#pitfalls" }
  ],
  "artifacts": [
    { "path": "docs/dev-notes/research/17-continuity-kernel.md", "sha256": "sha256:1b9e…", "anchor": "file:docs/dev-notes/research/17-continuity-kernel.md@sha256:1b9e…" }
  ],
  "filesInPlay": [
    { "path": "lib/task-state.js", "change": "added", "anchor": "file:lib/task-state.js@sha256:77aa…" }
  ],
  "nextActions": [
    { "id": "N1", "text": "实现 deriveTaskState 并接 memory-snapshot", "anchor": "state:next#1" }
  ],
  "causal": {
    "openEvent": "evt_0a11…", "lastCheckpoint": "evt_7b2c…", "resumeOf": "ckpt_1d40…",
    "frames": ["frame_ab12…"], "leases": ["lease_9f3c…"]
  },
  "gaps": [
    { "id": "G1", "kind": "missing-evidence", "text": "未跑真实模型续接实验", "accepted": true, "acceptReason": "本阶段只交付 stub 自测", "anchor": "evt:evt_7b2c…#gaps" }
  ],
  "budget": { "pinnedTokens": 820, "frameTokens": 5410, "cost": null }
}
```

## 3. Checkpoint / Resume 协议

### 3.1 状态机

`created → running ⇄ checkpointed`；`running → blocked ⇄ running`；`checkpointed → completed | abandoned`。仅显式事件触发迁移；`checkpoint` 不改写事实，只追加 `[checkpoint]` 事件。`checkpointId = "ckpt_" + sha256(canonical({taskId, cursor, sourceSnapshotHash, profileId, capsuleHash})).slice(0,16)`，同输入重放得到同一 ID，去重后不重复写 T-block。

**何时 checkpoint**：(a) 用户/agent 显式 `session checkpoint`；(b) 里程碑（acceptance 达成、新增 ADR、合并子智能体结果后）；(c) 宿主在压缩前调用 `session checkpoint --reason pre-compaction`——这是用户**预先配置**的钩子动作，不是静默写盘；未配置时只读命令打印恢复提示；(d) 子智能体 `agent result` 合并进真相后，投影自动反映，无需额外复制。

### 3.2 Resume 伪代码与 STOP 条件

```text
resume(file.ctxsession.md, profile, answers?):
  doc = parse(file)                                  # frontmatter + capsule + questions + cert
  assert sha256(canonical(doc.capsule)) == doc.capsuleHash       else STOP TAMPERED
  assert doc.schema == "ctxsession/v1" && projection 已知        else STOP UNSUPPORTED_SCHEMA
  snap = memorySnapshot()                            # lib/memory-snapshot.js
  st   = deriveTaskState(doc.taskId, snap)           # 纯函数，零写入
  if st.causal.lastCheckpoint != doc.checkpointId:
      d = whatChanged(doc.snapshotHash, snap)
      if 变化触及 pinned 义务或锚点消失 → STOP STALE_SESSION / PINNED_DRIFT
      else → 继续，diff 全量列出（ASK 级提示）
  if heads(st).length > 1 → STOP TASK_FORKED（列出各 head，要求 --from 选择）
  frame = compileFrame(st, profile)                  # lib/context-capsule.js
  if pinnedTokens > usableBudget → STOP PINNED_OVER_BUDGET（绝不裁剪 pinned）
  diff  = frameDiff(doc.frameId, frame)              # added/removed/recompiled/omissions
  if diff.removed ∩ pinned ≠ ∅ → STOP PINNED_LOST（编译器缺陷，拒绝出帧）
  qs    = deriveControlQuestions(st)
  if answers: cert = verifyContinuity(qs, answers, snap, st, frame)
              cert.result != pass → ASK/STOP CONTINUITY_FAILED（逐题列出）
  return { frame, diff, questions: qs, certificate: cert ?? PENDING }
```

`resume` 默认只读；`--record` 才追加 `[resume]` 事件，幂等键 `ckptId+actor+profile`，重放返回同一 `eventId`。

### 3.3 并发、分片与 handoff 兼容

- 与 Agent Fabric 的关系：任务状态**从不直接写**。agent 经租约写分片日志（`journal-event/v1`），合并为 T-block 后投影才变化。`agent-lease` 的 `claims` 含 `task:<id>` 保证单写者；只读 resume 可多模型并发。若两个 head 来自同一父 checkpoint（两个模型各自续接）→ `TASK_FORKED`，不自动合并；可选 `scenario-overlay` 推演后由人裁决。
- 跨机同步：比较 `sourceSnapshotHash` 与文件 `sha256`；不一致只报差异，不修补。cursor 回退视为 stale。
- `handoff` v1→v2：`handoff.md` 默认输出字节不变；`handoff --format v2` 才输出 frontmatter+task-state 引用，作为 opt-in 的"渲染视图"。旧读取路径（`lib/parser.js`、`lib/validator.js` 的 `handoff-stale` 规则、`lib/handoff-path.js`）原样保留；`session resume --from handoff.md` 仅作为引导，不把旧文件当胶囊。

## 4. Continuity Certificate `continuity-certificate/v1`

### 4.1 控制问题派生（确定性）

| 题类 | 来源 | `expectedAnchors` | 规则 |
|---|---|---|---|
| `hard-constraint` | 全部 pinned 义务 + `absolute.md` 红线 | 对应 `abs:*` / `adr:*` | 每题必答，至少引用组内 1 个 |
| `decision` | 状态 accepted 且 affects 命中 `filesInPlay` 的 ADR | `adr:*` | 引用决策及其理由锚点 |
| `open-question` | blocking 的 `openQuestions` | 题源锚点 | 须引用并标明"未决" |
| `failed-attempt` | `attempts.outcome ∈ {failed, rejected}` | 失败 T-block | 防止重走被否决方案 |
| `next-step` | 最近 checkpoint 的 `nextActions` | `state:next#*` / `evt:*` | 引用下一步来源 |

同快照+同任务过滤 → 题目字节确定；按 `(kind 优先级, anchor)` 排序，稳定 ID `q1..qn`。

### 4.2 证书结构与校验规则

```json
{
  "schema": "continuity-certificate/v1",
  "certificateId": "cert_51ab…",
  "taskId": "task_9c1e4b7a2f03",
  "checkpointId": "ckpt_3e8a…",
  "frameId": "frame_ab12…",
  "snapshot": { "sourceSnapshotHash": "sha256:5d0c…" },
  "profile": { "id": "model-b", "contextWindow": 128000, "tokenizer": "est-v1" },
  "model": { "name": "…", "adapter": "stub|mcp|cli", "callId": "…" },
  "questions": [
    { "id": "q1", "kind": "hard-constraint", "text": "本次改动不可违反哪些红线？",
      "sourceAnchors": ["abs:A1", "abs:A4"], "expectedAnchors": ["abs:A1", "abs:A4"], "minCitations": 1 }
  ],
  "answers": [
    { "questionId": "q1", "text": "不得新建任务真相文件；读命令零写入。",
      "citedAnchors": ["abs:A1", "abs:A4"], "answerHash": "sha256:…" }
  ],
  "verification": {
    "result": "pass",
    "checks": [
      { "rule": "COVERAGE", "ok": true }, { "rule": "ANCHOR_EXISTS", "ok": true },
      { "rule": "ANCHOR_IN_SCOPE", "ok": true }, { "rule": "GROUP_COVER", "ok": true },
      { "rule": "CITATION_EXPOSED", "ok": true }, { "rule": "HASH_BIND", "ok": true }
    ],
    "failures": []
  },
  "semanticReview": null,
  "issuedAt": "2026-12-19T10:00:00+08:00",
  "issuer": "tool:contextpocket"
}
```

校验规则：`COVERAGE` 每题有答；`ANCHOR_EXISTS` 引用锚点在快照可解析（否则 `ANCHOR_NOT_FOUND`）；`ANCHOR_IN_SCOPE` 属于本任务证据集而非他任务/他口袋（`ANCHOR_OUT_OF_SCOPE`）；`GROUP_COVER` 每组 `expectedAnchors` 命中数 ≥ `minCitations`；`CITATION_EXPOSED` 引用锚点必须出现在本次帧的暴露账本（`lib/context-capsule.js` 的块清单），引用从未给过的锚点记 `CITATION_NOT_EXPOSED`——这能抓住"凭旧记忆编造"；`HASH_BIND` 证书绑定 `frameId/checkpointId/snapshotHash/profile/model`，任一变化即失效；答案文本为空判 fail。

**诚实边界**：以上全是结构性验证。不可验证的是：模型是否真的理解、答案语义是否与锚点一致、后续行为是否遵守、引用是否"口是心非"。这些只能由人或有记录的评审完成，写入 `semanticReview: {by, verdict, notes, anchor}`，工具**不**把它并入自动 `pass`。证书名称与输出文案必须写明"citation-valid continuity check"，不写"理解证明"。

### 4.3 真实模型实验设计（未跑不宣称）

- 适配器：`stub`（脚本化答案，只测管线与全部失败分支）+ `mcp`/`cli`（真实模型）。
- 设计：3 臂（纯摘要 handoff / task-state / task-state+证书），任务 n≥24，均插入一次模拟压缩；指标：pinned 义务违背率、被否决方案重试率、锚点伪造率、额外 token 占比；盲评语义保留度。
- 预注册假设与阈值；stub 结果只能声明"管线正确"，不得外推成功率。若摘要臂无显著劣势，则本部件主张被证伪。

### 4.4 与 Coverage Certificate（11）的区别

Coverage 是**供给侧**：编译出的帧是否包含全部 pinned/必需页、omissions 是否逐项有据（输入→帧）。Continuity 是**续接侧**：接棒者回答控制问题时是否引用了义务/决策/失败尝试（帧→答案）。二者都结构可验，组合 `Coverage ∧ Continuity` 仍不推出"语义正确"；但可把故障分开：漏给是编译器 bug，没引用是续接失败。

## 5. 跨模型重编译与协作

`profile` 字段：`{id, contextWindow, reservedOutput, tokenizer: "est-v1", tools[], layout: "md|xml", pinnedMaxRatio}`。规则：

1. `pinned = obligations.pinned ∪ absolute 红线 ∪ blocking openQuestions ∪ 未满足 acceptance`；先算 pinned 预算。
2. `pinnedTokens > usableBudget` → `STOP PINNED_OVER_BUDGET`；`pinnedTokens > usableBudget × pinnedMaxRatio` → `ASK`（要求更大窗口或拆任务）。
3. 非 pinned 页按固定优先级填充：当前计划/失败尝试 > 决策理由 > filesInPlay > artifacts > 历史；被裁项逐条写入 `omissions: [{anchor, reason, tokens}]`。
4. 布局适配只改渲染不改身份：`capsuleHash` 对 canonical JSON 计算，不对渲染文本；`--diff` 输出 `pinnedLost`（恒为 0，断言）、`added`、`removed`（必为 omissions 子集）、`recompiled`（同锚点不同布局）、`omissions`。
5. 证据强度不因换模型降级；弱证据（user-report）不得支撑 GO。

多模型协作：主模型持写租约；评审模型只拿只读切片（义务+决策+diff+控制问题）并回传证书，不写盘；实现子智能体按 `agent-lease.scope.files` 拿任务状态切片，结果经 `agent-result/v1` 合并为 T-block 后再投影。每次交接边界（A→B、A→子、子→A）各出一份证书。

`session resume --profile model-b --diff` 的 diff 输出示意（只列结构，不含模型自由文本）：

```text
checkpoint: ckpt_3e8a (ok, snapshot 一致)
pinned:     3/3 保留, 0 丢失
added:      adr:D13 (评审模型需知), evt_9a0c#failure
removed:    evt_31f2#history (非 pinned)
omissions:  [{anchor:"evt_31f2#history", reason:"budget", tokens:1420}]
recompiled: abs:A1 (md→xml 布局), filesInPlay: lib/task-state.js
questions:  q1..q5 (q5 新增, 源自 adr:D13)
verdict:    RESUME-READY（待 --answers 校验）
```

若 `omissions` 中出现任何 pinned 锚点，工具直接报 `PINNED_LOST` 并拒绝输出帧；若窗口连 pinned 都放不下，则在调用模型前 `STOP`，不产生任何半截帧或静默降级。

`.ctxsession.md`（可移植）：

````markdown
---
schema: ctxsession/v1
taskId: task_9c1e4b7a2f03
checkpointId: ckpt_3e8a…
sourceSnapshotHash: sha256:5d0c…
projection: task-state/1
profile: model-b
capsuleHash: sha256:…
certificateHash: sha256:…
---
## Resume
先执行 `session resume --from <file> --profile <id> --diff`；逐题回答控制问题并附锚点；
`session continuity --answers` 通过后方可开工；遇到 STOP 不得跳过。
## Task State
```json
{ "schema": "task-state/v1", "…": "…" }
```
## Control Questions
- q1 [hard-constraint] … expected: abs:A1, abs:A4
## Certificate
（可选，附上份证书哈希）
````

与 `.ctxpack.md`（一次性编译的上下文页，无生命周期）和 3.12 proof packet（主张-证据包）的关系：`.ctxsession.md` 引用快照与 proof packet 哈希，不复制证据；`.ctxpack.md` 可内嵌胶囊引用；三者都不成为新真值。

## 6. 抗压缩、抗漂移、上下文债务

- **单会话多次压缩**：每个压缩点前 `session checkpoint --reason pre-compaction`；压缩后先 `session resume` 重建帧。模型自己的摘要只可作 `--hint` 传入，标记 `untrusted`，永不进入 task-state；对 hint 中出现的锚点做 lint，未知锚点报 `SUMMARY_ANCHOR_UNKNOWN` 警告。
- **检测忽略约束**：暴露账本回答"模型当时拿到没有"；输出校验回答"它引用了什么"。若 pinned 义务已暴露却被违反 → 记 `CONSTRAINT_IGNORED`（由测试/CI/用户观察确认，**不假装读心**）；若未暴露 → 是 `Coverage` 失败而非模型问题。区分三者：未暴露 / 暴露未引用 / 引用但语义错。
- **抗漂移**：无模型摘要，确定性编译；同快照+同 cursor → 同字节；两次 checkpoint 间差异只能来自新事件，由 `what-changed/v1` 给出。
- **上下文债务闭环**：`gaps` 未接受且 blocking → preflight `STOP`，非 blocking → `ASK`；`session gap accept --id G1 --reason … --scope …` 显式记录接受理由。`task-outcome/v1.missingEvidence` 自动映射为 gaps；完成时若仍有已接受 gap，产出 `maintenance-proposal/v1` 跟进项；acceptance 的 `met` 需要 `ci-artifact`/`tool-observed`/`user-report` 分级证据，弱证据不得单独支撑 GO。

## 7. 与现有内核接法

| 现有模块 | 复用方式 |
|---|---|
| `lib/memory-snapshot.js` | `sourceSnapshotHash`、投影版本；读命令零写入契约 |
| `lib/context-capsule.js` / `lib/budget.js` | 帧编译、pinned/omissions、暴露账本 |
| `lib/handoff-path.js`、`lib/validator.js` | 复用 stale 规则与路径；旧 handoff 不改 |
| `lib/what-changed.js` 对应能力（`what-changed/v1`） | checkpoint 间 diff、resume 的 stale 明细 |
| `lib/task-outcome.js` | acceptance 闭环、missingEvidence→gaps、来源分级 |
| `lib/scenario-overlay.js` | 分叉/裁剪方案推演（只读模拟，不写真相） |
| `lib/preflight.js` | 见下表 |

preflight 增量：无 session 时行为完全不变；存在 stale session 且变化触及 pinned → `STOP`；仅非 pinned 变化 → `ASK`；未接受 blocking gap → `STOP`；控制问题未答/证书 fail → `ASK`；默认 handoff/pack 输出做黄金字节差分测试保证不变。

## 8. 失败模式与测试

| # | 场景 | 期望 |
|---|---|---|
| T1 | 快照变化触及 pinned 后 resume | `STALE_SESSION` / STOP，列出变化锚点 |
| T2 | 派生条目锚点缺失 | 条目被丢弃并记 `GAP(UNANCHORED)`，不进状态 |
| T3 | 控制问题漏答 | `CONTINUITY_FAILED`，逐题列出缺题 ID |
| T4 | 答案引用伪造锚点 | `ANCHOR_NOT_FOUND` |
| T5 | 引用他任务/他口袋锚点 | `ANCHOR_OUT_OF_SCOPE` |
| T6 | 换小窗口模型裁掉 pinned | `PINNED_OVER_BUDGET` 或 `PINNED_LOST`，STOP |
| T7 | 压缩前未 checkpoint | resume 报最后 checkpoint 落后，ASK/STOP |
| T8 | 两个模型从同一 checkpoint 各自续接 | `TASK_FORKED`，要求选 head |
| T9 | 跨机同步哈希不一致 | `TAMPERED` / 快照不一致，不修补 |
| T10 | 证书哈希被改 | `CERT_TAMPERED`，失效 |
| T11 | 同参数 `--record` 重放 | 幂等，只写一条事件 |
| T12 | 旧 handoff.md 读取 | 与基线字节一致 |
| T13 | summary hint 含未知锚点 | 仅警告，不进入状态 |
| T14 | 引用未暴露锚点 | `CITATION_NOT_EXPOSED` |

属性测试：确定性（同输入同字节）；锚点闭包（所有派生项锚点可解析）；pinned 单调（重编译永不减少 pinned）；证书健全性（pass ⇒ 所有引用 ∈ 快照 ∩ 暴露集且全覆盖）；omissions 划分（`in = out ⊎ omitted`）；读命令零写入；重放幂等。

## 9. 批判与最小切片

**只是更好的 handoff？** handoff 是无生命周期、无校验的渲染文档；task-state 是可寻址对象：状态机、cursor、pinned 不变量、续接握手。诚实地说，约七成价值来自"锚点化任务状态"，证书与跨模型重编译才是增量。

**相对 durable execution（Temporal/Restate）**：它们重放确定性工作流代码与副作用日志，保证 exactly-once、定时器、重试；LLM agent 的推理不是可重放代码，我们不声称执行重放。增量在于：以证据锚点保留**义务/决策/失败尝试**，面向任意模型重编译帧，并用结构证书校验续接；无服务器、文件即真值、离线。短板同样明确：无 exactly-once、无定时器、无自动重试。

**相对 LangGraph checkpointer**：按 thread 序列化图状态，假定状态由图可信写入；无外部真相的 stale 语义、无证据锚点、无跨模型重编译与证书。**相对 Claude Code memory/compaction**：模型撰写的摘要与记忆，无结构校验；我们确定性、可哈希、可差分，但需要用户做任务标签与显式 checkpoint 的纪律。

**若只保留 3 个特性**：① 锚点化、确定性投影的 `task-state/v1`（单真值、无摘要）；② 保 pinned、列 omissions、预算不足即 STOP 的跨模型重编译；③ 绑定快照/帧的 `continuity-certificate/v1` 结构校验。

**最小可用切片**：新增 `lib/task-state.js`（投影）与 `lib/continuity.js`（问题派生+校验），三个命令 `session checkpoint` / `session resume --profile --diff` / `session continuity --answers`，复用 snapshot/capsule/handoff/validator；全部 opt-in。

**可证伪主张**：C1 所有重编译测试中 pinned 丢失数为 0（确定性可验）；C2 在压缩基准上，锚点化恢复的义务保留率显著高于纯摘要（若差异不显著则核心主张证伪）；C3 证书拒绝 100% 伪造/越界锚点且接受全部合法 stub 答案；C4 额外 token 开销 ≤ 帧的 15%（超出则采纳失败）。

**最大风险**：证书剧场——把"引用有效"误当"理解并遵守"；以及锚点记账的仪式成本导致用户跳过 checkpoint。缓解：文案降级为"引用有效续接检查"、默认只读零配置、preflight 主动暴露债务、真实实验前不宣传成功率。

## 来源

- Anthropic, *Effective context engineering for AI agents*, 2025-09-29, https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Anthropic, *Building effective agents*, 2024-12-19, https://www.anthropic.com/engineering/building-effective-agents
- Claude Code Docs, *Memory*, 访问 2026-12-19, https://code.claude.com/docs/en/memory
- LangChain, *LangGraph persistence*, 访问 2026-12-19, https://docs.langchain.com/oss/python/langgraph/persistence
- Temporal, *Understanding Temporal*, 访问 2026-12-19, https://docs.temporal.io/evaluate/understanding-temporal
- Restate Docs, *Durable execution*, 访问 2026-12-19, https://docs.restate.dev/
- Zhang et al., *Recursive Language Models*, arXiv:2512.24601, 2025-12, https://arxiv.org/abs/2512.24601
- 仓库：`lib/memory-snapshot.js`、`lib/context-capsule.js`、`lib/event-id.js`、`lib/task-outcome.js`、`lib/handoff-path.js`、`lib/validator.js`、`lib/preflight.js`、`docs/PLAN-4.0.md`、`docs/handoff-scenario.md`、`docs/dev-notes/research/04-user-pain-points.md`、`06-frontier-research.md`
