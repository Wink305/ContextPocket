# ContextPocket `4.0-yuan-wb-v1` — 更新日志

本文件是 WorkBuddy 插件包的独立更新日志。插件对外版本名 **`4.0-yuan-wb-v1`**，`package.json` / `.codebuddy-plugin/plugin.json` 写 **`4.0-yuan-wb-v1`**；随单一 tag `ContextPocket-4.0-v1` 发布，资产名为 `ContextPocket-4.0-yuan-wb-v1.zip`。只基于 **Yuan**（不提供 Quan / Xi 插件包），与核心三包同挂在单一 tag `ContextPocket-4.0-v1` 下，不通过 npm registry 分发。

## [4.0-yuan-wb-v1] - 2026-12-26

### 文档重写与版本对齐
- 插件 `README.md` / `CHANGELOG.md` / `SKILL.md` 随核心文档重写；版本升到 `4.0-yuan-wb-v1`，展示版本 `4.0-yuan-wb-v1`，发布在单一 tag `ContextPocket-4.0-v1` 下，资产 `ContextPocket-4.0-yuan-wb-v1.zip`。
- 运行时与协议不变：Yuan-only 解析、`agent dispatch/context/append/result/merge`、`agent inbox` 口袋留言、`council-minutes/v1` 会商提案、`import --from workbuddy` 单向导入、Hook 写保护与离线发布包结构全部保持。

## [4.0.0-yuan-wb] - 2026-12-25

### WB1 插件包与 Yuan 接入
- 新增六件套：`.codebuddy-plugin/plugin.json`（`version: 4.0.0-yuan-wb`、`edition: yuan`）、`.mcp.json`、`SKILL.md`（主 Agent 路由 + 子 Agent 三件事）、`hooks/hooks.json`、`scripts/cp.js` 薄包装、`README.md`。
- `.mcp.json` 与 `scripts/cp.js` 只指向 Yuan（`lang/mcp-server-yuan.js` 55 工具与 `lang/bin/context-pocket-yuan.js`），支持发布包内置 `runtime/lang/` 与仓库内 `../../lang/` 两种解析；找不到 Yuan 时拒绝回退到 Quan/Xi。
- 插件 `package.json` 版本独立为 `4.0.0-yuan-wb`；Yuan `lang/edition.json` 新增 `integrations.workbuddy` 标记（Yuan 核心版本仍为 `4.0.0`，命令 15 / 工具 55 计数不变）。

### WB2 强制 Yuan、单向导入与口袋留言
- `agent dispatch` 支持 `--subagent-edition` / `subagentEdition` 与 `CONTEXT_POCKET_SUBAGENT_EDITION`：非 `yuan` 返回 `SUBAGENT_EDITION_MISMATCH`；Yuan 子智能体 cap 追加 `yuan-only-tools` 声明 caveat。
- 新增 `import --from workbuddy`（CLI 与 MCP `context_pocket_import`）：单向只读项目 `.workbuddy-ai/memory/YYYY-MM-DD.md`，追加带 `[workbuddy-memory]` 标签与 `source: workbuddy-memory` 行的 T-block；确定性 marker 幂等去重；显式拒绝 `~/.workbuddy-ai/memory` 与 `<uid>_memory.md`，绝不写回 `.workbuddy-ai/memory`。
- `agent inbox` 接入 CLI 与 MCP（`context_pocket_agent` action=`inbox`，Yuan 的 `context_pocket_agent` 同步支持），支持 `committed` / `own-writes` / `causal` / `bounded-stale`（`--k`）与 `messages` / `sent` 视图。留言约定 `assert-note`（或 `annotate`）`target: msg:to:<agentId>`；未合并对 `committed` 不可见，合并后只进 merge-state 提案 ChangeSet 审计清单，不写 `log.md`、不进快照/图。

### WB3 Hook、会商提案与安全边界
- `PreToolUse` 守卫（`scripts/cp.js hook guard-truth-write`）：按真实 WorkBuddy Hook 协议（`hookSpecificOutput.permissionDecision: deny` + 退出码 2）拦截对 `ContextPocket/` 根 `.md` 真相页、`inbox/agents/` 分片和 `.contextpocket` 内部账本的直接文件工具写入。
- `UserPromptExpansion` 钩子：只做只读 preflight 摘要注入；无口袋、超时、非零退出或输出不可解析时静默退出 0（失败降级、不阻断提示词）。
- 会商档 `council-minutes/v1`（`shared/council-minutes.js`，仅同步到 Quan `lib/` 与 Yuan `lang/lib/`，不进 Xi）：校验 `proposalOnly: true`、参与者与发言人一致、ISO 时间、禁浮点、确定性 digest；复用 M0 冻结的 `annotate` kind（不改动 20 个 `OP_KINDS` 与 4 类 `PLAN_ACTIONS`；`contracts-40` 的「21 contracts」指契约份数而非 OP_KINDS 数），merge 后进入 proposed ChangeSet 审计记录，不写真相、不进快照/图。
- 密钥默认在仓库外 `~/.contextpocket/keys`，支持仓库外 `keysDir` 覆盖；权限边界 fail-closed，不修改 WorkBuddy 本体。

### WB4 宿主 dogfood 与发布准备
- `scripts/release.js yuan-wb` 转调 `scripts/release-workbuddy.js`：打出自包含 `ContextPocket-4.0-yuan-wb.zip`（内置 `runtime/lang/` Yuan 运行时）与 notes；默认 dry-run 不创建 GitHub Release。
- 新增 `tests/workbuddy-plugin.js`（14 项 WB1–WB4 门禁，进主套件）与 `tests/profile-workbuddy-4.0.js`（WB4 宿主 dogfood 基准，不进 `npm test`）。
- 实测宿主 dogfood：主 Agent + 3 个 Yuan 子 Agent（调研/测试/文档）经 `cp.js` 并行真实任务，帧 5,435 B、合并 1,281.82 ms、1 次人工审批、0 冲突、2 次越界拒绝、1 条留言 + 1 条会商提案；宿主 `.workbuddy-ai/memory` 零写回，数据与诚实边界见 `docs/BENCH-4.0.md` §9。

### 诚实边界
- Hook 脚本协议已按本机已安装插件（subscription-gate / edgeone）的真实格式校验并用模拟 stdin 测试通过；WorkBuddy 宿主内热挂载、完整事件目录与 `UserPromptExpansion` 真实触发未在本会话重载验证，不作为唯一防线。
- 宿主 dogfood 的 3 个子 Agent 由 WorkBuddy 宿主 Agent 工具派生并绑定 Yuan cap / `cp.js` Yuan-only 工具面，未接独立 Yuan 模型后端；不据此宣称模型协作质量或任务成功率提升。
- 权威防线仍是 cap scope、EP-WRITE / EP-MERGE 检查、人类 owner/reviewer 签名审批与默认 Ed25519 签名账本。
