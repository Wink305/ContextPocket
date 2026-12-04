# ContextPocket Yuan（渊）3.6

> 面向复杂仓库与长周期攻坚的工作区版本：把多个项目口袋、仓库结构、时间关系和预算化上下文组织在一个本地工作区中。

[主产品说明](../README.zh-CN.md) · [更新日志](../CHANGELOG.md) · [Yuan Skill](SKILL.md)

> Yuan 的包元数据已对齐 3.6 家族；对应 Release 归档已发布，未上 npm registry。可下载 [ContextPocket-3.6-Yuan](https://github.com/Wink305/ContextPocket/releases) 归档，或在仓库 `lang/` 目录执行 `npm link`。

## 适合什么工作

- 一个单体仓库包含多个服务、前端或基础设施项目，需要各自保留口袋。
- 项目持续数月，需要按日期回顾、审计和归档。
- 需要把代码结构与记忆证据并列查看，而非依赖某个聊天历史。
- 希望对知识更新先生成提案，再明确审批写回。

Yuan 使用 `contextpocket.workspace.json` 注册多个口袋。跨口袋引用采用 `api:T12` 这样的限定坐标；各口袋仍是普通 Markdown，数据格式与 quan、xi 一致（v2）。

## 安装与开始

```bash
cd path/to/ContextPocket/lang
npm link
context-pocket-yuan workspace init --name payments
context-pocket-yuan workspace add api ./services/api
context-pocket-yuan workspace status
context-pocket-yuan context build --query "token refresh" --max-tokens 6000
```

`npm link` 暴露 `context-pocket-yuan` 和 `context-pocket-yuan-mcp`。该包**尚未发布到 npm registry**；当前使用 3.6 Release 归档或仓库源码。

## 工作区能力

| 能力 | 用途 |
|---|---|
| `workspace` | 注册、检查、搜索多个口袋；跨口袋 ID 必须限定 |
| `map` | 扫描 JS/TS/Python 文件与顶层符号，复用未变文件的地图结果 |
| `context build` / `context explain` | 按预算汇总红线、事实、检索结果、repo map 与图邻居 |
| `workspace knowledge` | 从有来源的证据构建知识提案；默认 draft，批准后才可激活 |
| `review` | 复核来源、主张谱系和变更集；`--check` 可作为质量门禁 |
| `merge` / `capture` | 预览跨口袋合并，或从本地文件/本机 `gh` 摘取 PR 与 CI 摘要 |
| `recap` / `audit` / `decay` / `forget` / `consolidate` | 回顾、健康审计、冷记忆建议与有界生命周期维护 |

时间图、跨口袋派生边、知识提案和写回都保留可追溯来源；派生边默认关闭，写操作默认先出计划。

## 3.6 记忆复核与安全边界

Yuan 从 Markdown 编译 `memory-ir/2`，在存在明确 `WHEN` 日期时增加日期化的主张有效期。更正和 ADR 取代关系作为显式谱系；后续文件变化只提示复核，不自动判定记忆过期。

ChangeSet 会绑定源文件哈希；应用前重新检查文件状态，经过健康验证后才写入，并追加哈希链审计记录。工作区索引、repo map 和关系图是派生缓存，不是真相源。

`capture --pr` / `capture --run` 通过用户本机 `gh` CLI 读取信息，不保存 token。口袋不加密；不要记录凭据或个人隐私。更多说明见[安全政策](../SECURITY.md)和[兼容性说明](../docs/COMPATIBILITY.md)。

## 版本状态

| 项目 | 状态 |
|---|---|
| 家族版本 | 3.6 |
| 展示版本 | `3.6-yuan` |
| 口袋格式 | v2，与 quan / xi 共用 |
| 命令 / MCP 工具 | 11 / 11 |
| 发布 | 3.6 归档已发布；npm registry 尚未发布 |
