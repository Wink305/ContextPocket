# Exchange Fabric：跨工作区证明包（原 3.12 并入 4.0）

> 作者：密码学/可验证系统架构师（子智能体 general-purpose-7）· 2026-12-19
> 状态：设计提案，供 4.0 规划合并；未改代码、未改 schema。
> 依据：`docs/ROADMAP.md` §10、§3、§5；`docs/CANONICALIZATION.md`；`docs/GRAPH-VERIFICATION.md`；`docs/contracts/workspace-retrieval.v1.md`；`docs/contracts/relation.v1.md`；`docs/PLAN-4.0.md`；`shared/merkle.js`、`shared/graph-receipt.js`、`shared/graph-primitives.js`、`shared/graph-store.js`、`shared/memory-snapshot.js`、`shared/event-id.js`、`shared/memory-changeset.js`、`shared/merge.js`。

---

## 0. 结论先行

1. **证明包不是"图快照"**，而是可携带的**上下文/结论/来源证明**：一个签名容器，内装最小充分子图、Merkle 包含/排除证明、脱敏清单，以及可选的 Context Frame、Session Capsule、Coverage 与 receipt。
2. **对外只有一个可验证对象**：`proof-packet/v1`，权威形态是 `.ctxproof`（规范 JSON），`.ctxproof.md` 是同一字节的人读封装（frontmatter + 单个 `json` 围栏，沿用 `.ctxsession.md` / `knowledge/relations.md` 先例）。`.ctxpack.md` 是"交付给模型的上下文包"，`.ctxsession.md` 是"任务续接态"，`.ctxproof` 是"交给别人验证的证据"；三者可互相引用，证明包可把它们作为 payload 携带。
3. **`graphRoot` 的语义要写死**：证明包里的 `graphRoot` 是**交付子图（脱敏、选摘之后）的根**；另用签名覆盖 `sourceGraphRoot`、选择策略与脱敏清单摘要，把"交付图 ↔ 源图"的映射变成签发者声明，而不是假装离线方能看到源图。
4. **冲突只有一套真相表示**：`merge-conflict/v1` 是合并计划里的**瞬时检测结果**；经批准落盘时物化为 `Conflict` 节点 + `conflicts-with` 边（单口袋 schema `node-graph/v5`、`canonicalization/v3`）。旧 v4 图缓存重建，旧 receipt v2 走冻结的 v2 验证 profile，仍可离线验证。
5. **最小可用切片**：单结论包（1 条 Claim + 支撑路径 + 敏感兄弟节点排除证明 + Ed25519 签名 + 单文件离线 verifier），先于全图包、先于联邦查询。

---

## 1. 架构定位：Exchange Fabric 在 PCCF 中的角色

Proof-Carrying Context Fabric（PCCF）六个平面：Memory Compiler（快照→投影）、Context Frame（供给页表与暴露账本）、Continuity Kernel（Session Capsule）、Concurrency Fabric（MemCap + journal + Merge Kernel）、Evidence Fabric（3.11 的 provider/符号/测试证据）、**Exchange Fabric（本任务）**，以及横切的 **Trust Plane**（`actor/v1`、Ed25519、哈希链账本、`trustDomain`、审批）。

Exchange Fabric 是 PCCF 的**边界层**，只做四件事：`export → verify → import → federate`。它不产生新事实、不写本地真相、不建立信任传递。

| PCCF 对象 | 证明包中的角色 | 绑定方式 |
|---|---|---|
| Context Frame | 可选 payload：证明"当时给了模型什么、缺什么" | `digest = sha256(canonical(frame))`；`snapshot.graphRoot` 必须等于 `sourceGraphRoot` 或声明为派生自 `parentFrameId` |
| Coverage Certificate | 可选 payload：硬约束/必需证据的覆盖账本 | 与 frame 同包；`pinned` 页必须能在 `nodes`/anchors 中解析，否则验证失败 |
| Session Capsule（`.ctxsession.md`） | 可选 payload：任务续接态 | 同 `.ctxsession.md` 的 `capsuleHash`；无锚点项已在生成期排除 |
| Journal / Merge（`merge-plan/v1`、`merge-conflict/v1`） | 冲突物化为 `Conflict` 节点；合并账本哈希链可作为 attestation 附入 | `provenance.mergeConflict` 回指 `planId`/`conflictId` |
| Receipt v2（`.ctxpack.md` 内嵌） | 作为 `attestations.receipts[]` 附入，不重写旧回执 | 按 `v` 与 `graphSchema`/`canonicalization` 分派验证 |
| Evidence Fabric | 子图里的 Evidence/Test/Symbol 节点与 `supports`/`verifies` 边 | 强度仍按 `unknown < inferred < weak < strong < verified` 格序 |

**"对方不需要整图、不需要装 ContextPocket、不需要联网"如何成立**：规范 + 测试向量 + 单文件 verifier。`tools/verify-proof.js`（Node ≥18，零 require，仅用内置 `crypto` 的 sha256 与 Ed25519；约 400 行）是规范的可执行参照，`tests/fixtures/proof-packet/vectors.json` 给出 3 份有效包与逐字段篡改向量。第三方也可按规范用任何语言重写。

---

## 2. 证明包 schema：`proof-packet/v1`

```json
{
  "packetVersion": "proof-packet/v1",
  "graphSchema": "node-graph/v5",
  "workspaceSchema": "workspace-graph/v6",
  "canonicalization": "canonicalization/v3",
  "graphRoot": "sha256:<交付子图的根>",
  "leafCount": 42,
  "sourceGraphRoot": "sha256:<源图根，可为 null>",
  "sourceLeafCount": 1234,
  "createdAt": "2026-12-19T10:00:00+08:00",
  "issuer": { "actorId": "actor_...", "displayName": "...", "workspace": "ws_<16hex>", "pockets": ["pkt_<16hex>"] },
  "scope": { "pockets": ["pkt_<16hex>"], "asOf": "2026-12-01", "includeDerived": false, "trustDomains": ["td:pkt_<16hex>"] },
  "selection": { "policy": "minimal-sufficient-subgraph/v1", "roots": ["claim:..."], "queryDigest": "sha256:...", "maxHops": 2, "budget": { "maxNodes": 200, "maxEdges": 400 }, "trimmed": [] },
  "nodes": [],
  "edges": [],
  "proofs": [ { "kind": "inclusion", "nodeId": "claim:...", "artifact": { "schema": "graph-proof/v1", "canonicalization": "canonicalization/v3", "graphSchema": "node-graph/v5", "kind": "inclusion", "nodeId": "claim:...", "root": "sha256:...", "leafCount": 42, "index": 7, "leafHash": "sha256:...", "siblings": ["sha256:..."] } } ],
  "redactions": [ { "nodeId": "claim:secret", "reason": "third-party", "exclusionProof": { "schema": "graph-proof/v1", "kind": "exclusion", "nodeId": "claim:secret", "predecessor": {}, "successor": {}, "root": "sha256:...", "leafCount": 42 } } ],
  "frames": [ { "frameId": "frame_...", "schema": "context-frame/v1", "body": {}, "digest": "sha256:..." } ],
  "sessions": [ { "taskId": "task_...", "schema": "session-capsule/v1", "body": {}, "digest": "sha256:..." } ],
  "attestations": { "coverage": null, "receipts": [] },
  "signature": { "alg": "Ed25519", "keyId": "ed25519:<hex(sha256(pub32))>", "publicKey": "<base64url 32B>", "sig": "<base64url 64B>" }
}
```

**字段规则**

- `nodes`/`edges` 是**规范记录**（14 字段 / 13 字段，缺省显式写出），按 `id`、`(from,to,type)` 码点序排序，不得重复。`edges` 两端必须都在 `nodes` 中（子图闭合；跨包引用用 `externalRefs` 显式声明，不计入根）。
- `proofs` 对 `nodes` 中**每个节点**给一条包含证明（`leafCount` 为交付图叶子数，`index` 必须在界内，路径长度 = `ceil(log2 leafCount)`，直接复用 `shared/merkle.js` 工件与 `verifyProofArtifact` 语义）。边不单独做叶，而是进入其 `from` 节点的出边摘要列表（与 `CANONICALIZATION.md` §4 一致），因此**子图必须包含每个已含节点的全部出边**，否则叶哈希无法重算；选择器据此做闭包。
- `frames`/`sessions`：`digest = sha256(canonicalBytes(body))`；body 里的锚点必须能在 `nodes` 或 `externalRefs` 中解析，解析不到即验证失败（不猜）。
- `signature` 可选。缺失时验证报告 `signed: false, trust: "unsigned"`，**不当作可信**；自签包只证明完整性，verifier 必须区分 `keyPinned`（本地信任库命中）与 `keyUnpinned`。

**规范序列化与签名载荷**

- 序列化：`canonicalization/v3` 值编码（NFC、键按 UTF-16 码元序、禁浮点、显式 null）。文件落盘用 `canonicalBytes` 的确定性 JSON 等价物（2 空格缩进、LF、末尾换行）只为可读；**签名永远针对 `canonicalBytes`**，不针对缩进文本。
- 域分离：`signingInput = UTF8("ctxproof\u0000proof-packet/v1\u0000") ‖ canonicalBytes(unsignedPacket)`，其中 `unsignedPacket` 为删去 `signature` 键后的对象。前缀以 `0x00` 结尾，与自定界编码拼接无歧义，且与节点叶/内部节点/边摘要（`0x00`/`0x01`/`0x02`）域分离。
- 算法：Ed25519（Node 18+ `crypto.sign(null, input, key)` / `crypto.verify(null, input, key, sig)`），对应 RFC 8032；`keyId` 是公钥哈希不是身份，信任需另行钉住公钥。

**选择最小充分子图**（复用 Query IR / belief trace / `invariant-check` 删除式最小化）

```text
selectSubgraph(graph, request):
  seeds   = resolve(request.roots)                  # claim/file/event，按稳定身份
  trace   = belief.trace(seeds)                     # 最强支持路径 + 反驳 + 约束/决策
  core    = closure(seeds ∪ trace)                  # 节点 + 全部出边 + 两端闭合
  for n in sorted(core.nodes − seeds, by id):       # 确定性顺序
    if verdict(core − n) == verdict(core): core.remove(n)
  if budgetExceeded(core): 仅裁非 pinned 的叶节点，记入 selection.trimmed
  return sort(core)
```

**效率**：叶哈希为 32 字节，包含证明 = `ceil(log2 N) × 32B + 叶前像`；10k 节点约 14 个兄弟哈希（448B）+ 节点记录（约 0.3–0.6KB）。排除证明 = 相邻两叶的两条路径（约 2×）。k 节点子图约 `k × (路径 + 节点)`，可选去重相同兄弟哈希做 frontier 压缩。v1 沿用有序叶 Merkle（已支持 O(log N) 排除证明），不引入稀疏 Merkle 树，避免第二套原语。

---

## 3. 身份与冲突：v5、canonicalization/v3 与 Merge Kernel 统一

**身份对齐**：跨工作区身份 = `(eventId, scope, contentHash)`，**不按 T 编号、不按文件名、不按 pocket 内显示 ID**。`eventId` 取 `shared/event-id.js` 的 `CP-EVENT`（`evt_<32hex>`）；无 CP-EVENT 的派生节点用 `sha256(0x04 ‖ sourceAnchor ‖ scope ‖ contentHash)` 派生稳定键，写入 `provenance.stableKey`。跨包匹配只声明 `same`/`refutes` 候选，不自动重绑（`relation.v1` 的 `stale` 禁止自动重绑继续有效）。`pkt_`/`ws_`/`td:` 只用于信任域标注，不进入内容身份。

**Conflict 节点与 `conflicts-with` 边**（单口袋 `node-graph/v5`）：

```json
{
  "id": "conflict:9f2c...", "type": "Conflict", "label": "divergent-edit · claim:...",
  "contentHash": "sha256:...", "source": "merge-plan:plan_...",
  "recordedAt": 19700, "occurredAt": null, "validFrom": null, "validTo": null,
  "scope": "pocket", "status": "open", "evidenceStrength": "weak",
  "provenance": { "kind": "divergent-edit|overlapping-claim|import-conflict|refutes-cross",
    "sides": [ { "ref": "claim:a", "digest": "sha256:...", "actor": "ag_...", "trustDomain": "td:..." },
               { "ref": "claim:b", "digest": "sha256:...", "actor": "ag_...", "trustDomain": "td:..." } ],
    "mergeConflictId": "mc_...", "planId": "plan_...", "rule": "divergent-edit/v1" },
  "legacyId": null
}
```

- 边：`Conflict --conflicts-with--> side`（每条边 `from` 恒为 Conflict 节点，`basis: "detected"|"approved"`，派生检测恒 `weak`，不参与证据强度计算）。**禁止**在两个普通节点间直接连 `conflicts-with`，保证二元/多元冲突都只有一个可携带生命周期与证据的载体；既有 `refutes` 仍表示证据级反驳，不混用。
- 状态机：`open → resolved | dismissed | superseded`；`resolved` 必须带 `resolution: {by, changeId, chosenSide|mergedText, approvedAt}`。生命周期复用 `memory-changeset/1`：预览 → 批准 → 应用，落盘写 `review-ledger.jsonl`，LLM 只能提议不能裁决。

**兼容方案**

| 变更 | 处置 |
|---|---|
| `node-graph/v4 → v5` | `NODE_TYPES` 增 `Conflict`，`EDGE_TYPES` 增 `conflicts-with`，`NODE_STATUSES` 增 `open`/`resolved`/`dismissed`，`EVIDENCE_STRENGTHS` 增 `unknown`（格序 `unknown < inferred < weak < strong < verified`，`unknown` 永不支撑 GO）。这些枚举校验变化触发 `canonicalization/v2 → v3`（`CANONICALIZATION.md` §6）。值编码规则**不变**。 |
| 旧图缓存 | `manifest.graphSchema`/`canonicalization` 不匹配即 `E_CACHE_VERSION`，全量重建（已有损坏矩阵行为），不做静默兼容。 |
| 旧 receipt v1/v2 | **保留 v2 验证路径**：`shared/graph-receipt.js` / `merkle.js` 现在把 `CANONICALIZATION_VERSION` 写死为常量比较；改为**按 `(graphSchema, canonicalization)` 查冻结 profile**（`canonicalization/v2` = v4 枚举表，`v3` = v5 枚举表），sha256/Merkle/工件校验逻辑共用。v2 回执的 `graphRoot` 不重算、不迁移，`tests/graph-receipt.js` 保留 v1/v2 金锁，新增 v3 分派测试。 |
| 黄金向量 | `tests/fixtures/canonicalization/` 冻结 v2 19 组不动；新增 v5 黄金向量（含 Conflict 节点、`conflicts-with` 边、`unknown` 强度），v3 字节锁单独计数。 |
| 工作区图 | 规范层投影节点/边类型变化，`workspace-graph/v5` 升 `workspace-graph/v6`（manifest 记 `pocketGraphSchema: node-graph/v5`）；旧 v5 缓存识别并重建，双跑对照一个版本。注记层不进根（`GRAPH-VERIFICATION.md` §5.2）不变。 |
| 与 `merge-conflict/v1` 统一 | **一套真相、一套计划**：`merge-conflict/v1` 只存在于 `merge-plan/v1` 预览里（含 `baseSnapshotId`、竞争 `eventId`、payload 摘要、建议动作）；`agent merge --apply --approve` 时由确定性函数 `conflictNodeFromMergeConflict(mc)` 物化为 `Conflict` 节点（`id = "conflict:" + sha256(canonical(mc.key)).slice(0,16)`），并把 `mergeConflictId` 写入 `provenance`。图查询只认 `Conflict` 节点；merge 工具读节点 + 当前计划。预览不落盘、不建节点，避免双轨。 |

---

## 4. 离线验证

`tools/verify-proof.js <file.ctxproof|.ctxproof.md> [--key <pinned.pub>] [--json]` 步骤：

1. **格式**：解析（大小上限、深度上限、禁浮点）；`packetVersion` 与 schema 版本已知；字段白名单（未知顶层字段报错，前向兼容靠升 `packetVersion`）；`scope`、`selection`、`issuer` 必填。
2. **图自洽**：节点/边按 `canonicalization/v3` 规范化（含枚举校验）→ 重算叶哈希（`sha256(0x00‖节点字节‖排序后的出边摘要)`）→ 重算根与 `leafCount`，必须等于 `graphRoot`；检查排序、唯一性、边两端在场。
3. **包含证明**：`proofs` 必须覆盖全部 `nodes`；逐条验证 `index < leafCount`、路径长度、归约到 `graphRoot`；`nodeId` 一致。
4. **排除证明**：每个 `redactions[i].nodeId` 不在 `nodes`、无入/出边引用；其 `exclusionProof` 归约到同一 `graphRoot` 且满足 `predecessor.id < target < successor.id`（边界单侧）。同时断言 `redactions` 覆盖了 `selection.trimmed` 之外的敏感项（清单摘要进签名）。
5. **作用域**：每个节点/边的 `scope`、`provenance.pocket` 落在 `scope.pockets`；`asOf` 下失效/未发生节点不得出现；`includeDerived: false` 时不得有 `derived: true` 节点或派生边类型。
6. **Frame / Session / Attestation**：`digest` 与 canonical body 相符；frame 的 `snapshot.graphRoot` 等于 `sourceGraphRoot`（或 `parentFrameId` 链可回溯到同根）；pinned 页锚点可解析；`coverage` 计数自洽；内嵌 receipt 按 `v` 分派验证。
7. **签名**：无 `signature` → 报告 `signed: false`、`trust: "unsigned"`，整体结论 `okForTrust: false`；有则重算 `signingInput` 验证 Ed25519，报告 `keyId`、`keyPinned`（`--key` 提供才为 true）、`signed: true, trust: "self-signed"|"pinned"`。
8. **输出**：`{ ok, signed, trust, signer, checks: [{id, ok, code}], errors: [] }`，退出码 0（有效）/1（无效）/2（有效但未签名或密钥未钉住，按调用方策略）。

**篡改测试**（每字段单独篡改必须失败，`tests/proof-packet-tamper.js`）：对 `packetVersion`、`graphSchema`、`workspaceSchema`、`canonicalization`、`graphRoot`、`leafCount`、`sourceGraphRoot`、`createdAt`、`issuer.*`、`scope.*`、`selection.*`、任一 `nodes[i]` 字段、任一 `edges[i]` 字段、`proofs[i].siblings`、`proofs[i].index`、`proofs[i].leafHash`、`redactions[i].reason`、`exclusionProof.predecessor/successor`、`frames[i].body`、`frames[i].digest`、`sessions[i].body`、`signature.sig`、`signature.publicKey`、`signature.keyId` 各生成一例；**去掉 `signature` 必须得到 `unsigned` 而非 `okForTrust`**。另加 `graphRoot` 与 `leafCount` 同时改的对抗样本（证明不能只靠元数据自证）。

**无 ContextPocket 环境**：复制单个 `verify-proof.js` 到任意目录，`node verify-proof.js packet.ctxproof` 即可；`tests/fixtures/proof-packet/` 的向量与期望报告逐字节比对，锁住跨实现一致性。

---

## 5. 脱敏与选择性披露

流程：

1. 选摘得子图 S（§2）；按 `--redact <nodeId> --reason <pii|secret|third-party|policy>` 列 R。
2. **污点闭包**：删除 R 中节点及其关联边；若某节点的 `label`/`contentHash`/`provenance`/锚点引用了被删内容，或 frame 的 pages/omissions 含被删锚点，则一并删除或重写该帧（不允许"删节点留锚点"）。因此**节点粒度脱敏可能连带升级为帧粒度脱敏**，必须报告。
3. 对剩余 S∖R 重新投影（剥掉指向已删节点的出边，重算叶哈希与 `graphRoot`、`leafCount`）——这就是交付根；`sourceGraphRoot` 仅保留哈希。
4. 为每个被删 ID 生成对交付根的非包含证明，写入 `redactions[]`；`reason` 是粗粒度枚举，不写自由文本（自由文本本身会泄漏）。
5. **不泄漏派生信息**：不发布被删节点的 `contentHash`、不发布含其 `to`/`from` 的边摘要（重算后自然消失）、不发布其 pocket 内局部序号；`scope.pockets` 只到 `pkt_` 级。若保留 `sourceGraphRoot`，说明它可能允许对已知候选源图做低熵比对——对高敏场景设 `sourceGraphRoot: null`。
6. **Canary 测试**：给每个被删节点注入唯一随机串（label、正文、provenance 各一份），导出后对 `.ctxproof` 全部字节（含解码后字符串、所有字段名与值）搜索 canary、被删 nodeId 明文、`contentHash`；断言 **0 命中**。同时断言 `exclusionProof` 验证通过、交付根重算一致。
7. **"证明一条结论而不泄露敏感节点"最小披露**：只导出 Claim + 支撑/反驳路径上的 Evidence/约束节点；其余同层节点全部以 `redactions` 列出（带排除证明）或干脆不进入子图也不列为 redaction（两者区别：列 redaction 证明"它不在这个包里且我知道它存在"；不列则只是"没带"）。推荐：**只对审阅者已知 ID 的敏感节点列排除证明**，避免用排除证明暴露敏感 ID 清单本身。与 `shared/secrets.js` 的扫描衔接：导出前跑 secret 扫描，命中即强制进入 R 或拒绝导出；3.13/安全报告中的 redaction 条目统一引用本节的 `redactions[]` 结构与 canary 断言。

---

## 6. 导入语义

`proof import <file> [--into <pocket>]`：

- **只写导入区**：`.contextpocket/imports/<packetId>.json`（`packetId = "pktp_" + sha256(canonicalBytes(unsignedPacket))` 前 24 位）与 `imports.jsonl` 索引；**不写** Markdown、不写真实图、不写 `assets/graph/`、不改 `graphRoot`。`--no-write` 仅内存预览。文件系统快照断言：导入前后口袋 Markdown 哈希集合、`graphRoot`、`assets/graph/` 逐字节不变，唯一新增在 `.contextpocket/imports/`。
- **谱系与强度**：导入节点投影为 `provenance: { origin: "imported", packetId, issuer, keyId, keyPinned, sourceWorkspace, sourceGraphRoot }`，`evidenceStrength: "unknown"`，`derived: true`；永不参与 GO/ASK/STOP 判定，不满足硬约束，不传播强度（不变量 11/18）。`graph` 查询默认不返回导入节点，`pack --include-imported` 才以独立区块呈现。
- **幂等**：按 `packetId` 去重；同包重复导入为 no-op（返回 `already-imported`），同 `packetId` 内容不同报 `IMPORT_DIGEST_CONFLICT`。
- **冲突显式**：导入节点与本地节点按 `(eventId, scope, contentHash)` 对齐后，不一致生成 `Conflict`（`kind: "import-conflict"`）进入待批准列表，不覆盖、不静默合并；合并需 `review --changeset --approve`。
- **防提示注入**：导入内容一律是数据。`pack` 渲染为带边界与来源头的隔离区块：`<<<UNTRUSTED EXTERNAL EVIDENCE packet=pktp_... origin=imported trust=unknown>>> … <<<END UNTRUSTED>>>`，转义/剥离内部边界标记与零宽字符；不进入 `absolute.md`/约束/决策，不产生工具指令，不自动抓取其中 URL，不自动执行任何命令。`import promote` 必须人工审批并绑定本地锚点，才可能成为本地 Claim。

---

## 7. 跨工作区只读查询与联邦

- `graph federate --workspace <ws> [--query <ir>]`：对**已注册**工作区逐个执行同一 Query IR（复用 `workspace-retrieval/v1` 的路由与确定性合并），每条结果带 `workspace`（`ws_`）、`pocket`（`pkt_`）、`trustDomain`、`graphRoot`，可选 `--proof` 内嵌该结果的最小包含证明切片。**永不写盘**（前后快照哈希断言）。
- 与 Yuan 既有能力关系：`workspace-retrieval/v1` 管单工作区内跨口袋路由；联邦是其外层只读聚合，不新写查询执行器；跨口袋/跨工作区扩展仍只沿 `relation-ledger` 中 `status: confirmed` 且 `basis: explicit` 且 Pin Policy 当前的关系；`proposed`/弱依据只进 `skippedWeak`。
- **不做多跳联邦、不做传递信任**：A 信任 B、B 信任 C ≠ A 信任 C。v1 只支持本地注册工作区的单跳只读查询；跨机/跨团队只能通过文件形式证明包交换，每跳都需要显式导入与批准。离线/在线边界：联邦查询只读本机注册表指向的本地目录，不联网；证明包通过任意带外通道（git、IM、邮件）传递，verifier 不联网。
- `trustDomain` 只标注来源，不升级强度；不同域的结果在输出中分域分列，不合并成无来源的全局断言。

---

## 8. 前置条件与落地

ROADMAP §10.2 三条前置在 4.0 内这样处理（**不伪造**）：

| 前置 | 4.0 内满足方式 | 缺口与诚实处理 |
|---|---|---|
| 两个工作区各有真实使用记录 | 本仓库 + 一个真实临时工作区（由 4.0 dogfood 的跨口袋/跨工作区任务产生真实 T-block/Claim）；WorkBuddy dogfood（M4）产生第二个真实使用场景 | 若只有本仓库有长期记录，第二个工作区如实标"短期试用"，不写成"长期使用" |
| 至少一个外部团队试用 | **4.0 内无法保证**；改为内部第二使用者（另一名维护者或独立 Agent 团队）+ 外部团队试用作为 4.0.0 发布后的验证门（4.0.x / 4.1 启动条件） | 外部试用不阻塞 4.0.0 代码，但阻塞把 Exchange Fabric 标为 GA/稳定 |
| schema 稳定一个完整版本 | `node-graph/v4` 自 3.8 起跨 3.8→3.9.7 稳定；v5 变更须在 4.0 发布后完整跑一个版本（4.0.x）才对外冻结 `proof-packet/v1` | 把"稳定"拆成两层：v5 节点 schema 稳定一个完整版本 → 才允许 `proof-packet/v1` 标 stable；此前标 experimental |

**里程碑排布（4.0 的 M0–M5 + 交换验证 M6）**

| 里程碑 | Exchange Fabric 内容 |
|---|---|
| M0 契约冻结 | 增 `docs/contracts/proof-packet.v1.md`、`conflict-node.v5.md`、`proof-selection.v1.md`；黄金向量与篡改向量清单；冻结 v5/canonicalization v3 枚举与 v2 profile 分派设计 |
| M1 Context Frame | Frame 可导出为 payload；`frame verify` 复用同一 canonical 哈希 |
| M2 Session Capsule | `.ctxsession.md` 可嵌入证明包；`session verify` 与 verifier 共用校验内核 |
| M3 Agent Fabric / Merge | `Conflict` 节点与 `conflicts-with` 边落盘路径；`merge-conflict/v1 → Conflict` 映射；`proof export` 最小切片（单结论 + 排除证明），**不签名时明确 unsigned** |
| M4 WorkBuddy dogfood | 真实多子智能体/多工作区任务产出首批真实证明包；`proof import` 只读导入与冲突显式化 |
| M5 收口与签名 | Ed25519 签名、`tools/verify-proof.js` 单文件、v5 迁移与旧 receipt 兼容门禁、公开测试向量 |
| M6（4.0.x / 4.1 前） | `graph federate`、外部团队试用、canary/脱敏硬化、`proof-packet/v1` 标 stable 评审 |

**代码预算（净增）**：`shared/proof-packet.js` +450、`proof-select.js` +250（复用 belief/invariant-check）、`proof-verify.js` +400（与单文件 verifier 同源生成或共享核心）、`proof-import.js` +200、`conflict-node.js` +150、`lang/lib/workspace-federate.js` +250；测试与夹具 ≥ 新增 30%（篡改向量、canary、v2 profile 回归、v5 黄金向量）。合计 shared ≈ +1,450、Yuan ≈ +250；需把 4.0 预算从 shared 3,000 上调到 ≈4,500（或从低优先项腾挪，M0 拍板）。

**删除规则**：删除 `merkle.js` / `graph-receipt.js` 对 `CANONICALIZATION_VERSION` / `GRAPH_SCHEMA` 的硬编码常量比较，统一走 profile 分派；删除 `node-graph.js` 与 `graph-primitives.js` 双份维护的枚举表（单一来源生成）；删除 `proof export` 与 `.ctxpack.md` 里各自拼装回执/证明的重复代码，统一 `proof-packet` 组装器。

**风险与停止条件**：① 脱敏泄漏（frame 锚点/排除证明/源根哈希侧信道）→ 导出即 canary 扫描，失败即拒绝导出；② 签名被误读为可信 → 无钉住密钥时强制 `trust: "self-signed"`；③ 导入注入 → 隔离区块 + 不进入指令面；④ 旧 receipt 回归失败 → 停止 v5 切换；⑤ 预算超支或无人使用 → 砍到最小切片。

---

## 9. 验收映射

| 来源 | 验收 | 测试 / 里程碑 |
|---|---|---|
| §10.5-1 | 仅凭证明包离线验证；篡改任一字段失败 | `tests/proof-packet-tamper.js`（逐字段）；M3/M5 |
| §10.5-2 | 导入不修改本地 Markdown 与真实图 | `tests/proof-import.js` 文件系统快照断言 + `graphRoot` 前后相同；M4 |
| §10.5-3 | 脱敏 canary 0 命中；每个被移除 ID 有非包含证明 | `tests/proof-redaction.js`；M3/M6 |
| §10.5-4 | 合并幂等；冲突显式列出并需批准 | `tests/conflict-node.js` + `proof-import.js`；M3 |
| §10.5-5 | 签名可验证；缺失明确报告"未签名"，不当作可信 | `tests/proof-signature.js`；M5 |
| 4.0 新增 | Frame / Session / Coverage 可作 payload 且锚点可解析 | `tests/proof-payload.js`；M1/M2 |
| 4.0 新增 | 单文件 verifier 在无 ContextPocket 目录可运行，向量逐字节一致 | `tests/verify-proof-cli.js`；M5 |
| 4.0 新增 | v5 兼容：旧 v4 缓存重建；旧 receipt v1/v2 仍可验证；v3 分派 | `tests/graph-receipt.js` 扩展 + v5 黄金向量；M5 |
| 4.0 新增 | 冲突统一：`merge-conflict/v1` 与 `Conflict` 节点一一映射、无双轨 | `tests/agent-merge.js` 扩展；M3 |
| 4.0 新增 | 联邦只读、不写、无多跳/传递信任 | `tests/workspace-federate.js`；M6 |

---

## 10. 批判：会不会是过度设计？谁真的用？最小切片？

**会。** 如果把全图包、联邦查询、v5 schema 变更、签名体系一次性上齐，而真实用户只有一个仓库、零外部团队，那就是为假想需求付真实复杂度。风险排序：① 无人使用的 schema 变更（v5 破坏兼容却无消费者）；② 脱敏侧信道被当成"安全功能"过度承诺；③ 自签公钥被当成身份；④ 与 `merge-conflict/v1` 双轨导致两套冲突语义。

**真实需要它的人**：跨组织评审（外包/供应商/合作方交付"这条结论有据"而不暴露其他客户数据）；合规与审计（离线、不装工具、不联网地复核红线约束与决策依据）；模型/团队交接（把 Session Capsule + 关键帧 + 结论交给下一个模型或团队，验证没有被摘要改写）；离线 CI 门禁（对供应商或上游证据包做确定性校验）。

**最小可用切片（建议先做）**：单结论包 = 1 条 Claim + 支撑路径（≤ 20 节点）+ 敏感兄弟节点的排除证明 + Ed25519 签名 + `tools/verify-proof.js` 单文件 + 篡改向量。它不需要 v5 的 `Conflict` 类型（冲突可先用 `refutes` + 导入冲突列表），不需要联邦，不需要全图包；能在 M3/M5 内独立验收，再决定是否扩到全图与 v5。

**三个杀手场景**：
1. **供应商交付**：乙方在自己的工作区导出一条"依赖 CVE 已修复"的结论包，附测试证据与排除证明（不含其他客户节点）；甲方在断网机器上跑单文件 verifier，确认结论成立、篡改不可能、敏感节点确实不在包内。
2. **合规审计**：审计员拿到一串 `.ctxproof`，离线验证每次模型调用的 Context Frame 都包含全部 pinned 红线约束（coverage 证书 + frame 哈希链 + 签名），无需安装 ContextPocket，也无需访问审计对象的仓库。
3. **跨模型/跨团队事故复盘**：模型 A 的 Session Capsule、关键帧与结论打包交给 B 团队；B 用另一模型续接前先离线验证胶囊未被摘要篡改、锚点仍在原快照上，再决定是否接手。

---

## 11. 来源

- 仓库规范（2026-12-19 读取）：`docs/ROADMAP.md` §3/§5/§10/§14/§15；`docs/CANONICALIZATION.md`；`docs/GRAPH-VERIFICATION.md`；`docs/PLAN-4.0.md`；`docs/contracts/workspace-retrieval.v1.md`；`docs/contracts/relation.v1.md`；`shared/merkle.js`；`shared/graph-receipt.js`；`shared/graph-primitives.js`；`shared/event-id.js`；`shared/memory-changeset.js`；`shared/merge.js`；`shared/secrets.js`。
- 外部标准（仅用于对照，未在本次任务中联网复核；日期为规范发布/版本日期）：RFC 8032 · EdDSA，2017-01，https://www.rfc-editor.org/rfc/rfc8032 ；RFC 8785 · JSON Canonicalization Scheme，2020-06，https://www.rfc-editor.org/rfc/rfc8785 ；RFC 6962 · Certificate Transparency，2013-06，https://www.rfc-editor.org/rfc/rfc6962 ；RFC 9162 · CT v2，2021-12，https://www.rfc-editor.org/rfc/rfc9162 ；in-toto Attestation Spec v1.0，2023，https://github.com/in-toto/attestation/blob/main/spec/v1/README.md ；SLSA Provenance v1.0，2023-04，https://slsa.dev/spec/v1.0/provenance ；W3C Verifiable Credentials Data Model 2.0，2025-05，https://www.w3.org/TR/vc-data-model-2.0/ ；W3C PROV-O，2013-04，https://www.w3.org/TR/prov-o/ 。
- 本仓库调研：`docs/dev-notes/research/00-synthesis.md`、`06-frontier-research.md`（2026-12-19）。
