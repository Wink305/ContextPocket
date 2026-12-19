# ContextPocket 4.0 M0 Spike 报告

> 日期：2026-12-19 · 环境：Windows / Node v24.18.0 / 分支 `feat/4.0-m0` · 基线 3.9.7
> 复跑：`node tests/spikes/run-all.js`（逐项）或 `node tests/run.js m0-spikes`（纳入主套件）
> 约束：spike 代码全部位于 `tests/spikes/`，不改 `shared/`、`lib/`、`bin/`、`lite/`、`lang/` 与默认输出。

## 汇总

| # | Spike | 结论 | 关键证据 |
|---|---|---|---|
| 01 | 旧解析器兼容追加行与 `inbox/` | 通过 | 追加 `CP-FRAME`/`CP-AGENT`/`CP-TASK` 后旧 parser 块逐字段一致；verify 0 错 0 警 7 项结果不变；`inbox/`、`profiles/`、`.contextpocket/` 不改变 `memoryDigest`/`snapshotId`/`sources`（10 个顶层来源）；旧 `recall T1` 一致；旧 `verify-format` 通过；元数据行写入 `log.md` 时真相哈希按预期变化 |
| 02 | capsule 后端编译器字节等价原型 | 通过（范围受限） | 两组任务/预算（`capsule 等价性` 1724 bytes / `sha256:8940fe55…`；`app.js 修改` 1717 bytes / `sha256:cd448b67…`）：`buildCapsule` 产物拆成 `cir-compile-frame/v1` 再重组，JSON 字节完全一致且 `validateCapsule` 均 0 错误 |
| 03 | 8 进程并发写分片 + merge 原型 | 通过 | 8 写者 × 25 事件 = 200 条，0 丢失；守恒成立（applied 200 / conflict 0 / pending 0）；乱序重放字节一致（`sha256:8638b9ca…`）；重复合并幂等（200 duplicates）；同 eventId 异内容显式报 `event-id-conflict` + `bad-event-id` |
| 04 | provider worker 隔离 + 8 套件原型 | 通过（非安全沙箱） | worker_threads 内拦截 `fs`/`child_process`/`net`/`http` 等与 `crypto.random*`；确定性、TZ=UTC vs Asia/Shanghai 一致、顺序无关、schema、强度上限、provenance、空输入、IO 探针、时钟/随机全部通过；额外覆盖 crash、timeout、digest、manifest 校验；good 输出 2 nodes / 2 edges |
| 05 | v5 枚举与 canonicalization 决策 | 通过 | v2 拒绝 4 类 v5 枚举（`Conflict`、`conflicts-with`、`open`、`unknown`，均 `E_CANON_ENUM`）；v5/v3 profile 接受；5 组 v5 黄金向量逐字节复现；v4/v2 旧回执分派到冻结 profile 并可离线验证 |
| 06 | WorkBuddy 插件骨架与 MCP 可见性 | 通过（宿主未验证） | 骨架 `plugin.json`/`.mcp.json`/`SKILL.md`（7 条路由）/`hooks.json`（`UserPromptExpansion`、`PreToolUse`）/`scripts/cp.js` 结构校验通过；现行 MCP `tools/list` 37 个工具、CLI `help --json` 5 组 37 命令；`context_pocket_agent`/`context_pocket_proof` 尚未出现（M3/M5 接线） |

## 各 spike 说明

### 01 旧解析器兼容（`tests/spikes/01-legacy-compat.js`）

- 基线口袋由 `bootstrap` 建立，写入含 `CP-EVENT` 的 T-block；先加入可选层（`inbox/agents/ag_*.md`、`inbox/imports/`、`profiles/default.json`、`.contextpocket/cache/derived.json`）验证快照哈希只覆盖顶层 Markdown；再在 `CP-EVENT` 后插入三行 `--- CP-*: ... ---` 元数据。
- 判定：parser 块 deep-equal；verify 错误/警告/结果数不变；旧 `recall T1` deep-equal；`scripts/verify-format.js --dir` 通过。
- 边界：使用合成口袋验证，未遍历全部历史口袋；`inbox/` 内容未合并前不可见只验证了快照排除，读隔离完整语义留给 M3。

### 02 capsule 编译器等价（`tests/spikes/02-capsule-compiler-equiv.js`）

- 原型把 `buildCapsule` 的输出按 `CAPSULE_KEYS` 顺序无损拆为 `cir-compile-frame/v1` 中间对象（snapshot/query/budget/planCounters + 七个内容块），再由 `capsuleFromFrame` 重组。
- 判定：`validateCapsule` 0 错误、JSON 字节相等（含两组不同预算）。
- 诚实边界：这不是 M1 的 Context Compiler，只证明「同一中间对象可逐字节还原现行 capsule」，为 M1 切换后端提供序列化层等价基线。

### 03 8 进程分片追加 + merge（`tests/spikes/03-eight-process-merge.js` + `fixtures/shard-writer.js`）

- 8 个子进程并发向各自分片追加 `journal-event/v1` 行（eventId = `evt_` + sha256(canonicalJson({writerId,seq,ctx,base,op})).slice(0,24)）。
- merge 原型重算 eventId、按 eventId 去重、同 ID 异内容报冲突、按 eventId 排序后输出 canonicalJson 摘要。
- 判定：200 条 0 丢失、守恒、乱序重放字节一致、重复合并幂等、篡改行显式冲突。
- 诚实边界：未实现完整版本向量因果排序、`pending`/`--assume-concurrent`、ChangeSet 与审批；这些在 M3 的 `merge-kernel` 中验收。

### 04 provider worker 隔离（`tests/spikes/04-provider-worker-abi.js` + `fixtures/provider-worker.js`）

- worker 内守卫：拦截 `fs`/`child_process`/`net`/`http`/`https`/`tls`/`dgram` 与 `crypto.random*`；覆盖 `Math.random`、`Date.now`、`new Date()`、`performance.now`、`process.hrtime`。
- 宿主校验：manifest 必填字段与 `abi: provider-abi/v1`、digest（`sha256(canonicalJson(meta) ‖ entry bytes)`）、输出 schema、强度格（`unknown < inferred < weak < strong < verified`）与 `maxStrength`、provenance 三元组（providerId/providerVersion/digest）、节点/边/输出字节上限。
- 8 套件：确定性（含 TZ 子进程）、顺序无关、schema 合规、强度上限、provenance、空输入、IO 探针、时钟/随机；另测崩溃隔离、超时隔离、digest 不符、manifest 缺失。
- 诚实边界：**不是安全沙箱**；worker_threads 原型不提供 OS 级隔离，`process`/原生模块等旁路未全面封堵；M4 需按契约重写并补齐资源与文件打开审计。

### 05 v5 与 canonicalization（`tests/spikes/05-v5-profile.js` + `tests/v5-decision.js`）

- 冻结 profile：`node-graph/v4 + canonicalization/v2`、`node-graph/v5 + canonicalization/v3`；分派键为 `(graphSchema, canonicalization)`，交叉组合拒绝。
- v5 增量枚举进入 `graph-primitives` 枚举校验路径，故 v2 拒绝、必须升 v3；值编码不变，`declared` 边 v4/v2 与 v5/v3 字节一致。
- 夹具：`tests/fixtures/canonicalization/v5-golden-vectors.json`（5 组，由 `generate-v5.js` 生成）、`tests/fixtures/receipts/v4-v2-compat.json`（由 `tests/fixtures/receipts/generate.js` 生成并离线验证）。
- 旧回执：v4/v2 fixture 在现行 `verifyReceipt` 下通过全部 proof；篡改 siblings 报 `E_RECEIPT_PROOF_INVALID`，节点列表不符报 `E_RECEIPT_PROOF_NODE_MISMATCH`。

### 06 WorkBuddy 插件骨架与 MCP（`tests/spikes/06-workbuddy-plugin.js` + `fixtures/workbuddy/`）

- 骨架字段：`plugin.json`（name/version/description/author/category/workbuddy）、`.mcp.json`（`mcpServers.context-pocket`，使用 `${CODEBUDDY_PLUGIN_ROOT}` 指向 `mcp-server.js`）、`SKILL.md`（frontmatter + 7 条路由）、`hooks/hooks.json`（`UserPromptExpansion`/`PreToolUse`，`type: command` 与 timeout）、`scripts/cp.js`。
- MCP 可见性：现行 `mcp-server.js` 的 `tools/list` 37 个工具；CLI 5 组 37 命令；4.0 两个新工具未提前暴露。
- 诚实边界：**未**在真实 WorkBuddy 宿主安装/加载插件；**未**验证 Hook 事件全集、matcher 语义与权限提示；这些留给 M6 实机 dogfood。

## 未验证项清单

1. 真实 WorkBuddy 宿主插件安装、Hook 触发与完整事件目录。
2. 真实模型/多轮上下文压缩下的语义效果与性能（本报告不含任何成功率/效率外推）。
3. 历史真实口袋对追加元数据行的全量兼容（仅合成口袋验证）。
4. provider worker 作为对抗式沙箱的强度（仅原型守卫）。
5. 跨机器/跨 OS 的并发文件系统行为（spike 03 仅本机 8 进程）。
6. M1/M3/M4/M5/M6 的生产实现与对应验收套件尚未开始。
