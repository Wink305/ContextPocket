# 版本边界

三个版本共用一个内核，共享代码只有一份真值。这页讲清"谁能依赖谁、谁同步到哪里、哪些数字不能漂"。

## 1. 定位

| 版本 | 目录 / 包 | 定位 | 命令 / 工具 | 关键约束 |
|---|---|---|---|---|
| **Quan（泉）** | 仓库根 / `context-pocket-quan` | 全功能单口袋：上下文编译、任务效率、精确图检索、多智能体并发与证据平面 | 41 / 41 | `shared/` 的主要运行宿主；M3 并发、M4 证据、M5 交换、M6 签名与账本包都在这里 |
| **Xi（溪）** | `lite/` / `context-pocket-xi` | 轻量、读写快、记录准 | 11 / 11 | 只同步 7 个基础 shared 文件；不加载 provider、不新增命令或工具；体积与缓存基线不得上漂 |
| **Yuan（渊）** | `lang/` / `context-pocket-yuan` | 多口袋工作区、关系账本、工作区级检索与证据协调 | 15 / 55 | 必须包含 Quan 全部能力；经 `quan-bridge` / `quan-pocket` 委派；Yuan 独有模块只存在于 `lang/lib/` |
| **Hai（海）** | `hai/` | 团队协作 | 暂不可安装 | 4.0 只落地 merge 边界角色门禁与 hub-ready 布局 |
| **插件 `4.0-yuan-wb-v1`** | `integrations/workbuddy/` | WorkBuddy 宿主接入 | 复用 Yuan | 独立版本与归档，**不在核心三包内** |

## 2. 依赖方向

```mermaid
flowchart TD
  N[Node 内置模块<br/>fs / path / crypto / worker_threads]
  S[shared/ 94 文件<br/>唯一真值]
  L[lib/ 106]
  Y[lang/lib/ 130]
  X[lite/lib/ 22]
  Q[lang/lib/quan-*.js<br/>lang/bin/quan-pocket.js]
  P[providers/cp.symbols]
  W[provider-worker 守卫]
  N --> S
  S -->|sync-core| L
  S -->|sync-core| Y
  S -->|sync-core 仅 7 个文件| X
  L -->|sync-yuan-quan| Q
  P -.worker_threads.-> W
  W --> Y
```

## 3. 硬规则

1. `shared/` 是唯一真值。`lib/` 与 `lang/lib/` 的共享文件是 `scripts/sync-core.js --write` 生成的字节级副本，**禁止只手改副本**。
2. `shared/` 内模块只能 `require` Node 内置模块或 `shared/manifest.json` `files` 清单内的其他模块；禁止反向依赖 Quan / Yuan 独有模块或 `tests/contracts-40.js`。
3. 被 provider worker 加载的模块及其传递依赖不得 `require` IO 模块，否则被 worker 守卫以 `E_PROVIDER_IO` 拒绝。
4. Yuan 独有模块直接放 `lang/lib/`，不登记进 `shared/manifest.json`；Quan 侧通过 Yuan 入口组合，而不是让 `shared/` 反向引用。

## 4. Xi 的同步清单与红线

| 项 | 值 |
|---|---|
| 同步进 `lite/lib/` 的 shared 文件 | 7 个：`edition.js`、`fields.js`、`files.js`、`handoff-path.js`、`io.js`、`isolate.js`、`secrets.js` |
| 不进 Xi 的 shared 文件 | 87 个（含 M4 的 `provider-abi.js`、`provider-host.js`、`provider-worker.js`、`symbol-extract.js`、`test-evidence.js`、`test-select.js`、`parallel-projection.js`、`evidence-fabric.js`） |
| `lite/lib/` 的 `.js` 总数 | 22 |
| 能力基线 | 11 命令 / 11 工具 |
| 打包基线 | 35 文件 / 166.6 kB（`lite/tests/metrics.js` 硬锁，`node lite/tests/run.js metrics` 实测） |
| Node | `>=14`（CI 在 14 / 16 上跑 `core` / `zero-write` / `compat`） |

同步规则由 `shared/manifest.json` 决定：`targetsByFile[file]` 的目标数组含 `"lite/lib"` 才同步进 Xi；**未在 `targetsByFile` 单列的文件会回落到默认三处全同步**，所以新增共享文件必须显式登记。

## 5. Yuan 的委派方式

- Yuan CLI `lang/bin/context-pocket-yuan.js` 提供 15 个命令；`pocket <name> <Quan 命令>` 是唯一扇出入口。
- 扇出经 `lang/lib/quan-bridge.js` + `lang/bin/quan-pocket.js` 复用 Quan 的 CLI / MCP 实现，所以 Yuan 不复制 Quan 的命令逻辑，只复制模块。
- MCP 侧 55 工具 = 14 个工作区工具 + 41 个 `context_pocket_pocket_*`。
- `tests/lang.js` 锁住两点：15 ↔ 55 映射不变；`quan-pocket` 需要的每个模块都能从 `lang/lib/` 解析到。任一侧先改或同步副本漏进 `lang/lib/`，门禁即红。

## 6. 打包基线（`npm pack --dry-run` 实测）

| 包 | 文件数 | 体积 |
|---|---:|---|
| Quan 主包 | 179 | 973.0 kB |
| Xi | 35 | 166.6 kB |
| 插件 `4.0-yuan-wb-v1` | 8 | 12.7 kB |
| 插件发布 zip（含内置 Yuan 运行时） | 158 | 929,052 B |

主包基线由 `lite/tests/metrics.js` 硬锁（容差 1%，且不低于 2 kB）；插件基线由 `tests/workbuddy-plugin.js` 锁（±0.2 kB）。改动文档或新增模块后要按实测回填，不要凭感觉改数字。

## 7. 门禁命令

```bash
# 写入同步（改 shared/ 或 lib/help.js 后）
node scripts/sync-core.js --write
node scripts/sync-yuan-quan.js --write

# 只读校验
node scripts/sync-core.js
node scripts/sync-yuan-quan.js
npm run verify-shared          # 同步一致性 + 依赖边界，可传 baseRef
npm run lint
npm run verify-eol
node tests/run.js shared
node lite/tests/run.js metrics
```

`npm run verify-shared [baseRef]` 默认基准 `HEAD`，同时检查提交差异与工作区/暂存区差异：若 `lib/<x>.js` 或 `lang/lib/<x>.js` 出现在 diff 里而 `shared/<x>.js` 没在同一 diff 里改动，就报错退出。

## 8. 新增共享文件的步骤

1. 写入 `shared/<name>.js`（不得引用 Yuan 独有模块或非 Node 内置包）。
2. 在 `shared/manifest.json` 的 `files` 加入 `<name>.js`，并在 `targetsByFile` 显式指定目标（`["lib", "lang/lib"]` 或含 `"lite/lib"`）。
3. 执行 `node scripts/sync-core.js --write`；若涉及 `help.js` 或 Quan 委派镜像，再执行 `node scripts/sync-yuan-quan.js --write`。
4. 新增测试文件在 `tests/run.js` 的 `SUITES` 登记，然后跑 `node tests/run.js shared` 与 `npm run verify-shared`。

## 9. 该用哪个版本

```mermaid
flowchart TD
  Q{需求} -->|只要记录与快速检索| XI[xi]
  Q -->|单项目、完整能力| QUAN[quan]
  Q -->|多服务/多仓库、跨口袋关系| YUAN[yuan]
  Q -->|在 WorkBuddy 宿主里协作| WB[插件 4.0-yuan-wb-v1<br/>基于 yuan]
  Q -->|团队评审队列与 hub merge| HAI[hai：4.0 只有地基]
```

三版共用 v2 口袋格式，**换版本不需要迁移数据**；从 quan 换到 yuan 只是多了一层工作区编排。

> 待补：Yuan 独有模块的逐文件职责清单（当前以 `lang/lib/` 内模块头部注释为准）。
