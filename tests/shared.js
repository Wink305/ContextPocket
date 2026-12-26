'use strict';

/**
 * 3.0 家族一致性锁：
 *   - shared/ 是跨版本核心的唯一真值，lib/ 与 lite/lib/ 必须逐字一致
 *   - 四个版本的包名 / 版本线 / 可安装状态必须与规划一致
 * 漂开时只报红，不自动改文件；修复用 `node scripts/sync-core.js --write`。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { assert, test, ROOT } = require('./harness');

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'manifest.json'), 'utf8'));

test('shared core: every edition carries a byte-identical copy', () => {
  assert.ok(Array.isArray(manifest.files) && manifest.files.length >= 5,
    'shared/manifest.json 的 files 太少，像是清单失效');
  assert.ok(Array.isArray(manifest.targets) && manifest.targets.length >= 2,
    'shared/manifest.json 必须覆盖 quan 与 xi 两个目标');

  const targetsFor = (file) => (manifest.targetsByFile && manifest.targetsByFile[file]) || manifest.targets;
  for (const file of manifest.files) {
    const targets = targetsFor(file);
    assert.ok(Array.isArray(targets) && targets.length > 0, 'shared/' + file + ' 没有同步目标');
    for (const target of targets) {
      const canonical = path.join(ROOT, 'shared', file);
      const copy = path.join(ROOT, target, file);
      assert.ok(fs.existsSync(canonical), 'shared/' + file + ' 缺失');
      assert.ok(fs.existsSync(copy), target + '/' + file + ' 缺失');
      assert.ok(fs.readFileSync(canonical).equals(fs.readFileSync(copy)),
        target + '/' + file + ' 与 shared/' + file + ' 漂开；跑 node scripts/sync-core.js --write');
    }
  }

  for (const file of Object.keys(manifest.targetsByFile || {})) {
    assert.ok(manifest.files.includes(file), 'targetsByFile 里的 ' + file + ' 不在 files 清单里');
  }
});

test('shared core: pure links and budget stay free of cache and edition modules', () => {
  const linksCore = fs.readFileSync(path.join(ROOT, 'shared', 'links-core.js'), 'utf8');
  for (const banned of ["require('./query')", "require('./core')", "require('./constants')", 'writeAtomic']) {
    assert.ok(!linksCore.includes(banned), 'links-core 不能依赖 ' + banned + '：纯派生层必须可被 yuan 直接复用');
  }
  const budget = fs.readFileSync(path.join(ROOT, 'shared', 'budget.js'), 'utf8');
  assert.ok(!/require\(/.test(budget), 'budget 必须是零依赖纯函数');
  const files = fs.readFileSync(path.join(ROOT, 'shared', 'files.js'), 'utf8');
  assert.ok(!/require\(/.test(files), 'files 必须是零依赖纯函数');
  const rank = fs.readFileSync(path.join(ROOT, 'shared', 'rank.js'), 'utf8');
  assert.ok(!/require\(/.test(rank), 'rank 必须是零依赖纯函数，quan / yuan 才能共用同一份公式');
  const runtime = fs.readFileSync(path.join(ROOT, 'shared', 'mcp-runtime.js'), 'utf8');
  assert.ok(!/require\(/.test(runtime), 'mcp-runtime 必须只依赖 Node 内建能力，保持零 require');
});

test('shared core: the sync script stays wired to the same manifest', () => {
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'sync-core.js'), 'utf8');
  assert.ok(script.includes("path.join(ROOT, 'shared')"), 'sync-core.js 必须从 shared/ 读真值');
  assert.ok(script.includes("--write"), 'sync-core.js 必须提供 --write 修复路径');
  assert.ok(script.includes('manifest.targets'), 'sync-core.js 必须按 manifest 同步，不能写死版本目录');
});

test('Yuan Quan runtime mirror is checked by its deterministic sync script', () => {
  const script = path.join(ROOT, 'scripts', 'sync-yuan-quan.js');
  const result = execFileSync(process.execPath, [script], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(result, /sync-yuan-quan: ok/);
});

test('shared core: dependency boundary (invariant 13) stays inside manifest or Node builtins', () => {
  const Module = require('module');
  const builtins = new Set(Module.builtinModules.map((m) => m.replace(/^node:/, '')));
  const manifestSet = new Set(manifest.files);
  const yuanOnlyDir = path.join(ROOT, 'lang', 'lib');
  const yuanOnly = new Set(fs.readdirSync(yuanOnlyDir).filter((name) => {
    if (!name.endsWith('.js')) return false;
    return !fs.existsSync(path.join(ROOT, 'lib', name));
  }));

  for (const file of manifest.files) {
    const full = path.join(ROOT, 'shared', file);
    const text = fs.readFileSync(full, 'utf8');
    assert.ok(!text.includes('contracts-40'), 'shared/' + file + ' 不能 require fixture 校验器 tests/contracts-40.js');
    for (const onlyName of yuanOnly) {
      const stem = './' + onlyName.replace(/\.js$/, '');
      assert.ok(!text.includes("require('" + stem + "')") && !text.includes('require("' + stem + '")'),
        'shared/' + file + ' 不能依赖 Yuan 独有模块 ' + onlyName);
    }
    const re = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      const spec = match[1];
      if (spec.startsWith('.')) {
        const resolvedAbs = path.resolve(path.dirname(full), spec);
        const relToShared = path.relative(path.join(ROOT, 'shared'), resolvedAbs).split(path.sep).join('/');
        assert.ok(!relToShared.startsWith('..') && !path.isAbsolute(relToShared),
          'shared/' + file + ' 的相对依赖逃出 shared/: ' + spec);
        const normalized = relToShared.endsWith('.js') ? relToShared : relToShared + '.js';
        assert.ok(manifestSet.has(normalized),
          'shared/' + file + ' 依赖的 ' + spec + '（即 ' + normalized + '）不在 shared/manifest.json 内');
      } else {
        const bare = spec.replace(/^node:/, '').split('/')[0];
        assert.ok(builtins.has(bare), 'shared/' + file + ' 引用了非内置模块 ' + spec);
      }
    }
  }

  // Yuan 新增的 M4 独有模块必须只出现在 lang/lib/
  for (const ownFile of ['workspace-provider.js', 'workspace-test-select.js']) {
    assert.ok(fs.existsSync(path.join(yuanOnlyDir, ownFile)), '缺少 lang/lib/' + ownFile);
    assert.ok(!manifestSet.has(ownFile), ownFile + ' 是 Yuan 独有模块，不能进入 shared/manifest.json');
    assert.ok(!fs.existsSync(path.join(ROOT, 'lib', ownFile)), ownFile + ' 不应同步到 Quan lib/');
    assert.ok(!fs.existsSync(path.join(ROOT, 'lite', 'lib', ownFile)), ownFile + ' 不应同步到 Xi lite/lib/');
  }

  // 不变量脚本本身可通过
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-shared.js')], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /verify-shared ok/);
});


test('4.0-v1 family: package names, version lines and installability are declared', () => {
  const editions = [
    ['package.json', 'context-pocket-quan', 'stable', '4.0-v1'],
    ['lite/package.json', 'context-pocket-xi', 'stable', '4.0-v1'],
    ['lang/package.json', 'context-pocket-yuan', 'stable', '4.0-v1'],
    ['hai/package.json', 'context-pocket-hai', 'planned', '3.8'],
  ];

  for (const [rel, name, state, version] of editions) {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    assert.strictEqual(pkg.name, name, rel + ' 的包名必须是 ' + name);
    assert.strictEqual(pkg.version, version, rel + ' 的版本号漂开');
    if (state === 'stable') {
      assert.ok(pkg.bin && pkg.bin[name], rel + ' 必须暴露 ' + name + ' 命令');
      assert.ok(Object.keys(pkg.bin).length >= 2, rel + ' 必须同时暴露 CLI 与 MCP 入口');
    } else if (state === 'preview') {
      assert.strictEqual(pkg.private, true, rel + ' 在发布前必须标记 private');
      assert.ok(pkg.bin && pkg.bin[name], rel + ' 预览版也要暴露 ' + name + ' 命令');
      assert.ok(pkg.bin[name + '-mcp'], rel + ' 预览版也要暴露 MCP 入口');
    } else {
      assert.strictEqual(pkg.private, true, rel + ' 在发布前必须标记 private');
      assert.ok(!pkg.bin, rel + ' 还没有可安装命令，不能声明 bin');
    }
  }

  // 三个可运行版本的 version --json 必须报同一个 edition 字段
  const bins = [
    ['bin/context-pocket.js', 'quan'],
    ['lite/bin/context-pocket-lite.js', 'xi'],
    ['lang/bin/context-pocket-yuan.js', 'yuan'],
  ];
  for (const [bin, edition] of bins) {
    const info = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, bin), 'version', '--json'], {
      encoding: 'utf8', env: process.env,
    }));
    assert.strictEqual(info.edition, edition, bin + ' 的 version --json 必须带 edition=' + edition);
    assert.strictEqual(info.display, '4.0-' + edition + '-v1', bin + ' 的展示版本漂开');
  }
});

test('4.0.0 family: install docs match the shipped bins and unpublished registry status', () => {
  const editions = [
    {
      pkg: 'package.json',
      docs: ['README.md', 'README.zh-CN.md'],
      changelog: 'CHANGELOG.md',
      bins: ['context-pocket-quan', 'context-pocket-quan-mcp'],
    },
    {
      pkg: 'lite/package.json',
      docs: ['lite/README.md'],
      changelog: 'CHANGELOG.md',
      bins: ['context-pocket-xi', 'context-pocket-xi-mcp'],
    },
    {
      pkg: 'lang/package.json',
      docs: ['lang/README.md'],
      changelog: 'CHANGELOG.md',
      bins: ['context-pocket-yuan', 'context-pocket-yuan-mcp'],
    },
  ];

  for (const edition of editions) {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, edition.pkg), 'utf8'));
    assert.deepStrictEqual(Object.keys(pkg.bin).sort(), [...edition.bins].sort(),
      edition.pkg + ' 不能重新声明已移除的旧命令别名');
    assert.ok(pkg.files.includes(edition.changelog),
      edition.pkg + ' 必须把对应版本的更新日志包含在发布包中');

    for (const [name, rel] of Object.entries(pkg.bin)) {
      assert.ok(fs.existsSync(path.join(ROOT, path.dirname(edition.pkg), rel)),
        edition.pkg + ' 的 bin.' + name + ' 指向不存在的 ' + rel);
      assert.ok(pkg.files.some((entry) => entry === rel || (entry.endsWith('/') && rel.startsWith(entry))),
        edition.pkg + ' 的 files 白名单没有覆盖 bin.' + name + '（' + rel + '）');
    }

    for (const doc of edition.docs) {
      const text = fs.readFileSync(path.join(ROOT, doc), 'utf8');
      assert.ok(text.includes('npm link'), doc + ' 必须给出本地 link 安装方式');
      for (const name of edition.bins) {
        assert.ok(text.includes(name), doc + ' 没有说明实际命令 ' + name);
      }
      assert.ok(!/^\s*npm install -g context-pocket-(?:quan|xi|yuan)\s*$/m.test(text),
        doc + ' 不能把尚未发布的 registry 包写成可直接安装的命令');
      assert.ok(/never been published to the npm registry|一次都没有发布到 npm registry|尚未发布到 npm/.test(text),
        doc + ' 必须如实说明尚未发布到 npm registry');
      assert.ok(!text.includes('canonical command plus its legacy aliases')
        && !text.includes('会注册正式命令和旧名别名'),
        doc + ' 仍在声称 npm link 会注册旧别名');
    }
  }
});

test('bootstrap docs distinguish entrypoint no-op, Pocket preservation and hub registration', () => {
  const contracts = [
    ['README.md', /existing Pocket as a successful no-op \(exit 0\)/, /Pocket files and history are not overwritten/, /--no-hub/, /Later writes may still register or update/],
    ['README.zh-CN.md', /成功的幂等跳过（退 0）/, /Pocket 文件与历史不会被覆盖/, /--no-hub/, /后续写入仍可能登记或更新/],
    ['SKILL.md', /skips registration for that bootstrap call only/, /Later writes such as `log append` may still register or refresh/, /CONTEXTPOCKET_HOME/],
    ['SKILL-advanced.md', /CLI\/MCP idempotent no-op: exit 0/, /leaves every Pocket file unchanged/, /--no-hub/, /Later writes may still register or refresh/],
    ['docs/FAQ.md', /Pocket 文件一个字节都不改/, /默认仍会更新用户 hub 登记/, /--no-hub/],
    ['docs/MIGRATION.md', /保持 Pocket 文件不变/, /默认仍会更新用户 hub 登记/, /库层 `lib\/bootstrap\.js` 仍然是遇到已存在目录直接抛错/],
    ['lite/README.md', /exits 0 without changing any Pocket file/, /direct library call refuses to overwrite/],
    ['lite/SKILL.md', /CLI\/MCP exit 0 without changing an existing Pocket/, /direct library call refuses overwrite/],
  ];

  for (const [rel, ...anchors] of contracts) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const anchor of anchors) {
      assert.ok(anchor.test(text), rel + ' 的 bootstrap 契约漂开：' + anchor);
    }
  }

  const advanced = fs.readFileSync(path.join(ROOT, 'SKILL-advanced.md'), 'utf8');
  assert.ok(!/bootstrap run twice[^\n]*writes nothing/.test(advanced),
    '重复 bootstrap 默认可能更新 hub，不能写成绝对 writes nothing');
});

test('agent write docs keep User/Action, paths, when and state Summary semantics aligned', () => {
  const full = fs.readFileSync(path.join(ROOT, 'SKILL.md'), 'utf8');
  assert.match(full, /Always pass the user's own words and a concrete Action/);
  assert.match(full, /<操作> <仓库相对文件路径> — <做了什么>/);
  assert.match(full, /still saves the turn so P0 history is not lost/);
  assert.match(full, /then run `verify` \/ `context_pocket_verify` again/);
  assert.match(full, /Pass `--when` only when the user said a different time/);
  assert.match(full, /\*\*replaces the entire current-state `state\.md` Summary section by default\*\*/);
  assert.match(full, /`appendSummary: true`/);
  assert.match(full, /never replaces an existing User, Action or timestamp/);

  const lite = fs.readFileSync(path.join(ROOT, 'lite', 'SKILL.md'), 'utf8');
  assert.match(lite, /A missing `User` or `Action` still appends/);
  assert.match(lite, /<operation> <repo-relative file path> — <result>/);
  assert.match(lite, /then run `verify` \/ `context_pocket_verify` again/);
  assert.match(lite, /There is no `--files` flag or MCP `files` argument/);
  assert.match(lite, /Omit it and the block is stamped with the write moment/);
});

test('edition manifests match the commands, files and modes each package ships', () => {
  const constants = require(path.join(ROOT, 'lib', 'constants'));
  const liteConstants = require(path.join(ROOT, 'lite', 'lib', 'constants'));
  const mainVersion = require(path.join(ROOT, 'lib', 'version'));
  const liteVersion = require(path.join(ROOT, 'lite', 'lib', 'version'));
  const langVersion = require(path.join(ROOT, 'lang', 'lib', 'version'));

  assert.strictEqual(mainVersion.EDITION, 'quan');
  assert.strictEqual(liteVersion.EDITION, 'xi');
  assert.strictEqual(langVersion.EDITION, 'yuan');

  const stable = [
    ['edition.json', 'package.json', 'bin/context-pocket.js', 'quan', constants.CORE_FILES.length, 41, 41],
    ['lite/edition.json', 'lite/package.json', 'lite/bin/context-pocket-lite.js', 'xi', liteConstants.LITE_CORE_FILES.length, 11, 11],
    // yuan 复用 shared/ 核心，没有自己的一套 constants 清单；coreFiles 传 null 表示跳过该断言
    ['lang/edition.json', 'lang/package.json', 'lang/bin/context-pocket-yuan.js', 'yuan', null, 15, 55],
  ];

  for (const [editionRel, pkgRel, binRel, name, coreFiles, commands, tools] of stable) {
    const edition = JSON.parse(fs.readFileSync(path.join(ROOT, editionRel), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, pkgRel), 'utf8'));
    assert.strictEqual(edition.edition, name, editionRel + ' 的 edition 必须是 ' + name);
    assert.strictEqual(edition.package, pkg.name, editionRel + ' 与 ' + pkgRel + ' 的包名漂开');
    assert.strictEqual(edition.family, pkg.version, editionRel + ' 与 ' + pkgRel + ' 的版本线漂开');
    assert.strictEqual(edition.status, 'stable', editionRel + ' 应是 stable');
    assert.strictEqual(edition.dataFormat, 'v2', editionRel + ' 必须声明数据格式 v2');
    if (coreFiles !== null) {
      assert.strictEqual(edition.coreFiles, coreFiles, editionRel + ' 的 coreFiles 与 constants 不一致');
    }
    assert.strictEqual(edition.commands, commands, editionRel + ' 的 commands 与契约不一致');
    assert.strictEqual(edition.tools, tools, editionRel + ' 的 tools 与发布契约不一致');
    assert.ok(Array.isArray(edition.modes) && edition.modes.length > 0, editionRel + ' 必须声明版本内模式');
    assert.strictEqual(edition.plannedCommands, undefined,
      editionRel + ' 转 stable 后不能再保留 plannedCommands（API 已冻结）');
    assert.strictEqual(edition.plannedTools, undefined,
      editionRel + ' 转 stable 后不能再保留 plannedTools（API 已冻结）');

    const bin = path.join(ROOT, binRel);
    const help = JSON.parse(execFileSync(process.execPath, [bin, 'help', '--json'], {
      encoding: 'utf8', env: process.env,
    }));
    const count = help.groups.reduce((sum, group) => sum + group.commands.length, 0);
    assert.strictEqual(edition.commands, count, editionRel + ' 的 commands 与 help --json 实际数量漂开');
  }

  const planned = [
    ['hai/edition.json', 'hai/package.json', 'hai', 45],
  ];
  for (const [editionRel, pkgRel, name, plannedCommands] of planned) {
    const edition = JSON.parse(fs.readFileSync(path.join(ROOT, editionRel), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, pkgRel), 'utf8'));
    assert.strictEqual(edition.edition, name, editionRel + ' 的 edition 必须是 ' + name);
    assert.strictEqual(edition.package, pkg.name, editionRel + ' 与 ' + pkgRel + ' 的包名漂开');
    assert.strictEqual(edition.status, 'planned', editionRel + ' 应是 planned');
    assert.strictEqual(edition.plannedCommands, plannedCommands, editionRel + ' 的目标命令数漂开');
    assert.strictEqual(edition.plannedTools, plannedCommands, editionRel + ' 的目标工具数必须与命令对齐');
    assert.ok(Array.isArray(edition.modes) && edition.modes.length > 0, editionRel + ' 必须声明规划模式');
  }
});
