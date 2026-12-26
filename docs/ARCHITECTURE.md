# 架构

这一页回答"改代码之前必须知道什么"：分层、数据流、模块地图、落盘布局与运行时边界。图的细节在 [规范化](CANONICALIZATION.md)、[图模式](GRAPH-SCHEMAS.md)、[图验证](GRAPH-VERIFICATION.md) 与 [块级派生](DERIVE-BLOCKS.md)，格式细节在 [口袋格式 v2](format-spec.md)。

## 1. 一句话

ContextPocket 是 **Markdown 优先的记忆系统 + 一层可证明的派生图**。四个层次单向依赖：上层永远从下层重建，下层不知道上层的存在。

## 2. 数据流

```mermaid
flowchart TD
  MD["ContextPocket/*.md · format v2<br/>唯一真相源"]
  LINKS["legacy links 图<br/>读取时派生"]
  V5["node-graph/v5 投影<br/>15 节点 / 14 边"]
  STORE["assets/graph/ 分段存储<br/>graphRoot = Merkle 根"]
  WS["workspace-graph/v6（Yuan）"]
  CAN["规范层：Event/Claim/Evidence/File<br/>affects/supports/corrects"]
  ANN["注记层：tag/pref/K + 派生边<br/>不可证明但不可删"]
  MD --> LINKS --> V5 --> STORE
  V5 --> WS
  WS --> CAN
  WS --> ANN
```

## 3. 四层

| 层 | 内容 | 谁写 | 可否手改 | 删除后果 |
|---|---|---|---|---|
| 1 真相层 | `ContextPocket/*.md`（v2） | 人、显式命令、审批后的合并 | 可以（这就是源） | 丢记忆 |
| 2 检索层 | BM25 索引、legacy links 缓存 | 工具 | 不要 | 一次重建 |
| 3 断言图层 | `node-graph/v5` 投影 | 工具 | 不要 | 一次重建（字节级可复现） |
| 4 存储证明层 | `assets/graph/`（6 段 + `manifest.json`）、`.ctxpack.md` 回执 | 工具 | 不要 | 一次重建 + 回执失效 |

## 4. 模块地图与同步规则

| 目录 | `.js` 数量 | 角色 |
|---|---:|---|
| `shared/` | 94 | **唯一真值**。只允许 `require` Node 内置模块或 `shared/manifest.json` 清单内的其他模块 |
| `lib/` | 106 | Quan 运行副本（`sync-core.js` 生成）+ Quan 独有模块 |
| `lang/lib/` | 130 | Yuan：shared 字节级副本 + `quan-*` 委派镜像 + Yuan 独有模块 |
| `lite/lib/` | 22 | Xi：只同步 7 个基础 shared 文件 + Xi 独有模块 |

同步到 Xi 的 7 个文件：`edition.js`、`fields.js`、`files.js`、`handoff-path.js`、`io.js`、`isolate.js`、`secrets.js`。其余 87 个 shared 文件不进 Xi。

```mermaid
flowchart TD
  S[shared/ 94 文件<br/>唯一真值] -->|sync-core| L[lib/ 106]
  S -->|sync-core| Y[lang/lib/ 130]
  S -->|sync-core 仅 7 个| X[lite/lib/ 22]
  L -->|sync-yuan-quan| Q[lang/lib/quan-*.js<br/>lang/bin/quan-pocket.js]
  P[providers/cp.symbols] -.worker_threads.-> W[provider-worker 守卫]
```

硬规则：

1. `shared/` 是唯一真值；`lib/` 与 `lang/lib/` 的共享文件是生成副本，**禁止只手改副本**。
2. `shared/` 不能反向依赖 Quan / Yuan 独有模块，也不能依赖 `tests/contracts-40.js`（那是 M0 fixture 校验器，不进生产路径）。
3. 新增共享文件必须在 `shared/manifest.json` 的 `files` 登记，并在 `targetsByFile` 显式指定目标（未单列的文件会回落到默认三处全同步）。
4. 被 provider worker 加载的模块及其传递依赖**不得** `require` IO 模块（`fs` / `child_process` 等），否则会被 worker 守卫以 `E_PROVIDER_IO` 拒绝。

同步与校验命令：

```bash
node scripts/sync-core.js --write        # 改 shared/ 或 help 后执行
node scripts/sync-yuan-quan.js --write
node scripts/sync-core.js                # 只读校验
node scripts/sync-yuan-quan.js
npm run verify-shared                    # 副本一致性 + 依赖边界（可传 baseRef）
```

## 5. 落盘布局

```text
<project>/
├── ContextPocket/                 # 真相层（v2）
│   ├── log.md  log-archive.md
│   ├── state.md  requirements.md  decisions.md
│   ├── preferences.md  absolute.md  code-map.md
│   ├── index.md  readme.md  config.md
│   ├── knowledge.md               # quan 可选知识层
│   ├── policy.md                  # 可选项目规则
│   ├── assets/graph/              # graph-store/v1：6 段 + manifest.json
│   ├── inbox/agents/<writerId>.md # 子智能体分片（只追加）
│   └── .contextpocket/            # 内部账本（不要手改）
│       ├── caps/  leases.jsonl  frames.jsonl
│       ├── merge-ledger.jsonl  merge-state.json
│       ├── revocations.jsonl  checkpoints.jsonl
│       └── results/  evidence/
└── contextpocket.workspace.json   # Yuan 工作区清单
```

`.contextpocket/` 与 `inbox/agents/` 属于工具内部账本与分片，**不要手写**；WorkBuddy 插件的 `PreToolUse` 守卫会拒绝直接文件写入。

## 6. 图模型摘要

| 方面 | 事实 |
|---|---|
| 节点类型 | 15：Event、Claim、Evidence、File、Contract、Constraint、Decision、Commit、Test、Workflow、Symbol、Hypothesis、Impact、Rule、Conflict（普通口袋通常只产生前四种） |
| 边类型 | 14：affects、depends-on、supports、refutes、verifies、violates、supersedes、corrects、implements、assumed-in、declared、hypothetical、predicts、conflicts-with |
| 字段 | 14 个节点字段 / 13 个边字段；未知字段被拒绝，不静默丢弃 |
| 状态与强度 | 16 种状态；5 档证据强度 unknown / inferred / weak / strong / verified |
| 时间轴 | `recordedAt`（轮次序）与 `occurredAt`（epoch day）；`validFrom` / `validTo` 是有效窗口，不是记录时间 |
| 身份 | Claim id 是内容哈希，所以跨口袋引用只能指向 Event / File；每个 v5 节点保留 `legacyId` |
| 投影 | legacy 边经 `EDGE_MAP` 映射；映射不到的结构边计为 `unmapped`，不强行赋予语义 |

## 7. 存储、增量与验证

- `graphRoot` 是规范化节点/边字节上的 Merkle 根；单条 claim 可带 O(log n) 包含证明，离线可验。
- 失效基于内容哈希（`deps.json`），不是 mtime + size；单块重建在 1k 夹具上约 3 ms，且 `graphRoot` 与全量重建字节一致。
- 三级验证：`constructed`（本次构建）、`segment-crc+root`（读路径：CRC32 + 结构 + 根匹配）、`deep`（重算每片叶子并与实时派生比对）。
- 写路径是闸门：从磁盘加载的缓存必须通过 `verifyDeep()` 才允许写回；`graph verify --deep` 还会把存储根与新鲜派生比对。
- 回执把快照绑到 `graphRoot`、`leafCount`、包含证明与验证级别；`contract verify` 能发现正文、快照与证据漂移。

## 8. 运行时边界

| 边界 | 说明 |
|---|---|
| 零依赖 | 只用 Node 内置模块；不需要 `npm install` |
| 不调模型 | 默认不调用任何模型；语义检索需显式 `--semantic` + 本地 provider |
| 不联网 | 没有内置网络回退；provider 在 worker 内运行，IO 守卫拒绝 `fs` / `child_process` / net 与非确定性随机源 |
| 不常驻 | 没有守护进程或云依赖；传输靠 git / 共享目录 |
| provider 不是沙箱 | `sandbox: "worker"` 是声明而非安全边界；宿主侧校验输出 ABI、溯源与强度上限 |
| 密钥位置 | 默认 `~/.contextpocket/keys`（0600），不进仓库、口袋、快照、Markdown 或日志 |

## 9. 改代码前的检查清单

- [ ] 改的是 `shared/` 而不是副本？改完跑了 `sync-core.js --write`？
- [ ] 新共享文件登记进 `manifest.json` 的 `files` + `targetsByFile`？
- [ ] 新模块没有反向依赖 Quan / Yuan 独有模块？
- [ ] 被 worker 加载的模块没有 IO 依赖？
- [ ] 涉及命令面时同步更新 `lib/help.js`（注意模板字符串里不要写内层反引号）？
- [ ] 涉及能力计数时同步 `edition.json` 与 `tests/capability.js` / `tests/lang.js` / `lite/tests/core.js`？
- [ ] 跑过 `npm run lint`、`node tests/run.js`、`npm run verify-shared`？

> 待补：各模块的逐文件职责表（当前只有目录级统计；逐文件说明以代码头部注释为准）。
