# ContextPocket 3.5 — Changelog

本文件记录 3.5 家族的发布变更。**3.5 Release 归档已发布**（quan / xi / yuan），包仍未发布到 npm registry。过去版本的详细记录保存在 [`docs/dev-notes/changelog-archive.md`](docs/dev-notes/changelog-archive.md)。

## [3.5] - 2026-12-02

### ContextPocket 3.5 — 从记忆文件到上下文运行时

- **任务上下文编译（quan）**：新增有字符/估算 token 上限的 `pack`，整合 BM25 命中、当前改动文件关联证据、可选关系图邻居，并为证据保留稳定来源引用。
- **可解释审计**：`pack --audit` 展示证据覆盖、预算排除和替补估算；`--trust` 区分显式更正/ADR 取代与建议复核信号。
- **可选语义检索**：`--semantic` / MCP `semantic: true` 显式启用本地 provider，与 BM25 以 RRF 合并。向量只在进程中缓存；默认检索不变，无内置 provider、网络回退或静默降级。
- **时间化主张 IR**：升级为 `memory-ir/2`，将已声明的 `WHEN` 日期投影到主张，记录更正/取代谱系，并检查缺失的结构化来源；Markdown 仍是唯一真相源。
- **记忆质量门禁**：新增只读 review、可选 diff 范围提示和确定性 `review --check`，对结构错误与不受支持的 active 主张给出明确结果。
- **有审批的记忆写回**：ChangeSet 先预览，再按变更 ID 批准；写回校验源文件哈希、执行健康验证，并追加审计记录。
- **回归评测**：加入 golden task 评测，检查必需/禁止证据、过时信号、引用、预算与审计一致性；评测加入 CI，不依赖模型或网络。
- **多口袋工作流（yuan）**：扩展 workspace 知识、审计、地图和复核能力，跨口袋引用持续保留来源坐标。
- **版本线统一**：quan / xi / yuan / hai 的包版本和 edition family 元数据统一至 `3.5`；各 edition 展示版本使用 `3.5-<edition>`。Hai 仍是规划骨架。
- **文档与边界**：重写产品 README、edition README 和 3.5 系列变更说明；明确 provider 模块是可执行本地代码，不构成沙箱。

### 兼容性

- Pocket 目录仍为 `ContextPocket/`，Markdown 仍是真相源。
- 用户 pocket 数据格式仍为 v2；3.5 不要求迁移已有 pocket。
- 缓存和检索排序可能随升级重建；旧版命令别名维持 3.2 起移除的状态。

