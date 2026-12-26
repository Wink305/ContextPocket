# ContextPocket Xi（溪）4.0

> 轻量、缓存零写入的项目记忆：用少量命令记录和查找 Markdown 时间线。

[English summary](../README.md#the-40-family) · [完整家族说明](../README.zh-CN.md) · [Changelog](CHANGELOG.md)

> Xi 4.0-v1 随 4.0 家族发布在**单一 tag `ContextPocket-4.0-v1`** 下，资产 `ContextPocket-4.0-v1-Xi.zip`。项目不通过 npm 分发。请从[发布页](https://github.com/Wink305/ContextPocket/releases)下载归档，或在仓库 `lite/` 目录执行 `npm link`。

## 设计目标

Xi 面向单个项目和小型口袋。它只写 5 个核心 Markdown 文件，提供 11 条 CLI 命令和 11 个 MCP 工具；搜索扫描 Markdown，关系图在调用时派生，不维护索引或图缓存。它与 quan、yuan 共用 `ContextPocket/` 路径和 v2 数据格式，可以直接切换读取。

Xi 有意不包含 quan 的索引与项目分析命令，也不包含 Yuan 的多口袋工作区。它保持 5 个核心文件、11 条命令、无磁盘缓存和只读查询。需要工作契约、影响分析或跨口袋功能时，可在同一项目根目录改用 `context-pocket-quan` 或 `context-pocket-yuan`，无需转换口袋数据。quan 与 yuan 是两个不同的轴，不是上下级关系。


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

## 3.9 的读取路径

- **写入**：`log append` 先做 64 KiB 有界尾部检查再追加，六种拿不准的情形（文件太小、不以换行结尾、尾部无 T 标题、编号非单调、截断且无 SESSION 行、`CP_LITE_FAST=0`）一律退回全文解析。退回的是安全，不是性能。
- **最近 / 精确**：`recall <T-id>` 只解析目标块与更正块；窗口模式只解析这一页的块，`total` 仍如实数一遍。
- **全局**：`search` / `why` / 全量 `graph` 单遍流式读取日志，`--expand` 在同一次扫描里累积图，不再把 `log.md` 读第二遍。
- **审计**：`--json` 的 `read` 字段说明这次扫了多少字节、有没有截断、哪段没扫。`complete` 说「候选扫完了没有」，`outputTruncated` 说「这一页给全了没有」，两者独立；按全局分数排序时一定扫完全部候选。
- **单跳邻接**：`graph --from <node>` 只回答一个节点的一跳邻接，出入边都算，弱证据边照列并标 `weak`——这是结构查询，`--expand` 才是相关性遍历。
- **进程内复用**：MCP 进程按口袋缓存一份解析结果，键是内容哈希 + 解析器版本（不是 mtime），省的是解析成本而不是 I/O。

## 版本与兼容性

展示版本为 `4.0-xi-v1`，包内版本为 `4.0-v1`。旧名称 `context-pocket-lite` / `context-pocket-lite-mcp` 已在 3.2 移除，请使用 Xi 名称。

Xi 的格式、图派生与检索结果有跨版本兼容测试；完整差异见[兼容性说明](../docs/COMPATIBILITY.md)。安全边界见[安全政策](../SECURITY.md)。

## 开发测试

在仓库根目录运行：

```bash
npm test
node scripts/sync-core.js
```

## 许可

MIT
