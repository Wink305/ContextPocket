# Actor v1（`actor/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `actor` 段；实现：M3 `shared/actor.js`。

## 1. 定义

`actor/v1` 是人与 Agent 的统一身份记录：`human` 与 `agent` 分离，密钥分区；签名可选，缺失即 `unsigned`。`keyId` 是公钥哈希，不是身份本身；信任需通过本地 keyring / `--key` 钉住公钥。

## 2. 字段白名单

`schema`、`actorId`、`kind`、`displayName`、`roles[]`、`trustDomain`、`keyId`、`publicKey`、`parentActorId`、`createdAt`、`signature`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `actor/v1` | 固定 |
| `actorId` | `human_<8hex>` / `ag_<12hex>` | 前缀必须与 `kind` 一致 |
| `kind` | `human / agent` | 与 `actorId` 前缀一致 |
| `displayName` | 非空字符串 | 显示名 |
| `roles[]` | `owner / reviewer / contributor / reader` | 非空、唯一 |
| `trustDomain` | 非空字符串 | 如 `proj:contextpocket` / `td:...` |
| `keyId` | `ed25519:<16hex>` 或 `null` | 可选 |
| `publicKey` | base64url 32 字节 | 有 `keyId` 时必填，反之亦然 |
| `parentActorId` | `human_...` / `ag_...` 或 `null` | agent 可选记录签发人 |
| `createdAt` | ISO-8601 带时区 | 仅记录 |
| `signature` | `{alg:"Ed25519", keyId, sig}` 或 `null` | 可选；`keyId` 必须等于顶层 `keyId` |

## 3. 规则

- `kind` 与 `actorId` 前缀不匹配 → `KIND_MISMATCH`。
- `keyId` 与 `publicKey` 必须同时出现或同时为 `null`（`BAD_KEY`）。
- `publicKey` 为 32 字节 base64url（43 字符，无 padding）；`sig` 为 64 字节 base64url（86 字符）。
- `roles` 非空且不重复；`owner` 在 Hai 中可签发/撤销，`reviewer` 可审批，`contributor` 可写分片，`reader` 只读。
- 签名域分离：`CP-ACTOR-V1\n` + `canonicalJson(actor 去掉 signature)`；签名可选，缺失时验证报告 `unsigned`，不得当作已验证。
- 私钥只存 `~/.contextpocket/keys/<actorId>.key`（0600），绝不进入仓库/口袋/日志。
- 未知字段直接拒绝。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `KIND_MISMATCH` / `MISSING_FIELD` / `FIELD_TYPE` / `UNKNOWN_ROLE` / `DUPLICATE_ROLE` / `BAD_KEY` / `BAD_SIGNATURE` / `BAD_TIME`。
