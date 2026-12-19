# 10 · Memory Compiler 与 Context IR（CIR）：把「上下文供给」做成可证明的编译

> 日期：2026-12-19 ｜ 角色：编译器架构 / AI 上下文系统 ｜ 状态：**设计研究，不是已实现能力**
> 范围：`docs/PLAN-4.0.md` 草案的 Memory Compiler 部件；并入原 3.11（扩展与代码级节点）与 3.12（跨工作区证明包）的可用部分。
> 基线：3.9.7；相关源码 `shared/context-capsule.js`、`shared/context-pack.js`、`shared/graph-query.js`、`shared/memory-ir.js`、`shared/context-contract.js`、`shared/node-graph.js`、`shared/merkle.js`、`shared/graph-receipt.js`、`lang/lib/context.js`。

---

## 0. 结论（TL;DR）

1. **「上下文供给是编译器」成立，但只有三条同时满足才不是改名**：① 语义层（义务 + 类型化节点）与目标后端（布局/序列化）分离；② 覆盖证明在布局前计算、可脱离编译器独立验证、布局不能改变覆盖集合；③ 编译是分阶段纯函数，可增量、可缓存、字节确定。
2. **CIR 不是 `context-capsule/v1` 的 JSON 换皮，也不是 Query IR 的扩展**：Query IR 回答「取哪些节点」，Capsule 回答「这次给什么、漏什么」，CIR 回答「**这次任务必须知道什么、每条义务由哪个带锚点的节点以何种强度解除、换一个模型/后端后这个集合是否仍成立**」。Capsule 降级为 CIR 的一个后端视图。
3. **核心新部件**：`ContextCompiler` / `IntentLowerer` / `ContextLinker` / `CoverageProver` / `LayoutEngine`；9 个 pass；一份 IR 生成 6 种后端。
4. **最大风险**：抽象过度与「IR 变第二真值」；止损线见 §7：若只有 prompt 一个真实后端，或覆盖证明依赖编译器内部才能验证，就放弃编译器抽象，回到 Capsule。

---

## 1. 批判与定位：现有四件东西差在哪

| 现有物 | 实际职责（源码依据） | 缺什么（相对「编译器」） |
|---|---|---|
| `pack` | 查询 → 检索（BM25 / 图快档 / opt-in 语义）→ 预算内文本或 JSON + audit（`shared/context-pack.js`、`shared/context-contract.js`） | 无类型化义务；无「覆盖」概念；单一 prompt 目标；无后端抽象 |
| `context-capsule/v1` | 一次任务的有预算、带锚点、带 omissions 的 7 区块胶囊；`buildCapsule` 一次性完成选择+排序+裁剪（`shared/context-capsule.js:53,320`；`docs/contracts/context-capsule.v1.md`） | ① 预算烘进构建，换预算/换模型重跑选择；② `hardConstraints` 只是区块，不是「必须被满足的义务」，无法表达证据强度门槛、测试覆盖义务、假设披露；③ 只有一个目标；④ 无分 pass 缓存；⑤ `complete` 是布尔，不是可独立复核的证书 |
| Query IR | 图上的查询语言：`show/path/impact/timeline/diff/lint` + 8 个命名查询（`shared/graph-query.js:1234`） | 只描述「选哪些节点」，不描述任务必须知道什么，也不含有效性、强度、槽位、成本、理由链 |
| Yuan `context build` | 固定三层（0 Start here / 1 Facts / 2 Related）整段裁剪的 prompt 装配（`lang/lib/context.js`） | 单一目标、固定段落、无义务/证明/增量，只是渲染器 |
| `memory-ir/2` | 口袋断言的表示（claim/lineage/时间），供 review（`shared/memory-ir.js`） | 是「知识 IR」不是「任务上下文 IR」：不含任务需求、预算、模型与后端 |

**判断**：如果只是把 Capsule 的 7 个区块改名为 `cir.nodes[].slot`，那就是改名，应直接扩 Capsule。编译器抽象真正成立需要以下**新增语义**：

1. **需求面与供给面分离**：义务（obligation）由任务意图、红线、租约、策略确定性 lower 出来，**不依赖检索结果**；证据节点是供给；`discharges` 是证明匹配。Capsule 没有「义务」这个一等对象。
2. **覆盖在布局之前封口**：`CoverageProver` 在 `budget/layout` 之前确定 `covered / gap / debt`；`LayoutEngine` 只能裁剪**非 pinned 的自由裁量节点**，不能改变覆盖集合。于是「换模型不换覆盖」成为可测试不变量（§5 P4），而不是口号。
3. **一 IR 多后端**：同一份 CIR 生成 prompt、frame、lease、续接胶囊、证明包、静态 AGENTS.md；后端差异只在布局与容量模型。
4. **可独立验证的证明**：证书绑定 `snapshotId + ruleVersion + intentDigest + profileDigest + 义务状态 + 入/出集合 + 输出哈希`；`verify` 不调用编译器内部，只读证书 + 快照 + 锚点重算。
5. **增量编译**：按源哈希 / 规则版本 / pass 版本的内容寻址缓存，自校验摘要，冷热结果字节一致。

**编译器的定义**：

- 输入 `CompileRequest = (intent, snapshot, profile, policy, backend)`；`snapshot` 复用 `shared/memory-snapshot.js` 的 `snapshotId / memoryDigest / graphRoot`；`policy` 含 `ruleVersion`、pin 规则、强度门槛；`profile` 是用户配置（`model-profile/v1`）。
- 输出 `CompiledContext = { cir, layout, certificate, diagnostics, contextDigest }` 或 `Stop(diagnostics)`（`verdict: STOP` 时仍产出证书，列出全部未解义务与原因）。
- 不变量：**C1 真值非创造**（CIR 不产生无锚点/无来源的文本）；**C2 义务完备**（`must` 义务必属 covered / gap / accepted-debt 之一，covered 必须有到有效锚点的 discharge 证明）；**C3 预算安全**（pinned 永不裁剪，放不下即 STOP）；**C4 确定性**（同输入同字节）；**C5 模型档案不变性**（covered 的 must 集合与 profile 无关）；**C6 后端不干涉**（布局不改覆盖证书，有损变换只作用于自由裁量节点且显式声明）；**C7 可重建**（CIR、缓存、证书全是派生数据，删除不丢事实）。

---

## 2. CIR 规范（`cir/v1`）

### 2.1 设计原则

- **编译期 IR，不是真相，不是图**：CIR 只存在于一次编译的内存与可选调试导出（`.contextpocket/cache/cir/`，派生、可删、不进快照哈希）。CIR 专有边（`discharges`、`derived-from`、`excluded-by`）**永不写回** `node-graph`。
- **双平面**：义务平面（demand）与节点/边平面（supply），用 `discharges` 连接。
- **节点身份**：`cn_` + `sha256(kind + "\0" + 规范化文本 + "\0" + 锚点身份 + "\0" + 来源)` 前 20 位；不依赖顺序、时钟、随机数。文本规范化为 NFC + 换行归一 + 去首尾空白。
- **锚点**：原样复用 `source-anchor/v1`（`pocket/file/block/eventId/span/sourceHash/excerptHash`，见 `docs/contracts/source-anchor.v1.md`）。

### 2.2 节点类型、槽位与「解除资格」

| kind | 映射槽位（Capsule 兼容后端） | 典型来源 | 强度上限 | 可解除的 must 义务 |
|---|---|---|---|---|
| `constraint` | `hardConstraints` | `absolute.md` 红线、`[veto]`、租约硬约束 | `confirmed` | `constraint` |
| `requirement` | `decisions`/`hardConstraints` | `requirements.md`、任务验收 | `confirmed` | `constraint`/`decision` |
| `decision` | `decisions` | ADR、`decided-in` | `confirmed` | `decision` |
| `fact` | `directEvidence` | T-block、`memory-ir/2` claim | `confirmed`/`inferred` | `evidence`/`decision` |
| `assumption` | `assumptions`（新增） | 显式假设、`uncertain` | `inferred` | 仅 `disclosure`（不得当事实） |
| `failure` | `gaps`/`hardConstraints` | 未解决 `[failure]` | `confirmed` | `failure`（要求被披露或已关闭） |
| `procedure` | `directEvidence` | `state.md`、已知坑 | `confirmed` | `procedure` |
| `evidence` | `directEvidence` | 源文件/提交/测试结果 | `confirmed`/`weak` | `evidence` |
| `test` | `testsAndFiles` | 3.11 测试摄入（JUnit/TAP/coverage） | `confirmed`（仅摄入结果）；声明恒 `weak` | `test` |
| `symbol` | `testsAndFiles` | 3.11 符号 provider | 恒 `weak` | `symbol`（弱证明，须记 `weak`） |
| `conflict` | `conflicts` | 双向 `refutes`、开放冲突 | `disputed` | 不解除；阻塞 `evidence` 义务 |
| `hypothesis` | `gaps` | 未锚定文本、scenario overlay | 恒 `hypothetical` | 永不解除 |
| `question` | `gaps` | `[open-question]`、缺失证据 | — | 不解除 |

未知 kind 一律落为 `note`（不映射槽位、不解除 must）。**无有效锚点的候选只能成为 `hypothesis` 或 `question`**，与既有「没有来源的文本连被引用资格都没有」一致。

### 2.3 边与属性

- **复用 v4 词汇**：`supports`、`refutes`、`supersedes`、`corrects`、`affects`、`verifies`、`violates`、`depends-on`、`implements`、`decided-in`。
- **CIR 编译期边**：`discharges`（义务 → 节点）、`derived-from`（节点 → 节点/查询）、`conflicts-with`（候选 v5 词汇，仅编译期）、`excluded-by`（节点 → 排除原因）。编译期边不落盘为图事实。
- **节点属性**：`id, kind, slot, text, polarity(pro|con), modality(must|should|may), strength(confirmed|inferred|disputed|weak|hypothetical|imported), status(active|superseded|closed|stale), temporal{recordedAt, validFrom, validTo, asOf}, trust{domain, level}, anchors[], origin{source, ref, providerId?, providerDigest?}, lineage[], cost{bytes, tokens}, reason`。
- **义务属性**：`id, kind, modality, statement, source(absolute|requirement|lease|intent|policy|redaction), threshold{minStrength?, minSources?, tests?}, status(pending|covered|partial|gap|debt)`。

### 2.4 任务意图与模型档案如何进入 IR

- `task-intent/v1`：`{ schema, taskId?, goal, taskKind: fix|implement|research|review|..., role, acceptance[], scope{files[], pockets[], readOnly[]}, constraints[], asOf?, unknown[] }`。`IntentLowerer` 用封闭模板把意图降为义务：`goal+taskKind` 生成 `evidence`/`decision` 义务；`acceptance[]` 生成 `test`/`evidence` 义务；`constraints[]` 必须带锚点或标 `caller-supplied`（来源 `intent`/`lease`，信任域受限）；`absolute.md` 红线由策略强制注入为 `must constraint`，意图**不能覆盖**。
- `model-profile/v1`：**只进入 `budget/layout`**，不进入 `lower/resolve/link/cover`。字段：`id, contextTokens, effectiveTokens, safetyRatio, costModel(codepoint-v1), supportsTools, supportsAnchors, jsonOnly, prefersCompact`。档案是用户配置，仓库不硬编码厂商窗口；`effectiveTokens ≤ contextTokens`；未知 profile 报 `PROFILE_INVALID`，不静默回退（可由调用方显式给 `--budget`）。

### 2.5 JSON Schema 骨架（draft 2020-12，节选）

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "cir/v1",
  "type": "object",
  "additionalProperties": false,
  "required": ["schema", "snapshot", "intent", "profile", "obligations", "nodes", "edges", "discharges", "diagnostics"],
  "properties": {
    "schema": { "const": "cir/v1" },
    "snapshot": { "type": "object", "required": ["snapshotId", "graphRoot", "memoryDigest"],
      "properties": { "snapshotId": {"type":"string"}, "graphRoot": {"type":"string"}, "memoryDigest": {"type":"string"} } },
    "intent": { "type": "object", "required": ["intentDigest", "taskKind", "goal"] },
    "profile": { "type": "object", "required": ["id", "profileDigest", "effectiveTokens"] },
    "obligations": { "type": "array", "items": { "$ref": "#/$defs/obligation" } },
    "nodes": { "type": "array", "items": { "$ref": "#/$defs/node" } },
    "edges": { "type": "array", "items": { "$ref": "#/$defs/edge" } },
    "discharges": { "type": "array", "items": { "$ref": "#/$defs/discharge" } },
    "diagnostics": { "type": "array", "items": { "$ref": "#/$defs/diagnostic" } }
  },
  "$defs": {
    "obligation": { "type": "object", "additionalProperties": false,
      "required": ["id", "kind", "modality", "statement", "source", "status"],
      "properties": {
        "id": {"type":"string","pattern":"^ob_[0-9a-f]{16}$"},
        "kind": {"enum":["constraint","decision","evidence","failure","procedure","test","symbol","assumption","disclosure","redaction"]},
        "modality": {"enum":["must","should","may"]},
        "statement": {"type":"string","minLength":1},
        "source": {"enum":["absolute","requirement","lease","intent","policy","redaction"]},
        "threshold": {"type":"object","additionalProperties": false,
          "properties": {"minStrength":{"enum":["confirmed","inferred","weak"]},"minSources":{"type":"integer","minimum":1},"tests":{"type":"boolean"}}},
        "status": {"enum":["pending","covered","partial","gap","debt"]}
      } },
    "node": { "type": "object", "additionalProperties": false,
      "required": ["id","kind","text","strength","status","anchors","origin","cost"],
      "properties": {
        "id": {"type":"string","pattern":"^cn_[0-9a-f]{20}$"},
        "kind": {"enum":["constraint","requirement","decision","fact","assumption","failure","procedure","evidence","test","symbol","conflict","hypothesis","question","note"]},
        "slot": {"enum":["hardConstraints","directEvidence","decisions","testsAndFiles","conflicts","gaps","assumptions","omissions",null]},
        "text": {"type":"string"}, "polarity": {"enum":["pro","con"]},
        "strength": {"enum":["confirmed","inferred","disputed","weak","hypothetical","imported"]},
        "status": {"enum":["active","superseded","closed","stale"]},
        "temporal": {"type":"object"}, "trust": {"type":"object"},
        "anchors": {"type":"array","minItems":0,"items":{"type":"object"}},
        "origin": {"type":"object","required":["source"]},
        "lineage": {"type":"array"}, "cost": {"type":"object","required":["bytes","tokens"]},
        "reason": {"type":"string"}
      } },
    "edge": { "type": "object", "additionalProperties": false,
      "required": ["type","from","to"],
      "properties": { "type": {"enum":["supports","refutes","supersedes","corrects","affects","verifies","violates","depends-on","implements","decided-in","discharges","derived-from","conflicts-with","excluded-by"]},
        "from": {"type":"string"}, "to": {"type":"string"}, "basis": {"type":"string"}, "strength": {"type":"string"} } },
    "discharge": { "type": "object", "additionalProperties": false,
      "required": ["obligation","by","proof"],
      "properties": { "obligation": {"type":"string"}, "by": {"type":"array","items":{"type":"string"}},
        "proof": {"enum":["direct","closure","weak","gap","debt"]}, "certificate": {"type":"object"} } },
    "diagnostic": { "type": "object", "additionalProperties": false,
      "required": ["code","pass","severity","message"],
      "properties": { "code": {"type":"string"}, "pass": {"type":"string"},
        "severity": {"enum":["error","warn","info"]}, "message": {"type":"string"}, "refs": {"type":"array"} } }
  }
}
```

### 2.6 完整例子（节选：修 `token refresh` 竞态，profile `small-8k`）

```json
{
  "schema": "cir/v1",
  "snapshot": { "snapshotId": "sha256:9f2c…", "graphRoot": "sha256:71ab…", "memoryDigest": "sha256:c0de…" },
  "intent": { "intentDigest": "sha256:4e1a…", "taskKind": "fix", "goal": "修复 refresh 竞态", "role": "implementer" },
  "profile": { "id": "small-8k", "profileDigest": "sha256:aa10…", "effectiveTokens": 6000 },
  "obligations": [
    { "id": "ob_1b2c3d4e5f607182", "kind": "constraint", "modality": "must",
      "statement": "token refresh 不得改变用户可见错误码", "source": "absolute", "status": "covered" },
    { "id": "ob_2c3d4e5f60718293", "kind": "failure", "modality": "must",
      "statement": "披露未解决的 [failure]：并发 refresh 会重复写 cookie", "source": "policy", "status": "covered" },
    { "id": "ob_3d4e5f6071829304", "kind": "decision", "modality": "must",
      "statement": "引用决定 refresh 单飞锁的 ADR-7", "source": "intent", "status": "covered" },
    { "id": "ob_4e5f607182930415", "kind": "evidence", "modality": "must",
      "statement": "refresh 行为有至少一条 confirmed 直接证据", "source": "intent",
      "threshold": { "minStrength": "confirmed", "minSources": 1 }, "status": "covered" },
    { "id": "ob_5f60718293041526", "kind": "test", "modality": "should",
      "statement": "覆盖 src/auth/refresh.js 的测试或标记 unknownCoverage", "source": "intent", "status": "gap" }
  ],
  "nodes": [
    { "id": "cn_0a1b2c3d4e5f60718293", "kind": "constraint", "slot": "hardConstraints",
      "text": "token refresh 不得改变用户可见错误码", "strength": "confirmed", "status": "active",
      "anchors": [ { "pocket": "api", "file": "absolute.md", "block": "T4", "span": [0, 32], "sourceHash": "sha256:12ab…" } ],
      "origin": { "source": "memory-ir", "ref": "claim:constraint:T4" }, "cost": { "bytes": 76, "tokens": 22 }, "reason": "hard-constraint" },
    { "id": "cn_1b2c3d4e5f6071829304", "kind": "decision", "slot": "decisions",
      "text": "ADR-7：refresh 使用单飞锁，不并发写 cookie", "strength": "confirmed", "status": "active",
      "anchors": [ { "pocket": "api", "file": "decisions.md", "block": "ADR-7", "sourceHash": "sha256:33cd…" } ],
      "origin": { "source": "memory-ir", "ref": "adr:ADR-7" }, "cost": { "bytes": 68, "tokens": 20 }, "reason": "decision-link" },
    { "id": "cn_2c3d4e5f607182930415", "kind": "failure", "slot": "hardConstraints",
      "text": "并发 refresh 会重复写 cookie（未解决）", "strength": "confirmed", "status": "active",
      "anchors": [ { "pocket": "api", "file": "log.md", "block": "T11", "span": [4, 48], "sourceHash": "sha256:44ef…" } ],
      "origin": { "source": "memory-ir", "ref": "claim:failure:T11" }, "cost": { "bytes": 64, "tokens": 18 }, "reason": "unresolved-failure" },
    { "id": "cn_3d4e5f60718293041526", "kind": "fact", "slot": "directEvidence",
      "text": "T11 复现：两个并发 refresh 均写入 Set-Cookie", "strength": "confirmed", "status": "active",
      "anchors": [ { "pocket": "api", "file": "log.md", "block": "T11", "span": [52, 120], "sourceHash": "sha256:44ef…" } ],
      "origin": { "source": "memory-ir", "ref": "claim:T11" }, "cost": { "bytes": 92, "tokens": 27 }, "reason": "direct-hit" },
    { "id": "cn_4e5f6071829304152637", "kind": "question", "slot": "gaps",
      "text": "src/auth/refresh.js 无已摄入测试结果（unknownCoverage）", "strength": "weak", "status": "active",
      "anchors": [ { "pocket": "api", "file": "log.md", "block": "T12", "sourceHash": "sha256:55aa…" } ],
      "origin": { "source": "provider", "ref": "test-select/v1" }, "cost": { "bytes": 72, "tokens": 21 }, "reason": "test-gap" },
    { "id": "cn_5f607182930415263748", "kind": "procedure", "slot": "directEvidence",
      "text": "state.md：refresh 前先检查 in-flight promise，再决定是否新建请求", "strength": "confirmed", "status": "active",
      "anchors": [ { "pocket": "api", "file": "state.md", "block": "Next", "span": [0, 44], "sourceHash": "sha256:66bb…" } ],
      "origin": { "source": "memory-ir", "ref": "state:next:1" }, "cost": { "bytes": 96, "tokens": 28 }, "reason": "procedure-link" }
  ],
  "edges": [
    { "type": "implements", "from": "cn_1b2c3d4e5f6071829304", "to": "cn_5f607182930415263748", "basis": "ADR-7" }
  ],
  "discharges": [
    { "obligation": "ob_1b2c3d4e5f607182", "by": ["cn_0a1b2c3d4e5f60718293"], "proof": "direct" },
    { "obligation": "ob_2c3d4e5f60718293", "by": ["cn_2c3d4e5f607182930415"], "proof": "direct" },
    { "obligation": "ob_3d4e5f6071829304", "by": ["cn_1b2c3d4e5f6071829304"], "proof": "direct" },
    { "obligation": "ob_4e5f607182930415", "by": ["cn_3d4e5f60718293041526"], "proof": "direct" },
    { "obligation": "ob_5f60718293041526", "by": [], "proof": "gap" }
  ],
  "diagnostics": [
    { "code": "TEST_COVERAGE_UNKNOWN", "pass": "cover", "severity": "warn",
      "message": "无已摄入测试覆盖 src/auth/refresh.js；须在输出中显式承担缺口", "refs": ["ob_5f60718293041526"] }
  ]
}
```

该例的 verdict 为 `ASK`（有 `should` 义务为 gap）；证书中 `covered = [ob_1..ob_4]`、`gaps = [ob_5]`、`omittedConstraintIds = []`。若 `small-8k` 装不下 pinned 集合，`budget` pass 直接 `STOP` 并给出 `HARD_CONSTRAINT_OVER_BUDGET` 与完整遗漏列表（与 `shared/context-contract.js` 的 `included + omitted = 全量` 同构）。

---

## 3. 编译流水线

### 3.1 九个 pass

| # | Pass | 输入 → 输出 | 确定性规则 | 失败/诊断码 | 可观测输出 |
|---|---|---|---|---|---|
| P1 | `lower` | intent + policy + lease → obligations + QueryPlan | 封闭模板；按 `(kind 序, id)` 排序；红线强制 `must`；意图约束须有锚点或 `caller-supplied` | `INTENT_INVALID`、`INTENT_CONSTRAINT_UNANCHORED`、`POLICY_UNKNOWN` | 义务计数与直方图、`queryPlanDigest` |
| P2 | `resolve` | QueryPlan + snapshot → candidates（带锚点/成本） | 只读快照真值图 + `runQuery`/命名查询；按锚点身份+规范文本去重；检索快档只进自由裁量候选并标 `origin` | `QUERY_INVALID`、`ANCHOR_MISSING`、`ANCHOR_STALE`、`SNAPSHOT_MISMATCH`、`PROVIDER_NONDETERMINISTIC` | 候选数、按查询命中数、去重数 |
| P3 | `link` | candidates + 图/lineage → 边、状态、有效窗口 | 以 `asOf` 切片；`supersedes/corrects` 关闭旧节点；`refutes` 双向成对否则告警；provider 边不超 `maxStrength`；边按 `(type, from, to)` 排序 | `SUPERSEDES_AMBIGUOUS`、`CONFLICT_UNPAIRED`、`STRENGTH_OVERFLOW` | 边类型计数、closed/superseded 数 |
| P4 | `type` | 节点 → 槽位、强度、资格 | 无锚点 → `hypothesis`；未知 kind → `note`；`symbol` 恒 `weak`；`conflict` 恒 `disputed`；信任域校验；按 id 排序 | `UNANCHORED_CLAIM`、`TRUST_DOMAIN_VIOLATION` | 每 kind/slot 计数、降级数 |
| P5 | `cover` | obligations × CIR → discharges + gaps + verdict | 匹配优先级：直接锚点 > 闭包（`supports/implements/verifies/constrains`，≤3 跳）> 弱证明；强度不满足 → `partial`；`must` 未覆盖 → gap，除非 `--accept-gap` 记 debt（带 actor+理由）；开放冲突阻塞 `evidence` 义务 | `HARD_OBLIGATION_UNCOVERED`、`EVIDENCE_TOO_WEAK`、`UNRESOLVED_CONFLICT`、`CONSTRAINT_OUT_OF_SCOPE`、`REDACTION_UNPROVEN` | 义务状态表、verdict、`coverageDigest` |
| P6 | `rank` | 自由裁量候选 → 全序 | 固定分量加权（相关度 `shared/rank.js`、强度、理由优先级、时间仅作显式分量）；同分按 id 码点序；无时钟/随机 | （info：`RANK_TIE`） | 每节点分数与分量 |
| P7 | `budget` | 全序 + profile → pinned/included/omissions | **先 pin 后预算**：解除 `must` 义务的节点与策略 pin 节点必入；pinned 超容量 → STOP；其余按序贪心；未入者写 `omissions[].reason` | `PROFILE_INVALID`、`HARD_CONSTRAINT_OVER_BUDGET`、`HARD_CONSTRAINT_OMITTED` | 字节/token 占用、裁剪列表、`fitDigest` |
| P8 | `layout` | included + profile + backend → 字节/JSON | 后端注册表封闭；pinned 全量渲染；有损变换只作用于自由裁量节点并标 `truncated: true`；结构校验 | `BACKEND_UNSUPPORTED`、`LAYOUT_INVALID`、`PINNED_TRUNCATED` | 输出字节、`layoutDigest`、有损清单 |
| P9 | `prove` | 全部 → 证书 + `contextDigest` + diagnostics | 规范化 JSON（键排序、码点序）；证书绑定快照/规则/意图/档案/义务/入出集合/输出哈希；可选签名与回执落盘 | `CERTIFICATE_INVALID`、`OUTPUT_DIGEST_MISMATCH` | `verdict`、`contextDigest`、证书 |

**Pass 纪律**：每个 pass 必须是纯函数且有至少一条独立不变量测试；没有就合并。上限 9 个（§7）。

```text
compile(req):
  ctx  = { req, snapshot, diagnostics: [] }
  obl  = lower(ctx)                       # P1 需求面
  cand = resolve(ctx, obl)                # P2 供给候选
  cir  = type(ctx, link(ctx, cand))       # P3–P4 语义层
  cov  = cover(ctx, obl, cir)             # P5 覆盖（先于预算）
  if cov.verdict == STOP: return stop(ctx, obl, cir, cov)   # 仍出证书
  ranked = rank(ctx, cir, cov)            # P6 仅自由裁量
  fit    = budget(ctx, ranked, cov, req.profile)            # P7 先 pin 后裁
  if fit.verdict == STOP: return stop(ctx, obl, cir, cov, fit)
  out    = layout(ctx, fit, req.backend)  # P8 布局不改覆盖
  cert   = prove(ctx, obl, cov, fit, out) # P9 证书
  return { cir, out, cert, diagnostics: ctx.diagnostics, digest: cert.contextDigest }
```

### 3.2 多目标后端（同一 IR）

| 后端 | 容量模型 | 产物 | 有损策略 | 主要消费者 |
|---|---|---|---|---|
| `prompt` | `effectiveTokens`（`codepoint-v1` 估算） | Markdown/XML 提示 | 仅自由裁量摘录可截断并标记；pinned 全量 | `pack` / `handoff` / 模型调用前 |
| `frame` | 同上 | `context-frame/v1` + 可选链 | 除 `omissions` 外无有损 | 暴露账本、`frame audit` |
| `lease` | 子智能体预算 | `agent-lease/v1` + scope 过滤的 CIR 切片 | 只过滤自由裁量证据；红线永远入帧，越界报 `CONSTRAINT_OUT_OF_SCOPE` | 子智能体 `agent dispatch` |
| `session` | 目标模型 profile | `.ctxsession.md`（frontmatter + 胶囊 + 确定性 `resumePrompt`） | 任务态每项须带锚点；不引入模型自由文本 | 跨会话/跨模型续接 |
| `proof-packet` | 无预算（不是 prompt） | 3.12 证明包：节点/边 + Merkle 包含/非包含证明 + 可选 Ed25519 | 脱敏产生 `excluded-by` 与非包含证明；不截断 | 跨工作区验证方 |
| `agents-md` | 静态预算 | AGENTS.md 片段：pinned 不变量 + 编译命令指针 | 只放稳定/pinned 项，不放任务态 | 仓库静态入口 |

`capsule` 兼容后端：把 CIR 节点投影回 `context-capsule/v1` 的 7 区块；对既有输入必须逐字节复现现有 `buildCapsule` 输出（差分测试锁），无硬约束时保持 `MISSING_HARD_CONSTRAINT`。

### 3.3 增量编译与缓存失效

- **键**：`sha256("cir-cache/1\0" + passName + "\0" + passVersion + "\0" + ruleVersion + "\0" + canonicalJson(inputDigests))`。
- **分层**：知识层（P2–P4）键 = `snapshotId + queryPlanDigest`；P1 键 = `intentDigest + policyDigest`；P5 键 = `kbDigest + obligationsDigest`；P6–P7 键 = `coverageDigest + profileDigest`；P8 键 = `fitDigest + backend`；P9 键 = 全部摘要。
- **自校验条目**：`{ key, inputDigests, outputDigest, output }`；读时重算 `outputDigest`，不符即丢弃重算，不做局部修补。
- **失效矩阵**：源文件变 → `snapshotId` 变 → P2 起全失效；profile 变 → 仅 P7–P9；backend 变 → 仅 P8–P9；`ruleVersion` 变 → 全失效；intent 变 → P1、P5 起；追加暴露账本不使编译失效。
- **位置**：进程内 LRU + 可选 `.contextpocket/cache/cir/`（派生层，排除出快照与 `verify`，可删；Xi 无缓存）。
- **语义检索例外**：`origin.providerDigest` 进缓存键与 provenance；默认 `--deterministic` 下外部语义 provider 不得参与 `must` 义务解除，非确定性直接报 `PROVIDER_NONDETERMINISTIC`。

---

## 4. 核心部件与接口（5 个核心 + 2 个支撑）

| 部件（建议文件） | 职责 | 输入 → 输出 | 依赖 | 明确不能做 |
|---|---|---|---|---|
| **`ContextCompiler`** `shared/context-compiler.js` | 编排 pass 图、缓存、诊断、停止；唯一入口 | `CompileRequest → CompiledContext \| StopResult`；`explain(result, itemId) → ReasonChain` | 其余四部件、`PassCache` | 不解析 Markdown；不绕过 snapshot 读文件；不写真相；不做策略判断；不联网/读时钟/用随机 |
| **`IntentLowerer`** `shared/context-intent.js` | 意图 + 红线策略 + 租约 → 义务集与 QueryPlan | `(intent, policy, lease) → { obligations, queryPlan }` | 红线/需求读取、策略模板 | 不选证据；不看 profile；不 lower 无锚点或非 `caller-supplied` 的约束 |
| **`ContextLinker`** `shared/context-link.js` | P2–P4：查询、接图与 lineage、类型化、冲突配对、强度封顶 | `(snapshot, queryPlan, providers) → CIR` | `graph-query`、`node-graph/v4`、`memory-ir/2`、`source-anchor`、检索快档（仅自由裁量） | 不静默丢节点（只标状态）；不裁剪；不渲染；不超强度上限；不把编译期边写回图 |
| **`CoverageProver`** `shared/context-cover.js` | 义务↔节点匹配、verdict、证书；**独立** `verify()` | `discharge(...) → Coverage`；`verify(cert, snapshot, intent, output) → VerifyResult` | 仅 schema 校验 + 快照/锚点读取，**不依赖编译器内部** | 不发明义务；不把 gap 变 covered；不用 LLM；不依赖 profile；`verify` 不重跑编译 |
| **`LayoutEngine`** `shared/context-layout.js` | P6–P8：排序、pin+budget、按后端渲染；注册表封闭 | `(cir, coverage, profile, backend, policy) → LayoutOutput` | 预算估算、`context-capsule`（兼容渲染）、`model-profile` | 不改覆盖集合；不丢 pinned；不重排到 pinned 之前；不加入 CIR 外文本；不超预算；不重新检索 |
| `PassCache` `shared/context-cache.js` | 内容寻址缓存、自校验、失效 | `(key, compute) → output` | 仅哈希 | 不存真相；不跨 `ruleVersion` 复用；不信任未校验条目 |
| `EvidenceProvider`（3.11/3.12） | 扩展点：符号、测试、外部证据 | `project(snapshot, sources) → { nodes, edges, warnings }` | 声明式 `provider.json` | 不越界 IO、不用时钟/随机、不超 `maxStrength`、不写图 |

```js
// 关键接口（提案，M0 冻结）
compiler.compile({ intent, snapshot, profile, policy, backend, acceptGaps? }) // → CompiledContext | StopResult
compiler.explain(result, itemId)        // → { item, obligation, discharge, query, anchors, hashes }
prover.verify(certificate, snapshot, intent, output) // → { ok, code?, failures[] }，零编译器依赖
layout.render(cir, coverage, profile, backend, policy) // → { bytes | json, transforms[], digest }
provider.project(snapshot, sources)     // 纯函数；一致性套件 8 条（沿用 ROADMAP §9.2）
```

---

## 5. 形式属性、属性测试与黄金样本

| 属性 | 陈述 | 测试方式 |
|---|---|---|
| **P1 确定性** | 同输入两次编译字节相同；数组打乱、换 locale/时区/假时钟均不变 | 双跑 + shuffle + 环境扰动；比较 `contextDigest` |
| **P2 幂等** | 重复编译/布局/输出不改结果与证书 | 连续 3 次；冷/热/清空各一次 |
| **P3 预算安全** | 任意 profile 下 pinned 0 丢失；pinned 超容量必 STOP；`included+omitted=全量` | 预算从 0 到超大扫描；注入截断探针 |
| **P4 档案不变性** | 两个装得下 pinned 的 profile，`covered must` 集合相同；差异只在自由裁量项；装不下即 STOP | 12 档 profile 网格 × 夹具，比对义务状态集合 |
| **P5 单调性** | 不撤锚点地增加节点/边不减少已解除义务；更正/取代显式改状态并留 lineage | 递增注入；更正夹具断言旧节点不计覆盖 |
| **P6 锚点闭包** | 进入 `confirmed` 或解除 `must` 的节点必有有效锚点且哈希与快照一致 | 回放每条 reason 链到锚点校验哈希 |
| **P7 证书可靠性** | 独立 `verify` 仅在全部 `must` covered 且输出哈希匹配时通过；篡改任一字段必失败 | 单字段篡改矩阵 + 伪造证书 |
| **P8 增量等价** | 冷 == 热 == 缓存被篡改后重算 == `--no-cache` | 缓存毒化 + 失效矩阵逐项验证 |
| **P9 后端等价** | 同一 IR 的各 prompt 类后端 `covered must` 集合相同；差异只在声明的有损变换 | 跨后端集合比对 + 有损白名单 |
| **P10 兼容** | 默认 `pack`/`--capsule`/`--contract` 字节不变；旧解析器不变；Xi 基线不漂移 | 既有差分锁 + `lite/tests/metrics.js` |

**黄金样本**（`tests/fixtures/contracts/cir.samples.json`，注册进 `tests/contracts.js`）：G1 最小 GO；G2 未解决 failure + `unknownCoverage` → ASK；G3 pinned 超预算 → STOP 且遗漏列表完整；G4 `T5` 被 `T8` 更正 → 旧节点 `superseded`、只以 `T8` 解除义务；G5 双向 `refutes` 成对进入 `conflicts`、不解除证据义务；G6 同一 IR 在 `small/large/tiny` 三档 profile 下 covered 集合相同、`tiny` STOP；G7 脱敏证明包：被移除节点有非包含证明、canary 0 命中。

**测试文件建议**：`tests/cir-properties.js`（P1–P9，固定种子生成器）、`tests/context-compiler.js`（G1–G7 + 冷热缓存 + 篡改）、`tests/context-layout.js`（后端等价与有损白名单）、`tests/context-compat.js`（P10 差分）。测试与夹具 ≥ 新增代码 30%（沿用 4.0 预算）。

---

## 6. 与现有内核的接法（含 3.11 / 3.12 并入）

| 现有内核 | 复用方式 | 不破坏的约束 |
|---|---|---|
| `memory-ir/2` | 作为 `fact/decision/requirement/failure` 节点来源；CIR 不替代它 | 不改 `memory-ir/2`；CIR 不落盘为真相 |
| `node-graph/v4`（14/13） | 直接消费；v4 边词汇映射进 CIR | 默认投影与 schema 不变；CIR 专有边永不进图 |
| `source-anchor/v1` | `anchors[]` 原样为锚点对象；复用 `validateAnchor` | 锚点字段白名单不变 |
| Query IR + 8 命名查询（`shared/graph-query.js:1234`） | `IntentLowerer` 产出 QueryPlan，复用 `runQuery/runNamedQuery` | 不新增查询语言；既有查询不变 |
| 检索快档（`shared/graph-retrieval.js`、`shared/rank.js`） | 只用于自由裁量候选召回与排序，进入 CIR 必标 `origin` | 不解除 `must` 义务；不改变真值图确定性路径 |
| `context-capsule/v1`（`shared/context-capsule.js`） | 降级为兼容后端（7 区块视图）；先锁字节等价再切换 | 默认 `pack --capsule` 字节不变；`MISSING_HARD_CONSTRAINT` 保留 |
| `context-contract/v1` | 复用 GO/ASK/STOP 优先级与 reason code；新码加前缀 | 既有回执与 `verify` 不变；空记忆/弱证据不得 GO |
| `merkle.js` / `graph-receipt.js` | `graphRoot` 与包含证明供 `proof-packet`；回执包装为 `context-compile-receipt/v1` | 回执是派生；零依赖；可选 Ed25519 用内置 `crypto` |
| `frames.jsonl` / 暴露账本 | `prove` 产证书，`emit(frame)` 才记「一次发生」 | 证书不反向进快照；`frame audit` 四态不猜 |
| Yuan `context build`（`lang/lib/context.js`） | 改为 `LayoutEngine` 的 `prompt` 后端 + 工作区 scope | 兼容聚合结果；删除重复预算路径（PLAN §7.3） |
| **3.11 扩展与代码级节点** | provider → `EvidenceProvider`（`Symbol`/`Test`）；测试摄入 → `test` 节点 + `verifies`；`test-select` → `test` 义务 + `unknownCoverage` gap | `Symbol` 恒 `weak`；仅摄入结果产生 `verifies`；`Conflict` 升 v5 单独评估，先只在 CIR 编译期用 |
| **3.12 跨工作区证明包** | `proof-packet` 后端 + `redaction` 义务 + `excluded-by` 非包含证明 + Merkle 根 + 可选签名；导入只产生 `imported/unknown` | 导入不改本地真值与真实图；不传递信任；不静默合并 |
| 旧解析器 / Xi | 真相文件零新增字段；仅 opt-in 追加元数据行（`CP-FRAME`/`CP-CIR`）；新目录不进快照 | Xi 零新文件、零缓存、11/11 基线不漂移 |

**落地顺序建议**：M0 冻结 `cir/v1` 与 `context-compile-receipt/v1` + 黄金样本；M1 先让 `capsule` 后端走编译器并锁字节等价（证明抽象不改变现状），再开 `frame`/`lease` 后端；M2 接 `session`；M3 接 `lease` 切片；M4 评估 `proof-packet`（3.12 前置条件满足前只做本地验证）。

---

## 7. 风险、反例与「何时放弃编译器抽象」

| 风险 | 表现 | 缓解 / 反例 |
|---|---|---|
| 抽象过度 | 只有 prompt 一个真实消费者 | 硬门槛：**至少 2 个生产后端消费同一 IR**（frame/lease 随 4.0 必做）；否则退回 Capsule |
| pass 爆炸 | 每个需求加一个 pass，只做字段搬运 | 每 pass 必须有独立不变量测试与失败码；上限 9；无独立不变量就合并 |
| IR 与 Markdown 双真值 | 把 CIR 写进 `ContextPocket/` 当真相或手工编辑 | CIR 只在内存/派生缓存，可删；真相仍走 ChangeSet；`verify` 不读 CIR |
| 增量缓存错乱 | 键漏规则版本/源哈希/provider 摘要，或信任损坏条目 | 键含全部摘要 + `ruleVersion`；条目自校验；`--no-cache` 可用；冷热字节等价 |
| 模型档案硬编码 | 内置厂商窗口数字，或按档案改变事实选择 | profile 只含用户配置，只进 P7–P9；P4 不变性测试；未知 profile 报错 |
| 过度类型化 | 新 kind 每里程碑膨胀 | 未知 kind → `note` 不解除义务；kind 集合按真实任务冻结；字段上限约 40 |
| 语义 provider 破坏确定性 | 外部 embedding 进入 `must` 解除或缓存键 | 只用于自由裁量召回；摘要进键与 provenance；默认 `--deterministic` 禁止 |
| 自证式证明 | `verify` 复用编译器内部，「证明」只是自洽 | `verify` 独立模块、独立测试、只读证书+快照+锚点；篡改矩阵必须失败 |
| 热路径回退 | 编译拖慢 `pack`/`preflight` | 默认路径不换引擎；opt-in 切换；基准进 `BENCH-4.0.md` |
| provider 信任 | 本地 provider 可越界读文件 | 沿用 3.11 一致性套件 8 条 + IO 探针；不得读取声明外路径 |

**放弃条件（任一成立即停）**：

1. 真实后端长期只有 `prompt` 一个，或 IR 字段被 ≥2 个 pass/后端读取的比例低于一半——说明 IR 只是搬运层，回到 Capsule + 直连 `pack`。
2. 合并到 6 个 pass 以下后 P3/P4/P7/P9 中任一不变量无法保持——说明「义务/覆盖/布局」分层的假设不成立，放弃编译器叙事，只保留覆盖检查器。
3. 覆盖证明必须依赖编译器内部状态才能验证（独立 verifier 写不出来）——它不是证明，只是审计日志；降级为 `audit`，不宣称「可证明」。
4. CIR 必须持久化为项目内文件才能用——触碰单真值底线，停止。
5. 编译使默认路径 p95 明显变慢且缓存破坏重建/确定性——回退 Capsule。

---

## 8. 可证伪的差异化主张与最小验证实验

**相对 Mem0 / Zep(Graphiti) / Letta / Anthropic Memory Tool / Basic Memory 的新意（均可被实验推翻）**：

1. **它们存与取记忆，我们编译「任务义务 → 带锚点证据」并出覆盖证书**；任何「covered 却无有效锚点/无 discharge 证明」即反例。
2. **模型档案只重排布局，不改变 must 覆盖集合**：换模型不换必知项，装不下就 STOP；竞品按模型/提示临时检索，无此可测性质。
3. **一份 IR 生成 prompt、暴露帧、租约切片、续接胶囊、证明包与 AGENTS.md 片段**，同一 `contextDigest` 贯穿跨会话/模型/子智能体/工作区；竞品各入口各自组装。
4. **编译循环无 LLM、无时钟、无随机**：更正、取代、冲突、强度、有效期是类型化语义，旧断言不会静默继续解除义务；竞品写入与合并多交给 LLM，给不出字节确定与增量等价。
5. **零依赖、离线、Markdown 唯一真值**：编译器与缓存可删可重建；服务型记忆的私有库与进程模型做不到。

**最小验证实验（不接真实模型）**：

- **E1 `tests/profile-compiler-sweep.js`（固定种子）**：50 个合成/变异口袋 × 12 档 profile × 6 后端。断言：双跑与打乱字节相同；P4 档案不变性（tiny 必 STOP）；P3 预算安全；P8 冷 == 热 == `--no-cache`；篡改缓存必重算。输出断言计数与反例编号，期望失败 0；**不输出任务成功率**。
- **E2 `tests/compiler-differential.js`**：① 既有 fixtures 上 `capsule` 后端与 `buildCapsule` 逐字节比对（差异 0）；② 注入 7 类故障（删锚点、降强度、更正、双向冲突、pinned 超预算、脱敏未证明、伪造证书），断言各自产出声明错误码/verdict 且独立 `verify` 拒绝；③ 回放每条 reason 链到锚点，`sourceHash` 匹配率 100%；统计「静默丢失」= 0。

两实验只验证**结构性质**（确定性、覆盖完备、预算安全、跨模型不变、证书可靠），不证明模型更聪明或成功率提升；后者须另接真实模型并如实报告。

---

## 9. 来源

**仓库内（2026-12-19 读取）**：`docs/PLAN-4.0.md`、`docs/ROADMAP.md`（§9 3.11、§10 3.12）、`docs/CONTEXT-RUNTIME.md`、`docs/GRAPH-SCHEMAS.md`、`docs/contracts/context-capsule.v1.md`、`docs/contracts/source-anchor.v1.md`、`docs/INVARIANTS.md`、`shared/context-capsule.js`、`shared/context-pack.js`、`shared/context-contract.js`、`shared/graph-query.js`、`shared/memory-ir.js`、`shared/node-graph.js`、`shared/merkle.js`、`shared/graph-receipt.js`、`lang/lib/context.js`、`docs/dev-notes/research/00–06`。

**外部（经调研文档转引，访问日期 2026-12-19）**：

- Chroma, *Context Rot: How Increasing Input Tokens Impacts LLM Performance*, 2025 — https://research.trychroma.com/context-rot
- Liu et al., *Lost in the Middle*, 2023 — https://arxiv.org/abs/2307.03172
- Anthropic, *Effective context engineering for AI agents*, 2025 — https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Anthropic, *Memory tool*, 2025 — https://docs.claude.com/en/docs/agents-and-tools/tool-use/memory-tool
- Mem0 — https://github.com/mem0ai/mem0 ；论文 https://arxiv.org/abs/2504.19413
- Zep / Graphiti — https://arxiv.org/abs/2501.13956 ；https://github.com/getzep/graphiti
- Letta — https://github.com/letta-ai/letta
- Basic Memory — https://github.com/basicmachines-co/basic-memory
- 官方 MCP memory server — https://github.com/modelcontextprotocol/servers/tree/main/src/memory
- W3C PROV（可证明溯源参考，见 `06-frontier-research.md` §5）— https://www.w3.org/TR/prov-overview/
