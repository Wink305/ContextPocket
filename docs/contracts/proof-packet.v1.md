# Proof Packet v1（`proof-packet/v1`）

> 状态：M0 冻结（2026-12-19，`experimental`）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `proof-packet` 段与 `tests/fixtures/proof-packet/vectors.json`；实现：M5 `shared/proof-packet.js` + `tools/verify-proof.js`。

## 1. 定义

证明包不是"图快照"，而是可携带的**上下文/结论/来源证明**：签名容器，内装最小充分子图、Merkle 包含/排除证明、脱敏清单，以及可选的 Frame / Session / Coverage 证书 / 回执。`.ctxproof` 是规范 JSON；`.ctxproof.md` 是同一字节的人读封装。对外名称：**Context Proof**。

## 2. 字段白名单

`packetVersion`、`graphSchema`、`workspaceSchema`、`canonicalization`、`graphRoot`、`leafCount`、`sourceGraphRoot`、`sourceLeafCount`、`createdAt`、`issuer`、`scope`、`selection`、`externalRefs`、`nodes`、`edges`、`proofs`、`redactions`、`frames`、`sessions`、`attestations`、`signature`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `packetVersion` | `proof-packet/v1` | 固定 |
| `graphSchema` / `workspaceSchema` / `canonicalization` | `node-graph/v5` / `workspace-graph/v6` / `canonicalization/v3` | 固定 |
| `graphRoot` | `sha256:` | **交付子图**（脱敏、选摘之后）的根 |
| `leafCount` | 非负整数 | 交付图叶子数 |
| `sourceGraphRoot` | `sha256:` 或 `null` | 源图根（可为 null） |
| `sourceLeafCount` | 非负整数或 `null` | 源图叶子数 |
| `createdAt` | ISO-8601 带时区 | 签发时间 |
| `issuer` | `{actorId, displayName, workspace, pockets[]}` | 必填 |
| `scope` | `{pockets[], asOf, includeDerived, trustDomains[]}` | `asOf` 为 `YYYY-MM-DD` 或 `null` |
| `selection` | `{policy, roots[], queryDigest, maxHops, budget{maxNodes,maxEdges}, trimmed[]}` | `policy` 恒 `minimal-sufficient-subgraph/v1` |
| `externalRefs[]` | `{id, kind, reason}` | 可选；跨包引用显式声明，不计入根 |
| `nodes[]` / `edges[]` | v5 规范记录 | 按 `id` / `(from,to,type)` 码点升序；唯一；边两端在 `nodes` 或 `externalRefs` 中 |
| `proofs[]` | `{kind:"inclusion", nodeId, artifact}` | 必须覆盖 `nodes` 中每个节点，一条不多一条不少 |
| `redactions[]` | `{nodeId, reason, exclusionProof}` | `reason ∈ pii/secret/third-party/policy`；被删 id 不在 `nodes`，且无入/出边引用 |
| `frames[]` | `{frameId, schema, body, digest}` | `digest = sha256(canonicalBytes(body))`；锚点可解析 |
| `sessions[]` | `{taskId, schema, body, digest}` | `digest = sha256(canonicalBytes(body))` |
| `attestations` | `{coverage, receipts[]}` | `coverage` 为 null 或证书对象；`receipts` 按 `v` 分派 |
| `signature` | `{alg:"Ed25519", keyId, publicKey, sig}` | 可选；缺失即 `signed:false, trust:"unsigned"` |

包含证明 `artifact` 复用 `graph-proof/v1`：`{schema, canonicalization, graphSchema, kind:"inclusion", nodeId, root, leafCount, index, leafHash, siblings[]}`；`root = graphRoot`，`leafCount = packet.leafCount`，`index < leafCount`，`siblings.length = ceil(log2(leafCount))`（`leafCount ≤ 1` 时为 0）。排除证明 `kind:"exclusion"`，含 `predecessor` / `successor`，归约到同一 `graphRoot`。

## 3. 签名与验证

- `signingInput = UTF8("ctxproof\u0000proof-packet/v1\u0000") ‖ canonicalBytes(unsignedPacket)`；`unsignedPacket` 为删去 `signature` 键后的对象。
- Ed25519（Node 18+ `crypto`）；`publicKey` 为 32 字节 base64url；`keyId = "ed25519:" + sha256(pub32).slice(0,16)`。
- 缺失签名 → `signed:false, trust:"unsigned"`，`okForTrust:false`；自签 → `self-signed`；`--key` 钉住才 `pinned`。
- 离线验证器 `tools/verify-proof.js`（≈400 行、零 require、仅内置 `crypto`）八步：格式 → 图自洽（重算叶哈希/根/leafCount）→ 包含证明 → 排除证明 → 作用域 → Frame/Session/Attestation → 签名 → 输出 `{ok, signed, trust, signer, checks[], errors[]}`；退出码 0/1/2。
- 篡改矩阵：对每个顶层字段、节点/边字段、证明的 `siblings/index/leafHash`、`redactions[].reason`、`exclusionProof`、`frames/sessions` body 与 digest、`signature.*` 各生成一例；去掉签名必须得到 `unsigned` 而非 `okForTrust`。

## 4. 脱敏与导入

- `graphRoot` 是交付子图根；`sourceGraphRoot` 与选择策略、脱敏清单摘要由签名覆盖。把"交付图 ↔ 源图"的映射变成签发者声明，而不是假装离线方能看到源图。
- 脱敏流程：选摘 → 列 R → 污点闭包（引用被删内容的节点/帧一并删除或重写，节点粒度可能升级为帧粒度，必须报告）→ 重投影重算根 → 为每个被删 ID 生成对交付根的非包含证明 → 不发布被删节点的 `contentHash`/边摘要/局部序号 → canary 0 命中。
- `proof import` 只写 `.contextpocket/imports/<packetId>.json` 与 `imports.jsonl`；不写 Markdown、不写真实图、不写 `assets/graph/`、不改 `graphRoot`；导入节点 `provenance.origin="imported"`、`evidenceStrength="unknown"`、`derived=true`；永不参与 GO/ASK/STOP；按 `packetId` 幂等；渲染为 `<<<UNTRUSTED EXTERNAL EVIDENCE …>>>` 隔离区块。
- `graph federate` 只读，不做多跳/传递信任；放 4.0.x 稳定门。

## 5. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `PACKET_VERSION` / `SCHEMA_MISMATCH` / `BAD_HASH` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_TIME` / `BAD_ISSUER` / `BAD_SCOPE` / `BAD_SELECTION` / `NODE_ORDER` / `DUPLICATE_NODE` / `EDGE_ORDER` / `DUPLICATE_EDGE` / `EDGE_DANGLING` / `PROOF_MISSING` / `PROOF_MISMATCH` / `PROOF_INVALID` / `REDACTION_LEAK` / `EXCLUSION_INVALID` / `PAYLOAD_DIGEST` / `SIGNATURE_INVALID` / `BAD_SIGNATURE`。
