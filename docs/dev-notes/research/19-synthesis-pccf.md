# 19 · 第二轮调研综合：从"工程路线图"到 Proof-Carrying Context

> 日期：2026-12-19 ｜ 输入：`10`–`18` 九份并行调研报告（全部由子智能体独立产出，另加主智能体红队复核）。
> 用途：记录第二轮调研的交叉验证结论、报告间分歧与裁决、对 `docs/PLAN-4.0.md` v2 的塑造。**这是调研纪要，不是已实现能力。**

---

## 0. 一页结论（10 条）

1. **上一版 PLAN-4.0 是合格的可靠性工程路线图，但不是 4.0 级架构**（`18`）：Frame 对应分页、Capsule 对应确定性 handoff、Agent Fabric 对应事件溯源 + CRDT；缺形式语义、独立验证、布局、威胁模型、证明交换、外部评测，且把 3.11/3.12 暂缓。
2. **真正的革命性主张只有一条**：**上下文是带证明的编译产物**（Proof-Carrying Context）。其余部件（CIR、覆盖证书、连续性内核、能力令牌、合并内核、证明包）都是让这条主张可执行、可证伪的支撑（`18` §3、§7）。
3. **编译器抽象成立需要三条同时满足**（`10`）：语义层（义务 + 类型化节点）与后端分离；覆盖证明在布局前计算且可独立验证；分阶段纯函数可增量、字节确定。否则就是"Capsule 改名"。
4. **"完备"只能是语法覆盖**（`11`）：义务集由受信任规则确定性派生，每条义务被带锚点证据解除或显式列为缺失/未知；语义充分不可判定，只能靠实验校准。最大陷阱是**虚假安全感**。
5. **合并是事件集合的纯函数**（`12`）：单调半取并半格（交换/结合/幂等），非单调半按因果极大值解析（MV-Register）；并发不同值必显式冲突、不选边；`recordedAt` 只做显示；批内拓扑序（eventId 决胜）替代 `(recordedAt, eventId)`。
6. **能力安全是协议级、协作式威胁模型**（`13`）：MemCap 是签名、可衰减、可撤销的能力令牌，不是提示词权限；读/写/合并/审批/导入/委托/撤销执行点默认拒绝；审批身份分离；信任格 + 只增污点；本地明文上只能 tamper-evident。
7. **布局是确定性纯函数**（`14`）：稳定前缀 + 书挡 + 槽位；缓存是前缀精确匹配、尽力而为；未接真实模型只报结构指标与估算；书挡收益目前只是假设（H），需 A/B。
8. **3.11 可以完整并入而不撑爆零依赖**（`15`）：Provider ABI + worker 隔离 + 10 错误码 + 8 套件；Symbol 恒 weak；`verifies` 只来自实际摄入；`test-select` 保守；并行投影经统一 Merge Kernel；`node-graph/v5`；Xi 0 行。
9. **3.12 与 4.0 是同一张证明 DAG**（`16`）：`proof-packet/v1` 是可携带的上下文/结论/来源证明；`graphRoot` 是交付子图根、`sourceGraphRoot` 由签名覆盖；包含/排除证明 + 污点闭包脱敏 + 域分离 Ed25519 + 单文件离线 verifier；`Conflict` 节点统一 `merge-conflict/v1`；导入只写导入区。
10. **任务是一等对象，但不得制造双真值**（`17`）：任务事件是 `log.md` 的显式 T-block，`task-state/v1` 是确定性投影，checkpoint 只钉指针不复制状态；`continuity-certificate/v1` 只做结构校验（引用必须已被暴露），不称"理解证明"。

---

## 1. 九份报告速览

| 报告 | 核心交付 | 对 PLAN-4.0 v2 的落点 |
|---|---|---|
| `10-context-compiler-ir.md` | `cir/v1`（双平面 + discharges）、9 pass、6 后端、7 不变量、增量缓存、放弃条件 | §2.2、§3.1、§9.1；F1 命题 |
| `11-coverage-completeness-proof.md` | `obligation/v1`、`coverage-certificate/v1`、独立验证 7 步、CGL-0..4、虚假完备率 | §3.2、§10 #14、§12.1/12.3 |
| `12-memory-merge-algebra-causality.md` | `memory-op/v1`、代数定律表、版本向量因果、晚到前驱 pending、12 冲突 + 2 异常、统一 `merge(base, ops)`、`merge-proof/v1` | §3.5、§10 #15、§12.1；F2 命题 |
| `13-capability-security-trust.md` | `agent-cap/v1`、T1–T16 威胁、7 执行点、信任格/污点、密钥/离线/撤销、WorkBuddy 强制力诚实表、Hai 角色表 | §3.5、§6、§7.2、§10 #16/#18 |
| `14-layout-attention-cache.md` | `layout-plan/v1`、7 槽位、确定性算法、7 指标、2×2 A/B、停止条件、profile 字段 | §3.3、§10 #19、D7 |
| `15-evidence-fabric-3.11.md` | Provider ABI 修订、10 错误码、8 套件、Symbol/Test 规则、test-select、并行投影、副本治理、v5、验收映射 | §4、§9.1、§11 M4、§12.4-6 |
| `16-exchange-fabric-3.12.md` | `proof-packet/v1`、交付子图根、选择/脱敏/验证/导入/联邦、v5 Conflict、前置条件、验收映射 | §3.6、§5、§11 M5、§12.4-7 |
| `17-continuity-kernel.md` | `task-state/v1`、checkpoint/resume 协议、`continuity-certificate/v1`、epistemic、跨模型重编译、`.ctxsession.md` | §3.4、§10 #14/#19、§11 M2 |
| `18-redteam-architecture.md` | 对 v1 草案与 PCCF 的红队批判、五个核心部件、三个革命性候选、三个杀手演示、完整审计清单 | §0、§13.2、§14、附录 A |

---

## 2. 交叉验证：九份报告独立指向的六个判断

1. **必须区分"义务/需求面"与"证据/供给面"**（`10`、`11`、`17` 独立得出）：Capsule 没有"义务"这个一等对象；没有义务就无法定义"完整"，也无法在换模型时保持"必知项"不变。→ CIR 双平面 + `discharges` + F1 档案不变性。
2. **覆盖必须在预算与布局之前封口**（`10`、`11`、`14` 独立得出）：否则"换模型裁掉红线"无法在结构上禁止；布局只能裁自由裁量项，不能改覆盖集合。→ P5 cover 先于 P6/P7/P8；C6 后端不干涉；Layout `REFUSE`。
3. **"确定"不等于"正确"，必须把语义充分单独隔离**（`11`、`17`、`18` 一致）：证书只证语法覆盖/引用有效；语义评审单列 `semanticReview`；公布虚假完备率；不写"理解证明"。→ §0.4、§3.2、§3.4。
4. **并发合并的正确性来自代数性质，不来自锁或排序补丁**（`12`、`13`、`15` 一致）：锁只保活性；排序只决定 T 号；交换/结合/幂等来自"集合纯函数 + 单调/非单调切分 + 基线保留极大值见证"。→ `merge(base, ops)` 契约 D1–D5；P1–P12 属性测试；统一服务子智能体、并行投影、工作区/Hai。
5. **冲突必须是一等对象、单一真相表示**（`12`、`15`、`16` 一致）：`merge-conflict/v1` 只在预览；落盘物化为 `Conflict` 节点 + `conflicts-with` 边；状态机与审批走 ChangeSet；不能两套冲突语义并存。→ §5.2、§9.5 删除规则 2。
6. **证明包与证书必须能脱离编译器独立验证**（`10`、`11`、`16`、`18` 一致）：`verify` 不调用编译器内部；单文件 verifier 零依赖、可离线、可被第三方用任何语言重写；无签名/未钉住密钥必须报 `unsigned`/`self-signed`。→ F3 命题、§3.6、§5.5、§12.1。

---

## 3. 报告间的分歧与裁决（写入 PLAN-4.0 v2 的决定）

| # | 分歧 | 各方观点 | 裁决（本文采用） |
|---|---|---|---|
| 1 | `canonicalization` 是否随 `node-graph/v5` 升 v3 | `15`：新增结果放 `provenance`，值编码与字段集不变，保持 v2，黄金向量不动；`16`：枚举/状态/强度集合变化触发 v2→v3 | **默认保持 v2**（`CANONICALIZATION.md` §6 只规定值编码、字段集、默认值、key 校验变化才 bump）；**M0 用测试确认枚举表不在规范化校验路径**，若在则升 v3 并冻结 v2 profile 分派。两报告的兼容目标一致：旧 v2 回执仍可验 |
| 2 | 批内排序键 | `12`：Kahn 拓扑序 + eventId 决胜，`recordedAt` 只做显示；v1 草案：`(recordedAt, eventId)` | 采纳 `12`：语义序 = 因果偏序 `≺`；提交序 = 拓扑序（零入度按 eventId 最小）；`recordedAt` 仅显示/租约过期/报告。避免时钟偏斜导致"撤回被修正复活" |
| 3 | 书挡默认开关 | `14`：profile 默认开启但可关；`18`：无证据不得宣称收益 | `--layout` opt-in；`stable_prefix` 默认开；**书挡在 A/B 通过前默认关**（`layout.bookend=false`），profile 可显式开启；A/B 无效应即保持关闭（D7） |
| 4 | CGL 分级数量 | `11`：保留 CGL-0..4，逐级绑定可验条件；`18`：当前是营销，应绑定命令/测试或只留 3 级 | 保留 5 级，但每级绑定**验证命令 + 测试 + 不可宣称项**，定位为"过程保证等级"、不跨口袋继承、必须同时公布虚假完备率 |
| 5 | `task-state` 的落盘位置 | v1 草案：`sessions/<taskId>.md` 为可选层；`17`：任务事件是 `log.md` 的显式 T-block，`task-state/v1` 是投影，`sessions/` 仅缓存 | 采纳 `17`：任务事件是真相的一部分（追加 T-block，带 `CP-TASK`）；投影缓存放 `.contextpocket/cache/sessions/<taskId>.json`；`.ctxsession.md` 是可移植导出物；不再有 `ContextPocket/sessions/` 真相目录 |
| 6 | 3.11 的 `verifies` 与 v4 冲突 | `15`：现行 `explicit-verification` 产出 strong `verifies` 与"声明不产生 verifies"冲突，v5 改为 `declared`；`16`：v5 同时加 `Conflict`/`conflicts-with`/`unknown` | 合并为一次 v5 变更（避免 3.11 破一次、3.12 再破一次）；`verifies` 仅摄入来源且 weak；旧 v4 由冻结投影验证 |
| 7 | 证明包里的 `graphRoot` 语义 | ROADMAP §10.3 草案：`graphRoot` 像是源图根；`16`：应是交付子图根，源图根由签名声明 | 采纳 `16`：`graphRoot` = 交付子图根；`sourceGraphRoot` 签名覆盖；闭合子图包含每个已含节点的全部出边；`leafCount` 为交付图叶子数 |
| 8 | 4.0 预算 | v1 草案：shared ≤ 3,000；`15`：3.11 需 +2,600；`16`：3.12 需 +1,450；`10`/`12`/`13`/`14`/`17` 合计更大 | 诚实上调：shared ≈ 8,340（上限 8,500）、Yuan ≤ 1,300、Xi 0、工具 400；给砍功能顺序（不碰 3.11/3.12 验收项）；D12 拍板 |
| 9 | 是否保留"租约"作为独立原语 | v1 草案：Agent Lease 是原语；`18`：租约只是活性，建议砍掉；`13`：cap 是协调元数据，租约是其字段 | 不再单列"租约"为原语：`agent-cap/v1` 含 `leaseId`、有效期、预算；租约/锁只做活性；cap 才是权限与审计载体 |
| 10 | 联邦查询放 4.0 还是 4.0.x | `16`：M6（4.0.x / 4.1 前）；本文里程碑 M5 已很重 | 放 **4.0.x 稳定门**（`graph federate`、外部团队试用、stable 评审），不阻塞 4.0.0 代码，但阻塞"stable"标签 |

---

## 4. 对架构的五条塑造

1. **一条主张、五个部件、三个名词**：对外只说 Context Compiler / Context Certificate / Context Proof；内部五个核心部件（Compiler+CIR+Layout、Coverage Certificate、Continuity Kernel、Concurrency Fabric、Exchange/Proof Packet）+ 一个信任治理脊 + 两个证据平面（3.11/3.12）。避免"七个 Fabric 平台"的组织图与词汇通胀（`18` §2、§7）。
2. **先封口覆盖，再谈布局与缓存**：P5 cover 先于 P6–P8；F1 档案不变性成为可测试命题；布局只做位置与成本优化，且默认关闭无证据的书挡。
3. **合并成为可证明对象**：`merge(base, ops)` 纯函数 + 守恒 + 冲突显式 + `merge-proof/v1` 重放 + 账本锚定；同一内核服务三个平面；`recordedAt` 退出语义。
4. **安全从"scope 校验"升级为"能力令牌 + 执行点 + 信任格"**，但诚实写明协作式威胁模型与 tamper-evident 边界；WorkBuddy 的 MCP/CLI/Hook/Skill 各自能强制什么列成表。
5. **3.11/3.12 是 PCC 的证据与交换平面，不是附加功能**：`test-select` 结果进 CIR 的 pinned 页与 gaps；`Test`/`Symbol` 节点进证明包的证据 DAG；`Conflict` 节点统一合并冲突与导入冲突；证明包可携带 Frame/Session/Coverage 作为 payload。

---

## 5. 仍然不确定、需要在 M0–M5 验证的事

- **抽象是否成立**（`10` §7）：若真实后端长期只有 `prompt`，或覆盖证明必须依赖编译器内部，则放弃编译器叙事、退回 Capsule + 独立覆盖检查器。
- **布局收益**（`14`）：书挡与稳定前缀在真实模型上的遵守率/成本收益未测；未通过 A/B 不宣称。
- **连续性的真实收益**（`17`）：3 臂实验中 task-state 是否显著优于纯摘要未知；若摘要臂无劣势则部件主张被证伪。
- **合并语义层复杂度**（`12`）：12 类冲突 × 5 种去向可能压垮零依赖实现；4.0 只落 C1/C2/C4/C8/C9/C11 + A1/A2，其余先 pending。
- **脱敏侧信道**（`16`）：排除证明/帧锚点/`sourceGraphRoot` 的关联泄漏需 canary 与红队复核；高敏场景默认 `sourceGraphRoot: null`。
- **安全强制力**（`13`）：共享 cwd 旁路写、同 UID 读密钥、离线撤销 TOFU 无法根治；依赖宿主沙箱/ACL 与审计检测；不承诺 tamper-proof。
- **3.12 前置条件**（`16` §8）：外部团队试用与"schema 稳定一个完整版本"在 4.0 内无法完全满足，`proof-packet/v1` 4.0.0 标 experimental，4.0.x 满足稳定门后再标 stable。
- **真实模型评测**：两轮调研均未跑真实模型实验；所有成功率/提升数字在 `BENCH-4.0.md` 实测前不得出现。

---

## 6. 证据质量与局限

- 九份报告均为子智能体在约 5–10 分钟内基于公开资料检索 + 仓库只读核对 + 推理写成；外部文献多为经典条目或公开文档转引，**未逐篇复核原文细节**（`12` 来源说明、`14` 来源表、`16` 来源表已注明）。
- `10`/`11`/`15` 对仓库源码的引用（如 `shared/context-capsule.js:53,320`、`shared/graph-query.js:1234`、`shared/node-graph.js:491–527`、`shared/graph-primitives.js:460–462`）为子智能体读取时的行号，落地前需以当前代码复核。
- `13`/`15`/`16` 中的 RFC/规范编号（RFC 8032、RFC 6962/9162、RFC 8785、in-toto、SLSA、VC 2.0、PROV-O）为公开标准，但本轮未联网逐条核对版本日期。
- 本综合与 `docs/PLAN-4.0.md` 的裁决由主智能体作出，属于设计判断，不是已验证结论；M0 的 spike 与测试是最终裁判。
