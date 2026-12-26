# 上下文供给层（Context Fabric）

4.0 的定位：**可证明的上下文供给层**。每次交付都带编译、覆盖、连续性、并发合并与交换证明；缺的写明，谁看过什么可核验，断网也能验证。

保持不变的边界：Markdown 仍是唯一真相源；零新增运行时依赖；不引入常驻服务或云依赖；旧口袋与旧命令默认行为不变；`proof-packet/v1` 仍标 `experimental`。

## 1. 五个平面

```mermaid
flowchart LR
  R[需求面<br/>任务 + 硬约束] --> C[Context Compiler<br/>CIR / 帧 / 覆盖证书]
  C --> K[Continuity Kernel<br/>跨压缩点续接]
  K --> A[Concurrency Fabric<br/>分片 + 单点合并]
  A --> E[Evidence Fabric<br/>代码级证据]
  E --> X[Exchange Fabric<br/>证明包 + 离线验证]
  X --> V[核验方<br/>人 / 另一个 Agent]
```

| 平面 | 入口（Quan） | 产物 / 契约 | 一句话 |
|---|---|---|---|
| Context Compiler & CIR | `pack --compile --backend frame`、`frame verify/audit/certify` | `cir/v1`、`context-frame/v1`、`coverage-certificate/v1`、布局计划 | 需求面 → 供给面编译；pinned 硬约束永不裁剪；缺的显式 `STOP` / `gaps` |
| Continuity Kernel | `session checkpoint/resume/continuity/verify/preflight/epistemic` | `session-capsule/v1`、`continuity-certificate/v1`、`frame-artifact/v1` | 跨压缩点保住硬约束、未决问题与控制问题；epistemic 不反推 |
| Concurrency Fabric | `agent dispatch/context/append/result/merge/status/conflicts/audit/cap/inbox/council` | `agent-cap/v1`、`agent-lease/v1`、`journal-event/v1`、`agent-result/v1`、`merge-plan/v1`、`Conflict` | 分片 + 单点合并；cap 只收窄；未合并不可见；冲突显式不自动裁决 |
| Evidence Fabric | `graph evidence ingest/list`、`graph test-select`、`graph projection`、`graph drift --shape` | `provider-abi/v1`、`test-evidence/v1`、`test-select/v1`、Symbol / Test 节点 | 代码级证据与测试摄入；`passed` 不可自述 |
| Exchange Fabric | `proof export/verify/import/promote`、`tools/verify-proof.js` | `proof-packet/v1`（experimental）、`proof-selection/v1`、`exclusionProof`、`import-conflict` | 最小充分子图 + 包含/排除证明 + 脱敏 + 签名；导入只写隔离区 |

图与格式：数据格式仍 `v2`；`node-graph/v5`、`workspace-graph/v6`、`canonicalization/v3`（`v4 + v2` 冻结为只读 profile，旧 v2 回执继续可验）；`graph-store/v1` 分段存储与 Merkle 根；回执 v1/v2 按 `v` 分派。

细节分别见 [编译与连续性](CONTEXT-RUNTIME.md)、[智能体协议](AGENT-PROTOCOL.md)、[证据与证明](contracts/)。

## 2. 信任脊与默认签名

- `actor/v1` 区分 `human` 与 `agent`；人类默认角色 `owner` + `reviewer`，agent 默认 `contributor`；密钥只存 `~/.contextpocket/keys`（0600），不进仓库、口袋、快照、Markdown 或日志。
- Ed25519 域分离签名覆盖 cap、审批、actor、撤销条目、合并账本检查点、账本包、证明包。**M6 起默认开启**：`agent merge --checkpoint`、`agent audit --export`、`agent cap revoke` 默认签名。
- `--no-sign` 显式降级为 unsigned：签名字段写 `null`（字段缺失同样按 unsigned），验证报告 `trust:"unsigned"` / `UNSIGNED`，**绝不当作已验证通过**，也不报 `BAD_SIGNATURE` 冒充篡改。
- 信任阶梯：`unsigned` < `self-signed` < `pinned`（`--key` 钉住才算 `okForTrust`）。

离线验证退出码：

| 退出码 | 含义 |
|---|---|
| 0 | 有效且签名已钉住（`pinned`），含钉住检查点 |
| 1 | 无效（链断、篡改、`BAD_SIGNATURE`、`CHECKPOINT_MISMATCH` 等） |
| 2 | 有效但未签名（`unsigned`）或未钉住（`self-signed`） |

## 3. 六段账本与离线验证（`ledger-bundle/v1`）

`agent audit --export <bundle.json>` 导出并默认签名一个自包含 JSON：

| 段 | 落盘路径 | 链规则 |
|---|---|---|
| `merge` | `.contextpocket/merge-ledger.jsonl` | `hash = sha256(prevHash + "\n" + canonicalJson(entry - hash - signature))`，genesis `"0"×64` |
| `frames` | `.contextpocket/frames.jsonl` | 同上；帧保存（`pack --save` / session resume）时追加 |
| `review` | `review-ledger.jsonl` | `hash = sha256(JSON.stringify(entry - hash))`，`previousHash` 首条为 `""` |
| `revocations` | `.contextpocket/revocations.jsonl` | 同 merge 链规则；条目默认签名（域 `CP-REVOCATION-V1`） |
| `leases` | `.contextpocket/leases.jsonl` | 同 merge 链规则；`agent dispatch` 时追加 |
| `checkpoints` | `.contextpocket/checkpoints.jsonl` | `prevCheckpointHash` 首条 `null`；条目默认签名（域 `CP-CHECKPOINT-V1`） |

离线验证（不读口袋目录）：

```bash
context-pocket-quan agent audit --verify bundle.json --offline \
  --key <pub|keyId|file> [--checkpoint cp.json] --json
```

校验内容：包摘要、包签名、每段链（schema / seq / prev / hash / count / head）、检查点与撤销条目签名、`--key` 钉住、`--checkpoint` 钉住的已签名检查点（缺失或内容不同即 `CHECKPOINT_MISMATCH`）。

**诚实边界**：无钉住检查点时只能发现内部不一致，**无法发现尾部截断或整体回滚**（截断后重算 count / head / digest 仍自洽）。必须由 owner 定期签发检查点并随 git 或共享目录分发。本地哈希链是 tamper-evident，不是 tamper-proof。

## 4. Hai 地基（4.0 只做地基）

- **角色在 merge 边界强制**：`agent merge --apply` 与 `agent conflicts --resolve` 的审批人必须是已签名人类且角色含 `owner` 或 `reviewer`；`contributor` / `reader` 返回 `ROLE_REQUIRED`，只能提议并走评审队列。Agent 永远不是 Hai 角色，不能批准敏感目标。
- **hub-ready 目录布局**：`inbox/agents/`（`agent dispatch` 即创建）、`.contextpocket/{frames,leases,merge-ledger,revocations,checkpoints}.jsonl` 与 `review-ledger.jsonl`，可被 git 或共享目录搬运；`agent audit` 输出 `hubReady` 检查与计数。
- **4.1 不在 4.0**：评审队列、受控 hub merge、pull 只读 overlay 仍是后续独立规划。启动条件（真实多写者 dogfood、≥2 个真实使用者、`actor/v1` 与签名审批稳定一个版本、cap 撤销账本与检查点稳定）在 [BENCH-4.0](BENCH-4.0.md) 做书面评估，4.0 收口时不虚报为已满足。

## 5. 能力面（4.0）

| 版本 | 命令 | MCP 工具 | 说明 |
|---|---:|---:|---|
| Xi | 11 | 11 | 不变；零缓存、零外部代码；基线锁 |
| Quan | 41 | 41 | 3.9 的 37 + `frame` / `session` / `agent` / `proof` 四组；M4/M5/M6 都落在既有命令的 action / flag 上，不新增顶层命令名 |
| Yuan | 15 | 55 | 继承 Quan 全部能力（经 `quan-bridge` / `quan-pocket` 委派）；14 个工作区工具 + 41 个 `context_pocket_pocket_*` |

## 6. WorkBuddy 接入：独立版本 `4.0-yuan-wb-v1`

- 4.0 核心**不包含** `integrations/workbuddy/`、`import --from workbuddy`、Skill 路由与 Hook。
- 插件包单独发布 `4.0-yuan-wb-v1`（`package.json` 写 `4.0-yuan-wb-v1`，资产 `ContextPocket-4.0-yuan-wb-v1.zip`），只基于 Yuan；**子智能体必须是 Yuan**，非 Yuan 拒绝并报 `SUBAGENT_EDITION_MISMATCH`。
- 四个切片：WB1 六件套与 Yuan 接入；WB2 强制 Yuan + 单向导入 + 口袋留言；WB3 Hook 与会商提案 + 安全边界；WB4 宿主 dogfood、文档与发布门禁。
- 原则不变：**消息不是事实，会议不是记忆**；未合并不可见；不引入常驻服务。

详见 [WorkBuddy 插件](../integrations/workbuddy/README.md)。

## 7. 诚实边界

| 说法 | 实际情况 |
|---|---|
| "4.0 证明了任务成功率提升" | 没有。未接真实模型跑成功率实验；基准只记录确定性门禁与固定种子结构实验 |
| "插件在宿主里全验证过了" | 宿主 UI 内 Hook 真实事件触发未验证；dogfood 的子 Agent 绑定 Yuan cap 与 `cp.js` 工具面，未接独立 Yuan 模型后端 |
| "证明包可以生产依赖" | `proof-packet/v1` 仍 `experimental` |
| "账本防篡改" | tamper-evident；防截断与回滚依赖 owner 签发并分发检查点 |
| "4.1 可以开工了" | 启动条件未全部满足，评估结论是不启动 |

> 待补：五个平面各自的完整契约字段表（当前以 `docs/contracts/` 与代码为准）。
