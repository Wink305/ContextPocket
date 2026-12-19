# 11 · 覆盖与完备性证书（`coverage-certificate/v1`）

> 日期：2026-12-19 ｜ 状态：**研究提案，不是已实现能力**。本文只讨论 4.0 的 Coverage / Completeness Certificate 部件，不改现有契约；文中 `coverage-certificate/v1`、`obligation/v1`、CGL 均为提议名。
> 依据：`docs/contracts/context-capsule.v1.md`、`docs/contracts/source-anchor.v1.md`、`docs/contracts/invariant-check.v1.md`、`docs/PLAN-4.0.md` §4.1、`docs/CANONICALIZATION.md`、`lib/graph-receipt.js`、`lib/merkle.js`、`docs/dev-notes/research/06-frontier-research.md` §6–§8。

## 0. 一页结论

1. **“完备”只能指语法覆盖**：任务义务是否被确定性派生，每条义务是否被入帧锚点覆盖或显式列为缺失。语义充分（模型是否据此答对）不可判定，只能靠实验校准估计，必须与证书分开标注。
2. 证书不是新事实源，而是 **frame 的附属证明**：把“该给的给了没有、缺什么、凭什么”变成离线可验的字节。它复用 `source-anchor/v1`、Merkle 包含/排除证明、`context-frame/v1` 与回执，不引入新存储。
3. 最大陷阱是 **虚假安全感**：`complete: true` 只意味着“在已声明的义务集与规则集下无缺失”，不意味着答案正确、证据被模型使用、义务集本身无漏项。对外话术必须写死这一点。
4. CGL-0..4 有产品价值（采购、CI 门禁、事故复盘），但只应作为**逐帧、逐规则集的覆盖等级**，不能包装成“准确性认证”。先落 L1–L3，L4 等跨模型连续性测试通过后再宣称。

## 1. 定义“完备”：语法覆盖 vs 语义充分

设快照 `S`（`sourceSnapshotHash` + `graphRoot`）、任务 `T`、查询 `Q`、预算 `B`、策略 `P`、帧 `F`（含 `pages`/`omissions`/`gaps`）。

- **义务集** `O(T,S,P)`：由需求、红线、ADR、未决问题、测试声明、变更文件按确定性规则派生的有限集合，每条 `o` 有稳定 `id`、优先级与匹配规则（§2）。
- **语法覆盖（syntactic coverage）**：`∀o∈O`，`o` 恰好属于以下之一：`coveredBy(o)`（帧内存在锚点 `a`，`a` 通过包含证明绑定到 `S`、通过页哈希绑定到 `F`，且满足 `o.match`）；`missing(o, r)`，`r∈{no-evidence, omitted-budget, omitted-policy, unknown}`。这是纯结构判定，可离线验证、字节确定。
- **语义充分（semantic sufficiency）**：给定 `F` 与 `Q`，模型能否稳定给出有证据支撑的正确答案。它依赖模型、解码、提示与开放世界；即使全上下文也可能答错，即使形式不覆盖也可能靠参数记忆答对。对任意自然语言任务，判断“上下文足以推出答案”至少和程序语义等价一样不可判定，工程上只能做分布上的校准估计。
- **三值输出**：`verdict: complete`（语法覆盖无缺失，且无 `unknown`）｜`incomplete`（有显式缺失）｜`unknown`（义务无法派生、锚点无法校验、或证据强度不足）。`complete` 布尔字段仅在 `verdict==="complete"` 时为 `true`，保持现有保守语义。

| 断言 | 性质 | 怎么得到 | 能否写进证书 |
|---|---|---|---|
| 某义务有入帧锚点且锚点在快照中 | 可证明 | Merkle 包含证明 + 帧页绑定 | 能，`coveredBy` |
| 某义务缺证据/被预算裁剪 | 可证明 | `omissions`/`gaps` + 规则 | 能，`missing` |
| 某期望节点不在图里 | 可证明（限该 id） | 排除证明；不代表“没有别的证据” | 能，标 `unknown` 边界 |
| 答案正确 / 证据被模型采用 | 不可证明 | 需模型实验与引用审计 | 不能，另报实验指标 |
| 义务集无漏项 | 相对可证明 | 规则集封闭 + 黄金样本 + 审计 | 标 `rulesHash`，不宣称绝对 |

## 2. 义务模型（`obligation/v1`）

```json
{ "id": "ob_<16hex>", "kind": "requirement|redline|decision|open-question|test|change|conflict",
  "priority": "P0|P1|P2",
  "source": { "pocket": "proj", "file": "requirements.md", "eventId": "CP-EVENT-...", "anchor": {} },
  "statement": "R1: 导出必须保留原始字节",
  "match": { "by": "eventId|anchor|path|test-verifies|edge", "value": "R1" },
  "dependsOn": ["ob_..."] }
```

**确定性派生**（只读快照，不调用 LLM）：

| 来源 | 派生规则 | 默认优先级 |
|---|---|---|
| `requirements.md` | 状态为 `open`/进行中且与任务范围相交的 `R*`；`done`/`cancelled` 不派生 | P1；被标为阻塞项时 P0 |
| `absolute.md` 红线 / `[veto]` | 全部生效红线；与任务是否相交无关（全局） | P0 |
| `decisions.md` ADR | `accepted` 且影响变更路径或任务域的决策；被 `supersedes` 的旧决策不派生 | P1 |
| 未决问题 / 阻塞 | `state.md` 的 `[?]`、未解决 `[failure]`、`task-outcome` 的 openQuestions | P0（阻塞）或 P1 |
| 测试声明 | `Test` 节点经 `verifies` 边指向本任务 Claim/需求；以及变更文件对应的必需测试 | P1；失败测试 P0 |
| 变更文件 | 相对基线的 `changes` 中每个路径 → `File` 节点；附其直接约束 | P1/P2 |
| 冲突 | 图内 `Conflict`/`refutes` 对且未解决 | P0（§8） |

**最小义务集**：按 `(kind, source.eventId)` 去重；`dependsOn` 指向被依赖义务，依赖未覆盖时父义务不得标 `covered`；P2 仅作上下文，不计入 `complete` 的必要条件。义务只能来自上述受信任 Markdown/图节点；**模型提出的义务只能进入提案区并标 `unverified`，不得进入 `obligations[]`**（对应不变量“LLM 不能改事实”）。与 Capsule 的关系：`hardConstraints` 是 P0 义务的物化视图；`omissions` 的 `budget`/`policy` 对应 `omitted-budget`/`omitted-policy`；`gaps` 对应 `missing[].resolvableBy`；Capsule 的 `complete` 保持不变，证书是更细的对账。

## 3. 证书格式（`coverage-certificate/v1`）

```json
{ "schema": "coverage-certificate/v1", "certId": "cert_<24hex>",
  "frameId": "frame_<24hex>", "frameDigest": "sha256:...",
  "taskId": "task_...", "queryDigest": "sha256:...",
  "snapshot": { "sourceSnapshotHash": "sha256:...", "graphRoot": "sha256:...", "leafCount": 1234 },
  "ruleset": { "id": "coverage-rules", "version": "1", "rulesHash": "sha256:..." },
  "generator": { "name": "contextpocket", "version": "3.9.7" },
  "obligations": [ { "id": "ob_...", "kind": "redline", "priority": "P0", "source": {}, "match": {}, "dependsOn": [] } ],
  "coveredBy": [ { "obligationId": "ob_...", "anchor": {}, "pageIndex": 2,
      "framePageHash": "sha256:...",
      "proof": { "kind": "inclusion", "nodeId": "claim:...", "leafHash": "sha256:...",
                 "index": 7, "siblings": ["sha256:..."], "leafCount": 1234 },
      "reason": "constraint-anchor|direct-hit|test-verifies|decision-linked" } ],
  "missing": [ { "obligationId": "ob_...", "reason": "no-evidence|omitted-budget|omitted-policy|unknown",
      "detail": "预算裁剪：tokens 1200 > 剩余 300", "resolvableBy": ["expand:file:src/a.js"],
      "minimalSet": ["node:claim:..."] } ],
  "coverage": { "total": 7, "covered": 5, "missing": 2, "ratio": { "num": 5, "den": 7 } },
  "verdict": "incomplete", "complete": false,
  "assumptions": ["syntactic coverage only; not semantic sufficiency"],
  "certDigest": "sha256:..." }
```

- **确定性**：不含墙钟时间；`certId = "cert_" + sha256(canonicalJson(cert 去掉 certId 与 certDigest))` 前 24 位；`certDigest` 对去掉自身后的规范字节求哈希。同一快照 + 查询 + 预算 + 档案 + 规则集 → 同一证书。
- **比例用整数比**，不用浮点，避免跨平台字节不一致。
- **离线验证**（验证器是确定性代码，不是模型）：
  1. 重算 `certDigest`/`certId`；不符 → `CERT_TAMPERED`。
  2. 校验 `ruleset.rulesHash` 属于验证方信任的规则集；不符 → `CERT_RULES_DRIFT`。
  3. 重算帧摘要与 `frameId`，核对 `snapshot` 与帧一致；不符 → `CERT_FRAME_MISMATCH`。
  4. 对每条 `coveredBy`：用 `graphRoot`+`leafCount` 验 `graph-proof/v1` 包含证明（叶哈希、兄弟路径、索引）；重算 `framePageHash` 并确认该页锚点与 `anchor.excerptHash` 一致；确认 `o.match` 命中；同一义务不得重复覆盖。失败 → `CERT_INVALID_PROOF` / `CERT_ANCHOR_MISMATCH`。
  5. 若提供快照正文与规则集，**重算** `O(T,S,P)` 并与 `obligations[]` 比较（防漏项）；只给证书时退化为自洽校验，结果标注 `verificationLevel: self-contained`，不能升格为快照绑定。
  6. 核对 `missing` 与帧 `omissions/gaps` 一致；`unknown` 永不计入覆盖；`verdict`/`complete` 由验证方重算而非相信字段。`complete=true` 但存在缺失或 unknown → `COVERAGE_OVERCLAIM`。
  7. 排除证明：`no-evidence` 可附期望 `nodeId` 的 `graph-proof/v1` exclusion 证明，仅证明“该 id 不在该根下”，不能证明“不存在其他证据”。
- **与既有对象的关系**：`context-frame/v1` 增加可选 `coverageCertificateDigest` 与 `coverage.verdict`（加法字段）；`context-capsule/v1` 的 `complete` 不动。回执 v2 的 `graphRoot`/`proofs[]` 直接作为证书的包含证明来源；**截至 3.9.7 仓库没有 receipt v3**，本文建议 v3 为“v2 + `coverageCertificate`（或摘要）+ `verificationLevel`”，v1/v2 继续可验。证书不存正文，可随证明包跨工作区脱敏共享。

## 4. 算法、预算判定与错误码

```text
deriveObligations(S, T, rules):
  O = []; for src in [requirements, absolute, decisions, openQuestions, tests, changes, conflicts]:
    items = selectActive(src, T.scope, rules)        # 纯字段/图关系判定
    for it in items: O += bind(it, rules)             # id = ob_ + hash(kind, eventId, match)
  return dedupe(O).filter(o => !superseded(o))        # 确定性排序: priority, id

match(o, page):
  by eventId      -> page.anchor.eventId == o.match.value
  by anchor       -> sameAnchor(page.anchor, o.source.anchor)
  by path         -> page.anchor.file == o.match.value && page has File node
  by test-verifies-> Test node --verifies--> o.match.value && page carries run anchor
  by edge         -> graph edge (supports|implements|declares) from page node to o.match.value
  # 禁止关键词重叠、向量相似度、LLM 判断

certify(S, F, rules):
  O = deriveObligations(S, T, rules)
  for o in O:
    hits = [p in F.pages if match(o, p) and strengthOK(o, p)]
    if hits: coveredBy += {obligationId:o.id, anchor:hits[0].anchor, proof: inclusionProof(...)}
    else:    missing += {obligationId:o.id, reason: classify(o, F, S)}  # unknown if derivable but unverifiable
  ratio = (|coveredBy|, |O|); verdict = complete iff missing.empty else (unknown if any missing.reason==unknown else incomplete)
  return canonicalCert(...)
```

- **强度门槛**：义务要求 `confirmed` 而唯一命中是 `inferred` 时，记 `unknown`（`detail: insufficient-strength`），不得用弱证据支撑 GO。
- **缺口最小化**（复用 `why-not/v1` 的“最小翻转集”思路）：对缺失义务 `o`，从 `o.match` 指向的候选节点与一层展开邻域取候选集，按基数 `k=1..K` 枚举，返回第一个使 `o` 变为 covered 的最小集合 `minimalSet`，并写入 `resolvableBy`（如 `expand:file:...`）；找不到则 `resolvableBy=[]`。不删除图元素，只做“补哪条证据可补哪条义务”。
- **预算/决策**（判定优先级 STOP > ASK > GO）：

| 情形 | 判定 | 错误码/结果 |
|---|---|---|
| 全部义务覆盖（或仅 P2 缺失） | GO | `complete`（仅 P2 缺失时 `verdict=incomplete`，`complete=false`） |
| P0 缺失（任何原因） | STOP | `MISSING_HARD_CONSTRAINT`，不得裁剪红线 |
| P1 `omitted-budget` 且存在可展开 `resolvableBy` | ASK | `BUDGET_INSUFFICIENT_FOR_REQUIRED_EVIDENCE` |
| P1 `no-evidence`/`unknown` | ASK（策略要求时 STOP） | `REQUIRED_EVIDENCE_MISSING` / `EVIDENCE_STRENGTH_INSUFFICIENT` |
| 证书/证明/帧校验失败 | STOP | `CERT_TAMPERED` / `CERT_INVALID_PROOF` / `CERT_FRAME_MISMATCH` |
| 快照或规则集变化 | STOP（重建，不修补） | `CERT_STALE` / `CERT_RULES_DRIFT` |

## 5. 上下文保证等级（CGL-0..4）

| 等级 | 名称 | 机器可验条件 | 对外话术 | 不能宣称 |
|---|---|---|---|---|
| CGL-0 | 无来源注入 | 无 | “直接拼接/摘要上下文” | 任何可追溯性 |
| CGL-1 | 有来源 Capsule | 每条内容有 `source-anchor/v1`，`sourceHash`/`excerptHash` 校验通过 | “内容可溯源到快照字节” | 完整、无遗漏 |
| CGL-2 | 帧 + 暴露回执 | `context-frame/v1` 的 `frameId`/链可验；回执 v2 的 `graphRoot`/包含证明可验；`frame audit` 能给出四态 | “可回答模型当时看到哪些锚点、哪些被裁剪” | 任务所需证据已齐 |
| CGL-3 | 覆盖证书 | CGL-2 + `coverage-certificate/v1` 离线验证通过；义务集由受信任规则集重算一致；`coveredBy` 均有包含证明与页绑定；`missing` 显式；无 `unknown` 冒充覆盖 | “对声明义务集语法完备，缺失逐项列出” | 语义充分、答案正确、模型使用了证据 |
| CGL-4 | 跨模型连续性证明 | CGL-3 + `session-capsule/v1` + `continuity-check/v1` 通过；不同 `modelProfile` 重编译帧的 P0 义务覆盖差为 0；帧链连续 | “跨会话/跨模型硬约束不丢失且可验证” | 模型理解一致、质量不降 |

**是否噱头**：分级本身有用——采购与 CI 需要可判定的门槛，事故复盘需要“当时至少到 L2”。但它是**过程保证**不是**结果保证**；一旦宣传成“L3 认证的准确回答”就会变成噱头并制造虚假安全感。建议：等级只对单帧、单规则集、单义务集有效；公开等级定义与验证命令；要求同时报告虚假完备率；不设“L5 完全正确”。

## 6. 评测与实验

**确定性测试（不接模型即可跑）**：

| 测试 | 断言 |
|---|---|
| 派生黄金样本 | 覆盖 R/红线/ADR/未决/测试/变更/冲突的 fixture，`obligations[]` 逐字段相等；关闭项、被取代项不派生 |
| 证书正确性 | 每条 `coveredBy` 验签通过；`coverage` 计数与 ratio 精确；`verdict` 重算一致 |
| 篡改矩阵 | 分别改义务、锚点、页、`framePageHash`、证明兄弟、`ratio`、`verdict`、`frameId`、`snapshot`、`rulesHash`，必须命中对应错误码 |
| 虚假完备率 | 植入缺失关键证据的 N 个用例，`complete=true` 计数必须为 0；`unknown` 永不覆盖 |
| 重放/过期 | 旧证书配新快照必须 `CERT_STALE`；换规则集必须 `CERT_RULES_DRIFT` |
| 性质测试 | 同输入同 `certId`；增加入帧页不减少覆盖数；P0 永不被预算裁剪 |

**可选真实模型实验（未接模型时只报结构指标，不报准确率）**：200 题，抽取/多跳/更新/冲突各 50；对比全上下文、top-k、Capsule、Frame+Certificate；指标：准确率、弃权校准 ECE（分箱 `|acc-conf|` 加权）、**虚假完备率**（证书 `complete` 但答案错误或引用不支持）、token 成本、延迟。预注册判定：证书须在关键证据被排除时预测“不可回答/缺失”。样本来自 LongMemEval 知识更新子集与 MemoryAgentBench 冲突解决任务，另加项目内合成用例（来源见 §8）。

## 7. 反例、攻击与防线

| 攻击/反例 | 后果 | 防线 |
|---|---|---|
| 义务派生漏项（自由文本要求未入库） | 形式完备但实际漏约束 | 规则集封闭、范围声明、`unknown` 兜底、人工审计入口；不把“未派生”说成“不存在” |
| 证据与义务错配（关键词重合、同名文件） | 假覆盖 | 只用 eventId/锚点/路径/图边匹配，禁用语义相似度；校验 `excerptHash` |
| 语义充分但形式不覆盖（转述、同义证据） | 误报缺失、过度 ASK | 接受保守误报；通过显式 `add-relation`/锚点补链，而非放宽匹配 |
| 形式覆盖但语义错误（证据过时或相反） | 完备但答案错 | 快照绑定 + 冲突义务 P0 + 证据强度门槛；证书不背书正确性 |
| 证书重放/过期 | 用旧证据为今次调用背书 | 绑定 `frameId`/`frameDigest`/`snapshot`/`queryDigest`/`rulesHash`；不一致即 `CERT_STALE` |
| 模型忽略已给证据 | 覆盖不等于采用 | 要求答案引用锚点并做引用审计；指标报“覆盖-准确率差” |
| 义务膨胀/自证 | 用琐碎义务刷 `complete` | 义务仅来自受信任源；规则集公开；P0 红线不可删；审计义务数量异常 |
| 模型或提示注入生成义务/证明 | 伪造完备 | 模型无写义务/证书权限；验证器独立重算，不信输入中的 `complete` |
| 排除证明被过度解读 | “证明没有证据” | 只标“该 id 不在根下”，`unknown` 不升级为完备 |

**防“虚假安全感”的总原则**：证书标题与字段永远带 `syntactic`/`declared-obligations` 限定；验证器重算而非信任；缺失与 `unknown` 可见；同时公布虚假完备率；没有帧/证书就回答 `unknown`，绝不从今天的记忆反推当时应该知道。

## 8. 与 3.11 / 3.12 的接点

- **3.11 Test 节点 / `verifies`**：`Test` 节点的运行锚点（命令、commit、输出哈希、pass/fail）可作为 `test` 义务的唯一合法证据；匹配走 `Test --verifies--> Claim/Requirement` 图边，不靠文本。测试“存在”不等于“通过”，失败测试派生 P0 义务；`test-select` 的输出只是候选，须有运行回执才可覆盖。
- **3.12 证明包**：证明包里的 `graph-proof/v1` inclusion/exclusion 工件原样复用于 `coveredBy[].proof` 与 `missing` 的缺证说明；证明包可把 `cert + frame + receipt + snapshot 摘要` 打成一个离线包，供外部团队验证。证明不含正文，天然支持脱敏；验证结果注明 `self-contained` 或 `snapshot-bound`。
- **Conflict 节点**：未解决冲突（`Conflict`/双向 `refutes` 且无 `supersedes` 或裁决决策）派生 P0 `conflict` 义务，要求帧内同时含正反证据锚点与冲突记录；预算不得裁剪；缺失时 STOP/ASK。裁决后转为 P2 上下文，并保留裁决锚点以便审计。

## 9. 最小落地切口（建议）

M0 只做三件事：冻结 `obligation/v1` 与 `coverage-certificate/v1` 字段；实现“派生 → 匹配 → 验证”纯函数与篡改/虚假完备测试；`pack --capsule --frame` 输出证书摘要，CLI 增 `frame certify/verify`。回执 v3、CGL-4、模型实验在确定性门禁通过后再排期；未接模型前只报告结构指标。

## 10. 来源与日期

- 内部：`docs/contracts/context-capsule.v1.md`、`source-anchor.v1.md`、`invariant-check.v1.md`；`docs/PLAN-4.0.md` §4.1；`docs/CANONICALIZATION.md`（Merkle 域分离与叶序）；`lib/graph-receipt.js`、`lib/merkle.js`；`docs/dev-notes/research/06-frontier-research.md` §6–§8（均于 2026-12-19 核对）。
- 外部（检索/引用日期 2026-12-19，均来自既有调研笔记或公开论文页）：
  - Wu et al., *LongMemEval*, 2024, https://arxiv.org/abs/2410.10813
  - Hu et al., *MemoryAgentBench*, 2025, https://arxiv.org/abs/2507.05257
  - Cemri et al., *Why Do Multi-Agent LLM Systems Fail? (MAST)*, 2025, https://arxiv.org/abs/2503.13657
  - Guo et al., *On Calibration of Modern Neural Networks*, 2017, https://arxiv.org/abs/1706.04599
  - RFC 6962, *Certificate Transparency*（Merkle 包含/排除证明的工程范式）, https://www.rfc-editor.org/rfc/rfc6962
  - W3C, *PROV-O*, 2013, https://www.w3.org/TR/prov-o/
