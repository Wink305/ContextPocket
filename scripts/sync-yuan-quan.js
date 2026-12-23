#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WRITE = process.argv.includes('--write');
const MODULES = [
  'bootstrap.js',
  'context-pack.js',
  'capsule-diff.js',
  'distill.js',
  'formatter.js',
  'hooks.js',
  'importer.js',
  'knowledge.js',
  'preflight.js',
  'writer.js',
  'semantic-retrieval.js',
  'continuity.js',
  'event-id.js',
  'session-capsule.js',
  'session-kernel.js',
  'sync.js',
  'task-state.js',
];

const pairs = MODULES.map((file) => ({
  source: path.join(ROOT, 'lib', file),
  target: path.join(ROOT, 'lang', 'lib', file),
  name: 'lang/lib/' + file,
  transform: file === 'formatter.js'
    ? (text) => text.replace(/require\(['"]\.\/help['"]\)/g, "require('./quan-help')")
    : null,
}));

pairs.push({
  source: path.join(ROOT, 'lib', 'help.js'),
  target: path.join(ROOT, 'lang', 'lib', 'quan-help.js'),
  name: 'lang/lib/quan-help.js',
});
pairs.push({
  source: path.join(ROOT, 'lib', 'modes.js'),
  target: path.join(ROOT, 'lang', 'lib', 'quan-modes.js'),
  name: 'lang/lib/quan-modes.js',
});
pairs.push({
  source: path.join(ROOT, 'bin', 'context-pocket.js'),
  target: path.join(ROOT, 'lang', 'bin', 'quan-pocket.js'),
  name: 'lang/bin/quan-pocket.js',
  transform: (text) => text
    .replace(/require\(['"]\.\.\/lib\/help['"]\)/g, "require('../lib/quan-help')")
    .replace(/require\(['"]\.\.\/lib\/modes['"]\)/g, "require('../lib/quan-modes')"),
});

function collectFiles(dir, prefix) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) found.push(...collectFiles(absolute, relative));
    else found.push({ absolute, relative });
  }
  return found;
}

for (const file of collectFiles(path.join(ROOT, 'templates'), 'templates')) {
  pairs.push({
    source: file.absolute,
    target: path.join(ROOT, 'lang', file.relative),
    name: 'lang/' + file.relative.replace(/\\/g, '/'),
  });
}

const drift = [];
let updated = 0;
for (const pair of pairs) {
  if (!fs.existsSync(pair.source)) {
    drift.push('missing source: ' + path.relative(ROOT, pair.source));
    continue;
  }
  const source = fs.readFileSync(pair.source);
  const expected = pair.transform
    ? Buffer.from(pair.transform(source.toString('utf8')), 'utf8')
    : source;
  if (fs.existsSync(pair.target) && fs.readFileSync(pair.target).equals(expected)) continue;
  if (!WRITE) {
    drift.push(pair.name + ' is missing or differs from its Quan source');
    continue;
  }
  fs.mkdirSync(path.dirname(pair.target), { recursive: true });
  fs.writeFileSync(pair.target, expected);
  updated += 1;
}

if (drift.length > 0) {
  console.error('sync-yuan-quan: Yuan Quan runtime drifted');
  for (const item of drift) console.error('  - ' + item);
  console.error('Run `node scripts/sync-yuan-quan.js --write` after changing the Quan runtime.');
  process.exit(1);
}

console.log(WRITE
  ? 'sync-yuan-quan: updated ' + updated + ' file(s)'
  : 'sync-yuan-quan: ok (' + pairs.length + ' synchronized files)');
