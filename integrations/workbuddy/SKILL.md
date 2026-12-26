---
name: context-pocket-yuan
version: 4.0-yuan-wb-v1
description: Yuan-only ContextPocket memory and multi-agent coordination for WorkBuddy (4.0-yuan-wb). Use for pocket preflight/pack/session continuity, Yuan sub-agent dispatch/context/append/result/merge, pocket inbox messages, council-minutes proposals, and one-way WorkBuddy daily-memory import.
---

# ContextPocket for WorkBuddy（Yuan 专属，4.0-yuan-wb）

> 两条铁律：**消息不是事实，会议不是记忆。** 本插件只接 **Yuan**（Yuan CLI 与 Yuan MCP），不提供 Quan / Xi 子智能体工具面。

## 运行时入口

- MCP：插件自带 `.mcp.json` 注册 `context-pocket-yuan`（经 `scripts/cp.js mcp` 指向 Yuan 的 `lang/mcp-server-yuan.js`，共 55 个工具）。
- CLI：使用 `node <插件目录>/scripts/cp.js <子命令>`（薄包装转发到 Yuan CLI `context-pocket-yuan`，绝不转发到 Quan 根 CLI）。
- Yuan CLI 语法提醒：Yuan 顶层有 `agent`、`session`、`frame` 等 15 个命令；`preflight`、`pack`、`import` 等口袋级命令通过 `pocket <pocketName> <命令>` 调用（如 `cp.js pocket api pack --compile`）。

## 主 Agent 路由

1. **开工前**：`context_pocket_workspace` 检查工作区与口袋；`preflight`（Yuan CLI 用 `pocket <name> preflight --json`）与 `pack --compile`（MCP 用 `context_pocket_pocket_pack`）取编译帧。
2. **里程碑连续性**：`session checkpoint --record` 记录会话胶囊，恢复用 `session resume`。
3. **派发 Yuan 子智能体**：`agent dispatch --role researcher|tester|implementer|reviewer --subagent-edition yuan --scope '<最小权限 JSON>'`。
   - `subagentEdition` 非 `yuan` 一律被 `SUBAGENT_EDITION_MISMATCH` 拒绝。
   - 派发返回 `capId` / `leaseId` / `shard`；只把 `capId`、`taskId`、目标与范围交给子 Agent，不把私钥交给子 Agent。
4. **口袋留言与查收**：`agent inbox --agent <ag_id> --consistency committed|own-writes|causal|bounded-stale [--k N] --json`。
5. **合并提案（必须主 Agent 收口）**：`agent merge --json` 预览 → 人类审批 → `agent merge --apply --approve --checkpoint` → 冲突用 `agent conflicts --resolve <id> --resolution <kind> --approve` 处理。
6. **跨会话/外部交换**：`proof export` / `proof verify`（`proof-packet/v1` experimental；Yuan CLI 用 `pocket <name> proof ...`）。
7. **导入 WorkBuddy 项目日记**：Yuan CLI `pocket <name> import --from workbuddy [--date YYYY-MM-DD] --dry-run`，或 MCP `context_pocket_pocket_import`（`options.from: 'workbuddy'`）预览后再正式导入。

## 子智能体只学三件事（核心三件事 + 只读查收）

1. **`agent context`**：凭自己的 `capId` / `agentId` 取 scope 内的最小上下文切片；范围外整页剔除。
2. **`agent append`**：只向自己的分片追加提案（`assert-claim` / `assert-note` / `add-evidence` 等 cap 允许的 `eventTypes`）。
   - 给同伴留言：`--kind assert-note --target "msg:to:<对方ag_id>" --value "<文本>"`（或 `annotate` 目标为 `msg:to:<对方ag_id>`）。
   - 留言未合并时别人 `committed` 看不到；发送方 `own-writes` 在 `sent` 里能看到自己的留言；主 Agent 合并后对方在 `messages` 里可见，且**不写 `log.md`、不进快照与图**。
3. **`agent result`**：用 `agent-result/v1` 信封交回结论、proposedChanges 与测试证据；自报通过不会被当成已验证事实。

子智能体工具纪律：
- 只使用 **Yuan MCP** 的 `context_pocket_pocket_*`（口袋级委派工具，如 `context_pocket_pocket_agent`、`context_pocket_pocket_pack`）或 **Yuan MCP / Yuan CLI 原生命令**；禁止连接 Quan 根 MCP（`mcp-server.js`）或 Xi MCP。
- **绝不**用 Write / Edit 直接改 `ContextPocket/log.md`、`knowledge.md`、`decisions.md`、`absolute.md` 或 `ContextPocket/inbox/agents/*.md`（Hook 守卫会拦截，权限层 `SCOPE_VIOLATION` / `REDLINE_WRITE_DENIED` 兜底）。
- 越权、过期、被撤销 cap 会 fail-closed（`CAP_REVOKED` / `CAP_EXPIRED` / `SCOPE_VIOLATION`）。不要尝试绕过。

## 会商档（可选提案，不是记忆）

- 把多方观点整理成 `council-minutes/v1`：`proposalOnly: true`、`participants`、`statements [{agentId, text}]`、`conclusions`（不允许浮点数）。
- 通过 `agent council --agent <ag_id> --council-minutes '<json>'` 或 `agent append --kind annotate --target council:<councilId>` 提交提案事件。
- 未合并不可见；合并后只进入 merge-state 的 **proposed ChangeSet 审计清单**，不写 `log.md` / `knowledge.md`、不进快照或图。结论要被采纳为事实，必须另走人工审批的 knowledge / ChangeSet 流程。

## 记忆与安全边界（诚实声明）

- **不接管 WorkBuddy 自身记忆**：从不读取 `~/.workbuddy-ai/memory/<uid>_memory.md`；`import --from workbuddy` 只读项目内 `.workbuddy-ai/memory/YYYY-MM-DD.md` 单向写入 `ContextPocket/log.md` T-block（`source: workbuddy-memory`），**绝不写入或反向同步 `.workbuddy-ai/memory`**。
- **密钥不进仓库 / 当前工作目录**：默认在 `~/.contextpocket/keys`（可用 `CONTEXTPOCKET_KEYS_DIR` 指向仓库外目录）；严禁把 `.key` 私钥文件复制进仓库、cwd 或插件目录。
- **Hook 是可选纵深防御**：`UserPromptExpansion` 失败时静默降级（不阻断提示词）；`PreToolUse` 拦截直接写真相文件。宿主事件全集与真实挂载未在本会话重载验证的部分不作唯一防线，权限与 cap 校验（`EP-WRITE` / `EP-MERGE` / 角色与签名）才是权威边界。
