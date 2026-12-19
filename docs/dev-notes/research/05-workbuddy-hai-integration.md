# 05 · WorkBuddy 深度接入与 Hai 协作模型调研

> 日期：2026-12-19 ｜ 范围：WorkBuddy 扩展面与记忆机制（A）+ 从 WorkBuddy 走向 Hai 的协作模型（B）
> 方法：只读检查本机 `C:/Users/13401/.workbuddy-ai/` 与项目内 `.workbuddy-ai/`、`.workbuddy/`，并检索公开文档/文章。官方文档仅取到 Overview 与 Create-Task 两页；专家、技能、记忆细节主要来自 2026 年公开教程与本机文件互证，已分别标注。

## 0. 结论先行

1. **接入形态**：以「**Plugin 打包**（`.codebuddy-plugin/plugin.json` + `.mcp.json` + `SKILL.md` + 可选 `hooks/hooks.json`）」为唯一分发载体，内部是 **MCP server（读写）+ Skill（教模型何时调用）+ 可选 Hook（会话/工具事件自动记录）**。不要接管 `.workbuddy-ai/memory`，而是与之**并置、单向引用、可导出**。
2. **并发**：WorkBuddy 子智能体/专家团是同一工作区内的多进程/多会话写者，且没有面向第三方记忆文件的锁协议；ContextPocket 必须自己承担并发控制（现有 `intents.jsonl` + `withPocketLock` 可复用），并假设**外部随时会改文件**。
3. **Hai 最小闭环**：个人口袋 → 显式「提议」为 ChangeSet → 共享 hub 上的评审队列 → 审批（approve id）→ 合并 → 哈希链审计；权限只在 hub 边界生效，不侵入个人口袋。

---

## A. WorkBuddy 的扩展面与记忆机制

### A1. 扩展面清单

| 扩展点 | 事实 | 证据 |
|---|---|---|
| Agent 模式 | Ask / Plan / Craft，另有专家模式；多任务并行 | 官方 Overview（"多任务并行"）；腾讯云教程 2722703 |
| 专家 / 专家团 | 单专家=一个 Agent；专家团=多成员流水线，主任务挂子任务（5.13.2 修复记录明确称"专家团是多成员并行结构"） | 2722703；5.13.2 更新说明 2814437 |
| 技能 Skill | 目录内 `SKILL.md`，YAML frontmatter 含 `name`/`version`/`description`，正文为指令与脚本引用；分用户级/项目级/插件级 | `~/.workbuddy-ai/plugins/cache/codebuddy-plugins-official/agent-browser/1.3.0/SKILL.md`；2722703 |
| 插件 Plugin | `.codebuddy-plugin/plugin.json`（name/version/description/author/category/workbuddy 字段）；可带 `.mcp.json`、`hooks/hooks.json`、`SKILL.md`、`scripts/` | `.../agent-browser/1.3.0/.codebuddy-plugin/plugin.json`；`.../workbuddy-builtin/mcp-miora/*/.mcp.json` |
| 连接器 MCP | 插件内 `.mcp.json` 的 `mcpServers` 为 stdio 配置，支持 `${CODEBUDDY_PLUGIN_ROOT}`、`${CODEBUDDY_PLUGIN_DATA}` 变量；运行时工具清单落在 `mcp-tool-list.json`（library、cloudservice、tdrive、weixinpay、sheetagent 等） | `mcp-miora/.mcp.json`；`~/.workbuddy-ai/mcp-tool-list.json` |
| Hooks | `hooks/hooks.json` 支持 `PreToolUse`（带 matcher）、`UserPromptExpansion` 等事件，`type: "command"` 调用脚本，可配 `timeout`；另有 `modules` 注册 JS 模块 | `.../workbuddy-builtin/subscription-gate/5.12.5-*/hooks/hooks.json` |
| 插件市场 | `marketplaces/<name>/.codebuddy-plugin/marketplace.json` 列出插件 `name/description/version/source`；`installed_plugins.json` 记录 scope/installPath/version | `~/.workbuddy-ai/plugins/marketplaces/codebuddy-plugins-official/`；`installed_plugins.json` |
| 子智能体 / 团队 | 运行期存在 `teams/_auto_<id>/config.json`、`runtime.json`（members、`backendType: "in-process"`、prompt）、`inboxes/<agent>.json`；多个成员 `cwd` 指向同一项目 | `~/.workbuddy-ai/teams/_auto_63363377-.../`（本次调研任务自身即运行于此结构） |
| 自动化 | 一次性 + 周期（DAILY/HOURLY/WEEKLY/MONTHLY/YEARLY） | 2722703 |
| 沙箱 / 权限 | `settings.json` 顶层含 `sandbox{extraAllowWrite, orderedRules, networkDenyAllMigrated}`；`audit-log/YYYY-MM-DD.jsonl` 记录 `command-safety.sandbox-executed` 等决策 | `~/.workbuddy-ai/settings.json`；`~/.workbuddy-ai/audit-log/2026-12-16.jsonl` |

### A2. 记忆系统：实际是四类存储，不是单一"三层"

公开教程把 WorkBuddy 记忆概括为「云记忆 / 用户级记忆 / 工作区记忆」三层（CSDN 171667151；2722703 给出 `.workbuddy/memory/MEMORY.md` + 每日 `YYYY-MM-DD.md` 的追加式结构）。本机实测：

1. **云端记忆**：不可见本地文件；相关痕迹为 `space-history/conversations/*.json`、`~/.workbuddy-ai/workbuddy.db`、`projects/<slug>/*.jsonl` 会话转录。只能经产品检索，无扩展 API。
2. **用户级记忆**：`~/.workbuddy-ai/memory/<uid>_memory.md`，结构为 `# User Memory Profile` + `## Memory Block` + `RAW_JSON_START` JSON 块（当前 `memoryBlock` 为空，说明是产品可重写的策展文件，**不适合第三方直接写**）。另有 `user-<uid>-personal/` 下的 `IDENTITY.md`、`SOUL.md`、`USER.md`、`BOOTSTRAP.md`、`workspace-state.json`，是角色/用户画像模板。
3. **工作区 / 项目记忆**：两处并存——项目内 `.workbuddy-ai/memory/YYYY-MM-DD.md`（实测 2026-12-03 至 12-16 共 12 个文件，按日追加的工作日志）与 `.workbuddy/memory/YYYY-MM-DD.md`（早期日志，如 `2026-12-11.md` 记录发版与提交哈希）。样例为纯 Markdown 的 `# 日期` + `## 小节` + 列表，**无 frontmatter、无 ID、无来源锚点、无去重**。
4. **工作区快照 / 备份**：`~/.workbuddy-ai/workspace/sessions/<sid>/`（`modify_backup_v2`、`backup_settings.json`）与项目内 `.workbuddy/backup/<date>/`，属于文件回滚能力，不是语义记忆。

**边界判断**：WorkBuddy 记忆层是**会话日志 + 用户画像**，长于"记下发生过什么"，短于"可验证、可溯源、可合并的项目事实"——这正是 ContextPocket 的位置。建议 ContextPocket 把 `.workbuddy-ai/memory/*.md` 当作**可导入的原始素材源**（`import` 输入），而不是真相源；同时把自己的索引/摘要以 Skill 方式暴露给模型按需读取，避免与 WorkBuddy 自身记忆争夺"写入权"。若需要让 WorkBuddy 的日常日志自动流入口袋，用 Hook 在会话结束类事件触发 `sync --auto` 即可，写目标始终是 `ContextPocket/`。

### A3. 接入形态比较

| 形态 | 可行性 | 评价 |
|---|---|---|
| MCP server + Skill | 高：`.mcp.json` 的 stdio 模式与 ContextPocket 零依赖 Node CLI 完全匹配 | **必选**。Skill 负责路由（何时检索/何时提议），MCP 负责读写 |
| Hook 自动记录 | 中高：`hooks/hooks.json` 已有 `PreToolUse`、`UserPromptExpansion` 样例 | 可选增强：会话事件触发兜底记录/校验，不依赖模型自觉 |
| Plugin 打包 | 高：marketplace.json + plugin.json 即可上架或本地安装 | **推荐分发单元**，把上面三者装进一个包 |
| 直接接管 `.workbuddy-ai/memory` | 低 | 文件由产品重写（见 `_memory.md.bak`），无锁、无 schema，会破坏产品自身记忆 |

### A4. 并行子智能体带来的并发问题

- WorkBuddy 团队运行期 `teams/_auto_*/runtime.json` 显示多个 `in-process` 成员共享同一 `cwd`；专家团在主任务下挂并行子任务；同时用户可多任务并行、自动化定时触发。因此同一 `ContextPocket/` 会面临**多会话、多模型、非协调写者**。
- 现实风险：① 读-改-写丢失（两方同时基于旧快照写 `knowledge.md`）；② 索引/图缓存半写；③ 同一文件被 WorkBuddy 自身备份/回滚机制还原；④ 日志重复或乱序。
- ContextPocket 已有基础：`lib/intent.js` 的 `intents.jsonl` 意图账本（`files` 重叠检测、TTL、`conflicted` 状态）、`withPocketLock`/`lockedWrite`/`writeAtomic`、ChangeSet 的 `before` 全文哈希。**缺口**是意图只在单机单进程语义下有效，没有跨进程租约续期、写者身份（agent/session/model）字段与"过期意图回收"的对外契约。接入 WorkBuddy 时应在 MCP 层强制：写前 `openIntent`（带 sessionId/agentId/model），冲突即返回 `conflicted` 并列出对端意图，不静默覆盖。

---

## B. 从 WorkBuddy 走向 Hai 的协作模型

### B1. 第一版边界

- **共享**：策展后的项目事实（`knowledge.md`/`decisions.md`/`requirements.md` 的已审批块）、团队规则（红线、审批策略）、ChangeSet 评审与审批记录、审计账本（谁在何时以何身份提议/批准/合并）、共享 hub 的口袋清单与版本指针。
- **不共享（信任域隔离）**：原始会话日志、`state.md`/个人 `preferences.md`、用户级记忆与画像、凭据与 `.contextpocket/` 私有账本、未审批的候选/草稿。跨组织默认不共享；跨团队只读引用需显式确认（沿用 Yuan 的 `trustDomain` 与 `confirmed + explicit` 关系语义）。
- **权限**：角色至少 `owner`/`reviewer`/`contributor`/`reader`；敏感文件（红线、契约）仅 reviewer 可批准；保留期：审计账本与已合并 ChangeSet 按策略保留（默认 180 天），过期候选自动降级为 `stale` 而非删除。
- **冲突队列**：一条记录 = `{changeSetId, baseSnapshotId, author{agent,session,user}, targetFiles, intentId, status: proposed|in_review|changes_requested|approved|rejected|conflicted|merged|stale, reviewers[], decidedAt}`。冲突不自动合并，进入队列由人裁决；同文件重叠的 open intent 直接标 `conflicted`。

### B2. Hai 最小可用闭环

```
个人口袋(单写者) --distill/--propose--> ChangeSet 提议
      --> 共享 hub 评审队列 (diff + 来源锚点 + 置信/生命周期)
      --> reviewer 评审 (comment / request changes)
      --> approve <id> (带身份与时间)
      --> merge 到 hub 目标口袋 (仅追加/受控替换，写审计链)
      --> 审计: 提议/审批/合并三段哈希链，可导出
      --> 其他成员 pull 为只读 overlay，不反向污染个人口袋
```

- **与现有机制的衔接**：提议直接复用 `memory-changeset/1` 与 `distill-candidate` 的 `--propose`（`docs/ARCHITECTURE.md` 第 472-475 行：候选转 ChangeSet、`review --changeset <file> --apply --approve <id>`、哈希链账本）；并发声明复用 `intents.jsonl`；审批令牌沿用 `APPROVAL_REQUIRED` 语义；合并的冲突呈现复用 `merge-review.js` 侧车与 `merge-<date>.md` 人工复核清单；团队 handoff 复用现有 `handoff` 目录。Hai 只需新增三件事：**hub 清单（成员/角色/保留期）、评审队列状态机、身份与签名**，不新增 Markdown 之外的真相源。
- **不做什么**：不引入常驻服务与图数据库；不做自动合并冲突；不把云同步当作真相源；RBAC 在 hub 存储层强制，而不是写进 `hai/edition.json` 这种配置文件（`hai/README.md` 已声明"不要把 Hai 配置当作安全控制"）。

### B3. 2026 年同类产品参照

| 产品 | 做法 | 对 Hai 的启示 |
|---|---|---|
| Cursor Team Rules | 组织 Dashboard 统一配置，全团队自动同步，优先级 Team > Project；同时提供 Hooks | 规则"一处定义、只读下发"，变更走中心审批，而非各自改本地 |
| GitHub Copilot 组织自定义指令 | 组织 owner 配置，对 org 成员生效，但仅覆盖网页/云沙盒/Code review，本地客户端不支持 | 分发面有限，需明确"生效范围"字段，不能假设客户端一致 |
| Claude Code / AGENTS.md 生态 | 项目根 `CLAUDE.md`/`AGENTS.md` 纯 Markdown，随仓库共享；多工具并存时规则易打架（多篇 2026 文章指出需"一份规则多处指向"） | Markdown 唯一真相源路线正确；Hai 应成为多 Agent 共同指向的那一份，而不是又一份 |
| WorkBuddy 自身 | 用户级 memory + 工作区日日志，专家团/子智能体共享工作区，资料库有可见范围权限 | 共享记忆必须带"可见范围/信任域"，否则子智能体与团队会越权读到个人内容 |

## C. 风险与未决

1. WorkBuddy 官方文档只公开了少量页面，插件 Hook 事件全集、Skill 加载优先级需在真实环境中再验证（本次仅从本机 `hooks.json` 反推两个事件）。
2. `_memory.md` 由产品重写，第三方写入会被覆盖；若未来官方开放记忆 API，再评估双向同步。
3. Hai 的身份体系（用户 vs agent/session）需要先定；否则审计链无法区分"人批准"与"子智能体自动批准"。
