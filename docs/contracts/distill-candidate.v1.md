# Distill Candidate v1（`distill-candidate/v1`）

> 状态：3.9 M3 草案。规划依据 `docs/PLAN-3.9.md` §6。
> 黄金样本：`tests/fixtures/contracts/distill-candidate.samples.json`。
> 实现：`shared/distill-candidate.js`（经 `scripts/sync-core.js` 同步到 `lib/` 与 `lang/lib/`）。

## 1. 定义

Distill Candidate 是**从事件与证据产生的沉淀候选**。它不是事实来源，也不是知识层：

- 候选默认只读，不落盘；
- 批准后写入现有知识 Markdown（Quan 是 `knowledge.md`），走 ChangeSet 的
  源哈希检查、ID 选择与哈希链审计；
- 未启用知识层（`knowledge.md` 不存在）时只返回候选，**不自动创建知识层**；
- 不删除原始日志，不把候选内容反写成「曾发生过的原话」。

## 2. 字段骨架

```json
{
  "schema": "distill-candidate/v1",
  "kind": "decision | how-to | pitfall | reference | concept",
  "title": "...",
  "summary": "...",
  "sources": ["source-anchor/v1 ..."],
  "supports": ["T1", "T3"],
  "refutes": [],
  "files": ["repo-relative/path.js"],
  "validity": { "from": "2026-12-11", "to": null },
  "supersedes": [],
  "conflicts": [],
  "proposedStatus": "draft | active",
  "baseMemoryDigest": "sha256:..."
}
```

顶层字段是**封闭白名单**（13 个）。多一个字段就是有人在把候选当自由容器。

## 3. 规则

1. `sources` 每条都是 `source-anchor/v1`；没有合法来源的候选**只能**建议 `draft`
   （`ACTIVE_WITHOUT_SOURCE`）。
2. 建议 `active` 仍须满足现有知识层的 Updated、来源与审批要求：审批动作本身
   必须由用户显式批准 ChangeSet，候选不会自动晋升。
3. `validity.from` / `validity.to` 只用显式日期（`YYYY-MM-DD`）或 `null`，不猜 mtime；
   `from` 不得晚于 `to`。
4. `baseMemoryDigest` 是生成候选时的快照 `memoryDigest`（`sha256:<64 hex>`）。
   基线变化后旧候选的 ChangeSet 会被 `stale_base` 拒绝，不做局部修补。
5. 文本相似只能提示「可能重复」，不能单独触发活跃知识晋升；弱信号不产生
   `proposedStatus: "active"` 的候选。
6. 冲突候选并列展示，不自动合并。

## 4. 错误码

| 错误码 | 含义 |
|---|---|
| `NOT_OBJECT` | 候选不是对象 |
| `UNKNOWN_FIELD` | 顶层出现白名单之外的字段 |
| `SCHEMA_MISMATCH` | `schema` 不是 `distill-candidate/v1` |
| `UNKNOWN_KIND` | `kind` 不在五类集合内 |
| `UNKNOWN_STATUS` | `proposedStatus` 不是 `draft` / `active` |
| `MISSING_FIELD` | 缺少 `title` / `summary` / `baseMemoryDigest` 等必需字段 |
| `FIELD_TYPE` | 列表字段或 `validity` 类型不对 |
| `INVALID_DIGEST` | `baseMemoryDigest` 不是 `sha256:<64 hex>` |
| `INVALID_SOURCE` | `sources` 中有不满足 `source-anchor/v1` 的锚点 |
| `ACTIVE_WITHOUT_SOURCE` | 没有合法来源却建议 `active` |
| `INVALID_VALIDITY` | 日期格式错误或 `from` 晚于 `to` |
| `INVALID_FILE_PATH` | `files` 中出现绝对路径、反斜杠或 `..` |

## 5. 审批与回滚

- 预览：`distill --candidates`（只读，不写 `knowledge.md`、不写 digest 报告）。
- 提案：`distill --candidates --propose [--candidate <n>] [--out <file>]`，
  每个候选生成一个独立 ChangeSet（一个 change，`before` 是当前 `knowledge.md` 的
  完整正文，`after` 是追加 K 块后的正文）；只有 `knowledge.md` 已存在时才生成。
- 批准：沿用 `review --changeset <file> --apply --approve <change-id>`；
  基线变化（`knowledge.md` 被改过）会以 `stale_base` 拒绝应用。
- 回滚：`distill --rollback <changeset.json> [--out <reverse.json>]` 生成把
  `after` 还原为 `before` 的反向 ChangeSet；同样走 `review --changeset` 显式批准，
  不通过删除日志回滚。
