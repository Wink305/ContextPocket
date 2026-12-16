# 交接任务：ContextPocket 3.9 —— M5 收口

> 用途：把本文件整段交给接手 3.9 M5 的 AI。它应先用 §0 只做核对并汇报，等我确认后才动手。
> 基线时间：2026-12-16 21:15。文中任何数字引用前必须复跑，估算不许当实测。
> 规划依据：`docs/PLAN-3.9.md`（施工版）§10 M5 / §11 P0 / §12 回滚与停止条件 / §13 完成定义；上一轮交接：`HANDOFF-PROMPT-3.9-M2.md`。
> 决策记录：`docs/dev-notes/handoff/DECISION-MEMO-3.9-KICKOFF.md`（仍有效的决策以此为准）。
> 当前基线：`develop` 本地 HEAD `7e5c724`（M4 已提交，**尚未 push**；`origin/develop` 仍在 `30bba8d`，领先 1 个提交）。工作树还有未提交的 3.9.5 版本与文档同步改动（26 个文件），且 `docs/dev-notes/handoff/HANDOFF-PROMPT-3.9-M2.md` 未跟踪。

你是接手 ContextPocket 3.9 的工程负责人。M0–M4 已实现，这一轮做 **M5：真实验证与收口**。

## 0. 你这一轮只做这一件事

只读核对，不改任何文件、不 commit、不 push，回复我 6 条：

1. **工作树与远端状态**：`git status --short`、`git log --oneline -5`、`git rev-list --count origin/develop..HEAD`。确认本地 `develop` 在 `7e5c724`、领先 `origin/develop` 1 个提交；确认工作树里是 3.9.5 版本与文档同步改动（26 个文件，未提交）以及未跟踪的 `HANDOFF-PROMPT-3.9-M2.md`。
2. **版本一致性**：三份 `package.json` 是否都是 `3.9.5`；`SKILL.md` ×3、`shared/version.js` + `lib/version.js` + `lang/lib/version.js` + `lite/lib/version.js` 的 `FALLBACK_VERSION`、`edition.json` ×3、三份 README、`docs/COMPATIBILITY.md` / `FAQ.md` / `MIGRATION.md`、`CHANGELOG.md` 的 `## [3.9.5] - 2026-12-16` 是否同值（`tests/unit.js` 逐处锁）；`hai/package.json` 应仍是 `3.8`（planned，未发放）。
3. **全套门禁的真实输出**：命令见 §5。3.9.5 同步改动之后还没复跑过（上一轮在跑门禁前被打断），**必须重新跑**；失败项原样贴出来，不许概括成「基本通过」。
4. **M4 遗产核对**：
   - `lang/lib/relation-source.js`（288 行）、`relation-ledger.js`（522 行）、`workspace-relations.js`（478 行）、`workspace-retrieval.js`（612 行）存在；
   - `node tests/run.js contracts` 应 4/4；`node tests/run.js workspace-relations` 应 8/8；`node tests/run.js workspace-retrieval` 应 6/6；
   - 主套件应为 57 套件 / 824 条，Xi 套件应为 9 套件 / 95 条（以复跑为准）；
   - `node lang/bin/context-pocket-yuan.js workspace --help` 应含 `relations` 与 `query` 段；三入口 `version --json` 都应报 `3.9.5`；
   - `workspace` 命令面仍是 12 命令 / 48 工具（`tests/capability.js`、`tests/lang.js`）。
5. **你认为 M5 还差什么**，以及 §4 里列的剩余项是否准确、有没有漏掉 P0 或完成定义条目。
6. **你打算怎么开 M5 的第一件事**（一句话），以及需要我拍板的事（见 §9）。

**Gate 1（必须先回答，不许自己替我决定）**：M5 第一件事走哪条？

- **A**：先收口 3.9.5 —— 复跑全部门禁，提交 3.9.5 版本同步，推送 `develop`，再开 M5；
- **B**：先做 M5 真实验证（脱敏真实项目对照 + 基准 + 回滚说明），版本同步留到收口时一起提交；
- **C**：先补 M2 遗留的大图压测（`CP_RETRIEVAL_LARGE=1`，100k 节点 / 1M 边）与 M4 单口袋逐字差分复跑，再谈 M5。

**没有得到我的明确答复前，不写代码、不提交、不推送。**

## 1. 先读这些（按顺序，读完再动）

- `docs/PLAN-3.9.md` §10 M5、§11 P0、§12 回滚与停止条件、§13 完成定义。
- `docs/contracts/relation.v1.md` §7–§8（`knowledge/relations.md` 固定块、`relation-ledger/v1`、稳定端点、Pin Policy、生命周期）与 `docs/contracts/workspace-retrieval.v1.md`。
- `docs/ARCHITECTURE.md` §9.3（M4 模块与口径）以及文末的 Yuan 独有模块清单（22 个）。
- `lang/lib/relation-source.js`、`relation-ledger.js`、`workspace-relations.js`、`workspace-retrieval.js`；`tests/workspace-relations.js`、`tests/workspace-retrieval.js`。
- `docs/dev-notes/handoff/DECISION-MEMO-3.9-KICKOFF.md` 与 `HANDOFF-PROMPT-3.9-M2.md`（交接格式与已踩的坑）。
- 代码与文档冲突时，**以代码常量和测试为准**，然后停下来报告，不要按文档猜实现。

## 2. 仓库与环境

- 根目录：`C:\Users\13401\Desktop\项目\ContextPocket-git`；四个面：Quan = 仓库根、Xi = `lite/`、Yuan = `lang/`、Hai = `hai/`（本轮仍不动）。
- Bash 可用（Git Bash），但 `wc -c < "$f"` 这类组合在某些路径下会解析失败，统计字节改用 `fs.statSync().size`。Git Bash 的 `/tmp` 与 Node 看到的路径不一致，临时脚本写进 `os.tmpdir()` 再用绝对路径引用。
- **禁止** `git reset`、`git checkout -- .`、`git stash`、`git clean`。行尾幻影 M 用 `git add --renormalize .` 清，不要用 reset。
- `shared/` 是共享核真相源：改 `shared/` 后跑 `node scripts/sync-core.js --write`；改 `lib/help.js` / `bin/context-pocket.js` 后跑 `node scripts/sync-yuan-quan.js --write`。`lang/lib/help.js` 是 Yuan 自己的帮助单源，`quan-help.js` 是 `lib/help.js` 的镜像。
- `.workbuddy-ai/memory/` 是工作记忆目录，不删。
- 未提交不等于未完成。不要靠 `git status` 的 M/?? 判断新旧；M0–M4 的产出都在历史 commit 里。

## 3. 已经完成，不要重开

### 3.1 M0–M3 —— 已收口，3.9.4

已推送在 `develop`（`30bba8d` 及以前）：契约四份（`source-anchor.v1` / `context-capsule.v1` / `relation.v1` / `graph-retrieval.v1`）+ `distill-candidate.v1`；Xi 快路径（M1）；Query IR 八查询、`graph-retrieval/v1` 方案 A、Capsule（M2）；沉淀候选与文件关系（M3）。

### 3.2 M4（Yuan 全功能接入与 Relation Ledger）—— 已实现，本地提交 `7e5c724`，待 push

- **契约**：`docs/contracts/relation.v1.md` §7–§8 与 `docs/contracts/workspace-retrieval.v1.md`；黄金样本 `tests/fixtures/contracts/workspace-retrieval.samples.json` 由 `tests/contracts.js` 校验。
- **关系源 `lang/lib/relation-source.js`**：`knowledge/relations.md` 固定 `## REL-<n>` 块 + 唯一 json 围栏；只读命令绝不创建 `knowledge/`，唯一创建点是 `writeRelationSource`（显式批准写入）；`supersedes` 保留旧块并置 `retracted`。
- **派生账本 `lang/lib/relation-ledger.js`**：`.contextpocket/relation-ledger.json` 可删可重建；稳定端点 `ws_<16hex>` / `pkt_<16hex>` + `trustDomain`；Pin Policy 由类型推导（`existence` / `declaration` / `snapshot`，`content` 留待 3.10）；端点缺失 / 快照漂移 / 声明锚点漂移只报 `stale`；**禁止 `stale → confirmed` 自动转换**；删关系源告警 `RELATION_SOURCE_MISSING`。
- **关系服务 `lang/lib/workspace-relations.js`**：`list / ledger / verify / add / confirm / retract / rebind`；写入默认预览，`--apply` 缺 `--approve` 报 `APPROVAL_REQUIRED`；`rebind` 只对 `stale` 生效并写 `supersedes` 新块、旧块 `retracted`。
- **工作区检索 `lang/lib/workspace-retrieval.js`**：`workspace-retrieval/v1` 身份绑定（各口袋 `graphRoot + sourceSnapshotHash + graph-retrieval/v1`、`annotationDigest`、`ledgerVersion`）；逐口袋直接调用 Quan `runNamedQuery`，`perPocket` 载荷与 Quan 同名查询逐字一致；未限定口袋的歧义节点报 `AMBIGUOUS_NODE` 并带候选；只沿 `confirmed + explicit` 扇出，弱 / 失效只标注；分口袋预算、总 `omissions`（含 `scope:'workspace'`）与 `gaps`；`tests-for-claim` / `orphans` / `path` 保持单口袋（`UNSUPPORTED_QUERY`）。
- **稳定 ID**：`lang/lib/workspace.js` 的 `init` / `add` 分配并固化 `workspaceId` / `pockets[].id`，旧清单确定性派生；`lang/lib/diagnostics.js` 的 `verify --deep` 报告重复 name / path / id。
- **入口**：CLI `workspace relations ...`、`workspace query <named-query>`；MCP `context_pocket_workspace` 的 `action: "relations" | "query"`；**不新增命令名 / 工具名**（Yuan 仍 12 命令 / 48 工具）。帮助在 `lang/lib/help.js`。
- **测试**：`tests/workspace-relations.js`（8 例）、`tests/workspace-retrieval.js`（6 例），已进 `tests/run.js`。
- **文档**：`docs/ARCHITECTURE.md` §9.3（Yuan 独有模块 18 → 22）、`docs/PLAN-3.9.md`（M4 已实现 + 落点）、`docs/ROADMAP.md`。

### 3.3 版本与文档 —— 3.9.5 同步改动已在工作树，未提交

26 个文件已改好但**未跑门禁、未提交**：三份 `package.json`、三份 `edition.json`、`shared/version.js`（已 `sync-core --write` 到 `lib/version.js` 与 `lang/lib/version.js`）+ `lite/lib/version.js`、三份 `SKILL.md`、三份 README（含 M4 说明）、`docs/COMPATIBILITY.md` / `FAQ.md` / `MIGRATION.md`、`CHANGELOG.md` 新增 `## [3.9.5] - 2026-12-16` 并更新头部、`docs/PLAN-3.9.md` 状态行、`docs/ROADMAP.md`、`tests/shared.js` / `tests/lang.js` / `lite/tests/core.js` 的版本字面量。三入口 `version --json` 已核对均报 `3.9.5`。

## 4. M5 还差什么

按 PLAN §10 M5 与 §13 完成定义，三块：

1. **脱敏真实项目对照**：至少一个真实脱敏项目完成验证（§13 第 10 条），记录实测结果；未满足的任务效果项如实保留，不许用合成夹具冒充真实任务提升（§12 停止条件）。
2. **完整门禁、文档、迁移与回滚说明**：三版本各自门禁全绿；§12 的回滚路径逐条可验证（Xi 快路径退回、Capsule 关闭、删 `assets/graph/retrieval/`、删 Relation Ledger 缓存、未批准 Candidate 不落盘）；文档明确哪些数字是硬门禁、哪些只是实验目标（§13 第 9 条）。
3. **只发布实测结论，保留未达标项**；收口后走 3.9 定版（当前 3.9 尚未 tag，最近 tag 仍是 `ContextPocket-3.8`；Release 需明确批准）。

已知遗留 / 缺口（不是猜测，是之前明确留下的）：

- **M2 大图压测未跑**：100k 节点 / 1M 边，`CP_RETRIEVAL_LARGE=1`。
- **M4 的 `perPocket` 逐字差分只在合成夹具上跑过**，真实项目对照时可顺带复跑。
- `tests-for-claim` / `orphans` / `path` 仍单口袋（3.9 设计如此，不是 bug）。
- 3.9.5 同步改动尚未提交推送；`docs/dev-notes/handoff/HANDOFF-PROMPT-3.9-M2.md` 未跟踪。

## 5. 门禁命令（每次汇报都要贴真实输出摘要）

```bash
cd "C:/Users/13401/Desktop/项目/ContextPocket-git"

npm run lint                    # 语法检查
node tests/run.js               # 主套件（含 contracts / workspace-relations / workspace-retrieval / lang / capability / mcp）
node lite/tests/run.js          # Xi 全套
npm run verify-eol              # 行尾契约
npm run verify-format           # 金样本与格式
node scripts/sync-core.js       # 共享核一致性（--write 才写）
node scripts/sync-yuan-quan.js  # Yuan/Quan 镜像一致性
npm pack --dry-run              # 发布包内容（只读）
```

2026-12-16 21:10 实测基线（**3.9.4 版本线、M4 刚完成时**；3.9.5 同步改动后必须复跑）：以上全部通过；主套件 57 套件 / 824 条，Xi 9 套件 / 95 条；lint 315 个 js 文件；行尾 428 个文本文件；主包 117 文件 / 671.3 kB（本轮只改 `lang/`，主包基线预期不变），Xi 164.7 kB；命令面 Xi 11 / 11、Quan 37 / 37、Yuan 12 / 48；`sync-core` 54 files / 117 copies，`sync-yuan-quan` 25 files。`lite/tests/metrics.js` 有 1% 容差，基线只能因功能真的变化而上调，不许放宽容差。

## 6. 踩过的坑（别重踩）

- **契约里的嵌套围栏**：`docs/contracts/relation.v1.md` §7 的示例外层用 4 个反引号包裹含 ```` ```json ```` 的块，否则 Markdown 提前闭合。
- **`lang/lib/help.js` 是 Yuan 自己的帮助单源**：改它不会影响 `quan-help.js`；改 `lib/help.js` 才会触发 `sync-yuan-quan.js`。
- **命令面锁**：`tests/lang.js` 锁 `help workspace` 文本包含 `Usage: context-pocket-yuan workspace <action>`，并与 `tests/capability.js` / `tests/fixtures/capability/capability.json` 一起锁 12 命令 / 48 工具；不要新增命令名 / 工具名。
- **`tests/contracts.js` 的 `validateWorkspaceRetrieval` 是顶层字段白名单**：给 `workspace-retrieval/v1` 结果加字段要同步改契约文档、样本与校验器。
- **`perPocket` 不要重写**：必须保留 Quan `runNamedQuery` 的原始业务载荷，只附加 `pocket / trustDomain`；改检索逻辑要重跑 `tests/workspace-retrieval.js` 的逐字差分。
- **只读命令不创建 `knowledge/`**：`readRelationSource` 不 `mkdir`，唯一创建点是 `writeRelationSource`。
- **`stale` 不能自动回 `confirmed`**：`evaluateEntry` 保留上一账本 `stale`；`confirm` 报 `STALE_REQUIRES_REBIND`，只有 `rebind` 写 `supersedes` 新块。
- **稳定 ID 只在写清单时固化**：`workspace init/add` 才分配 `ws_` / `pkt_`；旧清单靠 `derivedStableId` 确定性派生。
- **版本抄本共 7 处由 `tests/unit.js` 锁**：`package.json`（真值）、`SKILL.md`、`FALLBACK_VERSION`、CHANGELOG 定版标题、COMPATIBILITY / FAQ / MIGRATION；另有 `edition.json` ×3、三份 README、`tests/shared.js` / `tests/lang.js` / `lite/tests/core.js` 的版本字面量。改 `shared/version.js` 后要 `node scripts/sync-core.js --write`（`lib/` 与 `lang/lib/` 两份副本），`lite/lib/version.js` 手动改。
- **`npm pack --dry-run` 的 `files` 白名单**只收 `docs/` 下指定文件；新增文档默认不进包。

## 7. 红线（违反即停）

- 未经明确批准不 commit / push / tag / Release。当前：`7e5c724` 已在本地、未推送；3.9.5 同步改动未提交。
- `hai/` 不动。
- 零运行时依赖；不新增 MCP 工具名 / CLI 命令名（Xi 11 / 11、Quan 37 / 37、Yuan 12 / 48）。
- `shared/` 为共享核真相源，改它必跑同步脚本；不要手改 `lib/` 或 `lang/lib/` 里被同步的文件。
- 禁止 `git reset`、`git checkout -- .`、`git stash`、`git clean`。
- 显式关系只写 `knowledge/relations.md`（真相源），账本可删重建；禁止自动重绑、禁止 `stale → confirmed` 自动转换、弱关系不进证据推理。
- 只发布实测结论；只在合成夹具上宣称真实任务提升是停止条件；未达标项如实保留；不通过删日志回滚。
- 预算必须在执行前确定；不用墙钟时间决定返回哪些事实。

## 8. 每次汇报的固定格式

1. **这一轮做了什么**（一句话）
2. **验证**（贴门禁真实输出摘要，失败项原样列）
3. **偏离计划的地方 + 理由**
4. **待你拍板的事**
5. **下一步**

## 9. 需要我拍板的事（先问，不要猜）

1. **Gate 1**：M5 第一件事走 A / B / C 哪条（见 §0）。
2. **3.9.5 同步改动**：现在提交并推送 `develop`，还是与 M5 一起收口？`HANDOFF-PROMPT-3.9-M2.md` 是否补交（同目录其余交接单均已跟踪）。
3. **真实脱敏项目**：选哪个项目 / 目录、脱敏范围是什么；是提供材料还是由接手方按规则挑一个本地项目。
4. **大图压测**：M2 遗留的 100k / 1M（`CP_RETRIEVAL_LARGE=1`）在 M5 补，还是单列一个基准任务？
5. **3.9 定版**：M5 收口后是否按 `scripts/release.js` / release 流程打 tag + GitHub Release（当前 3.9 未 tag，最近 tag 仍是 `ContextPocket-3.8`）？
6. **单口袋边界**：跨口袋 `tests-for-claim` / `orphans` / `path` 是否保持单口袋（当前设计），还是要在 3.9 内改？
