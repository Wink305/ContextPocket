'use strict';

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { performance } = require('perf_hooks');
const {
  assert,
  test,
  makeLitePocket,
  runCli,
  runCliJson,
  runMcp,
  ROOT,
  MAIN_ROOT,
} = require('./harness');

const liteConstants = require(path.join(ROOT, 'lib', 'constants'));
const mainConstants = require(path.join(MAIN_ROOT, 'lib', 'constants'));
const liteBin = path.join(ROOT, 'bin', 'context-pocket-lite.js');
const mainBin = path.join(MAIN_ROOT, 'bin', 'context-pocket.js');
const mainMcp = path.join(MAIN_ROOT, 'mcp-server.js');
const liteQuery = require(path.join(ROOT, 'lib', 'query'));
const mainQuery = require(path.join(MAIN_ROOT, 'lib', 'query'));

function countCommands(bin, cwd) {
  const result = spawnSync(process.execPath, [bin, 'help', '--json'], { cwd, env: process.env, encoding: 'utf8', timeout: 15000 });
  if (result.error) throw result.error;
  assert.strictEqual(result.status, 0, `help failed for ${bin}: ${result.stderr}`);
  const help = JSON.parse(result.stdout);
  return help.groups.reduce((sum, group) => sum + group.commands.length, 0);
}

function packStats(cwd) {
  const command = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'npm';
  // --loglevel=notice 必须显式给：`npm test --silent` 会往子进程环境注入
  // npm_config_loglevel=silent，内层 npm pack 继承后 notice 行全部静默，
  // 只剩 stdout 一行文件名，下面的正则必然解析失败。显式 CLI 旗标优先于
  // 环境配置，保证套件无论以何种 loglevel 启动都能量到体积。
  const args = process.platform === 'win32'
    ? ['/d', '/s', '/c', 'npm pack --dry-run --loglevel=notice']
    : ['pack', '--dry-run', '--loglevel=notice'];
  const result = spawnSync(command, args, { cwd, env: process.env, encoding: 'utf8', timeout: 60000 });
  if (result.error) throw result.error;
  const output = (result.stdout || '') + '\n' + (result.stderr || '');
  assert.strictEqual(result.status, 0, `npm pack --dry-run failed in ${cwd}: ${output}`);
  const files = /npm notice total files:\s*(\d+)/i.exec(output);
  const size = /npm notice package size:\s*([\d.]+)\s*kB/i.exec(output);
  assert.ok(files, `could not parse "npm notice total files" from npm output:\n${output}`);
  assert.ok(size, `could not parse "npm notice package size" from npm output:\n${output}`);
  return { files: Number(files[1]), sizeKb: Number(size[1]) };
}

function cachedModuleCount(binPath) {
  // 只统计这个包自己的模块。IDE / 运行时可能往 require.cache 里注入 shim
  // （fs 代理、ipc 客户端之类），那些不是本包的重量，算进来会让绝对基线在
  // 本地与 CI 之间漂：同一条锁在 ubuntu runner 上是 17，在注入 shim 的
  // 编辑器里是 21。过滤到项目目录后，两边数的是同一批文件。
  const projectRoot = path.resolve(path.dirname(binPath), '..') + path.sep;
  const script = `require(${JSON.stringify(binPath)});
const root = ${JSON.stringify(projectRoot)};
console.log(Object.keys(require.cache).filter(k => k.startsWith(root)).length);`;
  const result = spawnSync(process.execPath, ['-e', script], { env: process.env, encoding: 'utf8', timeout: 15000 });
  if (result.error) throw result.error;
  assert.strictEqual(result.status, 0, `module-count probe failed for ${binPath}: ${result.stderr}`);
  return Number(result.stdout.trim());
}

function bestStatusMs(bin, cwd) {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    const result = spawnSync(process.execPath, [bin, 'status'], { cwd, env: process.env, encoding: 'utf8', timeout: 15000 });
    const elapsed = performance.now() - start;
    if (result.error) throw result.error;
    assert.strictEqual(result.status, 0, `status cold-start failed for ${bin}: ${result.stderr}`);
    samples.push(elapsed);
  }
  return Math.min(...samples);
}

function bestExactIdMs(search, pocketDir) {
  search(pocketDir, 'T1');
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    search(pocketDir, 'T1');
    samples.push(performance.now() - start);
  }
  // 取最小值而不是中位数：这个量级只有 1–3 ms，中位数容易被一次调度抖动抬高，
  // 把「完整包不得慢过 Lite 2×」的回归锁变成随机红。最小值测的是固有成本。
  return Math.min(...samples);
}

test('Lite metrics stay below the full package and exact T-id search skips unrelated metadata', () => {
  const { projectDir, pocketDir } = makeLitePocket('metrics');
  const liteCoreFiles = liteConstants.LITE_CORE_FILES.length;
  const mainCoreFiles = mainConstants.CORE_FILES.length;
  const liteCommands = countCommands(liteBin, projectDir);
  const mainCommands = countCommands(mainBin, projectDir);
  const liteMcpTools = runMcp(projectDir).tools.length;
  const mainMcpResult = spawnSync(process.execPath, [mainMcp], {
    cwd: projectDir,
    env: process.env,
    input: [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      '',
    ].join('\n'),
    encoding: 'utf8',
    timeout: 15000,
  });
  if (mainMcpResult.error) throw mainMcpResult.error;
  assert.strictEqual(mainMcpResult.status, 0, `main MCP exited ${mainMcpResult.status}: ${mainMcpResult.stderr}`);
  const mainMcpResponses = mainMcpResult.stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  assert.strictEqual(mainMcpResponses.length, 2, `unexpected main MCP output: ${mainMcpResult.stdout}`);
  const mainMcpTools = mainMcpResponses[1].result.tools.length;

  const litePack = packStats(ROOT);
  const mainPack = packStats(MAIN_ROOT);
  const liteModules = cachedModuleCount(liteBin);
  const mainModules = cachedModuleCount(mainBin);
  const liteColdMs = bestStatusMs(liteBin, projectDir);
  const mainColdMs = bestStatusMs(mainBin, projectDir);

  fs.writeFileSync(
    path.join(pocketDir, 'preferences.md'),
    '# Preferences · T1\n' + Array.from({ length: 5000 }, (_, i) => '- preference entry ' + i + ' with descriptive words').join('\n') + '\n',
    'utf8'
  );
  const liteExactIdMs = bestExactIdMs(liteQuery.searchAny, pocketDir);
  const mainExactIdMs = bestExactIdMs((dir, keyword) => mainQuery.searchAny(dir, keyword, { useIndex: false }), pocketDir);

  const measured = [
    ['core files', liteCoreFiles, mainCoreFiles, 5, 10],
    ['CLI commands', liteCommands, mainCommands, 11, 41],
    ['MCP tools', liteMcpTools, mainMcpTools, 11, 41],
    // 3.7 工作树：增加 Quan 的项目规则、场景分析和记忆诊断模块、
    // Yuan 的 Quan bridge/sync 脚本、handoff 文档与 edition README。
    // Lite 侧不变；主包文件数按 npm pack --dry-run 实测回填。
    // 103 → 104：3.8 P0 探针新增 scripts/bench-graph.js（scripts/ 在打包白名单里）。
    // 104 → 109：3.8 图存储接主线，lib/ 发布 graph-primitives / merkle / graph-store /
    // graph-store-bridge / derive-blocks 五个模块（shared/ 真值仍不进 tarball）。
    // 109 → 110：receipt v2 接进 compileContract，lib/ 与 lang/lib 各多一份 graph-receipt.js
    // （主包只多 lib 那一份；Xi 不进，所以 Lite 侧基线不动）。
    // 110 → 111：scripts/dualrun-workspace.js（双跑对照脚本，scripts/ 在打包白名单里）。
    // 111 → 113：docs/ARCHITECTURE.md 加入 package.json.files 白名单（架构总览），
    // 新建 docs/README.md 文档入口索引（README  basename 被 npm 自动纳入 tarball）。
    // 34 → 35：3.9 M1 的 lib/fastlane.js 进包（尾部窗口读取与一次追加）。
    // 这是功能变化，不是文档浮动；tests/fastlane.js 不在白名单里，不计入。
    // 113 → 114：3.9 M2 快档 lib/graph-retrieval.js 进包（定位表与过滤名单）。
    // 114 → 115：3.9 M2 Capsule lib/context-capsule.js 进包（生成 / 展开 / 校验）。
    // 两者都只多 lib/ 这一份：lang/lib 是 Yuan 的独立发行物，不在主包白名单里；
    // Xi 侧没有这两个模块，所以 Lite 文件数不动。
    // 115 → 117：3.9 M3 的 lib/file-relations.js（relation-source/v1 派生）与
    // lib/distill-candidate.js（distill-candidate/v1 候选与 ChangeSet 提案）进包；
    // 同样只多 lib/ 两份，Xi 与 Lite 不动。
    // 117 → 124：3.10 的 lib/memory-lifecycle.js、lib/belief.js、lib/capsule-diff.js、
    // lib/dedupe.js、lib/task-outcome.js、lib/invariant-check.js 与 lib/scenario-overlay.js
    // 进主包；只多 lib/ 七份，Xi 与 Lite 不动。
    // 124 → 132：4.0 M1 新增 8 个 lib 模块（context-intent / link / cache / model-profile /
    // cover / frame / layout / compiler）；Xi 与 Lite 基线不动。
    // 132 → 134：M2 task-state 与 continuity 只进入 Quan/Yuan；Xi 与 Lite 不动。
    // 134 → 135：M2 session capsule 便携格式模块只进入 Quan/Yuan。
    // 135 → 136：M2 session kernel 模块只进入 Quan/Yuan。
    // 136 → 143：M3 Concurrency Fabric 新增 7 个 lib 模块（actor / agent-cap /
    // agent-journal / merge-kernel / merge-ledger / conflict-node / agent-merge），
    // 同样只进入 Quan/Yuan，Xi 与 Lite 基线不动。
    // 143 → 155：M4 Evidence Fabric 新增 8 个 lib 模块与 scripts/verify-shared.js，
    // 外加 providers/ 目录 3 个文件，共 12 个新文件只进主包；Lite 35 与 Xi 基线不动。
    // 155 → 162：4.0 M5 Exchange Fabric 新增 4 个 lib 模块（proof-select / proof-packet /
    // proof-verify / proof-import）、单文件离线验证器 tools/verify-proof.js、构建脚本
    // scripts/build-verify-proof.js 与公开向量生成器 scripts/generate-m5-vectors.js；
    // 均只进 Quan/Yuan 主包侧，Xi 与 Lite 35 基线不动。
    // 163 → 165 / 949.3 → 960.9：4.0-yuan-wb 新增 lib/council-minutes.js 与
    // scripts/release-workbuddy.js（均只进 Quan/Yuan 主包，Xi 与 Lite 35 基线不动）；
    // 按 npm pack --dry-run 实测回填，容差 1% 不动。
    // 165 → 179：4.0-v1 文档原地重写后，docs/ 的 QUICKSTART / CONCEPTS / CLI-AND-MCP /
    // EDITION-BOUNDARIES / CONTEXT-FABRIC（含各自 .en.md）与 docs/README.en.md、
    // docs/ARCHITECTURE.en.md、docs/format-spec.en.md 进白名单，根 CHANGELOG.en.md 随包；
    // 草稿 docs/4.0.a/ 与 README.4.0.a* 已删除。Xi 与 Lite 35 基线不动。
    ['package files', litePack.files, mainPack.files, 35, 179],
    ['cold-start module count', liteModules, mainModules, 20, null],
    // 475.4 / 82：README 收缩后是 453.9 / 77；新增 scripts/release.js（发版自动化）、
    // 3.0 转正文档、benchmark 脚本、shared/rank.js、shared/mcp-runtime.js、
    // shared/graph-core.js 与记忆沉淀的 lib/knowledge*.js 后按实测回填。
    // 3.3 加入首用引导和 Agent 写入契约后按 npm pack --dry-run 实测回填：
    // Archive sizes follow the rewritten 3.5 edition docs and current context-runtime features.
    // Baselines reflect the current npm pack dry-run contents and compressed sizes.
    // 482.9 → 496.8：docs/ROADMAP.md 按 Xi / Quan / Yuan 三个版本重写（28.8 kB → 51.0 kB）。
    // 496.8 → 505.2：同一份路线图补回每版「目标」「不做什么」、§2 问题诊断表与 §4.2 依赖表，
    // 并把规范化规则、增量流程、Merkle、损坏矩阵、IR 字段与算子、传播真值表、overlay 算子、
    // provider 一致性套件、证明包结构写成可实现的规格（51.0 kB → 72.5 kB）。
    // 文档是打包白名单里的文件，tarball 相应上涨；文件数未变（103）。
    // 505.2 → 509.6：3.8 探针的 scripts/bench-graph.js（唯一进白名单的探针文件）。
    // 509.6 → 514.8：同一探针补块级派生（blocks/units/单块与闭包场景、解析缓存），
    // ROADMAP 的 3.8 状态段随之变长。只动探针与文档，运行时依赖没变。
    // 514.8 → 560.4：图存储接主线，lib/ 发布 graph-primitives / merkle /
    // graph-store / graph-store-bridge / derive-blocks（压缩后约 +45.6 kB）。
    // 560.4 → 565.8：缓存图改为带快照（Evidence 节点），working-tree 增加
    // 一次 `git status` 的轻量身份检查；bridge 与文档同步变长。
    // 565.8 → 566.1：ROADMAP / DECISIONS / GRAPH-VERIFICATION 补快照与探针口径。
    // 566.1 → 566.2：lib/help.js 的 graph 摘要补 stats / merkle 与双缓存口径
    // （同步到 lang/lib/quan-help.js，主包只涨这一行文本；文件数不变）。
    // 566.2 → 566.6：COMPATIBILITY.md 补 Yuan 的 12 ↔ 48 命令面映射规则。
    // 566.6 → 567.0：shared/derive-blocks.js 增加 degradedHome()（非规范 ADR
    // 标题整文件退化时仍认领 ADR 节点），修复带 ADR 口袋无法 rebuild 的回归。
    // 567.0 → 569.1：node-graph/v4 落地后，ROADMAP 补状态注记、把现行契约的
    // schema 标识改成 v4、3.12 的破坏性变更重编为 v5，并按 v4 重填 §6.6 与
    // §13.1 的实测数字。只动文档，文件数不变。
    // 134.9 → 138.3：Xi 落地 3.8 声明范围内的 `graph --as-of`（轮次时间切片）与遍历
    // 预算上报（visitedNodes / visitedEdges）。进包的是 links.js 的 activeAtAsOf /
    // asOfGraphView、CLI 与 MCP 两侧的切片接线，共约 227 行；tests/ 不在白名单内。
    // 涨的是功能本身，不是文档浮动，所以这次上调基线而不是放宽容差。
    // 569.1 → 576.8：receipt v2 接进 compileContract（graph-receipt.js 进 lib/，
    // 内嵌回执多出 graphRoot / leafCount / proofs），文件数 109 → 110。
    // 这是功能与产物变化，不是文档浮动，同样上调基线、不动容差。
    // 576.8 → 583.0：双跑脚本进包（约 6.2 kB 压缩后）。同属功能与产物变化，
    // 上调基线、不动容差。
    // 583.0 → 583.3：工作区图切到 v5（v4 投影 + 注记层），双跑脚本从「legacy vs v4」
    // 改成「工作区图 vs 每口袋投影」。净增不到 1 kB —— 换的是词汇，不是体量。
    // 583.3 → 606.1：docs/ARCHITECTURE.md（39.6 kB 原文）与 docs/README.md（4.5 kB）
    // 进包，Markdown 压缩后净增约 22.8 kB；只动文档，运行时依赖没变。
    // 138.3 → 149.1：3.9 M1 的 lib/fastlane.js（追加快路径 + 结构索引 + Tail / Exact
    // 两条读路径）进包，writer.js / query.js 接上后同步变长。属于功能变化，
    // 上调基线、不动容差。
    // 606.1 → 613.3：3.9.1 的 scanAll 子串必要条件预筛与字段级懒分词（shared/indexer.js）
    // 进包，Lite 现场扫描同步采用同一判定（lite/lib/search.js）；属于功能变化。
    // 149.1 → 158.5：3.9 §4.3C 的 Streaming Read 进包 —— parser.js 把行状态机抽成
    // createLogParser（parseLogText 变成它的薄包装），fastlane.js 增加按字节分块、
    // 带扫描审计的单遍读取，search / why / deriveLinks 三条全局读改走流式。
    // 158.5 → 164.7：3.9 §4.3E / §4.4 —— links.js 增加 resolveNodeId / neighborView
    // （单跳邻接与节点名解析），bin 与 mcp 两侧接线，help 的 graph 段补 --from 契约；
    // shared/parser.js 的解析缓存键换成内容哈希（多一个 crypto 引用与签名函数）。
    // 涨的是功能与随之而来的注释，不是文档浮动；上调基线、不动容差。
    // 613.3 → 619.5：同一轮里主包也涨 —— shared/parser.js 的解析缓存改内容哈希后
    // 同步到 lib/ 与 lang/lib/ 两份副本，CHANGELOG 同时补了 §4.3E / §4.4 两节。
    // 619.5 → 627.9：3.9 M2 Gate C —— shared/graph-query.js 增加 Query IR 六阶段
    // 执行器与八命名查询纯逻辑层（full-scan-reference 真值路径，不读索引仓），
    // 经 sync-core 同步到 lib/ 与 lang/lib/ 两份副本进主包；Xi 侧无 graph-query，
    // 故 Lite 基线不变。涨的是功能代码与注释，上调基线、不动容差。
    // 627.9 → 629.8：3.9 M2 Gate C 接线 —— bin/context-pocket.js 的 graph 七个
    // 命名查询子动作、mcp-server.js 的 context_pocket_graph 七个新 action、
    // lib/help.js 补 graph 用法与工具描述（执行器本身已在上条计入，这次只涨接线）；
    // Yuan 镜像经 sync-yuan-quan 同步同一份 bin 与帮助。文件数不变（113），
    // Xi 侧无接线故基线不动。涨的是功能代码，上调基线、不动容差。
    // 629.8 → 649.2：3.9 M2 后半 —— 快档 lib/graph-retrieval.js（定位表 + 过滤名单）
    // 与 Capsule lib/context-capsule.js（生成 / 展开 / 双预算 / 自校验）进包；
    // bin/context-pocket.js 的 --capsule 分支、mcp-server.js 的 capsule 动作、
    // lib/help.js 的用法与工具描述同步变长。文件数 113 → 115（只多 lib/ 两份），
    // Yuan 副本与 Xi 不进主包，Lite 侧基线不动。涨的是功能代码与注释，上调基线、不动容差。
    // 649.2 → 671.3：3.9 M3 —— lib/file-relations.js 与 lib/distill-candidate.js 进包，
    // bin/context-pocket.js（distill 候选 / 回滚、graph relations）、mcp-server.js 与
    // lib/help.js 同步变长；文件数 115 → 117，只多 lib/ 两份，Lite 侧基线不动。
    // 164.7 → 165.8 / 671.3 → 680.9：3.9.6 M5 定版同步 —— CHANGELOG 新增 [3.9.6] 段，
    // COMPATIBILITY / FAQ / MIGRATION 补 3.9 兼容与回滚说明，这些 Markdown 都在打包白名单里；
    // 无新增运行时模块，文件数仍 35 / 117。基线按 npm pack --dry-run 实测回填，容差 1% 不变。
    // 680.9 → 685.9 → 686.5：3.9.6 补一跳邻接接入（shared/graph-query.js 含 path BFS、
    // graph-retrieval.js、graph-store-bridge.js 同步到 lib/ 与 lang/lib/）及
    // CHANGELOG / BENCH / PLAN 文档；无新增运行时模块，文件数仍 35 / 117，Lite 基线
    // 165.8 不变；按 npm pack 实测回填。
    // 686.5 → 730.2：3.10 七个 shared 模块同步进 lib/，bin/context-pocket.js、
    // mcp-server.js 与 lib/help.js 接线变长；docs/contracts 新契约文档也随包发布。
    // 按 npm pack 实测回填，容差不变。
    // 730.2 → 739.5：3.9.7 把原 3.10 规划折进 3.9 系列并同步全部文档
    // （README / CHANGELOG / ROADMAP / ARCHITECTURE / PLAN / 契约头部等）；
    // 无新增运行时模块，文件数 124；按 npm pack 实测回填，Xi 侧 165.8 不变。
    // 739.5 → 739.6 / 165.8 → 166.1：3.9.7 正式发布文档同步（三版本家族说明、
    // SECURITY 稳定版本表、Xi / Yuan 更新日志补 3.9.7 段）；仍无新增运行时模块，
    // 按 npm pack 实测回填，容差不变。
    // 739.6 → 768.3：4.0 M1 编译器/覆盖/布局/帧模块与 CLI/MCP 接线进主包；Xi 基线 166.1 不变。
    // 768.3 → 781.2：M2 task-state 与 continuity 运行时模块加入 Quan/Yuan；Xi 基线 166.1 不变。
    // 781.2 → 795.7：M2 session-capsule 与 session-kernel 运行时模块加入 Quan/Yuan；Xi 基线 166.1 不变。
    // 795.7 → 846.9 → 849.5 → 851.5：M3 的 7 个并发/合并运行时模块、CLI/MCP 接线与帮助文本进入主包；
    // 按 npm pack 实测回填，Xi 基线 166.1 不变。
    // 851.5 → 896.3：M4 的 8 个 lib 模块、内置 cp.symbols provider 与 verify-shared 脚本进主包；
    // Lite / Xi 基线 166.1 kB 不变，按 npm pack 实测回填，容差 1% 不动。
    // 896.3 → 934.5：M5 proof-* 运行时模块、单文件 verifier、向量生成器、CLI/MCP/help 接线与同步文档进主包；
    // 按 npm pack --dry-run 实测回填，Lite / Xi 基线 166.1 kB 与容差 1% 不动。
    // 934.5 → 949.3 / 162 → 163、166.1 → 166.3：4.0.0 M6 新增 lib/ledger-bundle.js（六段账本导出与离线验证）、
    // 默认签名 / Hai merge 角色门禁代码、4.0.0 版本与发布文档（CHANGELOG / README / CONTEXT-FABRIC 等）进主包；
    // ledger-bundle.js 不进 Xi，Xi 仅 README / CHANGELOG 文本微涨。按 npm pack --dry-run 实测回填，容差 1% 不动。
    // 960.9 → 975.8 / 166.3 → 166.7：4.0-v1 文档原地重写（新增中英文现行文档与根 CHANGELOG.en.md 进包、
    // 草稿删除）按 npm pack --dry-run 实测回填；Xi 仅 CHANGELOG 文本微涨，容差 1% 不动。
    ['package size kB', litePack.sizeKb, mainPack.sizeKb, 166.7, 975.8],
  ];
  for (const [label, liteValue, mainValue, expectedLite, expectedMain] of measured) {
    assert.ok(liteValue < mainValue, `${label}: Lite ${liteValue} must be below full ${mainValue}`);
    if (expectedLite !== null) {
      if (label === 'package size kB') {
        // 体积是压缩后的 tarball 大小，README / CHANGELOG / SKILL 这类文本改动就会让它
        // 浮动零点几 kB —— 逐次追基线是白费劲（同一版里连追了三次）。所以容差按
        // 百分比给：1%，且不低于 2 kB。400 kB 的包涨 4 kB（1%）才红，真膨胀挡得住；
        // 写一段文档导致的 1-2 kB 浮动不会。基线随每次定版更新，容差不用动。
        const tol = (expected) => Math.max(2.0, expected * 0.01);
        assert.ok(Math.abs(liteValue - expectedLite) <= tol(expectedLite), `${label}: Lite baseline ${expectedLite} kB drifted to ${liteValue} kB`);
      } else {
        assert.strictEqual(liteValue, expectedLite, `${label}: Lite absolute value drifted`);
      }
    }
    if (expectedMain !== null) {
      if (label === 'package size kB') {
        const tol = (expected) => Math.max(2.0, expected * 0.01);
        assert.ok(Math.abs(mainValue - expectedMain) <= tol(expectedMain), `${label}: full baseline ${expectedMain} kB drifted to ${mainValue} kB`);
      } else {
        assert.strictEqual(mainValue, expectedMain, `${label}: full absolute baseline drifted`);
      }
    }
  }

  // 冷启动是 ~100ms 量级的 Node 进程启动，best-of-5 仍受调度噪声影响：两包差值
  // （Lite 少载 8 个模块）与噪声同量级，严格 < 会在亚毫秒抖动下随机变红。
  // 结构性「Lite 更轻」由上面的模块数锁（17 < 25）硬保证；这里只挡显著回归
  // （比如 Lite 误载完整包索引），给 15% 噪声带宽，不再逐毫秒较真。
  assert.ok(liteColdMs < mainColdMs * 1.15,
    `cold status startup (best-of-5): Lite ${liteColdMs.toFixed(1)} ms must stay within 1.15x full ${mainColdMs.toFixed(1)} ms (module count is the hard lighter-than lock)`);
  // P2 回移后两包的精确 T-id 扫描都只读轮次日志，5000 行偏好不再拖累完整包，
  // 旧「Lite 必须更快」的排序锁失去前提（那是完整包还先解析全部元数据时的对照）。
  // 改锁单向带宽：完整包不得慢过 Lite 的 2×。谁把捷径退回 collectDocs 之后，
  // 5000 行偏好会让完整包慢到 Lite 的 ~6×，当场红；完整包正常比 Lite 快不会误报。
  //
  // 3.9 M0 补一条绝对差出口：这两个数常年在 0.5–1.2 ms，而 best-of-5 也压不住
  // 调度噪声 —— 机器上有并发负载时实测出现过 1.2 ms vs 0.6 ms 的误红（空载 3/3 绿）。
  // 亚毫秒区间里比值由噪声决定，不是代码决定的。要抓的回归是「退回全量解析」，
  // 它给的是 ~6× 与 +2.5 ms 量级的绝对差；1.5 ms 的绝对差出口在任一实测档位下
  // 都够不到那个量级，所以这不是放宽门禁，是承认测量分辨率。
  const exactIdGapMs = mainExactIdMs - liteExactIdMs;
  assert.ok(mainExactIdMs < liteExactIdMs * 2 || exactIdGapMs <= 1.5,
    `exact T-id search (best-of-5): full scan ${mainExactIdMs.toFixed(1)} ms must stay below 2x Lite ${liteExactIdMs.toFixed(1)} ms, or within 1.5 ms of it (both skip unrelated metadata)`);
  console.log(`  metrics: modules Lite ${liteModules} / full ${mainModules}; cold status best-of-5 Lite ${liteColdMs.toFixed(1)} ms / full ${mainColdMs.toFixed(1)} ms; exact T-id best-of-5 Lite ${liteExactIdMs.toFixed(1)} ms / full scan ${mainExactIdMs.toFixed(1)} ms`);
});
