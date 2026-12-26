# ContextPocket WorkBuddy 插件（4.0-yuan-wb-v1）

只基于 **Yuan** 的 WorkBuddy 插件包：Yuan 工作区记忆、主 Agent 审批的多智能体并发合并、口袋留言（轻量档）与会商纪要提案（会商档），以及可选的 Hook 守卫。

- **版本名**：`4.0-yuan-wb-v1`（独立版本线，随单一 tag `ContextPocket-4.0-v1` 一起发布，不进 npm registry）
- **包内 / 插件版本号**：`4.0-yuan-wb-v1`（`package.json` 与 `.codebuddy-plugin/plugin.json` 一致；`edition: yuan`）
- **发布形态 / 资产名**：单一 tag `ContextPocket-4.0-v1` 下的资产 `ContextPocket-4.0-yuan-wb-v1.zip`
- **子智能体纪律**：必须是 **Yuan**（Yuan CLI `context-pocket-yuan` 或 Yuan MCP `context_pocket_pocket_*` 55 工具面），禁止混用 Quan / Xi MCP 工具面。

## 目录结构（六件套 + 独立包元数据）

```text
integrations/workbuddy/
├── .codebuddy-plugin/plugin.json   # name, version 4.0-yuan-wb-v1, edition: yuan
├── .mcp.json                       # context-pocket-yuan → scripts/cp.js mcp
├── SKILL.md                        # 主 Agent 路由 + 子 Agent 三件事 + 会商/留言边界
├── hooks/hooks.json                # UserPromptExpansion（可选降级）+ PreToolUse（真相守卫）
├── scripts/cp.js                   # 薄包装：只转发 Yuan CLI / Yuan MCP + Hook 实现
├── README.md                       # 本文件
├── CHANGELOG.md                    # 独立更新日志
└── package.json                    # context-pocket-yuan-wb@4.0-yuan-wb-v1（npm pack 基线用）
```

## 运行时如何找到 Yuan（绝不回退到 Quan）

`scripts/cp.js` 按以下顺序解析 Yuan 可执行入口：

1. 环境变量显式覆盖：`CONTEXT_POCKET_YUAN_CLI` / `CONTEXT_POCKET_YUAN_MCP`（设了就必须存在，否则报错退出 1，不悄悄换路径）；
2. 发布 zip 内置运行时：`<插件根>/runtime/lang/bin/context-pocket-yuan.js` 与 `<插件根>/runtime/lang/mcp-server-yuan.js`；
3. 仓库检出布局：`<插件根>/../../lang/bin/context-pocket-yuan.js` 与 `<插件根>/../../lang/mcp-server-yuan.js`（即本仓库 `lang/`）。

找不到 Yuan 时直接以非零码退出并在 stderr 说明，**绝不回退**到根目录 `bin/context-pocket.js`（Quan）或 `lite/`（Xi）。`.mcp.json` 使用 `${CODEBUDDY_PLUGIN_ROOT}` 变量，因此无论 WorkBuddy 把插件放在仓库子目录还是复制到插件缓存目录，`cp.js` 都能定位运行时（发布 zip 自带 `runtime/lang/`，仓库目录则走 `../../lang/`）。

## 安装与使用

### 方式 A：在 ContextPocket 仓库内直接加载（开发 / dogfood）

1. 仓库已执行 `node scripts/sync-core.js --write` 与 `node scripts/sync-yuan-quan.js --write`。
2. 在 WorkBuddy 中以本地目录方式加载插件目录 `<repo>/integrations/workbuddy/`（或在支持 `.codebuddy-plugin` 的市场/插件管理入口登记该目录）。
3. 加载后可见 MCP 服务 `context-pocket-yuan`（Yuan 55 工具：14 个 Yuan 原生工具 + 41 个 `context_pocket_pocket_*` 口袋级工具，含 Yuan 原生的 `context_pocket_agent`）。
4. 手动验证运行时解析：
   ```bash
   node integrations/workbuddy/scripts/cp.js resolve-yuan
   node integrations/workbuddy/scripts/cp.js version --json
   ```

### 方式 B：发布归档（自包含 zip）

发布流水线（dry-run 默认不发布到 GitHub）：

```bash
node scripts/release.js yuan-wb --skip-checks
```

生成 `ContextPocket-4.0-yuan-wb-v1.zip`，解压后顶层目录 `ContextPocket-4.0-yuan-wb-v1/` 本身就是完整插件根（内含 `.codebuddy-plugin/`、`.mcp.json`、`SKILL.md` 以及 `runtime/lang/` 打包好的 Yuan 运行时）。在 WorkBuddy 中加载解压后的插件目录即可。

## 权限与密钥边界

- **人类签发与审批**：根 cap 必须由本地人类 actor（默认角色含 `owner` + `reviewer`）签发；`merge --apply`、`conflicts --resolve` 以及敏感目标（`knowledge.md` / `decisions.md` / `absolute.md`）要求已签名人类且 roles 含 `owner` 或 `reviewer`（否则 `ROLE_REQUIRED` / `APPROVAL_NOT_HUMAN`）。
- **私钥永不进仓库或 cwd**：
  - 默认密钥目录为 `~/.contextpocket/keys`（`os.homedir()` 下，不在项目目录或插件目录内）；
  - 测试 / CI / 多工作区隔离可设置 `CONTEXTPOCKET_KEYS_DIR` 或传 `--keys-dir <仓库外目录>`；
  - 插件脚本与 Hook **从不**创建、复制或读取私钥文件；请把 `.key` 文件加入本机防提交检查（仓库内严禁出现 `*.key`）。
- **签名默认开启**：merge checkpoint、cap 撤销、`ledger-bundle/v1` 导出默认 Ed25519 签名；`--no-sign` 才显式写未签名输出，离线验证用 `--key` / `--checkpoint` 钉住信任根（退出码 0 = pinned，2 = 未钉但自洽）。
- **fail-closed**：过期、撤销、scope 外路径/事件类型/claim、非 Yuan 子智能体 edition 一律拒绝并返回机器可读拒绝码（如 `CAP_REVOKED`、`SCOPE_VIOLATION`、`SUBAGENT_EDITION_MISMATCH`）。

## Hook 说明与未验证边界

- `PreToolUse`（matcher `Write|Edit|MultiEdit|write_to_file|replace_in_file`）：
  - 输入兼容 `tool_name`/`toolName`、`tool_input`/`toolInput`，路径兼容 `file_path`/`filePath`/`path`/`file` 与 Windows 反斜杠路径；
  - 命中 `ContextPocket/*.md`（口袋根真相页）、`ContextPocket/inbox/agents/`（分片）或任意 `.contextpocket` 段（内部账本）时，输出 `hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason }` 并以退出码 `2` 拒绝；非保护路径退出码 `0` 且无 stdout；
  - 非 JSON 的脏 payload 按 **fail-closed** 拒绝；
  - **能力边界**：只能覆盖文件写入类工具的显式文件路径参数，无法可靠拦截 `Bash` 里的 `echo >>`、`sed -i` 或外部编辑器改文件——所以不能把它当作唯一防线（权威防线是 cap/角色/合并边界，分片有哈希链、账本可审计）。
- `UserPromptExpansion`：
  - 检测到项目内存在 `ContextPocket/log.md` 时执行只读 `preflight --json`，把 verdict 与 reasonCodes 作为 `hookSpecificOutput.additionalContext` 注入；
  - 非口袋目录、找不到 Yuan、超时（10s 内）或非零退出时**静默退出 0**，不阻断提示词、不注入伪造结论（失败降级）。
- **宿主验证诚实声明**：上述 Hook 的 stdin/stdout 字段与退出码已对照本机真实插件（subscription-gate 的 `permissionDecision: 'deny'`、edgeone 的 `hooks.json` 命令格式与 `hookSpecificOutput`）核对，并在测试与 WB4 宿主 dogfood（`docs/BENCH-4.0.md` §9）中通过子进程喂入模拟 payload 验证。**本次开发会话未在 WorkBuddy 宿主内重新安装/热加载插件以实测真实 Hook 触发与完整事件目录**；WorkBuddy 是否在每个版本向 `UserPromptExpansion` 传同样的 `cwd` 字段也标记为未验证（脚本对此有 `process.cwd()` 兜底）。不修改 WorkBuddy 本体代码或配置。

## 口袋留言与会商速查

```bash
# 主 Agent 派发 Yuan 子智能体（cap 默认带 require-human-approval caveat）
node integrations/workbuddy/scripts/cp.js agent dispatch --agent ag_aaaaaaaaaaaa --role researcher --subagent-edition yuan --scope '{"write":{"eventTypes":["assert-note","assert-claim","annotate"],"claims":[],"files":[]}}' --keys-dir <仓库外keys目录> --json

# A 给 B 留一条口袋消息（提案事件，未合并时 B 在 committed 下看不到）
node integrations/workbuddy/scripts/cp.js agent append --agent <A> --kind assert-note --target msg:to:<B> --value "接口已改到 v2，请查收" --json

# 四种读一致性查收（返回 messages / sent / events）
node integrations/workbuddy/scripts/cp.js agent inbox --agent <B> --consistency committed --json

# 会商纪要提案（proposalOnly: true，merge 后只进 proposed ChangeSet 审计清单）
node integrations/workbuddy/scripts/cp.js agent council --agent <A> --council-minutes '{"councilId":"council_0123456789ab","topic":"接口方案","participants":["ag_aaaaaaaaaaaa","ag_bbbbbbbbbbbb"],"statements":[{"agentId":"ag_aaaaaaaaaaaa","text":"建议 v2"}],"conclusions":["先上 v2，灰度观察"]}' --json

# WorkBuddy 项目日记单向导入（先 dry-run 预览；Yuan CLI 口袋命令用 pocket <name> 形式）
node integrations/workbuddy/scripts/cp.js pocket <pocketName> import --from workbuddy --dry-run --json
```

原则再强调一次：**消息不是事实，会议不是记忆。** 未合并不见、合并也不写 `log.md`、不进快照与图；要让结论成为记忆，必须由人类审批后显式走 knowledge / ChangeSet 或 `log append` 流程。

## 测试与打包基线

```bash
# 插件专属测试（WB1–WB4 包结构、协议、留言/会商、导入、Hook、离线发布包结构）
node tests/run.js workbuddy-plugin

# WB4 宿主 dogfood 基准（手工基准，不进 npm test；实测数据见 docs/BENCH-4.0.md §9）
node tests/profile-workbuddy-4.0.js --json

# npm pack --dry-run 基线（插件 package.json 独立 4.0-yuan-wb-v1）
cd integrations/workbuddy && npm pack --dry-run --loglevel=notice
```
