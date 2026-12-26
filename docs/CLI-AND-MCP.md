# CLI 与 MCP 参考

两个入口、同一套能力：CLI 命令与 MCP 工具一一对应。本页给全表与通用约定；语义细节分散在对应主题文档。

## 1. 能力面

```mermaid
flowchart LR
  U["用户 / Agent"] --> CLI["CLI 命令"]
  U --> MCP["MCP 工具（stdio）"]
  U --> WB["WorkBuddy 插件 cp.js"]
  CLI --> Q["Quan：41 命令 ↔ 41 工具"]
  MCP --> Q
  WB --> Y["Yuan：15 命令 ↔ 55 工具"]
  Y -- "pocket &lt;name&gt; &lt;Quan 命令&gt;" --> Q
  X["Xi：11 命令 ↔ 11 工具"] -. "同一口袋格式 v2" .-> Q
```

| 版本 | CLI 命令 | MCP 工具 | 入口文件 |
|---|---:|---:|---|
| **xi** | 11 | 11 | `lite/bin/context-pocket-lite.js` / `lite/mcp-server.js` |
| **quan** | 41 | 41 | `bin/context-pocket.js` / `mcp-server.js` |
| **yuan** | 15 | 55 | `lang/bin/context-pocket-yuan.js` / `lang/mcp-server-yuan.js` |
| 插件 `4.0-yuan-wb-v1` | 复用 yuan | 复用 yuan 55 | `integrations/workbuddy/scripts/cp.js`（`mcp` 或转发 CLI） |

Yuan 的 55 = 14 个工作区工具 + 41 个 `context_pocket_pocket_*`（由 `pocket <name> <Quan 命令>` 扇出，工具名把命令标签用 `_` 连接、`-` 换成 `_`）。`help` 是元命令，不对应工具。

## 2. Quan 命令全表（41）

```mermaid
flowchart TB
  R["Quan 41 条命令"] --> S["Setup 3<br/>bootstrap / install-hook / uninstall-hook"]
  R --> I["Inspection 17<br/>status / verify / review / sync / recall / diff / search / pack / preflight / contract verify / why / graph / policy / scenario / memory-diagnostics / intent / check-conflicts"]
  R --> C["Compile 4<br/>frame / session / agent / proof"]
  R --> W["Write 9<br/>log append / log amend / absolute add / req add / decision add / state update / preferences update / code-map update / handoff"]
  R --> L["Long-term memory 5<br/>index / distill / import / merge / hub"]
  R --> M["Maintenance 3<br/>archive / repair / migrate"]
```

### Setup（3）

| 命令 | 作用 |
|---|---|
| `bootstrap` | 在项目里初始化 `ContextPocket/`（已存在视为成功） |
| `install-hook` | 安装 git pre-commit 钩子（sync + verify） |
| `uninstall-hook` | 卸载该钩子 |

### Inspection（17）

| 命令 | 作用 |
|---|---|
| `verify` | 结构与安全健康检查（`--drift` 做树扫描漂移检查） |
| `review` | 只读评审有来源的更正、冲突、不确定结论与可能过期项 |
| `sync` | Git 安全网：发现并自动补记未记录的改动 |
| `status` | 当前状态摘要 |
| `recall <T-id>` | 完整显示一个 T-block；不给 T-id 时用 `--since/--until/--from/--to` 列窗口 |
| `diff <Ta> <Tb>` | 比较两个 T-block（需求 / ADR / 文件） |
| `search <kw>` | 搜轮次 + ADR + 需求 + 偏好 + 知识（`--type`、`--expand` 带图上下文） |
| `pack <task>` | 编译有预算的任务上下文（只读；`--contract` 附加可验证工作契约） |
| `preflight` | 开工前把关：工作树 + 记忆质量 + 上下文契约（可带任务参数） |
| `contract verify <file>` | 用当前快照校验 `.ctxpack.md` 内嵌回执 |
| `why <file>` | 反查；`--expand` 跟随相关图节点 |
| `graph` | 节点图：show / path / impact / timeline / diff / lint / stats / merkle / relations / rebuild / evidence / test-select / projection / drift / check / what-changed / dedupe 等 |
| `policy` | 求值 `policy.md` 声明式规则（`--init` 写模板） |
| `scenario` | 在隔离分支上比较工作契约结果；从不写记忆或 Git |
| `memory-diagnostics` | 找过期来源、孤儿引用、重复与冲突（`--propose` 生成可评审 ChangeSet） |
| `intent` | 本地写入意图账本：open / list / close |
| `check-conflicts` | 六个维度扫描冲突 |

### Compile（4）

| 命令 | 作用 |
|---|---|
| `frame` | 检查编译后的上下文帧：list / show / verify / audit / certify |
| `session` | 检查点、恢复与校验任务连续性（写入需 `--record`） |
| `agent` | 多智能体协作：dispatch / context / append / result / merge / status / conflicts / audit / inbox / council / cap |
| `proof` | 导出、验证、隔离导入与提升交换证明包（`proof-packet/v1` experimental） |

### Write（9）

| 命令 | 作用 |
|---|---|
| `log append` | 追加一个 T-block |
| `log amend <Tn>` | 补齐已有块的缺失小节（不改历史） |
| `absolute add` | 追加一条 🔒 红线 |
| `req add` | 新增需求 |
| `decision add` | 新增 ADR |
| `state update` | 更新 `state.md`（摘要 / 下一步 / 坑） |
| `preferences update` | 更新 `preferences.md`（键值） |
| `code-map update` | 重扫项目、diff A/M/R/D、建议描述并更新 `code-map.md` |
| `handoff` | 生成 `handoff.md` |

### Long-term memory（5）

| 命令 | 作用 |
|---|---|
| `index` | 构建 / 刷新检索索引（`--rebuild` 强制） |
| `distill` | 把旧轮次蒸馏成摘要报告；`--knowledge/--apply` 晋升 K 记录；`--candidates/--propose/--rollback` 评审文件关系 |
| `import` | 导入历史 Agent 会话为 T-block（claude-code / codex），或用 `--from workbuddy` 导入项目 WorkBuddy 记忆 |
| `merge` | 合并另一个口袋：轮次 + ADR + 需求 + 红线 + 偏好（`--from`） |
| `hub` | 跨项目注册表 + 只读搜索 + 全局偏好（`~/.contextpocket`） |

### Maintenance（3）

| 命令 | 作用 |
|---|---|
| `archive` | 把旧 T-block 归档到 `log-archive.md` |
| `repair` | 重排撞号 T-id（多写者合并）并列出过期引用 |
| `migrate` | 迁移数据格式到新版本 |

合计：3 + 17 + 4 + 9 + 5 + 3 = 41。

## 3. Quan MCP 工具（41）

| 分组 | 工具 |
|---|---|
| 生命周期 | `context_pocket_bootstrap`、`context_pocket_install_hook`、`context_pocket_uninstall_hook`、`context_pocket_migrate`、`context_pocket_repair`、`context_pocket_archive` |
| 读 | `context_pocket_status`、`context_pocket_verify`、`context_pocket_recall`、`context_pocket_diff`、`context_pocket_search`、`context_pocket_why`、`context_pocket_review`、`context_pocket_sync`、`context_pocket_hub` |
| 上下文 | `context_pocket_pack`、`context_pocket_preflight`、`context_pocket_contract_verify`、`context_pocket_handoff`、`context_pocket_index` |
| 写 | `context_pocket_log_append`、`context_pocket_log_amend`、`context_pocket_absolute_add`、`context_pocket_req_add`、`context_pocket_decision_add`、`context_pocket_state_update`、`context_pocket_preferences_update`、`context_pocket_code_map_update` |
| 图与分析 | `context_pocket_graph`、`context_pocket_check_conflicts`、`context_pocket_policy`、`context_pocket_scenario`、`context_pocket_memory_diagnostics`、`context_pocket_intent` |
| 4.0 新增 | `context_pocket_frame`、`context_pocket_session`、`context_pocket_agent`、`context_pocket_proof` |
| 导入合并 | `context_pocket_distill`、`context_pocket_import`、`context_pocket_merge` |

## 4. Yuan 命令（15）与工具映射

| 命令 | 作用 |
|---|---|
| `workspace` | 工作区初始化与注册口袋 |
| `merge` | 跨口袋合并 |
| `capture` | 采集工作区上下文 |
| `map` | 仓库地图 |
| `context` | 跨口袋有预算上下文 |
| `recap` | 工作区回顾 |
| `audit` | 工作区健康审计 |
| `review` | 工作区评审 |
| `frame` | 编译帧（口袋级） |
| `session` | 连续性（口袋级） |
| `agent` | 多智能体（口袋级） |
| `consolidate` / `decay` / `forget` | 记忆生命周期操作（默认只读计划） |
| `pocket <name> <Quan 命令>` | 唯一的扇出入口，覆盖 Quan 41 条命令 |
| `help` | 元命令，不对应工具 |

MCP 侧：14 个工作区工具与同名命令一一对应，另加 41 个 `context_pocket_pocket_*`。

## 5. Xi 命令（11）

| 分组 | 命令 |
|---|---|
| Setup | `bootstrap` |
| Inspection | `status`、`recall <T-id>`、`search <kw>`、`why <file>`、`diff <T-a> <T-b>`、`verify`、`graph` |
| Write | `log append`、`log amend`、`handoff` |

Xi 没有磁盘缓存，`graph` 在读取时派生；11 命令 / 11 工具是硬基线，不得上漂。

## 6. 通用约定

| 约定 | 说明 |
|---|---|
| `--dir <path>` | 目标项目目录（多数命令必需） |
| `--json` | 机器可读输出；失败时也返回结构化错误码 |
| `--keys-dir <path>` | 密钥目录覆盖（默认 `~/.contextpocket/keys`），必须在仓库与 cwd 之外 |
| `--no-sign` | 显式未签名；签名字段写 `null`，验证端按 unsigned 处理 |
| `--apply` / `--approve` | 写操作的两道闸：先预览，再显式批准 |
| 退出码 | `0` 成功；`1` 失败或拒绝；`2` 有效但未签名 / 未钉住（离线验证语义） |
| 帮助 | `context-pocket-quan help [command]` |
| 环境变量 | `CONTEXTPOCKET_HOME`（hub 位置）、`CONTEXTPOCKET_KEYS_DIR`、`CONTEXTPOCKET_SEMANTIC_PROVIDER`、`CONTEXT_POCKET_SUBAGENT_EDITION`（插件链路） |

## 7. 常见拒绝码

| 码 | 含义 |
|---|---|
| `APPROVAL_REQUIRED` | 写操作缺少 `--approve` |
| `ROLE_REQUIRED` | 审批人不是已签名人类 `owner` / `reviewer` |
| `APPROVAL_NOT_HUMAN` | 审批人不是人类 |
| `SIGNING_KEY_MISSING` | 指定 actor 但密钥目录没有对应私钥 |
| `SCOPE_VIOLATION` | 超出 cap 的事件类型 / claim / 文件范围 |
| `CAP_REVOKED` / `CAP_EXPIRED` | cap 已撤销 / 过期 |
| `SUBAGENT_EDITION_MISMATCH` | 插件链路里子智能体不是 Yuan |
| `EVENT_ID_CONFLICT` | 同 eventId 不同内容 |
| `SHARD_CHAIN_BROKEN` | 分片哈希链损坏 |
| `CHECKPOINT_MISMATCH` | 钉住的检查点与包内不一致 |
| `E_PROVIDER_*` | provider 契约错误（IO / 非确定性 / 强度 / 溯源 / 限制 / 超时 / 崩溃） |
| `WORKBUDDY_USER_MEMORY_DENIED` | 试图导入用户级记忆或 `*_memory.md` |

> 待补：每个命令的完整 flag 列表（当前以 `help <command>` 输出为准，文档只列语义）。
