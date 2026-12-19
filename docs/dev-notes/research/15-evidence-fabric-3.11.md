# 15 · Evidence Fabric（原 3.11 并入 4.0）：代码级证据、测试摄入、test-select 与并行投影

> 状态：设计方案（2026-12-19）。归属：**4.0 Proof-Carrying Context Fabric（PCCF）的 Evidence Fabric 平面**，完整承接 `docs/ROADMAP.md` §9（原 3.11）全部条目，并把 §9.6 每条验收映射到 4.0 的里程碑。基线：3.9.7（`node-graph/v4` / `canonicalization/v2` / `graph-store/v1` / `receipt v2`）。
> 依据：`docs/ROADMAP.md` §3、§5、§9、§10；`docs/ARCHITECTURE.md`；`docs/GRAPH-SCHEMAS.md`；`docs/PLAN-4.0.md`；`shared/manifest.json`；`scripts/sync-core.js`；`shared/node-graph.js`、`shared/graph-primitives.js`、`shared/graph-store.js`、`shared/graph-query.js`、`shared/memory-snapshot.js`、`tests/shared.js`、`tests/capability.js`。
> 外部来源（2026-12-19 核对公开文档）：Node.js `worker_threads`（https://nodejs.org/api/worker_threads.html）、JUnit XML 常见方言（https://llg.cubic.org/docs/junitxml.html，2024-10 版）、TAP 14（https://testanything.org/tap-version-14-specification.html）、Istanbul coverage 格式（https://github.com/istanbuljs/istanbuljs/blob/master/packages/istanbul-lib-coverage/lib/file-coverage.js）、coverage.py JSON（https://coverage.readthedocs.io/en/latest/cmd.html#json-reporting）。均只作格式参考，不引入依赖。

---

## 1. 架构定位：Evidence Fabric 在 PCCF 中的位置

PCCF 六个平面里，Evidence Fabric 是**唯一把"代码与测试的真实世界"翻译成弱断言并交给图内核的平面**。它不存真相、不做检索、不生成帧；它只做三件事：**派生（provider）→ 校验（一致性套件）→ 合并（Merge Kernel）**。

| 关系 | 方向 | 机制 |
|---|---|---|
| 输入 | 真相 → Evidence | `(snapshot, sources)` 纯函数；`snapshot.sourceSnapshotHash` 来自 `shared/memory-snapshot.js`；只读已提交快照，**不读 `inbox/`、`sessions/`、`.contextpocket/`**（不变量 17） |
| 输出 | Evidence → 图 | `EvidenceSet`（不可变、内容寻址）经 Merge Kernel 归并成 `Symbol`/`Test`/`Workflow`/`Commit` 节点与 `affects`/`depends-on`/`verifies` 边；节点 provenance 记录 provider id、version、digest、规则哈希、源哈希 |
| 供给 | Evidence → Memory Compiler / Context Frame | `test-select` 结果、`Symbol` 证据、测试失败作为 Context Frame 的页：`mustRun`/`unknownCoverage` 为 **pinned**（实现者子智能体的硬输入），证据节点按 `source-anchor/v1` 带 `pocket/file/block/span/sourceHash` 入帧；被裁时写 `omissions`，缺覆盖写 `gaps` |
| 并发 | 子智能体 journal → Evidence | `agent append --type result` 的 `testsRun[]` 是**待摄入证据**，合并时由 `record-test` 动作转成 Test 节点（§4.5）；子智能体不能直接写图 |
| 证明 | Evidence → 3.12 证明包 | 证明包引用 `nodeId + contentHash + provenance.digest`，不复制结论；验证方只验 Merkle 包含证明与 digest，不需要装 provider |

**边界**：Evidence Fabric 产出的断言**恒为弱证据**（`weak`），不参与 GO/ASK/STOP 单独判定（不变量 7）；代码/测试证据永远不能自动提升 Claim 的 `evidenceStrength`，只能作为 `verifies` 入边被查询与展示。Provider 是**受信任的本地代码**，不承诺安全隔离。

---

## 2. Provider ABI（核心部件）

### 2.1 `providers/<id>/provider.json`

在 ROADMAP §9.2 草案上补齐隔离、限额、ABI 与入口字段（修订点见表后）：

```json
{
  "abi": "provider-abi/v1",
  "id": "cp.symbols",
  "version": "1.0.0",
  "entry": "index.js",
  "runtime": "node",
  "inputs": [
    { "role": "code", "glob": "src/**/*.{js,ts,py,go}", "maxBytes": 2097152 },
    { "role": "tests", "glob": "test/**/*.{js,py,go}", "maxBytes": 1048576 }
  ],
  "outputs": { "nodeTypes": ["Symbol"], "edgeTypes": ["affects", "depends-on"] },
  "deterministic": true,
  "maxStrength": "weak",
  "sandbox": "worker",
  "limits": { "timeoutMs": 5000, "maxNodes": 20000, "maxEdges": 40000, "maxOutputBytes": 4194304, "maxRssMb": 128 },
  "digest": "sha256:<64hex>"
}
```

- **修订 1**：ROADMAP 把 `inputs` 写成自由字符串数组。改为 `{role, glob, maxBytes}`：主机按 glob 从**已提交快照**物化 `sources`，provider 拿不到路径句柄；`maxBytes` 是单文件上限，超限给 `E_PROVIDER_LIMIT` 而非截断（截断会静默改变语义）。
- **修订 2**：`sandbox` 字段是**声明**，只有 `"worker"` 一个合法值；文档与报错都写明它不是安全边界。
- **修订 3**：`limits` 必填（缺省值写入 ABI 文档），否则超时/内存/输出上限只能靠宿主硬编码。
- **digest 计算**：`sha256(canonicalJson({abi,id,version,entry,inputs,outputs,deterministic,maxStrength,limits} ‖ entry 文件字节))`；`provider.json` 本身不含 digest 字段。`providers.lock.json` 固定每个 id 的 `{version,digest}`，加载时比对，不一致即 `E_PROVIDER_DIGEST`。

### 2.2 纯函数契约与 worker 隔离

```js
// 宿主侧：sources = { "src/a.js": { text, sha256, bytes } }，冻结；snapshot 为冻结纯对象
function runProvider(provider, snapshot, sources) -> { nodes, edges, warnings }
```

- 主线程**不 `require` provider**。`shared/provider-worker.js` 在 `worker_threads.Worker` 里加载 `entry`，通过 `postMessage` 收 `{snapshot, sources}`、回传结果。Node 18+ 可用；Xi 不加载任何 provider（`lite/` 零改动）。
- **确定性守卫**：worker 启动引导（bootstrap）把 `Date`、`Math.random`、`performance.now`、`process.hrtime` 替换为抛出 `E_PROVIDER_NONDETERMINISTIC` 的桩；`snapshot.clock` 若存在只是固定字符串（来自快照，不来自墙钟）。`require('fs')` / `child_process` / `net` / `http` 被替换为抛 `E_PROVIDER_IO` 的代理；`crypto.randomBytes` 同样拒绝。
- **崩溃与超时隔离**：`worker.on('error')` / `'exit'` 非 0 → `E_PROVIDER_CRASH`；`setTimeout(timeoutMs)` 后 `worker.terminate()` → `E_PROVIDER_TIMEOUT`。只让**该 provider 的该次投影**失败：主线程捕获后把该 provider 标记 `status:"failed"` 写入 projection 诊断，其余 provider 与基础投影继续，进程不退出。
- **输出上限**：主线程在合并前校验节点/边数、`JSON.stringify` 字节数、类型白名单、强度上限、provenance 完整性；任一不过 → 整份该 provider 输出拒绝（不做部分接收）。

**稳定错误码**（在 ROADMAP 六条上补三条）：

| 码 | 触发 |
|---|---|
| `E_PROVIDER_MANIFEST` | `provider.json` 缺字段/非法 glob/未知 ABI |
| `E_PROVIDER_DIGEST` | digest 与 `providers.lock.json` 不一致或 bundle 被改 |
| `E_PROVIDER_IO` | provider 访问 fs/网络/子进程（IO 探针或桩触发） |
| `E_PROVIDER_NONDETERMINISTIC` | 两次输出字节不同，或触发时钟/随机桩 |
| `E_PROVIDER_SCHEMA` | 产出 `NODE_TYPES`/`EDGE_TYPES` 之外的类型，或字段不合法 |
| `E_PROVIDER_STRENGTH` | 产出 `evidenceStrength` 高于 `maxStrength` |
| `E_PROVIDER_MISSING_PROVENANCE` | 节点缺 `provenance.{providerId,providerVersion,digest}` |
| `E_PROVIDER_LIMIT` | 超 `maxNodes`/`maxEdges`/`maxOutputBytes`/`maxBytes` |
| `E_PROVIDER_TIMEOUT` / `E_PROVIDER_CRASH` | 超时 / worker 崩溃 |

### 2.3 八条一致性套件（每条给出测试方法）

| # | 用例 | 测试方法（`tests/provider-abi.js`） |
|---|---|---|
| 1 | 确定性 | 同一 `(snapshot,sources)` 连跑两次，比较 `canonicalJson({nodes,edges})` 的 sha256 相等；再在 `TZ=UTC` 与 `TZ=Asia/Shanghai` 两个子进程跑，字节相等 |
| 2 | 顺序无关 | 把 `sources` 键顺序与 `inputs` 遍历顺序反转/打乱后重跑；输出按 `id`（边按 `from,to,type`）排序后集合相等 |
| 3 | schema 合规 | 逐节点/边检查 `type ∈ NODE_TYPES/EDGE_TYPES`、字段白名单（`projectNode/projectEdge` 不抛）、id 形态合法 |
| 4 | 强度上限 | 对产出做全量断言 `strengthRank(evidenceStrength) ≤ strengthRank(maxStrength)`；注入恶意 provider 返回 `strong`，必须 `E_PROVIDER_STRENGTH` |
| 5 | provenance | 每个节点/边都有 `provenance.providerId/version/digest`，且等于 manifest；注入缺 provenance 的 fixture 必须 `E_PROVIDER_MISSING_PROVENANCE` |
| 6 | 空输入 | `sources = {}`、`inputs` 无匹配文件 → `{nodes:[],edges:[],warnings:[]}`，不抛错 |
| 7 | IO 探针 | worker 内注入的 fs/net 代理记录任何调用并抛错；另用真实 fs 包装统计宿主侧打开的文件集合 ⊆ `sources` 键集合 |
| 8 | 时钟/随机 | 连续两次调用，所有时间字段相等；provider 调 `Date.now`/`Math.random` 必须 `E_PROVIDER_NONDETERMINISTIC`（桩抛错即捕获） |

验收还要求"写盘、联网、非确定性、超强度上限都被拒绝并给出稳定错误码"——即用四个**坏 provider 夹具**各断言一个码，且参考 provider（`providers/cp.symbols`，≤100 行入口 + 复用 `shared/symbol-extract.js`）全绿。

### 2.4 与 4.0 Merge Kernel 的关系

Provider 产出**不是直接写图**，而是变成一个"分片"：`{shardId, providerId, digest, baseSnapshotHash, nodes, edges}`。4.0 的 `shared/merge-kernel.js` 同时服务两类输入：

1. **Provider 分片**（含并行投影的 k 个分片）：按 `id`（节点）/`(from,to,type,id)`（边）以 Unicode 码点序排序；同 id 同 `contentHash` 去重；同 id 不同 `contentHash` **不静默选边**——若来自同一 provider 的两个分片说明 provider 非确定性（`E_PROVIDER_NONDETERMINISTIC`），若来自不同 provider 则按 `(provenance.digest, contentHash)` 排序保留并写 `warning`，3.12 的 `Conflict` 节点落地后升级为显式冲突。
2. **Agent Journal 事件**：沿用 `PLAN-4.0.md` §4.3.4 的 `(recordedAt, eventId)` 码点序。两者共享同一个 `canonicalSort` 与"同集合 → 同字节、与读取顺序无关"性质（不变量 15 的推广）。

`warnings`、失败状态、耗时**不进入图字节**（放 `.contextpocket/projection-diagnostics.json` 或返回信封），否则 worker 回退会改变 `graphRoot`。

---

## 3. 代码级节点（Symbol）

**不做 AST/LSP**；行扫描 + 正则 + 轻量括号/缩进状态机。

| 语言 | 抽取 | 规则要点（行首匹配） |
|---|---|---|
| JS/TS | 导出函数/类/常量/类型、import/export、行区间 | `^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)`；`^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)`；`^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)`；`^\s*export\s+(?:type|interface|enum)\s+([A-Za-z_$][\w$]*)`；import：`^\s*import\s+(?:type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]` 与 `require\(\s*['"]([^'"]+)['"]\s*\)` |
| Python | `def`/`class`/`import`/`from ... import` | `^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(`；`^class\s+([A-Za-z_]\w*)`；`^\s*import\s+([\w.]+)`；`^\s*from\s+([\w.]+)\s+import\s+` |
| Go | `func`/`type`/`import` | `^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(`；`^type\s+([A-Za-z_]\w*)\s+(?:struct|interface|func|map|chan|\[)`；`^import\s+"([^"]+)"` 或 `^import\s*\($` 起块扫描至 `^\s*\)$` |

- **行区间**：JS/TS/Go 从声明行起按大括号深度（跳过字符串与行/块注释）回到 0 的行；未闭合取 EOF 并写 `warning:"unclosed-block"`。Python 按缩进（下一行缩进 ≤ 声明行且非空/非注释即结束）。区间是**定位信息**，不是身份。
- **节点**：`id = "symbol:" + relPath + "#" + kind + ":" + name`，同文件同名重复按出现顺序追加 `~2`、`~3`。`label = name`；`scope = "file:" + relPath`；`evidenceStrength = "weak"` 恒成立；`status = "declared"`（派生，不表示已验证）。
- **provenance**：`{providerId, providerVersion, digest, extractor:"symbol-extract/v1", ruleHash:"sha256:…", file, startLine, endLine, kind, sourceHash}`。
- **规则哈希**：`sha256(canonicalJson(rules))`，`rules` 只含规则表 `{language, kind, pattern, flags}`，**不含抽取器版本号**——版本号单列 `extractor`。因此仅升级版本、规则未变时 `ruleHash` 不变。
- **边**：`affects`（`File → Symbol`，来自同文件包含关系）；`depends-on`（`Symbol → Symbol`，**仅 import**：解析相对路径/后缀候选到目标文件，匹配目标文件的导出符号；解析不到不建边，写 `warning:"unresolved-import"`）。不做调用图、不做类型推断。
- **强度**：两条边恒 `weak`。升 `strong` 只允许走既有**显式绑定**路径（`shared/node-graph.js:491–527` 的显式 attachment：`node-graph.js` 里 `Symbol` 的 `kind:"explicit-symbol"` 与 `explicit-symbol-binding`），即用户/审批写入 `code-map.md` 或 T-block 显式绑定；provider 没有 API 产出 `strong`（一致性用例 #4 锁死）。
- **漂移**：定义 `shapeDigest = sha256(sorted(node: id|type|label) ⊕ sorted(edge: from|to|type))`。抽取器升级后对比新旧 `shapeDigest`，**只在集合变化时**提示漂移（`graph drift --since <snapshot>`）；`graphRoot` 会因 provenance 中版本号变化而变化，这是允许的（派生缓存重建，不是事实变化），文档必须写明这一区分。
- **黄金结果**：`tests/fixtures/symbols/{js,ts,py,go}/` 各放一个 30 行内样例 + `expected.json`（节点/边/行区间/ruleHash），三语言各一条测试；`ruleHash` 由测试从规则表现算，不写死。

---

## 4. 测试与 CI 证据

### 4.1 解析要点与容错

| 格式 | 解析要点 | 容错 |
|---|---|---|
| JUnit XML | 自写极简标签扫描（不引入 XML 依赖）：`<testcase classname name time>`；子元素 `<failure>`/`<error>`/`<skipped>` 决定 `result = failed/error/skipped/passed`；自闭合标签视为 passed；`<testsuites>` 可嵌套 | 属性缺失 → `classname=""` 保留并 `warning:"missing-classname"`；非法 XML → `E_EVIDENCE_FORMAT` 跳过该文件并计入 `warnings`，不让整次摄入失败；`time` 非数字 → `durationMs:null` |
| TAP 14 | `^(not )?ok\s+(\d+)\s*(?:-\s*)?(.*)$`；`# SKIP` / `# TODO` 后缀；`1..N` 计划行；`Bail out!` 视为整文件失败 | 无计划行 → `warning:"tap-no-plan"`；编号乱序按出现顺序定序并 warning；非 TAP 行忽略 |
| coverage JSON | Istanbul：`{path:{statementMap,s,branchMap,b,fnMap,f}}` 与 `{path:{lines,branches}}` 简写；coverage.py：`{files:{path:{executed_lines,missing_lines,summary}}}` | 只取"路径 → 是否被执行/缺失"布尔集合，**不把覆盖率当证据强度**；未知形状 → `E_EVIDENCE_FORMAT` |

### 4.2 Test 节点与 `verifies`

- **身份**：`id = "test:" + runId + "/" + sha256(classname + "\u0000" + name).slice(0,16)`，`label = classname.name`（`classname` 为空时为 `name`）。同一测试多次运行是**多个节点**（各自 `runId`），不互相覆盖。
- **字段**（新增结果字段全部放 `provenance.result`，**不改 `NODE_FIELDS`**，因此 `canonicalization` 仍为 v2，见 §9）：`{schema:"test-result/v1", result:"passed|failed|error|skipped", durationMs, sourceFile, sourceHash, runId, artifactDigest, actor, recordedAt}`；节点顶层 `status = result`、`evidenceStrength = "weak"`、`scope = "file:" + sourceFile`。
- **`verifies` 只来自实际摄入结果**：`Test → Claim` 仅当摄入命令显式 `--claim <id>`（写入 ingestion 清单）；`Test → File` 仅当（a）coverage 报告声明该文件被执行，且（b）该 Test 的 `sourceFile` 经 `depends-on`/import 边到达该 File（`basis:"ingested-coverage+import"`），或单测试运行直接声明。**`Workflow`/`code-map.md` 里的声明不产生 `verifies`**。
- **对既有 v4 的修订**：`shared/node-graph.js:494` 目前对 `explicit-verification` 产出 `verifies`（`strong`）。这与"声明不产生 verifies"冲突。**处理**：在 `node-graph/v5` 中把声明类边改为 `declared`（`basis:"declared-verification"`），`verifies` 仅允许 `basis ∈ {ingested-result, explicit-ingested-binding}` 且强度 `weak`（测试锁：无 `runId` 的 verifies 一律非法）。旧 v4 回执由冻结的 v4 投影验证（§9）。
- **`stale`**：Test 节点 `provenance.result.sourceHash` 是摄入时测试文件的哈希；投影时与当前快照源哈希比对，不等则派生字段 `stale: true`（**不改存储节点**，读取/查询时计算并写进返回视图；`graph-query` 的 `Test` 投影带上）。不自动删除、不自动失效。
- **防伪造**：`provenance.result` 必须带 `runId`（由宿主生成：`run_` + 24hex）、`actor`（4.0 `actor/v1`）、`artifactDigest`（原始报告文件的 sha256）与 `sourceHash`；摄入命令 `graph evidence ingest --file <report> --run <runId> --actor <id> [--claim ...] [--sign]`，可选 Ed25519 对 `runId + artifactDigest + sourceHash` 签名。**诚实边界**：本地明文无法阻止恶意写者伪造整个报告；签名与 digest 只能证明"报告自某次摄入后未被改"，不能证明"测试真的跑过"。`verify` 报告 `signed|unsigned`，unsigned 不作为可信。

### 4.3 两条路径统一

- **直接摄入**：`graph evidence ingest`（CLI/MCP 同一函数）→ 解析 → 校验 → 生成 Test 节点/边 → 经 Merge Kernel 进图缓存。
- **Journal 路径**：子智能体 `agent append --type result` 携带 `testsRun:[{runId, reportFile, artifactDigest, sourceFile, sourceHash}]`；`agent merge` 的 `record-test` 动作**不信任子智能体自述的 passed**，而是要求 `reportFile` 在 `scope.files` 内且 digest 与内容一致，由主线程重跑同一解析器后生成同样的 Test 节点。两条路径最终走同一个 `shared/test-evidence.js` 的 `buildTestEvidence(parsed, ctx)`，输出字节一致（测试锁）。

---

## 5. `graph test-select --diff <base>`

**算法**（`shared/test-select.js`，CLI `graph test-select`，MCP 作为 `context_pocket_graph` 的 action，不新增工具名）：

1. `git diff --name-only -z --no-renames <base> --` 得改动路径 F；未跟踪文件用 `git ls-files --others --exclude-standard` 并入 F 并标 `untracked`。用 `--no-renames` 使重命名显式表现为 D+A（保守）。
2. F 中存在的文件 → `File` 节点；不存在（删除/重命名旧路径）→ 记 `deleted`。
3. 从 F 的 File 节点出发，沿 `affects`（File→Symbol）与 `depends-on`（Symbol→Symbol，仅 import）做有界 BFS，`maxHops` 默认 3，收集触及的 Symbol 与其 `affects` 反向的 File、`supports`/`implements` 关联的 Claim 集 C。**`depends-on` 是弱边**：它只用于扩大必跑集，不用于缩小。
4. C 与 F → `verifies` 入边（仅 `basis` 为摄入结果的边）→ Test 集 T（按 `label` 归并，取最新 `runId`）。
5. F 中没有被任何 Test 覆盖的文件（无 `verifies` 入边、或覆盖来自 `stale` 结果）→ `unknownCoverage`。
6. 保守归入 `mustRun`：闭包被 `maxHops` 截断（`truncated:true`，边界节点全部入 mustRun）；存在 `deleted`/`renamed` 路径；有 Symbol 节点参与推理（`symbolsInClosure > 0` 且不是纯 `affects` 直接映射）；`verifies` 覆盖的 Test 结果 `stale`；`confidence` 低于阈值。
7. 输出：

```json
{
  "schema": "test-select/v1",
  "base": "abc1234", "head": "working-tree",
  "snapshot": { "sourceSnapshotHash": "sha256:…", "graphRoot": "sha256:…" },
  "mustRun": [{ "testId": "test:…", "label": "suite.case", "reason": "verified-claim", "via": ["file:src/a.js", "symbol:…"] }],
  "unknownCoverage": [{ "file": "src/new.js", "reason": "no-ingested-verifies" }],
  "skipped": [{ "testId": "test:…", "label": "suite.other", "reason": "no-path-from-diff" }],
  "truncated": false,
  "fallback": null,
  "confidence": "medium",
  "reason": "3 changed files → 2 claims → 4 tests; 1 file uncovered; symbols in closure"
}
```

- **不承诺"会通过"**：输出与 `reason` 只描述"应该跑"；`confidence` 仅由覆盖完整度/是否截断/是否 stale 计算（`high` 仍需跑）。任何文本字段不出现 pass 承诺（测试锁：断言输出 JSON 与 reason 不含 `will pass` / `会通过`）。
- **与 4.0 结合**：`agent dispatch --role implementer` 编译最小权限帧时，自动执行同一函数，把结果作为 **pinned 页** `{kind:"test-select", mustRun, unknownCoverage}` 放进 frame（不占预算裁剪）；`unknownCoverage` 同步写入 `frame.gaps`（`resolvableBy:["expand:file:…"]`），实现者子智能体的 `agent-result` 必须逐项回报 `testsRun`（覆盖 mustRun）或标 `blocked`。
- **workspace**：`--workspace` 对每个口袋独立执行同一算法，输出 `{pockets:{api:{…},web:{…}}}`；只有已批准的显式跨口袋边（`relation-ledger` 里 `approved` 的 `same-claim`/`x-ref`）才跨口袋传播；未批准的一律按"未知覆盖 → mustRun"处理。
- **边界用例**（全部进 `tests/test-select.js`）：重命名 → D+A → 旧路径 unknown + 相关测试 mustRun；删除 → unknownCoverage 且依赖它的测试 mustRun；无 git / 浅克隆缺 base → `fallback:"run-all"`，`mustRun` = 全部已摄入 Test，`unknownCoverage` = 全部 File，`confidence:"low"`；符号参与推理 → 保守 mustRun；闭包在第 3 跳截断 → `truncated:true` 且边界入 mustRun。

---

## 6. 并行投影（统一到 Merge Kernel）

- **触发**：仅当 `sources` 文件数 > 200 或总字节 > 2MB 且 `--jobs` 未显式给 1；`--jobs 1` 强制串行。分片数 `k ∈ {1,2,4,8}`（上限 `os.cpus().length`）。
- **分片**：`bucket(relPath) = int(sha256(relPath).slice(0,8), 16) % k`；每个文件整体进一个分片，**不跨分片切文件**。worker 只派生本分片的本地节点与片内边、以及 `pendingImports`（目标路径 → 符号名）；不共享可变状态。
- **归并**：主线程把所有分片结果交给 `shared/merge-kernel.js`：按 id 码点序排序 → 去重/冲突规则（§2.4）→ 解析 `pendingImports` 生成跨文件 `depends-on` 边 → 按 `(from,to,type)` 排序 → 重建邻接与 Merkle 叶子。因为分片只是集合划分、归并只依赖排序后的集合，k=1/2/4/8 的 `graphRoot`、分段字节与邻接逐字节相同。
- **回退**：worker 报错/超时/退出 → 主线程对该分片**串行重跑同一派生函数**，诊断里记 `{shard, code, fallback:true}`；结果字节与正常路径相同，诊断不进图字节。若串行也失败 → 该 provider 失败（`E_PROVIDER_CRASH`），不影响基础投影。
- **测试**（`tests/parallel-projection.js`）：生成器造 1k 与 10k 节点规模的合成源；对 `k=1,2,4,8` 比较 `graphRoot`、每个分段、邻接 JSON 的字节；注入一个立即 `process.exit(1)` 的坏 worker 断言回退 + warning；用 `performance.now` 只做基准记录，不做断言。
- **预期**（不是承诺，写进 `BENCH-4.0.md` 实测）：4 核上 10k 节点约 2.5–3.5× 加速；worker 启动约 30–50ms/个，小图串行更快，所以设阈值。

---

## 7. 源码副本治理

- **唯一源**：`shared/*.js`；`lib/`、`lang/lib/`、`lite/lib/{event-id,files}.js` 是**生成产物**。`scripts/sync-core.js --write` 生成，无 `--write` 即校验（已存在）；`tests/shared.js` 与 `scripts/release.js` 已锁。
- **新增门禁（删除手工双份流程）**：CI 增加 `scripts/verify-shared.js`：① `sync-core` 校验；② `git diff --name-only <base>` 中若出现 `lib/<x>.js` 或 `lang/lib/<x>.js` 且 `shared/<x>.js` 未变、且 `<x>` 在 `manifest.json` 里 → 失败（"手改了副本"）；③ 生成文件头部不写 banner（避免破坏黄金向量与既有字节测试），改由门禁保证只读。删除 ROADMAP §5.2 要求移除的旧路径：文档与 `CONTRIBUTING.md` 中"同时修改 `shared/` 与 `lib/`"的手工步骤、任何手抄副本的脚本/说明；只保留 `sync-core.js --write`。
- **manifest 登记**：新文件 `merge-kernel.js`、`provider-abi.js`、`provider-host.js`、`provider-worker.js`、`symbol-extract.js`、`test-evidence.js`、`test-select.js`、`parallel-projection.js` 全部进 `shared/manifest.json` 的 `files` 与 `targetsByFile`（`targets: ["lib","lang/lib"]`，不进 `lite`）；`provider-worker.js` 也同步，因为 worker 从 `lib/` 路径加载。
- **依赖边界测试（不变量 13）**：`tests/shared.js` 新增：读 manifest 内每个文件，正则提取 `require('...')` 与 `require.resolve`，相对路径解析后断言目标是 manifest 内文件或 Node 内置模块；若命中 `lang/lib` 独有 22 文件名单或 `lite/` 路径 → 失败。名单从 `edition.json`/目录扫描生成，不手写。
- **`docs/EDITION-BOUNDARIES.md` 大纲**：① 三版定位一句话；② Quan 独有模块与可依赖项；③ Yuan 独有 22 文件清单、可依赖 `shared`/`lib`/`lang/lib` 共享副本，不可被 `shared` require；④ Xi 独有文件、只共享 2 文件；⑤ 依赖方向图（mermaid）；⑥ 门禁命令与失败示例；⑦ 新增共享文件的登记步骤。

---

## 8. Yuan / Xi

- **Yuan 工作区级 provider**：契约、8 条套件、错误码与 Quan 完全相同，入口 `lang/lib/workspace-provider.js`（Yuan 独有）。产出跨口袋节点：跨仓库依赖（`Symbol → Symbol`，`scope:"workspace"`）、跨仓库 CI 结果（`Test`，`scope:"pocket:<id>"`）、共享文件归属（`File` 的 `provenance.owners`）。**跨口袋边默认 `weak` 且 `basis:"workspace-provider"`**；要成为显式跨口袋边必须走既有 `relation-source.js` → `relation-ledger.js` 的预览/审批写入，provider 无 API 直接产生 `approved` 边（测试锁：未审批的跨口袋边在关系查询里不可见为显式边）。
- **workspace test-select**：按口袋输出（§5）；跨口袋闭包只经已批准显式边；`unknownCoverage` 按口袋归属，不合并成一个池。
- **Xi**：不加载 provider、不新增命令/工具（11/11）、`lite/lib/` 不新增模块；`lite/tests/metrics.js` 文件数/体积/缓存模块三项基线不得上漂（CI 硬锁）；`lite/tests/compat.js` 仍过。新节点类型只出现在 v5，Xi 的 v2 词汇不受影响。

---

## 9. Schema 影响：建议升 `node-graph/v5`

**结论：需要 v5，但 `canonicalization` 保持 v2。**

- 原因 1：`verifies` 语义收紧（声明类改为 `declared`）改变边类型集合 → `graphRoot` 变，不能留在 v4 下悄悄变（否则旧 receipt 重算失败）。
- 原因 2：3.12 的 `Conflict` 节点与 `conflicts-with` 边、工作区 provider 需要 `workspace-scope` 等新词，一并进 v5，避免 3.12 再破一次。
- **不改 `NODE_FIELDS`/`EDGE_FIELDS`**：`shared/graph-primitives.js:460–462` 的 `projectNode` 按固定字段表投影，新增顶层字段会让**所有节点**字节变化，必须升 `canonicalization/v3`。本方案把 Test 结果、Symbol 定位、provider 元数据全部放 `provenance`（已允许的自由对象），因此 `canonicalization/v2` 不动、黄金向量不动。
- **兼容**：`receipt v2` 已记录 schema 版本；保留冻结的 v4 投影入口（`node-graph/v4` 只读兼容，不删代码，标 `legacy`），旧回执继续可验证；新回执写 `node-graph/v5`。`graph-store` 缓存键含 schema，检测到 v4 缓存即整份重建（不迁移、不修补），`workspace-graph/v5` 重新消费 v5。
- 迁移成本：所有 Test 断言更新 schema 常量；`tests/fixtures/` 增加 v5 黄金向量与 v4 兼容回执 fixture。

---

## 10. 里程碑、验收映射、预算与停止条件

| ROADMAP §9.6 验收 | 里程碑（挂在 4.0 M 之后或并行） | 测试文件 | 负责人视角 |
|---|---|---|---|
| 参考 provider ≤100 行过 8 条；坏 provider 稳定错误码 | E0 Provider ABI + worker 宿主 | `tests/provider-abi.js` | 内核/构建 |
| provider 崩溃不退出进程 | E0 | 同上（坏 worker 夹具） | 内核 |
| 符号强度恒 weak；三语言黄金结果 | E1 符号抽取 | `tests/symbol-extract.js` + `tests/fixtures/symbols/*` | 语言/构建 |
| 测试证据只来自摄入；声明不产生 verifies；stale | E2 测试证据摄入 | `tests/test-evidence.js` | 内核 |
| test-select 不确定归必跑；不含"会通过" | E3 test-select | `tests/test-select.js` | 内核 |
| 并行/串行字节一致（1k/10k × 1/2/4/8）；失败回退 | E4 并行投影 | `tests/parallel-projection.js` | 构建/性能 |
| `shared/` 与 `lib/` 漂移门禁 | E0（随 Merge Kernel 一起） | `scripts/verify-shared.js` + `tests/shared.js` | 构建 |
| Yuan 工作区 provider 同套件；跨口袋默认 weak | E5 工作区 provider | `tests/lang-provider.js` | Yuan |
| workspace test-select 按口袋；边界测试 | E5 | `tests/lang-test-select.js` | Yuan |
| 内核依赖边界测试 + `EDITION-BOUNDARIES.md` | E0 | `tests/shared.js` | 构建 |
| Xi 基线不漂移；compat 通过 | E0 起每里程碑 | `lite/tests/metrics.js`、`compat.js` | Xi |

**代码预算**（净增，沿用 ROADMAP §5.1：Quan 含 shared +3,000；Yuan 独有 +800；Xi +100 仅测试）：

| 模块（`shared/`） | 估算行数 |
|---|---|
| `merge-kernel.js`（排序/归并/冲突，4.0 共用） | 220 |
| `provider-abi.js` + `provider-host.js` + `provider-worker.js` | 420 |
| `symbol-extract.js` | 480 |
| `test-evidence.js` | 420 |
| `test-select.js` | 380 |
| `parallel-projection.js` | 260 |
| 入口/查询/schema 改动（`node-graph.js` v5、`graph-query.js`、`bin/`、`mcp-server.js`） | 420 |
| 合计 | ≈ 2,600（测试与夹具另计 ≥30%） |

Yuan 独有：`workspace-provider.js` + `workspace-test-select.js` ≈ 500 行。Xi：0 代码行。

**删除规则**（3.11 必须至少一条）：删除手工维护 `shared/` 与 `lib/` 双份副本的流程（§7）；同时删除 `node-graph.js` 中 `explicit-verification → verifies` 的声明路径（改为 `declared`）。

**明确不做**：AST/LSP/跨语言解析；把 provider 当安全沙箱；自动修复、自动提升证据强度、自动删除 stale 结果；由 workflow 声明生成 `verifies`；由 `test-select` 输出"会通过"；Xi 加载外部代码。

**风险与停止条件**：

1. **worker 内依赖桩被绕过**（provider 通过 `process.binding` 等）→ 不是安全承诺，但若一致性套件 #7 不能稳定拦截，停止并降级为"仅静态检查 + 文档声明"。
2. **provider 合并冲突破坏确定性** → 若同 provider 两分片同 id 不同内容不能稳定报 `E_PROVIDER_NONDETERMINISTIC`，停止并行投影上线。
3. **v5 升级使旧回执不可验证** → 任何旧 fixture 验证失败即停止，先补冻结 v4 投影。
4. **test-select 误报"可跳过"** → 任一测试中 skipped 实际为 mustRun 即停止该保守规则上线，收紧为 run-all。
5. **Xi 基线漂移** → `lite/tests/metrics.js` 失败即回滚所有进 `lite/` 的改动。
