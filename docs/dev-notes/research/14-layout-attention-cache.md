# 14 Context Layout Engine：注意力与缓存感知的上下文布局

> 定位：Proof-Carrying Context Fabric 的排版部件。Memory Compiler 决定"给什么"，Coverage Prover 决定"给全没有"，**Layout Engine 决定"按什么顺序、放在哪、是否复用缓存"**。检索截止 2026-12-19；文中区分 **证据支持（E）** 与 **合理假设（H）**。
> 边界声明：布局只改变已选内容的顺序与缓存属性，**不新增、不删除义务**，**不能替代供给正确性**，也**不解除窗口约束**——窗口仍是硬预算，超限仍拒绝。

## 0. 一页结论

1. 位置偏差有跨模型证据（首尾强、中段弱、长输入整体退化），但"书挡能提升多少"依任务、模型与干扰项而变，不能承诺固定增益。
2. Prompt cache 是**前缀精确匹配**的工程机制，不是模型能力：命中即省钱省时，但对字节级改动、TTL、路由、tokenizer 敏感。它值得利用，但不可依赖。
3. 布局引擎做成**确定性纯函数**：`(frame pages, obligations, model-profile, budget) → layout-plan/v1`。可哈希、可 diff、可回放、可测试。
4. 默认 `pack` / `context-capsule/v1` 输出逐字节不变；布局是 `--layout` opt-in，plan 随 receipt 暴露。
5. 诚实度量：未接真实模型只报**结构指标与估算**；真实收益必须由配对 A/B 与 provider 返回的 usage 字段证明。

## 1. 证据基础

| 命题 | 证据 | 等级 | 对布局的含义 |
|---|---|---|---|
| 信息位于首尾时利用率高于中段（U 形） | Lost in the Middle（2023）[1]；Found in the Middle 位置偏置校准（2024）[2] | E（多模型、多任务） | 高优先级内容避免深埋中段 |
| 输入变长整体退化，且与位置、难度、干扰项交互 | Chroma Context Rot（2025-07，18 个模型、多种长度/位置）[3]；RULER（2024）[4]；NoLiMa（2025，去掉字面匹配后退化更早）[5] | E | 预算本身是第一约束；少而准优于多而杂 |
| 初始 token 获得异常高的注意力（attention sink） | StreamingLLM（2023）[6] | E（机制） | 稳定头部有结构收益；但 sink 是少数 token，不等于整个头段 |
| 示例/指令顺序改变结果，存在近因偏置 | Fantastically Ordered Prompts（2021）[7]；Calibrate Before Use（2021）[8] | E | 顺序必须显式设计，不能交给 Map 遍历顺序 |
| 重排相关文档到首尾优于顺序堆叠 | Searching for Best Practices in RAG（2024）[9]；The Power of Noise（2024）[10]；LongLLMLingua 文档重排（2023）[11] | E（RAG 场景） | 证据按"首尾强、中段弱"重排 |
| 系统/高优先级指令应位于高优先级通道 | Instruction Hierarchy（2024）[12] | E（概念） | 硬约束进 pinned head，与普通证据分层 |
| Prompt cache 为前缀匹配、按模型有最小长度与 TTL | Anthropic / OpenAI / DeepSeek / Gemini 官方文档（2024-2026）[13-16]；Prompt Cache[17]、RadixAttention[18] | E（机制） | 稳定内容前置，动态内容后置 |
| 书挡（首尾各一份约束）在真实编码 Agent 上带来可复现的遵守率提升 | 尚无 ContextPocket 自有数据 | **H** | 需 A/B；默认保守：仅硬约束、有上限 |
| 尾部精简重复优于不重复 | 无直接证据；仅由近因偏置 + 指令层级外推 | **H** | 可开关、可测量、预算紧时先裁 |
| 固定权重的位置风险分能预测失败 | 无；仅作相对排序的启发式 | **H** | 只用于内部排序与诊断，不对外宣称预测力 |

**缓存机制要点（均为公开文档，数值随版本变化，以 profile 配置为准）**

- **Anthropic**（2024-08 上线）[13]：显式 `cache_control` 断点（至多 4 个），按 tools→system→messages 前缀匹配；默认 5 分钟 TTL，另有 1 小时选项（写入倍率更高）；缓存读取约 0.1×、写入约 1.25×/2× 基础输入价；最小可缓存长度按模型约 1k–4k token。
- **OpenAI**（2024-10 上线）[14]：自动前缀缓存，前缀 ≥1024 token 生效，按 128 token 步长增量命中，缓存输入约 5 折；2025 年起提供 `prompt_cache_key` 路由与更长保留（含 24h 档），TTL 与折扣以文档为准。
- **DeepSeek**（2024-08 起）[15]：自动前缀缓存（磁盘），以 64 token 为块匹配，按命中 token 单独低价计费；不承诺 TTL。
- **Google Gemini**（2024-06 显式缓存；2025-05 起隐式缓存）[16]：显式 `cachedContent` 设 TTL、按 token·小时收存储费；隐式自动缓存对命中 token 约 75% 折扣，最小长度按模型而异。
- **共性**：缓存是**字节/token 级前缀**，任何前缀内字符、空白、工具 schema 变化都会使其后全部失效；缓存是尽力而为（驱逐、路由、TTL），**不是正确性依赖**。

## 2. 布局模型：`layout-plan/v1`

输入为 frame pages（`hardConstraints / directEvidence / decisions / testsAndFiles / conflicts / gaps / omissions` + 任务指令 + 工具定义）+ obligations + `model-profile/v1` + 预算；输出为有序段列表与派生的前缀哈希。

| slot | 内容 | cache 属性 | 变更频率 | 预算角色 |
|---|---|---|---|---|
| `stable_prefix` | 工具定义、输出格式契约、项目级不变规则、长期 ADR 摘要 | cacheable / stable | 跨调用不变 | 缓存锚点 |
| `pinned_head` | 硬约束**全量**（含理由与锚点） | cacheable / stable | 仅规则变更时 | 永不裁剪 |
| `evidence_body` | 决策、直接证据、测试结果、文件锚点 | cacheable / session-stable | 会话内多为不变 | 按分排序，可压缩 |
| `gaps_omissions` | 缺口、遗漏、冲突（逐项列出） | cacheable / semi-stable | 覆盖变化时 | 永不裁剪 |
| `pinned_tail` | 硬约束**精简版**（id + 一句祈使，适用当前任务者优先） | cacheable / stable | 同 pinned_head | 可裁（≤ 总预算 15%） |
| `dynamic_tail` | 当前任务、diff、最近轮次、易变测试结果 | dynamic | 每次变 | 受 reserved 约束 |
| `footer` | 回执指针、planId、账本哈希 | dynamic | 每次变 | 固定小段 |

关键设计：**缓存断点放在 `pinned_head` 之后与 `pinned_tail` 之后**；`pinned_tail` 位于 `dynamic_tail` 之前，因此它既是"近尾"（紧邻任务），又不破坏前缀——整段 `[stable_prefix … pinned_tail]` 构成一个可缓存前缀。仅 `dynamic_tail` 与 `footer` 每次变化。

```json
{
  "schema": "layout-plan/v1",
  "layoutVersion": "1",
  "planId": "sha256:…",
  "capsuleRef": "sha256:…",
  "obligations": ["hc:HC-01", "hc:HC-02", "gap:G-1"],
  "modelProfile": "generic-128k",
  "budget": { "total": 8000, "reservedOutput": 2000, "used": 7740 },
  "prefix": { "cacheableTokens": 5100, "breakpoints": ["bp:after-pinned_head", "bp:after-pinned_tail"], "hash": "sha256:…" },
  "segments": [
    { "slot": "stable_prefix", "cache": "cacheable", "stability": "stable", "tokens": 900,
      "sources": ["tools:read", "tools:write", "policy:format"], "contentRef": "sha256:…",
      "why": ["cache-anchor"], "positionRisk": 0.02 },
    { "slot": "pinned_head", "cache": "cacheable", "stability": "stable", "tokens": 1100,
      "sources": ["capsule:hardConstraints"], "contentRef": "sha256:…",
      "why": ["hard-constraint", "bookend-head"], "positionRisk": 0.03 }
  ],
  "dropped": [ { "ref": "ev:12", "reason": "budget", "recoverable": true } ],
  "metrics": { "pinnedPresence": 1.0, "stablePrefixRatio": 0.66, "positionRisk": 0.41,
               "estCacheHitTokens": 4300, "estCostMult": 0.34 }
}
```

## 3. 确定性布局算法

```text
buildLayoutPlan(pages, obligations, profile, budget):
  P = canonicalize(pages, profile)          # 规范化空白/排序键；无时间戳、无随机
  # 1) 划分稳定性
  prefix  = [tools, formatContract, invariantPolicies, longLivedDecisions]   # 仅 hash 变化才变
  head    = hardConstraints(P)              # 全量，按 id 升序，含理由与锚点
  body    = evidence(pages) ∩ ¬hardConstraints
  gaps    = gaps ∪ omissions ∪ conflicts    # 逐项，不合并、不省略
  # 2) 证据评分（定点整数，避免浮点不确定性）
  for e in body:
      s(e) = 4500*relevance + 2000*recency + 2000*strength + 1500*anchorCoverage
             # 同分按 sha256(anchor+content) 升序
  body = diversityFloor(orderByDesc(s, body))   # 每类/每来源至少保留 1 条高锚点证据
  conflicts → 置 body 末尾（近 pinned_tail，保证可见）
  # 3) 书挡（可选，profile.layout.bookend）
  if budgetAllows and profile.layout.bookend:
      tail = compact(head, applicableTo=task)   # 仅 severity=hard；id+祈使句；maxRepeat=2
      tail = cap(tail, ratio=profile.layout.tailRepeatMaxRatio)  # 默认 15%
  # 4) 预算裁剪顺序（从先到后）
  trimOrder = [oldestTurns, lowScoreEvidence, tailRepeat, compressEvidenceToAnchors]
  # 硬约束(head)、gaps、footer 永不进入 trimOrder
  # 5) 不变式校验
  assert set(obligationIds(head ∪ body ∪ gaps)) == set(obligations)
  if size(head) > budget.hardLimit: return REFUSE("hard-constraints-exceed-budget")
  return planId = sha256(canonicalJson(plan))
```

- **裁剪顺序**：动态历史 → 低分证据（保底多样性）→ 尾部重复 → 证据压成锚点句；硬约束全量、缺口/遗漏、回执指针**永不裁**。硬约束本身超限 → 拒绝生成（延续"无红线拒绝生成"语义），而不是静默截断。
- **重复是否值得**：尾部只重复 `severity=hard` 且与当前任务范围相交的约束（路径作用域、命令白名单等），用精简句而非全文；上限 15% 总预算，超限按严重度与最近违反记录选入；`maxRepeat=2`，软约束不重复。是否开启由 profile 决定，默认开启但可一键关闭。
- **与 capsule/pack 兼容**：`pack` 默认路径不经过 Layout Engine，输出不变；`--layout` 时在渲染前插入布局阶段，段内容直接引用 capsule 区块与锚点，渲染仍为 Markdown；`--layout-plan-only` 只输出 plan。`layoutVersion` 写入 receipt，旧回执可复算。
- **确定性来源**：输入规范化 + 全序 tie-break（id、哈希）+ 定点整数评分 + 无时钟/随机/环境读取；同一输入跨机器、跨进程得到同一 `planId`。评分权重与槽位规则是显式常量，改动即 bump `layoutVersion`。

## 4. 度量：怎么测而不撒谎

**结构指标（不接模型即可报，全部可复算）**

| 指标 | 定义 | 用途 |
|---|---|---|
| `pinnedPresence` | 每个硬约束 id 在 `pinned_head` 中出现的比例；开启书挡时 `pinned_tail` 命中率单列 | 必须 1.0；<1 即缺陷 |
| `stablePrefixRatio` | 最后一个缓存断点之前的 token / 总输入 token | 缓存上限估计 |
| `prefixStabilityAcrossCalls` | 相邻两次调用（同项目、不同任务）共同前缀长度 / 较短前缀长度 | 检测动态内容污染前缀 |
| `estCacheHitTokens` | 按 profile 模拟：`minPrefix` 截断、`blockTokens` 对齐后命中的 token 数 | 标注 `estimated`，非实测 |
| `estCostMult` | `(hit×hitMult + write×writeMult + miss×1.0) / total`，倍率取自 profile | 与 `pack` 基线对比 |
| `positionRisk` | `Σ tokens_i·w_i·4p_i(1−p_i) / Σ tokens_i`，p 为段中心归一化位置，w 为类别权重 | 仅内部排序/诊断（H） |
| `layoutDeterminism` | 同输入重复运行、打乱输入页顺序后 `planId` 不变 | 验收门禁 |

**真实模型 A/B（可选，需适配器）**：2×2 因子设计——`bookend ∈ {off,on}` × `stablePrefix ∈ {off,on}`，基线为当前 capsule 顺序与默认 `pack`。任务集：长任务（≥10 条硬约束）、多约束/多冲突、跨会话续接、≥32k 证据四类，每类 ≥20 题。指标：硬约束遵守率（用 lint/测试/正则**程序化判定**，不靠 LLM 打分）、锚点事实召回、任务成功率、输入/缓存/输出 token（取 provider 返回的 usage 字段）、端到端延迟、成本。统计：同题配对差，bootstrap 95% 置信区间，预先登记最小有意义效应（如遵守率 +5pp）；负结果照报。**未接真实模型时只报结构指标与 stub 自测，不得引用任何"提升 X%"结论。** 供给正确性单独度量：若某约束未进 capsule，布局无法恢复它——覆盖率与布局指标分开列。

## 5. 跨模型与跨供应商

厂商差异（窗口、tokenizer、缓存语义、最小长度、TTL、计费倍率、指令遵循）全部收进 `model-profile/v1` 数据文件，代码不出现厂商标识：

```json
{ "schema": "model-profile/v1", "id": "generic-128k",
  "contextWindow": 128000, "maxOutput": 8192,
  "tokenizer": { "kind": "estimate", "bytesPerToken": 3.6 },
  "cache": { "mode": "prefix", "minPrefixTokens": 1024, "blockTokens": 128,
             "ttlSeconds": 300, "writeMult": 1.25, "hitMult": 0.1, "breakpoints": 4 },
  "layout": { "bookend": true, "maxRepeat": 2, "tailRepeatMaxRatio": 0.15,
              "stablePrefix": true, "riskWeights": { "hard": 100, "evidence": 50, "gaps": 30 } } }
```

- 未知或 `cache.mode = "none"` 时，布局自动降级为**纯位置策略**：书挡与排序照常，缓存估算置零。任何收益都不得以某家缓存为前提。
- tokenizer 不同：结构指标用字节估算并标注误差；真实 token 以 provider usage 为准，按调用回填校准 `bytesPerToken`。前缀哈希基于规范化字节而非 token，保证跨 tokenizer 可比。
- 指令遵循弱的模型：可提高书挡权重、缩短证据中段；遵循强的模型可关闭重复以省 token。这是 profile 参数，不是代码分支。

## 6. 风险、反模式与停止条件

| 风险 / 反模式 | 表现 | 对策 |
|---|---|---|
| 重复导致 token 膨胀 | 尾部重复占预算 20%+，净成本上升 | 15% 上限、仅硬约束、精简句；`estCostMult` 与基线对比 |
| 动态内容污染前缀 | 时间戳、任务 id、最近轮次混入 head | 前缀内禁止时钟/随机；`prefixStabilityAcrossCalls` 门禁 |
| 过度优化位置牺牲证据多样性 | 中段只剩低质内容或被清空 | 每类证据保底；冲突项强制近尾；Coverage 复核 |
| 布局不可解释 | 说不清某段为何在此 | 每段带 `why` 原因码；`dropped` 记录理由 |
| 把布局收益吹成"解除窗口约束" | 营销话术 | 对外只称"位置与缓存优化"；窗口超限仍拒绝 |
| 把估算缓存命中当实测 | 报"命中率 80%" | 一律标 `estimated`；实测只取 provider usage |
| 依赖缓存做正确性 | 缓存失效即行为变化 | 布局对输出语义应中性；缓存只影响成本与延迟 |

**停止条件**：① A/B 中遵守率差 < 最小有意义效应且成本不降 → 默认关闭 bookend，仅保留稳定前缀；② `prefixStabilityAcrossCalls` 因不可控字段持续 < 0.9 → 停止宣称缓存收益，先修前缀污染；③ 尾部重复使 `estCostMult` 高于无书挡基线 → 自动降级为无重复；④ 真实模型长期不可接入 → 冻结在结构指标，不发布收益数字。

## 7. 与核心部件的关系

```text
Memory Compiler ──► Coverage Prover ──► Layout Engine ──► Renderer(pack/--layout) ──► Receipt
 (选/编译/压缩)      (义务集合校验)       (分段/排序/缓存)      (Markdown 输出)        (planId 入账)
```

- **Coverage Prover**：布局前校验 obligations；布局只做分配，不得丢义务。若裁剪导致某义务无落点，Prover 拒绝签发（STOP），不进入渲染。
- **暴露账本 / receipt**：记录 `layoutVersion`、`planId`、各段 `contentRef` 与前缀哈希、缓存属性；receipt 增列 `layout: { planId, prefixHash }`，默认输出不变。回放时可从账本还原"模型当时看到的确切顺序"。
- **Session Capsule（跨会话续接）**：续接时 `stable_prefix` 与 `pinned_head` 原样复用；上一会话摘要进入 `evidence_body`（新会话内稳定），上一轮增量与未决问题进 `dynamic_tail`；新 plan 以旧 `planId` 为 `parent`，输出 `prefixDiff` 供续接审计。
- **3.11 test-select**：测试结果每次调用可变 → 默认进 `dynamic_tail`；失败/新失败测试是强信号，提升到 `evidence_body` 末端的 `critical` 槽（紧邻 `gaps` 与 `pinned_tail`，仍在缓存断点前则随证据集稳定），带文件/测试锚点，**永不进 `stable_prefix`**。

## 8. 最小实验与验收

**三个确定性测试（先做，CI 门禁）**

1. `layout.prefix-stable`：固定项目状态，仅替换任务文本生成两次 plan → `prefix.hash` 相同、`dynamic_tail` 哈希不同、`stablePrefixRatio ≥ 0.6`（fixture 基线）；再改一条硬约束 → 前缀哈希必变。
2. `layout.pinned-bookend`：每条硬约束 id 出现在 `pinned_head`；书挡开启且预算充足时出现在 `pinned_tail` 精简段；`dropped` 中无任何硬约束/缺口；硬约束超限时返回 `REFUSE`。
3. `layout.deterministic`：同输入重复 10 次、打乱 pages 输入顺序 → `planId` 全部一致；对固定 fixture 做快照比对；改动权重必须 bump `layoutVersion`。

补充不变式测试：`obligations` 集合在布局前后相等；总 token 不超预算；`why` 原因码非空。

**可选真实模型实验**：定义 `ModelAdapter.complete({ plan, task }) → { text, usage }`，CI 用 stub（回显段哈希，验证渲染顺序），真实适配器仅在显式配置时启用；按 §4 的 2×2 设计跑 ≥80 题配对实验，预登记效应量，产出含置信区间的报告；未启用时报告只含结构指标。

## 9. 来源

[1] Liu et al., *Lost in the Middle: How Language Models Use Long Contexts*, 2023-07. https://arxiv.org/abs/2307.03172
[2] Hsieh et al., *Found in the Middle: Calibrating Positional Attention Bias Improves Long Context Utilization*, 2024-06. https://arxiv.org/abs/2406.16008
[3] Chroma, *Context Rot: How Increasing Input Tokens Impacts LLM Performance*, 2025-07. https://research.trychroma.com/context-rot
[4] Hsieh et al., *RULER: What's the Real Context Size of Your Long-Context Language Models?*, 2024-04. https://arxiv.org/abs/2404.06654
[5] Modarressi et al., *NoLiMa: Long-Context Evaluation Beyond Literal Matching*, 2025-02. https://arxiv.org/abs/2502.05167
[6] Xiao et al., *Efficient Streaming Language Models with Attention Sinks*, 2023-09. https://arxiv.org/abs/2309.17453
[7] Lu et al., *Fantastically Ordered Prompts and Where to Find Them*, 2021-04. https://arxiv.org/abs/2104.08786
[8] Zhao et al., *Calibrate Before Use: Improving Few-Shot Performance of Language Models*, 2021-02. https://arxiv.org/abs/2102.09690
[9] Wang et al., *Searching for Best Practices in Retrieval-Augmented Generation*, 2024-07. https://arxiv.org/abs/2407.01219
[10] Cuconasu et al., *The Power of Noise: Redefining Retrieval for RAG Systems*, 2024-01. https://arxiv.org/abs/2401.14887
[11] Jiang et al., *LongLLMLingua: Accelerating and Enhancing LLMs in Long Context Scenarios via Prompt Compression*, 2023-10. https://arxiv.org/abs/2310.06839
[12] Wallace et al., *The Instruction Hierarchy: Training LLMs to Prioritize Privileged Instructions*, 2024-04. https://arxiv.org/abs/2404.13208
[13] Anthropic, *Prompt caching*（2024-08 上线，持续更新）. https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching
[14] OpenAI, *Prompt caching*（2024-10 上线，持续更新）. https://platform.openai.com/docs/guides/prompt-caching
[15] DeepSeek, *Context Caching*（2024-08 起）. https://api-docs.deepseek.com/guides/kv_cache
[16] Google, *Context caching*（显式 2024-06，隐式 2025-05）. https://ai.google.dev/gemini-api/docs/caching
[17] Gim et al., *Prompt Cache: Modular Attention Reuse for Low-Latency Inference*, 2023-11. https://arxiv.org/abs/2311.04934
[18] Zheng et al., *SGLang: Efficient Execution of Structured Language Model Programs (RadixAttention)*, 2023-12. https://arxiv.org/abs/2312.07104
[19] Jiang et al., *LLMLingua: Compressing Prompts for Accelerated Inference of Large Language Models*, 2023-10. https://arxiv.org/abs/2310.05736
