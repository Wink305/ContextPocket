# ContextPocket Xi — 3.7 Changelog

本文件记录 Xi 的 3.7 发布状态。`ContextPocket-3.7-Xi` GitHub Release 已于 2026-12-05 发布；包仍未发布到 npm registry。

## [3.7] - 2026-12-05

- 主包 3.7 新增反事实实验室、影响半径、项目宪法与 Memory Gardener，以及 Node Graph v3 的 Rule / Hypothesis / Impact 节点。**这些能力都不进入 Xi**：Xi 仍是 5 个核心文件、11 条命令、11 个 MCP 工具。
- Xi 的共享核心副本保持逐字一致，但没有新命令入口；`constitution.js` / `counterfactual.js` / `gardener.js` 不进入 `lite/lib`。
- 3.7 把 Node Graph 投影版本升到 `node-graph/v3`（`decided-in` 改判为 `depends-on`，并新增 Rule 节点）。这只影响 quan 的图与回执，Xi 不派生节点图，行为不变。
- Xi 继续零缓存、只读：不写搜索索引、不写图缓存，也不提供契约回执、反事实分支或宪法求值。需要这些能力时用 quan。
- 数据格式仍为 v2，3.7 不要求任何迁移；同一 pocket 在 Xi 与 quan 之间读写仍然兼容。

## [3.6] - 2026-12-04

- 主包 3.6 新增 `memory-snapshot` / `node-graph` / `context-contract` 与 `preflight`、`contract verify`、`pack --contract`，以及稳定事件 ID、投影内核、Graph v2、双时间与 intent 账本。**这些能力都不进入 Xi**：Xi 仍是 5 个核心文件、11 条命令、11 个 MCP 工具。
- Xi 只同步共享核心中与它相关的部分（`files.js`、`working-tree.js` 的既有入口保持不变）；`memory-ir.js` / `memory-quality.js` 的新增参数是可选的，Xi 不传即维持原行为。
- Xi 继续零缓存、只读：不写搜索索引、不写图缓存，也不提供契约回执。需要工作契约与漂移校验时用 quan。
- Xi 保持只读兼容、零新增依赖，并继续可读取带 `CP-EVENT` 的 v2 Markdown，但不解析为新增强语义节点。
- 数据格式仍为 v2，3.6 不要求任何迁移；同一 pocket 在 Xi 与 quan 之间读写仍然兼容。

## [3.5] - 2026-12-02

- 展示版本由 `3.2-xi` 对齐为 `3.5-xi`，与 ContextPocket 家族版本线统一。
- 保持 Xi 的轻量边界：5 个核心 Markdown 文件、11 条 CLI 命令、11 个 MCP 工具；不写索引或图缓存。
- 继续使用 v2 pocket 格式；升级版本线不改变既有 pocket 数据，不需要迁移。
- 更新 Xi README，明确与 quan/yuan 的职责差异、安装限制与归档可见性边界。

## Earlier history

Xi 在 3.0 家族加入时由 Lite 独立版本更名；3.2 起移除旧 `context-pocket-lite` 命令别名。完整的历史功能演进见 [`../docs/dev-notes/changelog-archive.md`](../docs/dev-notes/changelog-archive.md)。
