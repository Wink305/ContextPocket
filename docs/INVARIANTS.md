# ContextPocket 不变量（`docs/INVARIANTS.md`）

> 状态：已并入 3.9.7（原 3.10 初稿）。实现与测试：`shared/invariant-check.js` 的 `DEFAULT_INVARIANTS`、
> `tests/invariant-check.js`。CLI：`context-pocket-quan graph check [--core]`。
> **不变量是只读检查：违例不改写记忆，只报告反例与极小核。**

## 1. 求值口径

- 公式语言：`forall` / `exists` / `not` / `and` / `or` / `implies` + 原子谓词
  `property` / `truthy` / `derivedStatus` / `hasEdge`；递归、聚合、跨不变量引用一律拒绝。
- 有界模型检验：`maxDepth=3`、`maxNodes=5000`；预算耗尽时 `partial:true` 并报告 `covered`，不假装已全部覆盖。
- 违例携带确定性 `counterexample`；`--core` 时附带删除式极小核（子图 `nodes` / `edges`）。

## 2. 默认不变量四条（与 `DEFAULT_INVARIANTS` 一一对应）

| ID | 标题 | 公式要点 | 理由 |
|---|---|---|---|
| `INV-1` | 冲突节点不得处于 verified | `forall Claim x: derivedStatus(x)=verified ⇒ ¬∃ active 节点 refutes→x` | 反驳强度不低于支持时无法独占 verified；冲突必须显式可见 |
| `INV-2` | 被撤回的 Claim 不得再被支持判定 | `forall Claim x [status=retracted]: derivedStatus(x) ∈ {unsupported, refuted}` | 撤回后的结论不得继续被当作有依据 |
| `INV-3` | Evidence 必须有来源 | `forall Evidence x: truthy(x.source)` | 没有出处的证据不可追溯 |
| `INV-4` | 派生状态不改写原字段 | `forall Claim x: status(x) ∉ {verified, refuted, disputed}` | `belief/v1` 只读；派生词只出现在派生视图 |

## 3. 违例处理

1. `graph check` 退出码：全部满足为 0，任一违例为 1；`--json` 输出 `invariant-check/v1`。
2. `--core` 给出让该不变量失败的最小节点/边集合，用于人工定位；不自动删除任何节点或边。
3. `graph why-not <claim> <targetVerdict>` 回答「最小移除哪组证据能翻转判定」，同样只读；最小集只含边（先放回节点再放回边）。
4. 修复只能通过显式编辑 Markdown / 审批 ChangeSet 发生，不变量检查本身永不写盘。

## 4. 扩展

自定义不变量用 `--file <invariants.json>`（`[{id, formula}]`）传入；新增默认不变量必须同时更新本文件与 `tests/invariant-check.js`。