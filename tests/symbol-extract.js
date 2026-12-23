'use strict';

/**
 * M4 符号提取器与四语言夹具测试（PLAN 4.2 / 4.10）：
 *   - JS / TS / Python / Go 四语言夹具 ≤30 行 + expected.json 结构断言
 *   - 所有节点与边 evidenceStrength 恒为 weak，provenance 携带 ruleHash 与行区间
 *   - ruleHash 由测试从 RULES 经 ruleHash() 现算核对，不在测试里硬编码哈希字符串
 *   - 注释与字符串里的伪函数名不被提取；跨文件 import 解析为 depends-on 边；输入顺序不影响输出字节
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assert, test, ROOT } = require('./harness');
const {
  RULES, ruleHash, languageForPath, deriveShard, mergeShardOutputs, extractSymbolGraph,
} = require('../lib/symbol-extract');

const FIX = path.join(ROOT, 'tests', 'fixtures', 'symbols');
const CASES = [
  { dir: 'js', ext: '.js', anchorLabel: 'add', anchorStart: 4, anchorEnd: 6 },
  { dir: 'ts', ext: '.ts', anchorLabel: 'Square', anchorStart: 10, anchorEnd: 16 },
  { dir: 'py', ext: '.py', anchorLabel: 'Greeter', anchorStart: 5, anchorEnd: 12 },
  { dir: 'go', ext: '.go', anchorLabel: 'Add', anchorStart: 8, anchorEnd: 10 },
];

test('symbol-extract: ruleHash is computed deterministically from RULES, not hardcoded in tests', () => {
  const live = ruleHash();
  assert.match(live, /^sha256:[0-9a-f]{64}$/);
  assert.strictEqual(ruleHash(), live);
  assert.ok(RULES && typeof RULES === 'object' && Object.keys(RULES).length > 0, 'RULES 必须非空');
  assert.strictEqual(typeof languageForPath('x.py'), 'string');
  assert.strictEqual(languageForPath('x.js'), 'javascript');
});

for (const c of CASES) {
  test('symbol-extract: ' + c.dir.toUpperCase() + ' fixture <=30 lines and matches expected.json', () => {
    const dir = path.join(FIX, c.dir);
    const exp = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
    const samplePath = path.join(dir, exp.file);
    const raw = fs.readFileSync(samplePath, 'utf8');
    const lineCount = raw.split('\n').filter((_, i, arr) => !(i === arr.length - 1 && _ === '')).length;
    assert.ok(lineCount <= 30, exp.file + ' 行数 ' + lineCount + ' 超过 30 行上限');

    const out = extractSymbolGraph({ [exp.file]: { text: raw } }, exp.provenance);
    assert.strictEqual(out.shapeDigest, exp.shapeDigest, 'shapeDigest 应与夹具一致');

    const nodesOnly = out.nodes.filter((n) => n.type === 'Symbol');
    assert.strictEqual(nodesOnly.length, exp.nodes.length, 'Symbol 节点数应与 expected.json 一致');
    const labels = nodesOnly.map((n) => n.label);
    for (const bad of exp.forbiddenLabels) {
      assert.ok(!labels.includes(bad), '注释/字符串中的伪符号不应被提取: ' + bad);
    }

    for (const expected of exp.nodes) {
      const node = nodesOnly.find((n) => n.id === expected.id);
      assert.ok(node, '缺少节点 ' + expected.id);
      assert.strictEqual(node.label, expected.label);
      assert.strictEqual(node.evidenceStrength, 'weak');
      assert.strictEqual(node.type, 'Symbol');
      assert.strictEqual(node.provenance.kind, expected.kind);
      assert.strictEqual(node.provenance.startLine, expected.startLine);
      assert.strictEqual(node.provenance.endLine, expected.endLine);
      assert.strictEqual(node.provenance.startLine, expected.startLine, '行区间起点一致');
      assert.strictEqual(node.provenance.endLine, expected.endLine, '行区间终点一致');
      assert.strictEqual(node.provenance.ruleHash, liveRuleHash(), 'provenance.ruleHash 必须来自 RULES 现算');
      assert.strictEqual(node.provenance.digest, exp.provenance.digest);
      assert.strictEqual(node.provenance.providerId, 'cp.symbols');
      assert.strictEqual(node.provenance.file, exp.file);
    }

    const anchor = nodesOnly.find((n) => n.label === c.anchorLabel);
    assert.ok(anchor, '锚点符号 ' + c.anchorLabel + ' 应存在');
    assert.strictEqual(anchor.provenance.startLine, c.anchorStart);
    assert.strictEqual(anchor.provenance.endLine, c.anchorEnd);

    for (const edge of out.edges) {
      assert.strictEqual(edge.evidenceStrength, 'weak', '所有提取边 evidenceStrength 恒为 weak');
    }
    const edgeKeys = new Set(out.edges.map((e) => e.type + '|' + e.from + '|' + e.to));
    for (const expected of exp.edges) {
      assert.ok(edgeKeys.has(expected.type + '|' + expected.from + '|' + expected.to),
        '缺少边 ' + expected.type + ' ' + expected.from + ' -> ' + expected.to);
    }

    // 同输入字节级重复一致
    const out2 = extractSymbolGraph({ [exp.file]: { text: raw } }, exp.provenance);
    assert.strictEqual(JSON.stringify(out2), JSON.stringify(out), '同一来源重复提取结果必须字节一致');
  });
}

function liveRuleHash() {
  return ruleHash();
}

test('symbol-extract: cross-file imports resolve to weak depends-on edges and input key order is irrelevant', () => {
  const sources = {
    'src/lib.js': { text: 'export function helper(x) { return x * 2; }\nexport class Box {}\n' },
    'src/app.js': { text: "const { helper } = require('./lib');\nexport function run() { return helper(21); }\n" },
  };
  const prov = { providerId: 'cp.symbols', providerVersion: '1.0.0', digest: 'sha256:' + '1'.repeat(64) };
  const out = extractSymbolGraph(sources, prov);
  const cross = out.edges.filter((e) => e.type === 'depends-on');
  assert.ok(cross.length >= 1, '应解析出跨文件 depends-on 边');
  for (const e of cross) {
    assert.strictEqual(e.basis, 'import');
    assert.strictEqual(e.evidenceStrength, 'weak');
    assert.ok(e.from.startsWith('symbol:src/app.js#'), 'depends-on 起点应是调用方符号: ' + e.from);
    assert.ok(e.to.startsWith('symbol:src/lib.js#'), 'depends-on 终点应是被导入模块符号: ' + e.to);
  }

  const reversedSources = {
    'src/app.js': sources['src/app.js'],
    'src/lib.js': sources['src/lib.js'],
  };
  const outReversed = extractSymbolGraph(reversedSources, prov);
  assert.strictEqual(JSON.stringify(outReversed), JSON.stringify(out), '输入对象键顺序不同不应改变归并结果字节');
});

test('symbol-extract: incomplete blocks emit unclosed-block warning instead of throwing', () => {
  const src = { 'src/broken.js': { text: 'export function broken(a) {\n  if (a) {\n    return 1;\n' } };
  const shard = deriveShard({ sources: src, provenance: { providerId: 'cp.symbols' } });
  assert.ok(Array.isArray(shard.warnings));
  const merged = mergeShardOutputs([shard], src, { providerId: 'cp.symbols' });
  assert.ok(merged.warnings.includes('unclosed-block'), '未闭合大括号应产生 unclosed-block 警告: ' + merged.warnings.join(','));
  const broken = merged.nodes.find((n) => n.label === 'broken');
  assert.ok(broken, '未闭合函数仍应记录已识别符号节点');
  assert.strictEqual(broken.evidenceStrength, 'weak');
});

test('symbol-extract: source hash provenance matches sha256 of exact source bytes', () => {
  const raw = fs.readFileSync(path.join(FIX, 'go', 'sample.go'), 'utf8');
  const expectedHash = 'sha256:' + crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  const out = extractSymbolGraph({ 'sample.go': { text: raw } }, { providerId: 'cp.symbols' });
  for (const n of out.nodes) {
    if (n.provenance && n.provenance.sourceHash) assert.strictEqual(n.provenance.sourceHash, expectedHash);
  }
});
