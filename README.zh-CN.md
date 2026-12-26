# ContextPocket 4.0

> **给 AI 编程助手用的项目自有记忆。** 把决策、证据和工作上下文以普通 Markdown 留在仓库里，跨会话、跨模型、跨工具都能接着用。

[English](README.md) · [文档](docs/README.md) · [更新日志](CHANGELOG.md) · [安全策略](SECURITY.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version: 4.0-v1](https://img.shields.io/badge/version-4.0--v1-blueviolet.svg)](CHANGELOG.md)
[![Pocket format: v2](https://img.shields.io/badge/pocket-v2-blue.svg)](docs/format-spec.md)

## 30 秒看懂

AI 会话会忘事，但项目记忆不该绑在某一家聊天服务、某个账号或某台机器上。ContextPocket 把有用的开发上下文写成仓库里的 `ContextPocket/*.md`：

- 每轮改动记成带编号的 `T<n>` 块：用户原话、动作、决策、踩坑、待确认项。
- 当前状态、需求、决策、偏好、红线各自成文件，随时能查。
- 检索索引、关联图、上下文包都是从 Markdown **派生**出来的，删掉能重建。
- 默认不调用任何模型，不上传项目记忆，运行时零依赖。

4.0 在这套基础上加了**可证明性**：每次交付都带编译、覆盖、连续性、并发合并与交换证明；缺的写明，谁看过什么可核验，断网也能验证。

```mermaid
flowchart LR
  U[你与 AI 的对话] --> L[log append 写入 T 块]
  L --> P[ContextPocket/*.md<br/>唯一真相源]
  P --> I[检索索引 BM25]
  P --> G[关联图 node-graph/v5]
  P --> F[上下文帧 / 契约 / 证明包]
  I --> X[pack / search / why]
  G --> X
  F --> X
  X --> A[下一个会话 / 另一个 Agent]
```

## 三个版本，一个内核

| 版本 | 包 / 命令 | 适合 | 命令 / MCP 工具 | 特点 |
|---|---|---|---|---|
| **xi** | `context-pocket-xi` | 小项目、个人记忆 | 11 / 11 | 5 个核心文件，零磁盘缓存，读写都快 |
| **quan** | `context-pocket-quan` | 通用单口袋项目记忆 | 41 / 41 | 索引、图、评审、任务上下文、影响分析、场景分析、项目规则、记忆诊断、多智能体、证明包 |
| **yuan** | `context-pocket-yuan` | 多口袋仓库、长期工作 | 15 / 55 | 继承 quan 全部能力（经 `pocket <name> <命令>` 扇出），加工作区、仓库地图、跨口袋检索与关系账本 |
| **hai** | — | 团队协作 | 暂不可安装 | 4.0 只落地了 merge 边界的角色门禁与 hub-ready 目录布局 |

三版共用 `ContextPocket/` 目录与 v2 口袋格式，**切换版本不需要迁移数据**。Yuan 的 55 个工具 = 14 个工作区工具 + 41 个 `context_pocket_pocket_*` 口袋级工具。

包版本 `4.0-v1`，展示版本 `4.0-xi-v1` / `4.0-quan-v1` / `4.0-yuan-v1`。基于 Yuan 的 WorkBuddy 插件包是**独立发布线** `4.0-yuan-wb-v1`，不在 4.0 核心内，详见[插件 README](integrations/workbuddy/README.md)。

```mermaid
flowchart TD
  A["从哪开始"] --> B{"跨多个仓库 / 多个口袋？"}
  B -- "是" --> Y["Yuan<br/>15 命令 / 55 工具"]
  B -- "否" --> C{"要图、评审、任务上下文、多智能体、证明包？"}
  C -- "是" --> Q["Quan<br/>41 命令 / 41 工具"]
  C -- "否" --> X["Xi<br/>11 命令 / 11 工具"]
  Y -. "同一口袋格式 v2，随时换版本" .-> Q
  Q -.-> X
```

## 安装

```mermaid
flowchart LR
  Z["单一 tag ContextPocket-4.0-v1"] --> ZIPS["Xi / Quan / Yuan / yuan-wb 四个 zip"]
  ZIPS --> RUN["解压即用<br/>node &lt;tag&gt;/bin/…"]
  CLONE["git clone"] --> LINK["npm link<br/>context-pocket-quan + context-pocket-quan-mcp"]
  LINK --> RUN
  RUN --> MCP["接 MCP（stdio）<br/>Agent 直接调用 41 / 55 个工具"]
```

项目**尚未发布到 npm registry**。两条路：

```bash
# 方式一：GitHub Release 归档
#   单一 tag ContextPocket-4.0-v1，下挂 Xi / Quan / Yuan / yuan-wb 四份归档
# 解压后直接运行解压目录里的 CLI

# 方式二：clone 后本地链接
git clone https://github.com/Wink305/ContextPocket.git
cd ContextPocket
npm link          # 暴露 context-pocket-quan 与 context-pocket-quan-mcp
```

Node 要求：quan / yuan `>=18`；xi `>=14`（轻量是产品身份，CI 在 Node 14 / 16 上单独验证）。

## 快速开始

```bash
# 1. 在你的项目里建口袋（已存在则当作成功，不覆盖历史）
context-pocket-quan bootstrap --dir /path/to/your/project

# 2. 记一轮
context-pocket-quan log append \
  --gist "给 token 服务加刷新轮换" \
  --user "加 refresh token 轮换" \
  --action "edit src/token.js — 轮换并延长有效期" \
  --dir /path/to/your/project

# 3. 看状态、编上下文、开工前把关
context-pocket-quan status --dir /path/to/your/project
context-pocket-quan pack "token 刷新行为" --audit --dir /path/to/your/project
context-pocket-quan preflight "token 刷新行为" --dir /path/to/your/project
```

`preflight` 只回答一个问题——**GO / ASK / STOP**：它从同一份快照里看 Git 工作树、记忆质量门与上下文契约。硬约束（红线、`[veto]`、未解决 `[failure]`、阻塞冲突）有保留预算且永不静默截断；放不下就是 STOP，并逐条列出被省略的约束。

CLI/MCP 遇到已有 Pocket 时会成功的幂等跳过（退 0），Pocket 文件与历史不会被覆盖。`--no-hub` 只跳过本次 bootstrap 登记；后续写入仍可能登记或更新项目的 hub 条目。运行 `context-pocket-quan help` 或 `context-pocket-quan help <command>` 查看命令说明。

不链接也能跑：

```bash
node bin/context-pocket.js status --dir /path/to/your/project
```

MCP 接入（stdio）：

```json
{
  "mcpServers": {
    "context-pocket-quan": {
      "command": "node",
      "args": ["/absolute/path/to/ContextPocket/mcp-server.js"]
    }
  }
}
```

Yuan 用 `lang/mcp-server-yuan.js`（55 工具）；WorkBuddy 插件用 `integrations/workbuddy/scripts/cp.js mcp`。

## 4.0 带来了什么

| 平面 | 入口 | 你得到什么 |
|---|---|---|
| 上下文编译 | `pack --compile --backend frame`、`frame verify/audit/certify` | 需求面到供给面的编译结果 `cir/v1`、`context-frame/v1`、`coverage-certificate/v1`；硬约束不裁剪，缺口显式 `STOP` |
| 连续性 | `session checkpoint/resume/continuity/verify/preflight/epistemic` | 跨压缩点保住硬约束、未决问题与控制问题；epistemic 区分 included / omitted / not-selected / unknown |
| 并发协作 | `agent dispatch/context/append/result/merge/status/conflicts/audit/cap/inbox/council` | 分片写入 + 单点合并；cap 只收窄；未合并不可见；冲突显式不自动裁决；四类读一致性 |
| 代码级证据 | `graph evidence ingest/list`、`graph test-select`、`graph projection`、`graph drift --shape` | 符号与测试证据进入图；`passed` 不可自述；test-select 只说该选哪些测试 |
| 交换 | `proof export/verify/import/promote`、`tools/verify-proof.js` | 最小充分子图 + 包含/排除证明 + 脱敏 + Ed25519 签名；导入只写隔离区；单文件离线验证 |

M6 起签名默认开启：`agent merge --checkpoint`、`agent audit --export`、`agent cap revoke` 默认 Ed25519 签名，`--no-sign` 才是显式未签名。`agent audit --export` 导出六段哈希链账本（`ledger-bundle/v1`），可在干净目录离线验证。

详见[上下文供给层](docs/CONTEXT-FABRIC.md)；完整文档索引见 [docs/README.md](docs/README.md)。

## 常用工作流

| 你想做的事 | 命令 |
|---|---|
| 记一轮改动、之后接着干 | `log append` → `handoff` |
| 找以前的证据 | `search <关键词>` 或 `recall <T-id>` |
| 搞清一个文件为什么变成这样 | `why <路径>` |
| 准备有预算的任务上下文 | `pack <任务> --audit` |
| 开工前把关 | `preflight <任务>` |
| 检查引用完整性与活跃结论 | `review --check --json` |
| 派子智能体并审批合并 | `agent dispatch` → 子 Agent `append/result` → `agent merge --apply --approve` |
| 导出可离线核验的账本 | `agent audit --export bundle.json` |
| 跨服务 / 跨仓库 | `context-pocket-yuan workspace init` |
| 只要极简口袋 | `context-pocket-xi bootstrap` |

## Quan 命令速查

| 命令 | 用途 |
|---|---|
| `context-pocket-quan bootstrap ` | 创建口袋，不覆盖已有记忆 |
| `context-pocket-quan install-hook ` / `context-pocket-quan uninstall-hook ` | 管理本地 Git 安全钩子 |
| `context-pocket-quan verify ` | 检查口袋结构与安全项 |
| `context-pocket-quan review ` | 复核记忆证据并审批变更 |
| `context-pocket-quan sync ` | 同步口袋状态 |
| `context-pocket-quan status ` | 查看口袋状态摘要 |
| `context-pocket-quan recall ` / `context-pocket-quan diff ` | 回看轮次或比较两轮变化 |
| `context-pocket-quan search ` / `context-pocket-quan pack ` / `context-pocket-quan why ` | 搜证据、编译任务上下文或追溯文件 |
| `context-pocket-quan preflight ` | 开工前门禁：工作树 + 质量 + 上下文契约 + 当前会话 |
| `context-pocket-quan contract verify ` | 校验 `.ctxpack.md` 内嵌回执是否仍然成立 |
| `context-pocket-quan frame ` | 查看上下文编译器帧：list / show / verify / audit / certify |
| `context-pocket-quan session ` | 检查点、恢复、验证任务连续性会话并查询历史暴露 |
| `context-pocket-quan agent ` | 分发隔离代理、追加分片日志、收集结果、审批合并、检查冲突与审计合并账本 |
| `context-pocket-quan proof ` | Exchange Fabric（`proof-packet/v1` experimental）：导出最小充分子图证明包（含排除证明与可选 Ed25519 签名）、离线验证（含独立 `tools/verify-proof.js`）、隔离导入（不写 Markdown/真实图）与人工审批提升 |
| `context-pocket-quan graph ` / `context-pocket-quan intent ` / `context-pocket-quan check-conflicts ` | 查询 node-graph/v5 图、登记本地写入意图或检查潜在冲突 |
| `context-pocket-quan policy ` / `context-pocket-quan scenario ` / `context-pocket-quan memory-diagnostics ` | 检查项目规则、比较隔离场景或诊断记忆问题 |
| `context-pocket-quan log append ` / `context-pocket-quan log amend ` | 记录轮次或补充缺失小节 |
| `context-pocket-quan absolute add ` / `context-pocket-quan req add ` / `context-pocket-quan decision add ` | 记录红线、需求或决策 |
| `context-pocket-quan state update ` / `context-pocket-quan preferences update ` / `context-pocket-quan code-map update ` | 更新当前状态、偏好或代码地图 |
| `context-pocket-quan handoff ` / `context-pocket-quan index ` | 生成交接（`--format v2` 可选加入会话指针）或刷新检索数据 |
| `context-pocket-quan distill ` / `context-pocket-quan import ` / `context-pocket-quan merge ` | 提出知识、导入记录或合并口袋 |
| `context-pocket-quan hub ` / `context-pocket-quan archive ` / `context-pocket-quan repair ` / `context-pocket-quan migrate ` | 管理项目登记、历史与口袋格式 |

完整命令面（含 Yuan 15 条与 Xi 11 条）见 [CLI 与 MCP 参考](docs/CLI-AND-MCP.md)。

## 边界：它不保证什么

| 说法 | 实际情况 |
|---|---|
| "记忆是真的" | Markdown 是唯一真相源，但内容是否正确取决于写进去的人或 Agent。回执与证明包证明**完整性与漂移**，不证明客观真实 |
| "改不了" | cap、签名、哈希链都是 tamper-evident，不是 tamper-proof；有仓库写权限的一方可以整体重算本地链。防尾部截断与整体回滚要靠 owner 定期签发检查点并分发 |
| "安全" | 口袋不加密，有仓库读权限就能读。`verify` 会扫疑似凭据，但那是纵深防御，不是保证。不要把密钥或个人信息写进口袋 |
| "语义检索" | 默认是零依赖 BM25；`--semantic` 需显式开启并配置本地 provider，该模块以进程权限运行，不是沙箱 |
| "证明包稳定" | `proof-packet/v1` 仍标 `experimental` |
| "多智能体更聪明" | 4.0 验证的是协议、权限边界、账本与合并；不宣称任务成功率或协作质量提升（实测见 [BENCH-4.0](docs/BENCH-4.0.md)） |

## 数字一览

| 项 | 值 |
|---|---|
| Quan 命令 / MCP 工具 | 41 / 41 |
| Yuan 命令 / MCP 工具 | 15 / 55 |
| Xi 命令 / MCP 工具 | 11 / 11 |
| 主包（Quan）打包 | 179 文件 / 975.8 kB |
| Xi 打包 | 35 文件 / 166.7 kB |
| 插件包 `4.0-yuan-wb-v1` | 8 文件 / 12.8 kB（发布 zip 158 文件 / 930,884 B，含内置 Yuan 运行时） |
| 运行时依赖 | 0 |
| CI 矩阵 | Node 18 / 20 / 22 门禁 + Node 14 / 16 验证 Xi |

## 开发与验证

```bash
npm test                      # 全部套件
npm run lint                  # 全部 .js 过 node --check
npm run verify-eol            # 文本文件必须 LF
node scripts/sync-core.js     # shared/ → lib/、lang/lib/、lite/lib/ 只读校验
node scripts/sync-yuan-quan.js
npm run verify-shared         # 副本一致性与依赖边界
npm run test-memory-quality
npm run evaluate-memory
npm run smoke                 # MCP 协议冒烟
npm run smoke-live            # 真实 CLI 子进程整链路
```

共享代码只在 `shared/` 维护，`lib/` 与 `lang/lib/` 是 `sync-core.js` 生成的字节级副本，**不要只手改副本**。

## 文档

[docs/README.md](docs/README.md) 是带阅读顺序的完整索引。建议从[快速开始](docs/QUICKSTART.md)、[核心概念](docs/CONCEPTS.md)、[架构](docs/ARCHITECTURE.md) 读起；口袋格式见 [format-spec](docs/format-spec.md)，命令面见 [CLI 与 MCP](docs/CLI-AND-MCP.md)，版本边界见 [EDITION-BOUNDARIES](docs/EDITION-BOUNDARIES.md)，4.0 的证明层见[上下文供给层](docs/CONTEXT-FABRIC.md)。

## 许可

MIT
