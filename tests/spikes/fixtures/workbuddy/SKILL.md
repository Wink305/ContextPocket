---
name: context-pocket
version: 4.0.0-dev
description: Route ContextPocket compile, frame, checkpoint, agent dispatch/merge and proof verification.
---

# ContextPocket Skill（WorkBuddy 插件骨架）

主 Agent：

- 开工前：`preflight` / `pack --compile --backend frame`
- 里程碑：`session checkpoint --record`
- 派发子智能体：`agent dispatch`（给 cap、scope 与最小权限帧）
- 收尾：`agent merge --all` 预览 → 审批 → 落盘
- 对外交换：`proof export` / `proof verify`

子智能体只学三件事：`agent context`、`agent append`、`agent result`。

边界：不接管 WorkBuddy 自身记忆；`.workbuddy-ai/memory` 只作为可选导入素材。
