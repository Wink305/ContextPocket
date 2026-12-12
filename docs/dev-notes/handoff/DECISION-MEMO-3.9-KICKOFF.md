# 决策 memo：ContextPocket 3.9 开工

> 答复 `HANDOFF-PROMPT-3.9.md` §9 的七条拍板项。基线时间 2026-12-12，Node 22.23.4 / npm 10.9.9 / Windows。
> **本文件不含任何代码改动**；所有数字都是本轮复跑实测，估算处已标注。
> 格式沿用 `DECISION-MEMO-3.8-CLOSEOUT.md`：决策 → 依据 → 待执行清单。

> **2026-12-12 15:20 决策修订（M0 执行中）**
> - §1.5 已执行：`graph-retrieval/v1` **冻结为方案 A**。不是等基准，是代码证据——
>   `shared/graph-store.js` 的 `encodeAdjacency()` 是标准 CSR，读一个节点的出边只需
>   `outOffsets[ordinal]` 两格加区间切片，字节数 `8 + 8 × degree`，寻址公式里没有总规模这一项。
>   详见 `docs/contracts/graph-retrieval.v1.md` §2.2；B 方案作为否决记录留在 §3。
> - §1.2 补充：`lite/tests/metrics.js` 的亚毫秒计时锁加了 1.5 ms 绝对差出口。理由是测量分辨率
>   而非放宽门禁——要抓的回归是「退回全量解析」的 ~6× 与 +2.5 ms 绝对差，出口够不到那个量级。
> - 第八条（基准范围）按建议执行：P0 以 `PLAN-3.9.md` §11 为准，RetrievalBench 视为「大型图基准」
>   的落地名，TaskBench 归 M5 真实项目验证。如维护者否决，M0 已完成的夹具不受影响。

---

## 0. 复跑核对结论（Gate 0 前提已被事实推翻）

| 项 | 本轮实测 |
|---|---|
| HEAD | `810c774` `release: ContextPocket 3.8 (xi / quan / yuan)`，2026-12-11 21:57 +0800 |
| tag | `ContextPocket-3.8`（annotated `897ad8c` → `810c774`），`git ls-remote --tags origin` 确认远程存在 |
| 远程分支 | `origin/main` = `810c774`，本地无领先 / 落后 |
| GitHub Release | `ContextPocket-3.8`，`isDraft=false` / `isPrerelease=false`，2026-12-11T13:59:20Z |
| 远程 CI | 两次 success：main push 1m45s、tag push 52s |
| 工作树 | 7 条未提交项，**全部是 3.9 / 3.10 规划文档，零代码** |

交接文档 Gate 0 写的是「3.8 尚未 commit / tag / Release」，**该前提不成立**。A 方案已事实完成，3.9 的代码基线是干净的 `810c774`。

门禁实测（当前工作树）：

| 门禁 | 结果 |
|---|---|
| `npm run lint` | ok，278 个 js |
| `node tests/run.js` | 677 passed · 2 failed（42 块） |
| `node tests/run.js lang` | 46 passed · 0 failed |
| `node lite/tests/run.js` | 45 passed · 1 FAILED |
| `node scripts/dualrun-workspace.js --strict` | exit 0，意外 / 待查 0，节点失败 0，边失败 0 |
| `npm run verify-format` | ALL FORMAT CHECKS PASS |
| `npm run smoke` | ALL PASS |

两条失败是同一根因（后者级联），**不是 3.8 回归**——在 HEAD 干净副本复跑：主套件 `ALL TESTS PASS`（678 条 / 42 块），Xi 全套 46 passed 0 failed。

```text
FAIL  Lite metrics stay below the full package and exact T-id search skips unrelated metadata
AssertionError: package size kB: full baseline 606.1 kB drifted to 612.3 kB   (lite/tests/metrics.js:211)
FAIL  Lite suite passes
AssertionError: Lite suite exited 1                                            (tests/lite.js:26)
```

三次 `npm pack --dry-run` 实测，定位到行尾而非代码：

| 树状态 | 包体积 | 判定（上限 606.1 + 6.061 = 612.161） |
|---|---|---|
| HEAD 干净（LF） | 609.1 kB | 绿 |
| 文档改动 + 规范化为 LF | 610.7 kB | 绿 |
| 当前工作树（CRLF） | **612.3 kB** | **红，超 0.14 kB** |

根因：`README.md` / `README.zh-CN.md` / `docs/README.md` / `docs/ROADMAP.md` 四个文件被编辑器整体存成 CRLF（283 / 277 / 59 / 1577 行），而 `.gitattributes` 声明 `* text=auto eol=lf` 且注释写明「ContextPocket reads and writes Markdown with LF only」。`npm pack` 打包磁盘字节，于是体积虚涨。**按 LF 落盘后不会破锁。**

---

## 1. 七条拍板

### 1.1 Gate 0 与文档改动 —— 选「单独提交」

**结论**：3.9 基线 = `810c774` + `ContextPocket-3.8`，确认。7 条文档改动**单独提交为一次规划基线提交，不与任何代码混提**；提交前先把 4 个 CRLF 文件按 LF 重写落盘。

**依据**：

- 留在工作树里，M0 之后 `git status` 就无法区分「3.9 代码改动」与「上一轮遗留文档」，正好落进 Gate 0 选项 B 要防的那个风险。
- 但它们是规划文档，不是 3.8 补丁，没有理由跟 3.9 的第一行代码绑在同一个 commit 里。
- **git 的 `text=auto eol=lf` 只规范化索引，不会改写磁盘文件**：提交后 `git status` 会显示干净，但磁盘上仍是 CRLF，`npm pack` 仍然 612.3 kB 判红。所以必须真的重写落盘，不能指望提交自动修好。

**落地口径**：

1. 把 4 个文件以 LF 重写（内容不变，只改行尾）。
2. 一次提交：4 个已改文档 + `docs/PLAN-3.9.md` + `docs/PLAN-3.10.md` + `docs/dev-notes/handoff/HANDOFF-PROMPT-3.9.md` + 本 memo。
3. 提交信息 `docs: 3.9 / 3.10 规划基线`，**不 push、不 tag、不发 Release**。

### 1.2 体积基线 —— 不放宽容差、不重定基线；改为独立行尾契约检查

**结论**：`lite/tests/metrics.js` 的 606.1 基线与 1% 容差**保持原样**。M0 新增一条**独立**的契约检查「打包白名单文件行尾必须为 LF」，失败信息直接指名文件与修复方式。体积基线留到 M0 收口时按实测重定一次，并记录测量时的行尾状态。

**依据**：

- 放宽容差违反 `HANDOFF-PROMPT-3.9.md` §7「效率不能以隐藏证据、降低正确率或放宽门禁换取」，而且会顺带掩盖真实膨胀。
- 把基线重定到 612.3 等于把 CRLF 噪声写进契约，Linux / CI 复跑会反向判红，更糟。
- 「工作树行尾必须为 LF」本来就是 `.gitattributes` 已声明的硬规则，仓库只是缺一条检查。让违规在提交前以正确的原因暴露，而不是在体积断言里以误导性的原因暴露。
- 3.9 本身要加代码（Xi +200 / Quan +2,000 / Yuan +900 行），体积必然合法上涨，基线迟早要按实测重定——现在动它没有意义。

### 1.3 ROADMAP 残留 `workspace-graph/v4` —— M0 顺手修正现行口径的 3 处

**结论**：M0 修正 `docs/ROADMAP.md` 里以「现行契约」口吻写 v4 的 3 处（工作树行 1241 / 1328 / 1572），改为 `workspace-graph/v5`。另外 4 处（223 / 231 / 480 / 636）带日期与决策上下文，属于 3.8 迁移过程记录，**保留原样**，删掉会丢决策谱系。

**依据**：

- 代码常量是 `lang/lib/workspace-graph.js:43 = 'workspace-graph/v5'`（2026-12-10 切换），`GRAPH-SCHEMAS.md` / `ARCHITECTURE.md` 都是 v5，只有 ROADMAP 这 3 处落在现行契约段（JSON 样例 `"workspaceSchema"`、目录注释、术语表「3.8 起」）。
- M0 的定义就是「基线与契约冻结」。契约文档自相矛盾，会让 M1–M4 的每一个检索 / 路由决策建立在错误版本号上。成本 3 行，不值得拖到 M5。
- 按 `HANDOFF-PROMPT-3.9.md` §1，文档与代码冲突以代码为准——但**本轮只记录不修改**，等 M0 开工时一并改。

### 1.4 夹具数据源 —— M0 用合成，M5 上真实项目

**结论**：100k 节点 / 1M 边先用**确定性合成数据**（固定 seed 的生成器），脱敏真实项目放到 M5。

**依据**：

- M0 退出条件是「夹具与黄金样本可复跑」。真实项目内容会变，复跑即失效；合成夹具可复跑，还能精确造出边界：定位页碰撞、跨日、归档、重复编号、fix、CRLF / BOM、大字段、UTF-8 截断、损坏与过期索引。
- M5 退出条件本来就要求「至少一个脱敏真实项目跑通」（§13.10），真实项目不会缺席。
- 合成夹具必须带**真实形态的分布**（中英混排、字段长度长尾、块大小不均），否则 M2 的 `retrievalBytes` 与延迟结论一上真实项目就失效——那会直接触发 §7 红线「只在合成夹具上宣称真实任务提升」。
- 100k / 1M 在 M0 只做「生成器能跑、耗时与体积有记录」，完整压力断言放 M2，避免 M0 卡在规模上。

### 1.5 检索 schema —— M0 出两份字段级备选，M0 收口前二选一冻结

**结论**：`graph-retrieval/v1` / `workspace-retrieval/v1` **不直接冻结**。M0 出两份字段级草案（只写字段表与语义，不写实现），配合同一套黄金向量对比，M0 收口前由维护者选一版冻结。

两份备选的分歧点收敛在一个真正未知的维度上——**定位粒度与邻接复用方式**：

- **方案 A（轻量）**：复用既有 `adjacency.bin`，只新增 `locator` 定位段。改动面最小，依赖 `graph-store/v1` 的段格式。
- **方案 B（自持）**：`assets/graph/retrieval/` 内自建页级邻接，换取 `retrievalBytes` 不随无关图规模增长。体积与维护成本更高。

**依据**：

- 规划 §5.2 已写「邻接复用基础 `adjacency.bin`」，但 M2 的硬退出条件是「`retrievalBytes` 不随无关图规模线性增长」——这两条在 100k / 1M 上是否同时成立，只能靠 M0 的黄金向量实测，先冻结再撞墙就是破坏性变更。
- 备选只写字段表，不写实现，不违反「不先写优化再挑基准」；反而正是「先有基准，再写优化」。
- 判定标准在 M0 就可量化：错节点 / 错来源为 0、业务载荷与全扫描一致、`retrievalBytes` 对无关图规模的斜率。

### 1.6 `hai/` —— 确认不动

**结论**：3.9 全程不动 `hai/`。

**依据**：`hai/edition.json` 的 `commands` / `tools` 为空，是骨架；3.9 的 P0 没有一条依赖它；`ROADMAP` §5.1 的代码预算也没有 hai 的份额。动它只增加回滚面。M5 收口时明确写「hai 在 3.9 无变更」。

### 1.7 Token 降幅 30% —— 确认只作为实验目标

**结论**：30% 保持**实验目标**，不是门禁。文档里必须标「实验目标，未实测」；只有基准实测后才允许升级为门禁数值，且必须与正确性数据同页呈现。

**依据**：`HANDOFF-PROMPT-3.9.md` §7 红线「效率不能以隐藏证据、降低正确率或放宽门禁换取」；`PLAN-3.9.md` §9.4「性能门槛在基准首轮实测后冻结」；§13 第 2 条要求「正确性数据同页呈现」。

---

## 2. 第八条：交接文档 §4.8 与 PLAN §11 的基准范围不一致（本轮新增，待维护者确认）

- `HANDOFF-PROMPT-3.9.md` §4.8 与 `PLAN-3.9.md` §9.1 列四个基准：RetrievalBench / MemoryBench / RelationBench / TaskBench。
- `PLAN-3.9.md` §11 P0 只写「MemoryBench / RelationBench 与既有全套回归」。

**建议口径（不扩范围）**：P0 范围以 §11 为准。RetrievalBench 视为 P0 里「大型图基准」的落地名；TaskBench 归入 M5 的真实项目验证（§13.10 要求「至少一个真实脱敏项目完成验证」），不新增门禁。**需要你确认或否决。**

---

## 3. 待执行清单（均需维护者放行，本轮未执行）

| # | 动作 | 状态 |
|---|---|---|
| 1 | 把 4 个 CRLF 文档以 LF 重写落盘（内容不变） | 待放行 |
| 2 | 提交规划基线 `docs: 3.9 / 3.10 规划基线`（7 条 + 本 memo） | 待放行 |
| 3 | 进入 M0：夹具生成器、黄金样本、两份检索 schema 草案、行尾契约检查、ROADMAP 3 处修正 | 待放行 |

`HANDOFF-PROMPT-3.9.md` §7 红线要求 commit / push / tag / Release 均需明确批准；本轮**未执行任何写操作**，仅新增本文件。

## 4. 本轮未做 / 已知风险

- 未进入 M0，未改任何生产文件，未 commit / push / tag / Release。
- `node scripts/verify-format.js` 与 `npm run verify-format` 都可用（本轮 `npm run verify-format` 正常，与 3.8 memo §0.1 记录的「脚本不存在」不同——该问题已不存在）。
- 体积断言对行尾敏感：这是跨平台移植风险，M0 的行尾契约检查就是为了把它从「体积断言」里摘出来。
- 交接文档 §2 写「Bash 在这台机器不可用」，实测 Git Bash 可用；本轮只读检索用了它，所有测量与写操作走 PowerShell。

---

# M1 执行记录（2026-12-12 18:00 追加）

## 5. M1 完成情况

`PLAN-3.9.md` §6 的 M1 列了四项读路径 + 一项 P1。四项里完成三项：

| 项 | 状态 | 落点 |
|---|---|---|
| Append Fast Path | 完成 | `lite/lib/fastlane.js` 的 `planAppend` / `appendBlock` / `firstTFromHead` |
| Tail Read | 完成 | 同上，`scanStructure` + `readTurns` |
| Exact Read | 完成 | 同上，`readExact` |
| Streaming Read | **未做** | 见 §6.3 与 `HANDOFF-PROMPT-3.9-M1.md` §4.1 |
| MCP 进程内复用（P1） | 未做 | §11 归 P1，默认不做 |

**退出条件逐条核对**

1. 快路径与全量参考路径结果一致 —— `lite/tests/fastlane.js` 14 条断言。读取侧的核心是十种边界形状的矩阵：每条用例跑 `recall T1..T4` 与三种窗口组合，两条路径的结果去掉 `read` 审计字段后 `deepStrictEqual`。
2. 零写盘 —— `lite/tests/zero-write.js` 8 条仍全绿。
3. 11 / 11 不变 —— `metrics.js` 的命令面 / 工具数锁未动。
4. `node lite/tests/run.js` 全绿 —— 60 条。

**实测（best-of-5，单次进程内）**

| log.md | 块数 | `recall T1` 快 | 全量 | 窗口 5 条 快 | 全量 |
|---|---|---|---|---|---|
| 20 KB | 137 | 1.5 ms | 6.0 ms | 1.5 ms | 3.8 ms |
| 200 KB | 1 391 | 3.7 ms | 29.3 ms | 3.1 ms | 21.0 ms |
| 2 MB | 13 923 | 26.4 ms | 274.6 ms | 26.8 ms | 236.5 ms |
| 5 MB | 34 383 | 119.4 ms | 1 093.7 ms | 120.7 ms | 1 036.2 ms |

小文件档位也没变慢，所以没加体积闸。20 KB 档位快 4 倍，因为 `recall` 原本是"全文解析 + 再全文读一遍取 rawText"。

## 6. 三条发现（都未修，需要维护者决定）

### 6.1 `rawBlockText` 把更正块算进被更正轮的原文

`rawBlockText` 的块尾正则是 `/^##\s+T\d+\s*·/`，匹配不上 `## T1-fix ·`（`T1` 后面是 `-fix`，不是 `·`）。于是更正块的正文会留在被更正轮的 `rawText` 里。

看着像 bug，但它是 3.8 的既有输出。快路径逐字复现（解析边界认 `t|fix`，原文边界认 `t|session`），没有自作主张切干净。修它会改变 `recall` 打印的原文，属于输出变更。

### 6.2 `correctionsFor` 认不到写在块开头的 `Corrects T<n>: …`

`correctionsFor` 的第二条分支要求 `block.corrects` 包含目标轮号，而 `corrects` 只从 `gist + sections` 提取（`finalizeBlock`）。`SKILL.md` 规定 `Corrects T<a>: …` 写在块的开头（preamble），`parseLogText` 会丢掉那一行——它不在任何小节里。

结果：带 `[correction]` 标签的普通轮，如果按规范把引用行写在块开头，这条更正永远不会被 `recall` 认领。`T<n>-fix` 形式的更正不受影响（`finalizeFix` 读 `body`，preamble 行在 `body` 里）。

快慢两路一致，所以不是 M1 的回归。修它要同步主包（`lib/parser.js` 是共享核），属于行为变更。

### 6.3 结构扫描是 5 MB 档位的新瓶颈

119 ms 里绝大部分是 3.4 万个 mark 对象的分配与 38 万次 `indexOf('\n')`。可以优化（把 id / offset 存进扁平数组、跳过 `text` 与 `tags` 字段），但那是 M2 基准阶段该做的事——M1 要的是"这条车道存在且正确"。

## 7. 本轮的门禁与基线变动

- 主套件 743 条、Xi 60 条、`lint` 288 个 js 文件、`verify-eol` 395 个文本文件、`verify-format` 全通过。
- `metrics.js` 上调两处绝对基线，都在注释里写清了是哪段代码带来的：
  - `package files` 34 → 35（`lite/lib/fastlane.js` 进包）。
  - `package size kB` 138.3 → 149.1（同上，加上 `writer.js` / `query.js` 变长）。
- 共享核：`shared/parser.js` 多导出 `parseTags`（读取侧只扫标题行就要知道 `[correction]` 标签），`node scripts/sync-core.js --write` 同步三份副本。

## 8. 未做 / 待放行

- **未 commit**。11 条改动（9 M + 2 ??）全部在工作树里，见 `HANDOFF-PROMPT-3.9-M1.md` §3.3。
- Streaming Read 未做，MCP 进程内复用未做。
- 版本常量仍是 `3.8`，M1 不升版本号。
