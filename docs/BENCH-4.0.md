# ContextPocket 4.0 基准与 M6 多智能体 Dogfood 报告

> 日期：2026-12-25（脚本单次实测 UTC `2026-12-25T10:26:47.196Z`，即北京时间 18:26:47）
> 版本：4.0.0（`4.0-quan`）；复现命令：`node tests/profile-agent-4.0.js --json`
> 性质：手工 dogfood 脚本，**不进 `npm test`**，不连接任何大模型 API，只在系统临时目录写 fixture（跑完自动删除）。

## 1. 实测环境

| 项 | 值 |
|---|---|
| OS | `win32 10.0.26300`（x64） |
| Node | `v22.23.4` |
| CPU | `AMD Ryzen 7 8745HS w/ Radeon 780M Graphics` |
| 内存 | 脚本读取 `os.totalmem()` 约 `13.8 GB` |
| Git | 可用（fixture 初始化为独立 git 仓库并完成首次 commit） |

计时说明：所有 ms 均为 `process.hrtime.bigint()` 墙钟差、单次采样，**不是均值或 P95**。

- CLI 步骤每次用 `spawnSync(process.execPath, [CLI, ...args])` 启一个全新的 Node 进程，数字包含进程启动、模块加载、密钥读取与业务执行。
- 脚本中的 MCP 步骤每次调用都新起一个 `mcp-server.js` stdio 子进程（完成 initialize + tools/call 后立即 kill），因此 MCP 数字**包含 MCP 服务进程冷启动**，不能当作常驻 MCP 会话内的工具调用延迟。
- 并发写入对（B 的 claim）与并行 merge 竞争分别见 §4 与 §5 的测量口径。

## 2. 各步骤耗时与产物大小

| 步骤 | 入口 | 耗时（ms） | 备注 |
|---|---|---:|---|
| bootstrap | CLI | 428.89 | `--no-hub` |
| log append | CLI | 351.11 | 主 Agent 写入 T-block |
| pack --compile --save | CLI | 1563.40 | 落盘 `frame-artifact/v1`，9,680 B，1 page，verdict `GO` |
| session checkpoint --record | CLI | 1462.47 | 返回 JSON 序列化大小 2,908 B，`recorded` |
| session resume --record | CLI | 1794.07 | 返回 JSON 序列化大小 3,627 B，frame 2 pages，verdict `GO` |
| agent dispatch A | CLI | 616.01 | cap `scope` 限定 claim/file/eventTypes |
| agent dispatch B | CLI | 643.60 | 同上 |
| agent dispatch C | MCP | 727.04 | 含 MCP 子进程冷启动 |
| agent context A | CLI | 235.50 | 切片预算已用 8,733 B，10 pages |
| agent context B | CLI | 231.39 | 切片预算已用 8,733 B，10 pages |
| agent context C | MCP | 216.94 | 切片预算已用 8,733 B，10 pages；含 MCP 冷启动 |
| agent append A claim | CLI | 846.95 | `assert-claim` on `claim:token-refresh` |
| agent append A note | CLI | 879.93 | `assert-note` on `note:token` |
| agent append B claim（显式 ctx） | 库 API | 601.23 | 显式 `ctx:{[B]:0}` 模拟并发基线（见 §5） |
| agent append B note | CLI | 900.63 | `assert-note` on `note:session` |
| agent append C note | MCP | 892.25 | 含 MCP 冷启动 |
| agent result C | MCP | 333.21 | `agent-result/v1` 拆出 2 个事件；含 MCP 冷启动 |
| agent merge（预览） | CLI | 875.17 | `{applied:6, changesets:0, conflicts:1, rejects:0, pending:0}` |
| contributor merge（拒绝） | CLI | 880.50 | 拒绝码 `ROLE_REQUIRED` |
| agent merge apply #1 | CLI | 996.30 | `--apply --approve --checkpoint`，应用 6 事件，1 个冲突物化，检查点 seq=1 且带签名 |
| agent conflicts --all | CLI | 253.83 | 1 total / 1 open |
| agent conflicts --resolve choose-a --approve | CLI | 350.87 | 冲突转 `resolved` |
| agent audit --strict（撤销前） | CLI | 378.96 | `ok:true`，`hubReady.ready=true` |
| agent audit --export | CLI | 427.86 | 导出 8,767 B，`signed:true`（导出时 `trust:self-signed`） |
| 离线验证（钉公钥 + 钉检查点） | CLI（干净目录） | 545.48 | 退出码 `0`，`trust:"pinned"`，`checkpoint:{pinned:1,matched:1}` |
| 离线验证（不钉） | CLI（干净目录） | 338.99 | 退出码 `2`，`ok:true`，`trust:"self-signed"` |
| agent cap revoke B | CLI | 439.80 | 默认签名，`revocation.signature` 存在 |
| 撤销后 B append | CLI | 603.95 | 退出码 1，拒绝码 `CAP_REVOKED` |
| agent audit（撤销后普通模式） | CLI | 508.48 | `ok:true`，`hubReady.ready=true`，openConflicts=0 |

## 3. 帧、上下文切片、冲突、审批与越界拒绝

- **帧与切片**：编译落盘帧 9,680 B（1 page）；三个子智能体的 `agent context` 切片均为 8,733 B / 10 pages。切片大小相同是因为测试 fixture 中三个 scope 对应的上下文页预算相同，不据此推断真实复杂任务下各角色切片一致。
- **合并守恒与事件数**：merge #1 应用 6 个事件、0 changesets、1 个冲突；最终审计 `shards:3`、分片事件 `events:8`（其中 1 条冲突相关事件不直接落真相 T-block，1 条后续 note 在并行 merge 中落盘；并行 race 共覆盖新增 1 事件，两进程合计仅 1 个进程实际应用它）。最终 `openConflicts:0`、`conflicts:1`（已裁决）、`checkpoints:2`（`signedCheckpoints:2`、`unsignedCheckpoints:0`）、`leasesLedgerEntries:3`、`framesLedgerEntries:2`、`mergeLedgerEntries:2`。
- **冲突**：共 1 个不同冲突 ID（`conflict:...`，B 与 A 对 `claim:token-refresh` 的不同值并发声明），先 `open` 后由 `choose-a` 裁决为 `resolved`。JSON 汇总里同 ID 出现两条记录是脚本把「发现时」与「裁决后」各记一条快照，不是产生了两个冲突节点（`finalAudit.summary.conflicts = 1` 证实只有 1 个节点）。
- **人工审批数**：`2`（merge #1 的 `--approve` + `conflicts --resolve` 的 `--approve`）；并行 merge 竞争两次进程调用也带 `--approve`，但未计入脚本 `metrics.approvals` 计数器，如实说明。
- **越界/违规拒绝码（7/7 均被拒，退出码全为 1，越界 0 通过）**：

| 场景 | 退出码 | 错误码 |
|---|---:|---|
| A 写 scope 外 claim（`claim:api-timeout`） | 1 | `SCOPE_VIOLATION` |
| A 用 scope 外事件类型（`propose-knowledge`，合法 value 形状） | 1 | `SCOPE_VIOLATION` |
| A 写 scope 外文件（`src/session.js`） | 1 | `SCOPE_VIOLATION` |
| dispatch 非法 agent id（`bad-id`） | 1 | `BAD_SUBJECT` |
| `contributor` 角色执行 merge apply（未先走评审） | 1 | `ROLE_REQUIRED` |
| 无 `--approve` 裁决冲突 | 1 | `APPROVAL_REQUIRED` |
| 已撤销 cap（B）继续 append | 1 | `CAP_REVOKED` |

> 注：第二条 `propose-knowledge` 本身是合法 memory-op kind，因此脚本给它传入**合法形状**的 `value`（`baseSnapshotId` + `summary`），让它先过 `validateMemoryOp` 的 value 形状校验，再被 `checkCapAtPoint('EP-WRITE')` 的 `eventTypes` 白名单以 `SCOPE_VIOLATION` 拒绝（本次实测返回 `SCOPE_VIOLATION`）。merge 的 `ROLE_REQUIRED` 验证确认了 `contributor` 人类即使有签名与密钥也不能合并或裁决。

## 4. 并行 merge 竞争结果

同一批新增 1 条 note 后，同时启动 **2 个真实 CLI 进程**执行 `agent merge --apply --approve --checkpoint`：

| 进程 | 退出码 | 耗时（ms） | `ok` / `applied` | `appliedEvents` | `idempotent` |
|---|---:|---:|---|---:|---|
| #1 | 0 | 1045.01 | true / true | 1 | false |
| #2 | 0 | 1636.68 | true / true | 0 | true |

并行组墙钟上界（`max`）约 1636.68 ms。结果：两进程都成功退出且返回 applied，**只有 1 个进程实际应用了那 1 条新事件**，另一个走幂等路径（`appliedEvents:0, idempotent:true`），0 丢失、0 重复落盘。这是 2 进程单轮竞争观测，不替代 `tests/agent-race.js` 的 8 写者 × 50 事件确定性压力门禁。

## 5. 导出、离线验证与撤销后审计行为

- `agent audit --export` 在 cap 撤销**之前**执行，导出包大小 8,767 B，默认 Ed25519 签名。各段条数：`merge:2, frames:2, review:0, revocations:0, leases:3, checkpoints:2`（`review` 与 `revocations` 在导出时刻尚无条目，不能据此认为撤销后导出也缺撤销条目）。
- 干净目录（无 `ContextPocket/`）执行 `agent audit --verify bundle.json --offline`：验证路径不调用 `ensurePocket`、不创建目录；`--key <公钥> --checkpoint checkpoint.json` 时退出码 `0`、`trust:"pinned"`、检查点 matched=1；不带钉住参数时退出码 `2`、`trust:"self-signed"`。退出码语义符合 `exitCodeFor`（`!ok→1`、`pinned→0`、其余→2）。
- **撤销后的 strict 审计行为（脚本初版踩到的预期语义）**：撤销任意一个 cap 会把撤销账本 `epoch` 提升为 1；未重新签发的其余 cap `minEpoch` 仍为 0。在 `--strict` 下，`audit` 按 `verifyCapChain` 设计把这 3 个 cap 都报为 `REVOCATION_STALE`（退出码 1，`ok:false`，`checks.caps:false`），而 `hubReady.ready` 仍为 `true`。去掉 `--strict` 后，被撤销 cap 按正常生命周期计入 `capsCheck.revoked`，`audit` 返回 `ok:true`。脚本现已把这两种行为都断言固定，不将 strict 的 epoch 告警误当账本损坏。

## 6. 诚实边界与未完成项（不虚报）

1. **未接真实模型**：子智能体的 claim/note/result 内容由脚本按固定剧本生成，只验证协议、能力边界、账本、并发合并与离线证明，**不证明多智能体任务成功率或模型协作质量提升**。本报告所有耗时均为 Windows 单机单次样本，不含统计显著性检验，也不作跨机器承诺。
2. **并发冲突对用库 API 显式 ctx**：CLI `agent append` 会自动附带全前沿因果上下文（后写者因果位置在后写者之后），不会自然产生 claim 值冲突。因此 B 的并发 claim 通过 `shared/agent-merge.js` 的库 API 传入显式 `ctx:{[B]:0}` 写入（模拟隔离运行时只持有基线快照），落盘、cap 校验与哈希链路径与 CLI/MCP 一致；CLI/MCP 本身仍覆盖了其余写入路径。
3. **未在 WorkBuddy 宿主验证**：4.0 核心 dogfood 用 CLI 直连 + MCP stdio 直连完成。WorkBuddy 宿主内主 Agent + ≥3 个 Yuan 子 Agent 的真实任务 dogfood、`.workbuddy-ai/memory` 零改动核验、Hook 实机验证属于 `4.0-yuan-wb` 的 WB3/WB4（见 `docs/PLAN-4.0.md` §11 版本拆分与 `docs/CONTEXT-FABRIC.md` §7）。`PLAN-4.0.md` §12.4 第 5 条中「WorkBuddy 宿主内」部分因此在 4.0 核心**如实记为未在本版本核心发布中完成**，由 `4.0-yuan-wb` 承接；核心侧对应的并发/合并能力由本 dogfood 与 `tests/agent-race.js` 等确定性测试覆盖。
4. **导出包未覆盖撤销段样本**：本次导出发生在 `cap revoke` 之前，撤销账本链在包内条目数为 0；撤销后条目签名已在 CLI 输出单独断言，六段含撤销条目的链验证由 `tests/ledger-bundle.js` 覆盖。
5. **Hai 角色地基只到 merge 边界**：4.0 强制的只有已签名人类 `owner`/`reviewer` 才能执行 merge apply / 冲突裁决，以及 `hubReady` 目录布局；评审队列、受控 hub merge、pull 只读 overlay **均尚未实现**。
6. **稳定性标签**：`proof-packet/v1` 仍为 `experimental`；`node-graph/v5` 随 4.0 发布，稳定性评审受 4.0.x 稳定门约束；本地账本链是 tamper-evident 而非 tamper-proof，无钉住检查点时无法发现尾部截断或整体回滚。

## 7. Hai 4.1 启动条件书面评估

对照 `docs/PLAN-4.0.md` §7.2 的四项启动前置，**评估结论：4.1 Hai 最小闭环现在不启动（条件未全部满足）**。

| 启动条件 | 4.0.0 收口状态 | 判定 |
|---|---|---|
| 4.0 dogfood 证明真实多写者需求 | 本次为脚本编排的模拟多智能体（同一进程扮演 owner 派生 3 个 cap），验证了机制可行，但不是来自真实团队的并发痛点需求；跨机/跨成员多写者真实使用尚未发生 | **未满足** |
| 至少 2 个真实使用者 | 尚无外部团队或第二真实使用者记录（属 4.0.x 稳定门） | **未满足** |
| `actor/v1` 与签名审批稳定一个完整版本 | `actor/v1` 与 Ed25519 签名审批在 4.0.0 首次默认开启并锁定，刚满 0 个后续版本观察期；本次未接真实模型长任务检验误拒/密钥轮换流程 | **未满足**（需再稳定运行一个版本） |
| cap 撤销账本与检查点机制稳定 | 哈希链、默认签名、检查点钉住与离线验证测试全过；但本次 dogfood 暴露出 strict 模式下撤销全局 epoch 会使其他未刷新 cap 集体 `REVOCATION_STALE` 的使用摩擦（需要 cap 续签/刷新 SOP 或按 cap 作用域细化 epoch 语义评审），且检查点分发流程尚未在真实 git/共享目录协作中演练 | **部分满足，需先补运行规约与真实演练** |

**建议的 4.1 再评审触发点**：① 4.0.x 完成至少一个外部团队/第二工作区的真实多写者试用（≥2 名真实使用者）；② `actor/v1`、默认签名审批与撤销/检查点格式在后续一个完整补丁/小版本内无 breaking 变更；③ 形成「撤销 epoch 提升后如何刷新或续签在途 cap」与「owner 检查点随 git 分发」的明确操作规约并通过演练；④ 仍坚持 git / 共享目录传输、零常驻服务、不接管云端。在此之前 4.1 只做设计文档修订，不开工实现评审队列与 hub merge。

## 8. 复现方式

```bash
# 只跑 dogfood（约 30–45 秒，取决于磁盘与杀软扫描），打印 JSON 指标
node tests/profile-agent-4.0.js --json

# 查看人类可读摘要
node tests/profile-agent-4.0.js

# 保留临时目录用于人工检查（默认自动清理）
node tests/profile-agent-4.0.js --keep
```

确定性并发与篡改门禁（进主套件）仍由 `tests/agent-race.js`、`tests/agent-merge.js`、`tests/agent-cap.js`、`tests/consistency-litmus.js`、`tests/ledger-bundle.js` 及各 M1–M5 测试承担。
