# 12 · 记忆操作代数、因果日志与统一合并内核

> 日期：2026-12-19 ｜ 范围：`memory-op/v1` 操作语义、代数性质、因果日志、冲突分类学、Merge Kernel 统一接口，及其与 CP-EVENT / T-block / ChangeSet / belief/v1 / relation ledger / 3.11 并行投影的接法。
> 定位：**研究笔记，不是已实现能力**。把 `docs/PLAN-4.0.md` §4.3 的"分片日志 + 确定性合并"推进为可证明的代数契约，并指出一处应修改的设计（批内排序键）。不变量以 `docs/INVARIANTS.md` 为准。

---

## 0. 一页结论

1. 合并是**事件集合的纯函数**，不是操作序列的折叠：交换/结合/幂等由构造保证，排序只决定 T 号。
2. 操作分两半：**单调半**（断言、证据、标注、链接、测试记录）是并半格 join，可自动合并；**非单调半**（撤回、取代、改状态、审批、裁决）按目标的**因果极大值**解析（MV-Register）：唯一极大值生效，多个极大值且值不同即冲突，绝不选边。
3. 证据累积单调、信念判定非单调：内核只加证据边，belief/v1 的 verdict 永远重算、不落盘。
4. 因果用**闭合版本向量 `ctx`**，不依赖墙钟；`recordedAt` 只是元数据；`base` 快照哈希作读取集见证，可发现隐瞒依赖。
5. 冲突是一等输出：12 类语义冲突 + 2 类完整性异常，各有规则、裁决者与审计字段。
6. 同一 `merge(base, ops)` 服务子智能体分片、3.11 并行投影、工作区/多口袋/Hai 三个平面。
7. 边界：本地哈希链只防误改；"证明"是可重放不是零知识；晚到前驱不重写 T-block，只补偿或保持 pending。

---

## 1. 操作模型 `memory-op/v1`

### 1.1 对象与身份

| 对象 | 身份 | 来源内核 |
|---|---|---|
| T-block | `eventId`（稳定）+ `T<n>`（提交序号，仅显示） | `log.md` 追加 + CP-EVENT |
| Claim | `claimId`（创建时内容寻址） | belief/v1 节点 |
| Knowledge K / ADR / Requirement | 锚点 ID + 版本 | `knowledge.md` / `decisions.md` / `absolute.md` |
| Relation | 稳定端点对 `(from, to, type)` | 工作区关系账本 |
| Test / TaskOutcome | `testId`+`artifactHash` / `outcomeId` | task-outcome |
| Conflict | `conflictId = hash(target, sorted witness eventIds)` | `merge-conflict/v1` |
| ChangeSet | `changesetId` | memory-changeset |

操作即一条 journal 事件：`{ eventId, writerId, seq, ctx, base, leaseId, recordedAt, op }`，其中 `op = { kind, target, value, evidence[], anchors[], files[] }`。`eventId = "evt_" + sha256(canonicalJson({writerId, seq, ctx, base, op}))[:24]`：重试字节相同 → 同 ID；同 ID 异内容 → `EVENT_ID_CONFLICT`。

### 1.2 操作清单

| 操作 | 目标 | 语义要点 | 单调 | 并发不同值时 |
|---|---|---|---|---|
| `assert-note` | T-block | 观察/笔记/失败/问题；追加即记录 | 是（集合并） | 不冲突（身份不同） |
| `assert-claim` | Claim | 新建 Claim + anchors + 证据；无锚点只能 `inferred` | 是（新建） | `divergent-assert`（不合并为同一 Claim） |
| `add-evidence` | Evidence 边 | support/refute + 强度 + 来源 + 口袋 | 是（边集并） | 由 belief/v1 派生 `disputed`；跨域拒绝 |
| `annotate` | 任意对象 | 附注，按 annotation id 并集 | 是 | 不冲突 |
| `link` | Relation 边 | 端点必须存在且稳定 | 是 | 与并发 `unlink` → `relation-race` |
| `unlink` | Relation 边 | 观察删除：墓碑记录其见到的 add 标签 | 存储单调，可见性非单调 | 不自动 add-wins，报 `relation-race` |
| `correct` | T-block/Claim 文本 | 追加 `T<n>-fix` 修正块指向 `eventId` | 追加单调；派生态取因果极大 | `concurrent-correction` |
| `retract` | Claim/T-block/Relation | 墓碑 + 状态；不删证据 | 否 | 对并发断言/证据 **retract-wins**（INV-2 策略），证据留 orphan；复活须 `reopen` 审批 |
| `supersede` | Claim/ADR/K 笔记 | 指向新对象；旧对象 `superseded` | 否 | 同 old 不同 new → `supersede-fork` |
| `set-status` | Claim 生命周期 | active / needs-review / … 寄存器 | 否 | `status-race` |
| `propose-knowledge` / `propose-decision` | ChangeSet | 只生成提案，不改真相 | 是（提案集并） | 同基线 → `knowledge-divergence` / `decision-fork` |
| `approve` / `reject` | ChangeSet | 带 actor 的签署决定；策略是决定集合纯函数 | 否（策略求值） | 策略不可判定 → `approval-race` |
| `record-test` / `record-outcome` | Test / 任务结果 | 不可变运行记录，按 runId 并集 | 是 | 同 `(testId, artifactHash)` 或同 task 结果矛盾 → `outcome-contradiction` |
| `resolve-conflict` | Conflict | 选边/合成/驳回 + 理由，需权限 | 否 | 并发不同裁决 → 嵌套 Conflict |
| `claim-lease` / `renew` / `revoke` | Lease 账本 | **协调元数据，不入真相合并**，仅作校验 | — | 由 intent 重叠 + TTL 处理 |

### 1.3 单调与非单调的分界

- **单调**：贡献是并半格 `(P(U), ∪)` 的元素（事件 ID、边、墓碑集合）。合并即 join，天然交换、结合、幂等，不看顺序也不看因果。
- **非单调**：贡献是目标的写入值，合并要判定"谁更新"，只用因果偏序不用时间：**唯一因果极大值生效；多个极大值同值收敛、异值冲突**（MV-Register，不是 LWW）。
- 关键区分：`add-evidence` 加的是边（单调），`verdict` 是证据集合的纯函数（可随反驳边变化，但从不被写入）。因此"信念修订"不产生非单调写操作。

---

## 2. 代数性质

### 2.1 因果序

每个写者 `w` 的事件 `seq = 1,2,…` 连续；事件携带闭合版本向量 `ctx: Writer ⇀ N`，满足：(W1) `ctx(e)[w(e)] = s(e) − 1`；(W2) 闭合性——若 `s(x) ≤ ctx(e)[w(x)]`，则 `ctx(x) ≤ ctx(e)`（逐点）；(W3) 写者前沿更新 `F ← F ⊔ ctx(x) ⊔ {w(x) ↦ s(x)}`。

定义 **e₁ ≺ e₂ ⇔ s(e₁) ≤ ctx(e₂)[w(e₁)]**；在 W1–W3 下 ≺ 是严格偏序（传递性由闭合性给出），不可比即**并发**。`ctx` 是"声称的因果"，`base` 是独立的读取集见证（§4 异常 A2）。

### 2.2 定律表

| 分量 | 交换 | 结合 | 幂等 | 成立条件 |
|---|---|---|---|---|
| 单调分量（note/evidence/annotate/link/record-*） | ✓ | ✓ | ✓ | 按 `eventId` 去重；同 ID 异内容拒绝 |
| `unlink` 墓碑（OR-Set 观察删除） | ✓ | ✓ | ✓ | 墓碑携带观察到的 add 标签；并发 add 不被覆盖 |
| 非单调目标解析 `R_t`（correct/retract/supersede/set-status/resolve） | ✓ | ✓ | ✓ | `R_t` 只依赖事件集合与因果偏序；**基线必须保留每目标的极大值见证（winner eventId + ctx）**，只留值破坏结合律 |
| 审批策略（approve/reject） | ✓ | ✓ | ✓ | 策略是带签名决定集合的纯函数（如 2-of-3）；不可判定 → Conflict |
| LWW（`recordedAt`, eventId 取最大） | ✓ | ✓ | ✓ | 定律成立但**语义错误**：时钟偏斜时因果更晚的修正会输 |
| "后到覆盖"寄存器（fold 取最后） | ✗ | ✓ | ✓ | 批顺序改变胜者 |
| "retract 即删除证据" | ✗ | ✗ | — | 可见结果依赖合并顺序，且违反无静默丢失 |

结论：**合并是 `canonical(base)` 与事件集合 `set(O)` 的函数**，排序只用于稳定哈希与 T 号。增量结合律 `merge(merge(base,O₁),O₂) = merge(base,O₁∪O₂)` 的前提是基线保留极大值见证，而非只留解析后的值。

### 2.3 三个反例

1. **时钟偏斜**：e₁（10:00）撤回 C；e₂ 在 09:59 看到 e₁ 后写入 `correct`。LWW 选 e₂，撤回被"修正"回来，违反 INV-2；因果规则选 e₁。
2. **删除后重断言**：批 [assert, retract] 与 [retract, assert] 用集合差实现时结果不同，跨 clone 重放还会让已删对象复活。应以墓碑 + 因果极大值，可见性由纯函数重算。
3. **supersede 覆盖写**：A: C₀→C₁，B: C₀→C₂ 并发；map 覆盖静默丢一支；两个极大值 → `supersede-fork`，两支保留为候选。

### 2.4 因果序与提交序分离

- **提交序**（T 号、`log.md` 行序）= 合并者写盘顺序，只追加；**语义序** = 事件偏序 ≺，由 `ctx` 决定。
- 批内追加顺序建议改为 **Kahn 拓扑排序，零入度按 `eventId` 十六进制最小优先**：尊重因果、与输入顺序无关、不依赖时钟。`PLAN-4.0` §4.3.4 的 `(recordedAt, eventId)` 应降级为显示字段——同一事件集虽仍字节确定，但 T 号会随墙钟漂移且与因果序冲突。
- 跨批：先提交的批次先拿 T 号；后到的因果前驱拿更大的 T 号但语义位置不变（§6.3）。

---

## 3. 因果日志

### 3.1 事件与前沿

```json
{ "schema": "journal-event/v1",
  "eventId": "evt_9f3c…", "writerId": "ag_ab12cd34ef56", "seq": 7,
  "ctx": { "ag_ab12cd34ef56": 6, "ag_77aa0011bb22": 4, "human": 12 },
  "base": "sha256:<snapshotDigest>",
  "leaseId": "lease_…", "recordedAt": "2026-12-19T10:05:00+08:00",
  "op": { "kind": "add-evidence", "target": "claim_…", "value": {…},
          "evidence": ["…"], "anchors": ["log.md#T41"], "files": [] } }
```

- 分片：`inbox/agents/<writerId>.md`（沿用 PLAN-4.0），`seq` 在分片锁内分配，单次追加写。
- 前沿缓存 `.contextpocket/frontier.json = {writers:{…}, shardDigest:{w: hash(prefix)}}`：非真相，可由事件 + 账本重建；每次 `append`/`merge` 后更新。
- 版本向量而非纯父指针：每写者单链，`ctx` 只存"每写者最大 seq"，O(写者数)，跨 clone 不必遍历 DAG。

### 3.2 检测

- **并发**：`e₁ ⊀ e₂ ∧ e₂ ⊀ e₁`。仅当同一非单调目标出现多个极大值时产生语义冲突；单调分量并发无冲突。
- **因果覆盖**：`e₁ ≺ e₂` 则 `e₂` 的值胜出；`correct` 链同理取极大。
- **过期基线**：`e.base ≠ 当前快照摘要`。事件写集与基线之后的变更不相交 → `stale-base-ok` 自动合并；重叠 → `stale-overlap`，要求 rebase 重放。
- **墙钟**：`recordedAt` 只用于显示、租约过期校验（且明示本地不防篡改）与报告；不参与 ≺、胜者选择、T 号排序。

### 3.3 晚到前驱：pending 与试探视图

若 `ctx` 引用了本地尚未收到的事件（`deps(e) ⊄ base.seen ∪ O`），则无法判断 e 与其他事件是否并发：

- **单调分量**照常 join（并集不需要因果）；
- **非单调分量**进入 `pending`：留在分片与报告，不写真相、不参与胜者判定；前驱到齐后重算。
- 需要立即出计划时允许 `--assume-concurrent`，账本记 `forced-concurrency`，输出标 `tentative:true`，**不写入真相文件**。这比"把缺失前驱当作已见过"安全：后者会把真并发误判为有先后。
- 前驱补到后若会翻转已提交的非单调结果：内核不重写 T-block，只发 `causal-revision` 冲突，由 `correct`/`retract`/`supersede`/`resolve-conflict` 补偿（§6.3）。

### 3.4 无守护进程的维护与裁剪

无全局"事件已到齐"信号，裁剪只能以**已提交检查点**为界：

```
checkpoint = { schema:"journal-checkpoint/v1", coveredFrontier: F, stateDigest,
               resolved: { target → {value, witnessEventId, ctx, competingMaxima[]} },
               openConflicts: [...], tombstones: [...],
               shardDigest: {w: hash(acceptedEventIds ≤ F[w])}, prevCheckpointHash }
```

- `F` 覆盖的事件可归档；**未覆盖的绝不裁**；未决冲突见证、墓碑、`resolved` 的极大值见证永久保留。
- 休眠 clone 回归：事件若全被 `F` 覆盖，按 `shardDigest` 校验——前缀哈希一致则视为已吸收、仅去重；首个不一致的 `(w, seq)` → `writer-fork` 或 `history-mismatch`，不静默丢弃。
- 未被 `F` 覆盖且与检查点并发的事件照常合并；若不支配目标现有见证，进入冲突或竞争集合，不会覆盖。

---

## 4. 冲突分类学

| # | 冲突 | 触发 | 自动? | 规则与输出 | 裁决者 | 审计要点 |
|---|---|---|---|---|---|---|
| C1 | `divergent-assert` | 并发对同一主题给出不同断言/Claim 内容 | 否 | 两个候选 Claim 均保留并互链 `conflicts-with`；输出 Conflict | 父 Agent / 人 | 双方 eventId、ctx、base、锚点 |
| C2 | `retract-vs-assert` | `retract(C)` 与并发 `assert-claim`/`add-evidence` 指向同一 C | 规则自动 | 派生态保持 retracted（INV-2）；证据留 orphan 不删除；复活须 `reopen` 审批；输出 Conflict | 规则；人可 reopen | 记录被压制的证据 ID，防偷偷复活 |
| C3 | `concurrent-correction` | 两个 `correct` 并发指向同一 T-block/Claim | 否 | 两条修正均保留为 competingMaxima，不选边 | 父 Agent / 人 | 修正块 eventId、目标 eventId |
| C4 | `knowledge-divergence` | 并发编辑同一 K 笔记（重叠锚点） | 否 | 各生成 ChangeSet（带 base 哈希）；不自动文本合并 | 人 | base 哈希、hunk 摘要、审批记录 |
| C5 | `decision-fork` | 同 ADR 并发 `supersede`，或矛盾提案同基线 | 否 | 两支保留为 proposed；旧 ADR 不动 | ADR 所有者 / 人 | 提案 ID、取代链 |
| C6 | `approval-race` | 同一 ChangeSet 并发 approve 与 reject（或不同内容批准） | 仅策略可判定时 | 策略为决定集合纯函数；不可判定 → Conflict，ChangeSet 保持 pending | 策略 / 人 | 签署 actor、策略版本 |
| C7 | `cross-trust-domain` | 证据或 Claim 来自其他口袋/信任域 | 否 | 证据不入本域证据集；可降级为 `foreign-origin` 的 inferred 提案，须显式批准 | 人 | 来源口袋、域 ID、批准 op |
| C8 | `authority-breach` | scope 越界、readOnly 写入、租约过期/撤销后记录 | 拒绝 | 不写真相；事件留在分片与报告；过期前已记录者按 recordedAt 放行并标注 | 规则；父 Agent 可重新授权 | 租约 ID、scope 快照、判定时间 |
| C9 | `stale-overlap` | 基线过期且目标/文件与期间变更重叠 | 否 | 要求 rebase 后重提；不重叠则 `stale-base-ok` | 规则 | 基线摘要、重叠集合 |
| C10 | `orphan-ref` | 锚点/引用/关系端点不存在，或指向已撤回对象；unlink 目标不存在 | 否（不建幽灵节点） | 断言降级为 note；关系操作不生效并报告；不按名称自动重绑 | 父 Agent / 人 | 缺失引用、同名候选（仅供人看） |
| C11 | `outcome-contradiction` | 同 `(testId, artifactHash)` 同时有 pass/fail；同 task 并发 completed/failed 或工件不同 | 否 | 记录全保留；派生 test 状态 `contested`；result 信封不覆盖 | 重跑 / 父 Agent / 人 | runId、工件哈希、执行环境 |
| C12 | `relation-race` | 并发 `link` 与 `unlink` 同一边，或并发互斥关系 | 否 | 不做 add-wins；墓碑与并发 add 同时呈现为 Conflict | 父 Agent / 人 | 端点稳定 ID、墓碑观察标签 |

**两类完整性异常**（非语义分歧，但必须显式）：**A1 `writer-fork`**——同一 `(writerId, seq)` 出现两个 eventId（clone 恢复、agentId 复用），两者按 fork 限定 ID 接受，不按 `(w,seq)` 去重；**A2 `causal-anomaly`**——`base` 快照显示事件读取集已含 x，但 `ctx` 未含 x（隐瞒依赖或写者 bug），隔离为 Conflict；缺前驱则进 `pending`（§3.3）。A2 是"声明因果 + 读取集见证"双轨的价值：单靠自报 `ctx` 发现不了。

---

## 5. 统一合并内核

### 5.1 接口与契约

```
merge(base, ops[], kernelVersion) -> { state, conflicts, proofs }
  base = { snapshotDigest, frontier, seen, resolved, evidenceDigest, openConflicts }
  state = { 单调分量增量, resolved 更新, 待追加项, changesets, rejects, pending }
```

契约：(D1) 纯函数、零依赖、版本固定；(D2) 结果只依赖 `canonical(base)` 与 `set(ops)`，与输入顺序、重复次数无关；(D3) 每个输入事件恰落入 `applied | changeset | conflict | reject | pending` 之一，总数守恒；(D4) 任何非单调目标出现并发不同值，`conflicts` 必非空；(D5) `state` 不改写任何既有 T-block。

### 5.2 伪代码

```
function merge(base, ops, K):
  O = dedupeById(ops)                      # 同 id 异内容 → EVENT_ID_CONFLICT
  (O, rejects) = validate(O)               # schema / lease / scope / readOnly（C8）
  O = detectWriterFork(O ∪ base.knownDots) # A1：fork 限定 id
  poset = closure(O, base.seen)            # e1 ≺ e2 ⇔ e1.seq ≤ e2.ctx[e1.writer]
  pending = { e ∈ O | deps(e) ⊄ base.seen ∪ O }
  (mono, reg) = partition(O \ pending)     # 按 op.kind 分半
  Δ = {}; conflicts = []
  for (c, f_c) in monotoneComponents:      # note / evidence / annotate / link / record-*
      Δ[c] = join(base[c], { f_c(e) | e ∈ mono, kind(e) ∈ K_c })
  for (t, E_t) in groupBy(reg, target):
      Es = base.resolved[t].seen ∪ E_t
      M  = maximal(Es, poset)              # 因果极大值
      V  = { value(e) | e ∈ M }
      if |V| == 1: Δ[t] = { value: V, witness: max(M), ctx: ctx(max(M)), seen: Es }
      else:        conflicts += Conflict(t, M, base)     # 不选边
  for e in mono ∪ reg:                     # 语义与完整性检查
      if staleOverlap(e, base): conflicts += Conflict("stale-overlap", e)
      if hiddenDep(e, base):    conflicts += Conflict("causal-anomaly", e)
      if orphan(e, base):       conflicts += Conflict("orphan-ref", e)
      if crossDomain(e, base):  conflicts += Conflict("cross-trust-domain", e)
  order = topoKahn(appends, key = eventId) # 仅决定追加与 T 号
  proofs = { K, baseDigest, opsDigest: merkle(sortedIds(O)),
             ruleTrace: [ {rule, target, witnessIds} ], outputDigest }
  return { state: Δ + order + changesets, conflicts, proofs, rejects, pending }
```

`apply`：口袋级锁内校验 `currentSnapshotDigest == base.snapshotDigest`，否则 `PLAN_STALE`（重算 `merge` 即可）；通过后按 `order` 追加 T-block、写 ChangeSet、落 Conflict、追加账本项。回滚：未 apply 无副作用；已 apply 用补偿操作（`correct`/`retract`/`resolve-conflict`/反向 ChangeSet），不删 T-block、不改账本。

### 5.3 三个场景，同一内核

| 场景 | base | ops | 模式与要点 |
|---|---|---|---|
| ① 子智能体分片日志 | 当前真相快照 + frontier | 各 `inbox/agents/*` 未合并事件 | 完整模式；单 committer 串行 apply；未合并事件对普通读不可见 |
| ② 3.11 并行投影分片 | 上一检查点 + 源哈希 | worker 输出 `{key, value, inputHash, shardId}` | 只读"验证 + 并集"模式：投影不含非单调操作；key 按源哈希划分保证不相交；同 key 异值即 `projection-divergence`，**回退整键单线程重算**，不择一；worker 失败只重算其缺失键；输出按 key 排序，1/2/4/8 分片字节一致 |
| ③ 工作区/多口袋/Hai 团队 | hub 快照 | 各口袋 journal 中可跨域的**协调操作**（relation 提案、裁决、租约、ADR 提案） | 证据与 Claim 不跨域；跨域引用降级 `foreign-origin` 提案；同一冲突表与证明格式；Hai 以签名 actor 替换本地身份 |

### 5.4 证明对象

`merge-proof/v1 = { kernelVersion, baseDigest, opsDigest, eventIds[], ruleTrace[], outputDigest, prevLedgerHash }`。验证方式是**重放**：相同输入 + 相同内核版本重算 `outputDigest` 与 `ruleTrace`。它证明"结果按公开规则由这些输入得出"，不证明"输入完整"——扣留靠 `frontier`/收据对账暴露：每个写者可核对自己的 `(w, seq)` 是否被账本覆盖。

---

## 6. 与现有内核的接法

| 现有机制 | 接法 | 不得做的事 |
|---|---|---|
| CP-EVENT | 保留 `eventId` 为唯一身份；元数据增 `ctx`/`base`/`leaseId`/`op`（登记进 format-spec） | 不用 T 号做身份或外键 |
| T-block 追加 | 仅 append；`T<n>` 在 apply 时按拓扑序分配 | 不插入、不重排、不就地改写 |
| ChangeSet | 触及 `knowledge.md`/`decisions.md`/`absolute.md` 的操作只生成提案；`approve`/`reject` 是独立 op | 内核不自动批准 |
| belief/v1 | 只增证据边（删=墓碑）；verdict 重算；apply 前跑 `graph check`，违例即拒绝该计划 | 不把 verdict 写回原字段 |
| scenario-overlay | 纯函数反事实，属只读平面，复用场景 ② | 不把 overlay 结果当证据 |
| task-outcome | `record-outcome` 单调并入；矛盾走 C11 | 不用后到结果覆盖先前结果 |
| relation ledger | `link`/`unlink` 按稳定端点；`unlink` 观察删除 | 不按名称/相似度自动重绑 |
| memory-changeset / intent | 审批同上；租约与 intent 共用重叠 + TTL；intent 是协调数据，不入真相合并 | 不把租约状态写进真相文件 |
| merge-ledger.jsonl | 见 §6.2 | 不作为唯一防篡改手段 |

### 6.2 `merge-ledger.jsonl` 哈希链

```
entry = { seq, batchId, planHash, baseDigest, eventIdsDigest, appliedTIds[],
          changeIds[], conflictIds[], rejectIds[], pendingIds[], actor, kernelVersion,
          mergedAt, prevHash }
hash  = sha256(prevHash + "\n" + canonicalJson(entry))      # genesis prevHash = "0"×64
```

校验：(a) 重算链；(b) 抽查 `planHash` 输入重放 `merge` 比对 `outputDigest`；(c) 核对 `pendingIds` 是否被后续批次吸收或仍开放。本地链只防误改；**锚定**靠把链头哈希提交进 git（或 Hai 签名标签），否则能改链者也能重算整条链。

### 6.3 `log.md` 只追加与因果顺序

真相文件按提交序追加，语义序在事件元数据里，二者不矛盾：**真相 = 已提交事件集合 + 纯派生函数**，`log.md` 只是提交序的物化。晚到事件 L（因果早于已提交事件）：

1. 单调效果（note/证据/链接）直接并入派生层，不改任何 T-block 文本；
2. L 在 `log.md` 尾部获得新 T 号，但派生视图按 ≺ 放置其效果；
3. 若 L 会翻转已提交的非单调结果（正常不会：缺前驱即 pending 不提交，仅 `forced-concurrency` 或 `causal-anomaly` 时出现），内核发 `causal-revision` 要求补偿操作；原 T-block 与账本不动。

---

## 7. 属性测试与高危场景

必须的 property-based tests（随机写者、并发/因果/重复/丢包/时钟偏斜）：

- **P1 集合函数性**：打乱 `ops`、重复投递 → 同一 `outputDigest`。
- **P2 结合律**：`merge(merge(base,O₁),O₂) ≡ merge(base,O₁∪O₂)`（含见证保留）。
- **P3 守恒**：`applied + changeset + conflict + reject + pending = |set(ops)|`。
- **P4 因果支配**：非单调目标唯一极大值必选；并发异值必出 Conflict。
- **P5 无静默选边**：存在并发异值而 `conflicts` 为空则失败。
- **P6 CAS**：基线已变必 `PLAN_STALE`；重算与从新基线直接合并一致。
- **P7 T 号**：不复用、不回退、重放不重复追加。
- **P8 跨 clone**：两 clone 分合（A 先/B 先）→ 相同 state 摘要与冲突集。
- **P9 投影分片**：1/2/4/8 分片字节一致；随机杀 worker 回退一致；同 key 异值必回退。
- **P10 不变量**：输出通过 INV-1..4 或被解释为 Conflict。
- **P11 裁剪等价**：检查点合并 ≡ 全量历史合并（状态 + 未决冲突一致）。
- **P12 证明可重放**：按 proof 重算得 `outputDigest`；账本链校验通过。

三个最易错场景：

1. **并发撤回 vs 断言/证据**：单调半与非单调半交界。"retract-wins"须是显式策略并留 orphan 证据，否则要么复活已撤回 Claim（违反 INV-2），要么删证据（违反无静默丢失）；`reopen` 须独立审批。
2. **晚到前驱**：把缺失前驱当"并发"直接提交，真前驱到达会翻转胜者；当"已见过"则把真并发误判为有先后。只有 pending + tentative 不落真相 + `causal-revision` 三者同时成立才安全。
3. **同 writerId 分叉**：备份恢复的 clone 或复用的 agentId 产出同 `(w, seq)`、不同 eventId；按 `(w, seq)` 去重会静默吞一条。须按 eventId 去重、撞号报 `writer-fork`、用 `shardDigest` 校验前缀。

---

## 8. 批判：新在哪，不新在哪

**不新**：事件溯源、哈希链、CAS、MV-Register/OR-Set、冲突队列、内容寻址都是成熟件；"日志 + 冲突队列"本身不构成贡献。相对各家：

- **CRDT**：借单调半与并发暴露，但拒绝值级自动收敛——目标是"冲突可见"而非"一致"；不区分语义权威，不处理审批与证据域。
- **OT**：依赖中心服务器与变换函数，不适合离线文件与审批。
- **git merge**：按行合并文本，无语义、证据、审批；本内核按类型化操作合并，文件只是提交结果的物化。
- **数据库事务**：以锁/中止换可串行化；这里用"单 committer + CAS + 纯合并函数"替代中止，把中止变成冲突对象。
- **JTMS/ATMS**：Claim 证据集相当于 ATMS 的 label，但增加了并发来源、信任域、审批与合并证明；ATMS 不处理多写者并发与晚到事件。
- **AGM**：单主体修订公设；多主体无公认 entrenchment 排序，故本文刻意不做自动修订，只做证据累积 + 显式撤回 + 冲突外化，更保守也更可审计。

**真正的增量**（可被反例检验）：

1. **单调/非单调切分 + 因果极大值解析**：使"仅真正并发且值不同才冲突"成为定理（P4/P5），并发同值自动收敛；结合律要求基线保留见证，此细节决定正确性。
2. **证据与撤回的代数**：证据边集单调、verdict 纯派生、撤回是带策略的墓碑，orphan 证据保留；跨域证据不入本域并集。把"可审计的信念修订"落成操作集合，而非交给 LLM。
3. **声明因果 + 读取集见证双轨**：`ctx` 与 `base` 交叉校验发现隐瞒依赖（A2）；`coveredFrontier + shardDigest` 让无守护进程的裁剪与休眠 clone 回归可判定。
4. **携带证明的统一内核**：一个纯函数服务三个平面；`merge-proof/v1` 可重放、可对账扣留，把"合并"纳入与 frame/证据同级的可验证对象。

**最大风险**：语义层复杂度（12 类冲突 × 5 种去向 × 三平面）可能压垮零依赖实现与用户理解；建议 4.0 只做 C1/C2/C4/C8/C9/C11 + A1/A2，其余按 `pending-conflict` 保留，待 Hai 签名与角色落地后再补 C5/C6/C12。

---

## 来源

| 文献/资料 | 与本文章节 | URL | 日期 |
|---|---|---|---|
| Shapiro, Preguiça, Baquero, Zawirski, *Conflict-free Replicated Data Types*, SSS 2011 | §2、§8 | https://hal.inria.fr/inria-00609399 | 2011；访问 2026-12-19 |
| Shapiro, Preguiça, Baquero, Zawirski, *A comprehensive study of Convergent and Commutative Replicated Data Types*, INRIA RR-7506 | §2.2 半格/交换性边界 | https://hal.inria.fr/inria-00555588 | 2011；访问 2026-12-19 |
| Preguiça, Baquero, Almeida, *Dotted Version Vectors: Logical Clocks for Optimistic Concurrency Control* | §3.1 点/版本向量 | https://arxiv.org/abs/1011.5808 | 2010；访问 2026-12-19 |
| Lamport, *Time, Clocks, and the Ordering of Events in a Distributed System*, CACM 21(7) | §2.1、§2.4 | https://doi.org/10.1145/359545.359563 | 1978；访问 2026-12-19 |
| Kleppmann, Beresford, *A Conflict-Free Replicated JSON Datatype*, IEEE TPDS | §2.1 MV-Register、§8 | https://arxiv.org/abs/1608.04493 | 2016/2017；访问 2026-12-19 |
| Kreps, *The Log: What every software engineer should know about real-time data's unifying abstraction* | §3.4、§6.3 提交序/语义序 | https://engineering.linkedin.com/distributed-systems/log-what-every-software-engineer-should-know-about-real-time-datas-unifying | 2013；访问 2026-12-19 |
| Chacon, Straub, *Pro Git — Git Internals: Git Objects* | §1.1、§6.2 内容寻址 | https://git-scm.com/book/en/v2/Git-Internals-Git-Objects | 访问 2026-12-19 |
| Laurie, Langley, Kasper, *Certificate Transparency*, RFC 6962 | §6.2 Merkle/审计锚定 | https://www.rfc-editor.org/rfc/rfc6962 | 2013；访问 2026-12-19 |
| Doyle, *A Truth Maintenance System*, Artificial Intelligence 12(3) | §8 JTMS | https://doi.org/10.1016/0004-3702(79)90008-0 | 1979；访问 2026-12-19 |
| de Kleer, *An assumption-based TMS*, Artificial Intelligence 28(2) | §8 ATMS | https://doi.org/10.1016/0004-3702(86)90032-9 | 1986；访问 2026-12-19 |
| Alchourrón, Gärdenfors, Makinson, *On the logic of theory change*, JSL 50(2)；SEP *Logic of Belief Revision* | §8 AGM | https://plato.stanford.edu/entries/logic-belief-revision/ | 1985；访问 2026-12-19 |
| 项目内：`docs/PLAN-4.0.md` §4.3、`docs/INVARIANTS.md`、`docs/dev-notes/research/03-multiagent-protocols-concurrency.md` | 全文 | 仓库内 | 2026-12-19 |

> 说明：外部文献为公开可查经典条目，链接为截至 2026-12-19 的稳定地址，未在本轮逐篇复核原文；文中"建议/应改为"均为研究意见，落地前需与 `PLAN-4.0.md` 及 schema 登记流程对齐。
