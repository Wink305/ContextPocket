# ContextPocket Xi（溪）3.7

> 轻量、缓存零写入的项目记忆：用少量命令记录和查找 Markdown 时间线。

[English summary](../README.md#the-37-family) · [完整家族说明](../README.zh-CN.md) · [Changelog](CHANGELOG.md)

> `ContextPocket-3.7-Xi` GitHub Release 已发布，包仍未发布到 npm。请从[发布页](https://github.com/Wink305/ContextPocket/releases)下载，或在仓库 `lite/` 目录执行 `npm link`。

## 设计目标

Xi 面向单个项目和小型口袋。它只写 5 个核心 Markdown 文件，提供 11 条 CLI 命令和 11 个 MCP 工具；搜索扫描 Markdown，关系图在调用时派生，不维护索引或图缓存。它与 quan、yuan 共用 `ContextPocket/` 路径和 v2 数据格式，可以直接切换读取。

Xi 有意不包含 quan 的索引/维护平面和 Yuan 的多口袋工作区，也不包含 3.7 的治理层（影响半径、反事实实验室、项目宪法、记忆园丁）。需要归档、合并、知识复核、任务上下文包、跨仓库地图或开工前推演时，可在同一项目根目录改用 `context-pocket-quan`（深度：契约 / 预检 / 推演）或 `context-pocket-yuan`（广度：多口袋 / repo map / 生命周期），无需转换口袋数据。quan 与 yuan 是两个不同的轴，不是上下级关系。


## 安装

```bash
cd path/to/ContextPocket/lite
npm link
context-pocket-xi bootstrap --dir /path/to/your/project
context-pocket-xi status --dir /path/to/your/project
```

链接后可使用 `context-pocket-xi` 与 `context-pocket-xi-mcp`。该包**尚未发布到 npm registry**；`npm install -g context-pocket-xi` 不可用。

无需链接时可直接运行：

```bash
node bin/context-pocket-lite.js status --dir /path/to/your/project
```

MCP 客户端可直接运行 `context-pocket-xi-mcp`，或启动 `node /absolute/path/to/ContextPocket/lite/mcp-server-lite.js`。服务从 `process.cwd()` 解析口袋。

CLI/MCP `bootstrap` exits 0 without changing any Pocket file when a Pocket already exists; the direct library call refuses to overwrite.

## 命令概览

```bash
context-pocket-xi bootstrap
context-pocket-xi log append --gist "登录页骨架" --user "创建登录页" --action "新增 src/login.js"
context-pocket-xi status
context-pocket-xi search "登录"
context-pocket-xi why src/login.js
context-pocket-xi recall 1
context-pocket-xi verify
context-pocket-xi graph --type modifies
context-pocket-xi handoff
```

完整 CLI 与 MCP 参数以 `context-pocket-xi help <command>` 和工具 schema 为准。所有命令支持 `--json` 与 `--dir <path>`。

## 明确的边界

- **无磁盘缓存**：索引和图不写入 Pocket。
- **无写入时冲突扫描**：Xi 会如实报告未执行此项检查。
- **不做记忆自动改写**：`log amend` 只补缺失小节，不覆盖已有内容。
- **不含 ContextPack 语义检索**：有界任务上下文、审计与可选语义 provider 属于 quan。
- **归档可见性不同**：Xi 搜索当前 `log.md`；quan/yuan 也可读取 `log-archive.md`。

## 版本与兼容性

展示版本为 `3.7-xi`，包内版本为 `3.7`。旧名称 `context-pocket-lite` / `context-pocket-lite-mcp` 已在 3.2 移除，请使用 Xi 名称。

Xi 的格式、图派生与检索结果有跨版本兼容测试；完整差异见[兼容性说明](../docs/COMPATIBILITY.md)。安全边界见[安全政策](../SECURITY.md)。

## 开发测试

在仓库根目录运行：

```bash
npm test
node scripts/sync-core.js
```

## 许可

MIT
