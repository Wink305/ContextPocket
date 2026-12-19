# Context IR v1（`cir/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `cir` 段；实现：M1 `shared/context-compiler.js`。

## 1. 定义

`cir/v1` 是 Context Compiler 的**编译期中间表示**：双平面（义务面 + 证据/供给面），用 `discharges` 把义务连接到解除它的节点。它**不是真相、不是图、不落盘为项目文件**；CIR 专有边（`discharges`、`derived-from`、`excluded-by`）永不写回 `node-graph`。删除 CIR 缓存不丢任何事实（不变量 C7）。

节点身份 `id = "cn_" + sha256(kind + "\u0000" + normalizeText + "\u0000" + anchorIdentity + "\u0000" + origin).slice(0, 20)`；文本规范化 = NFC + 换行归一 + 去首尾空白；不依赖顺序、时钟或随机数。

## 2. 顶层字段白名单

`schema`（恒 `cir/v1`）、`snapshot`、`intent`、`profile`、`obligations`、`nodes`、`edges`、`discharges`、`diagnostics`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `snapshot` | `{snapshotId, graphRoot, memoryDigest}` | 三个都是 `sha256:<64hex>` |
| `intent` | `{intentDigest, taskKind, goal, role?}` | `taskKind ∈ fix/implement/research/review/test/docs/other`；`goal` 非空 |
| `profile` | `{id, profileDigest, effectiveTokens}` | 只描述预算/布局，不参与 lower/resolve/link/cover；`effectiveTokens` 正整数 |
| `obligations[]` | `obligation/v1` | 见 `docs/contracts/obligation.v1.md`；`id` 唯一 |
| `nodes[]` | CIR 节点 | 见 §3；`id` 唯一 |
| `edges[]` | `{type, from, to, basis?, strength?}` | 见 §3 |
| `discharges[]` | `{obligation, by[], proof, certificate?}` | `proof ∈ direct/closure/weak/gap/debt` |
| `diagnostics[]` | `{code, pass, severity, message, refs?}` | `pass ∈ lower/resolve/link/type/cover/rank/budget/layout/prove` |

## 3. 节点与边

节点字段：`id`、`kind`、`slot`、`text`、`polarity`、`modality`、`strength`、`status`、`temporal`、`trust`、`anchors[]`、`origin`、`lineage[]`、`cost{bytes,tokens}`、`reason`。

- `kind ∈ constraint / requirement / decision / fact / assumption / failure / procedure / evidence / test / symbol / conflict / hypothesis / question / note`；未知 kind 一律降为 `note`。
- `slot ∈ hardConstraints / directEvidence / decisions / testsAndFiles / conflicts / gaps / assumptions / omissions / null`。
- `strength ∈ confirmed / inferred / disputed / weak / hypothetical / imported`；`symbol` 恒 `weak`；`conflict` 恒 `disputed`；`hypothesis` 恒 `hypothetical`。
- `status ∈ active / superseded / closed / stale`。
- `anchors[]` 复用 `source-anchor/v1`。**无有效锚点的候选只能是 `hypothesis` 或 `question`**（`note` 也允许无锚点但不得进入可引用证据集）。
- `origin` 至少含 `source`（`memory-ir|provider|intent|policy|caller-supplied`）；`cost` 为两个非负整数。

边类型：`supports`、`refutes`、`supersedes`、`corrects`、`affects`、`verifies`、`violates`、`depends-on`、`implements`、`decided-in`、`discharges`、`derived-from`、`conflicts-with`、`excluded-by`。节点边两端必须都是 `cn_` 节点；`discharges` 边必须 `from` 为 `ob_`、`to` 为 `cn_`。

## 4. 规则

- 所有 `must` 义务必须落入 `covered / gap / debt` 之一（C2）：`covered` 必须有 `proof ∈ direct/closure/weak` 且 `by` 非空；`gap`/`debt` 的 `by` 必须为空。
- `discharges[].obligation` 必须存在；`by[]` 必须存在；同一义务最多一条 discharge。
- `coverage` 不由 CIR 自报：证书与帧在 `P9 prove` 生成，CIR 不携带 `complete` 字段。
- 无时钟、无随机、无 locale 依赖：同输入同字节（C4）。
- 未知字段直接拒绝，不做静默丢弃。

## 5. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `SCHEMA` / `MISSING_FIELD` / `FIELD_TYPE` / `BAD_ID` / `UNKNOWN_KIND` / `UNANCHORED_CLAIM` / `DUPLICATE_ID` / `DANGLING_REF` / `DISCHARGE_MISMATCH` / `DIAGNOSTIC_PASS` / `INVALID_OBLIGATION`。

## 6. 与既有对象的关系

- `context-capsule/v1` 是 `capsule` 兼容后端的产物；CIR 不替代 Capsule 的七区块语义。
- CIR 的 `obligations` 直接使用 `obligation/v1`，覆盖证书与帧引用同一套义务身份。
- `cir` 缓存位于 `.contextpocket/cache/cir/`（派生层，不进快照，Xi 无缓存）。
