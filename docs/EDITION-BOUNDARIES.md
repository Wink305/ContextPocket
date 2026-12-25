# 三版边界与共享真值（EDITION-BOUNDARIES）

本文档定义 Quan / Xi / Yuan 三版的定位、依赖方向与共享源码同步门禁。源码真值只有 `shared/`。

## 1. 三版定位

| 版本 | 目录 / 包名 | 定位 | 命令 / MCP 工具 | 核心特点 |
| --- | --- | --- | --- | --- |
| **Quan（权）** | 仓库根 / `context-pocket-quan`（`4.0.0`） | 全功能、强上下文与任务效率、精确命中节点图与关联检索、Agent Team 并发与证据平面 | 41 命令 / 41 工具 | `shared/` 的主要运行宿主；包含完整 `lib/`、M3 并发合并、M4 Evidence Fabric、M5 Exchange Fabric（`proof-packet/v1` experimental）与 M6 默认签名 / `ledger-bundle/v1` / Hai merge 角色门禁地基 |
| **Xi（西，lite）** | `lite/` / `context-pocket-xi`（`4.0.0`） | 轻量、极速写入与读取、准确记录 | 11 命令 / 11 工具 | 只从 `shared/` 同步 7 个基础文件到 `lite/lib/`（`lite/lib` 共 22 个 `.js`；`ledger-bundle.js` 不进 Xi，Lite 包基线以 `lite/tests/metrics.js` 实测为准）；**绝不加载 provider，不新增命令/工具，体积与缓存基线不上漂** |
| **Yuan（元）** | `lang/` / `context-pocket-yuan`（`4.0.0`） | 多口袋工作区、关系账本、工作区级检索与证据协调；必须包含 Quan 全部能力 | 15 命令 / 55 工具（41 个经 `quan-bridge` 委派 Quan 命令） | 经 `lang/lib/quan-bridge.js` + `lang/bin/quan-pocket.js` 复用 Quan CLI/MCP；`lang/lib/` 共 129 个 `.js`（93 shared 副本 + 3 `quan-*` 镜像 + 33 个 Yuan 独有模块），Yuan 独有模块只存在于 `lang/lib/`；WorkBuddy 插件包 `4.0-yuan-wb` 只基于 Yuan，属独立分支与归档，不在本表核心包内 |

> M4 的 Evidence Fabric 入口全部挂在既有 `graph` 子命令（`graph evidence ingest/list`、`graph test-select`、`graph projection`、`graph drift --shape`）与既有 `context_pocket_graph` 的 `action`（`evidence-ingest`、`test-select`、`projection`、`symbol-drift`、`evidence-list`，以及 `drift` + `shape=true`）下，因此三版顶层 `commands` / `tools` 计数保持不变。

## 2. 依赖方向图

```
                 Node 内置模块（fs/path/crypto/worker_threads/...）
                           ▲                 ▲
                           │                 │
                  shared/<core>.js     lang/lib/<yuan-only>.js
                  （唯一真值，93 文件）   （Yuan 独有，不同步到 Quan/Xi）
                    │             │
        sync-core   │             │ 仅允许 require shared 同步副本或 Yuan 独有模块
                    ▼             ▼
        ┌────────────────────┐  ┌──────────────────────────┐
        │ lib/<file>.js      │  │ lang/lib/<file>.js       │  Yuan 同时持有：
        │ Quan lib/ 副本      │  │ Yuan 内 shared 字节级副本 │  shared 副本 + Yuan 独有模块
        └─────────┬──────────┘  └──────────────────────────┘
                  │
                  ├─ sync-yuan-quan.js ──► lang/lib/quan-*.js / lang/bin/quan-pocket.js
                  │
        ┌─────────▼──────────┐
        │ Xi（lite/lib）      │  仅 7 个精简 shared 文件（manifest.targetsByFile 含 lite/lib）
        │ 不 require Quan lib │  不加载 providers/、不 require provider-* / merge-kernel 等
        └────────────────────┘

  providers/cp.symbols（参考 provider）
    └─ 在 worker_threads 内运行，只可 require 非 IO 模块（如 crypto 的哈希接口，或 lib/symbol-extract.js 这类零 fs 共享模块）；
       worker 守卫（provider-worker.js）拦截 fs/child_process/net 及非确定性随机源，provider-host.js 在宿主侧校验输出 ABI / provenance / 强度上限。
```

**硬规则：**
1. `shared/` 是唯一真值。`lib/` 与 `lang/lib/` 中的共享文件全部是 `scripts/sync-core.js --write` 生成的字节级副本，**禁止只手改副本不改 `shared/`**。
2. `shared/` 内任何模块只能 `require` Node 内置模块或 `shared/manifest.json` `files` 列表内的其他模块。禁止反向依赖 `lib/` 独有模块、Yuan 独有模块（如 `relation-ledger.js`、`relation-source.js`、`workspace-graph.js`、`workspace-provider.js`、`workspace-test-select.js`）或 `tests/contracts-40.js`（后者只是 M0 fixture 校验器，不进生产路径）。
3. 被 provider worker 加载的模块（`symbol-extract.js`、`provider-worker.js`）本身及传递依赖**不得 require `fs` / `child_process` 等 IO 模块**，否则会被 worker IO 守卫以 `E_PROVIDER_IO` 拒绝。
4. Yuan 独有模块直接放在 `lang/lib/`，不登记进 `shared/manifest.json`；Quan 侧依赖通过 Yuan 入口模块组合，而不是让 `shared/` 反向引用。

## 3. Xi 共享清单与体积红线

- Xi 同步哪些文件由 `shared/manifest.json` 的 `targetsByFile[file]` 决定（目标数组含 `"lite/lib"` 才同步进 `lite/lib/`；未在 `targetsByFile` 单列的文件回落到 `manifest.targets`，默认三处全同步——因此新增共享文件必须显式登记 `targetsByFile`）。
- M4 新增的 8 个共享文件（`provider-abi.js`、`provider-host.js`、`provider-worker.js`、`symbol-extract.js`、`test-evidence.js`、`test-select.js`、`parallel-projection.js`、`evidence-fabric.js`）全部只映射 `["lib", "lang/lib"]`，**不进入 Xi**。
- Xi 基线门禁：11 命令 / 11 工具、Lite 包 `35` 文件 / `166.1 kB`（`lite/tests/metrics.js` 硬锁，由 `node lite/tests/run.js metrics` 实测通过），不得上漂。

## 4. 门禁命令

```bash
# 写入同步（修改 shared/ 或 lib/help.js 后执行）
node scripts/sync-core.js --write
node scripts/sync-yuan-quan.js --write

# 只读校验
node scripts/sync-core.js
node scripts/sync-yuan-quan.js
npm run verify-shared        # 同步一致性 + lib/lang/lib 未绕过 shared 单独改动 + 依赖边界
npm run lint
npm run verify-eol
node tests/run.js shared
node lite/tests/run.js metrics
```

`npm run verify-shared [baseRef]` 接受一个 git 基准引用（默认 `HEAD`，会同时检查相对该基准的提交差异以及工作区/暂存区差异）：若 `lib/<x>.js` 或 `lang/lib/<x>.js` 出现在 diff 中，而 `shared/<x>.js` 未在同一 diff 中改动，即报错退出。正常修改 `shared/<x>.js` 后跑 `--write` 生成的副本改动因为 `shared/` 同批变更，自然通过。

## 5. 新增共享文件的步骤

1. 把模块写入 `shared/<name>.js`（不得引用 Yuan 独有模块或非 Node 内置包）。
2. 在 `shared/manifest.json` 的 `files` 数组加入 `<name>.js`，并在 `targetsByFile` 显式指定目标目录（`["lib", "lang/lib"]` 或含 `"lite/lib"`，目录名须与 `manifest.targets` 完全一致）。
3. 执行 `node scripts/sync-core.js --write`（若涉及 `help.js` / Quan 委派镜像再执行 `node scripts/sync-yuan-quan.js --write`）。
4. 新增测试文件后在 `tests/run.js` 的 `SUITES` 数组登记，运行 `node tests/run.js shared` 和 `npm run verify-shared` 验证边界与副本一致性。
