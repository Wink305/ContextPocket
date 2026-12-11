# 决策 memo：ContextPocket 3.8 收口

> 答复 `HANDOFF-PROMPT-3.8-CLOSEOUT.md`。基线时间 2026-12-09，Node 22.23.4 / npm 10.9.9。
> **本文件不含任何代码改动**；所有数字都是本轮复跑实测，估算处已标注。
> 格式按交接文档 §10：决策 memo → 任务清单 → 一句话建议。

> **2026-12-09 20:54 决策修订（维护者）**：走**一段发**，统一叫 3.8，**不设 3.8.1**。
> 下文 §1 / §3 / §6 里出现的「3.8.1」一律读作「3.8 的收编线，发版前必须完成」；
> `ROADMAP` §4.2 不需要例外条款，3.9 仍依赖 3.8 全部验收。
> 已落地的部分见 `docs/DECISIONS-3.8.md` §16（receipt v2 已接主线，三条 Yuan 项已勾）。

---

## 0. 复跑核对：先修正交接文档里的四处

### 0.1 门禁实测（2026-12-09 19:20–20:20）

| 门禁 | 本轮实测 | 与交接文档 §5.1 基准 |
|---|---|---|
| `node scripts/sync-core.js`（校验模式，未写盘） | ok，49 files / 107 copies，零漂移 | 一致 |
| `node scripts/sync-yuan-quan.js`（校验模式） | ok，25 synchronized files | 一致 |
| `npm run lint` | ok，275 个 js | 一致 |
| `node tests/run.js` | **ALL TESTS PASS**（本轮未逐条计数；上次记录 702 条 / 42 块） | 一致 |
| `node tests/run.js lang` | 41 passed · 0 failed | 一致 |
| `node lite/tests/run.js` | core 25 / zero-write 8 / compat 12 / metrics 1，全绿 | 一致 |
| `npm pack --dry-run`（notice 口径，主包） | **109 文件 / 571.0 kB** | 基线 569.1，+1.9 kB（容差 5.69，绿） |
| `npm pack --dry-run`（notice 口径，`lang/`） | **99 文件 / 478.5 kB** | 与 `DECISIONS-3.8` §15 的 478,517 B 吻合 |
| `npm run test-memory-quality` | 2 passed | — |
| `npm run evaluate-memory` | 1 passed | — |
| `npm run smoke` | ALL PASS | — |
| `npm run smoke-live` | 6 passed | — |
| `npm run verify-format` | **脚本不存在**（直接跑 `node scripts/verify-format.js` 是 ALL FORMAT CHECKS PASS） | 文档与 `package.json` 不一致 |

结论：**交接文档 §5.1 的基线数字全部成立**，三条包版本号仍是 3.7，工作树未 commit / push / tag。

### 0.2 四处需要更正的事实

**① `receipt v2` 只需要 1 个文件进 manifest，不是 4 个。**
交接文档 §6.2 说要加 `graph-primitives.js` / `graph-store.js` / `merkle.js` / `graph-receipt.js`。
实测 `shared/manifest.json` 里前三个**已经在**，`targetsByFile` 也已经是 `["lib","lang/lib"]`（`shared/manifest.json:157-172`）。
只缺 `graph-receipt.js`。同一处过时描述还留在 `shared/graph-receipt.js:26-30` 的文件头注释里，接线时要一并改掉。

**② §5.2 E 组那两条不是「疑似完成」，是确实完成，而且不止两条。**
- `tests/lang.js:375-399`：把缓存 `version` 改回整数 `3`，重建后必须回到 `workspace-graph/v4`，且节点集合不变 → 覆盖「旧整数缓存被识别并重建」。
- `tests/lang.js:249-296`：12 命令 / 48 工具，并且真的拉起 MCP 拿 `tools/list` 与预期工具集 `deepStrictEqual` → 对称性是被锁住的，不存在「未决定的不对称项」。
- 交接文档没列但同样已锁：`tests/lang.js:1736` 把全部源文件 mtime 钉死后改内容（size/mtime 不变），断言 `inspectWorkspaceGraph` 报 stale、只重建变更口袋、增量与全量逐字节一致 → 覆盖「内容变而 size/mtime 不变时缓存失效并重建正确」。

**③ `npm run verify-format` 不存在。** `scripts/verify-format.js` 在，跑起来全过，但 `package.json` 没有这个 script。交接文档 §6.4 把它列为发布门禁，照做会直接报 `Missing script`。

**④ 体积口径陷阱。** `lite/tests/metrics.js` 解析的是 `npm notice package size`（压缩后 tarball），不是 `npm pack --dry-run --json` 的 `size` 字段。同一棵树：notice 571.0 kB，JSON 557.6 kB。混用会得出「体积掉了 11 kB」的假结论。

### 0.3 一处被低估的风险：收编卡的不是消费者，是 11 个类型没有落点

`shared/graph-primitives.js:66-77` 的 v4 词汇表是：

- `NODE_TYPES`：Event / Claim / Evidence / File / Contract / Constraint / Decision / Commit / Test / Workflow / Symbol / Hypothesis / Impact / Rule
- `EDGE_TYPES`：affects / depends-on / supports / refutes / verifies / violates / supersedes / corrects / implements / assumed-in / declared / hypothetical / predicts

而 `lang/lib/workspace-graph.js` 现在产出、且 v4 里**没有任何对应物**的：

| 现状 | 数量 | v4 落点 |
|---|---|---|
| `K` 节点（知识库） | 1 类 | 无 |
| `derived-from` / `covers` / `contradicts` / `duplicate-of` | 4 条边类型 | 无 |
| `duplicate-adr` / `duplicate-req` / `duplicate-pref` / `shared-file` / `same-tag` / `temporal-near` | 6 条边类型 | 无 |
| `tag` / `pref` 节点 | 2 类 | 已决定：不建节点（§4.2 决策 1、2） |

`DECISIONS-3.8` §4.2 批准的四个 schema 决策只覆盖了 tag / pref / 日期 / `span`+`basis`，**从没覆盖这 11 个类型**。
双跑报告（`WORKSPACE-GRAPH-DUALRUN.md`）测的是 2 个口袋的 log / ADR / req / pref，没有知识库，也没测那 6 组派生边。

因此 §6.6 的「派生边四组在 v3 词汇上的新定义各有测试」**不是缺测试，是缺决策**；
`same-tag` / `temporal-near` 两组按已批准的「tag 不建节点」必然消失，除非改写去读 `provenance.tags`——而 `provenance` 是 `value` 字段，不可索引。

这是我认为收编不能塞进 3.8 的首要理由，也是 §3 里那个「第 5 个 schema 决策」的来源。

---

## 1. 决策 6.1：3.8 怎么切

### 决定

**最小可发，但 `receipt v2` 必须留在 3.8 里。只把 Yuan 收编整条推到 3.8.1。**

### 理由

1. `ROADMAP` §4.3 的 3.8 格子里，实际欠账只有两处：Quan 的 `receipt v2`、Yuan 的「收编工作区图」。
   两个都推，3.8 与自己的矩阵差两格；只推收编，3.8 只差一格。**切割线越少，事后解释成本越低。**
2. 两处成本差一个数量级：receipt v2 是「1 个文件进 manifest + 一次 `upgradeReceipt` 调用 + 基线上调」，
   收编是「11 个类型定落点 + 4 个消费者迁移 + 双跑在 v4/v2 上逐条重测」。
3. 收编只动 Yuan，不碰 Quan / Xi 的门禁（`context-contract.js` 与 `graph-receipt.js` 都不在 `lite/lib`）。
   推后不制造「发了个坏东西」的风险，只制造文档债，而文档债可以一次写完。
4. 3.9 的 Yuan 部分（跨口袋命名查询）本来就要等收编，所以推后**不会**让 3.9 更晚——只是把 3.9 的起点从 3.8 挪到 3.8.1。

### 代价与放弃的保证

- 3.8 的 Yuan 工作区图仍说 legacy 词汇（`T`/`ADR`/`R`/`pref`/`K`、`intra`/`cross`），`context --schema` 会照实报告。
  **不承诺**「3.8 后工作区图与单口袋图同词汇」。
- 3.8 发布时 `§6.6` 仍有 4 项未勾：遍历收敛锁、双跑 v4/v2 报告、`workspace-graph` 不再调 `parsePocketAll`/`deriveLinks`、`GRAPH-SCHEMAS.md`。
  必须在 `ROADMAP` §4.2 写明：**3.8.1 = 3.8 的验收补丁（收编线），3.9 依赖 3.8.1 全部验收**，否则「前一个版本门禁全过才启动下一个」这条规则会被绕过而不自知。
- 必须处理命名碰撞：工作区缓存现在声明 `workspace-graph/v4`，但词汇是 legacy。
  建议 3.8.1 切换时把字符串改成 **`workspace-graph/v5`**，让「v4」永远只指 `node-graph/v4`。缓存是派生数据，换串只会触发重建，不需要迁移。

### 验证判据

```text
node scripts/sync-core.js                 # ok, 49 files / 107 copies
node scripts/sync-yuan-quan.js            # ok, 25 files
npm run lint                              # ok, 275
node tests/run.js                         # ALL TESTS PASS
node tests/run.js lang                    # 41 passed
node lite/tests/run.js                    # 25 / 8 / 12 / 1，全绿
```
外加：`grep -c "\[ \]" docs/ROADMAP.md` 的 §6.6 段落里只剩 4 项，且每项都指向 3.8.1。

### 回滚

纯文档决策，回滚 = 把 3.8.1 的段落删掉、恢复「3.8 = 全部验收」。不涉及代码与缓存。

### go / no-go 清单

| 项 | 判定 |
|---|---|
| v4 schema + canonicalization v2 | go（已落地，测试锁在） |
| graph-store / merkle / 性能线（1k 三条门禁） | go（实测通过） |
| Xi：`--as-of`、预算上报、字节稳定、差分真值 | go |
| Yuan：A / B1 / B2 / B3 / C1 / C2 | go |
| engines.node 分版本 + CI `xi-lite` job | go（已落地） |
| CLI ↔ MCP 行为级测试锁（`tests/mcp.js`） | go |
| **receipt v2 接 `compileContract`** | **go，本轮补（见 §2）** |
| §6.6 三条可勾项（整数缓存重建 / 缓存栅栏 / 12↔48） | **go，本轮只改文档** |
| Yuan 收编线（4 项）+ 遍历收敛锁 + `GRAPH-SCHEMAS.md` | **no-go → 3.8.1** |
| 10k 热查询 p95 | 只记录，不作门禁（维持 ROADMAP 原判） |
| Node 14 / 16 实跑 | 不阻塞 3.8；CI 已跑，本地未验，如实写进 release notes |

---

## 2. 决策 6.2：receipt v2 接不接 `compileContract`

### 决定

**接，且排在 3.8 发版之前。**

### 理由

- 它是 3.8 矩阵里 Quan 那一格明写的交付物（`ROADMAP` §4.3），不接就是发一个与自己矩阵不符的版本。
- 成本是收编的 1/10，且完全可控：`context-contract.js` 的 `targetsByFile` 只有 `["lib","lang/lib"]`，
  **`lite/lib` 下根本没有这个文件**，所以 Xi 的文件数 / 体积 / 模块数三项基线一个字都不用动。
- 兼容性已核实是加法：`parseCtxpack` 只校验 `receipt.schema === 'contextpocket-receipt/v1'` 与块标记，
  `verifyCtxpack` 只读 `bodySha256` / `memoryDigest` / `git.head` / `scope`，未知字段既不认也不拒。
  3.6 / 3.7 写出的 `.ctxpack.md` 继续有效。

### 代价与放弃的保证

- **`.ctxpack.md` 字节会变**，且不再与 3.7 逐字节相同。核实过：`tests/context-contract.js` 只锁「同输入两次相同」，
  没有 golden 字节锁，所以不会红；但任何把 `.ctxpack.md` 存进版本库的外部使用者会看到 diff。
- **主包基线必须上调**：`graph-receipt.js` 15,237 字节源码，压缩后估 4 kB 量级（**估算，未实测**）。
  571.0 + 4 ≈ 575.0，会越过 569.1 的 5.69 kB 容差 → 必须连 `package files` 109 → 110 一起改，并在 `lite/tests/metrics.js` 的注释里写原因。
  这是该文件既有的惯例（基线随定版更新、容差不动），不是放宽门禁。
- `prevReceiptHash` **固定 `null`**：现在没有回执账本，不造一个假链。要写进 `docs/GRAPH-VERIFICATION.md`：
  「回执链字段存在但未启用，启用需要一份回执账本（3.10 的 audit 更合适）」。
- `proofs[]` 必须有上限：建议 8 条，取 `hardIncluded` 的 `eventId` 去重后按码点序取前 8。
  不设上限会让 `.ctxpack.md` 随硬约束数量线性膨胀。

### 验证判据

```text
node scripts/sync-core.js                 # 期望 50 files / 109 copies
node scripts/sync-yuan-quan.js            # 期望 25 files（graph-receipt 不在 yuan-quan 映射内，数字不变）
npm run lint                              # ok, 276（+1 个新副本）
node tests/run.js                         # ALL TESTS PASS
node tests/run.js lang                    # 41 passed
node lite/tests/run.js                    # 四项不变（Xi 不受影响）
npm pack --dry-run --loglevel=notice      # 110 files，体积落在新基线 ±1%
```

新增测试（2 条，属「补测试类」，可申请直接做）：
1. `pack --contract` 产出的 `.ctxpack.md` 里回执带 `v: 2` / `graphRoot` / `leafCount` / `proofs`，且 `verifyCtxpack` 仍返回 `valid: true`；
2. 同一快照连跑两次，`.ctxpack.md` 字节完全相同（追加字段不能破坏确定性）。

另需人工确认一次：拿一份 3.7 时期写出的 v1 `.ctxpack.md`，在接线后的树上 `contract verify` 仍返回 `valid: true`。

### 回滚

三处可逆改动：`shared/context-contract.js` 去掉 `upgradeReceipt` 调用、`shared/manifest.json` 去掉 `graph-receipt.js` 一行、`metrics.js` 基线回退。
回执格式从未被改写（`RECEIPT_SCHEMA` 仍是 `/v1`），回滚不产生数据迁移，也不需要让用户重新生成 `.ctxpack.md`。

---

## 3. 决策 6.3：收编切不切

### 决定

**不切，推到 3.8.1。切之前先补第 5 个 schema 决策（注记层）。**

### 理由

1. §0.3：11 个类型在 v4 里没有落点，而这是**决策缺失**，不是实现缺失。没有决策就写不了映射表，没有映射表就写不了 `GRAPH-SCHEMAS.md`，没有它 §6.6 那条永远勾不上。
2. 双跑报告是 v3/v1 口径，且**没有双跑脚本**（`scripts/` 下只有 bench-graph / bench-workspace / release / sync-* / verify-format；12-07 那次是手工临时口袋）。
   「逐条对齐」意味着要先把双跑做成可重跑的脚本，这本身是一件独立工作。
3. 四个消费者（`seedIdsFromSearch` / `seedIdsFromStatus` / `knowledgeSourceNodeId` / `resolveAsOfDate`）仍在 `lang/lib/workspace-graph.js:929-970`、`:397` 硬编码旧 id 形态；`knowledgeSourceNodeId` 甚至在 `links-core.js:50` 有第二份实现。改它们不是替换字符串，是改 id 语义。

### 建议的第 5 个决策（3.8.1 开工第一件事，需你拍板）

**工作区图分两层，规范层进 v4，注记层留在 Yuan：**

| 层 | 内容 | 是否进规范字节 | 是否参与 `graphRoot` |
|---|---|---|---|
| 规范层 | Event / Claim / Evidence / File + `affects` / `supports` / `supersedes` / `corrects` … | 是 | 是 |
| 注记层 | `tag` / `pref` / `K` 节点；6 组派生边；4 条知识边 | 否 | 否 |

这样做的三个好处：
- 四个已批准决策（tag/pref 只是注记）在这里才真正自洽——注记不进规范图，就不需要为它造 v4 类型；
- `same-tag` / `temporal-near` 消失的问题变成「注记层内部的事」，可以改读 `provenance.tags`，不需要 v4 新增边类型；
- `GRAPH-SCHEMAS.md` 才有得写：规范层每条映射有测试，注记层每条「**不**产生该类节点/边」有测试——正好对上 §6.6「两个暂不映射项各有『不产生该类节点』的测试」。

代价：工作区缓存里会有两种身份（规范层有根、注记层没有）。要接受「工作区图的 `graphRoot` 只覆盖规范层」，
并在 `GRAPH-VERIFICATION.md` 写清「注记层不可证明」——这比假装它能证明要诚实。

### 切换顺序（沿用 `DECISIONS-3.8` §4.3，只补第 0 步）

0. 拍板注记层（本 memo §3）→ 1. 出映射表 → 2. 迁四个消费者 → 3. 把双跑做成脚本 → 4. 在 v4/v2 上逐条对齐、差异 0、报告里「意外/待查」为 0 → 5. 人工确认 → 6. 删旧路径（`deriveLinks` / `qualifyNode` / `qualifyEdge` / `buildPreferenceNodes`）→ 7. 缓存串改 `workspace-graph/v5`。

### 验证判据（3.8.1 的 go 条件）

- 测试锁：读 `lang/lib/workspace-graph.js` 源码，断言 `parsePocketAll` / `deriveLinks` 两条 require 消失；
- 双跑脚本可重跑，同一夹具两次输出字节相同；节点与边**逐条**对齐，不是只比计数；
- 四组派生边各有测试，超限截断按确定性顺序（这条已有测试，`yuan: derived edges cap hub keys to five pockets and flag truncation`）；
- `GRAPH-SCHEMAS.md` 每条映射有测试；
- `tests/run.js lang` 41 条全绿、`lite/tests/compat.js` 12 条不变（派生层没动就不该动）。

### 回滚

不引入功能开关。缓存是派生数据，版本串不匹配就自动重建，所以回滚 = `git revert` + 删掉工作区 `.contextpocket/workspace-graph.json`。
保留 legacy 路径到 3.8.1 发布后一个版本再删，是为了让「切错了能立刻退回去」这件事不需要重新实现。

---

## 4. 决策 6.4：版本与发布

### 决定

**三包一起发 `3.8.0`，但 CHANGELOG 的 3.8 段必须重写。**

### 理由

- 现在 `CHANGELOG.md` 的 `[Unreleased] — 3.8 development` 只有 3 条，全是 schema v4。
  store / Merkle / 性能线 / receipt v2 / Yuan A-B-C / Xi `--as-of` / engines 变更**一条都没有**。
  照现在这份发，等于把 3.8 的主要交付物藏起来。
- 文件标题还是「# ContextPocket 3.7 — 更新日志」，正文写「3.7 仍在修订」——两处都过期。
- 版本号按 §4.1：Quan 与 Yuan 同步，Xi 独立；但三包当前都是 3.7，一起抬到 3.8.0 最省事，也符合「family 3.8」。

### 代价与放弃的保证

- 3.8.0 的 release notes 要显式写两条「未完成」：Yuan 收编推到 3.8.1、Node 14/16 本地未实跑（CI 已跑）。
  **不许只写好看的那半。**
- `npm run verify-format` 要先补（见 §5 任务 P0-2），否则发布门禁里有一条是空的。
- npm 发布继续搁置；不 commit / push / tag，等你明确。

### 验证判据

```text
node scripts/release.js                  # 默认 dry run：只打包 + 生成 notes，不建 Release
npm run test-memory-quality              # 2 passed
npm run evaluate-memory                  # 1 passed
npm run smoke                            # ALL PASS
npm run smoke-live                       # 6 passed
npm run verify-format                    # ALL FORMAT CHECKS PASS（补 script 之后）
node scripts/sync-core.js && node scripts/sync-yuan-quan.js && npm run lint
node tests/run.js && node tests/run.js lang && node lite/tests/run.js
npm pack --dry-run --loglevel=notice     # 主包 110 / lang 99
```

### 回滚

版本号与 CHANGELOG 都是纯文本，`git checkout` 即回滚。不涉及缓存与数据。

---

## 5. 决策 6.5：`graph-primitives` 真零 require

### 决定

**不做。** 与 `DECISIONS-3.8` §4.5 一致，本轮复核后仍维持。

### 理由

- 实测 `shared/graph-primitives.js` 全文只有一处 `require`：`const crypto = require('crypto')`（第 22 行）；
  `package.json` 的 `dependencies` 与 `devDependencies` 都是 `null`。「零新增运行时依赖」已经成立。
- 手写 SHA-256 是安全关键代码，必须与 node `crypto` 做交叉验证测试才敢用；用它给回执和证明包背书，风险大于收益。
- 没有消费者需要它：Xi 不用这些模块，Node 环境 `crypto` 一定可用。
- 如果动机是「浏览器里离线验证证明包」，那是新能力，应单独立项（3.12 的候选），不要混进 3.8。

### 代价

零。放弃的只是「能在浏览器里无依赖跑哈希」这个假设场景。

### 验证判据

```text
node -p "Object.keys(require('./package.json').dependencies||{}).length"   # 0
```
如需上锁，加一条测试断言 `graph-primitives.js` 的 require 列表只有 `crypto`——但这属于「补测试类」，可申请直接做，不阻塞发版。

### 回滚

不适用（不做事）。

---

## 6. 任务清单（按收益 / 风险排序）

### P0

**P0-1 文档校准：勾 3 项 + 更正 3 处事实 + 写 3.8.1 补丁位**
- 目标：让 `§6.6` 的未勾项从 10 项降到 4 项，且 4 项同源（收编线）。
- 改动面：`docs/ROADMAP.md`（§4.2 补 3.8.1 行、§6.6 勾 3 项并加日期）、`docs/DECISIONS-3.8.md`（追加一节记录本轮决策）、`shared/graph-receipt.js` 的文件头注释（去掉「需 4 个文件」的过时描述）。
- 完成判据：`grep -n "\[ \]" docs/ROADMAP.md` 在 §6.6 段只剩 4 项；每项都写明「→ 3.8.1」。
- 风险：低。纯文档，不碰代码与基线。
- 依赖：无。
- 需你拍板：无（除非你不同意勾那 3 项——我的证据在 §0.2）。

**P0-2 补 `npm run verify-format`**
- 目标：让 §6.4 列出的发布门禁每一条都能真跑。
- 改动面：`package.json` 的 `scripts` 加一行 `"verify-format": "node scripts/verify-format.js"`。
- 完成判据：`npm run verify-format` 输出 `ALL FORMAT CHECKS PASS`；`node scripts/sync-core.js` 仍 49/107；主包体积变化 < 0.1 kB。
- 风险：极低。但 `package.json` 在打包内，基线会有几十字节浮动（容差内）。
- 依赖：无。
- 需你拍板：是否允许加这个 script（我倾向加，因为「文档写了门禁但跑不了」会训练人跳过门禁）。

**P0-3 receipt v2 接线（§2 全部内容）**
- 目标：`.ctxpack.md` 的内嵌回执带 `v: 2` / `graphRoot` / `leafCount` / `proofs`，且 v1 回执继续可验证。
- 改动面：`shared/manifest.json`（+1 文件）、`shared/context-contract.js`（+1 次 `upgradeReceipt` 调用 + 取 `proofNodeIds`）、`lite/tests/metrics.js`（文件数与体积基线 + 注释）、新增 2 条测试、`CHANGELOG.md`、`docs/GRAPH-VERIFICATION.md`（回执链未启用）。
- 完成判据：`sync-core` 50/109、`tests/run.js` 全绿、`npm pack` 110 文件且体积在新基线 ±1%、旧 v1 `.ctxpack.md` 仍 `valid: true`。
- 风险：中。字节会变（无 golden 锁，但有外部使用者）；基线必须同步上调，漏了就红。
- 依赖：无（不依赖收编）。
- 需你拍板：`proofNodeIds` 上限取 8 是否可接受；`prevReceiptHash` 固定 `null` 是否可接受。

### P1

**P1-1 发 3.8.0**
- 目标：三包 3.8.0 + 重写 CHANGELOG 的 3.8 段。
- 改动面：三个 `package.json`、`CHANGELOG.md`、`lang/edition.json`（若含版本）。
- 完成判据：§4 的验证判据全套通过；release notes 里两条「未完成」写清楚。
- 风险：中。发版门禁里 `smoke-live` 会真写临时口袋（用完即删），注意别在真实工作区跑。
- 依赖：P0-1 / P0-2 / P0-3 全部完成。
- 需你拍板：发版时点；以及「3.8.0 而非 3.8」的写法。

**P1-2 第 5 个 schema 决策 + 映射表（3.8.1 开工）**
- 目标：拍板「规范层 / 注记层」，产出逐条映射表（含 11 个无落点类型的归属）。
- 改动面：新文档 `docs/GRAPH-SCHEMAS.md`（骨架）。
- 完成判据：11 个类型每个都有「进规范层 / 进注记层」的结论；无「待查」。
- 风险：低（只写文档），但结论会决定后面三件事的规模。
- 依赖：P1-1（先发版再动 3.8.1，避免混在一起）。
- 需你拍板：**这一条必须你拍**，因为它改的是图身份的定义。

**P1-3 四个消费者迁移**
- 目标：`seedIdsFromSearch` / `seedIdsFromStatus` / `knowledgeSourceNodeId` / `resolveAsOfDate` 不再硬编码旧 id。
- 改动面：`lang/lib/workspace-graph.js`、`lang/lib/links-core.js`（第二份 `knowledgeSourceNodeId`）。
- 完成判据：`--expand` / `--as-of` / 知识图在 legacy 与 v4 两种投影下都能拿到种子（两种各一组测试）。
- 风险：高。改错是**静默**拿不到种子，不报错。必须有「种子数 > 0」的断言，不能只断言不抛异常。
- 依赖：P1-2。
- 需你拍板：迁移期间是否允许两套 id 同时存在（我建议允许，且用测试锁住两者互不干扰）。

**P1-4 双跑脚本 + v4/v2 重测**
- 目标：把 12-07 的手工双跑变成可重跑脚本，在 v4/v2 上逐条对齐。
- 改动面：新增 `scripts/dualrun-workspace.js`（临时夹具写 `os.tmpdir()`），`docs/WORKSPACE-GRAPH-DUALRUN.md` 重写为 v4/v2 口径。
- 完成判据：同一夹具两次输出字节相同；节点与边逐条对齐，差异 0；「意外 / 待查」为 0。
- 风险：中。会暴露 v3/v1 报告里没覆盖的知识库与 6 组派生边差异（§0.3）。
- 依赖：P1-2、P1-3。

### P2

**P2-1 `GRAPH-SCHEMAS.md` 每条映射配测试**（依赖 P1-2/P1-4）
**P2-2 Node 14 / 16 本地实跑**：用 `nvm`/容器跑 `lite/tests/run.js`，把「metrics 因 npm 版本红」与「Xi 代码红」分开记录。不阻塞 3.8。
**P2-3 10k 热查询**：维持「只记录、不作门禁」。除非出现真实 10k 口袋，否则不再投入。

---

## 7. 一句话建议

**先做 P0-1（文档校准）**——它零代码风险，却把「10 项未勾」变成「4 项且同源」，
让 6.1 的切割口径第一次有据可依；紧接着做 P0-3（receipt v2），因为它是 3.8 矩阵里唯一便宜的欠账，
做掉它，3.8 就只剩收编这一件事没做完，发版时不用解释第二个缺口。

---

## 8. 本轮的假设（没有证据的地方）

1. `graph-receipt.js` 压缩后约 4 kB —— **估算**，实测以 `npm pack --dry-run --loglevel=notice` 为准。
2. 主套件「702 条 / 42 块」是引用 `DECISIONS-3.8` §15 的记录；本轮只复跑了结论（ALL TESTS PASS），没有逐条计数。
3. 双跑在 v4/v2 上的差异量级未知——12-07 的 38/12 是 v3/v1 口径，v4 只加了 `occurredAt` / `span` / `basis` 且全走缺省，所以**形状**应该不变，但「逐条对齐」的要求下是否仍然 0 差异，必须实测，不能推断。
4. 我没有跑 `node scripts/release.js`（它默认 dry run 但会生成 zip 与 notes 落盘），留到发版那一步。
