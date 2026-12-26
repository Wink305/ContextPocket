# ContextPocket Xi — 更新日志

## [4.0-v1] - 2026-12-26

文档重写版：Xi 的 `README.md`、`CHANGELOG.md`、`SKILL.md` 与 `docs/` 现行文档按读者任务重写并补英文版；包内版本升到 `4.0-v1`，展示版本 `4.0-xi-v1`。5 个核心文件、11 条命令、11 个工具、零缓存与只读查询不变，口袋格式仍为 v2，无需迁移。

- **发布**：随家族同批发布在单一 tag `ContextPocket-4.0-v1`，资产 `ContextPocket-4.0-v1-Xi.zip`；不发布到 npm registry。WorkBuddy 插件包与 Xi 无关。

## [4.0.0] - 2026-12-25

Xi 4.0 正式版。对齐家族版本号 4.0.0，保持 5 个核心文件、11 条 CLI 命令、11 个 MCP 工具、零磁盘缓存与只读查询；口袋格式仍为 v2，不需要迁移。

- **最小面不变**：4.0 的 Context Compiler、Continuity、Concurrency、Evidence 与 Exchange 平面落在 Quan / Yuan；Xi 不加载 provider、不新增命令或工具，基线继续由 `lite/tests/metrics.js` 锁定。
- **发布**：正式标签 `ContextPocket-4.0-Xi`，归档 `ContextPocket-4.0-Xi.zip`；不发布到 npm registry。WorkBuddy 插件包另属基于 Yuan 的 `4.0-yuan-wb`，与 Xi 无关。

## [3.9.7] - 2026-12-19

Xi 3.9 系列正式版。对齐家族版本号 3.9.7，保持 5 个核心文件、11 条 CLI 命令、11 个 MCP 工具、零磁盘缓存和只读查询；不新增命令名或工具名，口袋格式仍为 v2，不需要迁移。

- **快速读写路径**：`log append` 走有界尾部检查而非重读整份日志，`recall` 只解析目标块，全局读（`search` / `why` / 全量 `graph`）单遍流式扫描并如实报告覆盖范围与跳过字节；按全局分数排序时仍扫描全部候选。
- **一跳邻接**：`graph --from <node>` 返回单节点的一跳结构邻接（出入双向、弱边保留并标记），不新增命令或工具。
- **进程内解析缓存**：MCP 进程内按口袋复用解析结果，键为内容哈希与解析器版本，不写盘、不跨口袋串用。
- **发布**：正式标签 `ContextPocket-3.9-Xi`，归档 `ContextPocket-3.9-Xi.zip`；不发布到 npm registry。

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
