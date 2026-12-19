# ContextPocket 4.0 Kickoff 决策备忘录（M0 冻结）

> 日期：2026-12-19 · 分支：`feat/4.0-m0` · 基线：3.9.7（format v2 / node-graph/v4 / canonicalization/v2 / receipt v2）
> 范围：冻结 D1–D12、M0 契约与能力表面、预算上限与砍功能顺序；**不升版本号、不改 CHANGELOG、不动 `hai/`、不 commit/push**。
> 依据：`docs/PLAN-4.0.md` §11/§15/§17/§18、`docs/AGENT-PROTOCOL.md`、21 份 `docs/contracts/*.v1.md` 与 `conflict-node.v5.md`、`tests/contracts-40.js` 与 M0 spike 报告。

## 1. D1–D12 冻结

| # | 决策 | 4.0 冻结结论 |
|---|---|---|
| D1 | 定位与范围 | **Proof-Carrying Context**；完整并入原 3.11 证据织体与 3.12 证明交换，不暂缓、不拆到 4.0.x（`graph federate` 除外，仍为 4.0.x 稳定门） |
| D2 | 架构与对外名词 | 内部五个核心部件 + 信任脊；对外只用三个名词：**编译器（Context Compiler）/ 证书（Certificate）/ 证明包（Proof Packet）**；不再使用"七个平面"与缩写堆叠 |
| D3 | schema 升级 | **`node-graph/v5` + `workspace-graph/v6` + `canonicalization/v3`**（见 §2）；`canonicalization/v2` 冻结为 v4 专用；旧回执按 `(graphSchema, canonicalization)` 查冻结 profile 验证，不重算、不迁移 |
| D4 | 并发模型 | 分片日志 + 因果日志（版本向量）+ 集合纯函数合并 + 单 committer + CAS + 审批；批内拓扑序，`eventId` 决胜；不选 LWW / CRDT / 锁服务 / git worktree 为中心 |
| D5 | 命令/工具面 | Quan **+4 命令**（`frame`/`session`/`agent`/`proof`，37→41）+ **+2 MCP 工具**（`context_pocket_agent`/`context_pocket_proof`，37→39）；Yuan 继承四命令并带工作区参数（12→16 命令，48→50 工具）；**Xi 不变**（11 命令/11 工具） |
| D6 | 数据格式 | 保持 **format v2**；追加元数据行（`CP-FRAME`/`CP-AGENT`/`CP-TASK`）+ 可选层（`inbox/`、`profiles/`、`.contextpocket/`）；不升 format v3 |
| D7 | 布局默认策略 | `--layout` opt-in；稳定前缀默认开；书挡在 A/B 通过前默认关 |
| D8 | 签名与密钥 | **Ed25519 默认开启**、无口令本地密钥（`~/.contextpocket/keys`，0600，`CONTEXTPOCKET_KEY_DIR` 可覆盖）；`--no-sign` 显式降级并在验证时报告 `unsigned`，不当作可信 |
| D9 | WorkBuddy 接入 | **Plugin（MCP + Skill + 可选 Hook）**；不接管 `.workbuddy-ai/memory`，不做自动采集；Hook 仅作部分防线，事件全集需实机验证 |
| D10 | Hai 节奏 | 4.0 只做地基（actor/cap/账本/角色在 merge 边界）；4.1 独立 Hai 闭环，不在 4.0 发布 Hai |
| D11 | 审批粒度 | `note`/`failure`/`question`/`result` 批内批量 approve；决策/知识/红线逐条 + 人类签名；LLM 只能提议不能裁决 |
| D12 | 范围与预算上限 | `shared/` ≤ 8,500 行、Yuan 独有 ≤ 1,300 行、Xi 0 行、`tools/verify-proof.js` ≤ 400 行、测试与夹具 ≥ 生产代码 30%；超预算按 §3 顺序砍功能，不放宽不变量；`proof-packet/v1` 在 4.0.0 标 **experimental** |

## 2. D3 结论：v5 必须使用 `canonicalization/v3`

### 2.1 验证结论

`tests/v5-decision.js` 与 `tests/spikes/05-v5-profile.js` 已锁定：

- 现行 `shared/graph-primitives.js` 的 `NODE_FIELD_SPEC` / `EDGE_FIELD_SPEC` 在规范化字节函数内做枚举校验；v5 新增的 `Conflict`、`conflicts-with`、`open`/`resolved`/`dismissed`、`unknown` 在 v2 下全部被 `E_CANON_ENUM` 拒绝。
- 因此枚举属于规范化校验路径：**v5 必须升 `canonicalization/v3`**，`canonicalization/v2` 冻结为 v4 专用。
- 值编码规则不变（NFC、键按 UTF-16 码元序、显式 null、禁浮点、未知字段拒绝）：节点仍是 14 字段、边仍是 13 字段；同一条 `declared` 边在 v4/v2 与 v5/v3 下逐字节相同。
- `superseded` 状态与 `declared` 边在 v4 已存在，v5 只新增 `conflicts-with` 等增量，不重复定义。

### 2.2 冻结 profile 与旧回执分派

| graphSchema | canonicalization | 枚举表 | 用途 |
|---|---|---|---|
| `node-graph/v4` | `canonicalization/v2` | 现行 v4 表（冻结） | 旧回执 v1/v2、旧缓存验证与重建判定 |
| `node-graph/v5` | `canonicalization/v3` | v4 + `Conflict` / `conflicts-with` / `open,resolved,dismissed` / `unknown` | 4.0 新图与新回执 |

- 验证入口按 `(graphSchema, canonicalization)` 精确查表；交叉组合（`v5/v2`、`v4/v3`）与未知组合一律 `E_PROFILE_MISMATCH`，不做猜测或向下兼容。
- 旧 receipt v1/v2：保留 v2 验证路径，`graph-receipt.js`/`merkle.js` 不再写死 `CANONICALIZATION_VERSION` 常量比较，改为查冻结 profile；sha256/Merkle/工件校验共用；不重算、不迁移。
- 旧图缓存：`manifest.graphSchema` / `canonicalization` 不匹配即 `E_CACHE_VERSION`，全量重建，不静默兼容。
- `workspace-graph/v5 → v6`，manifest 记 `pocketGraphSchema: node-graph/v5`；注记层不进根不变。
- 黄金向量：`tests/fixtures/canonicalization/golden-vectors.json` 的 v2 19 组保持冻结；新增 `v5-golden-vectors.json` 5 组（Conflict 节点 open/resolved、conflicts-with 边、unknown 强度、declared 边及 v4 字节一致性）；新增 `tests/fixtures/receipts/v4-v2-compat.json` 旧回执 fixture。

## 3. 预算上限与砍功能顺序（M0 冻结）

- 预算：`shared/` 净增 ≤ 8,500 行；Yuan 独有 ≤ 1,300 行；Xi 0 行；`tools/verify-proof.js` ≤ 400 行；测试与夹具 ≥ 生产代码 30%（≈2,900 行）。
- 超预算时砍功能顺序（不碰 3.11/3.12 验收项）：① `agents-md` 后端 → ② 书挡/位置评分（保留稳定前缀）→ ③ 缓存估算指标 → ④ `graph federate`（本就 4.0.x）→ ⑤ CGL-4 自动化（保留 pinned 不变性测试）→ ⑥ 真实模型多轮实验（保留 stub 与结构门禁）→ ⑦ `proof-packet` 全量 payload（保留单结论最小切片）。
- **永不砍**：覆盖证书、档案不变性、集合合并、test-select、证明包逐字段篡改与离线 verifier。
- 零新增运行时依赖、离线可用；不绑定任何厂商 API/embedding/运行时。

## 4. CLI / MCP 表面与能力计数冻结

| 版本 | CLI 命令 | MCP 工具 | 4.0 变化 |
|---|---|---|---|
| Xi | 11（3 组） | 11 | 不变；零缓存、零外部代码；保持 5 文件、11 命令、11 工具 |
| Quan | 37（5 组）→ **41**（+4 组） | 37 → **39** | +`frame`/`session`/`agent`/`proof`；+`context_pocket_agent`/`context_pocket_proof`；`pack`/`handoff`/`graph`/`intent`/`review` 扩展参数/action |
| Yuan | 12（4 组）→ **16**（+4 组） | 48 → **50** | 继承 Quan 四命令 + 工作区参数；`workspace-provider`/`workspace-test-select`/`workspace-federate` |

说明：PLAN §15 表中 Yuan "12 组" 与实测不符；实测为 **4 组 / 12 命令 / 48 MCP 工具**，本备忘录按实测冻结并记录修正。M0 阶段 `mcp-server.js` 仍只有 37 个工具，`context_pocket_agent` 在 M3、`context_pocket_proof` 在 M5 才接线。

## 5. M0 交付状态

- [x] 21 份契约（`docs/contracts/*.v1.md` + `conflict-node.v5.md`）与 `docs/AGENT-PROTOCOL.md` 冻结；
- [x] 样本生成器 `tests/fixtures/contracts/generate-v4.js` 已生成 `v4.samples.json` 与 `proof-packet/vectors.json`；`tests/contracts-40.js` 修复后 `node tests/run.js contracts` 全绿（原有 13 份契约保持通过）；
- [x] `tests/v5-decision.js`：v5 枚举进入规范化校验路径、v3 profile 值编码一致性、v5 黄金向量、`(graphSchema, canonicalization)` 分派、v4/v2 旧回执冻结验证；
- [x] 六个 M0 spike（`tests/spikes/01`–`06`，`node tests/spikes/run-all.js` 可复跑，已纳入 `tests/m0-spikes.js`）：旧解析器兼容追加行与 `inbox/`、capsule 编译器序列化等价原型、8 进程分片追加 + merge 原型、provider worker 隔离 + 8 套件、v5 决策、WorkBuddy 插件骨架与 MCP 可见性；详见 `docs/dev-notes/handoff/SPIKE-REPORT-4.0-M0.md`；
- [x] Xi 基线锁：`lite/tests/metrics.js` 保持通过（5 核心文件 / 11 命令 / 11 工具 / 35 包内文件 / 20 冷启动模块 / 166.1 kB）；本次未改 `lite/`、`shared/`、`lib/`、版本号或 CHANGELOG；
- [x] 全套门禁：`npm test`、`npm run lint`、`npm run smoke`、`npm run verify-format`、`npm run verify-eol`、`node lite/tests/run.js`、`node scripts/sync-core.js`、`node scripts/sync-yuan-quan.js`（结果见交付说明）。

## 6. 诚实边界与未验证项

- spike ② 只验证「现行 `buildCapsule` 产物 → 中间帧对象 → 重组」的字节等价，**不是** M1 完整 Context Compiler；完整编译器切换与 `context-compat` 在 M1 验证。
- spike ③ 的 merge 原型只覆盖分片并发追加、eventId 重算/去重、冲突检测、确定性排序、乱序重放与幂等；完整因果/拓扑/`pending`/ChangeSet/审批在 M3 实现与验收。
- spike ④ 的 worker 守卫是原型，**不是安全沙箱**；同 UID 进程仍可读密钥，M4 需按 `provider-abi/v1` 重写并补齐资源限制。
- spike ⑥ 只验证插件包结构与现行 MCP `tools/list` 可见性；**未**在真实 WorkBuddy 宿主安装插件，**未**验证 Hook 事件全集（仅按 `UserPromptExpansion`/`PreToolUse` 假设建模）。
- 契约样本与 spike 均在本地 Node v24.18.0（`engines: >=18`）运行；未接真实模型、未做性能/成功率外推；`proof-packet/v1` 与 `node-graph/v5` 稳定状态仍为 experimental。

## 7. 红线（本轮遵守）

不升版本号、不改 CHANGELOG、不动 `hai/`、所有新文件使用 LF、不 commit/push（除非维护者明确同意）。
