# ContextPocket 4.0 — Proof-Carrying Context Fabric

> 状态：4.0 核心发布文档（2026-12-25）。版本对外叫 **4.0**（`package.json` 写 `4.0.0`；`edition.json` family `4.0.0`）。
> Xi / Quan / Yuan 同批发布 `ContextPocket-4.0-Xi` / `-Quan` / `-Yuan`；WorkBuddy 插件包单独作为 `4.0-yuan-wb`（见 §7），不在 4.0 核心内。

## 1. 一句话

4.0 把 ContextPocket 从“预算化上下文打包器”升级为**可证明的上下文供给层**：每一次交付都有编译、覆盖、连续性、并发合并与交换证明；缺的写明、谁看过什么可核验、断网也能验证。

保持的边界：Markdown 仍是唯一真相源；零新增运行时依赖；不引入常驻服务/云端依赖；旧口袋与旧命令默认行为不变；`proof-packet/v1` 仍标 `experimental`。

## 2. 五个平面

| 平面 | 入口（Quan） | 产物 / 契约 | 说明 |
|---|---|---|---|
| Context Compiler & CIR | `pack --compile --backend frame`、`frame verify/audit` | `cir/v1`、`context-frame/v1`、`coverage-certificate/v1`、`layout` | 需求面 → 供给面编译；pinned 硬约束永不裁剪；缺的显式 `STOP` / `gaps`；覆盖证书逐字段可验 |
| Continuity Kernel | `session checkpoint/resume/continuity/verify/preflight/epistemic` | `session-capsule/v1`、`continuity-certificate/v1`、`frame-artifact/v1` | 跨压缩点保持硬约束/未决问题/控制问题；epistemic 三态回答 included/omitted/not-selected/unknown，不反推 |
| Concurrency Fabric | `agent dispatch/context/append/result/merge/status/conflicts/audit/cap` | `agent-cap/v1`、`agent-lease/v1`、`journal-event/v1`、`agent-result/v1`、`merge-plan/v1`、`Conflict`（`node-graph/v5`） | 分片 + 单点合并；cap 只收窄；未合并不可见；冲突显式不自动裁决；四类读一致性（committed / own-writes / causal / bounded-stale） |
| Evidence Fabric | `graph evidence ingest/list`、`graph test-select`、`graph projection`、`graph drift --shape` | `provider-abi/v1`、`test-evidence/v1`、`test-select/v1`、Symbol/Test 节点 | 代码级证据与测试摄入；`passed` 不可自述；test-select 只说“应该选哪些测试”，不说“会通过” |
| Exchange Fabric | `proof export/verify/import/promote`、`tools/verify-proof.js` | `proof-packet/v1`（experimental）、`proof-selection/v1`、`exclusionProof`、`import-conflict` | 最小充分子图 + 包含/排除证明 + 污点闭包脱敏 + Ed25519 签名；导入只写隔离区；单文件离线验证器仅依赖内置 `crypto` |

**图与格式**：数据格式仍 `v2`；`node-graph/v5`、`workspace-graph/v6`、`canonicalization/v3`（`v4 + v2` 冻结为只读 profile，旧 v2 回执继续可验）；`graph-store/v1` 分段存储与 Merkle 根；回执 v1/v2 按 `v` 分派。

## 3. 信任脊与签名默认

- `actor/v1` 区分 `human` 与 `agent`；人类默认角色 `owner` + `reviewer`，agent 默认 `contributor`；密钥只存 `~/.contextpocket/keys`（0600），不进仓库/口袋/快照/Markdown/日志。
- Ed25519 域分离签名覆盖 cap、审批、actor、撤销条目、合并账本检查点、账本包、证明包；**M6 起默认开启**：`agent merge --checkpoint`、`agent audit --export`、`agent cap revoke` 默认签名。
- `--no-sign` 显式降级为 unsigned：签名字段写 `null`（缺失同样按 unsigned），验证报告 `trust:"unsigned"` / `UNSIGNED`，**绝不当作已验证通过**。
- 信任阶梯与 M5 证明包一致：`unsigned` < `self-signed` < `pinned`（`--key` 钉住才 `okForTrust`）。离线验证退出码：0 = 有效且钉住；1 = 无效；2 = 有效但未签名/未钉住。

## 4. 三类账本与离线验证（`ledger-bundle/v1`）

`agent audit --export <bundle.json>` 导出并默认签名一个自包含 JSON：

| 段 | 落盘路径 | 链规则 |
|---|---|---|
| `merge` | `.contextpocket/merge-ledger.jsonl` | `hash = sha256(prevHash + "\n" + canonicalJson(entry - hash - signature))`，genesis `"0"×64` |
| `frames` | `.contextpocket/frames.jsonl` | 同上；帧保存（`pack --save` / session resume）时追加 |
| `review` | `review-ledger.jsonl` | `hash = sha256(JSON.stringify(entry - hash))`，`previousHash` 首条为 `""` |
| `revocations` | `.contextpocket/revocations.jsonl` | 同 merge 链规则；条目默认 Ed25519 签名（`CP-REVOCATION-V1`） |
| `leases` | `.contextpocket/leases.jsonl` | 同 merge 链规则；`agent dispatch` 时追加 |
| `checkpoints` | `.contextpocket/checkpoints.jsonl` | `prevCheckpointHash` 首条 `null`；条目默认 Ed25519 签名（`CP-CHECKPOINT-V1`） |

离线验证（不读口袋目录）：

```bash
context-pocket-quan agent audit --verify bundle.json --offline --key <pub|keyId|file> [--checkpoint cp.json] --json
```

- 校验包摘要、包签名、每段链（schema / seq / prev / hash / count / head）、检查点与撤销条目签名、`--key` 钉住、`--checkpoint` 钉住的已签名检查点（缺失/内容不同即 `CHECKPOINT_MISMATCH`）。
- **诚实边界**：无钉住检查点时只能发现内部不一致，**无法发现尾部截断或整体回滚**（截断后重算 count/head/digest 仍自洽）；必须由 owner 定期签发检查点并随 git/共享目录分发。本地哈希链是 tamper-evident，不是 tamper-proof。

## 5. Hai 地基（4.0 只做地基）

- **角色在 merge 边界强制**：`agent merge` / `agent conflicts --resolve` 的审批人必须是已签名人类，且角色含 `owner` 或 `reviewer`；`contributor` / `reader` 返回 `ROLE_REQUIRED`，只能提议并走评审队列。Agent 永远不是 Hai 角色，不能批准敏感目标。
- **hub-ready 目录布局**：`inbox/agents/`（`agent dispatch` 即创建）、`.contextpocket/{frames,leases,merge-ledger,revocations,checkpoints}.jsonl`、`review-ledger.jsonl` 与 Yuan 的 `knowledge/relations.md` 固定块格式一致，可被 git/共享目录搬运；`agent audit` 输出 `hubReady` 检查与计数。
- **4.1 Hai 最小闭环不在 4.0**：评审队列、受控 hub merge、pull 只读 overlay 等仍为后续独立规划。启动条件（真实多写者 dogfood、≥2 个真实使用者、`actor/v1` 与签名审批稳定一个版本、cap 撤销账本与检查点稳定）在 `docs/BENCH-4.0.md` 中做书面评估；4.0 收口时不虚报为已满足。

## 6. 能力面（4.0）

| 版本 | 命令 | MCP 工具 | 说明 |
|---|---|---|---|
| Xi | 11 | 11 | 不变；零缓存、零外部代码；基线锁 |
| Quan | 41 | 41 | 3.9 的 37 + `frame` / `session` / `agent` / `proof` 四组；M4/M5/M6 均落在既有命令的 action/flag 上，不新增顶层命令名 |
| Yuan | 15 | 55 | 继承 Quan 全部能力（经 `quan-bridge` / `quan-pocket` 委派）；14 个工作区工具 + 41 个 `context_pocket_pocket_*` |

## 7. WorkBuddy 接入：单独版本 `4.0-yuan-wb`

- 4.0 核心**不包含** `integrations/workbuddy/`、`import --from workbuddy`、Skill 路由与 Hook。
- WorkBuddy 插件包单独发 **`4.0-yuan-wb`**（`package.json` 写 `4.0.0-yuan-wb`，发布资产 `ContextPocket-4.0-yuan-wb`），从 4.0 发布点切 `feat/4.0-yuan-wb` 交付；**只基于 Yuan**，**子智能体必须是 Yuan**（Yuan CLI / Yuan MCP 55 工具，非 Yuan 拒绝并报 `SUBAGENT_EDITION_MISMATCH`）。
- 规划切片（详见 `docs/PLAN-4.0.md` §11）：
  - **WB1**：`integrations/workbuddy/` 六件套（`.codebuddy-plugin/plugin.json`、`.mcp.json` → `lang/mcp-server-yuan.js`、`SKILL.md`、`hooks/hooks.json` 可选、`scripts/`、`README.md`）。
  - **WB2**：子 Agent 强制 Yuan；`import --from workbuddy` 单向导入 `.workbuddy-ai/memory/YYYY-MM-DD.md` 为 T-block（`source: workbuddy-memory`，不接管/不写回宿主记忆）；**子智能体口袋交流（轻量档）**：`agent inbox` 接入 CLI/MCP（`committed` / `own-writes` / `causal` / `bounded-stale`），约定 `assert-note` 的 `target: "msg:to:<agentId>"` 或 `annotate` 作留言。
  - **WB3**：Hook 实机验证与安全边界；**子智能体口袋交流（会商档）**：`council-minutes/v1` 提案事件（不写真相、不进快照/图，merge 后进 ChangeSet 或审计资产）。
  - **WB4**：WorkBuddy 宿主内主 Agent + ≥3 个 Yuan 子 Agent 的真实 dogfood、`BENCH-4.0.md` wb 章节、独立 CHANGELOG/README/`edition.json` 标记与发布门禁。
- 原则不变：**消息不是事实，会议不是记忆**；未合并不可见；不引入常驻服务。

## 8. 诚实边界与未达标项

- 未接真实模型跑成功率实验；`docs/BENCH-4.0.md` 只记录确定性门禁与固定种子结构实验，不宣称任务成功率或效率提升。
- WorkBuddy 宿主内插件包、Hook 事件全集、Skill 路由实机验证属于 `4.0-yuan-wb`，4.0 核心不宣称已完成。
- `graph federate`、外部团队试用、canary/脱敏硬化、性能基线、`proof-packet/v1` 升 `stable` 属 4.0.x 稳定门，不阻塞 4.0 发布。
- 4.0 核心 dogfood 用现有 MCP/CLI 直连完成，不依赖插件包；边界与实测数据见 `docs/BENCH-4.0.md`。
