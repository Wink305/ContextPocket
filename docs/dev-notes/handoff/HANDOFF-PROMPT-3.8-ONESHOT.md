# 交接：3.8 收口（一段发，不设 3.8.1）

> 基线 2026-12-10。仓库 `C:/Users/13401/Desktop/项目/ContextPocket-git`，Windows + Git Bash。
> 详细论证见 `docs/dev-notes/handoff/DECISION-MEMO-3.8-CLOSEOUT.md`，落地记录见 `docs/DECISIONS-3.8.md` §16 / §17。

## 目标

3.8 **一次性发版**：收编线已做完，只差发版动作。版本号现在仍是 3.7，工作树未 commit / push / tag。

## 已完成，不要重做

- Quan：schema v4 / canonicalization v2、graph-store、Merkle、性能线（1k 三条门禁实测通过）。
- **receipt v2 已接进 `compileContract`**（2026-12-09）：`graph-receipt.js` 一个文件进
  `shared/manifest.json`；内嵌回执带 `v:2` / `graphRoot` / `leafCount` / `proofs`（≤8 条）；
  `prevReceiptHash` 恒为 `null`。
- Yuan A / B / C 全部落地；缓存栅栏、整数缓存重建、12↔48 映射三条有测试锁。
- Xi：`--as-of`、预算上报、零写盘、字节稳定、差分真值。
- `npm run verify-format` 已补进 `package.json`。
- **工作区图已切到 `workspace-graph/v5`**（2026-12-10）：
  - 规范层 = `node-graph/v4` 投影（`Event`/`Claim`/`Evidence`/`File` + `affects`/`supports`/`corrects`），
    进规范字节、参与 `graphRoot`；
  - 注记层 = `tag`/`pref`/`K` + `tagged`/`updated-in`/`x-ref`/`derived-from` + 6 组派生边，
    不进规范字节；每个节点/边带 `layer`。
  - `parsePocketAll` / `deriveLinks` / `qualifyNode` / `qualifyEdge` / `buildPreferenceNodes`
    已删除，有源码级测试锁。
  - 四个 id 消费者改成「问图」（别名表），legacy 与 v4 两种形态都认。
- **双跑改成「工作区图 vs 每口袋独立投影」**（`dualrun-workspace/v2`）：
  规范层 38 节点 / 14 边逐条相同，注记层 9 节点 / 16 边，派生边 9 条六组齐全，
  规范化失败 0，**待查 0**。层边界也计入待查。
- 门禁现状：`sync-core` 50 files / 109 copies、`sync-yuan-quan` 25、lint 278、
  `tests/run.js` 全绿、`tests/run.js lang` **46**、`lite/tests/run.js` 25/8/12/1。

## 剩余：只有发版动作

`ROADMAP` §6.6 的 Yuan 段已全部勾选。剩下两件事**不是门禁**，别当待办：

- 10k 热查询 p95：只记录，不承诺（ROADMAP 已写明）。
- Node 14 / 16 本地实跑：CI 的 `xi-lite` job 在跑，本地没有环境。

发版前按顺序：

1. 改版本号到 3.8.0（`package.json` / `lang/package.json` / `lite/package.json`）。
2. 重写 `CHANGELOG.md` 的 3.8 段：现在只有 3 条 v4 条目，缺 store / Merkle / receipt /
   Yuan A-C / Xi as-of / 工作区图 v5。
3. 跑下面全部门禁 + 发版门禁。
4. `node scripts/release.js`（默认 dry run），确认无异常再实际发。

## 必跑门禁

```text
node scripts/sync-core.js
node scripts/sync-yuan-quan.js
npm run lint
node tests/run.js
node tests/run.js lang
node lite/tests/run.js
npm run verify-format
node scripts/dualrun-workspace.js --strict   # 待查不为 0 就退 1
npm pack --dry-run --loglevel=notice         # 主包 111 / 583.3 kB，lang 100 / 487.9 kB
```

发版前另跑：`test-memory-quality`、`evaluate-memory`、`smoke`、`smoke-live`。

## 硬约束

- 不 commit / push / tag；不改门禁数字；估算不冒充实测。
- 改 `shared/manifest.json` 后跑两个 sync；改主包白名单文件后同步 `lite/tests/metrics.js`。
- **Xi 文件数 / 体积 / 模块数不许上漂**；体积容差 `max(2.0 kB, 1%)` 不动，只准随定版上调基线并写原因。
- 不新增 MCP 工具名；Xi 保持 11 命令 / 11 工具。
- `lite/tests/compat.js` 是整图逐字锁（`deepStrictEqual(liteGraph, mainGraph)`），改派生层会立刻打到它。
- 改门禁测试后必须注入偏差验证它仍会红，否则等于把门禁改松。

## 已知坑

- 工作区图必须走 `createSnapshot(pocketDir).nodeGraph`（带 Evidence 节点）；裸 `buildNodeGraph` 少 22 个节点，而且是静默的。
- 回执的证明 id 必须先按 `id` 或 `legacyId` 映射（`T4` → `event:T4`），否则会静默变成 exclusion 证明。
- 体积口径：metrics 读 `npm notice package size`，不是 `npm pack --json` 的 `size`（差 19 kB 量级）。
- 写 `.ctxpack.md` 要落在口袋**外面**，口袋里的每个 Markdown 都算记忆，写进去会让摘要变、回执立刻 stale。
- 注记层不可证明：`graphRoot` 只覆盖规范层。别为了「看起来完整」把 tag/pref/K 塞进规范字节。
