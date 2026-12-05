# ContextPocket Xi — 更新日志

## [3.7] - 2026-12-05

Xi 3.7 对齐家族版本号，不增加命令或后台维护功能。它继续保持 5 个核心文件、11 条 CLI 命令、11 个 MCP 工具、无磁盘缓存和只读关系查询。口袋格式仍为 v2，与其他版本兼容。

Xi 不包含 Quan 3.7 新增的影响分析、场景分析、项目规则检查和记忆诊断，以保持轻量定位。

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
