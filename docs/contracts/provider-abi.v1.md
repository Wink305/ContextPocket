# Provider ABI v1（`provider-abi/v1`）

> 状态：M0 冻结（2026-12-19）。黄金样本：`tests/fixtures/contracts/v4.samples.json` 的 `provider-abi` 段；实现：M4 `shared/provider-abi.js` / `shared/provider-host.js` / `shared/provider-worker.js`。

## 1. 定义

`provider-abi/v1` 是代码/测试证据 provider 的清单与运行契约：主机按 glob 从**已提交快照**物化 `sources`，provider 在 `worker_threads` 中作为纯函数运行，产出弱断言并交给 Merge Kernel。`sandbox: "worker"` 是**声明，不是安全边界**；确定性由守卫与一致性套件保证。

## 2. 清单字段白名单（`providers/<id>/provider.json`）

`abi`、`id`、`version`、`entry`、`runtime`、`inputs[]`、`outputs`、`deterministic`、`maxStrength`、`sandbox`、`limits`。

| 字段 | 形状 | 约束 |
|---|---|---|
| `abi` | `provider-abi/v1` | 固定 |
| `id` | 小写点分标识 | 如 `cp.symbols` |
| `version` | `x.y.z` | 语义版本 |
| `entry` | 相对路径 | 安全 posix 路径，以 `.js` 结尾 |
| `runtime` | `node` | 固定 |
| `inputs[]` | `{role, glob, maxBytes}` | `role` 非空；`glob` 非空；`maxBytes` 正整数；超限给 `E_PROVIDER_LIMIT` 而非截断 |
| `outputs` | `{nodeTypes[], edgeTypes[]}` | 类型必须属于 `node-graph/v5` 词汇 |
| `deterministic` | `true` | 必须为真；非确定性 provider 拒绝 |
| `maxStrength` | `inferred / weak / strong` | 不得为 `verified` |
| `sandbox` | `worker` | 唯一合法值 |
| `limits` | `{timeoutMs, maxNodes, maxEdges, maxOutputBytes, maxRssMb}` | 全部正整数 |

**清单不含 `digest` 字段**：`digest = sha256(canonicalJson({abi,id,version,entry,inputs,outputs,deterministic,maxStrength,limits}) ‖ entry 文件字节)`，固定于 `providers.lock.json` 的 `{id: {version, digest}}`；清单出现 `digest` 字段即 `E_PROVIDER_MANIFEST`（防双源）。

## 3. 运行契约

```js
// 宿主侧：sources = { "src/a.js": { text, sha256, bytes } }，冻结
function runProvider(provider, snapshot, sources) -> { nodes, edges, warnings }
```

- 主线程不 `require` provider；worker 内加载 `entry`，`postMessage` 收 `{snapshot, sources}`、回传结果。
- 确定性守卫：`Date`、`Math.random`、`performance.now`、`process.hrtime` 替换为抛 `E_PROVIDER_NONDETERMINISTIC` 的桩；`snapshot.clock` 只是固定字符串。
- IO 守卫：`fs` / `child_process` / `net` / `http` 代理抛 `E_PROVIDER_IO`；`crypto.randomBytes` 拒绝。
- 崩溃/超时隔离：`error` / 非 0 `exit` → `E_PROVIDER_CRASH`；超时 `terminate()` → `E_PROVIDER_TIMEOUT`；只让该 provider 的该次投影失败。
- 输出上限：节点/边数、输出字节、类型白名单、强度上限、provenance 完整性；任一不过整份拒绝，不做部分接收。
- 每个节点/边必须有 `provenance.{providerId, providerVersion, digest}`。

## 4. 十个稳定错误码

`E_PROVIDER_MANIFEST`、`E_PROVIDER_DIGEST`、`E_PROVIDER_IO`、`E_PROVIDER_NONDETERMINISTIC`、`E_PROVIDER_SCHEMA`、`E_PROVIDER_STRENGTH`、`E_PROVIDER_MISSING_PROVENANCE`、`E_PROVIDER_LIMIT`、`E_PROVIDER_TIMEOUT`、`E_PROVIDER_CRASH`。

## 5. 八条一致性套件（M4 实现）

1. 确定性：同输入两次 `canonicalJson` 摘要相等；跨时区子进程字节相等。
2. 顺序无关：打乱 `sources` 键顺序与 `inputs` 遍历顺序，排序后集合相等。
3. schema 合规：类型/字段/ID 合法。
4. 强度上限：`rank(strength) ≤ rank(maxStrength)`；恶意返回 `strong` 必 `E_PROVIDER_STRENGTH`。
5. provenance：缺失必 `E_PROVIDER_MISSING_PROVENANCE`。
6. 空输入：返回 `{nodes:[],edges:[],warnings:[]}` 不抛错。
7. IO 探针：任何 fs/net 调用抛 `E_PROVIDER_IO`；宿主打开文件集合 ⊆ `sources` 键集合。
8. 时钟/随机：两次调用时间字段相等；调用 `Date.now`/`Math.random` 必 `E_PROVIDER_NONDETERMINISTIC`。

## 6. 错误码（契约校验）

`NOT_OBJECT` / `UNKNOWN_FIELD` / `ABI` / `BAD_ID` / `BAD_VERSION` / `BAD_ENTRY` / `BAD_RUNTIME` / `BAD_INPUTS` / `BAD_OUTPUTS` / `NOT_DETERMINISTIC` / `UNKNOWN_STRENGTH` / `BAD_SANDBOX` / `BAD_LIMITS` / `MANIFEST_DIGEST_FORBIDDEN`。
