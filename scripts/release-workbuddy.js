#!/usr/bin/env node
'use strict';

/**
 * ContextPocket 4.0-yuan-wb — WorkBuddy 插件包独立打包流水线（基于 Yuan）
 *
 * 由 scripts/release.js 在第一个参数为 `yuan-wb` 时转调：
 *   node scripts/release.js yuan-wb [--out <dir>] [--tag <tag>] [--skip-checks] [--allow-dirty] [--yes]
 *
 * 与核心三包（单一 tag ContextPocket-4.0-v1 下的 ContextPocket-4.0-v1-Xi/-Quan/-Yuan）的区别：
 *   - 独立版本：插件 package.json / plugin.json 为 4.0-yuan-wb-v1，展示版本名 4.0-yuan-wb-v1；
 *   - 默认资产基名：ContextPocket-4.0-yuan-wb-v1（zip 为 ContextPocket-4.0-yuan-wb-v1.zip）；实际发布挂在单一 tag ContextPocket-4.0-v1 下；
 *   - zip 顶层目录 <tag>/ 直接就是插件根（.codebuddy-plugin/plugin.json 在其中），
 *     并内置打包好的 Yuan 运行时 runtime/lang/（由 lang/ npm pack 解包而来）；
 *   - 默认 dry-run 不创建 GitHub Release；只有显式 --yes 才调用 gh。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

function copyDirFiltered(source, destination, skip) {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const rel = entry.name;
    if (skip && skip(entry.name, path.join(source, rel), entry)) continue;
    const src = path.join(source, rel);
    const dst = path.join(destination, rel);
    if (entry.isDirectory()) copyDirFiltered(src, dst, null);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
  }
}

function walkFiles(rootDir, current = '') {
  const out = [];
  const dir = path.join(rootDir, current);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = current ? path.join(current, entry.name) : entry.name;
    if (entry.isDirectory()) out.push.apply(out, walkFiles(rootDir, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

function changelogBody(file, version) {
  if (!fs.existsSync(file)) return '';
  const text = fs.readFileSync(file, 'utf8');
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp('^## \\[' + escaped + '\\][^\\n]*\\n([\\s\\S]*?)(?=^## \\[|$(?![\\s\\S]))', 'm').exec(text);
  return match ? match[1].trim() : '';
}

function preflightPlugin(context, deps) {
  const { pluginDir, pluginPkg, pluginJson, yuanEdition, flags } = context;
  const required = [
    '.codebuddy-plugin/plugin.json',
    '.mcp.json',
    'SKILL.md',
    'hooks/hooks.json',
    'scripts/cp.js',
    'README.md',
    'CHANGELOG.md',
    'package.json',
  ];
  for (const rel of required) {
    if (!fs.existsSync(path.join(pluginDir, rel))) deps.die('plugin file missing: ' + rel);
  }
  if (pluginJson.edition !== 'yuan') deps.die('plugin.json edition must be yuan');
  if (pluginJson.version !== pluginPkg.version) deps.die('plugin.json version must equal package.json version');
  if (!/^\d+\.\d+(?:\.\d+)?-yuan-wb(?:-[0-9A-Za-z.-]+)?$/.test(pluginPkg.version)) {
    deps.die('plugin package.json version must be x.y[.z]-yuan-wb[-suffix] (got ' + pluginPkg.version + ')');
  }
  if (!yuanEdition.integrations || !yuanEdition.integrations.workbuddy
      || yuanEdition.integrations.workbuddy.version !== pluginPkg.version) {
    deps.die('lang/edition.json integrations.workbuddy.version must match plugin version');
  }

  // 私钥绝不进插件包或仓库（fail-closed 检查）。
  for (const rel of walkFiles(pluginDir)) {
    if (/\.key$|\.pem$|id_ed25519/i.test(rel)) deps.die('private key file found inside plugin dir: ' + rel);
  }

  const dirty = deps.git(['status', '--porcelain'], true);
  if (dirty && !flags['allow-dirty']) {
    deps.die('working tree is not clean — commit or pass --allow-dirty for dry-run\n' + dirty);
  }
}

function mainWorkbuddyPlugin(args, deps) {
  const { ROOT } = deps;
  const log = deps.log || ((line) => process.stdout.write(line + '\n'));
  const pluginDir = path.join(ROOT, 'integrations', 'workbuddy');
  const pluginPkg = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'));
  const pluginJson = JSON.parse(fs.readFileSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json'), 'utf8'));
  const yuanPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'lang', 'package.json'), 'utf8'));
  const yuanEdition = JSON.parse(fs.readFileSync(path.join(ROOT, 'lang', 'edition.json'), 'utf8'));

  const flags = args.flags || {};
  const version = String(flags.version || pluginPkg.version);
  if (version !== pluginPkg.version) deps.die('--version (' + version + ') must equal integrations/workbuddy/package.json version (' + pluginPkg.version + ')');
  const tag = flags.tag || 'ContextPocket-4.0-yuan-wb-v1';
  const display = yuanEdition.integrations.workbuddy.display || '4.0-yuan-wb-v1';
  const outRoot = flags.out ? path.resolve(flags.out) : path.join(os.tmpdir(), 'contextpocket-release-' + tag);
  const zipPath = path.join(outRoot, tag + '.zip');
  const notesPath = flags.notes ? path.resolve(flags.notes) : path.join(outRoot, tag + '-notes.md');

  const context = { pluginDir, pluginPkg, pluginJson, yuanEdition, flags, version, tag };

  log('ContextPocket release · ' + display + ' (WorkBuddy plugin, Yuan-only)');
  log('  plugin: ' + pluginPkg.name + '@' + pluginPkg.version + ' · yuan base: ' + yuanPkg.version + ' · tag: ' + tag);

  log('\n[1/6] preflight');
  preflightPlugin(context, deps);

  if (flags['skip-checks']) log('\n[2/6] release gates skipped (--skip-checks)');
  else deps.runGates();

  log('\n[3/6] npm pack Yuan runtime');
  fs.mkdirSync(outRoot, { recursive: true });
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-wb-pack-'));
  const packOut = deps.run(deps.npmBin(), ['pack', path.join(ROOT, 'lang'), '--pack-destination', stage, '--json', '--ignore-scripts']);
  const start = packOut.indexOf('[');
  const end = packOut.lastIndexOf(']');
  const packed = JSON.parse(packOut.slice(start, end + 1))[0];
  const tarball = path.join(stage, packed.filename);
  if (!fs.existsSync(tarball)) deps.die('npm pack did not create Yuan tarball');

  log('\n[4/6] stage plugin + bundled Yuan runtime + zip');
  const unpacked = deps.extractTarball(tarball, path.join(stage, 'unpacked'));
  const artifactDir = path.join(stage, 'artifact', tag);
  copyDirFiltered(pluginDir, artifactDir, (name) => name === 'runtime' || name === 'node_modules' || name === '.gitignore' || name.endsWith('.tgz'));
  const runtimeLang = path.join(artifactDir, 'runtime', 'lang');
  copyDirFiltered(unpacked, runtimeLang, null);

  for (const rel of ['.codebuddy-plugin/plugin.json', 'scripts/cp.js', 'SKILL.md', 'runtime/lang/mcp-server-yuan.js', 'runtime/lang/bin/context-pocket-yuan.js']) {
    if (!fs.existsSync(path.join(artifactDir, rel))) deps.die('staged plugin missing ' + rel);
  }

  const zip = deps.createZip(artifactDir, zipPath, tag);
  log('  ' + zip.path + ' · ' + zip.files + ' file(s) · ' + zip.bytes + ' bytes');

  log('\n[5/6] release notes');
  const body = changelogBody(path.join(pluginDir, 'CHANGELOG.md'), pluginPkg.version);
  const notes = [
    '## ContextPocket ' + display + '（WorkBuddy 插件，仅基于 Yuan）',
    '',
    '- Version: `' + pluginPkg.version + '`（展示版本名 `' + display + '`） · Edition: `yuan`',
    '- Yuan runtime bundled: `' + yuanPkg.version + '`（解包在 `runtime/lang/`）',
    '- 原则：消息不是事实，会议不是记忆；子智能体必须是 Yuan。',
    '',
    body || '见 `integrations/workbuddy/CHANGELOG.md`。',
    '',
  ].join('\n');
  fs.writeFileSync(notesPath, notes, 'utf8');
  log('  ' + notesPath);

  if (!flags.yes) {
    log('\n[6/6] dry run — no GitHub Release created');
    log('  upload manually: gh release create ' + tag + ' "' + zipPath + '" --title "ContextPocket ' + display + '" --notes-file "' + notesPath + '"');
  } else {
    execFileSync('gh', ['release', 'create', tag, zipPath, '--title', 'ContextPocket ' + display, '--notes-file', notesPath, '--target', flags.target || 'HEAD'], { cwd: ROOT, stdio: 'inherit' });
  }

  return { tag, display, version: pluginPkg.version, zipPath, notesPath };
}

module.exports = {
  mainWorkbuddyPlugin,
  copyDirFiltered,
  walkFiles,
};
