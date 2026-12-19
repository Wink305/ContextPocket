# Context Frame v1（`context-frame/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `context-frame` 段；实现：M1 `shared/context-frame.js`。

## 1. 定义

帧是**一次编译的运行时视图与暴露账本**：哪些页进入、每页的锚点与哈希、哪些义务被覆盖、哪些被遗漏、哪些故障发生。帧是派生数据，不是真相；`frameId`/`frameDigest` 绑定全部字段。

`frameDigest = "sha256:" + sha256(canonicalJson(frame 去掉 frameId 与 frameDigest))`；`frameId = "frame_" + frameDigest.slice(7, 31)`。规范 JSON：键按 UTF-16 码元序、无浮点、显式 null、NFC。

## 2. 字段白名单

`schema`、`frameId`、`frameDigest`、`parentFrameId`、`taskId`、`snapshot`、`queryDigest`、`profile`、`backend`、`cgl`、`pages[]`、`obligations[]`、`coverage`、`exposed`、`omissions[]`、`faults[]`、`acceptGaps[]`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `schema` | `context-frame/v1` | 固定 |
| `parentFrameId` | `frame_...` 或 `null` | 帧链前驱 |
| `taskId` | `task_<12hex>` | 任务身份 |
| `snapshot` | `{sourceSnapshotHash, graphRoot, leafCount}` | 与证书一致 |
| `queryDigest` | `sha256:` | 查询摘要 |
| `profile` | `{id, profileDigest}` | 只影响 P7–P9 |
| `backend` | `prompt / frame / lease / session / proof-packet / agents-md / capsule` | 封闭后端枚举 |
| `cgl` | `0..4` | 本帧达到的保证等级 |
| `pages[]` | `{pageId, kind, slot?, anchor?, contentHash, tokens, truncated, obligationIds[], source?}` | 见 §3 |
| `obligations[]` | `obligation/v1[]` | 与证书同一套义务身份 |
| `coverage` | `{total, covered, missing, verdict, ratio{num,den}, certificateDigest?}` | 由验证方重算；`certificateDigest` 可空 |
| `exposed` | `{anchors[]}` | 本次帧暴露账本：所有可被引用的锚点字符串 |
| `omissions[]` | `{ref, reason, detail?}` | `reason ∈ budget/policy/superseded/stale/redaction` |
| `faults[]` | `{code, severity, message}` | `severity ∈ error/warn/info` |
| `acceptGaps[]` | `{obligationId, actor, reason}` | 仅 P1/P2；P0 不可接受缺口 |

## 3. 页与规则

- `page.kind ∈ pinned / evidence / gap / omission / conflict / dynamic / footer`。
- `page.slot`（可选）∈ `stable_prefix / pinned_head / evidence_body / gaps_omissions / pinned_tail / dynamic_tail / footer`。
- `page.contentHash` 为 `sha256:`；`tokens` 为非负整数。
- **pinned 永不裁剪**：`kind = pinned` 的页 `truncated` 必须为 `false`。
- **P0 必须在 pinned 页中**：每条 `priority=P0` 的义务 id 必须出现在至少一个 `kind=pinned` 且 `truncated=false` 的页的 `obligationIds` 中。
- 页的 `obligationIds` 必须存在于 `obligations[]`；页 id 唯一。
- `coverage.total = obligations.length`；`covered + missing = total`；`ratio.den ≥ 1`。
- `coverage.verdict = complete` 要求 `missing = 0` 且无 `unknown`；否则 `verdict ∈ incomplete/unknown`。
- `omissions[].ref` 不得指向 P0 义务；`acceptGaps` 中的 `obligationId` 必须存在且非 P0。
- 帧内不出现墙钟时间、随机数或 locale 依赖字段（`createdAt` 不属于帧；时间信息在快照/回执中）。
- 未知字段直接拒绝。

## 4. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `BAD_ID` / `BAD_HASH` / `MISSING_FIELD` / `FIELD_TYPE` / `DUPLICATE_PAGE` / `DANGLING_OBLIGATION` / `PINNED_TRUNCATED` / `PINNED_MISSING` / `COVERAGE_MISMATCH` / `FRAME_ID_MISMATCH` / `DIGEST_MISMATCH` / `UNKNOWN_BACKEND` / `UNKNOWN_SLOT` / `INVALID_OBLIGATION`。
