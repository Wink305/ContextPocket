# 快速开始

目标：30 分钟内跑通"建口袋 → 记一轮 → 编上下文 → 开工前把关 → 接 MCP"，并知道每一步的输出该怎么看。

```mermaid
flowchart LR
  A["1 拿到可执行文件<br/>Release zip 或 clone + npm link"] --> B["2 bootstrap 建口袋<br/>已存在 = 成功幂等"]
  B --> C["3 log append 记一轮<br/>T-block 只追加"]
  C --> D["4 status / verify / review<br/>状态与健康"]
  D --> E["5 pack + preflight<br/>编上下文 · 开工前把关"]
  E --> F["6 接 MCP<br/>stdio 暴露同一套能力"]
  F --> G["7 多智能体（可选）<br/>dispatch → append → merge"]
  G --> H["9 下一步<br/>概念 / 命令全表 / 协议"]
```

## 0. 前置

| 项 | 要求 |
|---|---|
| Node | quan / yuan `>=18`；xi `>=14` |
| 权限 | 对目标项目目录有读写权限 |
| Git | 可选；`preflight` 会读工作树状态，没有 git 仓库也能跑 |
| 依赖 | 无。ContextPocket 运行时零依赖，不需要 `npm install` |

## 1. 拿到可执行文件

两条路任选：

```bash
# A. GitHub Release 归档（推荐给使用者）
#    单一 tag ContextPocket-4.0-v1，下挂 Xi / Quan / Yuan / yuan-wb 四份归档
#    解压后进入解压目录即可

# B. clone + 本地链接（推荐给改代码的人）
git clone https://github.com/Wink305/ContextPocket.git
cd ContextPocket
npm link        # 暴露 context-pocket-quan、context-pocket-quan-mcp
```

不链接也能用，下面所有命令都可以把 `context-pocket-quan` 换成 `node /path/to/ContextPocket/bin/context-pocket.js`。

## 2. 建口袋

```bash
context-pocket-quan bootstrap --dir /path/to/your/project
```

会发生什么：

- 在项目下创建 `ContextPocket/`，写入核心 Markdown 文件（`log.md`、`state.md`、`requirements.md`、`decisions.md`、`preferences.md`、`absolute.md`、`code-map.md`、`index.md`、`readme.md`、`config.md`）。
- **已存在口袋时视为成功（退出码 0），不覆盖任何历史。**
- 默认会把项目登记到 `~/.contextpocket/hub.json`；只这一次不想登记加 `--no-hub`。

## 3. 记一轮

```bash
context-pocket-quan log append \
  --gist "给 token 服务加刷新轮换" \
  --user "加 refresh token 轮换" \
  --action "edit src/token.js — 轮换并延长有效期" \
  --tags "auth,token" \
  --dir /path/to/your/project
```

写进 `log.md` 的形态（格式细节见 [口袋格式 v2](format-spec.md)）：

```text
--- SESSION: 2026-12-26 ---

## T1 · 给 token 服务加刷新轮换 · [auth] [token]
--- WHEN: 2026-12-26 11:30 ---

### User
- 加 refresh token 轮换

### Action
- edit src/token.js — 轮换并延长有效期
```

规则只有三条要记住：`T<n>` 永久递增、块只追加、更正走 `T<n>-fix` 而不是改旧块。

## 4. 看状态与健康

```bash
context-pocket-quan status --dir /path/to/your/project     # 当前状态摘要
context-pocket-quan verify --dir /path/to/your/project     # 结构与安全检查
context-pocket-quan review --check --json --dir /path/to/your/project
```

`verify` 退出码非 0 说明有 ERROR；它还会扫疑似凭据（纵深防御，不是保证）。

## 5. 编上下文、开工前把关

```mermaid
flowchart TD
  S["一次快照<br/>workingTree + quality + contract"] --> Q{"硬约束放得下吗<br/>红线 / veto / 未解决 failure / 阻塞冲突"}
  Q -- "放不下" --> STOP["STOP<br/>逐条列出被省略的约束"]
  Q -- "放得下" --> G{"质量门与契约是否齐备"}
  G -- "有缺口" --> ASK["ASK<br/>按 reasonCodes 补证据"]
  G -- "齐备" --> GO["GO<br/>可以开工"]
```

```bash
context-pocket-quan pack "token 刷新行为" --audit --dir /path/to/your/project
context-pocket-quan preflight "token 刷新行为" --json --dir /path/to/your/project
```

`pack` 输出有预算的上下文，每条证据带来源引用；`--audit` 解释覆盖与预算取舍。

`preflight --json` 是一次快照上的三合一检查，字段要点：

| 字段 | 含义 |
|---|---|
| `verdict` | `GO` / `ASK` / `STOP` |
| `reasonCodes` | 判定原因码 |
| `snapshotId` | 本次判定绑定的快照身份 |
| `workingTree` | Git 状态（`not_git_repository` 也是合法值） |
| `quality` | 记忆质量门（`memory-quality/1`） |

硬约束（红线、`[veto]`、未解决 `[failure]`、阻塞冲突）有保留预算且永不静默截断；放不下就是 `STOP`，并逐条列出被省略的约束。

## 6. 接 MCP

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

Yuan 用 `lang/mcp-server-yuan.js`（55 工具）；WorkBuddy 插件用 `integrations/workbuddy/scripts/cp.js mcp`（同样是 Yuan 55 工具）。

自检：

```bash
npm run smoke        # 仓库内 MCP 协议冒烟
```

## 7. 第一次多智能体（可选）

```bash
# 主 Agent 派一个子智能体
context-pocket-quan agent dispatch --agent ag_a1a1a1a1a1a1 --role researcher \
  --scope '{"write":{"eventTypes":["assert-note","annotate"],"claims":[],"files":[]}}' \
  --keys-dir <仓库外目录> --json --dir /path/to/your/project

# 子智能体只写自己的分片
context-pocket-quan agent append --agent ag_a1a1a1a1a1a1 --kind assert-note \
  --target note:token --value "access token 有效期 15 分钟" \
  --keys-dir <仓库外目录> --json --dir /path/to/your/project

# 主 Agent 预览 → 审批 → 落盘
context-pocket-quan agent merge --json --dir /path/to/your/project
context-pocket-quan agent merge --apply --approve --checkpoint --json --dir /path/to/your/project
```

要点：**未合并不可见**（`pack` / `recall` / `graph` 读不到 `inbox/`）；`--apply` 必须配 `--approve`；密钥目录要在仓库与 cwd 之外，默认 `~/.contextpocket/keys`。完整协议见 [智能体协议](AGENT-PROTOCOL.md)。

## 8. 排错速查

| 现象 | 原因 / 处理 |
|---|---|
| `bootstrap` 说已存在 | 正常，幂等；想重来用 `archive --keep-last N` 再 bootstrap |
| `verify` 报重复 T 号 | 多写者合并撞号；`repair` 只重排编号并列出引用 |
| `preflight` 一直 `ASK` | 看 `reasonCodes`；多半是质量门或契约缺口，不是命令坏了 |
| `agent merge --apply` 报 `APPROVAL_REQUIRED` | 少了 `--approve` |
| 报 `ROLE_REQUIRED` | 审批人不是已签名人类 `owner` / `reviewer` |
| 报 `SIGNING_KEY_MISSING` | 显式 `--actor` 但密钥目录里没有对应私钥；或改用 `--no-sign` 显式未签名 |
| 报 `SUBAGENT_EDITION_MISMATCH` | 插件链路里子智能体不是 Yuan；不要绕过，它是设计约束 |

## 9. 下一步

- 概念与术语：[核心概念](CONCEPTS.md)
- 命令全表：[CLI 与 MCP](CLI-AND-MCP.md)
- 多智能体：[智能体协议](AGENT-PROTOCOL.md)
- 插件：[WorkBuddy 插件](../integrations/workbuddy/README.md)

> 待补：各命令在 Windows / macOS / Linux 上的终端输出样例（目前只在本机 Windows + Git Bash 实测过）。
