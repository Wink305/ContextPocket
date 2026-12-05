# ContextPocket Yuan — 更新日志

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
