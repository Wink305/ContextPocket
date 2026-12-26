# 口袋格式 v2

这份规范是**描述性的**：它把 ContextPocket 3.x/4.0 家族实际使用的口袋格式写清楚，让第三方能独立读写同一份口袋。它不引入新字段，也不宣布一个需要别人申请的标准。

参考实现：`lib/parser.js`（主包）与 `lite/lib/parser.js`（逐字同源）。一致性校验器：`node scripts/verify-format.js [--dir <pocketDir>]`（刻意不 require 项目自身的 parser，避免"用实现验证实现"）。

## 1. 三个版本互不相干

| 名字 | 写在哪 | 例 | 含义 |
|---|---|---|---|
| 包版本 | `package.json` 的 `version` | `4.0-v1` | CLI / MCP 软件版本（展示为 `4.0-quan-v1` 等） |
| 数据格式版本 | 口袋 `readme.md` 的 `format:` | `v2` | 本规范描述的格式 |
| SKILL 排版版本 | `SKILL.md` frontmatter 的 `format:` | `v1` | 那份文档的排版约定 |

## 2. 载体

```mermaid
flowchart TB
  subgraph P["ContextPocket/ — 唯一真相源（Markdown）"]
    LOG["log.md<br/>T-block 轮次"]
    CORE["state.md · requirements.md · decisions.md"]
    PREF["preferences.md · absolute.md · code-map.md"]
    META["index.md · readme.md · config.md · policy.md"]
  end
  subgraph D["派生层 — 可删可重建"]
    IDX["assets/search-index.json"]
    GRAPH["关联图缓存 node-graph/v5"]
    FRAME["上下文帧 / 契约 / 证明包"]
  end
  subgraph R[".contextpocket/ — 运行时账本"]
    LEDGER["merge · frames · review · revocations · leases · checkpoints"]
  end
  P --> D
  D --> R
```

口袋是项目本地 `ContextPocket/` 下的**纯 UTF-8 Markdown**：无数据库、无二进制索引。

| 文件 | 角色 |
|---|---|
| `log.md` | 事件日志，**只追加** |
| `log-archive.md` | 同格式的只读归档 |
| `state.md` / `requirements.md` / `decisions.md` / `preferences.md` / `absolute.md` / `code-map.md` | 派生视图与人工约束 |
| `index.md` / `readme.md` / `config.md` | 入口与配置 |
| `handoff.md` | 可随时重生成的接手卡片，**不是真值** |
| `knowledge.md`（quan）/ `knowledge/K-*.md`（yuan） | 可选知识层，缺省时完全不存在 |
| `policy.md` | 可选声明式规则，只有 `policy --init` 才创建 |

删掉任何派生视图都可从 Markdown 源重建；工具**不得**自动创建知识层。

## 3. T 编号硬规则

1. 从 `T1` 开始，正整数，**永久递增**；不重用、不补号。
2. 块**只追加**：新块只能追加到 `log.md` 末尾，已有块正文逐字不改。
3. 冲突可见、不静默覆盖：两个写者各自算出同一个 `T<n>` 并合并后，文件里会有两个同名块；`verify` 报 ERROR，`repair` 把撞号块及其后所有块整体后移一位，**只改标题编号**，并列出仍引用旧号的位置交给读者判断。修复前逐文件备份，修复后 `verify` 不比修复前差才提交，否则整体回滚。
4. 更正走 `## T<n>-fix · <gist> · [correction]`：编号指向被更正的轮次，**不参与发号与连续性检查**；旧轮次保留为历史。

## 4. 词法

```text
SESSION 行   ^--- SESSION: (\d{4}-\d{2}-\d{2}) ---$
T-block 标题 ^##\s+T(\d+)\s*·\s*<one-line gist>(?:\s*·\s*<tags>)?\s*$
WHEN 行      ^--- WHEN: <payload> ---$        （紧跟标题下一行，v2 可选）
fix 标题     ^##\s+T(\d+)-fix\s*·\s*<gist>(?:\s*·\s*<tags>)?\s*$
小节标题     ^### (Author|User|Action|Commits|Decisions & Constraints|Pitfalls|Preferences|Conflicts|Attachments|Uncertain)$
```

要点：

- 分隔符是中间点 `·`（U+00B7），不是冒号或竖线。
- 标签用方括号、空格分隔（`[arch] [storage]`）；`<...>` 形态的占位值不得成为真实节点。
- `### Author` 只在 `log append --author` 给了名字时出现；工具不得凭空发明署名。
- `### Uncertain` 里的 ❓ 条目是"待用户确认"，接手方必须先确认再动手。

### WHEN 的五种形状

| 形状 | 例 |
|---|---|
| 日期 + 时刻 | `2026-12-26 11:30` |
| 时间区间 | `2026-12-26 11:30 → 2026-12-26 12:05` |
| 日期区间 | `2026-12-26 → 2026-12-28` |
| 仅日期 | `2026-12-26 (day)` |
| 用户原话 | `stated: 上周五晚上` |

- `stated:` 逐字保留，**绝不换算成日期**；`log amend <T> --when` 只肯把粗粒度换成细粒度，不覆盖已记下的时刻。
- WHEN **不带时区字段**：时刻按记录方本地时间理解，跨时区合并只按文本比较，不做 UTC 换算。这是刻意保持的 v2 语义；只有跨时区合并成为真实痛点才考虑 format v3。

## 5. Session 重建

SESSION 行只在**日期变化时**插入，同一天只写一条。每个 T-block / fix 块的 session 等于它前面**最近一条** SESSION 行的日期。`log-archive.md` 的 SESSION 行随它下面那批块一起搬走，并保证 `log.md` 幸存块前面仍有一条同日分隔线。找不到前置 SESSION 行时 session 为 `null`，**不得猜测**。

## 6. CP-EVENT 与 Attachments（仍属 v2）

新写入的块可以在块头后保留独立结构行：

```text
--- CP-EVENT: evt_<32位十六进制> | parent: evt_<32位十六进制> | at: 2026-12-26T11:30:00+08:00 ---
```

- `T<n>` 只负责显示顺序；`eventId` 是稳定身份。
- `CP-EVENT` 不替换 T-block，不要求给旧事件补写。
- amend / archive / repair / merge 必须保留原行；repair 只重排显示 T 号。
- 无显式行的旧事件使用确定性 legacy 派生 ID，不能把两个独立同内容旧事件误认为同一事件。

`### Attachments` 可显式声明项目绑定：

```text
test:tests/cache.test.js
workflow:.github/workflows/ci.yml
symbol:src/cache.js#refreshCache
commit:<sha>
```

`test:` / `workflow:` 只表示**声明关联**，不表示已通过；只有显式验证结果才能生成强 `verifies`。

## 7. policy.md（可选）

由一段人读说明加一个机器可读块组成：

```text
<!-- contextpocket-policy/v1
{ "schema": "project-policy/v1", "rules": [ { "id": "rule:no-runtime-deps", ... } ] }
-->
```

- 块内是 JSON 数据，不是代码；工具不 eval、不 `new Function`、不执行任何命令。
- 只能使用固定算子集合：`file-exists` / `file-absent` / `json-path-absent` / `json-path-equals` / `claim-present` / `claim-absent` / `edge-absent` / `changed-files-none`；未列出的算子一律 `unknown`。
- 求值结果只有 `satisfied` / `violated` / `unknown`；证据不足是 `unknown`，不是"通过"。
- 它会被纳入口袋根目录 Markdown 的哈希范围，改动它会让旧 `.ctxpack.md` 回执失效——这是期望行为。

## 8. 关联图与来源

图在读取时从 Markdown 现场派生（`lib/links.js`；Lite 零缓存，完整包可选 `assets/graph.jsonl` 缓存，过期或损坏自动重建）。

- 节点：turn / file / decision / requirement / tag / correction / knowledge（K）。
- 边：`modifies` / `mentions` / `references` / `decided-in` / `supersedes` / `last-changed` / `tagged` / `opened-in` / `completed-in` / `implements`；知识层另有 `derived-from`（强）、`covers`（强）、`supersedes`（强）、`contradicts`（弱）、`duplicate-of`（弱）。
- **每条边必须带** `source`（来源文件名）、`tId`（来源 T 编号）、`evidence`（强 / 弱）。弱证据 `mentions` 只是"提到过"，不算改动，也不能作为交接依据。
- `supersedes` 把旧记录的 `validTo` 关闭在替代发生的 T 上；旧节点保留为历史，但 `activeAt(record, asOf)` 会排除它，所以 `--as-of <T>` 能切出"当时有效的事实"。
- 边过滤幽灵节点（指向不存在的 T 号），输出按 `(type, from, to)` 稳定排序，保证可复现。

## 9. 知识层（K）

K 记录是持久节点，不是派生视图；可以被删掉，但工具绝不自动删除、合并或晋升。

```text
# Knowledge · K2

## K1 · 并发刷新会误判重放
- Topic: auth/token-refresh
- Kind: pitfall
- Status: active
- Confidence: confirmed
- Sources: T3, ADR-1, file:src/auth.js
- Tags: auth, concurrency
- Updated: 2026-11-25

### Summary
...
```

| 字段 | 取值 |
|---|---|
| `Kind` | `concept` / `decision` / `how-to` / `pitfall` / `reference` |
| `Status` | `draft` / `active` / `stale` / `superseded` / `archived` |
| `Confidence` | `confirmed` / `inferred` / `disputed`（`disputed` 不是状态） |
| 可选 | `Supersedes` / `SupersededBy` / `Conflicts`（逗号分隔 K id） |
| 小节 | `Summary` / `Facts` / `Decisions` / `How-to` / `Pitfalls` / `Open questions` / `Related` / `Conflicts`（空小节不写） |

- **无 Sources 只能 draft**；`active` 还必须有合法 `Updated: YYYY-MM-DD`。时间只来自显式 `Updated` 或来源 WHEN，绝不使用文件 mtime。
- `Sources` 指回 T / ADR / R / file / tag / pref；工作区必须限定到口袋，写成 `pocket:Tn` / `pocket:ADR-n` / `pocket:file:...` 等。
- Yuan 的 `knowledge/K-0001.md` 用 `# K-0001 · <title>` 作标题；`knowledge/index.md` 只是索引表，真相源仍是每篇笔记。

缓存版本不是数据格式：legacy links 缓存为 `graph/4`，断言投影为 `node-graph/v5`（分段存储 `graph-store/v1`），工作区索引 v2、工作区图 `workspace-graph/v6`；这些派生缓存都可删除重建，不影响 `format: v2` 的判定。

## 10. 派生视图的约束

```mermaid
flowchart LR
  M["Markdown 真相源"] --> PARSE["解析 T-block / WHEN / CP-EVENT"]
  PARSE --> IDX["检索索引 BM25"]
  PARSE --> G["关联图 node-graph/v5"]
  PARSE --> F["上下文帧 cir/v1 · context-frame/v1"]
  IDX --> OUT["pack / preflight / search / why"]
  G --> OUT
  F --> OUT
  OUT --> RULE["约束：只读派生 · 可删可重建 · 不回写真相源"]
```

`handoff.md` 头部必须保留 `# Handoff · T<n> · <date>`（stale 检查靠它）与 `> generated-at: T<n>`。读侧在 `generated-at` 落后于 `log.md` 最新 T 时，必须拒绝交出"可据此开工"的段落，除非调用方显式 `--force`。每节有硬上限，截断必须如实写出省略了多少、去哪里看，不得静默丢弃。

## 11. 兼容性

- 新实现能读旧数据（v1 没有 WHEN 行，旧解析器忽略标题与第一个 `###` 之间的行）。
- 旧实现可能不识别新字段，但多余的行会被当作散行丢掉，**不会破坏已有块**。
- 引入破坏性字段必须抬 `format` 版本并提供 `migrate` 路径。

## 12. 一致性校验

```bash
node scripts/verify-format.js                    # 跑仓库自带金样本
node scripts/verify-format.js --dir <pocketDir>  # 校验任意口袋
```

校验器只用 Node 内置模块，逐条校验第 3、4、5 节规则；任一失败即打印 FAIL 并以非 0 退出。第三方实现可拿同一份金样本（`tests/fixtures/format-conformance/log.md` 与 `expected.json`）对齐解析结果。

## 13. 一个完整块的样子

```text
--- SESSION: 2026-12-26 ---

## T7 · 把刷新令牌改为一次性轮换 · [auth] [token]
--- WHEN: 2026-12-26 11:30 ---
--- CP-EVENT: evt_3127478c2bbf658e11151ebe2b7a0e36 | at: 2026-12-26T11:30:00+08:00 ---

### Author
- wink

### User
- 加 refresh token 轮换，旧令牌立刻作废

### Action
- edit src/token.js — 轮换并延长有效期

### Decisions & Constraints
- 不引入 Redis，轮换状态放内存 + 分片日志

### Attachments
test:tests/token.test.js
symbol:src/token.js#refreshToken

### Uncertain
- ❓ 是否需要跨进程共享轮换状态
```

> 待补：多语言内容（RTL、组合字符）在 `normalizeText` 下的规范化细节示例。
