# Agent Cap v1（`agent-cap/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `agent-cap` 段；实现：M3 `shared/agent-cap.js`。

## 1. 定义

`agent-cap/v1` 是能力令牌（MemCap）：在 `agent-lease/v1` 上扩展的最小权限授权。它是**协调元数据，不入真相**；委托只能收窄，不能放大；每个执行点默认拒绝、每点重验。`signature` 覆盖除自身外的全部字段，域分离前缀 `CP-CAP-V1\n`。

## 2. 字段白名单

`schema`、`capId`、`parentCapId`、`leaseId`、`issuer`、`subject`、`taskId`、`scope`、`trust`、`budget`、`validity`、`base`、`caveats[]`、`revocation`、`createdAt`、`signature`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `agent-cap/v1` | 固定 |
| `capId` | `cap_<16hex>` | 唯一 |
| `parentCapId` | `cap_...` 或 `null` | 根 cap 为 `null` |
| `leaseId` | `lease_<16hex>` | 租约 id |
| `issuer` | `{actorId, kind, keyId}` | `actorId` 为 `human_<8hex>` 或 `ag_<12hex>`；`kind ∈ human/agent`；`keyId` 为 `ed25519:<16hex>` |
| `subject` | `{agentId, actorId?, role}` | `agentId` 为 `ag_<12hex>`；`role ∈ researcher/implementer/reviewer/tester` |
| `taskId` | `task_<12hex>` | 任务身份 |
| `scope` | `{pockets[], read{pages[],globs[],exclude[]}, write{shard,files[],claims[],eventTypes[]}, merge{allow,targets[],requiresApproval}, readOnly[]}` | 见 §3 |
| `trust` | `{domain, ceiling, canImport}` | `domain` 非空；`ceiling ∈ self/team/external/imported/untrusted`；`canImport` 布尔 |
| `budget` | `{events, bytes, tokens, toolCalls}` | 全部非负整数 |
| `validity` | `{notBefore, expiresAt, maxDepth, delegable}` | ISO-8601 带时区；`expiresAt > notBefore`；`maxDepth ≥ 0`；`delegable` 布尔 |
| `base` | `{snapshotId, frameId}` | 签发时快照与帧 |
| `caveats[]` | `{type, targets?}` | `type` 为已知谓词或非空字符串；`require-human-approval` 须带 `targets` |
| `revocation` | `{minEpoch, ledger}` | `minEpoch ≥ 0`；`ledger` 非空路径 |
| `createdAt` | ISO-8601 带时区 | 仅记录 |
| `signature` | `{alg:"Ed25519", keyId, sig}` | 必填；`keyId` 必须匹配 `issuer.keyId`；`sig` 为 base64url |

## 3. 规则

- **根 cap**：`parentCapId = null` 时 `issuer.kind` 必须为 `human`，否则 `CAP_NO_ROOT`。
- **分片唯一**：`scope.write.shard` 必须等于 `inbox/agents/<subject.agentId>.md`；cap 不可指定他人分片。
- **路径安全**：`scope.write.files[]`、`scope.read.globs[]` 不得含 `..`、绝对路径、反斜杠；`readOnly` 非空字符串数组。
- **预算**：`budget` 四项均为非负整数；`budget.events ≥ 1`。
- **时间**：`notBefore`/`expiresAt`/`createdAt` 为 ISO-8601 且带时区；`expiresAt > notBefore`。
- **委托衰减**（M3 验证器强制，契约校验形状）：`child.scope ⊆ parent.scope`、`expiresAt ≤`、`maxDepth ≤ parent.maxDepth - 1`、`budget ≤` 剩余、`trust.ceiling ≤`、`trust.domain ==`、`caveats ⊇`；`delegable=false` 或 `maxDepth=0` 不得委托。
- **签名**：缺失 → `MISSING_SIGNATURE`；`signature.keyId` 与 `issuer.keyId` 不一致 → `BAD_SIGNATURE`。
- **执行点**：EP-READ、EP-WRITE、EP-MERGE、EP-APPROVE、EP-IMPORT、EP-DELEGATE、EP-REVOKE；默认拒绝、每点重验。
- 撤销账本 `.contextpocket/revocations.jsonl` 为追加式哈希链；`minEpoch` 低于本地已知 epoch 时 `--strict` 报 `REVOCATION_STALE`。
- 未知字段直接拒绝。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `BAD_HASH` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_ISSUER` / `BAD_SUBJECT` / `BAD_SHARD` / `BAD_PATH` / `BAD_TIME` / `BAD_RANGE` / `UNKNOWN_TRUST` / `MISSING_SIGNATURE` / `BAD_SIGNATURE` / `CAP_NO_ROOT` / `CAVEAT_TYPE`。

执行期错误码（M3）：`SCOPE_VIOLATION`、`CAP_SIG_INVALID`、`CAP_EXPIRED`、`CAP_REVOKED`、`CAP_ATTENUATION_VIOLATION`、`CAP_DEPTH_EXCEEDED`、`CAP_CHAIN_BROKEN`、`CAP_NO_ROOT`、`CAP_UNTRUSTED_ISSUER`、`PATH_ESCAPE`、`STALE_BASE`、`BUDGET_EXCEEDED`、`TRUST_DOMAIN_VIOLATION`、`TAINTED_TO_STRONG_DENIED`、`APPROVAL_NOT_HUMAN`、`APPROVAL_ACTOR_MISMATCH`、`APPROVAL_SIG_INVALID`、`APPROVAL_REQUIRED`、`REDLINE_WRITE_DENIED`、`EVENT_ID_CONFLICT`、`EVENT_EXPIRED`、`PLAN_STALE`、`SHARD_CHAIN_BROKEN`、`LEDGER_INVALID`、`CHECKPOINT_MISMATCH`、`REVOCATION_STALE`。
