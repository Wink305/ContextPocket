# Compatibility

> 本文对应 skill 4.0-v1（Quan）。4.0-v1 是 4.0 系列（Proof-Carrying Context Fabric）的文档重写版，对外展示版本 `4.0-quan-v1` / `4.0-xi-v1` / `4.0-yuan-v1`；项目不通过 npm registry 分发，以单一 tag 的 GitHub Release 归档 `ContextPocket-4.0-v1`（下挂 Xi / Quan / Yuan / yuan-wb 四份 zip）或 clone 为准。

ContextPocket 将项目上下文保存为 Markdown，因此无需专用集成，助手也可以直接读取。自动记录和其他托管功能需要访问项目文件，并根据使用方式调用 CLI 或连接 MCP 服务。

## 使用条件

- **读取和写入项目文件**：用于维护 `ContextPocket/`。
- **CLI 访问**：用于运行已安装 Quan 或 Yuan 提供的命令。
- **MCP 支持**：用于调用已连接版本提供的工具。

无法运行 CLI 或连接 MCP 的助手仍可直接读写 Markdown 文件，但不能使用相应的自动检查和工作流。

## Node.js 版本要求

| 版本 | `engines.node` | 说明 |
|---|---|---|
| **Quan** | `>=18` | 3.8 起抬升。理由：并行投影、`structuredClone`、更快的哈希与内置 Ed25519。 |
| **Yuan** | `>=18` | 与 Quan 同步（Yuan 内嵌完整的 Quan 命令集）。 |
| **Xi** | `>=14` | **保持不变**。轻量是产品身份；Xi 不用 worker、不用 `structuredClone`、不用新哈希。 |

**弃用说明**：Quan 与 Yuan 从 3.8 起不再支持 Node 14 / 16。在这两个版本上安装会触发
`EBADENGINE` 警告，功能本身不做降级。Xi 继续支持 14 / 16。

「Xi 保持 14」由 CI 验证而不只是声明：`.github/workflows/ci.yml` 的 `xi-lite` job
在 Node 14 与 16 上跑 `lite/tests/run.js` 的 `core` / `zero-write` / `compat` 三条套件。
`metrics`（打包基线）在那两个 job 里只作参考 —— 它依赖 `npm pack` 的输出格式与主包体积，
旧版 npm 的结果不可比；Xi 的打包基线由 Node 18 / 20 / 22 的 `gate` job 硬锁。

## 版本差异

| 版本 | 用途 | 接口 |
|---|---|---|
| **Quan** | 完整功能集 | CLI、MCP |
| **Xi** | 轻量上下文记录与检索 | CLI、MCP |
| **Yuan** | 面向 Agent 的上下文工作流 | CLI、MCP |

同一版本的 CLI 命令与 MCP 工具提供对应操作。各版本功能范围不同，请查看对应 README 和更新日志。

## 命令面映射（Yuan）

Yuan 的 CLI 与 MCP 是同一套能力的两个入口，当前数量为 **15 个命令 / 55 个工具**：

- 14 个工作区命令（包括 `session` 连续性操作与 `agent` 并发协作操作）与同名的 `context_pocket_*` 工具一一对应。
- `pocket <name> <Quan command>` 是唯一的扇出入口，覆盖 Quan 的 41 条单口袋命令（含 4.0 M5 `proof`，`proof-packet/v1` 标 experimental）；MCP 侧对应 41 个 `context_pocket_pocket_*` 工具，工具名由命令标签按 `_` 连接、`-` 换成 `_` 得到。
- `help` 是元命令，不对应工具。

`tests/lang.js` 里的 `yuan: CLI commands and MCP tools stay in a 15 ↔ 55 mapping` 与 `yuan: quan-pocket resolves every module it requires from lang/lib` 锁住这两点：任一侧先改、或某个同步副本漏进 `lang/lib`，门禁都会变红。

## 使用限制

- 没有项目文件写入权限时，助手无法记录或更新上下文。
- 纯聊天界面若不支持文件系统、CLI 或 MCP，需要手动提供并保存上下文。
- 避免多台设备同时修改同一个 `ContextPocket/`。交给下一位写入者前先同步；合并不同副本时使用合并工作流。

## 3.9 兼容性与回滚

3.9 不改变 `format: v2`、不新增命令名 / 工具名、不新增运行时依赖；从 3.8 升级不需要迁移数据，退回 3.8 只需换包版本。3.9 新增能力均为显式开关或可删可重建的派生数据：`assets/graph/retrieval/` 删除后自动回退全量扫描且业务载荷不变；Capsule 仅在 `pack --capsule` / `capsule:true` 时输出；Yuan 关系账本可删可重建（真相源 `knowledge/relations.md`）；Xi 快路径可设 `CP_LITE_FAST=0` 退回全量。3.9.7（原 3.10 规划）的记忆生命周期、`belief/v1`、反事实 Overlay / Capsule Diff / `what-changed`、`task-outcome` 与维护提案、`invariant-check` / `why-not` 全部落在既有 action / flag 上，默认只读且不新增缓存目录；只有经 `review --changeset --apply --approve` 批准的维护提案会写回 Markdown。逐条验证、硬门禁与未达标项见 [BENCH-3.9.md](BENCH-3.9.md)，迁移细节见 [MIGRATION.md](MIGRATION.md)。

## 4.0 兼容性与回滚（M3–M6）

4.0 M3 仍不改变 `format: v2`、不新增运行时依赖。图 schema 升到 `node-graph/v5` / `workspace-graph/v6` / `canonicalization/v3`；`node-graph/v4` + `canonicalization/v2` 冻结为只读 profile，旧回执按 `(graphSchema, canonicalization)` 分派继续离线验证，不重算、不迁移。旧 v4 图缓存与 v5 工作区图缓存因缓存串不符会被识别并整份重建。Quan 与 Yuan 新增 `agent` 命令组与 `context_pocket_agent` 工具（Xi 保持 11 命令 / 11 工具不变）；代理事件落在各写者分片 `inbox/agents/<writerId>.md`，合并状态与账本位于 `.contextpocket/`，未合并内容默认对普通读不可见。详细契约见 `docs/contracts/conflict-node.v5.md` 与 `docs/PLAN-4.0.md` M3。
4.0 M4–M6 再加三块**可删可重建**的能力，仍不改 `format: v2`、不新增运行时依赖：代码级证据（`graph evidence ingest/list`、`graph test-select`、`graph projection`、`graph drift --shape` 与 `provider-abi/v1`）、交换证明包（`proof export/verify/import/promote` 与单文件离线验证器 `tools/verify-proof.js`；`proof-packet/v1` 仍标 experimental，导入只写隔离区）以及 `ledger-bundle/v1` 六段账本与默认 Ed25519 签名。回滚方式与 3.9 相同：换回旧包版本即可；`.contextpocket/`（账本、检查点、撤销、租约）、`inbox/agents/` 与 `assets/` 下的派生数据可整份删除后重建，Markdown 真相源与已合并轮次不受影响。4.0-v1（2026-12-26）只改文档与版本标识，兼容矩阵与回滚路径不变。
