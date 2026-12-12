# Source Anchor v1（`source-anchor/v1`）

> 状态：3.9 M0 草案，字段冻结待 M0 收口确认。规划依据 `docs/PLAN-3.9.md` §3。
> 黄金样本：`tests/fixtures/contracts/source-anchor.samples.json`；校验器：`tests/contracts.js`。
> **本文不含实现**。它定义的是 Capsule、沉淀候选、关系记录三者共用的**唯一**来源定位形状。

## 1. 为什么需要一个公共锚点

Capsule 说「这条证据来自 T42」、沉淀候选说「这条结论来自 T42 与 T57」、关系记录说
「A 支持 B，依据是 T42 的第 3 段」——如果三处各写一套定位方式，就会出现同一段文本
在三个对象里指向三个不同区间，而没有任何一层能判断谁对。

所以锚点是**唯一**的：一处失效，三处同时报 `STALE_SOURCE`。

## 2. 字段

| 字段 | 类型 | 必填 | 语义 |
|---|---|---|---|
| `pocket` | string | 是 | 稳定口袋身份。单口袋内为口袋名；跨口袋时必须是注册名，不是相对路径 |
| `file` | string | 是 | 口袋内相对路径，正斜杠，不含 `..` |
| `block` | string | 否 | 显示坐标，形如 `T42` / `T42-fix`。**不是身份**，只用于人类阅读与兼容 |
| `eventId` | string | 否 | 稳定事件身份（`CP-EVENT`）。存在时优先于 `block` 做匹配 |
| `span` | object | 否 | `{ "utf8Start": int, "utf8End": int }`，原始字节左闭右开 |
| `sourceHash` | string | 是 | 整个源文件的内容哈希，`sha256:` 前缀，走 BOM/CRLF 规范化 |
| `excerptHash` | string | 否 | 锚定区间的原始字节哈希，**不做**规范化 |

### 2.1 身份与位置必须分开

- `eventId` / `block` 是**身份**：用来问「还是不是同一条记录」。
- `span` / `excerptHash` 是**位置**：用来问「还在不在原来的地方」。

两者不能互相推导。`T42` 可能因为插入块而位移，`span` 也可能因为修正而指向新内容——
此时身份仍成立、位置已失效，必须如实报出来，而不是拿身份去覆盖位置。

### 2.2 `sourceHash` 与 `excerptHash` 用不同的规范化

- `sourceHash` 用于**快照身份**（与现有 `memoryDigest` 同口径）：剥 BOM、CRLF→LF。
  同一份内容在不同行尾的机器上必须得到同一个哈希。
- `excerptHash` 用于**定位原始字节**：直接对区间字节求哈希，不做任何规范化。
  否则「同一段文本」在 CRLF 机器上会算出不同结果，锚点就无法证明自己指向哪里。

这两条与 `docs/CANONICALIZATION.md` 的分工一致：快照身份可以规范化，位置证据不可以。

### 2.3 `span` 是字节区间，不是列号

`utf8Start` / `utf8End` 是**原始文件字节**偏移。禁止使用字符列号、行号或 `String.length`：
UTF-8 下它们与字节偏移不等价，emoji 与 CJK 会立刻错位。

## 3. 失效语义

| 情况 | 返回 | 禁止行为 |
|---|---|---|
| `sourceHash` 不符 | `STALE_SOURCE` | 按相似文本「找回」原区间 |
| `span` 越界或切在多字节字符中间 | `STALE_SOURCE` | 悄悄扩到最近的合法边界 |
| `eventId` 存在但找不到 | `STALE_SOURCE` | 退回按 `block` 猜 |
| 文件不存在 | `STALE_SOURCE` | 退到同名其他文件 |

**一个锚点只能报失效，不能自我修复。** 重绑是显式动作（`docs/PLAN-3.9.md` §8.4 Pin Policy），
必须经过审批并留下记录。

## 4. 与旧数据的关系

旧事件没有 `CP-EVENT` 时，`eventId` 缺省，锚点退回 `block` + `span` + `excerptHash`。
**不批量补写旧 Markdown**：`format: v2` 不变，锚点是派生数据，删掉可重建。
