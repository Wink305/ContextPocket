'use strict';

/**
 * 3.9 §4.4 —— MCP 进程内解析复用。
 *
 * 这个套件的判据不是"快不快"，而是**身份**：什么情况下允许复用、什么情况下必须重解。
 * 四条硬约束逐条对应 §4.4：
 *   - 只在内存、不写盘（zero-write 另有专门套件，这里补一条"解析缓存不落地"）；
 *   - 键含文件身份、解析器版本与内容哈希；
 *   - 每次复用前验证内容身份，**不能只信 mtime**；
 *   - 复用结果与冷启动全量解析逐字节一致。
 */

const fs = require('fs');
const path = require('path');
const {
  assert,
  test,
  makeLitePocket,
  readPocketFile,
  ROOT,
} = require('./harness');

const parser = require(path.join(ROOT, 'lib', 'parser'));

function withCache(fn) {
  parser.disableParseCache();
  parser.enableParseCache();
  try {
    return fn();
  } finally {
    parser.disableParseCache();
  }
}

test('parse cache: reuse is opt-in, and a reuse is byte-identical to a cold parse', () => {
  const { pocketDir } = makeLitePocket('cache-identity');

  parser.disableParseCache();
  const coldA = parser.parseAll(pocketDir);
  const coldB = parser.parseAll(pocketDir);
  assert.notStrictEqual(coldA, coldB, 'cache off: every call must parse again');

  withCache(() => {
    const hitA = parser.parseAll(pocketDir);
    const hitB = parser.parseAll(pocketDir);
    assert.strictEqual(hitA, hitB, 'cache on: an unchanged pocket must return the same object');

    // 复用不能改变内容：把两份结果序列化后逐字比较，字段顺序也要一致
    assert.strictEqual(JSON.stringify(hitA), JSON.stringify(coldA),
      'a cached parse must be byte-identical to a cold parse');
    assert.deepStrictEqual(hitA, coldA);
  });
});

test('parse cache: the key is the content, not the clock', () => {
  const { pocketDir } = makeLitePocket('cache-content');
  const logPath = path.join(pocketDir, 'log.md');
  const original = readPocketFile(pocketDir, 'log.md');

  withCache(() => {
    const first = parser.parseAll(pocketDir);

    // 同样的内容重写一遍，并把 mtime 挪到未来：内容没变，就必须仍然复用。
    // 旧实现（mtime/ctime/size/ino 签名）在这一步会 miss —— 这正是要钉住的差别。
    fs.writeFileSync(logPath, original, 'utf8');
    const future = new Date(Date.now() + 60000);
    fs.utimesSync(logPath, future, future);
    const second = parser.parseAll(pocketDir);
    assert.strictEqual(second, first, 'identical bytes must reuse even when the mtime moved');

    // 反过来：内容变了但 mtime 被回填成原值，必须重解。
    const before = fs.statSync(logPath).mtime;
    fs.writeFileSync(logPath, original + '\n## T9 · injected · [test]\n\n### Action\n- x: app.js — y\n', 'utf8');
    fs.utimesSync(logPath, before, before);
    const third = parser.parseAll(pocketDir);
    assert.notStrictEqual(third, first, 'changed bytes must re-parse even when the mtime was restored');
    assert.strictEqual(third.log.latestT, 9, 'the re-parse must see the new turn');
  });
});

test('parse cache: a deleted file is not an empty file', () => {
  const { pocketDir } = makeLitePocket('cache-missing');
  const statePath = path.join(pocketDir, 'state.md');

  withCache(() => {
    const before = parser.parseAll(pocketDir);

    // 空文件：签名与"存在但为空"一致，内容确实没变
    fs.writeFileSync(statePath, '', 'utf8');
    const emptied = parser.parseAll(pocketDir);
    assert.notStrictEqual(emptied, before, 'emptying a file changes its content');

    // 删掉：必须与"空文件"区分开，否则删除事件永远不让缓存失效
    fs.unlinkSync(statePath);
    const removed = parser.parseAll(pocketDir);
    assert.notStrictEqual(removed, emptied, 'a missing file must not collide with an empty one');
  });
});

test('parse cache: it stays in memory and writes nothing', () => {
  const { pocketDir } = makeLitePocket('cache-nowrite');

  const snapshot = () => fs.readdirSync(pocketDir).sort()
    .map((name) => {
      const full = path.join(pocketDir, name);
      const stat = fs.statSync(full);
      return `${name}:${stat.size}:${stat.mtimeMs}`;
    });

  const before = snapshot();
  withCache(() => {
    parser.parseAll(pocketDir);
    parser.parseAll(pocketDir);
    parser.parseAll(pocketDir);
  });
  assert.deepStrictEqual(snapshot(), before,
    'the parse cache must not add, remove or touch any file in the pocket');
});

test('parse cache: entries are per pocket, and resetParseCache drops exactly one', () => {
  const one = makeLitePocket('cache-pocket-one');
  const two = makeLitePocket('cache-pocket-two');

  withCache(() => {
    const a1 = parser.parseAll(one.pocketDir);
    const b1 = parser.parseAll(two.pocketDir);
    assert.notStrictEqual(a1, b1, 'two pockets must never share a cached parse');

    const sizeBefore = parser.resetParseCache(one.pocketDir);
    assert.ok(sizeBefore >= 1, 'reset must report the remaining entry count');

    const a2 = parser.parseAll(one.pocketDir);
    const b2 = parser.parseAll(two.pocketDir);
    assert.notStrictEqual(a2, a1, 'the reset pocket must re-parse');
    assert.strictEqual(b2, b1, 'the other pocket must keep its cached parse');
  });
});

test('parse cache: the MCP server is the process that turns it on', () => {
  // 缓存默认关闭是刻意的（CLI 短命、测试不该被跨用例污染），所以"谁来开"必须钉住。
  // 这是一条接线断言：MCP 入口一旦漏掉这行，§4.4 的复用就不存在了，而功能测试
  // 全都还是绿的 —— 那种回归只能靠读源码发现。
  const source = fs.readFileSync(path.join(ROOT, 'mcp-server-lite.js'), 'utf8');
  assert.ok(/enableParseCache\(\)/.test(source),
    'mcp-server-lite.js must enable the in-process parse cache at startup');
});
