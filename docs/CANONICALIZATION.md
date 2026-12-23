# ContextPocket · Canonicalization（规范化）

> **状态**：4.0 M3 起现行 `node-graph/v5` 与 `canonicalization/v3` 的规范件；`node-graph/v4` +
> `canonicalization/v2` 冻结为只读 profile（值编码与字段表不变，仅枚举表不同；旧回执按
> `(graphSchema, canonicalization)` 查冻结 profile 验证，不重算、不迁移）。
> **配套实现**：`shared/graph-primitives.js`（`canonicalBytes` / `canonicalNodeBytes` / `canonicalEdgeBytes`）。
> **黄金向量**：`tests/fixtures/canonicalization/golden-vectors.json`，由 `tests/canonicalization.js` 逐字节锁死。

本文只定义一件事：**同一份逻辑内容如何变成唯一的一串字节**。图的 Merkle 根、节点 CAS 键、
增量投影的身份都建立在这串字节上；只要两台机器对同一份内容算出不同字节，Merkle 根就不可比，
「增量结果必须与全量逐字节一致」（不变量 2）也就无从验证。

---

## 1. 适用范围

| 适用 | 不适用 |
|---|---|
| 节点 / 边记录的规范化字节（`canonicalNodeBytes` / `canonicalEdgeBytes`） | 回执正文（回执只放哈希，见 `docs/CONTEXT-RUNTIME.md`） |
| 节点 CAS 键、叶哈希、Merkle 根 | 缓存文件的物理排布（那是 `shared/graph-store.js` 的事） |
| 引用解析与排序键（`compareNodeId` / `stableSortById`） | 任何需要「人类可读」的输出 |

规范化是**纯函数**：不读盘、不写盘、不用时钟、不依赖环境变量与 locale。

---

## 2. 值编码

每个值编码成一个自定界的字节串。类型标签占 1 字节；结构分隔符固定为 `0x1f`（ASCII Unit
Separator）。

| 类型 | 标签 | 编码 |
|---|---|---|
| `null` | `0x00` | 仅标签 |
| `false` | `0x01` | 仅标签 |
| `true` | `0x02` | 仅标签 |
| 整数 | `0x03` | `0x03 0x1f <十进制 ASCII>` |
| 字符串 | `0x04` | `0x04 0x1f <uint32LE 字节长> 0x1f <UTF-8 字节>` |
| 数组 | `0x05` | `0x05 0x1f <uint32LE 元素数> 0x1f <各元素编码依次拼接>` |
| 对象 | `0x06` | `0x06 0x1f <uint32LE 键数> 0x1f <键编码><值编码> 依次拼接>` |

### 2.1 整数

- 只接受 `Number.isInteger(value) === true` 的数字。
- 十进制、**无前导零**、负数带 `-`、零写作 `0`。
- **不使用科学计数法**：格式化走 `BigInt(value).toString(10)`，所以 `1e21` 写成
  `1000000000000000000000` 而不是 `1e+21`。
- `-0` 规范化为 `0`（`BigInt(-0)` 是 `0n`）。
- **浮点一律拒绝**（`E_CANON_FLOAT`）。需要小数时改用整数定点并在 schema 里声明单位 ——
  浮点的十进制表示在两个运行时之间不保证一致，它不该出现在身份字节里。
- `NaN` / `Infinity` / `-Infinity` 拒绝（`E_CANON_NUMBER`）。
- 超过 `2^53` 的整数在进入规范化之前就已经丢了精度；实现不为此报错，但调用方必须知道
  这类值不适合做身份。

### 2.2 字符串

- 先做 **Unicode NFC** 规范化，再编码成 UTF-8。
- **不做大小写折叠**：`"ADR-1"` 与 `"adr-1"` 是两份不同的内容。
- 长度前缀是**字节**长度，不是字符长度；`0x1f` 与 `0x00` 出现在内容里都不产生歧义，
  因为长度前缀已经定界。
- 哈希输入无 BOM、无尾随换行、不补零到 32 字节对齐。

### 2.3 数组

元素保持**给定顺序**。数组不排序 —— 排序是调用方的语义决定（例如出边摘要列表必须按
`(to, type)` 升序排好再编码），不是规范化的职责。

### 2.4 对象

- 键按 **UTF-16 码元升序**排列（即 `Array.prototype.sort()` 的默认比较），再依次编码
  `键编码 + 值编码`。
- 键本身按字符串规则编码（带 `0x04` 标签与长度前缀）。
- **键必须显式存在**。`undefined` 不是合法值：`canonicalBytes(undefined)` 与
  `canonicalBytes({ k: undefined })` 都抛 `E_CANON_UNDEFINED`。
  缺省值由调用方显式写成 `null`（见 §3）。

> **为什么键序用 UTF-16 码元而不是 locale**：`localeCompare` 的结果随 ICU 版本与语言环境
> 变化，本机与 CI 会排出不同顺序，身份字节因此漂移。码元序是语言无关的。

### 2.5 拒绝清单

| 输入 | 错误码 |
|---|---|
| `undefined` | `E_CANON_UNDEFINED` |
| 非整数 `number` | `E_CANON_FLOAT` |
| `NaN` / `±Infinity` | `E_CANON_NUMBER` |
| `bigint` / `symbol` / `function` | `E_CANON_UNSUPPORTED` |
| 循环引用 | `E_CANON_CYCLE` |
| 规范化后的字符串字节长超过 `0xffffffff` | `E_CANON_TOO_LONG` |

---

## 3. 节点与边记录

`canonicalBytes` 只管通用值。**节点与边**在进入通用编码之前先被投影成固定形状，
保证「同一逻辑节点 → 同一字节」，而与调用方是否漏写字段无关。

### 3.1 字段集

节点字段（`NODE_FIELDS`，与 `shared/node-graph.js` 一致）：

```
id, type, contentHash, source, recordedAt, occurredAt, validFrom, validTo,
scope, status, evidenceStrength, provenance, legacyId, label
```

边字段（`EDGE_FIELDS`）：

```
from, to, type, source, evidenceStrength, scope, recordedAt,
occurredAt, span, basis, validFrom, validTo, provenance
```

**缺省值显式写出，`null` 也写，不省略键。** 投影默认值：

| 字段 | 缺省 |
|---|---|
| `id` / `type`（节点）、`from` / `to` / `type`（边） | **必填，无缺省**（缺失即 `E_CANON_REQUIRED`） |
| `contentHash` / `label` | `''` |
| `source` / `recordedAt` / `occurredAt` / `validFrom` / `validTo` / `provenance` / `legacyId` / `basis` | `null` |
| `scope` | `'pocket'` |
| `span` | `'intra'` |
| `status` | `'active'` |
| `evidenceStrength` | `'strong'` |

**未知字段直接报错**（`E_CANON_UNKNOWN_FIELD`），不丢弃。丢掉未知字段会让两份不同的
记录算出同一个身份字节 —— 那正是身份函数最不能犯的错。

> 推论：workspace 限定图里的 `pocket` 字段（`lang/lib/workspace-graph.js` 的
> `qualifyNode` 加的）不属于 `NODE_FIELDS`，限定节点在规范化之前必须先剥掉它。

### 3.2 key 字段的额外规范化

`id` / `type` / `scope` / `status` / `evidenceStrength` / `from` / `to` / `span` 统称 key 字段。
key 字段只做 NFC，**不做大小写折叠**，但会被校验：

- 必须是字符串（否则 `E_CANON_KEY_FIELD`）；
- 不允许为空串（`E_CANON_KEY_FIELD`）；
- `type` / `status` / `evidenceStrength` / `span` 必须落在 `shared/node-graph.js`
  声明的取值集合内（否则 `E_CANON_ENUM`）。
- `scope` 不能是 `intra` 或 `cross`；跨口袋跨度由边的 `span` 表示。

`label` 保留原样（只做 NFC），它不是 key。

### 3.3 时间字段

`recordedAt` / `occurredAt` / `validFrom` / `validTo` 必须是 `null` 或整数。

| 输入 | 规范形式 |
|---|---|
| `null` | `null` |
| 整数 | 原样保留（**不重新解释单位**） |
| `YYYY-MM-DD` | 该日期的 UTC 零点 → epoch day |
| ISO-8601 带时区（`…Z` 或 `…±HH:MM`） | 该时刻所在 UTC 日 → epoch day |
| 其他字符串 | `E_CANON_TIME` |

**单位由 schema 声明，不是由规范化猜测。** `node-graph/v4` 与 `v5` 都保留 `recordedAt` /
`validFrom` / `validTo` 的**轮次序号**语义；新增 `occurredAt` 表示事件发生的 epoch day。
`WHEN` 的明确日期按其本地日历日期投影，带时区的 `CP-EVENT at` 按 UTC 日投影；不带时区的
`CP-EVENT at` 取其明确写出的日历日。没有明确日期时为 `null`。因此原有轮次整数在这三个
字段中**原样通过**，日期不再需要覆盖轮次语义。
`occurredAt` 的整数是 epoch day，日期字符串按下列规则转换。

「同一时刻的不同时区表示」因此收敛到同一字节：`2026-11-02T00:00:00+08:00` 与
`2026-11-01T16:00:00Z` 是同一时刻，epoch day 都是 `20758`。

`epoch day` = `floor(UTC 毫秒 / 86400000)`。

---

## 4. 派生标识

以下都由规范化字节直接导出，不引入额外输入：

| 标识 | 定义 |
|---|---|
| 节点 CAS 键 | `sha256(0x00 ‖ canonicalNodeBytes(node))` |
| 节点叶哈希 | `sha256(0x00 ‖ canonicalNodeBytes(node) ‖ 出边摘要列表)`，出边摘要列表按 `(to, type, digest)` 升序 |
| 出边摘要 | `sha256(0x02 ‖ canonicalEdgeBytes(edge))` |
| Merkle 内部节点 | `sha256(0x01 ‖ left ‖ right)`，左右各 32 字节 |
| 空树根 | `sha256(0x00)` |
| `graphRoot` | `"sha256:" + hex(root)` |
| `projectionHash`（v1 回执） | `sha256(canonicalJson(...))`，见 `shared/projection-kernel.js` |

前缀字节（`0x00` / `0x01` / `0x02`）是域分离：叶子、内部节点、边三类输入永不撞在同一
SHA-256 压缩函数调用形状上。

**叶序**由 `compareNodeId` 决定：`id` 的 UTF-8 字节序（等价于 Unicode 码点序）。
奇数个叶子时，最后一个叶子与自己配对。

---

## 5. 跨机器一致性

同一份逻辑内容在任意符合以下条件的运行时上产生相同字节：

- Node.js 14 及以上（`String.prototype.normalize`、BigInt、`codePointAt` 均可用）；
- 不依赖 `LANG` / `LC_ALL` / ICU 版本（实现里不调用 `localeCompare`）；
- 不依赖文件系统时间戳、主机名、绝对路径（规范化输入里不含这些）。

`tests/canonicalization.js` 用 19 组冻结的黄金向量锁死这一点：任何机器算出不同字节，
测试即红。这 19 组向量冻结于 `node-graph/v4 + canonicalization/v2`；v3 只追加枚举值，值编码与
字段表不变，因此同一组向量在 v3 下仍逐字节复现。

---

## 6. 版本

| 字段 | 当前值 |
|---|---|
| 规范化版本 | `canonicalization/v3` |
| 图 schema | `node-graph/v5` |
| 图根格式 | `sha256:<64 hex>` |

冻结 profile 按 `(graphSchema, canonicalization)` 查表分派：`node-graph/v4 + canonicalization/v2`（v4 枚举表）、
`node-graph/v5 + canonicalization/v3`（v5 枚举表）；交叉组合（如 v4 + v3）拒绝并报 `E_RECEIPT_VERSION`。

改动 §2 的任何一条编码规则，或 §3 的字段集 / 默认值 / key 字段校验，都必须 bump
`canonicalization` 版本，并且**同一 snapshotId 下不同规范化版本算出的字节不可比** ——
比较 `graphRoot` 之前必须先比 `canonicalization` 版本。

---

## 7. 不做什么

- 不做大小写折叠、不做空白折叠、不做路径规范化（`file:a/../b` 与 `file:b` 是两个 id）。
- 不做浮点容差比较：要么是整数，要么报错。
- 不替调用方排序数组。
- 不从 mtime 推断任何时间（mtime 只能做缓存栅栏，且必须能被内容哈希替换 —— 不变量 5）。
