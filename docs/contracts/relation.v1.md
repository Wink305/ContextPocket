# Relation Source / Ledger v1（`relation-source/v1` · `relation-ledger/v1`）

> 状态：3.9 M4（M0 草案 → M3 最低依据 → M4 关系源 / 账本 / Pin Policy）。
> 规划依据 `docs/PLAN-3.9.md` §7、§8.2–§8.5。
> 黄金样本：`tests/fixtures/contracts/relation.samples.json`。

## 1. 真相源与派生账本必须分开

| 对象 | 位置 | 是否真相源 | 可删 |
|---|---|---|---|
| `relation-source/v1` | Markdown（`knowledge/relations.md` 与口袋内显式关系） | **是** | 否 |
| `relation-ledger/v1` | `.contextpocket/relation-ledger.json` | 否 | **可删，重建** |

账本只做投影与生命周期视图。删掉账本不得丢失任何关系——关系只存在于 Markdown。
反过来，账本里出现 Markdown 里没有的关系，就是缺陷，不是特性。

## 2. 关系类型与 `basis` 必须分离

类型回答「是什么关系」，`basis` 回答「凭什么这么说」。两者不可互相替代：

| 关系类型 | 含义 |
|---|---|
| `documents` | A 记录/说明 B |
| `tests` | A 是 B 的测试。**声明不等于通过**，通过与否是另一个字段 |
| `configures` | A 配置 B |
| `generated-from` | A 由 B 生成 |
| `depends-on` | A 依赖 B |
| `affects` | A 影响 B |
| `owns` | A 拥有 B |

| `basis` | 最低依据 | 强度 |
|---|---|---|
| `explicit` | 用户确认 / 已批准 ChangeSet | 可用于证据推理 |
| `structural` | 路径、导入、配置等确定性事实 | 可用于证据推理，需标注来源 |
| `lexical` | 同标签、同文件名等候选信号 | **不得**用于证据推理 |
| `semantic` | 相似度、文本重合 | **不得**用于证据推理，**不得**自动成为事实 |

硬规则：`lexical` / `semantic` 只能产生候选（`proposed`），永远不能直接变成 `confirmed`。
「相似度、文本重合、目录相邻都不能自动成为事实或自动重绑」（`HANDOFF-PROMPT-3.9.md` §7）。

## 3. 生命周期

| 状态 | 含义 | 允许的迁移 |
|---|---|---|
| `proposed` | 候选，等审批 | → `confirmed` / 撤销 |
| `confirmed` | 已确认 | → `stale` / `retracted` |
| `stale` | 端点失效 | → `confirmed`（**显式重绑后**）/ `retracted` |
| `retracted` | 已撤回 | 终态 |

`stale` **禁止**自动重绑：端点消失后不得「寻找最相似的新节点并自动接上」。
重绑必须是显式动作，带审批与记录（`docs/PLAN-3.9.md` §8.4 Pin Policy）。

## 4. 稳定端点

关系两端用**稳定端点**标识，不是 T 编号、不是路径字符串：

- 单口袋内：稳定事件身份（`eventId`）或内容哈希；
- 跨口袋：`pocket` + 稳定身份，`pocket` 用注册名；
- 路径变化不改变端点身份；内容变化才改变。

## 5. 字段骨架

```json
{
  "schema": "relation-source/v1",
  "from": { "pocket": "api", "kind": "event", "id": "evt_..." },
  "to":   { "pocket": "web", "kind": "file",  "id": "file:src/a.js" },
  "type": "depends-on",
  "basis": "structural",
  "status": "confirmed",
  "evidence": [ { "anchor": {} } ],
  "approvedBy": "changeset:...",
  "validFrom": "2026-12-01",
  "supersedes": null
}
```

账本条目额外带 `ledgerVersion`、`sourceDigest`（它所投影的那份 Markdown 的哈希）
与 `derivedAt`。三者任一变化，账本整体重建，不做局部修补。

## 6. 最低依据（3.9 M3 口径）

| 关系 | 含义 | 最低依据 |
|---|---|---|
| `documents` | 文档描述文件或模块 | 显式文档声明或明确路径绑定 |
| `tests` | 测试针对实现或结论 | 显式 Attachment / 测试声明；**不等于通过** |
| `configures` | 配置影响模块 | 显式声明或确定性配置引用 |
| `generated-from` | 产物来自源文件 | 构建声明或显式映射 |
| `depends-on` | 文件级依赖 | 可确定的静态引用或显式声明 |
| `affects` | 事件 / 结论影响文件 | 沿用图内显式依据 |
| `owns` | 模块负责某类规则或记忆 | 人工 / ADR 显式声明（只接受 `explicit`） |

- 只有 `explicit` / `structural` 可以成为 `confirmed`；`lexical` / `semantic`
  永远只能是 `proposed`（`BASIS_TOO_WEAK`）。
- `owns` 的 `basis` 低于 `explicit` 时拒绝（`BASIS_BELOW_MINIMUM`）。
- 路径共现、同名、同标签、BM25 或向量相似只能形成候选，不能直接成为上表的确认关系。
- `tests` 关系不表示测试通过；`generated-from` 不表示产物当前最新；`depends-on`
  不自动推出业务因果。
- `evidenceStrength`、`pinPolicy`、`confirmedBy` 属于投影 / 账本视图（M4），
  不写进 `relation-source/v1` 的 10 字段白名单；它们由关系类型与 `basis` 推导，
  不由关系类型自动升级。

### 6.1 Quan 单口袋派生（3.9 M3）

实现：`shared/file-relations.js`（`validateRelation` / `deriveFileRelations`），
CLI 与 MCP 共用同一份派生（`graph relations` / `context_pocket_graph` 的
`action: "relations"`）。当前自动派生的关系：

| 来源 | 关系 | basis | status |
|---|---|---|---|
| T-block Action 里列出的文件 | `affects`（event → file） | `structural` | `confirmed` |
| T-block `### Attachments` 的 `test:<path>` 声明 + 同轮 Action 文件 | `tests`（file → file） | `structural` | `confirmed` |
| 已知文件里的相对 `require` / `import` 静态引用 | `depends-on`（file → file） | `structural` | `confirmed` |
| 测试文件与实现文件同名（路径形状） | `tests`（file → file） | `lexical` | `proposed` |

`documents` / `configures` / `generated-from` / `owns` 先由契约校验接受；
显式关系源与跨口袋账本在 M4 接入，不在 M3 伪造派生规则。

## 7. Workspace 显式关系源（`knowledge/relations.md`，3.9 M4）

真相源是工作区根下可选的 `knowledge/relations.md`。**只有用户显式建立第一条关系时才创建**；
文件不存在时旧行为完全不变，读取方不得顺手创建。

固定块结构（每块一条 `relation-source/v1` 文档，块标题是关系 ID）：

````markdown
# Relations · relation-source/v1

## REL-1
```json
{
  "schema": "relation-source/v1",
  "from": { "pocket": "api", "kind": "event", "id": "event:T1" },
  "to": { "pocket": "web", "kind": "file", "id": "file:src/a.js" },
  "type": "depends-on",
  "basis": "explicit",
  "status": "confirmed",
  "evidence": [],
  "approvedBy": "user:cli",
  "validFrom": "2026-12-16",
  "supersedes": null
}
```
````

- 块标题只接受 `## REL-<n>`；块体必须是唯一一个 `json` 代码围栏，内容是单条
  `relation-source/v1` 对象（10 字段白名单，见 §5）。
- 解析结果按 `<n>` 数值升序，同一份源文件必须渲染出同一字节（2 空格缩进、LF、末尾换行）。
- `supersedes` 指向被取代的块 ID（`REL-<n>`）。被取代的旧块不删除，`status` 改为
  `retracted`，历史永久保留。
- 源文件里的 `status` 是**人工审批状态**；端点漂移由账本派生为 `stale`，不自动回写源文件。
- 删除关系源等于删除全部显式关系事实：如果 `.contextpocket/relation-ledger.json` 还在，
  读取时必须给出 `RELATION_SOURCE_MISSING` 警告，不得拿旧账本冒充当前关系。
- 修改一条已存在关系的 `type` / `pinPolicy` 解释，必须新增块并用 `supersedes` 取代旧块，
  禁止原地改解释。

## 8. 稳定端点与派生账本（`relation-ledger/v1`，3.9 M4）

`.contextpocket/relation-ledger.json` 是可删除、可重建的查询投影；删除它不删除任何关系。
账本顶层：

```json
{
  "schema": "relation-ledger/v1",
  "workspace": "ws_<16hex>",
  "ledgerVersion": "sha256:<64hex>",
  "sourceDigest": "sha256:<64hex> | missing",
  "derivedAt": "2026-12-16T00:00:00.000Z",
  "annotationDigest": "sha256:<64hex>",
  "entries": [],
  "warnings": []
}
```

- `ledgerVersion` = 对 `entries`（去掉 `derivedAt`）做规范 JSON 的 sha256；任一关系或状态变化都变。
- `sourceDigest` = `knowledge/relations.md` 的字节 sha256；文件不存在为 `missing`。
- 每条 `entry`：`id`、`relation`（10 字段原文）、`stableEndpoints`、`pinPolicy`、`evidenceStrength`、
  `confirmedBy`、`status`、`sourceStatus`、`staleReason`、`relationDigest`、`baseline`、`current`。
- 稳定端点（关系两端在账本里的视图，不是源文档字段）：

```json
{
  "workspace": "ws_<16hex>",
  "pocket": "pkt_<16hex>",
  "nodeId": "event:T1",
  "legacyId": "T1",
  "contentHash": "sha256:<64hex> | null",
  "trustDomain": "td:<pocket-id>"
}
```

- `workspace` / `pocket` 稳定 ID 在 `workspace init` / `workspace add` 时分配并写入清单；
  路径只是可修改属性，移动目录不改 ID。旧清单缺 ID 时按清单名与口袋名确定性派生并在下一次写清单时固化。
- 同一目录被注册成两个身份（重复 path / 重复 ID）必须报告冲突，不静默合并。
- `legacyId` 只用于展示，不作为跨口袋身份。

### 8.1 Pin Policy 映射（关系定义的一部分）

| Pin Policy | 适用类型 | 端点变化后的行为 |
|---|---|---|
| `content` | `same-claim`、`supersedes-across`、`refutes-across`（跨口袋断言类型，留待后续版本（3.9.7 未启用）；7 类型中未启用） | 内容哈希变化即 `stale` |
| `existence` | `documents`、`depends-on`、`owns` | 端点删除或身份消失才 `stale`；普通内容编辑不失效 |
| `declaration` | `tests`、`configures`、`generated-from` | 声明 / 绑定证据变化才 `stale`（校验 `evidence` 锚点哈希） |
| `snapshot` | `affects` | 快照变化后 `stale`，保留历史，不冒充当前关系 |

- `pinPolicy` 由关系类型推导，不写进 10 字段源文档；要改解释必须 `supersedes` 新版本。
- `evidenceStrength`：`explicit` / `structural` → `strong`，`lexical` / `semantic` → `weak`，不随类型自动升级。
- `confirmedBy`：`approvedBy` 非空取 `approvedBy`；`structural` 取 `system:structural`；弱依据为 `null`。

### 8.2 生命周期判定

```text
source status proposed  → ledger proposed（弱依据永远停在 proposed）
source status retracted → ledger retracted（终态，永久保留）
source status stale     → ledger stale（必须显式 rebind 产生新确认记录）
source status confirmed → 校验端点与 Pin Policy：
    端点缺失 → stale（ENDPOINT_MISSING）
    账本已有 stale 记录且 relationDigest 未变 → 保持 stale（禁止自动回 confirmed）
    content / snapshot → 与账本 baseline 端点哈希比较，变化即 stale（CONTENT_CHANGED / SNAPSHOT_CHANGED）
    declaration → evidence 锚点 sourceHash 与当前源哈希不符 → stale（DECLARATION_CHANGED）
    否则 confirmed
```

- 账本删除重建时，`confirmed` 关系以当前端点哈希建立新 baseline；持久化的失效判定仍以源文件
  `status: "stale"` 或显式 `rebind` 为准。
- 禁止 `stale → confirmed` 的无证据自动转换：重新确认必须基于当前端点产生新的关系块
  （`supersedes` 指向旧块，旧块转 `retracted`）。
- 写入（`add` / `confirm` / `retract` / `rebind`）默认只出预览，必须同时给出 `--apply` 与
  `--approve` 才落盘；`ledger --apply` 只写派生缓存，不改关系源。
