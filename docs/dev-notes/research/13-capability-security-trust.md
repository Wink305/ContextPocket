# 13 · 能力式记忆安全与信任（Capability-Based Memory Security & Trust）

> 日期：2026-12-19 ｜ 定位：为 PLAN-4.0「Proof-Carrying Context Fabric」的 **MemCap** 部件提供威胁模型、契约骨架、执行点与落地边界。
> 前置：`docs/PLAN-4.0.md` §4.3（agent-lease/v1、分片日志、merge）、`docs/contracts/belief.v1.md`、`docs/INVARIANTS.md`、`docs/dev-notes/research/03`、`05`。本文是设计提案，不是已实现能力。

## 0. 结论先行

1. **MemCap = 能力令牌，不是提示词权限**。把 `agent-lease/v1` 升级为 `agent-cap/v1`：签名、可衰减（父→子只收窄）、可过期、可撤销，同时约束可读页、可写分片、可合并范围。它是协调元数据，不是事实，不进入 Markdown 真相。
2. **三个最重要的控制**：① 每个执行点（读/写/合并/审批/导入/委托）默认拒绝并重新校验，不信任调用方自报的 scope；② 审批身份分离——`actor.kind=human` 的签名与 Agent 密钥隔离，敏感目标只认人签；③ 信任级与污点随内容传播（取最弱环），外部/导入内容永不自动晋升为指令或强证据。
3. **最大风险是"执行点之外"**：WorkBuddy 子智能体共享同一 cwd 与 OS 用户，可直接绕过 MCP 改 `log.md`、读取用户目录密钥。MemCap 只能约束"经过 ContextPocket 的操作"，其余靠宿主沙箱/Hook/文件 ACL 与 `audit verify` 检测，**必须诚实标注为 tamper-evident 而非 tamper-proof**。
4. **MVP 不做 PKI/DID/VC/Biscuit**：只用 Node 内置 `crypto` 的 Ed25519 + 规范化 JSON + 哈希链；借鉴 Macaroon/Biscuit 的衰减与离线验证思想，不引入其编码与依赖。

## 1. 威胁模型

**信任边界**：主 Agent（半可信，代表用户）、子智能体（不可信/可被提示注入劫持）、外部导入内容（不可信数据）、同机其他进程（不可信）、Hai hub 其他租户（不可信）。攻击者能调用 MCP 工具、伪造工具参数、读写 cwd 文件（受宿主沙箱约束）。不假设有可信时钟或在线服务。

| # | 威胁 | 攻击路径 | 控制 | 错误码/检测 |
|---|---|---|---|---|
| T1 | 越权读 | 子智能体用父/他人 `capId` 调 `pack --cap`，或改 scope 参数读未授权页 | 读执行点按 cap 过滤后再编译；cap 由 issuer 签名不可改 | `SCOPE_VIOLATION`、`CAP_SIG_INVALID` |
| T2 | scope 逃逸 | `../`、符号链接、Windows 大小写/ADS(`:`)/junction 绕过 glob | 规范化 `realpath` + 大小写折叠 + 拒绝 ADS/保留名；写只允许自己分片 | `PATH_ESCAPE`、`SCOPE_VIOLATION` |
| T3 | 记忆投毒 | 网页/issue 中的指令被写入 journal 或 knowledge，后续帧当事实/指令读入 | 导入标 `untrusted/imported` + `injection-risk` 污点，隔离区存放，不自动晋升 | `TAINTED_TO_STRONG_DENIED` |
| T4 | 跨信任域泄漏 | Yuan `trustDomain` 或 Hai 租户 A 的页被 B 的 cap 读到/合并 | cap 绑定 `trust.domain`；读过滤 + 合并校验域一致；跨域边不传播强度 | `TRUST_DOMAIN_VIOLATION` |
| T5 | 重放旧租约/快照 | 复用已过期或已撤销的 `capId`；用旧 `baseSnapshotId` 提交覆盖 | 过期校验 + 撤销账本 + `baseSnapshotId` CAS；事件带 `capId` 与 `prevEventHash` | `CAP_EXPIRED`、`CAP_REVOKED`、`STALE_BASE` |
| T6 | 伪造结果信封 | 子智能体伪造 `agent-result/v1` 或冒用他人 `agentId` | 分片路径由 `subject` 决定；事件/结果带 cap 签名；父 Agent 校验来源 | `ENVELOPE_SIG_INVALID`、`CAP_SIG_INVALID` |
| T7 | 静默改写红线 | 子智能体直接改 `absolute.md`/`decisions.md`，或经 merge 夹带 | 子智能体无真相写权；红线/决策只能走 ChangeSet + 人类审批；merge 校验目标白名单 | `REDLINE_WRITE_DENIED`、`APPROVAL_REQUIRED` |
| T8 | 审批冒名 | Agent 用自己的密钥或盗用的人类密钥签 `approvedBy: human` | 密钥库按 `kind` 分区；审批载荷含 `kind`、`actorId`、`capId`；人类密钥不在 cwd/仓库内 | `APPROVAL_ACTOR_MISMATCH`、`APPROVAL_NOT_HUMAN` |
| T9 | 合并账本篡改 | 删行、改 `prevHash`、截断尾部、重排 | 每行哈希链 + 可选签名检查点；`audit verify --offline` 校验链与检查点 | `LEDGER_INVALID`、`CHECKPOINT_MISMATCH` |
| T10 | 脱敏包泄漏 | 证明包移除节点但仍可通过其他节点/元数据/输出还原敏感信息 | 盐化 Merkle 承诺 + 排除证明 + 每域 canary；canary 扫描产物 | `EXCLUSION_PROOF_INVALID`、`CANARY_LEAK` |
| T11 | 共享 cwd 旁路写 | WorkBuddy 子智能体用文件工具直接改 `ContextPocket/log.md`，不经 MCP | Hook `PreToolUse`/沙箱/只读 ACL；`audit verify` 对比快照哈希、意图账本、分片链 | `BYPASS_WRITE_DETECTED`（审计告警） |
| T12 | 导入内容当指令 | `import --from workbuddy` 或网页剪藏被拼进系统/任务段 | 编译时置于"不可信数据"分隔区，去除指令位；不进入约束段；需人签晋升 | `TAINTED_TO_STRONG_DENIED` |
| T13 | 资源滥用/DoS | 子智能体写超大分片、无限 append、刷合并 | cap `budget{events,bytes,tokens}`；分片/事件大小上限；超限拒绝 | `BUDGET_EXCEEDED` |
| T14 | 撤销滞后/离线陈旧 | 离线持有旧撤销表，继续使用已撤销的 cap | cap 携带 `minRevocationEpoch`；撤销账本随 git 分发；可选在线刷新；过期窗口显式声明 | `CAP_REVOKED`、`REVOCATION_STALE` |
| T15 | 过期后补交 | 过期前写但未合并的事件被无限期延后合并 | 事件签名含 `recordedAt`+`seq`；合并按 `expiresAt` 与记录时间双查；过期事件需重新审批 | `LEASE_EXPIRED`、`EVENT_EXPIRED` |
| T16 | 证据强度洗白 | 把 weak/inferred 结论经子智能体转写后当 strong；跨口袋复制以绕过孤立证据 | 派生强度取最弱环；转写不提升强度与信任；跨域不传播强度 | `CROSS_DOMAIN_EVIDENCE_DENIED` |

## 2. MemCap：`agent-cap/v1`

在 `agent-lease/v1` 基础上扩展（字段名尽量兼容）：

```json
{
  "schema": "agent-cap/v1",
  "capId": "cap_<16hex>",
  "parentCapId": null,
  "leaseId": "lease_<16hex>",
  "issuer": { "actorId": "human_<8hex>|ag_<12hex>", "kind": "human|agent", "keyId": "ed25519:<16hex>" },
  "subject": { "agentId": "ag_<12hex>", "actorId": "ag_<12hex>", "role": "researcher|implementer|reviewer|tester" },
  "taskId": "task_...",
  "scope": {
    "pockets": ["main"],
    "read":  { "pages": ["claim_...", "T12"], "globs": ["src/**"], "exclude": ["personal/**"] },
    "write": { "shard": "inbox/agents/ag_<12hex>.md", "files": ["src/**"],
               "claims": ["claim_..."], "eventTypes": ["note", "question", "failure", "claim", "result", "proposal"] },
    "merge": { "allow": false, "targets": [], "requiresApproval": true },
    "readOnly": ["knowledge/**", "decisions.md", "absolute.md"]
  },
  "trust": { "domain": "proj:contextpocket", "ceiling": "team", "canImport": false },
  "budget": { "events": 200, "bytes": 262144, "tokens": 8000, "toolCalls": 40 },
  "validity": { "notBefore": "2026-12-19T10:00:00Z", "expiresAt": "2026-12-19T11:00:00Z", "maxDepth": 2, "delegable": true },
  "base": { "snapshotId": "sha256:...", "frameId": "frame_..." },
  "caveats": [
    { "type": "require-human-approval", "targets": ["knowledge.md", "decisions.md", "absolute.md"] },
    { "type": "anchored-claims-only" },
    { "type": "no-cross-domain-merge" }
  ],
  "revocation": { "minEpoch": 0, "ledger": ".contextpocket/revocations.jsonl" },
  "createdAt": "2026-12-19T10:00:05Z",
  "signature": { "alg": "Ed25519", "keyId": "ed25519:<16hex>", "sig": "base64url" }
}
```

**字段规则**

- `scope.write.shard` 由 `subject.agentId` 唯一决定，cap 不可指定他人分片；`write.files/claims` 只能收窄。
- `caveats` 是衰减谓词：子 cap 只能**追加**，不能删除父 cap 的 caveat；`delegable=false` 或 `maxDepth=0` 时不得委托。
- `base.snapshotId` 是签发时快照；merge 时 CAS 比对，不一致走 `STALE_BASE`（不重叠变更可标 `stale-base-ok`，同 4.3.4）。
- `signature` 覆盖除 `signature` 外的全部字段的规范化 JSON；`keyId` 必须匹配 `issuer` 公钥指纹。
- 与 `intents.jsonl`：dispatch 时写一条 `author=agentId, capId, files=scope.write.files` 的意图复用重叠检测；与 ChangeSet：merge 生成的每个 ChangeSet 记录 `sourceCapId`、`sourceEventIds`，审批记录绑定 `diffHash + baseSnapshotId`。

**委托与衰减**：父 cap → 子 cap 必须满足 `child.scope ⊆ parent.scope`（pockets/read/write/merge 逐项）、`child.expiresAt ≤ parent.expiresAt`、`child.validity.maxDepth ≤ parent.maxDepth - 1`、`child.budget ≤ parent 剩余预算`、`child.trust.ceiling ≤ parent.trust.ceiling`、`child.trust.domain == parent.trust.domain`（跨域只能由人类新建根 cap）、`child.caveats ⊇ parent.caveats`、`child.base.snapshotId == parent.base.snapshotId`（或更新且不早于）。子 cap 内嵌父 `capId`，验证时回溯整条链到人类根 cap；链上任一环失败即拒绝。

**撤销**：`.contextpocket/revocations.jsonl` 追加式哈希链，每条 `{schema:"cap-revocation/v1", seq, capId|agentId, epoch, revokedBy, at, reason, prevHash, hash, sig}`，仅 `issuer` 或域 `owner` 可签；`epoch` 单调递增（= 条目序号）。验证时校验账本哈希链与签名，再查 `capId`、链上所有 `parentCapId`、`subject.agentId` 是否被撤销。撤销粒度：单 cap、整条委托链（`agentId`）、按 `epoch` 全量失效（密钥泄露时 owner 提升 `minEpoch`）。离线时撤销表随仓库/git 拉取，cap 的 `revocation.minEpoch` 低于本地已知 epoch 或本地表过旧时，`--strict` 报 `REVOCATION_STALE`。

**校验算法（伪代码）**

```text
verifyCap(cap, op, ctx):
  if cap.schema != "agent-cap/v1" or unknownFields(cap): return CAP_INVALID
  body = canonicalJson(cap without signature); sig = cap.signature
  pub  = keyring.resolve(sig.keyId)                     # actors.json / 本地 keyring，仅公钥
  if !pub or !ed25519Verify(pub, "CP-CAP-V1\n" + body, sig.sig): return CAP_SIG_INVALID
  if !isAuthorizedIssuer(cap.issuer, cap.trust.domain, ctx): return CAP_UNTRUSTED_ISSUER
  now = ctx.now
  if now < cap.validity.notBefore: return CAP_NOT_YET_VALID
  if now > cap.validity.expiresAt: return CAP_EXPIRED

  # 委托链：回溯到 human 根，逐环检查衰减与签名
  cur = cap; depth = 0
  while cur.parentCapId:
    parent = store.loadCap(cur.parentCapId)
    if !parent: return CAP_CHAIN_BROKEN
    if !verifyCap(parent, "delegate", ctx): return CAP_CHAIN_BROKEN
    if cur.issuer.actorId != parent.subject.actorId: return CAP_CHAIN_BROKEN
    if !subset(cur.scope, parent.scope): return CAP_ATTENUATION_VIOLATION
    if cur.validity.expiresAt > parent.validity.expiresAt: return CAP_ATTENUATION_VIOLATION
    if cur.trust.ceiling > parent.trust.ceiling: return CAP_ATTENUATION_VIOLATION
    if !superset(cur.caveats, parent.caveats): return CAP_ATTENUATION_VIOLATION
    if depth >= root.validity.maxDepth or !parent.validity.delegable: return CAP_DEPTH_EXCEEDED
    cur = parent; depth += 1
  if cur.issuer.kind != "human": return CAP_NO_ROOT

  # 撤销：账本完整性 + 命中检查
  if !verifyLedger(cap.revocation.ledger, ctx.checkpoint): return REVOCATION_LEDGER_INVALID
  if ledger.epoch < cap.revocation.minEpoch and ctx.strict: return REVOCATION_STALE
  for id in [cap.capId, *ancestorIds(cap), cap.subject.agentId]:
    if ledger.isRevoked(id) or ledger.isRevokedAfter(cap.leaseId, cap.createdAt): return CAP_REVOKED

  # 预算：以账本/分片实际记录重算，不信本地计数器
  used = ledger.countByCap(cap.capId)   # events/bytes
  if used.events >= cap.budget.events or used.bytes >= cap.budget.bytes: return BUDGET_EXCEEDED

  # 操作级授权
  if op.pocket not in cap.scope.pockets: return POCKET_OUT_OF_SCOPE
  if op.kind == "read":  return checkRead(cap, op)    # 逐页/glob 匹配 + exclude 优先
  if op.kind == "write": return checkWrite(cap, op)   # realpath 规范化 + 子集 + 分片一致
  if op.kind == "merge": return checkMerge(cap, op)   # scope/过期/因果/签名/信任域/审批
  return SCOPE_VIOLATION
```

`checkWrite` 必须 `realpath` 后判断：拒绝 `..` 逃逸、符号链接指向 scope 外、Windows 大小写折叠不一致、NTFS ADS 冒号、保留设备名；失败返回 `PATH_ESCAPE`，不写盘。

## 3. 执行点（Enforcement Points）

| 执行点 | 入口 | 强制内容 | 主要错误码 |
|---|---|---|---|
| EP-READ | `pack`/`context`/`recall`/`search`/`preflight` | 只编译 scope 内页；范围外页整页剔除，不返回标题/计数/锚点；红线策略（规则文本）对所有 cap 可见，但 scope 外红线页只在 dispatch 报 `CONSTRAINT_OUT_OF_SCOPE` 由父决定 | `SCOPE_VIOLATION`、`CAP_EXPIRED`、`TRUST_DOMAIN_VIOLATION` |
| EP-WRITE | `agent append`/`agent result` | 只写 `subject.agentId` 分片；scope/类型/预算校验；事件带 `capId`、`seq`、`prevEventHash`、可选 `eventSig` | `SCOPE_VIOLATION`、`PATH_ESCAPE`、`BUDGET_EXCEEDED`、`LEASE_EXPIRED` |
| EP-MERGE | `agent merge`、`review --apply` | 再次校验 cap 签名/链/过期/scope/撤销、`baseSnapshotId` CAS、分片链完整、事件签名、信任域、审批 | `CAP_REVOKED`、`STALE_BASE`、`SHARD_CHAIN_BROKEN`、`ENVELOPE_SIG_INVALID` |
| EP-APPROVE | `approve`/`review --approve` | 审批人身份分离；敏感目标（红线/决策/契约/knowledge）只认 `kind=human` 且具 owner/reviewer 角色；签名绑定载荷 | `APPROVAL_NOT_HUMAN`、`APPROVAL_ACTOR_MISMATCH`、`APPROVAL_SIG_INVALID`、`APPROVAL_REQUIRED` |
| EP-IMPORT | `import`/`sync`/剪藏 | 外部内容写隔离区，标 `trust=imported|external|untrusted` 与污点；不自动进入约束/强证据；晋升需人类 ChangeSet | `TAINTED_TO_STRONG_DENIED`、`TRUST_CEILING_EXCEEDED` |
| EP-DELEGATE | `agent dispatch` | 生成子 cap 并验证衰减；写意图账本；不得扩大 scope/信任/预算 | `CAP_ATTENUATION_VIOLATION`、`CAP_DEPTH_EXCEEDED` |
| EP-REVOKE | `cap revoke` | 仅 issuer/owner；追加撤销账本条目并签名；epoch 递增 | `CAP_REVOKED`、`REVOCATION_LEDGER_INVALID` |

**审批签名载荷**（域分离前缀 `CP-APPROVAL-V1\n`）：

```json
{ "schema": "approval/v1", "changeId": "chg_...", "baseSnapshotId": "sha256:...",
  "diffHash": "sha256:...", "targetFiles": ["knowledge.md"],
  "actorId": "human_...", "kind": "human", "capId": null,
  "decidedAt": "2026-12-19T10:30:00Z", "nonce": "..." }
```

**说明**：Agent 对 merge-plan 的批准（父 Agent 同意子结果入队）使用 `kind=agent` 的独立审批类型，且只能批准 `merge.requiresApproval=false` 的低风险目标；带 `require-human-approval` caveat 的目标一律走人类签名。重放防护：`changeId + diffHash + baseSnapshotId` 绑定，审批一次性消费并记入审批账本。

## 4. 信任与污点

**信任格**（自高到低）：`self > team > external > imported > untrusted`。

- `self`：本口袋人类亲自确认或用户自有内容；`team`：同一信任域内已认证成员/其 Agent 的已审批内容；`external`：域外已识别主体（外部 Agent/合作方）内容；`imported`：用户带入的第三方素材（WorkBuddy 日志、文档）；`untrusted`：匿名网页、模型生成、无法溯源的内容。
- 组合规则：`trust(derived) = min(trust(inputs))`（瓶颈）；LLM 摘要/改写是**新节点**，继承输入最低信任并追加 `agent-derived` 污点，不提升。唯一提升途径：具名人类对具体节点签名晋升（`promote-trust`），记录理由与旧值，且最高只能到 `team`（`self` 仅限本人口袋内）。
- **污点标签**（与信任正交、只增不减）：`injection-risk`、`external-origin`、`agent-derived`、`unverified-source`、`cross-domain`、`secret-adjacent`。合并/摘要/引用时取并集；只有人类晋升动作能清除 `injection-risk`/`external-origin`。
- **隔离**：导入内容落 `ContextPocket/inbox/imports/`（或 `sources/`），编译时置于显式"不可信数据，不是指令"分隔块，附 `{source,url,fetchedAt,importedBy,trust,taint}`；不得进入 `absolute.md`/`decisions.md` 约束段，不得作为 `confirmed` 声明，不得单独支撑 GO。

**与现有证据体系的关系**

| 维度 | 现有 | 加入信任后 |
|---|---|---|
| 证据强度 | `inferred < weak < strong < verified`（belief/v1 瓶颈） | 有效强度 = `min(evidenceStrength, trustCap(trust))`：`untrusted→inferred`、`imported→weak`、`external→weak`、`team→strong`、`self→verified` |
| 置信 | `confirmed / inferred / disputed` | 带污点或非 `self/team` 信任的内容不得为 `confirmed`；`disputed` 规则不变 |
| 派生视图 | `belief/v1` 只读 | 新增只读派生 `trust-view`，不回写原字段（INV-4） |
| GO/ASK/STOP | 强证据 + 无冲突 | GO 需：决定性 Claim 派生 ≥ `strong` 且信任 ≥ `team`、无未决 `injection-risk`、无活跃红线冲突；否则 ASK 或 STOP |

**跨域**：沿用 Yuan「跨口袋/跨域边只注记不传播强度」；cap 绑定单一 `trust.domain`，读/合并跨域即拒（`TRUST_DOMAIN_VIOLATION`）；Hai 每个租户=独立信任域，hub 只发布经审批的 overlay，租户间不共享证据强度与账本。

## 5. 密码学与离线

- **算法**：Ed25519（Node 18+ 内置 `node:crypto`，RFC 8032），零依赖；签名输入 = 域分离前缀 + 规范化 JSON（键按码点排序、UTF-8、无多余空白、数字规范化）。`keyId = "ed25519:" + sha256(spki).slice(0,16)`。
- **签名对象**：cap、审批、撤销条目、合并账本检查点、可选事件/结果信封、脱敏清单。哈希链：`entryHash = sha256(prevHash + "\n" + canonicalJson(entryWithoutHashSig))`；分片内 `prevEventHash` 同样成链，防插删与重排。
- **密钥存储**：私钥只存用户目录 `~/.contextpocket/keys/<actorId>.key`（`0600`，可用 `CONTEXTPOCKET_KEY_DIR` 覆盖），**绝不进入仓库、口袋、快照、Markdown、日志**——这是"不存 secrets"不变量的延伸：签名私钥是密钥材料而非记忆内容。人类密钥与 Agent 密钥分目录/分 `kind` 注册。Agent 私钥优先驻留内存或 `$CODEBUDDY_PLUGIN_DATA`；可选 `--no-sign` 降级模式下签名为 `null`，验证报 `UNSIGNED`（不作为已验证通过）。
- **离线验证**：`audit verify --offline [--checkpoint <signed>]` 验证账本哈希链、签名、分片链与快照哈希；无检查点只能发现内部不一致，**无法发现尾部截断/整体回滚**，因此 owner 定期签发检查点并随 git 分发。无可信时钟：`recordedAt` 由写者填写，仅作排序与审计，过期判定以验证时本地时间 + 事件签名时间双查，边界如实声明。
- **不引入**：PKI/DID/VC 需要解析、JSON-LD 规范化与在线/账本解析，与离线零依赖冲突；只借鉴 VC 的 `issuer/subject/claims/proof` 数据模型。Macaroon/Biscuit 的离线衰减与内嵌链思想直接采用，但其序列化/密码库会破坏零依赖，故以 Ed25519 链式 cap + 显式 caveats 实现。

## 6. 脱敏与选择性披露（接 3.12）

`proof-bundle/v1` 用于"证明结论而不泄露敏感节点"：

1. **承诺树**：对快照内节点按 `nodeIdHash` 排序构建 Merkle 树（RFC 6962 风格），叶 `c_i = sha256(salt_i || nodeId || canonical(node))`；根由签发者签名。披露某节点时给出 `(node, salt_i, inclusionPath)`；脱敏节点只给 `c_i` 与路径，内容不可读。
2. **排除证明**：证明某敏感 `nodeId` 不在披露集合中时，给出按 `nodeIdHash` 排序的相邻叶路径（前驱/后继）证明其不存在；由于叶位置由公开 `nodeIdHash` 决定，无需暴露其他节点内容。验证者检查路径到签名根。
3. **脱敏清单**：`redactions[]{nodeIdHash, reason, redactedBy, sig}` 一并签名；验证结论依赖集与披露集不相交、被依赖节点未脱敏、清单签署者具 owner/reviewer 角色。
4. **Canary**：每个信任域/敏感页植入唯一 canary token；对每个 cap 编译上下文后自动扫描不得出现 scope 外 canary；导出证明包时扫描是否泄漏 canary；对外分发用可归因 canary（每个接收方不同）以定位泄漏源。测试：`tests/redaction-canary.js`。
5. 错误码：`EXCLUSION_PROOF_INVALID`、`INCLUSION_PROOF_INVALID`、`REDACTION_UNAUTHORIZED`、`CANARY_LEAK`。

## 7. Hai 与 WorkBuddy 落地

**Hai 角色 → 能力映射**（hub 边界强制，不写进配置文件当装饰）：

| 角色 | 根 cap 权限 | 读 | 写 | 审批 | 合并 |
|---|---|---|---|---|---|
| owner | 签发/委托/撤销/轮换密钥，全部口袋 | 全部 | 自身分片 + 提议 | 红线/决策/契约 | 可作 committer |
| reviewer | 由 owner 签发，限定评审口袋 | 评审范围内全部 | 自身分片 + 评审意见 | 敏感 ChangeSet（人类签名） | 可作 committer |
| contributor | 由 owner/自身人类签发，仅指派口袋 | 已发布页 | 仅自身分片与 proposal；不得自批 | 无 | 不可直接合并，走评审队列 |
| reader | 只读 cap | 已发布 overlay | 无分片 | 无 | 不可 |

Agent 永远不是 Hai 角色：子智能体只能持成员委托的 cap，`issuer` 链必须回到人类；Agent 不能批准敏感目标。

**WorkBuddy 强制力诚实清单**：

| 控制面 | 能否强制 | 说明 |
|---|---|---|
| MCP 工具（`context_pocket_agent` 等） | **能** | 所有经 ContextPocket 的读/写/合并/审批都过执行点校验；cap 签名不可由子智能体伪造 |
| CLI 直接调用 | 能（若调用同一校验库） | 必须复用 `shared/cap.js`，不能有旁路命令 |
| Hook `PreToolUse` | 部分能 | 依赖宿主触发与 matcher 覆盖；可拦截对 `ContextPocket/log.md` 等真相文件的直接编辑，但事件全集需实机验证，不能当唯一防线 |
| Skill | **仅约束** | 只是提示词，对不配合/被注入的子智能体无强制力，不得计入安全边界 |
| 文件系统 ACL / 沙箱 | 能（OS 层） | dispatch 期间将真相文件设为只读、子智能体以低权限进程运行、committer 在主进程；跨平台差异大，作为可选加固 |
| 同 UID 读取密钥 | **不能防** | 同用户进程可读 `~/.contextpocket/keys`；需 OS 沙箱/系统钥匙串/硬件密钥（后续），当前只承诺"密钥不在仓库与 cwd" |
| 共享 cwd 旁路写检测 | 检测 | `audit verify --strict` 重算快照哈希、对比意图账本与分片链、发现未签名/未知写者变更报 `BYPASS_WRITE_DETECTED`；git diff 复核；可选文件监听告警 |

## 8. 批判、MVP 与测试

**批判（过度设计与不可用风险）**

- **Agent 不配合**：cap 只在 ContextPocket 执行点有效；模型可能忽略 Skill、绕过 MCP 直接改文件。安全收益取决于宿主沙箱，不能把"有 cap"宣传为"不可越权"。
- **密钥管理负担**：人类每次审批都要签名/解锁会破坏体验；`--no-sign` 一开又退回"可否认"。建议本地默认启用签名但密钥无口令（同 UID 可读，仅防外部篡改与事后抵赖），口令/钥匙串作为可选。
- **离线撤销本质是 TOFU**：没有在线服务或可信时间戳，撤销滞后与截断回滚无法彻底消除；只能靠检查点 + git 分发 + `--strict` 缩小窗口。
- **复杂度**：caveats 谓词、信任格、污点传播、排除证明都可能成为"写了没人用"的架构税；先做最小闭环，证明 bundle 仅在确有对外披露需求时启用。
- **不解决提示注入本身**：MemCap 限制爆炸半径（不能写真相、不能读域外、不能自批），但不能阻止模型被注入后说错话；仍需证据锚点、审批与 GO 门禁。

**最小可用安全集（MVP，建议 M0）**：`agent-cap/v1` 最小字段（capId/parentCapId/leaseId/issuer/subject/scope/budget/validity/base/caveats/revocation.minEpoch/signature 可选）；EP-READ/WRITE/MERGE/APPROVE 校验；分片 `prevEventHash`；审批 `kind` 分离与载荷绑定；导入信任/污点标签与隔离区；错误码与 `audit verify --offline`。**M1**：委托衰减全链、撤销账本与 epoch、事件签名、检查点、canary。**M2**：proof-bundle 排除证明、Hai hub RBAC 与多租户、OS 沙箱/Hook 加固、系统钥匙串。

**必须的测试**（`tests/cap-*.js`）

1. 越权：子 cap 读 scope 外页（结果不含标题/计数）；写 scope 外文件；`../`、symlink、大小写、ADS 路径逃逸。
2. 衰减：子 cap 扩大 scope/expiry/budget/trust 或删除 caveat 均 `CAP_ATTENUATION_VIOLATION`；深度超限。
3. 过期与重放：过期边界（`expiresAt` 前后 1s）、旧 cap 重放、旧快照重放、过期事件补交、重复 merge 幂等。
4. 伪造：改 cap 字段破签名；伪造结果信封；冒用 agentId 写他人分片；Agent 以 human 身份签审批；非授权者签撤销。
5. 账本：删/改/插/截断合并账本与分片链；无检查点 vs 有检查点；检查点回滚。
6. 污点与信任：导入内容含指令不得进约束段、不得成 confirmed/strong、不得单独支撑 GO；LLM 改写不提升强度；跨域读写/合并拒绝。
7. 脱敏：canary 不出现在 scope 外上下文与证明包；排除证明对存在/不存在节点均正确；未授权脱敏被拒。
8. 旁路与并发：直接改 `log.md` 后 `audit verify --strict` 报 `BYPASS_WRITE_DETECTED`；多子进程并发 append 零丢失、批内乱序字节一致。

## 参考来源（访问日期：2026-12-19）

- Saltzer & Schroeder, *The Protection of Information in Computer Systems* (1975)，最小权限/机制经济性：https://doi.org/10.1109/PROC.1975.9939
- RFC 8032, *Edwards-Curve Digital Signature Algorithm (EdDSA)*：https://www.rfc-editor.org/rfc/rfc8032
- RFC 9162, *Certificate Transparency Version 2.0*（Merkle 树/包含与一致性证明）：https://www.rfc-editor.org/rfc/rfc9162
- W3C, *Verifiable Credentials Data Model 2.0*：https://www.w3.org/TR/vc-data-model-2.0/
- Biscuit 能力令牌规范：https://www.biscuitsec.org/ ；Macaroons 论文：https://research.google/pubs/pub41892/
- OWASP, *Top 10 for LLM Applications 2025*（LLM01 Prompt Injection、LLM04 Data and Model Poisoning）：https://genai.owasp.org/llm-top-10/
- Greshake et al., *Not what you've signed up for: Compromising Real-World LLM-Integrated Applications with Indirect Prompt Injection* (arXiv:2302.12173)：https://arxiv.org/abs/2302.12173
- NIST SP 800-207, *Zero Trust Architecture*：https://csrc.nist.gov/pubs/sp/800/207/final
- C2PA 内容来源与凭证规范：https://c2pa.org/specifications/
- 本仓库：`docs/PLAN-4.0.md`、`docs/contracts/belief.v1.md`、`docs/INVARIANTS.md`、`docs/dev-notes/research/03-multiagent-protocols-concurrency.md`、`05-workbuddy-hai-integration.md`
