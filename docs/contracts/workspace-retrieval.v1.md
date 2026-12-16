# Workspace Retrieval v1（`workspace-retrieval/v1`）

> 状态：3.9 M4 实现口径。规划依据 `docs/PLAN-3.9.md` §8.1、§8.6。
> 黄金样本：`tests/fixtures/contracts/workspace-retrieval.samples.json`。
> 实现：`lang/lib/workspace-retrieval.js`；CLI `workspace query`；MCP
> `context_pocket_workspace` 的 `action: "query"`（不新增工具名）。

## 1. 定位

`workspace-retrieval/v1` 是 Yuan 的工作区路由结果：先定位目标口袋与快照，再在**每个命中口袋**
调用 Quan 的 Query IR 命名查询执行器，最后按稳定工作区节点键确定性合并。它不是新的事实源，
也不另写一套查询执行器。

```text
workspace-retrieval/v1 定位目标口袋与快照
  → 每个相关口袋调用 Quan Precision Graph Retrieval / 全量参考路径
  → 仅沿已确认的显式跨口袋关系扩展（弱候选单独标注，不扩展）
  → 二次验证目标端点、Pin Policy 与来源
  → 按口袋分组、确定性合并并报告 perPocket 成本 / 缺口
```

## 2. 身份绑定

```json
{
  "schema": "workspace-retrieval/v1",
  "id": "sha256:<64hex>",
  "pockets": [
    {
      "name": "api",
      "id": "pkt_<16hex>",
      "graphRoot": "sha256:<64hex>",
      "sourceSnapshotHash": "sha256:<64hex>",
      "retrieval": "graph-retrieval/v1"
    }
  ],
  "annotationDigest": "sha256:<64hex>",
  "ledgerVersion": "sha256:<64hex>"
}
```

- `pockets` 按口袋名码点序排序，每项绑定该口袋的 `graphRoot`、`sourceSnapshotHash`
  （`memory-snapshot` 的 `memoryDigest`）与 `graph-retrieval/v1` 版本。
- `annotationDigest` 覆盖工作区注记层（`knowledge/` 签名等），只用于检测注记缓存变化，
  **不因此把注记升级成可证明断言**。
- `ledgerVersion` 来自 `relation-ledger/v1` 的 `ledgerVersion`（对账本 `entries` 的规范
  JSON 做 sha256；关系源缺失时为空 entries 的版本，`sourceDigest` 另记为 `missing`）。
- `id` = 对上面身份对象做规范 JSON 的 sha256。任一口袋或关系账本变化，`id` 必变；
  不混用旧路由和新本地结果。
- 路由只保存稳定节点键 → 口袋 → 本地 locator 的映射，不把全部口袋节点复制进一个全局索引；
  只有路由命中的口袋才加载本地图与 locator。

## 3. 结果骨架

```json
{
  "schema": "workspace-retrieval/v1",
  "ok": true,
  "action": "deps-of",
  "query": "deps-of",
  "workspace": "ws_<16hex>",
  "retrieval": { "schema": "workspace-retrieval/v1", "id": "sha256:<64hex>", "pockets": [], "annotationDigest": "sha256:<64hex>", "ledgerVersion": "sha256:<64hex>" },
  "pockets": ["api"],
  "nodes": [
    { "id": "event:T1", "type": "Event", "label": "T1", "pocket": "api", "trustDomain": "td:pkt_...", "workspaceNodeKey": "api:event:T1" }
  ],
  "edges": [],
  "perPocket": [
    {
      "pocket": "api",
      "trustDomain": "td:pkt_...",
      "ok": true,
      "nodes": [],
      "edges": [],
      "plan": {},
      "stats": {},
      "omissions": [],
      "complete": true,
      "truncated": false,
      "reason": null
    }
  ],
  "crossPocket": { "expanded": [], "skippedWeak": [], "skippedInactive": [] },
  "complete": true,
  "truncated": false,
  "reason": null,
  "omissions": [],
  "gaps": [],
  "budget": { "maxNodes": 5000, "maxEdges": 20000, "maxDepth": 3, "limit": 100 }
}
```

## 4. 规则

1. **单口袋语义一致**：每个 `perPocket[i]` 的 `nodes` / `edges` / `plan` / `stats` /
   `complete` / `truncated` / `omissions` 与该口袋直接跑 Quan 同名命名查询的结果逐字一致；
   Yuan 只在顶层与条目上增加 `workspace` / `pocket` / `trustDomain` / `perPocket` /
   `crossPocket`，不删除 Quan 的来源、审计、安全门禁或遗漏字段。
2. **路由与歧义**：节点参数可写 `pocket:event:T1`、`pocket:T1` 或 `pocket:file:src/a.js`；
   未限定口袋的别名命中多个口袋时返回 `AMBIGUOUS_NODE` 与候选口袋列表，必须由用户消歧，
   不得按项目名相似度或注册顺序自动选择。
3. **跨口袋命名查询**：工作区可用 `deps-of`、`evidence-for`、`claims-by-file`、`conflicts`、
   `active-at`；`tests-for-claim`、`orphans`、`path` 保持单口袋，工作区请求返回
   `UNSUPPORTED_QUERY`，直到跨口袋语义明确。
4. **显式关系扇出**：只沿账本里 `status: "confirmed"`、`basis: "explicit"` 且 Pin Policy
   判定为当前的跨口袋关系扩展；`proposed` / 弱依据关系只进 `crossPocket.skippedWeak`，
   `stale` / `retracted` 只进 `crossPocket.skippedInactive`，都不得进入证据推理或扩展。
   显式跨口袋边存在不代表证据强度跨域传播。
5. **分口袋预算与缺口**：预算在执行前确定并逐口袋应用；任一口袋的截断都进入该口袋的
   `perPocket[i].omissions` 与总 `omissions`（带 `pocket` 标签）。工作区级合并截断以
   `scope: "workspace"` 记入总 `omissions`。`gaps` 列出不可用口袋与路由缺口；存在
   `gaps` 时 `complete` 为 `false`（不假装结果完整）。
6. **确定性合并**：节点按 `workspaceNodeKey`（`pocket + ":" + localId`）码点序排序，
   边按 `from` / `to` / `type` 码点序排序；同一快照、同一查询、同一预算产生相同字节。
7. **结果标签**：每个顶层节点与边都带 `pocket` 与 `trustDomain`（`td:<pocket-stable-id>`），
   每条结果都带来源口袋，不把跨口袋结果混成无来源的全局断言。
