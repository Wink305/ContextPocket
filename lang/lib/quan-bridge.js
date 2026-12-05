'use strict';

const childProcess = require('child_process');
const path = require('path');
const { HELP_GROUPS } = require('./quan-help');
const { readManifest, resolvePocket } = require('./workspace');

const CLI = path.join(__dirname, '..', 'bin', 'quan-pocket.js');
const TOOL_PREFIX = 'context_pocket_pocket_';

const QUAN_COMMANDS = HELP_GROUPS.reduce((commands, group) => {
  for (const [label, summary] of group.commands) {
    const tokens = label.split(/\s+/).filter((token) => token && !token.startsWith('<'));
    const suffix = tokens.join('_').replace(/-/g, '_');
    commands.push({
      label,
      summary,
      tokens,
      toolName: TOOL_PREFIX + suffix,
    });
  }
  return commands;
}, []);

const QUAN_TOOLS = QUAN_COMMANDS.map((command) => ({
  name: command.toolName,
  description: 'Run Quan’s "' + command.label + '" operation on a selected Yuan workspace pocket. '
    + command.summary + ' Provide positional arguments in order and CLI flags in options.',
  inputSchema: {
    type: 'object',
    properties: {
      pocket: {
        type: 'string',
        description: 'Registered workspace pocket name; the command is confined to this pocket.',
      },
      positionals: {
        type: 'array',
        items: { type: 'string' },
        description: 'Positional CLI arguments, in order.',
      },
      options: {
        type: 'object',
        description: 'CLI flags as kebab-case or camelCase keys. Arrays become comma-separated values.',
        additionalProperties: {
          oneOf: [
            { type: 'string' },
            { type: 'number' },
            { type: 'boolean' },
            { type: 'array', items: { type: 'string' } },
          ],
        },
      },
    },
    required: ['pocket'],
    additionalProperties: false,
  },
}));

const TOOL_COMMANDS = new Map(QUAN_COMMANDS.map((command) => [command.toolName, command]));

function resolveTarget(root, name) {
  if (!name || typeof name !== 'string') throw new Error('A workspace pocket name is required');
  const manifest = readManifest(root);
  const entry = manifest.pockets.find((pocket) => pocket.name === name);
  if (!entry) throw new Error('Pocket not found in workspace: ' + name);
  const target = resolvePocket(root, entry);
  const relative = path.relative(root, target.pocketDir);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Pocket path must remain inside the workspace: ' + target.pocketDir);
  }
  if (!target.exists) throw new Error('Pocket has no ContextPocket/log.md: ' + name);
  return target;
}

function appendDir(cliArgs, projectRoot) {
  const separator = cliArgs.indexOf('--');
  const optionArgs = separator < 0 ? cliArgs : cliArgs.slice(0, separator);
  if (optionArgs.some((arg) => arg === '--dir' || arg.startsWith('--dir='))) {
    throw new Error('The selected pocket sets --dir; use --workspace-dir to select the Yuan workspace');
  }
  const splitAt = separator < 0 ? cliArgs.length : separator;
  return cliArgs.slice(0, splitAt)
    .concat(['--dir', projectRoot])
    .concat(cliArgs.slice(splitAt));
}

function runQuanCli(root, pocketName, cliArgs, options = {}) {
  if (!Array.isArray(cliArgs) || cliArgs.some((arg) => typeof arg !== 'string')) {
    throw new Error('Quan CLI arguments must be an array of strings');
  }
  const target = resolveTarget(root, pocketName);
  let args = cliArgs.slice();
  if (options.json && !args.some((arg) => arg === '--json' || arg.startsWith('--json='))) {
    args.push('--json');
  }
  args = appendDir(args, target.projectRoot);
  const result = childProcess.spawnSync(process.execPath, [CLI].concat(args), {
    cwd: target.projectRoot,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error) throw new Error('Could not run Quan command: ' + result.error.message);
  if (result.status === null) throw new Error('Quan command ended without an exit status');
  return {
    pocket: target.name,
    code: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

function optionArgs(options) {
  const args = [];
  for (const [rawKey, value] of Object.entries(options || {})) {
    if (value === undefined || value === null || value === false) continue;
    const key = String(rawKey).replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
    const flag = key.startsWith('-') ? key : '--' + key;
    if (value === true) {
      args.push(flag);
    } else {
      const stringValue = Array.isArray(value) ? value.join(',') : String(value);
      args.push(flag, stringValue);
    }
  }
  return args;
}

function runQuanTool(root, toolName, args) {
  const command = TOOL_COMMANDS.get(toolName);
  if (!command) throw new Error('Unknown Quan pocket tool: ' + toolName);
  const positionals = args.positionals || [];
  if (!Array.isArray(positionals) || positionals.some((value) => typeof value !== 'string')) {
    throw new Error('positionals must be an array of strings');
  }
  return runQuanCli(root, args.pocket, command.tokens.concat(positionals, optionArgs(args.options)), { json: true });
}

module.exports = {
  QUAN_COMMANDS,
  QUAN_TOOLS,
  runQuanCli,
  runQuanTool,
};
