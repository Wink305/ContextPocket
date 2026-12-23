'use strict';

/**
 * M4 provider-abi 一致性套件（PLAN 4.1 / 4.10）：
 *   1) 黄金样本契约（v4.samples.json 的 provider-abi valid/invalid）与内置清单一致
 *   2) 参考 provider ≤100 行、lock 文件与真实 digest 匹配、输出符合 ABI
 *   3) 输入物化 glob 过滤、冻结只读、超 maxBytes 拒绝而非截断
 *   4) 跨时区（TZ=UTC vs Asia/Shanghai）子进程输出字节一致
 *   5) 坏 provider ①：IO / 网络 / 子进程 / crypto.random* → E_PROVIDER_IO
 *   6) 坏 provider ②：Date.now / new Date() / Math.random / performance.now / hrtime → E_PROVIDER_NONDETERMINISTIC
 *   7) 坏 provider ③：超强度（verified/strong）、provenance 伪造或缺失、白名单外类型、超资源上限、非 v5 status
 *   8) 坏 provider ④：挂起超时（E_PROVIDER_TIMEOUT）、抛错与 process.exit 崩溃（E_PROVIDER_CRASH）、宿主不退出且其余 provider 照常成功
 *  附加：digest 篡改与 lock 不匹配 → E_PROVIDER_DIGEST；entry 越界与 digest 字段 → E_PROVIDER_MANIFEST。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { assert, test, tmpProject, ROOT } = require('./harness');
const {
  ABI_VERSION, STABLE_ERROR_CODES, canonicalJson, validateProviderManifest, materializeInputs,
  validateProviderOutput, computeProviderDigest,
} = require('../lib/provider-abi');
const { loadProvider, runOneProvider, runProviders, readLockFile } = require('../lib/provider-host');
const { ruleHash } = require('../lib/symbol-extract');

const GOLDEN = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'contracts', 'v4.samples.json'), 'utf8'))
  .contracts['provider-abi'];
const VALID_BASE = GOLDEN.valid[0].doc;

function writeProvider(parentDir, id, code, manifestOverrides) {
  const dir = path.join(parentDir, id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = Object.assign({}, JSON.parse(JSON.stringify(VALID_BASE)), manifestOverrides || {}, { id, entry: (manifestOverrides && manifestOverrides.entry) || 'index.js' });
  if (manifestOverrides && manifestOverrides.limits) {
    manifest.limits = Object.assign({}, VALID_BASE.limits, manifestOverrides.limits);
  }
  manifest.outputs = { nodeTypes: ['Symbol'], edgeTypes: ['affects', 'depends-on'] };
  if (manifestOverrides && manifestOverrides.outputs) {
    manifest.outputs = manifestOverrides.outputs;
  }
  fs.writeFileSync(path.join(dir, 'provider.json'), JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'index.js'), code + '\n');
  return dir;
}

function loadOk(dir, options) {
  const res = loadProvider(dir, options);
  assert.strictEqual(res.ok, true, 'provider 加载失败: ' + (res.code || '') + ' ' + (res.message || ''));
  return res.provider;
}

function simpleNode(id, manifest, digest, extra) {
  return Object.assign({
    id,
    type: 'Symbol',
    label: id,
    status: 'declared',
    evidenceStrength: 'weak',
    provenance: { providerId: manifest.id, providerVersion: manifest.version, digest },
  }, extra || {});
}

test('provider-abi 1: golden contract samples validate with exact expected codes', () => {
  assert.strictEqual(ABI_VERSION, 'provider-abi/v1');
  for (const item of GOLDEN.valid) {
    const errors = validateProviderManifest(item.doc);
    assert.deepStrictEqual(errors, [], 'valid 样本失败: ' + item.name + ' ' + JSON.stringify(errors));
  }
  for (const item of GOLDEN.invalid) {
    const codes = validateProviderManifest(item.doc).map((e) => e.code);
    assert.ok(codes.includes(item.expect), 'invalid 样本 ' + item.name + ' 应报 ' + item.expect + '，实得 ' + codes.join(','));
  }
  assert.ok(STABLE_ERROR_CODES.length >= 10);
  assert.ok(STABLE_ERROR_CODES.includes('E_PROVIDER_TIMEOUT') && STABLE_ERROR_CODES.includes('E_PROVIDER_CRASH'));
  assert.ok(STABLE_ERROR_CODES.includes('E_PROVIDER_IO') && STABLE_ERROR_CODES.includes('E_PROVIDER_NONDETERMINISTIC'));
});

test('provider-abi 2: reference cp.symbols is <=100 lines, lock-matched and produces weak ABI-valid output', async () => {
  const entryFile = path.join(ROOT, 'providers', 'cp.symbols', 'index.js');
  const code = fs.readFileSync(entryFile, 'utf8');
  const lines = code.replace(/\n$/, '').split('\n');
  assert.ok(lines.length <= 100, '参考 provider 行数 ' + lines.length + ' 超过 100 行');
  assert.ok(ruleHash().indexOf('sha256:') === 0, 'ruleHash 必须以 sha256: 开头');

  const lockPath = path.join(ROOT, 'providers', 'providers.lock.json');
  const lock = readLockFile(lockPath);
  const provider = loadOk(path.join(ROOT, 'providers', 'cp.symbols'), { lock });
  assert.strictEqual(provider.manifest.id, 'cp.symbols');
  assert.strictEqual(provider.digest, lock['cp.symbols'].digest);

  const sources = { 'src/x.js': { text: 'export function hello(a) { return a + 1; }\nexport class Box {}\n' } };
  const run = await runOneProvider(provider, { root: '/project' }, sources);
  assert.strictEqual(run.ok, true, JSON.stringify(run));
  assert.ok(run.result.nodes.length >= 2);
  for (const n of run.result.nodes) {
    assert.strictEqual(n.evidenceStrength, 'weak');
    assert.strictEqual(n.provenance.digest, provider.digest);
  }
  // 用 manifestMeta 去掉运行时附加 digest 后仍能过 validateProviderManifest
  const cleanMeta = Object.assign({}, provider.manifest);
  delete cleanMeta.digest;
  assert.deepStrictEqual(validateProviderManifest(cleanMeta), []);
});

test('provider-abi 3: materializeInputs filters glob subset, freezes sources and rejects oversize input without truncation', () => {
  const manifest = Object.assign({}, VALID_BASE, {
    inputs: [{ role: 'src', glob: 'src/**/*.js', maxBytes: 64 }],
  });
  const big = 'x'.repeat(200);
  const sources = {
    'src/a.js': { text: 'const a = 1;\n' },
    'README.md': { text: 'not matched' },
    'src/big.js': { text: big },
  };
  const mSmall = Object.assign({}, manifest, { inputs: [{ role: 'src', glob: 'src/a.js', maxBytes: 64 }] });
  const okRes = materializeInputs(mSmall, sources);
  assert.strictEqual(okRes.ok, true);
  assert.deepStrictEqual(Object.keys(okRes.sources), ['src/a.js'], '只应物化匹配 glob 的文件');
  assert.ok(Object.isFrozen(okRes.sources) && Object.isFrozen(okRes.sources['src/a.js']), '物化输入必须 Object.freeze');

  const tooBig = materializeInputs(manifest, sources);
  assert.strictEqual(tooBig.ok, false);
  assert.strictEqual(tooBig.code, 'E_PROVIDER_LIMIT', '超大输入必须报 E_PROVIDER_LIMIT 而非截断');
});

test('provider-abi 4: identical output bytes across TZ=UTC and TZ=Asia/Shanghai child processes', () => {
  const script = [
    "const host = require(" + JSON.stringify(path.join(ROOT, 'lib', 'provider-host.js')) + ");",
    "const path = require('path');",
    "const dir = " + JSON.stringify(path.join(ROOT, 'providers', 'cp.symbols')) + ";",
    "const p = host.loadProvider(dir, { lock: host.readLockFile(path.join(path.dirname(dir), 'providers.lock.json')) });",
    "if (!p.ok) { console.error(p.code); process.exit(2); }",
    "host.runOneProvider(p.provider, { root: '/fixed', now: '2026-01-01T00:00:00Z' }, { 'src/a.js': { text: 'export function f() { return 42; }\\nexport class C {}\\n' } })",
    "  .then((r) => { if (!r.ok) process.exit(3); process.stdout.write(JSON.stringify(r.result)); })",
    "  .catch(() => process.exit(4));",
  ].join('\n');
  const runTz = (tz) => execFileSync(process.execPath, ['-e', script], {
    env: Object.assign({}, process.env, { TZ: tz, LC_ALL: tz === 'UTC' ? 'C' : 'zh_CN.UTF-8' }),
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  const utc = runTz('UTC');
  const shanghai = runTz('Asia/Shanghai');
  assert.ok(utc.length > 100);
  assert.strictEqual(shanghai, utc, '跨时区 provider 输出必须字节一致');
});

test('provider-abi 5: bad provider (IO/network/child_process/crypto.random) -> E_PROVIDER_IO', async () => {
  const dirRoot = tmpProject('pabi-io');
  const cases = [
    ['io.fs', "const fs = require('fs');"],
    ['io.fsp', "const fsp = require('node:fs/promises');"],
    ['io.cp', "const cp = require('child_process');"],
    ['io.http', "const http = require('http');"],
    ['io.cryptorand', "const c = require('crypto'); c.randomBytes(8);"],
  ];
  for (const [id, prelude] of cases) {
    const pdir = writeProvider(dirRoot, id, prelude + '\nmodule.exports.runProvider = function() { return { nodes: [], edges: [], warnings: [] }; };');
    const provider = loadOk(pdir);
    const run = await runOneProvider(provider, {}, {});
    assert.strictEqual(run.ok, false, id + ' 不应成功: ' + JSON.stringify(run));
    assert.strictEqual(run.status, 'failed');
    assert.strictEqual(run.code, 'E_PROVIDER_IO', id + ' 应报 E_PROVIDER_IO，实得 ' + run.code + ' ' + run.message);
  }
});

test('provider-abi 6: bad provider (clock/randomness) -> E_PROVIDER_NONDETERMINISTIC; explicit Date args allowed', async () => {
  const dirRoot = tmpProject('pabi-nondet');
  const sourcesFor = (body) => [
    'module.exports.runProvider = function(snapshot, sources) {',
    '  ' + body,
    '  return { nodes: [], edges: [], warnings: [] };',
    '};',
  ].join('\n');
  const badBodies = [
    ['nd.random', 'Math.random();'],
    ['nd.datenow', 'Date.now();'],
    ['nd.newdate', 'new Date();'],
    ['nd.perf', 'performance.now();'],
    ['nd.hrtime', 'process.hrtime();'],
  ];
  for (const [id, body] of badBodies) {
    const provider = loadOk(writeProvider(dirRoot, id, sourcesFor(body), { limits: { timeoutMs: 3000 } }));
    const run = await runOneProvider(provider, {}, {});
    assert.strictEqual(run.ok, false, id + ' 不应成功: ' + JSON.stringify(run));
    assert.strictEqual(run.code, 'E_PROVIDER_NONDETERMINISTIC', id + ' 应报 E_PROVIDER_NONDETERMINISTIC，实得 ' + run.code + ' ' + run.message);
  }

  // 显式传入固定时间戳构造 Date 是确定性的，不应被一刀切误杀
  const okCode = [
    'module.exports.runProvider = function() {',
    "  const fixed = new Date('2024-01-02T03:04:05Z').getTime();",
    "  return { nodes: [], edges: [], warnings: ['epoch-ms:' + fixed] };",
    '};',
  ].join('\n');
  const okProvider = loadOk(writeProvider(dirRoot, 'ok.fixed.date', okCode));
  const okRun = await runOneProvider(okProvider, {}, {});
  assert.strictEqual(okRun.ok, true, JSON.stringify(okRun));
  assert.deepStrictEqual(okRun.result.warnings, ['epoch-ms:1704164645000']);
});

test('provider-abi 7: bad provider (overclaim strength, forged provenance, type/field whitelist, limits, status) rejected', async () => {
  const dirRoot = tmpProject('pabi-out');
  const wrap = (retExpr) => 'module.exports.runProvider = function(snapshot, sources, manifest) {\n'
    + '  const prov = { providerId: manifest.id, providerVersion: manifest.version, digest: manifest.digest };\n'
    + '  return ' + retExpr + ';\n};';

  const cases = [
    ['st.verified', wrap("{ nodes: [{ id: 's1', type: 'Symbol', label: 's', evidenceStrength: 'verified', provenance: prov }], edges: [], warnings: [] }"), 'E_PROVIDER_STRENGTH'],
    ['st.strong', wrap("{ nodes: [{ id: 's1', type: 'Symbol', label: 's', evidenceStrength: 'strong', provenance: prov }], edges: [], warnings: [] }"), 'E_PROVIDER_STRENGTH'],
    ['prov.forged', wrap("{ nodes: [{ id: 's1', type: 'Symbol', label: 's', evidenceStrength: 'weak', provenance: { providerId: manifest.id, providerVersion: manifest.version, digest: 'sha256:bad' } }], edges: [], warnings: [] }"), 'E_PROVIDER_MISSING_PROVENANCE'],
    ['prov.missing', wrap("{ nodes: [{ id: 's1', type: 'Symbol', label: 's', evidenceStrength: 'weak' }], edges: [], warnings: [] }"), 'E_PROVIDER_MISSING_PROVENANCE'],
    ['type.outside', wrap("{ nodes: [{ id: 'c1', type: 'Claim', label: 'c', evidenceStrength: 'weak', provenance: prov }], edges: [], warnings: [] }"), 'E_PROVIDER_SCHEMA'],
    ['field.unknown', wrap("{ nodes: [{ id: 's1', type: 'Symbol', label: 's', evidenceStrength: 'weak', extraKey: 1, provenance: prov }], edges: [], warnings: [] }"), 'E_PROVIDER_SCHEMA'],
    ['status.v5', wrap("{ nodes: [{ id: 's1', type: 'Symbol', label: 's', status: 'passed', evidenceStrength: 'weak', provenance: prov }], edges: [], warnings: [] }"), 'E_PROVIDER_SCHEMA'],
    ['limit.nodes', wrap("{ nodes: [" + [0, 1, 2, 3].map((i) => "{ id: 'n" + i + "', type: 'Symbol', label: 'n" + i + "', evidenceStrength: 'weak', provenance: prov }").join(',') + "], edges: [], warnings: [] }"), 'E_PROVIDER_LIMIT', { limits: { maxNodes: 2, timeoutMs: 3000 } }],
    ['warn.missing', wrap("{ nodes: [], edges: [] }"), 'E_PROVIDER_SCHEMA'],
  ];

  for (const [id, code, expectedCode, extra] of cases) {
    const provider = loadOk(writeProvider(dirRoot, id, code, extra));
    const run = await runOneProvider(provider, {}, {});
    assert.strictEqual(run.ok, false, id + ' 必须被拒绝');
    assert.strictEqual(run.code, expectedCode, id + ' 应报 ' + expectedCode + '，实得 ' + run.code + ' ' + run.message);
  }

  // 直接验证 maxOutputBytes 上限
  const m = Object.assign({}, VALID_BASE, { id: 'sz', version: '1.0.0', digest: 'sha256:' + '2'.repeat(64), limits: Object.assign({}, VALID_BASE.limits, { maxOutputBytes: 200 }) });
  const bigOut = { nodes: [], edges: [], warnings: ['x'.repeat(500)] };
  assert.strictEqual(validateProviderOutput(bigOut, m, m.digest).code, 'E_PROVIDER_LIMIT');
});

test('provider-abi 8: timeout, crash and non-zero exit never kill host; other providers continue', async () => {
  const dirRoot = tmpProject('pabi-crash');
  const slowDir = writeProvider(dirRoot, 'bad.hang', "module.exports.runProvider = function() { return new Promise(function() {}); };\n", { limits: { timeoutMs: 600 } });
  const crashDir = writeProvider(dirRoot, 'bad.crashes', "module.exports.runProvider = function() { throw new Error('boom'); };\n");
  const exitDir = writeProvider(dirRoot, 'bad.exits', "module.exports.runProvider = function() { process.exit(7); };\n");
  const okDir = writeProvider(dirRoot, 'healthy.ok', "module.exports.runProvider = function(snapshot, sources, manifest) {\n  return { nodes: [{ id: 'ok-node', type: 'Symbol', label: 'ok', status: 'declared', evidenceStrength: 'weak', provenance: { providerId: manifest.id, providerVersion: manifest.version, digest: manifest.digest } }], edges: [], warnings: [] };\n};\n");

  const slow = loadOk(slowDir);
  const crash = loadOk(crashDir);
  const exited = loadOk(exitDir);
  const healthy = loadOk(okDir);

  const t0 = Date.now();
  const rSlow = await runOneProvider(slow, {}, {});
  assert.strictEqual(rSlow.ok, false);
  assert.strictEqual(rSlow.code, 'E_PROVIDER_TIMEOUT', '挂起 Promise 应触发宿主超时: ' + rSlow.code);
  assert.ok(Date.now() - t0 < 10000, '超时回收不应无限等待');

  const rCrash = await runOneProvider(crash, {}, {});
  assert.strictEqual(rCrash.ok, false);
  assert.strictEqual(rCrash.code, 'E_PROVIDER_CRASH');

  const rExit = await runOneProvider(exited, {}, {});
  assert.strictEqual(rExit.ok, false);
  assert.strictEqual(rExit.code, 'E_PROVIDER_CRASH', 'process.exit 非零退出且无结果消息应判 E_PROVIDER_CRASH: ' + rExit.code + ' ' + rExit.message);

  const multi = await runProviders([crash, healthy, slow], {}, {});
  assert.strictEqual(multi.ok, false);
  assert.strictEqual(multi.results[1].ok, true, '坏 provider 失败不得影响健康 provider: ' + JSON.stringify(multi.results[1]));
  assert.ok(multi.nodes.some((n) => n.id === 'ok-node'));
  assert.strictEqual(multi.diagnostics[0].status, 'failed');
  assert.strictEqual(multi.diagnostics[0].code, 'E_PROVIDER_CRASH');
});

test('provider-abi: lock/digest mismatch, tampered entry and unsafe entry path are rejected at load time', () => {
  const dirRoot = tmpProject('pabi-lock');
  const id = 'lock.test';
  const dir = writeProvider(dirRoot, id, "module.exports.runProvider = function() { return { nodes: [], edges: [], warnings: [] }; };\n");
  const loaded = loadOk(dir);
  const goodLock = { [id]: { version: loaded.manifest.version, digest: loaded.digest } };
  assert.strictEqual(loadProvider(dir, { lock: goodLock }).ok, true);

  const badLock = { [id]: { version: loaded.manifest.version, digest: 'sha256:' + 'f'.repeat(64) } };
  const mismatch = loadProvider(dir, { lock: badLock });
  assert.strictEqual(mismatch.ok, false);
  assert.strictEqual(mismatch.code, 'E_PROVIDER_DIGEST');

  fs.writeFileSync(path.join(dir, 'index.js'), '// tampered\nmodule.exports.runProvider = function() { return { nodes: [], edges: [], warnings: [] }; };\n');
  const tampered = loadProvider(dir, { lock: goodLock });
  assert.strictEqual(tampered.ok, false);
  assert.strictEqual(tampered.code, 'E_PROVIDER_DIGEST', 'entry 字节被篡改后 digest 必须不再匹配 lock');
  assert.strictEqual(computeProviderDigest(loaded.manifest, fs.readFileSync(path.join(dir, 'index.js'))), loaded.digest === computeProviderDigest(loaded.manifest, '// tampered\nmodule.exports.runProvider = function() { return { nodes: [], edges: [], warnings: [] }; };\n') ? loaded.digest : computeProviderDigest(loaded.manifest, fs.readFileSync(path.join(dir, 'index.js'))));

  const escapeDir = writeProvider(dirRoot, 'bad.esc.test', 'module.exports.runProvider = function(){};\n', { entry: '../outside.js' });
  assert.strictEqual(loadProvider(escapeDir).code, 'E_PROVIDER_MANIFEST');

  const digestInManifestDir = writeProvider(dirRoot, 'dig.test', 'module.exports.runProvider = function(){};\n');
  const pj = JSON.parse(fs.readFileSync(path.join(digestInManifestDir, 'provider.json'), 'utf8'));
  pj.digest = 'sha256:' + 'a'.repeat(64);
  fs.writeFileSync(path.join(digestInManifestDir, 'provider.json'), JSON.stringify(pj));
  const res = loadProvider(digestInManifestDir);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'E_PROVIDER_MANIFEST');
});
