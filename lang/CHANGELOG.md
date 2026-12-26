# ContextPocket Yuan — 更新日志

## [4.0-v1] - 2026-12-26

文档重写版：Yuan 的 `README.md`、`CHANGELOG.md`、`SKILL.md` 与 `docs/` 现行文档按读者任务重写并补英文版；包内版本升到 `4.0-v1`，展示版本 `4.0-yuan-v1`。命令 15 / 工具 55、口袋格式 v2、工作区清单格式与全部契约不变，无需迁移。

- **发布**：随家族同批发布在单一 tag `ContextPocket-4.0-v1`，资产 `ContextPocket-4.0-v1-Yuan.zip`；不发布到 npm registry。基于 Yuan 的 WorkBuddy 插件包作为同一 tag 下的 `ContextPocket-4.0-yuan-wb-v1.zip` 交付。

## [4.0.0] - 2026-12-25

Yuan 4.0 正式版，继承 Quan 4.0 全量能力（15 个命令 / 55 个 MCP 工具），保持 v2 口袋格式与工作区清单格式，不需要迁移数据。

- **继承 4.0 五个平面**：经 `quan-pocket` / `quan-bridge` 与 `context_pocket_pocket_*` 委派继承 Context Compiler、Continuity Kernel、Concurrency Fabric、Evidence Fabric 与 Exchange Fabric（`proof-packet/v1` experimental），CLI 层（`context-pocket-yuan agent` 委派到 `quan-pocket.js agent`）支持 M6 默认签名、`agent audit --export` / `--verify --offline` 离线验证及 merge/cap revoke 的 `--no-sign`；Yuan MCP 的 `context_pocket_agent` 继续委派既有 9 个 action（`dispatch…cap`）。
- **发布**：正式标签 `ContextPocket-4.0-Yuan`，归档 `ContextPocket-4.0-Yuan.zip`；不发布到 npm registry。基于 Yuan 的 WorkBuddy 插件包单独作为 `4.0-yuan-wb` 交付，不包含在本核心归档内。

## [3.9.7] - 2026-12-19

Yuan 3.9 系列正式版，继承 Quan 3.9 全量能力并保持 12 个命令组 / 48 个 MCP 工具；不新增命令名或工具名，口袋格式与工作区清单仍为 v2，不需要迁移数据。

- **工作区检索与显式关系**：`workspace query` 在 `workspace-retrieval/v1` 下跨口袋执行同一套 Quan 命名查询，保留每口袋逐字一致的 Quan 载荷与独立预算，未限定口袋的歧义节点拒绝并附候选；只有已确认的显式关系跨口袋扇出。显式关系存放在 `knowledge/relations.md`（`relation-source/v1` 固定块），带可重建派生账本、稳定端点（`ws_` / `pkt_` + 信任域）和按关系类型推导的 Pin Policy；写入默认仅预览，需 `--apply --approve`，`stale` 关系不自动重绑或回确认，只能显式 `rebind`。
- **证据演化与信任域隔离**：继承 Quan 3.9.7 的记忆生命周期、`belief/v1`、`scenario-overlay/v1`、Capsule Diff、`task-outcome/v1`、`maintenance-proposal/v1`、`what-changed/v1`、重复/漂移检查与 `invariant-check/v1` / `why-not`；跨口袋不传播证据强度，分域计算，`scenario --workspace` 支持每口袋独立 Overlay 与跨口袋关系模拟，`audit --drift/--conflicts` 保持领域隔离。
- **发布**：正式标签 `ContextPocket-3.9-Yuan`，归档 `ContextPocket-3.9-Yuan.zip`；不发布到 npm registry。

## [3.7] - 2026-12-05

### Yuan：多口袋工作区与完整 Quan 能力

- **口袋级 Quan 命令**：新增 `pocket <name> <Quan command>`，将 Quan 的全部 37 条命令限定到工作区中指定的已注册口袋，包括 `pack`、`preflight`、Context Contract、语义检索、图影响分析、场景分析、项目规则检查、记忆诊断、记录、迁移与维护命令。
- **独立 MCP 工具**：新增 37 个 `context_pocket_pocket_*` 工具，每次调用都必须指定口袋名；原有 11 个工作区工具保持独立。Yuan 共提供 48 个 MCP 工具。
- **初始化工作区口袋**：CLI 的 `workspace add <name> <path> --bootstrap` 或 MCP 的 `context_pocket_workspace`（`action=add, bootstrap=true`）可先初始化项目口袋，再将其登记到工作区。
- **工作区能力保留**：原有跨口袋检索、预算化上下文、仓库地图、审计、复核、生命周期管理和合并功能保持不变。

### 兼容性

- Quan 命令由 Yuan 子进程在选定项目目录执行；不接受命令级 `--dir` 覆盖。可用 `--workspace-dir` 从其他目录定位 Yuan 工作区。
- Pocket 目录与 Markdown 数据格式仍为 v2；现有 pocket 和工作区清单无需迁移。
- Yuan 3.7 尚未重新发布；npm registry 未发布。
